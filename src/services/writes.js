// 受控寫入的執行（docs/api/action-write.md §5–§7）：受理 → 派發一次 → 只讀地跟進 → 核對返回的目標。
// 和校驗、取值的執行服務（executions.js）分開：那邊網絡出錯會用同一個冪等鍵重送，這邊絕不自動重送。
//   - 記錄先落盤（fsync）再派發；寫不了記錄就不派發。
//   - 派發前記下 sending；送出後沒收到明確回應、或這時服務重啟，都記為「提交結果不明」，等人核對。
//   - 同一個（專案, 目標表）在記錄保留期內只能提交一次；只有確定沒有送出、或 RPA 明確拒收的才放開。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { RuleError } from '../store/validity.js';
import { WRITE_KIND, SCOPE_PUBLISH_WRITE, SCOPE_EXECUTE_WRITE, canPublishWrite, canExecuteWrite } from '../store/model.js';
import { actionHash } from '../store/rpa.js';
import { assertPolicyMatches, resolveWriteRequest, writeContractProblems, checkWriteOutput, pipelineDigest } from '../store/write-action.js';
import { RpaClient, RpaError } from './rpa.js';
import { EXECUTION_STATES, EXECUTION_REASONS, renderMessage, terminal } from './executions.js';
import { tr, tk, SOURCE_LOCALE } from '../i18n/index.js';

const msg = (key, params = null) => ({ key, params });
const iso = ms => new Date(ms).toISOString();
const DAY = 24 * 3600 * 1000;

/** 寫入的判定：submitted 任務已受理、返回的目標逐項對上（不代表任務最後成功，最終狀態要用任務實例 ID 另查）。 */
export const WRITE_VERDICTS = { submitted: tk('寫入任務已提交'), mismatch: tk('返回的目標對不上'), failed: tk('寫入失敗') };
/** 派發狀態。queued 還沒送出；sending 正在送；sent RPA 已受理；refused RPA 明確拒收；unknown 不確定；blocked 送出前被攔下。 */
export const DISPATCH_STATES = { queued: tk('等待派發'), sending: tk('正在提交'), sent: tk('已提交'), refused: tk('RPA 拒收'), unknown: tk('提交結果不明'), blocked: tk('沒有派發') };
/** 確定沒有在 RPA 上產生運行：目標表可以再提交。 */
const RELEASED = new Set(['refused', 'blocked']);
const WRITE_REASONS = {
  write_unauthorized: tk('派發前重新核對：調用者已沒有寫入執行權限'),
  write_not_approved: tk('派發前重新核對：這個寫入 Action 沒有有效的發布審核'),
  write_policy_changed: tk('派發前重新核對：寫入策略已改變或不能用'),
  write_pipeline_changed: tk('派發前重新核對：管道設定在發布後改過'),
  submit_unknown: tk('請求已送出，但沒有收到 RPA 的明確回應；不會自動重送，請先核對'),
  restarted: tk('提交途中服務重啟，不知道 RPA 有沒有收到；不會自動重送，請先核對'),
  target_mismatch: tk('RPA 返回的專案、表名、生命週期、受理標記或任務實例 ID 與批准的不一致'),
  contract_changed: tk('場景的入參或出參與寫入策略對不上')
};

/** 寫入 Action 的發布審核記錄：DATA_DIR/write-approvals/<倉庫>.json。不在知識倉庫裡，所以直接推送 Git 不能偽造一次發布。 */
export class WriteApprovals {
  constructor(file) {
    this.file = file;
    this.data = {};
  }

  async init() {
    try { this.data = JSON.parse(await fs.readFile(this.file, 'utf8')) || {}; } catch (err) { if (err.code !== 'ENOENT') throw err; }
    return this;
  }

  get(actionId) { return this.data[actionId] || null; }

  async save(next) {
    await durableWrite(this.file, JSON.stringify(next, null, 2));
    this.data = next;
  }

  /** 寫入排隊進行：兩次發布不會互相蓋掉。 */
  update(fn) {
    const run = (this.queue || Promise.resolve()).then(() => this.save(fn({ ...this.data })));
    this.queue = run.catch(() => {});
    return run;
  }

  set(actionId, record) { return this.update(d => ({ ...d, [actionId]: record })); }
  remove(actionId) { return this.get(actionId) ? this.update(({ [actionId]: gone, ...rest }) => rest) : Promise.resolve(); }
}

