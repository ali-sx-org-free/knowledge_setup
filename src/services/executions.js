// RPA 校驗的異步執行：受理 → 提交運行 → 輪詢 → 判定 → 寫回有效性。
// 執行記錄是本地營運數據，存 DATA_DIR/executions/<倉庫>/EX-….json（先寫臨時檔再改名），不進 Git；
// 只有判定為 pass 的結果經 store.tx 寫回知識（一次 Git 提交）。設計見 docs/design/rpa-integration.md §6.3、§8。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { RuleError } from '../store/validity.js';
import { parseLocator, renderSceneInputs, sealSceneInputs, problemText, evaluateExpect, evidenceOf, actionHash, STALE_REASONS } from '../store/rpa.js';
import { shapeResult } from '../store/fetch-spec.js';
import { holdsNative, inputsKey, sealInputs, sealValue, scrubText } from '../store/input-contract.js';
import { declaredTable, confirmedTable, tableProblem, expectFor } from '../store/table-protocol.js';
import { RpaClient, RpaError } from './rpa.js';
import { tr, tk, SOURCE_LOCALE } from '../i18n/index.js';

// 執行說明以「原文 + 參數」保存（detailMsg），detail 是繁體原文（與寫回知識倉庫的內容一致）；
// API 按請求語言另外返回 detailText 與 reasonText。原文用 tk() 標記，字典完整性檢查才找得到。
const msg = (key, params = null) => ({ key, params });
/** 說明 → 文字：字串原樣（RPA 返回的錯誤等外部文字），陣列用「；」連接，{ key, params } 按語言翻譯（參數也可以是說明）。 */
export function renderMessage(m, locale) {
  if (m === null || m === undefined) return null;
  if (Array.isArray(m)) return m.filter(x => x !== null && x !== undefined && x !== '').map(x => renderMessage(x, locale)).join(tr('；', null, locale));
  if (typeof m !== 'object') return String(m);
  const params = m.params ? Object.fromEntries(Object.entries(m.params).map(([k, v]) => [k, v !== null && typeof v === 'object' ? renderMessage(v, locale) : v])) : null;
  return tr(m.key, params, locale);
}

export const EXECUTION_STATES = {
  accepted: { name: tk('已受理'), terminal: false },
  submitted: { name: tk('排隊中'), terminal: false },
  running: { name: tk('執行中'), terminal: false },
  needs_login: { name: tk('需要登入'), terminal: true },
  rejected: { name: tk('已拒絕'), terminal: true },
  expired: { name: tk('已逾時'), terminal: true },
  // 只有受控寫入會用到（services/writes.js）：不知道 RPA 有沒有收到，不自動重送，等人核對
  unconfirmed: { name: tk('提交結果不明'), terminal: true },
  done: { name: tk('已完成'), terminal: true }
};

export const EXECUTION_REASONS = {
  revision_changed: tk('場景版本與審閱版本不同，需負責人重新審閱'),
  scene_archived: tk('場景已歸檔'),
  not_published: tk('場景沒有發布的版本'),
  inputs_invalid: tk('入參不符合場景宣告'),
  action_changed: tk('Action 在執行前被修改或停用'),
  pipeline_missing: tk('管道不存在或已不是 RPA 管道'),
  queue_timeout: tk('一直排隊，沒有可用的 Worker'),
  deadline: tk('超過整體期限，結果未知'),
  run_not_found: tk('RPA 找不到這個運行'),
  needs_login: tk('登入角色需要人工登入'),
  expect_failed: tk('守衛不符：出參與客體定位對不上'),
  rpa_failed: tk('RPA 運行失敗'),
  rpa_timed_out: tk('RPA 運行逾時'),
  rpa_cancelled: tk('RPA 運行已取消'),
  write_scene: tk('場景會寫入數據，不能當作只讀執行'),
  operation_not_fixed: tk('決定調用什麼的入參沒有寫死，不能派發'),
  access_revoked: tk('派發前重新核對：調用者已沒有調用這個 Action 的權限'),
  internal_error: tk('知識庫內部錯誤'),
  http_failed: tk('管道返回錯誤'),
  result_invalid: tk('返回結果無法整理成宣告的形狀')
};

/** 取值的判定（kind: fetch）：ok 取到數據；empty 查無資料（有效的答案）；failed 沒有給出數據。 */
export const FETCH_VERDICTS = { ok: tk('已取到'), empty: tk('查無資料'), failed: tk('取值失敗') };

export const terminal = state => EXECUTION_STATES[state]?.terminal === true;
const nowIso = ms => new Date(ms).toISOString();
const DAY = 24 * 3600 * 1000;

function newId(ms) {
  const d = new Date(ms);
  const day = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `EX-${day}-${crypto.randomBytes(3).toString('hex')}`;
}

