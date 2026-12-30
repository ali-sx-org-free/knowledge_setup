// 取值服務（docs/design/fetch-actions.md §6、§10）：調用者入參解析（問題、客體、附件、可選值、預設）、
// 調用（HTTP 同步、RPA 經執行服務異步）、結果整理、快取與限流。動態值不作為知識存儲；取值記錄存在 DATA_DIR/executions。
import { RuleError } from '../store/validity.js';
import { tr } from '../i18n/index.js';
import { normalizeCallerInputs, normalizeResult, coerceInput, shapeResult, upperPattern, patternPrefix, patternMinLength } from '../store/fetch-spec.js';
import { templateRefs, parseLocator, actionHash } from '../store/rpa.js';
import { isContract, isNative, undeclared, inputsKey, sealInputs } from '../store/input-contract.js';
import { csvRows } from '../store/files.js';
import { EXECUTION_STATES, EXECUTION_REASONS, FETCH_VERDICTS, renderMessage, terminal } from './executions.js';

export const DEFAULT_PER_MINUTE = { rpa: 20, http: 120 };
const MAX_OPTIONS = 50;
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 調用者入參的規範形態（舊資料的 fromObjects 也轉成 from.objects）。
 * 直接推送到知識倉庫的契約入參寫錯了（invalid 是原因）：這個入參一律不接受，不能退回舊的規則。
 */
export function callerDefs(action) {
  try {
    const defs = normalizeCallerInputs(action.inputs || [], { contract: !!action.rpa, saved: true }).inputs;
    // RPA 取值保存時已把模板引用的入參標為必填；舊的 HTTP 取值按原樣
    return defs.map((d, i) => ({ ...d, required: action.inputs[i]?.required === true }));
  } catch (err) {
    return (action.inputs || []).map(d => ({ ...d, ...(isContract(d) ? { invalid: err.message } : {}), type: d.type || 'string', from: d.from || (d.fromObjects ? { objects: d.fromObjects } : undefined) }));
  }
}

/** 目錄和缺參數清單裡，契約入參另外給的約束；其他入參沒有這幾項。 */
const contractFields = d => (isContract(d) ? { nullable: d.nullable === true, ...(d.maxLength ? { maxLength: d.maxLength } : {}), ...(d.schema ? { schema: d.schema } : {}) } : {});
/** 給人看的、交給模型的參數：對象、陣列和長文字換成摘要。 */
export const shownInputs = (action, inputs) => sealInputs(action.inputs, inputs);
/** 一條參數問題：契約入參寫出是哪個欄位。 */
export const inputErrorText = e => (e.path ? `${e.path}：${e.message}` : e.message);

/** 取值 Action 的返回結果設定：新的 result，或舊的 output（單值）；都沒有時整個響應當作一條記錄。 */
export function resultSpec(action) {
  if (action.result) return action.result;
  if (action.output?.path) return normalizeResult(null, { legacyOutput: action.output });
  return { shape: 'record', maxRows: 1, primary: null, fields: [] };
}

/** 用到了客體（{locator.x}、{object.x}）的 Action，調用時要確定是哪個客體。 */
export function needsObject(action) {
  if (action.locator?.pattern) return true;
  return templateRefs([action.rpa?.inputs, action.request, action.check]).some(r => r.startsWith('object.') || r.startsWith('locator.'));
}

/** 服務端時區的「月-日 時:分」（引用標記用）。 */
export function shortTime(iso, tz = process.env.KNOWLEDGE_TZ || undefined) {
  if (!iso) return '';
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso));
  const g = k => parts.find(p => p.type === k)?.value || '';
  return `${g('month')}-${g('day')} ${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}`;
}

/** 在問題裡找一段整段符合格式的文字（前後不能緊貼字母數字）。 */
function findPattern(pattern, question) {
  let re;
  try { re = new RegExp(`(?<![A-Za-z0-9_])(?:${pattern})(?![A-Za-z0-9_])`, 'iu'); } catch { return null; }
  const m = re.exec(question);
  return m ? (upperPattern(pattern) ? m[0].toUpperCase() : m[0]) : null;
}

export class FetchService {
  /** access：誰能調用（services/fetch-access.js）；目錄、問答、直接調用、派發前和返回前都用它判定。 */
  constructor({ store, runner, executions, access, logger = console, now = () => Date.now() }) {
    Object.assign(this, { store, runner, executions, access, logger, now });
    this.cache = new Map();
    this.pendingCache = new Set();
    this.rate = new Map();
    this.files = new Map();
  }

