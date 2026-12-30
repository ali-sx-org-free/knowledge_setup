// 受控寫入的可信策略（docs/api/action-write.md §3）。
// 策略是伺服器上的一個檔案（KNOWLEDGE_WRITE_POLICY_FILE），由運維放置，不在知識倉庫裡，也沒有接口能改：
// 能推送知識倉庫、能調用 API 的人都不能改它。讀不到、格式不對、摘要對不上時沒有任何策略可用，寫入一律拒絕。
import fs from 'node:fs';
import crypto from 'node:crypto';
import YAML from 'yaml';
import { RuleError } from './validity.js';
import { tr } from '../i18n/index.js';
import { DEFAULT_FUNCTIONS, wholePattern } from './write-sql.js';

// 摘要按寫進知識倉庫的形態算（空值、空列表、空對象不存），重新載入之後不變
const blank = v => v === null || v === undefined || (typeof v === 'object' && !Object.values(v).some(x => !blank(x)));
const canonical = v => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).filter(k => !blank(v[k])).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
export const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
export const digestOf = value => sha256(canonical(value));

/** 策略可以交給場景入參的值；調用者只給得了表名和查詢參數，其餘都是策略定的。 */
export const WRITE_REFS = ['write.project', 'write.tableName', 'write.lifecycleDays', 'write.sql'];
const TEMPLATE = /\{([^{}]*)\}/g;
const SCALAR = ['string', 'number', 'boolean'];
/** 目標表名、專案名、來源表名的基本格式（策略的 tablePattern 之外另外要滿足）。 */
export const TABLE_RE = /^[a-z][a-z0-9_]{2,127}$/;
const PROJECT_RE = /^[a-z][a-z0-9_]{1,63}$/;
const SOURCE_RE = /^(?:[a-z][a-z0-9_]{1,63}\.)?[a-z][a-z0-9_]{1,127}$/;
const COLUMN_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const OUTPUT_RE = /^[A-Za-z_][\w.]{0,127}$/;

class PolicyError extends Error {}
const fail = (at, text) => { throw new PolicyError(`${at}：${text}`); };

function object(v, at, keys) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(at, tr('必須是對象'));
  const unknown = Object.keys(v).filter(k => !keys.includes(k));
  if (unknown.length) fail(at, tr('不認識的欄位 {list}', { list: unknown.join(', ') }));
  return v;
}
function text(v, at, re = /\S/) {
  if (typeof v !== 'string' || !re.test(v)) fail(at, tr('必填，或格式不對'));
  return v;
}
function int(v, at, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) fail(at, tr('必須是 {min} 到 {max} 的整數', { min, max }));
  return v;
}
/** 整段匹配的正則：必須以 ^ 開頭、$ 結尾，不能用 | 在最外層分支（^a|b$ 只錨定了一半）。 */
function anchored(v, at) {
  text(v, at);
  if (!/^\^.*\$$/s.test(v) || /\\\$$/.test(v)) fail(at, tr('正則必須以 ^ 開頭、以 $ 結尾'));
  let depth = 0;
  let cls = false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === '\\') { i++; continue; }
    if (cls) { if (c === ']') cls = false; continue; }
    if (c === '[') cls = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '|' && depth === 0) fail(at, tr('正則的最外層不能用 |：請放進括號'));
  }
  try { new RegExp(v, 'u'); } catch (err) { fail(at, tr('不是合法的正則：{message}', { message: err.message })); }
  return v;
}

const OUTPUT_KEYS = ['project', 'tableName', 'lifecycleDays', 'accepted', 'instanceId'];
const ENTRY_KEYS = ['id', 'name', 'pipelineId', 'sceneId', 'revision', 'contentHash', 'inputs', 'outputs', 'target', 'query', 'timeoutSec', 'followUp'];