/** 寫臨時檔、fsync、改名、fsync 目錄：返回時內容已經在磁碟上。 */
async function durableWrite(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const h = await fs.open(tmp, 'w', 0o600);
  try { await h.writeFile(text); await h.sync(); } finally { await h.close(); }
  await fs.rename(tmp, file);
  const dir = await fs.open(path.dirname(file), 'r').catch(() => null);
  if (dir) { await dir.sync().catch(() => {}); await dir.close(); }
}

export class WriteService {
  /** principalOf(ref) → 這個身份目前的權限（停用、刪除時為 null）。 */
  constructor({ store, approvals, dir, principalOf, env = process.env, fetchImpl = globalThis.fetch, logger = console, tickMs = 1000, minPollMs = 500, backoffMs = 2000, retentionDays = 180, now = () => Date.now() }) {
    Object.assign(this, { store, approvals, dir, principalOf, env, fetchImpl, logger, tickMs, minPollMs, backoffMs, retentionDays, now });
    this.records = new Map();
    this.busy = new Set();
    this.writes = new Map();
    this.waiters = new Map();
    this.timer = null;
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true });
    for (const f of (await fs.readdir(this.dir)).filter(x => /^EX-[\w-]+\.json$/.test(x)).sort()) {
      let exec;
      try { exec = JSON.parse(await fs.readFile(path.join(this.dir, f), 'utf8')); } catch (err) {
        // 讀不到的記錄可能佔著一張目標表：寧可不啟動寫入，也不能當它不存在
        throw new Error(tr('寫入記錄 {file} 讀不到：{message}。請先修復或移走它再啟動', { file: f, message: err.message }));
      }
      this.records.set(exec.id, exec);
      if (terminal(exec.state)) continue;
      // 重啟：正在提交的不知道 RPA 收到沒有，不重送；已提交的只讀地繼續跟進；還沒送出的重新核對後才派發
      if (exec.dispatch.state === 'sending' || exec.dispatch.state === 'unknown') {
        this.unconfirmed(exec, 'restarted');
        await this.save(exec);
      } else exec.nextAt = this.now();
    }
    await this.prune();
    if (this.tickMs > 0) {
      this.timer = setInterval(() => this.tick(), this.tickMs);
      this.timer.unref?.();
    }
    return this;
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.stopped = true;
    while (this.busy.size) await new Promise(r => setTimeout(r, 5));
    await Promise.allSettled([...this.writes.values()]);
  }

  /** 只按保留天數刪：記錄還在，目標表就還鎖著，所以不設條數上限。 */
  async prune() {
    this.prunedAt = this.now();
    const cutoff = this.now() - this.retentionDays * DAY;
    for (const e of [...this.records.values()]) {
      if (!terminal(e.state) || Date.parse(e.updatedAt || e.createdAt) >= cutoff) continue;
      this.records.delete(e.id);
      await fs.rm(path.join(this.dir, `${e.id}.json`), { force: true }).catch(() => {});
    }
  }

  /** 落盤；失敗時拋錯（調用者決定能不能繼續）。同一條記錄的寫入排隊，內容是調用當下的。 */
  save(exec) {
    exec.updatedAt = iso(this.now());
    const body = JSON.stringify(exec, null, 2);
    const run = (this.writes.get(exec.id) || Promise.resolve()).catch(() => {}).then(() => durableWrite(path.join(this.dir, `${exec.id}.json`), body));
    this.writes.set(exec.id, run);
    run.catch(() => {}).finally(() => { if (this.writes.get(exec.id) === run) this.writes.delete(exec.id); });
    return run;
  }

  has(id) { return this.records.has(id); }

  get(id) {
    const e = this.records.get(id);
    if (!e) throw new RuleError(tr('找不到執行 {id}', { id }), 404, 'not_found');
    return e;
  }

  list({ itemId, actionId, state, runId, pipelineId, kind, askId, requestedBy, limit = 50 } = {}) {
    if (itemId || askId || (kind && kind !== 'write')) return [];
    const states = state ? String(state).split(',') : null;
    return [...this.records.values()]
      .filter(e => (!actionId || e.actionId === actionId) && (!pipelineId || e.pipelineId === pipelineId) && (!states || states.includes(e.state)) && (!runId || e.rpa.runId === runId) && (!requestedBy || e.requestedBy.id === requestedBy))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .slice(0, Math.min(500, Math.max(1, Number(limit) || 50)));
  }

  activeOf(actionId) {
    return [...this.records.values()].filter(e => !terminal(e.state) && e.actionId === actionId);
  }

  waitFor(id, ms) {
    const exec = this.records.get(id);
    if (!exec || terminal(exec.state) || ms <= 0) return Promise.resolve(exec || null);
    return new Promise(resolve => {
      const timer = setTimeout(done, ms);
      const self = this;
      function done() { clearTimeout(timer); self.waiters.set(id, (self.waiters.get(id) || []).filter(f => f !== done)); resolve(self.records.get(id)); }
      this.waiters.set(id, [...(this.waiters.get(id) || []), done]);
    });
  }

  /** 審計：誰、寫到哪、哪次執行、派發到哪一步。不寫 SQL、參數、標頭和任何憑據。 */
  audit(exec, event) {
    this.logger.log?.(`[write] ${event} execution=${exec.id} action=${exec.actionId}${exec.trial ? '(trial)' : ''} target=${exec.write.project}.${exec.write.tableName} by=${exec.requestedBy.kind}:${exec.requestedBy.id} dispatch=${exec.dispatch.state} state=${exec.state}${exec.rpa.runId ? ` run=${exec.rpa.runId}` : ''}${exec.reason ? ` reason=${exec.reason}` : ''}`);
  }

  // ------------------------------------------------------------ 授權與核對
  /** 發布審核記錄和現在的 Action、策略、管道都還對得上嗎（同步，不讀 RPA）。 */
  approvalProblem(action) {
    const a = this.approvals.get(action.id);
    if (action.enabled === false || action.review?.controlledWrite !== true) return 'draft';
    if (!a || a.actionHash !== actionHash(action)) return 'not_approved';
    const pipeline = this.store.pipelines.get(action.pipelineId);
    if (!pipeline || pipeline.type !== 'rpa' || a.pipelineHash !== pipelineDigest(pipeline)) return 'pipeline_changed';
    try { assertPolicyMatches(action, this.store.writePolicy.require({ pipelineId: action.pipelineId, ...action.rpa })); } catch { return 'policy_changed'; }
    return null;
  }

  /** 記下一次發布（預檢版本已由 store.upsertAction 核對過、知識倉庫已提交之後調用）。 */
  approve(action, principal) {
    const pipeline = this.store.pipelines.get(action.pipelineId);
    return this.approvals.set(action.id, { actionHash: actionHash(action), policyId: action.write.policyId, policyHash: action.write.policyHash, pipelineHash: pipelineDigest(pipeline), reviewVersion: action.review.reviewedVersion, by: { id: principal.id, name: principal.name || null, kind: principal.kind }, scopes: action.review.scopes, at: action.review.at });
  }

  /** 誰能執行：寫入執行權限 + 該 Action 的角色限制；草稿試跑還要寫入發布權限（沒有人審核過的定義不能靠執行權限跑起來）。 */
  authorize(principal, action, { trial = false } = {}) {
    if (!canExecuteWrite(principal)) throw new RuleError(tr('執行寫入需要單獨的寫入執行權限 {scope}（由管理員在「API 金鑰」頁授予）；註冊和發布權限都不包含它', { scope: SCOPE_EXECUTE_WRITE }), 403, 'write_execute_required');
    if (trial && !canPublishWrite(principal)) throw new RuleError(tr('試跑草稿會真的寫入，而草稿沒有人審核過：除了執行權限，還要有寫入發布權限 {scope}', { scope: SCOPE_PUBLISH_WRITE }), 403, 'write_publish_required');
    const order = { consumer: 0, contributor: 1, owner: 2 };
    if (!principal.isAdmin && (order[principal.role] ?? -1) < order[action.permission || 'contributor']) throw new RuleError(tr('無權調用 Action {id}（需要 {role}）', { id: action.id, role: action.permission }), 403, 'forbidden');
  }

  /** 受理和派發共用的核對：種類、狀態、審核、策略、管道。返回 { policy, pipeline }。 */
  check(action, { trial = false } = {}) {
    if (action?.kind !== WRITE_KIND) throw new RuleError(tr('{id} 不是寫入 Action', { id: action?.id || '—' }), 400, 'not_write_action');
    if (!trial && action.enabled === false) throw new RuleError(tr('{id} 還是草稿，不能正式執行：先預檢並發布', { id: action.id }), 409, 'write_draft');
    if (trial && action.enabled !== false) throw new RuleError(tr('{id} 已經發布：請用正式執行', { id: action.id }), 409, 'write_published');
    const pipeline = this.store.pipelines.get(action.pipelineId);
    if (pipeline?.type !== 'rpa') throw new RuleError(tr('Action {id} 的管道不是 RPA 管道', { id: action.id }), 422, 'pipeline_missing');
    const policy = this.store.writePolicy.require({ pipelineId: action.pipelineId, ...action.rpa });
    assertPolicyMatches(action, policy);
    if (!trial) {
      const p = this.approvalProblem(action);
      if (p === 'pipeline_changed') throw new RuleError(tr('{id} 發布之後，管道 {pipeline} 的地址或執行位置改過：請重新預檢並發布', { id: action.id, pipeline: action.pipelineId }), 409, 'write_pipeline_changed');
      if (p) throw new RuleError(tr('{id} 沒有有效的發布審核：定義在發布後變過，或不是經這個服務發布的。請重新預檢並發布', { id: action.id }), 409, 'write_not_approved');
    }
    return { policy, pipeline };
  }

  /** 佔著這張目標表的記錄。 */
  holderOf(project, tableName, except = null) {
    for (const e of this.records.values()) if (e.id !== except && e.write.project === project && e.write.tableName === tableName && !RELEASED.has(e.dispatch.state)) return e;
    return null;
  }

  // ------------------------------------------------------------ 預覽與受理
  /** 不派發：算出會寫到哪裡、真正執行的 SQL 和交給 RPA 的入參。 */
  preview(action, inputs, { trial = action.enabled === false } = {}) {
    const { policy } = this.check(action, { trial });
    const r = resolveWriteRequest(action, policy, { inputs: inputs || {} }, { now: this.now(), confirm: false });
    const held = this.holderOf(r.target.project, r.target.tableName);
    return { target: r.target, sql: r.sql, sqlSha256: r.sqlSha256, source: r.source, partition: r.partition, limit: r.limit, sceneInputs: r.scene, usedBy: held ? held.id : null };
  }

  /** 受理一次寫入。全部同步核對通過後先佔住目標表，再落盤，最後才排隊派發。 */
  async request({ action, trial = false, body, principal, via = null }) {
    this.authorize(principal, action, { trial });
    const { policy, pipeline } = this.check(action, { trial });
    const r = resolveWriteRequest(action, policy, body, { now: this.now() });
    if (this.stopped) throw new RuleError(tr('服務正在停止，這次寫入沒有受理'), 503, 'write_unavailable');
    const held = this.holderOf(r.target.project, r.target.tableName);
    if (held) throw Object.assign(new RuleError(tr('目標表 {table} 已經由執行 {id} 提交過（{state}）：同一張表不能重複提交，請換一個表名', { table: `${r.target.project}.${r.target.tableName}`, id: held.id, state: tr(DISPATCH_STATES[held.dispatch.state]) }), 409, 'write_target_used'), { current: { executionId: held.id, state: held.state, dispatch: held.dispatch.state } });
    const now = this.now();
    const d = new Date(now);
    const id = `EX-${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}-w${crypto.randomBytes(4).toString('hex')}`;
    const rp = pipeline.rpa || {};
    const exec = {
      id, kind: 'write', trial: !!trial,
      actionId: action.id, actionName: action.name, actionHash: actionHash(action),
      policy: { id: policy.id, hash: policy.hash }, pipelineId: pipeline.id, pipelineHash: pipelineDigest(pipeline),
      write: { ...r.target, source: r.source, partition: r.partition, limit: r.limit, sqlSha256: r.sqlSha256 },
      expect: { outputs: policy.outputs }, followUp: policy.followUp,
      requestedBy: { kind: principal.kind, id: principal.id, name: principal.name || null, isAdmin: principal.isAdmin === true, via },
      callerInputs: r.callerInputs, sql: r.sql, inputs: r.scene,
      dispatch: { state: 'queued', at: null, attempts: [] },
      rpa: { sceneId: action.rpa.sceneId, expectedRevision: action.rpa.revision, contentHash: action.rpa.contentHash, idempotencyKey: `kb:${id}`, runId: null, revision: null, scenarioHash: null, status: null, stage: null, workerId: null, error: null, role: null, portalUrl: null, finishedAt: null },
      state: 'accepted', verdict: null, reason: null, detail: null, failures: null, result: null, lastError: null, attempts: 0,
      createdAt: iso(now), updatedAt: iso(now), submittedAt: null, finishedAt: null,
      timeoutSec: policy.timeoutSec, deadlineAt: iso(now + policy.timeoutSec * 1000),
      nextAt: null, pollMs: Math.max(this.minPollMs, rp.pollIntervalMs || 3000)
    };
    this.records.set(id, exec); // 從這裡起同一張表的並發請求都會 409
    try { await this.save(exec); } catch (err) {
      this.records.delete(id);
      await fs.rm(path.join(this.dir, `${id}.json`), { force: true }).catch(() => {});
      this.logger.error?.(`[write] ${tr('寫入記錄存不下來，沒有派發：{message}', { message: err.message })}`);
      throw new RuleError(tr('寫入記錄存不下來，這次沒有派發'), 503, 'write_record_failed');
    }
    exec.nextAt = this.now();
    this.audit(exec, 'accepted');
    queueMicrotask(() => this.tick());
    return exec;
  }

  /**
   * 人工核對「提交結果不明」的執行：用原來的冪等鍵再問一次 RPA。RPA 收到過就返回原來的運行，沒收到過才會真的開始；
   * 不會變成兩次。要有和執行一樣的權限，並重新輸入表名；定義、策略、審核也重新核對一遍。
   */
  async recover(id, { confirmWrite } = {}, principal) {
    const exec = this.get(id);
    const action = this.store.actions.get(exec.actionId);
    if (!action) throw new RuleError(tr('找不到 Action {id}', { id: exec.actionId }), 404, 'not_found');
    this.authorize(principal, action, { trial: exec.trial });
    if (exec.state !== 'unconfirmed' || this.busy.has(id)) throw new RuleError(tr('只有「提交結果不明」的執行需要核對'), 409, 'not_recoverable');
    if (confirmWrite !== exec.write.tableName) throw new RuleError(confirmWrite === undefined || confirmWrite === '' ? tr('要在頂層的 confirmWrite 重新輸入目標表名，才會執行寫入') : tr('confirmWrite 必須和 inputs.tableName 完全相同'), 400, confirmWrite === undefined || confirmWrite === '' ? 'confirm_write_required' : 'confirm_write_mismatch');
    this.check(action, { trial: exec.trial });
    if (actionHash(action) !== exec.actionHash) throw new RuleError(tr('{id} 的定義在這次執行之後改過，不能再用它核對：請到 RPA 查看原來的運行', { id: action.id }), 409, 'action_changed');
    const before = { state: exec.state, reason: exec.reason, detailMsg: exec.detailMsg, detail: exec.detail, finishedAt: exec.finishedAt, deadlineAt: exec.deadlineAt, recoveredBy: exec.recoveredBy };
    Object.assign(exec, { state: 'accepted', reason: null, detail: null, detailMsg: null, finishedAt: null, recoveredBy: { kind: principal.kind, id: principal.id, name: principal.name || null, isAdmin: principal.isAdmin === true, at: iso(this.now()) }, deadlineAt: iso(this.now() + exec.timeoutSec * 1000), nextAt: null });
    try { await this.save(exec); } catch {
      Object.assign(exec, before);
      throw new RuleError(tr('寫入記錄存不下來，這次沒有派發'), 503, 'write_record_failed');
    }
    exec.nextAt = this.now();
    this.audit(exec, 'recover');
    queueMicrotask(() => this.tick());
    return exec;
  }

  /** 已逾時但有運行 ID 的：再讀一次原來的運行（只讀，不會重送）。 */
  refresh(id) {
    const exec = this.get(id);
    if (exec.state !== 'expired' || !exec.rpa.runId) throw new RuleError(tr('只有已逾時且有運行 ID 的執行可以重新讀取原運行'), 409, 'not_refreshable');
    Object.assign(exec, { state: 'submitted', reason: null, detail: null, detailMsg: null, finishedAt: null, deadlineAt: iso(this.now() + exec.timeoutSec * 1000), nextAt: this.now() });
    this.save(exec).catch(err => this.warnSave(exec, err));
    queueMicrotask(() => this.tick());
    return exec;
  }

  // ------------------------------------------------------------ 排程
  tick() {
    if (this.stopped) return;
    const now = this.now();
    if (now - (this.prunedAt || 0) > 3600 * 1000) this.prune().catch(err => this.logger.warn?.(`[write] ${err.message}`));
    for (const exec of this.records.values()) {
      if (terminal(exec.state) || this.busy.has(exec.id) || exec.nextAt === null || exec.nextAt > now) continue;
      const sent = exec.dispatch.state === 'sent';
      if (!sent) {
        const max = this.store.pipelines.get(exec.pipelineId)?.rpa?.maxConcurrent || 2;
        const flying = [...this.records.values()].filter(e => e.pipelineId === exec.pipelineId && !terminal(e.state) && (e.dispatch.state === 'sent' || this.busy.has(e.id))).length;
        if (flying >= max) continue;
      }
      this.busy.add(exec.id);
      (sent ? this.poll(exec) : this.dispatch(exec))
        .catch(err => this.crashed(exec, err))
        .then(() => this.save(exec)).catch(err => this.warnSave(exec, err))
        .finally(() => {
          this.busy.delete(exec.id);
          if (terminal(exec.state)) for (const f of this.waiters.get(exec.id) || []) f();
        });
    }
  }

  async settle(maxMs = 5000) {
    const until = Date.now() + maxMs;
    while (Date.now() < until) {
      this.tick();
      if (!this.busy.size) return;
      await new Promise(r => setTimeout(r, 5));
    }
  }

  warnSave(exec, err) { this.logger.warn?.(`[write] ${tr('執行記錄 {id} 寫入失敗：{message}', { id: exec.id, message: err.message })}`); }

  crashed(exec, err) {
    this.logger.warn?.(`[write] ${exec.id}：${err.message}`);
    exec.lastError = err.message;
    // 送出前出錯：沒有派發；送出後出錯：只當作不明，絕不重送
    if (exec.dispatch.state === 'sending') this.unconfirmed(exec, 'submit_unknown');
    else if (exec.dispatch.state !== 'sent') this.block(exec, 'internal_error', err.message);
    else this.later(exec, true);
  }

  later(exec, backoff = false) {
    if (backoff) exec.nextAt = this.now() + Math.min(60000, this.backoffMs * 2 ** Math.min(6, Math.max(0, exec.attempts - 1)));
    else {
      exec.nextAt = this.now() + exec.pollMs;
      const max = this.store.pipelines.get(exec.pipelineId)?.rpa?.maxPollIntervalMs || 15000;
      exec.pollMs = Math.max(this.minPollMs, Math.min(max, Math.round(exec.pollMs * 1.5)));
    }
  }

  finish(exec, state, { verdict = null, reason = null, detail = null, ...rest } = {}) {
    const known = WRITE_REASONS[reason] || EXECUTION_REASONS[reason];
    Object.assign(exec, { state, verdict, reason, detailMsg: detail || (known ? msg(known) : reason), ...rest, finishedAt: iso(this.now()), nextAt: null });
    exec.detail = renderMessage(exec.detailMsg, SOURCE_LOCALE);
    this.audit(exec, 'finished');
  }

  /** 送出前被攔下：沒有派發，目標表可以再用。核對過程中（曾經不明）被攔下的仍是不明，目標表繼續鎖著。 */
  block(exec, reason, detail = null) {
    if (exec.dispatch.attempts.length) return this.unconfirmed(exec, reason, detail);
    exec.dispatch.state = 'blocked';
    this.finish(exec, 'rejected', { reason, detail });
  }

  unconfirmed(exec, reason, detail = null) {
    exec.dispatch.state = 'unknown';
    const last = exec.dispatch.attempts.at(-1);
    if (last && !last.outcome) last.outcome = 'unknown';
    this.finish(exec, 'unconfirmed', { reason, detail });
  }

  /** 派發前的重新核對（同步）：權限、定義、審核、策略、管道、期限。返回 null 或已經處理好（攔下）。 */
  recheck(exec) {
    const who = exec.recoveredBy || exec.requestedBy;
    const action = this.store.actions.get(exec.actionId);
    if (!action || actionHash(action) !== exec.actionHash || (action.enabled !== false) === exec.trial) return this.stopWith(exec, 'action_changed');
    try { this.authorize(this.principalOf(who), action, { trial: exec.trial }); } catch (err) { return this.stopWith(exec, 'write_unauthorized', err.message); }
    let found;
    try { found = this.check(action, { trial: exec.trial }); } catch (err) {
      const reason = err.code === 'pipeline_missing' ? 'pipeline_missing' : err.code === 'write_pipeline_changed' ? 'write_pipeline_changed' : err.code === 'write_not_approved' ? 'write_not_approved' : 'write_policy_changed';
      return this.stopWith(exec, reason, err.message);
    }
    if (found.policy.hash !== exec.policy.hash) return this.stopWith(exec, 'write_policy_changed');
    if (pipelineDigest(found.pipeline) !== exec.pipelineHash) return this.stopWith(exec, 'write_pipeline_changed');
    if (this.now() > Date.parse(exec.deadlineAt)) return this.stopWith(exec, 'deadline', msg(tk('等待派發超過 {n} 秒，沒有派發'), { n: exec.timeoutSec }));
    return { action, ...found };
  }

  stopWith(exec, reason, detail = null) {
    const known = WRITE_REASONS[reason] || EXECUTION_REASONS[reason];
    this.block(exec, reason, detail && known ? (typeof detail === 'string' ? [msg(known), detail] : detail) : detail);
    return null;
  }

  async dispatch(exec) {
    let ctx = this.recheck(exec);
    if (!ctx) return;
    exec.attempts += 1;
    const client = new RpaClient(ctx.pipeline, { env: this.env, fetchImpl: this.fetchImpl });
    const { sceneId, revision, contentHash } = ctx.action.rpa;
    // 1. 向 RPA 重新核對場景版本和契約（每次都讀，不用快取）；讀失敗可以重試，這時什麼都沒送出
    let contract;
    try {
      const scene = await client.scene(sceneId);
      if (scene.archived) return this.block(exec, 'scene_archived');
      if (!scene.publishedRevision) return this.block(exec, 'not_published');
      if (Number(scene.publishedRevision) !== revision) return this.block(exec, 'revision_changed', msg(tk('場景已發布 v{actual}，寫入策略批准的是 v{expected}'), { actual: scene.publishedRevision, expected: revision }));
      const read = await client.contract(sceneId, revision);
      if (read.revision.contentHash !== contentHash) return this.block(exec, 'revision_changed', msg(tk('v{n} 的內容雜湊與批准的不同'), { n: revision }));
      contract = read.contract;
      const problems = writeContractProblems(ctx.policy, contract, exec.inputs);
      if (problems.length) return this.block(exec, 'contract_changed', problems.map(p => p.text));
      if (contract.loginRole) {
        const roles = await client.roles().catch(() => null); // 讀不到時交給 RPA 判斷
        const role = (Array.isArray(roles) ? roles : roles?.roles || []).find(r => r.id === contract.loginRole);
        exec.rpa.role = contract.loginRole;
        if (role && (role.status === 'needs_login' || role.status === 'none')) return this.block(exec, 'needs_login', msg(tk('登入角色 {role} 需要人工登入；請在 RPA 登入後重試'), { role: contract.loginRole }));
      }
    } catch (err) {
      if (!(err instanceof RpaError)) throw err;
      exec.lastError = err.message;
      if (err.retryable) return this.later(exec, true); // 期限由 recheck 管
      return this.block(exec, err.code, err.message);
    }
    // 2. 記下「正在提交」並落盤，然後最後核對一次：等待期間收回的權限、改過的策略也擋得住
    const earlier = exec.dispatch.state;
    const attempt = { at: iso(this.now()), by: (exec.recoveredBy || exec.requestedBy).id, outcome: null };
    const unsend = () => { exec.dispatch.attempts.pop(); exec.dispatch.state = earlier; };
    exec.dispatch.attempts.push(attempt);
    exec.dispatch.state = 'sending';
    exec.dispatch.at = attempt.at;
    try { await this.save(exec); } catch (err) {
      unsend();
      return this.block(exec, 'internal_error', msg(tk('寫入記錄存不下來，沒有派發：{message}'), { message: err.message }));
    }
    unsend();
    ctx = this.recheck(exec);
    if (!ctx) return;
    // 3. 只送一次。只有 RPA 明確拒收（4xx）才算沒有派發；逾時、斷線、5xx、看不懂的回應都是「不明」
    exec.dispatch.attempts.push(attempt);
    exec.dispatch.state = 'sending';
    const rp = ctx.pipeline.rpa || {};
    let run;
    try {
      run = await client.createRun(sceneId, { inputs: exec.inputs, idempotencyKey: exec.rpa.idempotencyKey, expectedRevision: revision, ...(rp.target ? { target: rp.target } : {}), ...(rp.workerId ? { workerId: rp.workerId } : {}) });
      if (!run?.id) throw new RpaError(tr('RPA 沒有返回運行 ID'), { status: 200, code: 'rpa_bad_response' });
    } catch (err) {
      if (!(err instanceof RpaError)) throw err;
      exec.lastError = err.message;
      const refused = err.status >= 400 && err.status < 500 && ![408, 425].includes(err.status) && err.code !== 'rpa_bad_response';
      if (!refused || exec.dispatch.attempts.length > 1) return this.unconfirmed(exec, 'submit_unknown', [msg(WRITE_REASONS.submit_unknown), err.message]);
      attempt.outcome = 'refused';
      exec.dispatch.state = 'refused';
      return this.finish(exec, 'rejected', { reason: err.code === 'revision_mismatch' ? 'revision_changed' : err.code, detail: err.message });
    }
    attempt.outcome = 'sent';
    exec.dispatch.state = 'sent';
    exec.submittedAt = iso(this.now());
    exec.deadlineAt = iso(this.now() + exec.timeoutSec * 1000);
    this.absorb(exec, run, client);
    this.audit(exec, 'sent');
    this.follow(exec, run);
  }

  absorb(exec, run, client) {
    Object.assign(exec.rpa, { runId: run.id || exec.rpa.runId, revision: run.revision ?? exec.rpa.revision, scenarioHash: run.scenarioHash ?? exec.rpa.scenarioHash, status: run.status || exec.rpa.status, stage: run.stage ?? null, workerId: run.workerId ?? exec.rpa.workerId, error: run.error ?? null, finishedAt: run.finishedAt ?? null, portalUrl: client.portalUrl(run) || exec.rpa.portalUrl });
  }

  follow(exec, run) {
    if (run.finished || !['queued', 'running'].includes(run.status)) return this.judge(exec, run);
    exec.state = run.status === 'running' ? 'running' : 'submitted';
    if (this.now() > Date.parse(exec.deadlineAt)) return this.finish(exec, 'expired', { reason: 'deadline', detail: msg(tk('超過策略的逾時（{n} 秒），結果未知；運行 {run} 還沒結束，可稍後重新讀取'), { n: exec.timeoutSec, run: run.id }) });
    this.later(exec);
  }

  /** 只讀地跟進原來的運行；不取消、不重送。 */
  async poll(exec) {
    const pipeline = this.store.pipelines.get(exec.pipelineId);
    if (pipeline?.type !== 'rpa') return this.finish(exec, 'expired', { reason: 'pipeline_missing' });
    const client = new RpaClient(pipeline, { env: this.env, fetchImpl: this.fetchImpl });
    exec.attempts += 1;
    let run;
    try { run = await client.getRun(exec.rpa.runId); } catch (err) {
      if (!(err instanceof RpaError)) throw err;
      exec.lastError = err.message;
      if (err.status === 404) return this.finish(exec, 'expired', { reason: 'run_not_found' });
      if (err.retryable && this.now() <= Date.parse(exec.deadlineAt)) return this.later(exec);
      return this.finish(exec, 'expired', { reason: err.retryable ? 'deadline' : err.code, detail: err.message });
    }
    exec.lastError = null;
    this.absorb(exec, run, client);
    this.follow(exec, run);
  }

  /** 判定：運行通過、版本對得上、返回的目標逐項相等、任務實例 ID 非空，才算提交成功。不論結果如何，目標表都不再放開。 */
  judge(exec, run) {
    if (run.status !== 'passed') {
      const detail = [msg(tk('RPA 運行 {status}'), { status: run.status }), run.stage ? msg(tk('階段 {stage}'), { stage: run.stage }) : null, run.error || null].filter(Boolean);
      return this.finish(exec, 'done', { verdict: 'failed', reason: `rpa_${run.status}`, detail });
    }
    if (Number(run.revision) !== exec.rpa.expectedRevision || (run.scenarioHash && run.scenarioHash !== exec.rpa.contentHash)) return this.finish(exec, 'done', { verdict: 'mismatch', reason: 'revision_changed', detail: msg(tk('RPA 用了 v{actual}，寫入策略批准的是 v{expected}：請人工核對寫到了哪裡'), { actual: run.revision, expected: exec.rpa.expectedRevision }) });
    const checked = checkWriteOutput({ outputs: exec.expect.outputs }, exec.write, run.output && typeof run.output === 'object' ? run.output : {});
    if (!checked.ok) return this.finish(exec, 'done', { verdict: 'mismatch', reason: 'target_mismatch', failures: checked.failures, detail: checked.failures.map(f => msg(tk('{output}：期望 {expected}，實際 {actual}'), { output: f.output, expected: JSON.stringify(f.expected), actual: JSON.stringify(f.actual) })) });
    this.finish(exec, 'done', { verdict: 'submitted', result: { instanceId: checked.instanceId, project: exec.write.project, tableName: exec.write.tableName, lifecycleDays: exec.write.lifecycleDays }, detail: msg(tk('任務實例 {id} 已受理；最終狀態要用這個 ID 另外查詢'), { id: checked.instanceId }) });
  }
}

/** 給 API 返回的視圖。 */
export function writeView(exec) {
  const { nextAt, pollMs, detailMsg, expect, attempts, ...rest } = exec;
  const reason = WRITE_REASONS[exec.reason] || EXECUTION_REASONS[exec.reason];
  return {
    ...rest,
    stateName: EXECUTION_STATES[exec.state] ? tr(EXECUTION_STATES[exec.state].name) : exec.state,
    dispatch: { ...exec.dispatch, stateName: tr(DISPATCH_STATES[exec.dispatch.state]) },
    verdictText: WRITE_VERDICTS[exec.verdict] ? tr(WRITE_VERDICTS[exec.verdict]) : null,
    reasonText: reason ? tr(reason) : null,
    detailText: detailMsg ? renderMessage(detailMsg) : null,
    target: { itemId: null, itemKind: null, subjectId: null, objectId: null, objectName: null, locator: `${exec.write.project}.${exec.write.tableName}` },
    terminal: terminal(exec.state),
    statusUrl: `/api/v1/action-executions/${exec.id}`
  };
}