  pipelineType(action) {
    return this.store.pipelines.get(action.pipelineId)?.type || null;
  }

  // ------------------------------------------------------------ 附件（CSV）：查表與可選值，只讀已發布版本
  async fileTable(fileId) {
    const lib = this.store.docs?.files;
    if (!lib?.has(fileId)) return null;
    const f = lib.get(fileId);
    if (f.meta.status !== '已發布' || !f.meta.version) return null;
    const key = `${fileId}|${f.meta.version}|${lib.publishedEtag(f)}`;
    if (this.files.has(key)) return this.files.get(key);
    try {
      const text = await lib.textOf(f, { version: f.meta.version });
      const page = csvRows(text, { limit: 5000 });
      const table = { id: fileId, name: f.meta.name, version: f.meta.version, columns: page.columns, rows: page.rows.map(r => Object.fromEntries(page.columns.map((c, i) => [c, r[i] ?? '']))) };
      for (const k of this.files.keys()) if (k.startsWith(`${fileId}|`)) this.files.delete(k);
      this.files.set(key, table);
      return table;
    } catch (err) {
      this.logger.warn?.(`[fetch] ${tr('附件 {id} 讀不到：{message}', { id: fileId, message: err.message })}`);
      return null;
    }
  }

  /** 返回欄位的附件查表：{ 欄位名: Map(代碼 → 名稱) }。 */
  async lookupsFor(result) {
    const out = {};
    for (const f of result?.fields || []) {
      if (!f.lookup) continue;
      const table = await this.fileTable(f.lookup.file);
      if (table) out[f.name] = new Map(table.rows.map(r => [String(r[f.lookup.key] ?? ''), String(r[f.lookup.show] ?? '')]).filter(([k, v]) => k && v));
    }
    return out;
  }

  /** 一個入參的可選值（最多 50 個）：可選值、登記的客體、附件裡的值，合併去重。 */
  async optionsFor(def) {
    const out = [];
    const sources = [];
    const add = o => { if (out.length < MAX_OPTIONS && !out.some(x => String(x.value) === String(o.value))) out.push(o); };
    if (def.enum) { sources.push({ type: 'enum' }); def.enum.forEach(v => add({ value: v, label: def.labels?.[String(v)] || String(v), source: 'enum' })); }
    if (def.type === 'boolean' && !def.enum) [true, false].forEach(v => add({ value: v, label: String(v), source: 'enum' }));
    if (def.from?.objects) {
      const objs = [...this.store.objects.values()].filter(o => o.category === def.from.objects && o.status !== '下線');
      sources.push({ type: 'objects', category: def.from.objects, count: objs.length });
      objs.forEach(o => add({ value: o.locator || o.name, label: o.name, source: 'object', objectId: o.id }));
    }
    if (def.from?.file) {
      const table = await this.fileTable(def.from.file);
      if (table) {
        sources.push({ type: 'file', fileId: table.id, name: table.name, version: table.version, count: table.rows.length });
        const labelCol = (def.from.match || []).find(c => c !== def.from.value) || def.from.value;
        table.rows.forEach(r => { const v = r[def.from.value]; if (v) add({ value: v, label: r[labelCol] || v, source: 'file' }); });
      }
    }
    return { options: out, sources };
  }

  /** 調用者給的值 → 規範的值：客體名稱、附件裡的名稱換成代碼；最後按宣告轉型檢查。原生入參按契約檢查，原樣返回。 */
  async resolveValue(def, raw) {
    if (def.invalid) throw new RuleError(tr('入參 {name} 的契約不能用：{reason}', { name: def.name, reason: def.invalid }), 409, 'input_contract_invalid');
    if (raw === null || isNative(def)) return coerceInput(def, raw, { now: this.now() });
    let v = typeof raw === 'string' ? raw.trim() : raw;
    let found = !def.from;
    if (def.from && def.type !== 'list') {
      const s = String(v);
      if (def.from.objects) {
        const o = [...this.store.objects.values()].find(x => x.category === def.from.objects && x.status !== '下線' && (x.name === s || x.locator === s || x.id === s));
        if (o) { v = o.locator || o.name; found = true; }
      }
      if (!found && def.from.file) {
        const table = await this.fileTable(def.from.file);
        const row = table?.rows.find(r => (def.from.match || [def.from.value]).some(c => String(r[c] ?? '').toLowerCase() === s.toLowerCase()));
        if (row) { v = row[def.from.value]; found = true; }
      }
      if (!found && !def.pattern && !def.enum) throw new RuleError(tr('參數 {name} 的值「{value}」不在可選值裡', { name: def.label || def.name, value: s }), 400, 'invalid_input');
    }
    return coerceInput(def, v, { now: this.now() });
  }