function normalizeEntry(e, i) {
  const at = `policies[${i}]`;
  object(e, at, ENTRY_KEYS);
  const inputs = object(e.inputs, `${at}.inputs`, Object.keys(e.inputs || {}));
  const refs = new Set();
  for (const [k, v] of Object.entries(inputs)) {
    if (!SCALAR.includes(typeof v)) fail(`${at}.inputs.${k}`, tr('必須是字串、數字或布林值'));
    if (typeof v !== 'string') continue;
    for (const m of v.matchAll(TEMPLATE)) {
      if (!WRITE_REFS.includes(m[1])) fail(`${at}.inputs.${k}`, tr('不認識的變量 {ref}，可用：{list}', { ref: `{${m[1]}}`, list: WRITE_REFS.map(r => `{${r}}`).join(' ') }));
      refs.add(m[1]);
    }
  }
  // 專案、表名、生命週期、查詢都要真的交給場景：少一項就等於由場景自己決定，策略管不到
  for (const r of WRITE_REFS) if (!refs.has(r)) fail(`${at}.inputs`, tr('沒有把 {ref} 交給場景', { ref: `{${r}}` }));
  const o = object(e.outputs, `${at}.outputs`, OUTPUT_KEYS);
  const accepted = object(o.accepted, `${at}.outputs.accepted`, ['output', 'equals']);
  if (!SCALAR.includes(typeof accepted.equals)) fail(`${at}.outputs.accepted.equals`, tr('必須是字串、數字或布林值'));
  const target = object(e.target, `${at}.target`, ['project', 'tablePattern', 'lifecycleDays']);
  const tablePattern = anchored(target.tablePattern, `${at}.target.tablePattern`);
  // 限定的命名空間：開頭至少 4 個固定字元，不能是「什麼表都行」
  if (!/^\^[a-z][a-z0-9_]{3,}/.test(tablePattern)) fail(`${at}.target.tablePattern`, tr('要以至少 4 個固定的小寫字元開頭，把新表限定在一個命名空間內，例如 {example}', { example: '^demo_result_[0-9]{3}$' }));
  const q = object(e.query, `${at}.query`, ['sources', 'maxLength', 'maxRows', 'functions', 'callerSql', 'sha256', 'sqlPattern']);
  if (!Array.isArray(q.sources) || !q.sources.length) fail(`${at}.query.sources`, tr('至少要有一張來源表'));
  const sources = q.sources.map((s, j) => {
    const p = `${at}.query.sources[${j}]`;
    object(s, p, ['table', 'partition', 'partitionPattern']);
    return { table: text(s.table, `${p}.table`, SOURCE_RE), partition: text(s.partition, `${p}.partition`, COLUMN_RE), partitionPattern: anchored(s.partitionPattern, `${p}.partitionPattern`) };
  });
  const functions = q.functions === undefined ? DEFAULT_FUNCTIONS : q.functions;
  if (!Array.isArray(functions) || functions.some(f => typeof f !== 'string' || !COLUMN_RE.test(f))) fail(`${at}.query.functions`, tr('必須是函數名的列表'));
  if (q.callerSql !== undefined && typeof q.callerSql !== 'boolean') fail(`${at}.query.callerSql`, tr('必須是 true 或 false'));
  if (q.sha256 !== undefined && (!Array.isArray(q.sha256) || !q.sha256.length || q.sha256.some(h => !/^[0-9a-f]{64}$/.test(h)))) fail(`${at}.query.sha256`, tr('必須是 SHA-256 的列表'));
  if (q.sqlPattern !== undefined) {
    text(q.sqlPattern, `${at}.query.sqlPattern`);
    try { wholePattern(q.sqlPattern); } catch (err) { fail(`${at}.query.sqlPattern`, tr('不是合法的正則：{message}', { message: err.message })); }
  }
  let followUp = null;
  if (e.followUp !== undefined) {
    const f = object(e.followUp, `${at}.followUp`, ['actionId', 'input']);
    followUp = { actionId: text(f.actionId, `${at}.followUp.actionId`, /^ACT-\d+$/), input: text(f.input, `${at}.followUp.input`, COLUMN_RE) };
  }
  const entry = {
    id: text(e.id, `${at}.id`, /^[\w-]{2,64}$/),
    name: typeof e.name === 'string' && e.name.trim() ? e.name.trim() : e.id,
    pipelineId: text(e.pipelineId, `${at}.pipelineId`, /^P-\d+$/),
    sceneId: text(e.sceneId, `${at}.sceneId`),
    revision: int(e.revision, `${at}.revision`, 1, 1e9),
    contentHash: text(e.contentHash, `${at}.contentHash`),
    inputs: { ...inputs },
    outputs: { project: text(o.project, `${at}.outputs.project`, OUTPUT_RE), tableName: text(o.tableName, `${at}.outputs.tableName`, OUTPUT_RE), lifecycleDays: text(o.lifecycleDays, `${at}.outputs.lifecycleDays`, OUTPUT_RE), instanceId: text(o.instanceId, `${at}.outputs.instanceId`, OUTPUT_RE), accepted: { output: text(accepted.output, `${at}.outputs.accepted.output`, OUTPUT_RE), equals: accepted.equals } },
    target: { project: text(target.project, `${at}.target.project`, PROJECT_RE), tablePattern, lifecycleDays: int(target.lifecycleDays, `${at}.target.lifecycleDays`, 1, 366) },
    query: { sources, maxLength: int(q.maxLength, `${at}.query.maxLength`, 20, 20000), maxRows: int(q.maxRows, `${at}.query.maxRows`, 1, 10000000), functions: [...functions], callerSql: q.callerSql === true, sha256: q.sha256 ? [...q.sha256] : null, sqlPattern: q.sqlPattern ?? null },
    timeoutSec: int(e.timeoutSec, `${at}.timeoutSec`, 10, 86400),
    followUp
  };
  return { ...entry, hash: digestOf(entry) };
}