export class ExecutionService {
  constructor({ store, dir, env = process.env, fetchImpl = globalThis.fetch, logger = console, tickMs = 1000, minPollMs = 500, backoffMs = 2000, retentionDays = 180, maxRecords = 5000, fetchKeepHours = Number(env.KNOWLEDGE_FETCH_KEEP_HOURS) || 24, now = () => Date.now(), lookups = null }) {
    Object.assign(this, { store, dir, env, fetchImpl, logger, tickMs, minPollMs, backoffMs, retentionDays, maxRecords, fetchKeepHours, now });
    // 取值結果的代碼翻譯（附件查表）：result → { 欄位名: Map }；由取值服務提供（services/fetch.js）
    this.lookups = lookups;
    // 取值派發前再核對權限：exec → 還能不能派發；由取值服務提供（services/fetch.js 的 canDispatch）
    this.authorize = null;
    this.waiters = new Map();
    this.records = new Map();
    this.busy = new Set();
    this.writes = new Map();
    this.contracts = new Map();
    this.legacy = new Set(); // 不認識 expectedRevision 的舊版 RPA（按管道記住）
    this.timer = null;
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true });
    const files = (await fs.readdir(this.dir)).filter(f => /^EX-[\w-]+\.json$/.test(f)).sort();
    for (const f of files) {
      try {
        const exec = JSON.parse(await fs.readFile(path.join(this.dir, f), 'utf8'));
        if (!exec?.id) continue;
        // 重啟恢復：未到終態的執行馬上繼續（accepted 用原冪等鍵重新提交，RPA 保證不重複派發）
        if (!terminal(exec.state)) exec.nextAt = this.now();
        this.records.set(exec.id, exec);
      } catch (err) {
        this.logger.warn?.(`[knowledge] 執行記錄 ${f} 無法讀取：${err.message}`);
      }
    }
    await this.prune();
    this.prunedAt = this.now();
    if (this.tickMs > 0) {
      this.timer = setInterval(() => this.tick(), this.tickMs);
      this.timer.unref?.();
    }
    return this;
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = null;
    await Promise.allSettled([...this.writes.values()]);
  }

  /** 保留期：終態記錄超過保留天數刪除；超過上限刪最舊的。取值記錄的數值只保留 fetchKeepHours 小時，之後只留行數和欄位名。 */
  async prune() {
    const keep = this.now() - this.fetchKeepHours * 3600 * 1000;
    for (const e of this.records.values()) {
      if (e.kind !== 'fetch' || !terminal(e.state) || !e.result || e.result.purged || Date.parse(e.finishedAt || e.createdAt) >= keep) continue;
      const { shape, fields, rowCount, truncated, empty } = e.result;
      e.result = { shape, fields, rowCount, truncated, empty, purged: true };
      this.save(e);
    }
    const cutoff = this.now() - this.retentionDays * DAY;
    const done = [...this.records.values()].filter(e => terminal(e.state)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const drop = done.filter(e => Date.parse(e.createdAt) < cutoff);
    const rest = done.length - drop.length;
    if (rest > this.maxRecords) drop.push(...done.filter(e => !drop.includes(e)).slice(0, rest - this.maxRecords));
    for (const e of drop) {
      this.records.delete(e.id);
      await fs.rm(path.join(this.dir, `${e.id}.json`), { force: true }).catch(() => {});
    }
    return drop.length;
  }

  save(exec) {
    exec.updatedAt = nowIso(this.now());
    const file = path.join(this.dir, `${exec.id}.json`);
    const text = JSON.stringify(exec, null, 2);
    const prev = this.writes.get(exec.id) || Promise.resolve();
    const next = prev.then(async () => {
      const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
      await fs.writeFile(tmp, text);
      await fs.rename(tmp, file);
    }).catch(err => this.logger.warn?.(`[knowledge] 執行記錄 ${exec.id} 寫入失敗：${err.message}`));
    this.writes.set(exec.id, next);
    next.finally(() => { if (this.writes.get(exec.id) === next) this.writes.delete(exec.id); });
    return next;
  }

  get(id) {
    const exec = this.records.get(id);
    if (!exec) throw new RuleError(tr('找不到執行 {id}', { id }), 404, 'not_found');
    return exec;
  }

  list({ itemId, actionId, state, runId, pipelineId, kind, askId, requestedBy, limit = 50 } = {}) {
    const states = state ? String(state).split(',') : null;
    return [...this.records.values()]
      .filter(e => (!itemId || e.target.itemId === itemId) && (!actionId || e.actionId === actionId) && (!pipelineId || e.pipelineId === pipelineId) && (!states || states.includes(e.state)) && (!runId || e.rpa?.runId === runId)
        && (!kind || (e.kind || 'validate') === kind) && (!askId || e.askId === askId) && (!requestedBy || calledBy(e, requestedBy)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .slice(0, Math.min(500, Math.max(1, Number(limit) || 50)));
  }

  activeFor(itemId, actionId) {
    for (const e of this.records.values()) if (!terminal(e.state) && e.kind !== 'fetch' && e.target.itemId === itemId && e.actionId === actionId && !e.dryRun) return e;
    return null;
  }

  /** 這個 Action 還沒結束的執行（轉換種類前檢查）。 */
  activeOf(actionId) {
    return [...this.records.values()].filter(e => !terminal(e.state) && e.actionId === actionId);
  }

  /** 等一個執行到終態，最多 ms 毫秒；返回執行（可能還沒結束）。 */
  waitFor(id, ms) {
    const exec = this.records.get(id);
    if (!exec || terminal(exec.state) || ms <= 0) return Promise.resolve(exec || null);
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); const list = this.waiters.get(id) || []; this.waiters.set(id, list.filter(f => f !== done)); resolve(this.records.get(id)); };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      this.waiters.set(id, [...(this.waiters.get(id) || []), done]);
    });
  }

  /** 執行結束時調用 fn(exec)（沒有時限；已經結束就馬上調用）。 */
  onFinish(id, fn) {
    const exec = this.records.get(id);
    if (!exec) return;
    if (terminal(exec.state)) { queueMicrotask(() => fn(exec)); return; }
    this.waiters.set(id, [...(this.waiters.get(id) || []), () => fn(this.records.get(id))]);
  }

  client(pipeline) {
    return new RpaClient(pipeline, { env: this.env, fetchImpl: this.fetchImpl });
  }

  /** 讀審閱版本的場景契約（版本不可變，按 管道/場景/版本 快取）。 */
  async contractFor(pipeline, action) {
    const key = `${pipeline.id}|${pipeline.baseUrl}|${action.rpa.sceneId}|${action.rpa.revision}`;
    if (this.contracts.has(key)) return this.contracts.get(key);
    const out = await this.client(pipeline).contract(action.rpa.sceneId, action.rpa.revision);
    const value = { contentHash: out.revision.contentHash || null, contract: out.contract };
    this.contracts.set(key, value);
    return value;
  }

  cachedContract(pipeline, action) {
    return this.contracts.get(`${pipeline.id}|${pipeline.baseUrl}|${action.rpa.sceneId}|${action.rpa.revision}`)?.contract || null;
  }

  /**
   * 另一把金鑰也調用了同一個取值，直接用了這條記錄：合併進行中的執行（via: joined），或命中快取（via: cache）。
   * 記在 sharedWith：審計看得到它也拿到了結果，它也能讀這條記錄。同一把金鑰只記一項，累計次數。
   */
  share(id, principal, { access = null, via }) {
    const exec = this.records.get(id);
    if (!exec || !principal?.id || (via === 'joined' && exec.requestedBy?.id === principal.id)) return;
    const at = nowIso(this.now());
    const prev = (exec.sharedWith ||= []).find(x => x.id === principal.id);
    if (prev) {
      const recent = Date.parse(at) - Date.parse(prev.lastAt) < 60000;
      Object.assign(prev, { access, lastAt: at, count: prev.count + 1 });
      if (recent) return; // 一分鐘內反覆命中快取，不必每次落盤
    } else exec.sharedWith.push({ id: principal.id, kind: principal.kind, name: principal.name || null, access, via, at, lastAt: at, count: 1 });
    this.save(exec);
  }

  /** 這裡只跑只讀的 Action：寫入種類、已知的寫入場景、寫入語句一律不受理。 */
  assertReadOnly(action) {
    const p = this.store.writeSceneProblem?.(action);
    if (p) throw new RuleError(p.message, 409, p.code);
  }

  /**
   * 受理一次校驗（同步檢查都已在調用者完成：權限、掛載、客體種類、適用性）。
   * 定位解析失敗 400 locator_invalid；入參渲染出問題 400 inputs_invalid。同一個（條目, Action）
   * 已有未結束的執行時返回那個執行（deduped: true）。dryRun 是「試運行」：走完整流程，但不寫回。
   */
  start({ ref, action, object, principal, dryRun = false }) {
    const pipeline = this.store.pipelines.get(action.pipelineId);
    if (pipeline?.type !== 'rpa') throw new RuleError(tr('Action {id} 的管道不是 RPA 管道', { id: action.id }), 422, 'pipeline_missing');
    this.assertReadOnly(action);
    const itemId = ref?.item?.id || null;
    if (!dryRun) {
      const active = this.activeFor(itemId, action.id);
      if (active) return { execution: active, deduped: true };
    }
    const groups = parseLocator(action, object?.locator);
    const { inputs, problems } = renderSceneInputs(action, { object, groups }, this.cachedContract(pipeline, action));
    if (problems.length) throw Object.assign(new RuleError(tr('入參不符合場景宣告：{list}', { list: problems.map(problemText).join(tr('；')) }), 400, 'inputs_invalid'), { problems });
    const now = this.now();
    const id = newId(now);
    const rp = pipeline.rpa || {};
    const exec = {
      id,
      kind: 'validate',
      dryRun: !!dryRun,
      actionId: action.id,
      actionName: action.name,
      actionHash: actionHash(action),
      pipelineId: pipeline.id,
      target: { itemId, itemKind: ref?.kind || null, subjectId: ref?.subject?.id || null, objectId: object?.id || null, objectName: object?.name || null, locator: object?.locator || null },
      requestedBy: { kind: principal?.kind || 'system', id: principal?.id || 'system', name: principal?.name || null },
      groups,
      inputs,
      spec: { rpa: action.rpa, check: action.check, evidence: action.evidence },
      rpa: { sceneId: action.rpa.sceneId, expectedRevision: action.rpa.revision, contentHash: action.rpa.contentHash, idempotencyKey: `kb:${id}`, runId: null, revision: null, scenarioHash: null, status: null, stage: null, workerId: null, error: null, role: null, portalUrl: null, finishedAt: null },
      state: 'accepted',
      verdict: null,
      reason: null,
      detail: null,
      problems: null,
      failures: null,
      evidence: null,
      effect: null,
      commit: null,
      attempts: 0,
      lastError: null,
      createdAt: nowIso(now),
      updatedAt: nowIso(now),
      submittedAt: null,
      finishedAt: null,
      deadlineAt: nowIso(now + (rp.deadlineSec || 900) * 1000),
      nextAt: now,
      pollMs: Math.max(this.minPollMs, rp.pollIntervalMs || 3000)
    };
    this.records.set(id, exec);
    this.save(exec);
    queueMicrotask(() => this.tick());
    return { execution: exec, deduped: false };
  }

  /**
   * 受理一次 RPA 取值（設計 fetch-actions.md §6.5）。權限、入參檢查、限流和快取都在調用者（services/fetch.js）完成。
   * 同一個（Action, 配置雜湊, 客體, 入參）已有未結束的執行時共用那個（deduped: true）。SQL 入參在這裡渲染並記下。
   */
  startFetch({ action, object = null, inputs = {}, principal, access = null, dryRun = false, askId = null, adhoc = false }) {
    const pipeline = this.store.pipelines.get(action.pipelineId);
    if (pipeline?.type !== 'rpa') throw new RuleError(tr('Action {id} 的管道不是 RPA 管道', { id: action.id }), 422, 'pipeline_missing');
    this.assertReadOnly(action);
    const hash = actionHash(action);
    const fetchKey = `${action.id}|${hash}|${object?.id || ''}|${inputsKey(action.inputs, inputs)}`;
    if (!dryRun) {
      for (const e of this.records.values()) if (e.kind === 'fetch' && !e.dryRun && !terminal(e.state) && e.fetchKey === fetchKey) {
        this.share(e.id, principal, { access: access?.by, via: 'joined' });
        return { execution: e, deduped: true };
      }
    }
    const groups = parseLocator(action, object?.locator);
    const rendered = renderSceneInputs(action, { object, groups, input: inputs }, this.cachedContract(pipeline, action));
    if (rendered.problems.length) throw Object.assign(new RuleError(tr('入參不符合場景宣告：{list}', { list: rendered.problems.map(problemText).join(tr('；')) }), 400, 'inputs_invalid'), { problems: rendered.problems });
    const now = this.now();
    const id = newId(now);
    const rp = pipeline.rpa || {};
    // 對象、陣列和長文字在記錄裡只留摘要；原值放在 raw，派發要用，到終態就刪掉，接口從不返回
    const sealed = holdsNative(action.inputs, inputs);
    const exec = {
      id,
      kind: 'fetch',
      dryRun: !!dryRun,
      askId: askId || null,
      access,
      fetchKey,
      actionId: action.id,
      actionName: action.name,
      actionHash: hash,
      pipelineId: pipeline.id,
      target: { itemId: null, itemKind: null, subjectId: null, objectId: object?.id || null, objectName: object?.name || null, locator: object?.locator || null },
      requestedBy: { kind: principal?.kind || 'system', id: principal?.id || 'system', name: principal?.name || null },
      groups,
      callerInputs: sealed ? sealInputs(action.inputs, inputs) : inputs,
      inputs: sealSceneInputs(action, { object, groups, input: inputs }, rendered.inputs),
      ...(sealed ? { sealed: true, raw: inputs } : {}),
      sql: action.rpa.sqlInput ? rendered.inputs[action.rpa.sqlInput] ?? null : null,
      spec: { rpa: action.rpa, check: action.check, result: action.result, inputs: action.inputs || [] },
      // 判定依據隨執行保存：之後改管道的登記，不影響已受理的執行；沒有這一項的舊記錄照原來的規則判定
      tableProtocol: declaredTable(action, pipeline),
      ...(dryRun && adhoc ? { adhoc: action } : {}),
      rpa: { sceneId: action.rpa.sceneId, expectedRevision: action.rpa.revision, contentHash: action.rpa.contentHash, idempotencyKey: `kb:${id}`, runId: null, revision: null, scenarioHash: null, status: null, stage: null, workerId: null, error: null, role: null, portalUrl: null, finishedAt: null },
      state: 'accepted',
      verdict: null,
      reason: null,
      detail: null,
      problems: null,
      failures: null,
      result: null,
      attempts: 0,
      lastError: null,
      createdAt: nowIso(now),
      updatedAt: nowIso(now),
      submittedAt: null,
      finishedAt: null,
      deadlineAt: nowIso(now + (rp.deadlineSec || 900) * 1000),
      nextAt: now,
      pollMs: Math.max(this.minPollMs, rp.pollIntervalMs || 3000)
    };
    this.records.set(id, exec);
    this.save(exec);
    queueMicrotask(() => this.tick());
    return { execution: exec, deduped: false };
  }

  /** HTTP / mock 取值是同步的：直接以終態落盤，所有取值都有審計（§6.5）。 */
  recordSync({ action, object = null, inputs = {}, principal, access = null, askId = null, dryRun = false, verdict, reason = null, detail = null, result = null, request = null }) {
    const now = this.now();
    const id = newId(now);
    const exec = {
      id,
      kind: 'fetch',
      dryRun: !!dryRun,
      askId: askId || null,
      access,
      actionId: action.id,
      actionName: action.name,
      actionHash: actionHash(action),
      pipelineId: action.pipelineId,
      target: { itemId: null, itemKind: null, subjectId: null, objectId: object?.id || null, objectName: object?.name || null, locator: object?.locator || null },
      requestedBy: { kind: principal?.kind || 'system', id: principal?.id || 'system', name: principal?.name || null },
      callerInputs: inputs,
      inputs,
      request,
      rpa: null,
      result: null,
      createdAt: nowIso(now),
      updatedAt: nowIso(now),
      submittedAt: nowIso(now),
      attempts: 1
    };
    this.finish(exec, 'done', { verdict, reason, detail, result });
    this.records.set(id, exec);
    this.save(exec);
    return exec;
  }

  /** expired 的執行：再讀一次原運行（已結束就照常判定和寫回，仍受寫回前的過期檢查約束）。 */
  refresh(id) {
    const exec = this.get(id);
    if (exec.state !== 'expired' || !exec.rpa?.runId) throw new RuleError(tr('只有已逾時且有運行 ID 的執行可以重新讀取原運行'), 409, 'not_refreshable');
    const pipeline = this.store.pipelines.get(exec.pipelineId);
    const now = this.now();
    exec.state = exec.rpa.status === 'running' ? 'running' : 'submitted';
    exec.reason = null;
    exec.detail = null;
    exec.finishedAt = null;
    exec.deadlineAt = nowIso(now + (pipeline?.rpa?.deadlineSec || 900) * 1000);
    exec.refreshedAt = nowIso(now);
    exec.nextAt = now;
    this.save(exec);
    queueMicrotask(() => this.tick());
    return exec;
  }

  inFlight(pipelineId) {
    let n = 0;
    for (const e of this.records.values()) if (e.pipelineId === pipelineId && (e.state === 'submitted' || e.state === 'running' || (e.state === 'accepted' && this.busy.has(e.id)))) n++;
    return n;
  }

  /** 排程一輪：到時間的執行提交或輪詢；每條管道在途的運行不超過 maxConcurrent。 */
  tick() {
    const now = this.now();
    if (!this.prunedAt || now - this.prunedAt > 3600 * 1000) {
      this.prunedAt = now;
      this.prune().catch(err => this.logger.warn?.(`[knowledge] 執行記錄清理失敗：${err.message}`));
    }
    for (const exec of this.records.values()) {
      if (terminal(exec.state) || this.busy.has(exec.id) || (exec.nextAt || 0) > now) continue;
      if (exec.state === 'accepted') {
        const max = this.store.pipelines.get(exec.pipelineId)?.rpa?.maxConcurrent || 2;
        if (this.inFlight(exec.pipelineId) >= max) continue;
      }
      this.busy.add(exec.id);
      const work = exec.state === 'accepted' ? this.submit(exec) : this.poll(exec);
      work
        .catch(err => this.crashed(exec, err))
        .finally(() => {
          this.busy.delete(exec.id);
          this.save(exec);
        });
    }
  }

  /** 等全部到期的工作做完（測試與關閉時用）。 */
  async settle(maxMs = 5000) {
    const until = Date.now() + maxMs;
    while (Date.now() < until) {
      this.tick();
      if (!this.busy.size) return;
      await new Promise(r => setTimeout(r, 5));
    }
  }

  crashed(exec, err) {
    this.logger.warn?.(`[knowledge] 執行 ${exec.id} 出錯：${err.stack || err.message}`);
    exec.lastError = this.scrub(exec, err.message);
    if (exec.state === 'accepted') return this.finish(exec, 'rejected', { reason: 'internal_error', detail: exec.lastError });
    this.later(exec, true);
  }

  later(exec, backoff = false) {
    const now = this.now();
    if (backoff) exec.nextAt = now + Math.min(60000, this.backoffMs * 2 ** Math.min(6, Math.max(0, exec.attempts - 1)));
    else {
      exec.nextAt = now + exec.pollMs;
      const max = this.store.pipelines.get(exec.pipelineId)?.rpa?.maxPollIntervalMs || 15000;
      exec.pollMs = Math.max(this.minPollMs, Math.min(max, Math.round(exec.pollMs * 1.5)));
    }
  }

  finish(exec, state, { verdict = null, reason = null, detail = null, ...rest } = {}) {
    exec.state = state;
    exec.verdict = verdict;
    exec.reason = reason;
    exec.detailMsg = detail || (reason ? (EXECUTION_REASONS[reason] ? msg(EXECUTION_REASONS[reason]) : reason) : null);
    exec.detail = renderMessage(exec.detailMsg, SOURCE_LOCALE);
    Object.assign(exec, rest);
    exec.finishedAt = nowIso(this.now());
    exec.nextAt = null;
    delete exec.raw;
    const waiting = this.waiters.get(exec.id);
    if (waiting?.length) {
      this.waiters.delete(exec.id);
      queueMicrotask(() => waiting.forEach(f => f()));
    }
  }

  /** RPA 返回的文字可能帶著入參：記下之前把對象、陣列、長文字換掉；原值已經清除時（重新讀取逾時的運行）不留原文。 */
  scrub(exec, text) {
    if (!exec.sealed || text === null || text === undefined || text === '') return text;
    return exec.raw ? scrubText(text, exec.spec.inputs, exec.raw) : tr('原文可能帶著入參，沒有保留；請到 RPA 查看這次運行');
  }

  pastDeadline(exec) {
    return exec.deadlineAt && this.now() > Date.parse(exec.deadlineAt);
  }

  /** 執行時仍要用同一個配置：Action 沒改、沒停用，管道還在。 */
  resolve(exec) {
    // 編輯器裡的試取值：配置還沒保存，用受理時的快照（只限 dryRun）
    const action = exec.dryRun && exec.adhoc ? exec.adhoc : this.store.actions.get(exec.actionId);
    const pipeline = this.store.pipelines.get(exec.pipelineId);
    if (!pipeline || pipeline.type !== 'rpa' || action?.pipelineId !== pipeline.id) {
      this.finish(exec, 'rejected', { reason: 'pipeline_missing' });
      return null;
    }
    if (!action || (action.enabled === false && !exec.dryRun) || actionHash(action) !== exec.actionHash) {
      this.finish(exec, 'rejected', { reason: 'action_changed' });
      return null;
    }
    return { action, pipeline, client: this.client(pipeline) };
  }

  /** RPA 錯誤：可重試的退避（同一個冪等鍵），其餘記為 rejected（帶 RPA 的錯誤碼）。 */
  onSubmitError(exec, err) {
    if (!(err instanceof RpaError)) throw err;
    const message = this.scrub(exec, err.message);
    exec.lastError = message;
    if (err.retryable) {
      if (this.pastDeadline(exec)) return this.finish(exec, 'expired', { reason: 'deadline', detail: msg(tk('RPA 一直不可用：{message}'), { message }) });
      return this.later(exec, true);
    }
    if (err.code === 'revision_mismatch') return this.finish(exec, 'rejected', { reason: 'revision_changed', detail: msg(tk('RPA 這次會用 v{actual}，Action 審閱的是 v{expected}；請負責人審閱新版本'), { actual: err.details.revision ?? '?', expected: exec.rpa.expectedRevision }) });
    if (err.code === 'login_required' || err.code === 'needs_login') return this.finish(exec, 'needs_login', { reason: 'needs_login', detail: message });
    let problems = Array.isArray(err.details?.problems) ? err.details.problems : null;
    if (problems && exec.sealed) problems = problems.map(p => ({ name: this.scrub(exec, p?.name || p?.field), message: this.scrub(exec, p?.message) }));
    this.finish(exec, 'rejected', { reason: err.code, detail: message, problems });
  }

  async submit(exec) {
    const ctx = this.resolve(exec);
    if (!ctx) return;
    const { action, pipeline, client } = ctx;
    const unauthorized = () => exec.kind === 'fetch' && this.authorize && !this.authorize(exec);
    if (unauthorized()) return this.finish(exec, 'rejected', { reason: 'access_revoked' });
    exec.attempts += 1;
    const rp = pipeline.rpa || {};
    try {
      // 1. 版本預檢：發布版本必須是審閱版本
      const scene = await client.scene(action.rpa.sceneId);
      if (scene.archived) return this.finish(exec, 'rejected', { reason: 'scene_archived' });
      if (!scene.publishedRevision) return this.finish(exec, 'rejected', { reason: 'not_published' });
      if (Number(scene.publishedRevision) !== action.rpa.revision) return this.finish(exec, 'rejected', { reason: 'revision_changed', detail: msg(tk('場景已發布 v{actual}，Action 審閱的是 v{expected}；請負責人審閱新版本'), { actual: scene.publishedRevision, expected: action.rpa.revision }) });
      const { contentHash, contract } = await this.contractFor(pipeline, action);
      if (contentHash && contentHash !== action.rpa.contentHash) return this.finish(exec, 'rejected', { reason: 'revision_changed', detail: msg(tk('v{n} 的內容雜湊與審閱時不同（{actual} ≠ {expected}）'), { n: action.rpa.revision, actual: contentHash.slice(0, 12), expected: String(action.rpa.contentHash).slice(0, 12) }) });
      if (exec.tableProtocol) {
        exec.tableProtocol = confirmedTable(exec.tableProtocol, action, { contract, contentHash });
        if (!exec.tableProtocol.confirmed) this.logger.warn?.(`[knowledge] 管道 ${pipeline.id} 登記了 SQL 表格場景 ${action.rpa.sceneId}，但 v${action.rpa.revision} 的契約對不上（${exec.tableProtocol.missing.join('、')}），照原來的規則判定`);
      }
      // 受理之後策略可能變了；讀到契約後再認一次改了 ID 的寫入場景
      const write = this.store.writeSceneProblem?.({ ...action, contract });
      if (write) return this.finish(exec, 'rejected', { reason: write.code === 'operation_not_fixed' ? write.code : 'write_scene', detail: write.message });
      // 按場景入參宣告轉型與檢查
      if (exec.sealed && !exec.raw) return this.finish(exec, 'rejected', { reason: 'internal_error' });
      const from = { object: { id: exec.target.objectId, name: exec.target.objectName, locator: exec.target.locator }, groups: exec.groups, input: exec.raw || exec.callerInputs || {} };
      const rendered = renderSceneInputs(action, from, contract);
      if (rendered.problems.length) return this.finish(exec, 'rejected', { reason: 'inputs_invalid', detail: rendered.problems.map(problemText), problems: rendered.problems });
      exec.inputs = sealSceneInputs(action, from, rendered.inputs);
      // 2. 角色預檢：需要登入時不消耗運行（unknown 照常派發；讀不到角色時交給 RPA 判斷）
      if (contract.loginRole) {
        const roles = await client.roles().catch(() => null);
        const list = Array.isArray(roles) ? roles : roles?.roles;
        const role = Array.isArray(list) ? list.find(r => r.id === contract.loginRole) : null;
        exec.rpa.role = contract.loginRole;
        if (role && (role.status === 'needs_login' || role.status === 'none')) return this.finish(exec, 'needs_login', { reason: 'needs_login', detail: msg(tk('登入角色 {role} 需要人工登入；請在 RPA 登入後重試'), { role: contract.loginRole }) });
      }
      // 3. 提交（同一個冪等鍵重試只會有一個運行）
      const body = { inputs: rendered.inputs, idempotencyKey: exec.rpa.idempotencyKey };
      if (rp.target) body.target = rp.target;
      if (rp.workerId) body.workerId = rp.workerId;
      const sceneId = action.rpa.sceneId;
      // 讀場景、契約和角色要時間：送出之前再核對一次權限
      if (unauthorized()) return this.finish(exec, 'rejected', { reason: 'access_revoked' });
      let run;
      if (this.legacy.has(pipeline.id)) run = await client.createRun(sceneId, body);
      else {
        try {
          run = await client.createRun(sceneId, { ...body, expectedRevision: action.rpa.revision });
        } catch (err) {
          const legacy = err instanceof RpaError && err.status === 422 && err.code === 'request_invalid' && JSON.stringify(err.details || {}).includes('expectedRevision');
          if (!legacy) throw err;
          this.legacy.add(pipeline.id);
          this.logger.warn?.(`[knowledge] 管道 ${pipeline.id} 的 RPA 不支持 expectedRevision，改用 202 後比對版本`);
          run = await client.createRun(sceneId, body);
        }
      }
      // 4. 確認版本（舊版 RPA 沒有原子比對時的兜底）
      this.absorbRun(exec, run, client);
      exec.submittedAt = nowIso(this.now());
      if (Number(run.revision) !== action.rpa.revision) {
        await client.cancelRun(run.id).catch(() => {});
        return this.finish(exec, 'rejected', { reason: 'revision_changed', detail: msg(tk('RPA 用了 v{actual}，Action 審閱的是 v{expected}；運行已取消'), { actual: run.revision, expected: action.rpa.revision }) });
      }
      const deadlineSec = rp.deadlineSec || (contract.deadlineMs ? Math.ceil(contract.deadlineMs / 1000) + (rp.queueTimeoutSec || 300) + 60 : 900);
      exec.deadlineAt = nowIso(this.now() + deadlineSec * 1000);
      if (run.finished || !['queued', 'running'].includes(run.status)) return this.judge(exec, run);
      exec.state = run.status === 'running' ? 'running' : 'submitted';
      this.later(exec);
    } catch (err) {
      this.onSubmitError(exec, err);
    }
  }

  absorbRun(exec, run, client) {
    Object.assign(exec.rpa, {
      runId: run.id || exec.rpa.runId,
      revision: run.revision ?? exec.rpa.revision,
      scenarioHash: run.scenarioHash ?? exec.rpa.scenarioHash,
      status: run.status || exec.rpa.status,
      stage: this.scrub(exec, run.stage ?? null),
      workerId: run.workerId ?? exec.rpa.workerId,
      error: this.scrub(exec, run.error ?? null),
      finishedAt: run.finishedAt ?? null,
      portalUrl: client.portalUrl(run) || exec.rpa.portalUrl
    });
  }

  async poll(exec) {
    const pipeline = this.store.pipelines.get(exec.pipelineId);
    if (!pipeline || pipeline.type !== 'rpa') return this.finish(exec, 'expired', { reason: 'pipeline_missing' });
    const client = this.client(pipeline);
    const rp = pipeline.rpa || {};
    let run;
    try {
      run = await client.getRun(exec.rpa.runId);
    } catch (err) {
      if (!(err instanceof RpaError)) throw err;
      exec.lastError = this.scrub(exec, err.message);
      if (err.status === 404) return this.finish(exec, 'expired', { reason: 'run_not_found' });
      if (err.retryable && !this.pastDeadline(exec)) return this.later(exec);
      return this.finish(exec, 'expired', { reason: err.retryable ? 'deadline' : err.code, detail: exec.lastError });
    }
    exec.lastError = null;
    this.absorbRun(exec, run, client);
    if (run.finished || !['queued', 'running'].includes(run.status)) return this.judge(exec, run);
    exec.state = run.status === 'running' ? 'running' : 'submitted';
    const now = this.now();
    if (run.status === 'queued' && exec.submittedAt && now - Date.parse(exec.submittedAt) > (rp.queueTimeoutSec || 300) * 1000) {
      await client.cancelRun(run.id).catch(() => {});
      return this.finish(exec, 'expired', { reason: 'queue_timeout', detail: msg(tk('排隊超過 {n} 秒，沒有可用的 Worker；運行已取消'), { n: rp.queueTimeoutSec || 300 }) });
    }
    if (this.pastDeadline(exec)) {
      if (run.status === 'queued') await client.cancelRun(run.id).catch(() => {});
      return this.finish(exec, 'expired', { reason: 'deadline', detail: run.status === 'queued' ? msg(tk('超過整體期限（{at}），結果未知；運行 {run} 已取消'), { at: exec.deadlineAt, run: run.id }) : msg(tk('超過整體期限（{at}），結果未知；運行 {run} 仍在執行，可稍後重新讀取'), { at: exec.deadlineAt, run: run.id }) });
    }
    this.later(exec);
  }

  /** 判定（§8.4）：只有 passed 且版本、守衛全部對得上才是 pass；其餘都是「無法判定」，不寫回。 */
  async judge(exec, run) {
    const status = run.status;
    if (status === 'needs_login') {
      exec.rpa.role = run.result?.role || exec.rpa.role;
      return this.finish(exec, 'needs_login', { reason: 'needs_login', detail: msg(tk('登入角色 {role} 需要人工登入；請在 RPA 登入後重試'), { role: exec.rpa.role || '?' }) });
    }
    if (exec.kind === 'fetch') return this.judgeFetch(exec, run);
    if (status !== 'passed') {
      const detail = [msg(tk('RPA 運行 {status}'), { status }), run.stage ? msg(tk('階段 {stage}'), { stage: run.stage }) : null, run.error || null].filter(Boolean);
      return this.finish(exec, 'done', { verdict: 'inconclusive', reason: `rpa_${status}`, detail });
    }
    if (Number(run.revision) !== exec.rpa.expectedRevision || (run.scenarioHash && run.scenarioHash !== exec.rpa.contentHash)) {
      return this.finish(exec, 'done', { verdict: 'inconclusive', reason: 'revision_changed', detail: msg(tk('運行用的版本（v{actual}，{actualHash}）不是審閱版本（v{expected}，{expectedHash}）'), { actual: run.revision, actualHash: String(run.scenarioHash || '').slice(0, 12), expected: exec.rpa.expectedRevision, expectedHash: String(exec.rpa.contentHash).slice(0, 12) }) });
    }
    const output = run.output && typeof run.output === 'object' ? run.output : {};
    const object = { id: exec.target.objectId, name: exec.target.objectName, locator: exec.target.locator };
    const checked = evaluateExpect(exec.spec, output, { object, groups: exec.groups });
    if (!checked.ok) {
      const detail = checked.failures.map(f => msg(tk('{output}：期望 {expected}，實際 {actual}'), { output: f.output, expected: JSON.stringify(f.expected), actual: JSON.stringify(f.actual) }));
      return this.finish(exec, 'done', { verdict: 'inconclusive', reason: 'expect_failed', detail, failures: checked.failures });
    }
    const summary = exec.spec.check.expect.map(e => (e.nonEmpty ? msg(tk('{output} 非空'), { output: e.output }) : `${e.output} = ${JSON.stringify(output[e.output])}`));
    const passed = msg(tk('守衛全部通過：{summary}'), { summary });
    // 先寫回再轉為終態：讀到 done 時寫回效果已經確定。寫進知識倉庫的 lastCheck.detail 用繁體原文。
    exec.verdict = 'pass';
    exec.detail = renderMessage(passed, SOURCE_LOCALE);
    exec.evidence = evidenceOf(exec.spec, output);
    const wb = exec.dryRun ? { effect: 'dry_run' } : await this.writeBack(exec);
    this.finish(exec, 'done', { verdict: 'pass', detail: wb.note ? [passed, wb.note] : passed, effect: wb.effect, level: wb.level ?? null, commit: wb.commit || null, staleReason: wb.staleReason || null });
  }

  /**
   * 取值的判定（fetch-actions.md §6.4～§6.6）：運行要 passed、版本對得上、守衛全部滿足，才把出參整理成宣告的結果；
   * 守衛不符時不返回任何數據（expect_failed）。確認過 SQL 表格協議的，先查原始表格的結構（result_invalid），
   * 零行又沒有表頭時不比固定列名。取值不寫回知識。
   */
  async judgeFetch(exec, run) {
    const status = run.status;
    if (status !== 'passed') {
      const { stage, error } = exec.rpa; // absorbRun 記下的，入參已經換掉
      const detail = [msg(tk('RPA 運行 {status}'), { status }), stage ? msg(tk('階段 {stage}'), { stage }) : null, error || null].filter(Boolean);
      return this.finish(exec, 'done', { verdict: 'failed', reason: `rpa_${status}`, detail });
    }
    if (Number(run.revision) !== exec.rpa.expectedRevision || (run.scenarioHash && run.scenarioHash !== exec.rpa.contentHash)) {
      return this.finish(exec, 'done', { verdict: 'failed', reason: 'revision_changed', detail: msg(tk('運行用的版本（v{actual}，{actualHash}）不是審閱版本（v{expected}，{expectedHash}）'), { actual: run.revision, actualHash: String(run.scenarioHash || '').slice(0, 12), expected: exec.rpa.expectedRevision, expectedHash: String(exec.rpa.contentHash).slice(0, 12) }) });
    }
    const output = run.output && typeof run.output === 'object' ? run.output : {};
    const object = { id: exec.target.objectId, name: exec.target.objectName, locator: exec.target.locator };
    let check = exec.spec.check;
    if (exec.tableProtocol?.confirmed) {
      const problem = tableProblem(output, exec.tableProtocol);
      if (problem) return this.finish(exec, 'done', { verdict: 'failed', reason: 'result_invalid', detail: problem });
      check = { ...check, expect: expectFor(check?.expect || [], output, exec.tableProtocol) };
    }
    const checked = evaluateExpect({ check }, output, { object, groups: exec.groups, input: exec.callerInputs || {} });
    if (exec.sealed) checked.failures.forEach(f => { f.actual = typeof f.actual === 'string' ? this.scrub(exec, f.actual) : f.actual && typeof f.actual === 'object' ? sealValue(f.actual) : f.actual; });
    if (!checked.ok) {
      const detail = checked.failures.map(f => msg(tk('{output}：期望 {expected}，實際 {actual}'), { output: f.output, expected: JSON.stringify(f.expected), actual: JSON.stringify(f.actual) }));
      return this.finish(exec, 'done', { verdict: 'failed', reason: 'expect_failed', detail, failures: checked.failures });
    }
    let result;
    try {
      const lookups = this.lookups ? await this.lookups(exec.spec.result) : {};
      result = shapeResult(exec.spec.result, output, { lookups });
    } catch (err) {
      return this.finish(exec, 'done', { verdict: 'failed', reason: 'result_invalid', detail: err.message });
    }
    const detail = result.empty ? msg(tk('查無資料')) : msg(tk('取到 {n} 行'), { n: result.rowCount });
    this.finish(exec, 'done', { verdict: result.empty ? 'empty' : 'ok', detail, result });
  }

  /** 寫回（§8.5）：一次 store.tx；目標在執行期間變了就記 stale，不寫。 */
  async writeBack(exec) {
    const runner = { kind: 'pipeline', id: exec.actionId, name: `Action ${exec.actionId} ${exec.actionName || ''}`.trim().slice(0, 80) };
    try {
      const out = await this.store.tx(runner, `[校驗] ${exec.actionId} → ${exec.target.itemId}：pass（RPA 運行 ${exec.rpa.runId}，觸發者 ${exec.requestedBy.id}）`, t => this.store.applyExecutionResult(t, exec, runner));
      const r = out.result;
      return { effect: r.effect, level: r.level, commit: out.commit, staleReason: r.effect === 'stale' ? r.reason : null, note: r.effect === 'stale' ? msg(tk('未寫回：{detail}'), { detail: STALE_REASONS[r.reason] ? msg(STALE_REASONS[r.reason], { id: exec.target.itemId }) : r.reason }) : null };
    } catch (err) {
      exec.lastError = err.message;
      return { effect: 'none', note: msg(tk('寫回失敗：{message}'), { message: err.message }) };
    }
  }
}

/** 這條執行是不是這個身份發起的，或它調用時直接用了這條結果（合併、快取）。 */
export const calledBy = (exec, id) => exec.requestedBy?.id === id || (exec.sharedWith || []).some(x => x.id === id);

/** 給 API 返回的精簡視圖。 */
export function executionView(exec) {
  if (!exec) return null;
  const { spec, nextAt, pollMs, detailMsg, adhoc, fetchKey, raw, ...rest } = exec;
  const reasonText = exec.reason && EXECUTION_REASONS[exec.reason] ? tr(EXECUTION_REASONS[exec.reason]) : null;
  const detailText = detailMsg !== undefined ? renderMessage(detailMsg) : exec.detail ?? null;
  const kind = exec.kind || 'validate';
  return { ...rest, kind, stateName: EXECUTION_STATES[exec.state] ? tr(EXECUTION_STATES[exec.state].name) : exec.state, verdictText: kind === 'fetch' && FETCH_VERDICTS[exec.verdict] ? tr(FETCH_VERDICTS[exec.verdict]) : null, reasonText, detailText, terminal: terminal(exec.state), statusUrl: `/api/v1/action-executions/${exec.id}` };
}