  /** 從問題裡找一個入參的值：格式、可選值的名稱、客體名稱、附件裡的名稱、日期詞。 */
  async fromQuestion(def, question) {
    const q = String(question || '');
    if (def.pattern) {
      const hit = findPattern(def.pattern, q);
      if (hit) return { value: hit, source: 'question' };
    }
    if (def.enum) {
      const named = def.enum.map(v => [v, def.labels?.[String(v)] || String(v)]).flatMap(([v, l]) => [[v, l], [v, String(v)]]).filter(([, l]) => l.length >= 2 && q.includes(l)).sort((a, b) => b[1].length - a[1].length)[0];
      if (named) return { value: named[0], source: 'enum' };
    }
    if (def.from?.objects) {
      const o = [...this.store.objects.values()].filter(x => x.category === def.from.objects && x.status !== '下線' && (q.includes(x.name) || (x.locator && x.locator.length >= 3 && new RegExp(`(?<![A-Za-z0-9_])${esc(x.locator)}(?![A-Za-z0-9_])`, 'i').test(q)))).sort((a, b) => b.name.length - a.name.length)[0];
      if (o) return { value: o.locator || o.name, source: 'object', via: o.id };
    }
    if (def.from?.file) {
      const table = await this.fileTable(def.from.file);
      let best = null;
      for (const r of table?.rows || []) {
        for (const c of def.from.match || [def.from.value]) {
          const cell = String(r[c] ?? '');
          if (cell.length < 2) continue;
          const hit = /^[\x20-\x7e]+$/.test(cell) ? new RegExp(`(?<![A-Za-z0-9_])${esc(cell)}(?![A-Za-z0-9_])`, 'i').test(q) : q.includes(cell);
          if (hit && (!best || cell.length > best.len)) best = { value: r[def.from.value], len: cell.length };
        }
      }
      if (best) return { value: best.value, source: 'file', via: def.from.file };
    }
    if (def.type === 'date') {
      const word = ['今天', '今日', '昨天', '昨日', '前天', 'today', 'yesterday'].find(w => q.toLowerCase().includes(w));
      if (word) return { value: word, source: 'question' };
      const m = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.exec(q);
      if (m) return { value: m[0], source: 'question' };
    }
    return null;
  }

  /**
   * 解析調用者入參：先用調用者給的值，再從問題裡找，最後用預設值。
   * 契約入參：明確給的 null、空字串都是值，按宣告檢查；對象、陣列和長文字不從問題裡猜；沒宣告的入參名拒絕。
   * 返回 { inputs, sources, missing（帶可選值）, errors（契約入參逐項帶 path、code、實際長度或個數和上限） }。
   */
  async resolveInputs(action, { given = {}, question = null } = {}) {
    const inputs = {};
    const sources = {};
    const missing = [];
    const defs = callerDefs(action);
    const errors = undeclared(defs, given);
    for (const def of defs) {
      const contract = isContract(def);
      const raw = given && Object.hasOwn(given, def.name) ? given[def.name] : undefined;
      let done = false;
      if (raw !== undefined && (raw !== null || contract) && (raw !== '' || isNative(def))) {
        try { inputs[def.name] = await this.resolveValue(def, raw); sources[def.name] = { source: 'given' }; done = true; } catch (err) {
          const at = { name: def.name, label: def.label || def.name };
          errors.push(...(err.problems || [{ message: err.message }]).map(p => ({ ...p, ...at })));
          if (contract) continue;
        }
      } else if (question && !isNative(def)) {
        const hit = await this.fromQuestion(def, question);
        if (hit) {
          try { inputs[def.name] = await this.resolveValue(def, hit.value); sources[def.name] = { source: hit.source, via: hit.via || null, raw: hit.value }; done = true; } catch { /* 抽出的值不符合要求：丟棄 */ }
        }
      }
      if (!done && def.default !== undefined) {
        try { inputs[def.name] = await this.resolveValue(def, def.default); sources[def.name] = { source: 'default' }; done = true; } catch { /* 預設值不符合要求 */ }
      }
      if (!done && def.required) {
        const { options, sources: from } = await this.optionsFor(def);
        missing.push({ name: def.name, label: def.label || def.name, type: def.type, pattern: def.pattern || null, example: def.example ?? null, options, from, ...contractFields(def) });
      }
    }
    return { inputs, sources, missing, errors };
  }