/** 策略檔的最外層：版本、策略列表、不批准的寫入場景。 */
function readDoc(raw) {
  let doc;
  try { doc = YAML.parse(raw); } catch (err) { throw new PolicyError(tr('不是合法的 YAML 或 JSON：{message}', { message: err.message })); }
  object(doc, 'policy', ['version', 'policies', 'writeScenes']);
  if (doc.version !== 1) fail('version', tr('必須是 1'));
  if (!Array.isArray(doc.policies || [])) fail('policies', tr('必須是列表'));
  const writeScenes = doc.writeScenes === undefined ? [] : doc.writeScenes;
  if (!Array.isArray(writeScenes) || writeScenes.some(s => typeof s !== 'string' || !s.trim())) fail('writeScenes', tr('必須是場景 ID 的列表'));
  return { policies: doc.policies || [], writeScenes: writeScenes.map(s => s.trim()) };
}

/**
 * 策略用不了時，還能不能完整認出它提到的寫入場景：每一條的場景 ID、內容雜湊、入參名和出參名都讀得出來才算，
 * 這樣只讀那邊的判斷（knows、resembles）和策略正常時一樣嚴。有一條認不全就返回 null，當作分不清。
 */
function identify(raw) {
  try {
    const { policies, writeScenes } = readDoc(raw);
    return { writeScenes, entries: policies.map((e, i) => {
      const at = `policies[${i}]`;
      object(e, at, ENTRY_KEYS);
      const inputs = object(e.inputs, `${at}.inputs`, Object.keys(e.inputs || {}));
      if (!Object.keys(inputs).length) fail(`${at}.inputs`, tr('必填，或格式不對'));
      const o = object(e.outputs, `${at}.outputs`, OUTPUT_KEYS);
      const name = (v, k) => text(v, `${at}.outputs.${k}`, OUTPUT_RE);
      return { sceneId: text(e.sceneId, `${at}.sceneId`), contentHash: text(e.contentHash, `${at}.contentHash`), inputs, outputs: { project: name(o.project, 'project'), tableName: name(o.tableName, 'tableName'), lifecycleDays: name(o.lifecycleDays, 'lifecycleDays'), instanceId: name(o.instanceId, 'instanceId'), accepted: { output: name(o.accepted?.output, 'accepted.output') } } };
    }) };
  } catch { return null; }
}

/** 解析策略檔的內容；有任何一處不對就整份不用（拋 PolicyError）。 */
export function parsePolicy(raw) {
  const { policies, writeScenes } = readDoc(raw);
  const entries = policies.map(normalizeEntry);
  for (const k of ['id', 'sceneId']) {
    const dup = entries.map(e => e[k]).find((v, i, all) => all.indexOf(v) !== i);
    if (dup) fail('policies', tr('{key}「{value}」重複', { key: k, value: dup }));
  }
  return { entries, writeScenes };
}

export class WritePolicy {
  /** file 策略檔路徑；pin 可選，策略檔內容的 SHA-256（由另一個渠道設定，檔案被換掉時就對不上）。 */
  constructor({ file = null, pin = null, logger = console } = {}) {
    Object.assign(this, { file: file || null, pin: pin ? String(pin).trim().toLowerCase() : null, logger });
    this.cache = null;
    this.seen = new Set(); // 讀到過的寫入場景：策略檔後來壞了，也不會因此把它們當成只讀
  }