  /** 調用者能用的取值 Action：已啟用、有權限（角色夠，或單獨授權給這把金鑰）。 */
  usable(principal) {
    return [...this.store.actions.values()].filter(a => a.kind === '取值' && a.enabled !== false && this.access.decide(a, principal).ok);
  }

  /**
   * 格式命中（§7.2）：問題裡有一段文字整段符合某個取值 Action 必填入參的格式。
   * 只有帶固定前綴（至少 2 個字元）、或至少 6 個字元的格式才參與，避免誤命中。
   */
  formatHits(question, principal) {
    return this.formatMatches(this.usable(principal), question);
  }

  /** 問題裡有某個取值 Action 的參數格式，但調用者沒有權限用它：答案要說是沒有權限，不能說沒有資料。 */
  deniedByFormat(question, principal) {
    const denied = [...this.store.actions.values()].filter(a => a.kind === '取值' && a.enabled !== false && !this.access.decide(a, principal).ok);
    return this.formatMatches(denied, question).length > 0;
  }

  formatMatches(actions, question) {
    const out = [];
    for (const a of actions) {
      for (const d of callerDefs(a)) {
        if (!d.required || !d.pattern || isNative(d)) continue;
        if (patternPrefix(d.pattern).length < 2 && patternMinLength(d.pattern) < 6) continue;
        const v = findPattern(d.pattern, question);
        if (v) { out.push({ action: a, input: d.name, value: v }); break; }
      }
    }
    return out;
  }

  /**
   * 確定客體：給了 objectId 就用它（要掛著這個 Action，負責人試取值除外）；Action 用到客體而只掛在一個客體上時用那個；
   * 否則看問題裡出現了哪個客體的名稱或定位。返回 { object, missing }。
   * allowed：單獨授權只包含這幾個客體（null 表示不限），其餘的不能用，也不列在可選值裡。
   */
  pickObject(action, { objectId = null, question = null, owner = false, allowed = null } = {}) {
    const attached = this.store.attachedObjects(action.id).filter(o => !allowed || allowed.includes(o.id));
    if (objectId) {
      const o = this.store.getObject(objectId);
      if (!owner && !attached.some(x => x.id === o.id)) throw new RuleError(tr('Action {id} 沒有掛在客體 {object} 上', { id: action.id, object: o.id }), 422, 'action_not_attached');
      if (o.status === '下線') throw new RuleError(tr('客體 {id} 已下線', { id: o.id }), 409, 'object_offline');
      return { object: o, missing: null };
    }
    if (!needsObject(action)) return { object: attached.length === 1 ? attached[0] : null, missing: null };
    if (attached.length === 1) return { object: attached[0], missing: null };
    if (question) {
      const q = String(question).toLowerCase();
      const hits = attached.filter(o => q.includes(o.name.toLowerCase()) || (o.locator && (q.includes(o.locator.toLowerCase()) || q.includes(String(o.locator).split(/[./]/).pop().toLowerCase()))));
      if (hits.length === 1) return { object: hits[0], missing: null };
    }
    return { object: null, missing: { name: '_object', label: tr('客體'), type: 'object', options: attached.slice(0, MAX_OPTIONS).map(o => ({ value: o.id, label: o.name, sub: o.locator || null, source: 'object' })), from: [{ type: 'attached', count: attached.length }] } };
  }

  /** 調用前的檢查與參數解析（不調用）。 */
  async prepare(action, { inputs = {}, objectId = null, question = null, principal, dryRun = false } = {}) {
    if (!action) throw new RuleError(tr('Action 不存在'), 404, 'not_found');
    if (action.kind !== '取值') throw new RuleError(tr('{id} 不是取值 Action', { id: action.id }), 400, 'not_fetch_action');
    if (action.enabled === false && !dryRun) throw new RuleError(tr('Action {id} 未啟用', { id: action.id }), 422, 'action_disabled');
    const wanted = inputs?._object || objectId;
    const access = this.access.require(action, principal, { objectId: needsObject(action) ? wanted : null });
    const owner = !!(principal?.isAdmin || principal?.role === 'owner');
    const picked = this.pickObject(action, { objectId: wanted, question, owner: owner && dryRun, allowed: access.objects });
    if (picked.object && action.locator?.pattern) parseLocator(action, picked.object.locator);
    const resolved = await this.resolveInputs(action, { given: inputs, question });
    if (picked.missing) resolved.missing.unshift(picked.missing);
    return { action, object: picked.object, ...resolved };
  }

  cacheKey(action, object, inputs) {
    return `${action.id}|${actionHash(action)}|${object?.id || ''}|${inputsKey(action.inputs, inputs)}`;
  }

  cacheGet(action, key) {
    const sec = action.cacheSec ?? 60;
    const hit = this.cache.get(key);
    if (!hit || sec <= 0 || this.now() - hit.at > sec * 1000) return null;
    return { ...hit.view, cached: true, cachedAt: hit.view.fetchedAt, cacheSec: sec };
  }

  cacheSet(action, key, view) {
    if ((action.cacheSec ?? 60) <= 0) return;
    if (this.cache.size > 2000) for (const k of [...this.cache.keys()].slice(0, 500)) this.cache.delete(k);
    this.cache.set(key, { at: this.now(), view });
  }

  /** RPA 在調用等待的時間內沒跑完：跑完後再放進快取（同一個執行只登記一次）。 */
  cacheWhenDone(action, key, executionId) {
    if (this.pendingCache.has(executionId)) return;
    this.pendingCache.add(executionId);
    this.executions.onFinish(executionId, exec => {
      this.pendingCache.delete(executionId);
      if (!exec) return;
      const view = this.view(exec, action);
      if (view.terminal && !view.error) this.cacheSet(action, key, view);
    });
  }

  /** 限流：每把金鑰對每個 Action 每分鐘最多 limits.perMinute 次（RPA 預設 20、HTTP 預設 120）；快取命中不計。 */
  checkRate(action, principal) {
    const limit = action.limits?.perMinute || (this.pipelineType(action) === 'rpa' ? DEFAULT_PER_MINUTE.rpa : DEFAULT_PER_MINUTE.http);
    const key = `${principal?.id || 'anonymous'}|${action.id}`;
    const now = this.now();
    const list = (this.rate.get(key) || []).filter(t => now - t < 60000);
    if (list.length >= limit) throw new RuleError(tr('調用太頻繁：{id} 每分鐘最多 {n} 次，請稍後再試', { id: action.id, n: limit }), 429, 'rate_limited');
    list.push(now);
    this.rate.set(key, list);
  }

  /**
   * 調用一個取值 Action。返回 { done, view, execution?, deduped? }：
   *   done = true  已有結果（view 是 §6.4 的格式；失敗時 view.error 有原因，不給數值）；
   *   done = false RPA 還在執行（view.state 是排隊中、執行中…），之後讀 execution 或等問答輪詢。
   * 參數不全時 400 missing_inputs（帶 missing 與可選值）。adhoc 是編輯器裡還沒保存的配置（只限負責人試取值）。
   */
  async invoke(actionId, { inputs = {}, objectId = null, wait = 0, askId = null, dryRun = false, adhoc = null, question = null } = {}, principal) {
    const action = adhoc || this.store.actions.get(actionId);
    if (!action) throw new RuleError(tr('Action {id} 不存在', { id: actionId }), 404, 'not_found');
    const p = await this.prepare(action, { inputs, objectId, question, principal, dryRun });
    if (p.errors.length) throw Object.assign(new RuleError(p.errors.map(inputErrorText).join(tr('；')), 400, 'invalid_input'), { errors: p.errors });
    if (p.missing.length) throw Object.assign(new RuleError(tr('缺少參數：{list}', { list: p.missing.map(d => d.label).join(tr('、')) }), 400, 'missing_inputs'), { missing: p.missing });
    return this.run(p, { wait, askId, dryRun, adhoc: !!adhoc }, principal);
  }