  /**
   * 目前的策略。每次都重新讀檔（檔案很小），改了策略不用重啟；讀不到或格式不對時 error 有值、entries 為空，寫入一律拒絕。
   * blind：分不清哪些場景會寫入，只讀那邊也不能做新的確認。格式不對、但提到的寫入場景都認得出來時是 false。
   */
  current() {
    if (!this.file) return { configured: false, error: null, blind: false, digest: null, entries: [], known: [], writeScenes: [] };
    let raw;
    try { raw = fs.readFileSync(this.file, 'utf8'); } catch (err) { return this.broken(tr('讀不到策略檔（{code}）', { code: err.code || 'error' }), null); }
    const digest = sha256(raw);
    if (this.cache?.digest === digest) return this.cache;
    if (this.pin && this.pin !== digest) return this.broken(tr('策略檔的摘要與 KNOWLEDGE_WRITE_POLICY_SHA256 不一致'), digest);
    try {
      const { entries, writeScenes } = parsePolicy(raw);
      this.remember(entries, writeScenes);
      this.reported = null;
      this.cache = { configured: true, error: null, blind: false, digest, entries, known: entries, writeScenes };
      return this.cache;
    } catch (err) {
      return this.broken(err instanceof PolicyError ? err.message : String(err.message), digest, identify(raw));
    }
  }

  remember(entries, writeScenes) {
    for (const e of entries) { this.seen.add(e.sceneId); this.seen.add(e.contentHash); }
    for (const s of writeScenes) this.seen.add(s);
  }

  broken(error, digest, found = null) {
    if (found) this.remember(found.entries, found.writeScenes);
    if (this.reported !== error) { this.reported = error; this.logger.warn?.(`[write] ${tr('寫入策略不能用，寫入一律拒絕：{error}', { error })}`); }
    return { configured: true, error, blind: !found, digest, entries: [], known: found?.entries || [], writeScenes: [] };
  }

  /** 啟動時記一行：載入了什麼。有錯時 current() 已經記了警告。 */
  report() {
    const p = this.current();
    if (p.configured && !p.error) this.logger.log?.(`[write] ${tr('寫入策略已載入：批准 {n} 個場景，另列 {m} 個不批准的（{digest}…）', { n: p.entries.length, m: p.writeScenes.length, digest: p.digest.slice(0, 12) })}`);
  }

  /** 這個場景批准的策略；沒有就拋錯（策略沒設好 409 write_policy_unavailable，場景沒獲批准 403 write_scene_not_approved）。 */
  require({ pipelineId, sceneId, revision, contentHash }) {
    const p = this.current();
    if (!p.configured) throw new RuleError(tr('伺服器沒有設定寫入策略（KNOWLEDGE_WRITE_POLICY_FILE）：不接受任何寫入'), 409, 'write_policy_unavailable');
    if (p.error) throw new RuleError(tr('寫入策略不能用，不接受任何寫入：{error}', { error: p.error }), 409, 'write_policy_unavailable');
    const e = p.entries.find(x => x.sceneId === sceneId && x.pipelineId === pipelineId);
    if (!e) throw new RuleError(tr('場景 {id} 沒有在伺服器的寫入策略裡獲得批准', { id: sceneId }), 403, 'write_scene_not_approved');
    if (Number(revision) !== e.revision || contentHash !== e.contentHash) throw new RuleError(tr('寫入策略批准的是場景 {id} 的 v{n}（{hash}…），與請求的版本或內容雜湊不同', { id: sceneId, n: e.revision, hash: e.contentHash.slice(0, 12) }), 409, 'write_scene_changed');
    return e;
  }

  /** 已知的寫入場景：策略批准的、策略列為「有寫入但沒批准」的；按場景 ID 或內容雜湊認，換管道、換 Action 名稱都沒有用。 */
  knows({ sceneId, contentHash }) {
    this.current();
    return this.seen.has(sceneId) || (!!contentHash && this.seen.has(contentHash));
  }

  /** 契約和批准的寫入場景一樣（同樣的入參名和回顯的出參名）：多半是同一個場景改了 ID 重新發布。 */
  resembles(contract) {
    if (!contract) return false;
    const root = p => String(p).split('.')[0];
    return this.current().known.some(e => Object.keys(e.inputs).every(k => k in (contract.inputs || {})) && [e.outputs.project, e.outputs.tableName, e.outputs.lifecycleDays, e.outputs.instanceId, e.outputs.accepted.output].every(k => root(k) in (contract.outputs || {})));
  }

  /** 給後台和登記的人看的摘要（策略裡沒有憑據）。 */
  summary() {
    const p = this.current();
    return { configured: p.configured, error: p.error, blind: p.blind, digest: p.digest, writeScenes: p.writeScenes, policies: p.entries.map(e => structuredClone(e)) };
  }
}