  /** prepare 之後的調用（問答在規劃時已經 prepare 過）。 */
  async run(p, { wait = 0, askId = null, dryRun = false, adhoc = false } = {}, principal) {
    const { action, object, inputs } = p;
    const access = this.recheck(action, principal, { object, dryRun });
    const key = this.cacheKey(action, object, inputs);
    if (!dryRun) {
      const hit = this.cacheGet(action, key);
      if (hit) {
        this.executions?.share(hit.executionId, principal, { access: access.by, via: 'cache' });
        return { done: true, view: hit };
      }
      this.checkRate(action, principal);
    }
    const type = this.pipelineType(action);
    if (type === 'rpa') {
      if (!this.executions) throw new RuleError(tr('RPA 執行服務未啟動'), 503, 'executions_unavailable');
      const { execution, deduped } = this.executions.startFetch({ action, object, inputs, principal, access, dryRun, askId, adhoc });
      const e = wait > 0 ? await this.executions.waitFor(execution.id, wait * 1000) : execution;
      const view = this.view(e, action);
      if (!dryRun) {
        if (view.terminal) { if (!view.error) this.cacheSet(action, key, view); }
        else this.cacheWhenDone(action, key, e.id);
      }
      this.recheck(action, principal, { object, dryRun });
      return { done: view.terminal, view, execution: e, deduped };
    }
    const spec = resultSpec(action);
    const r = await this.runner.execute(action, { inputs, object });
    const request = { url: r.url, status: r.status, durationMs: r.durationMs };
    let exec;
    if (!r.ok) {
      exec = this.executions.recordSync({ action, object, inputs, principal, access, askId, dryRun, verdict: 'failed', reason: 'http_failed', detail: r.error ? tr('取值失敗（HTTP {status}）：{error}', { status: r.status, error: r.error }) : tr('取值失敗（HTTP {status}）', { status: r.status }), request });
    } else {
      let result;
      try {
        result = shapeResult(spec, r.body, { lookups: await this.lookupsFor(spec), legacyValue: !action.result && action.output?.path ? r.value : undefined });
      } catch (err) {
        exec = this.executions.recordSync({ action, object, inputs, principal, access, askId, dryRun, verdict: 'failed', reason: 'result_invalid', detail: err.message, request });
      }
      if (!exec) exec = this.executions.recordSync({ action, object, inputs, principal, access, askId, dryRun, verdict: result.empty ? 'empty' : 'ok', detail: result.empty ? tr('查無資料') : tr('取到 {n} 行', { n: result.rowCount }), result, request });
    }
    const view = { ...this.view(exec, action), pipeline: r.pipeline, durationMs: r.durationMs };
    if (!view.error && !dryRun) this.cacheSet(action, key, view);
    this.recheck(action, principal, { object, dryRun });
    return { done: true, view, execution: exec };
  }

  /**
   * 派發前、返回結果前再核對一次：等模型、等管道的這段時間裡，金鑰可能停用、授權可能收回、Action 可能改了。
   * 按 Action 目前的內容判斷；靠單獨授權的，要調用的這一份定義也要和授權的一致。試取值（dryRun）的配置可能還沒保存，用原來那份。
   */
  recheck(action, principal, { object = null, dryRun = false } = {}) {
    const current = dryRun ? action : this.store.actions.get(action.id);
    const access = this.access.require(current, principal, { objectId: needsObject(action) ? object?.id : null });
    const definition = this.access.definitionOf(action);
    if (access.by === 'grant' && access.definition !== definition) throw new RuleError(tr('無權調用此 Action'), 403, 'forbidden');
    return { by: access.by, definition };
  }

  /** 排隊中的取值還能派發嗎：發起它的、和它合併的金鑰裡，至少有一把現在還能調用。 */
  canDispatch(exec) {
    const callers = [exec.requestedBy, ...(exec.sharedWith || [])];
    if (exec.dryRun) return callers.some(c => this.access.decide(exec.adhoc || this.store.actions.get(exec.actionId), c).ok);
    return callers.some(c => this.access.stillAllowed({ actionId: exec.actionId, objectId: exec.target?.objectId, definition: exec.access?.definition }, c));
  }

  /** 這條取值記錄的結果現在還能給這個身份嗎（輪詢、問答記錄）：權限收回後，已經取到的也不再返回。 */
  canRead(exec, principal) {
    return this.access.stillAllowed({ actionId: exec.actionId, objectId: exec.target?.objectId, definition: exec.access?.definition }, principal);
  }

  /** 一次取值的視圖（§6.4）。舊的 value、unit、label 照樣返回（value 是主值）。 */
  view(exec, action = null) {
    const a = action || this.store.actions.get(exec.actionId) || {};
    const pipeline = this.store.pipelines.get(exec.pipelineId);
    const fin = terminal(exec.state);
    const okState = fin && exec.state === 'done' && (exec.verdict === 'ok' || exec.verdict === 'empty');
    const r = okState ? exec.result : null;
    const state = !fin ? exec.state : exec.state === 'done' ? (okState ? 'done' : 'failed') : exec.state;
    const stateName = state === 'failed' ? tr(FETCH_VERDICTS.failed) : state === 'done' ? tr(FETCH_VERDICTS[exec.verdict] || EXECUTION_STATES.done.name) : EXECUTION_STATES[state] ? tr(EXECUTION_STATES[state].name) : state;
    const reasonText = exec.reason && EXECUTION_REASONS[exec.reason] ? tr(EXECUTION_REASONS[exec.reason]) : null;
    const detailText = exec.detailMsg !== undefined ? renderMessage(exec.detailMsg) : exec.detail ?? null;
    const spec = resultSpec(a);
    const pf = r?.primary ? (spec.fields || []).find(f => f.name === r.primary.field) : (spec.fields || [])[0];
    const view = {
      actionId: exec.actionId,
      name: exec.actionName || a.name || exec.actionId,
      state,
      stateName,
      terminal: fin,
      inputs: exec.callerInputs || {},
      objectId: exec.target?.objectId || null,
      fetchedAt: fin ? exec.finishedAt : null,
      startedAt: exec.createdAt,
      cached: false,
      source: { pipelineId: exec.pipelineId, pipeline: pipeline?.name || exec.pipelineId, type: pipeline?.type || null, runId: exec.rpa?.runId || null, portalUrl: exec.rpa?.portalUrl || null },
      executionId: exec.id,
      cite: null,
      value: null,
      unit: pf?.unit || a.output?.unit || null,
      label: pf?.label || a.output?.label || null
    };
    if (r) {
      Object.assign(view, { shape: r.shape, fields: r.fields, record: r.record ?? null, rows: r.rows, display: r.display, primary: r.primary || null, rowCount: r.rowCount, truncated: !!r.truncated, empty: !!r.empty, observedAt: r.observedAt || null, ...(r.unfiltered ? { unfiltered: true, columns: r.columns } : {}), ...(r.purged ? { purged: true } : {}) });
      view.value = r.shape === 'value' ? r.value : r.primary?.value ?? null;
      view.cite = `〔${exec.actionId}·${tr('實時')}·${shortTime(exec.finishedAt)}〕`;
    } else if (fin) {
      view.error = [reasonText, detailText && detailText !== reasonText ? detailText : null].filter(Boolean).join(tr('；')) || tr('取值失敗');
      view.reason = exec.reason || null;
    }
    return view;
  }

  /** 智能體查的取值目錄（§10）：名稱、說明、能回答的問題、入參（含可選值和格式）、返回欄位；不含 SQL 和場景細節。 */
  async catalog(principal) {
    const out = [];
    for (const a of this.usable(principal)) {
      const inputs = [];
      for (const d of callerDefs(a)) {
        const { options } = d.enum || d.from || d.type === 'boolean' ? await this.optionsFor(d) : { options: null };
        inputs.push({ name: d.name, label: d.label || d.name, type: d.type, required: !!d.required, pattern: d.pattern || null, example: d.example ?? null, default: d.default ?? null, options, ...contractFields(d) });
      }
      const spec = resultSpec(a);
      const { objects: allowed } = this.access.decide(a, principal);
      const objects = needsObject(a) ? this.store.attachedObjects(a.id).filter(o => !allowed || allowed.includes(o.id)).map(o => ({ id: o.id, name: o.name, locator: o.locator || null })) : [];
      out.push({
        id: a.id, name: a.name, description: a.description || null, source: this.pipelineType(a) === 'rpa' ? 'rpa' : 'http',
        answers: a.answers || { questions: [], keywords: [] }, inputs, objects,
        result: { shape: spec.shape, maxRows: spec.maxRows, fields: (spec.fields || []).filter(f => !f.private).map(f => ({ name: f.name, label: f.label || null, type: f.type, unit: f.unit || null })) },
        cacheSec: a.cacheSec ?? 60, async: this.pipelineType(a) === 'rpa'
      });
    }
    return out;
  }
}
