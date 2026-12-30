// 取值 Action 的配置規則（純函數）：調用者入參、SQL 模板、返回結果。設計見 docs/design/fetch-actions.md §6。
// 存儲（store.planAction、rpa.normalizeRpaAction）、執行服務與問答共用。
import { RuleError } from './validity.js';
import { isDangerousKey } from './structure.js';
import { isContract, isNative, isNativeType, contractInput, unsupportedMessage, acceptNative } from './input-contract.js';
import { tr } from '../i18n/index.js';

export const INPUT_TYPES = ['string', 'integer', 'number', 'boolean', 'date', 'list'];
export const RESULT_SHAPES = ['value', 'record', 'table'];
export const FIELD_TYPES = ['string', 'number', 'integer', 'date', 'datetime', 'text'];
export const MAX_ROWS = 200;
export const DEFAULT_MAX_ROWS = 20;
export const MAX_CACHE_SEC = 3600;
export const DEFAULT_CACHE_SEC = 60;
export const MAX_LIST_ITEMS = 50;
const NAME_RE = /^[A-Za-z_][\w]*$/;
const TEMPLATE = /\{([a-zA-Z_][\w.]*)\}/g;
const IDENT_RE = /^[A-Za-z0-9_]+$/;
const clean = v => (typeof v === 'string' ? v.trim() : v);
const isScalar = v => ['string', 'number', 'boolean'].includes(typeof v);
const bad = (message, code = 'invalid_input') => new RuleError(message, 400, code);

function intIn(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** 入參格式：整段匹配、不分大小寫（與 HTTP 取值的舊行為一致）。 */
export function compilePattern(pattern, name = '') {
  try {
    return new RegExp(`^(?:${pattern})$`, 'iu');
  } catch (err) {
    throw bad(tr('入參 {name} 的格式不是合法的正則：{message}', { name, message: err.message }));
  }
}

/** 格式的字面字母都是大寫時（例如 SKU-\d+、RO\d{13}），從問題裡抽出的值也轉成大寫。 */
export const upperPattern = pattern => !!pattern && /[A-Z]/.test(String(pattern).replace(/\\[a-zA-Z]/g, '')) && !/[a-z]/.test(String(pattern).replace(/\\[a-zA-Z]/g, '').replace(/\{[^}]*\}/g, ''));

/** 格式的固定前綴（例如 RO\d{13} → RO）。沒有前綴返回空字串。 */
export function patternPrefix(pattern) {
  const m = /^(?:\^)?((?:[A-Za-z0-9_-]|\\[-_.])+)/.exec(String(pattern || ''));
  if (!m) return '';
  let p = m[1].replace(/\\(.)/g, '$1');
  // 前綴後面跟著量詞時，最後一個字元屬於量詞，不算前綴
  const rest = String(pattern).slice((pattern.startsWith('^') ? 1 : 0) + m[1].length);
  if (/^[?*+{]/.test(rest)) p = p.slice(0, -1);
  return p;
}

/** 格式最少能匹配幾個字元（粗估：字面字元 + 量詞下限）。用來判斷能不能參與「格式命中」。 */
export function patternMinLength(pattern) {
  const s = String(pattern || '').replace(/^\^|\$$/g, '');
  let n = 0;
  const re = /(\\d|\\w|\\s|\\.|\[[^\]]*\]|\([^)]*\)|.)(\{(\d+)(?:,\d*)?\}|[?*+])?/g;
  let m;
  while ((m = re.exec(s))) {
    if (!m[0]) break;
    const q = m[2];
    if (!q) n += 1;
    else if (q === '+') n += 1;
    else if (q.startsWith('{')) n += Number(m[3]);
  }
  return n;
}

/**
 * 調用者入參（inputs[]）：沿用 HTTP 取值的欄位（name、label、required、pattern、fromObjects），再加
 * type、enum（可帶 labels）、example、default、from（objects / file + match + value）。
 * contract：接受原生入參契約（type 為 object / array 加 schema、maxLength、nullable；store/input-contract.js），只限 RPA 取值。
 * saved：讀已保存的配置，不認識的約束照舊忽略；登記和修改時則拒絕並說明。
 * 返回 { inputs, problems }；problems 是 R9（每個入參要有格式、可選值，或來自客體、附件）不滿足的入參。
 */
export function normalizeCallerInputs(list, { contract = false, saved = false } = {}) {
  if (list === undefined || list === null) return { inputs: [], problems: [] };
  if (!Array.isArray(list)) throw bad(tr('inputs 必須是陣列'));
  if (list.length > 20) throw bad(tr('調用者入參最多 {n} 個', { n: 20 }));
  const seen = new Set();
  const problems = [];
  const inputs = list.map((d, i) => {
    if (!d || typeof d !== 'object') throw bad(tr('inputs[{i}] 必須是對象', { i }));
    const name = clean(d.name);
    if (!name || !NAME_RE.test(name)) throw bad(tr('inputs[{i}].name 必填，只能用字母、數字和底線，不能以數字開頭', { i }));
    if (isDangerousKey(name)) throw bad(tr('入參不能叫「{name}」', { name }));
    if (seen.has(name)) throw bad(tr('入參 {name} 重複', { name }));
    seen.add(name);
    const type = clean(d.type) || 'string';
    const wanted = isContract({ ...d, type });
    if (wanted && !contract && !(saved && !isNativeType(type))) throw bad(tr('入參 {name}：對象、陣列、maxLength、nullable 和 schema 只能用在 RPA 的取值 Action', { name }));
    if (!INPUT_TYPES.includes(type) && !isNativeType(type)) throw bad(tr('入參 {name} 的 type 必須為 {list}', { name, list: [...INPUT_TYPES, ...(contract ? ['object', 'array'] : [])].join(' / ') }));
    const ignored = saved ? null : unsupportedMessage(d, name, MAX_LIST_ITEMS);
    if (ignored) throw bad(ignored);
    const label = clean(d.label) || null;
    if (wanted && contract) {
      const out = contractInput(d, { name, type, label, legacy: () => legacyInput(d, { name, type, label }) });
      if (!isNative(out)) uncheckedProblem(out, problems);
      return out;
    }
    const out = legacyInput(d, { name, type, label });
    uncheckedProblem(out, problems);
    return out;
  });
  return { inputs, problems };
}

/** 單個值和清單入參（轉型、去空白、去重都在 coerceInput）。 */
function legacyInput(d, { name, type, label }) {
  const out = { name, label, type, required: d.required === true };
  const pattern = clean(d.pattern) || null;
  if (pattern) { compilePattern(pattern, name); out.pattern = pattern; }
  if (d.enum !== undefined && d.enum !== null) {
    if (!Array.isArray(d.enum) || !d.enum.length || d.enum.some(v => !isScalar(v))) throw bad(tr('入參 {name} 的 enum 必須是非空的值列表', { name }));
    if (d.enum.length > 200) throw bad(tr('入參 {name} 的可選值最多 {n} 個', { name, n: 200 }));
    out.enum = d.enum.map(v => (typeof v === 'string' ? v.trim() : v));
    if (d.labels && typeof d.labels === 'object' && !Array.isArray(d.labels)) out.labels = Object.fromEntries(Object.entries(d.labels).filter(([k, v]) => out.enum.some(e => String(e) === k) && typeof v === 'string' && v.trim()).map(([k, v]) => [k, v.trim()]));
  }
  if (d.example !== undefined && d.example !== null && d.example !== '') out.example = String(d.example);
  if (d.default !== undefined && d.default !== null && d.default !== '') {
    if (!isScalar(d.default)) throw bad(tr('入參 {name} 的 default 必須是字串或數字', { name }));
    out.default = d.default;
  }
  const from = d.from && typeof d.from === 'object' ? d.from : d.fromObjects ? { objects: d.fromObjects } : null;
  if (from) {
    const f = {};
    if (clean(from.objects)) f.objects = clean(from.objects);
    if (clean(from.file)) {
      f.file = clean(from.file);
      if (!/^FILE-\d+$/.test(f.file)) throw bad(tr('入參 {name} 的 from.file 必須是附件 ID，例如 {example}', { name, example: 'FILE-0001' }));
      const match = (Array.isArray(from.match) ? from.match : from.match ? [from.match] : []).map(x => clean(String(x))).filter(Boolean);
      f.value = clean(from.value) || match[0] || null;
      if (!f.value) throw bad(tr('入參 {name} 的 from.value 必填：附件裡哪一列是要填入的值', { name }));
      f.match = match.length ? [...new Set(match)] : [f.value];
    }
    if (f.objects || f.file) out.from = f;
  }
  return out;
}

function uncheckedProblem({ name, type, pattern, enum: values, from }, problems) {
  if (!pattern && !values && !from && type !== 'boolean') problems.push({ name, message: tr('入參 {name} 沒有格式（pattern）、可選值（enum），也不是來自客體或附件：問題裡的文字無法核對，可能被引導去查別的對象', { name }) });
}

/** 服務端時區的今天（YYYY-MM-DD）。 */
export function localDate(now = Date.now(), offsetDays = 0, tz = process.env.KNOWLEDGE_TZ || undefined) {
  const d = new Date(now + offsetDays * 86400000);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const get = k => parts.find(p => p.type === k)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const DATE_WORDS = { 今天: 0, 今日: 0, today: 0, 昨天: -1, 昨日: -1, yesterday: -1, 前天: -2 };

/**
 * 按入參宣告轉型並檢查一個值（保存的示例、調用時的參數、從問題抽出的值都走這裡）。
 * 可選值也認標籤（labels 裡的名稱）；不符合時 400 invalid_input。
 * 對象、陣列和宣告了 maxLength 的長文字按契約檢查後原樣返回，不轉型；nullable 的入參接受 null。
 */
export function coerceInput(def, raw, { now = Date.now() } = {}) {
  if (raw === null && def.nullable === true) return null;
  if (isNative(def)) return acceptNative(def, raw);
  const label = def.label || def.name;
  const fail = reason => bad(tr('參數 {name} 不符合要求：{reason}', { name: label, reason }));
  if (def.type === 'list') {
    const items = (Array.isArray(raw) ? raw : String(raw ?? '').split(/[,，、\s]+/)).map(x => String(x).trim()).filter(Boolean);
    if (!items.length) throw fail(tr('沒有值'));
    if (items.length > MAX_LIST_ITEMS) throw fail(tr('最多 {n} 個', { n: MAX_LIST_ITEMS }));
    return [...new Set(items.map(x => coerceInput({ ...def, type: 'string' }, x, { now })))];
  }
  if (raw === undefined || raw === null || raw === '') throw fail(tr('沒有值'));
  if (typeof raw === 'object') throw fail(tr('必須是單個值，不能是陣列或對象'));
  if (def.type === 'boolean') {
    if (!/^(true|false)$/i.test(String(raw).trim())) throw fail(tr('必須是 true 或 false'));
    return String(raw).trim().toLowerCase() === 'true';
  }
  let v = typeof raw === 'string' ? raw.trim() : raw;
  if (typeof v === 'string' && /[\u0000-\u001f\u007f]/.test(v)) throw fail(tr('含控制字元'));
  if (def.enum) {
    const hit = def.enum.find(e => String(e) === String(v)) ?? Object.entries(def.labels || {}).find(([, l]) => l === String(v))?.[0];
    if (hit === undefined) throw fail(tr('不在可選值 {values} 內', { values: def.enum.join(' / ') }));
    v = def.enum.find(e => String(e) === String(hit));
  }
  if (def.type === 'integer') {
    if (!/^-?\d{1,15}$/.test(String(v))) throw fail(tr('必須是整數'));
    v = Number(v);
  } else if (def.type === 'number') {
    if (!/^-?\d+(\.\d+)?$/.test(String(v))) throw fail(tr('必須是數字'));
    v = Number(v);
  } else if (def.type === 'date') {
    const word = DATE_WORDS[String(v).toLowerCase()];
    if (word !== undefined) v = localDate(now, word);
    else {
      const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(String(v));
      if (!m) throw fail(tr('必須是日期，例如 {example}', { example: '2026-12-20' }));
      v = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      if (Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw fail(tr('不是有效的日期'));
    }
  } else if (typeof v !== 'string') v = String(v);
  if (def.pattern && typeof v === 'string' && !compilePattern(def.pattern, def.name).test(v)) throw fail(tr('格式不符（{pattern}）', { pattern: def.pattern }));
  if (typeof v === 'string' && v.length > 200) throw fail(tr('過長（上限 {n} 字）', { n: 200 }));
  return v;
}

// ------------------------------------------------------------------ SQL 模板（§6.3）
const FORBIDDEN = [
  ['INSERT', /\bINSERT\b/i], ['UPDATE', /\bUPDATE\b/i], ['DELETE', /\bDELETE\b/i], ['REPLACE', /\bREPLACE\b(?!\s*\()/i], ['MERGE', /\bMERGE\b/i],
  ['CREATE', /\bCREATE\b/i], ['ALTER', /\bALTER\b/i], ['DROP', /\bDROP\b/i], ['TRUNCATE', /\bTRUNCATE\b/i], ['GRANT', /\bGRANT\b/i],
  ['CALL', /\bCALL\b/i], ['LOAD', /\bLOAD\b/i], ['INTO OUTFILE', /\bINTO\s+(OUT|DUMP)FILE\b/i], ['FOR UPDATE', /\bFOR\s+UPDATE\b/i]
];

/** 去掉字串和註釋（換成空白），只留下語句結構，用來找關鍵字和分號。佔位符照樣保留。 */
export function sqlSkeleton(sql) {
  let out = '';
  const s = String(sql || '');
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === '-' && s[i + 1] === '-') { while (i < s.length && s[i] !== '\n') i++; out += ' '; continue; }
    if (c === '#') { while (i < s.length && s[i] !== '\n') i++; out += ' '; continue; }
    if (c === '/' && s[i + 1] === '*') { const end = s.indexOf('*/', i + 2); i = end === -1 ? s.length : end + 2; out += ' '; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      for (; j < s.length; j++) {
        if (s[j] === c && s[j + 1] === c) { j++; continue; }
        if (s[j] === c) break;
      }
      out += c === '`' ? 'x' : "''";
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** SQL 結尾 LIMIT 的行數（LIMIT n、LIMIT m, n、LIMIT n OFFSET m）；沒有時返回 null。 */
export function sqlLimit(sql) {
  const body = sqlSkeleton(sql).replace(/;\s*$/, '').trim();
  const m = /\bLIMIT\s+(\d+)(?:\s*,\s*(\d+)|\s+OFFSET\s+\d+)?\s*$/i.exec(body);
  if (!m) return null;
  return Number(m[2] ?? m[1]);
}

/**
 * 保存時檢查 SQL 模板：只有一條以 SELECT / WITH 開頭的語句；不出現寫入類關鍵字；結尾有 LIMIT，且不超過 maxRows；
 * {input.x} 不放在引號裡（由知識庫轉成字面量）。返回問題列表（文字）。
 */
export function checkSqlTemplate(sql, { maxRows = DEFAULT_MAX_ROWS } = {}) {
  const problems = [];
  const text = String(sql || '');
  if (!text.trim()) return [tr('SQL 是空的')];
  if (/'[^']*\{input\.[A-Za-z_]\w*\}[^']*'|"[^"]*\{input\.[A-Za-z_]\w*\}[^"]*"/.test(text)) problems.push(tr('{input.x} 不要自己加引號：寫成 {good}，知識庫會把值轉成字面量（字串加引號、單引號加倍）', { good: 'WHERE order_no = {input.orderNo}' }));
  const skeleton = sqlSkeleton(text).replace(/;\s*$/, '').trim();
  if (skeleton.includes(';')) problems.push(tr('只能有一條語句'));
  if (!/^(SELECT|WITH)\b/i.test(skeleton)) problems.push(tr('必須以 SELECT 或 WITH 開頭'));
  const hits = FORBIDDEN.filter(([, re]) => re.test(skeleton)).map(([k]) => k);
  if (hits.length) problems.push(tr('出現了不允許的關鍵字：{list}', { list: hits.join(tr('、')) }));
  const limit = sqlLimit(text);
  if (limit === null) problems.push(tr('結尾要有 LIMIT n（不自動補上，免得悄悄改變查詢的意思）'));
  else if (limit > maxRows) problems.push(tr('LIMIT {n} 超過返回行數上限 {max}（result.maxRows）', { n: limit, max: maxRows }));
  else if (limit < 1) problems.push(tr('LIMIT 至少為 1'));
  return problems;
}

/** 一個值 → SQL 字面量。字串含反斜線或控制字元時拒絕。 */
export function sqlLiteral(value, def = {}) {
  if (Array.isArray(value)) {
    if (!value.length) throw bad(tr('參數 {name} 沒有值', { name: def.label || def.name }), 'sql_param_invalid');
    return `(${value.map(v => sqlLiteral(v, { ...def, type: 'string' })).join(', ')})`;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw bad(tr('參數 {name} 不是有效的數字', { name: def.label || def.name }), 'sql_param_invalid');
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  const s = String(value ?? '');
  if (/[\\\u0000-\u001f\u007f]/.test(s)) throw bad(tr('參數 {name} 含反斜線或控制字元，不能放進 SQL', { name: def.label || def.name }), 'sql_param_invalid');
  return `'${s.replace(/'/g, "''")}'`;
}

/**
 * 渲染 SQL 模板：{input.x} 轉成字面量；{locator.x}、{object.locator} 放表名等位置，必須是 ^[A-Za-z0-9_]+$；
 * {object.id}、{object.name} 轉成字串字面量。
 */
export function renderSql(template, { input = {}, locator = {}, object = {} }, defs = []) {
  return String(template).replace(TEMPLATE, (all, ref) => {
    const [root, name] = ref.split('.');
    if (root === 'input') {
      const def = defs.find(d => d.name === name) || { name };
      const v = input[name] ?? def.default;
      if (v === undefined || v === null || v === '') throw bad(tr('缺少參數：{list}', { list: def.label || name }), 'missing_inputs');
      return sqlLiteral(v, def);
    }
    if (root === 'locator' || ref === 'object.locator') {
      const v = root === 'locator' ? locator[name] : object.locator;
      if (v === undefined || v === null || !IDENT_RE.test(String(v))) throw bad(tr('{ref} 的值「{value}」不能放進 SQL：只能用字母、數字和底線', { ref: `{${ref}}`, value: v ?? '' }), 'sql_param_invalid');
      return String(v);
    }
    if (ref === 'object.id' || ref === 'object.name') return sqlLiteral(object[name] ?? '', { name: ref });
    throw bad(tr('不支持的模板變量 {ref}', { ref: `{${ref}}` }), 'sql_param_invalid');
  });
}

// ------------------------------------------------------------------ 返回結果（§6.4）
function normalizeField(f, i) {
  if (typeof f === 'string') f = { name: f };
  if (!f || typeof f !== 'object') throw bad(tr('result.fields[{i}] 必須是對象', { i }));
  const name = clean(String(f.name ?? ''));
  if (!name) throw bad(tr('result.fields[{i}].name 必填', { i }));
  const type = clean(f.type) || 'string';
  if (!FIELD_TYPES.includes(type)) throw bad(tr('欄位 {name} 的 type 必須為 {list}', { name, list: FIELD_TYPES.join(' / ') }));
  const out = { name, label: clean(f.label) || null, type };
  if (clean(f.unit)) out.unit = clean(f.unit);
  if (f.codes && typeof f.codes === 'object' && !Array.isArray(f.codes)) {
    const codes = Object.fromEntries(Object.entries(f.codes).filter(([, v]) => isScalar(v) && String(v).trim()).map(([k, v]) => [String(k), String(v).trim()]));
    if (Object.keys(codes).length) out.codes = codes;
  }
  if (f.lookup && typeof f.lookup === 'object') {
    const file = clean(f.lookup.file);
    const key = clean(f.lookup.key);
    const show = clean(f.lookup.show);
    if (!file || !/^FILE-\d+$/.test(file) || !key || !show) throw bad(tr('欄位 {name} 的 lookup 需要 file（附件 ID）、key（代碼列）和 show（名稱列）', { name }));
    out.lookup = { file, key, show };
  }
  if (f.private === true) out.private = true;
  if (f.observedAt === true) out.observedAt = true;
  return out;
}

/**
 * 返回結果的設定。legacyOutput 是 HTTP 取值舊的 output（{path, unit, label}），等於只有一個欄位的 value。
 * sql：RPA 的 SQL 場景，預設 table，從 columns + rows 兩個出參讀。
 */
export function normalizeResult(result, { legacyOutput = null, sql = false } = {}) {
  const r = result && typeof result === 'object' ? result : {};
  if (!result && legacyOutput?.path) {
    return { shape: 'value', maxRows: 1, primary: legacyOutput.path, fields: [{ name: legacyOutput.path, label: legacyOutput.label || null, type: 'string', ...(legacyOutput.unit ? { unit: legacyOutput.unit } : {}) }], legacy: true };
  }
  const shape = clean(r.shape) || (sql ? 'table' : 'record');
  if (!RESULT_SHAPES.includes(shape)) throw bad(tr('result.shape 必須為 {list}', { list: RESULT_SHAPES.join(' / ') }));
  const out = { shape, maxRows: intIn(r.maxRows, shape === 'value' ? 1 : DEFAULT_MAX_ROWS, 1, MAX_ROWS) };
  if (Number(r.maxRows) > MAX_ROWS) throw bad(tr('result.maxRows 不能超過 {n}', { n: MAX_ROWS }));
  if (r.table || sql) {
    const t = r.table && typeof r.table === 'object' ? r.table : {};
    out.table = { columns: clean(t.columns) || 'columns', rows: clean(t.rows) || 'rows' };
  }
  if (clean(r.path)) out.path = clean(r.path);
  if (clean(r.output)) out.output = clean(r.output);
  if (r.fields !== undefined && !Array.isArray(r.fields)) throw bad(tr('result.fields 必須是陣列'));
  const fields = (r.fields || []).map(normalizeField);
  if (fields.length > 100) throw bad(tr('返回欄位最多 {n} 個', { n: 100 }));
  const names = new Set();
  for (const f of fields) { if (names.has(f.name)) throw bad(tr('返回欄位 {name} 重複', { name: f.name })); names.add(f.name); }
  out.fields = fields;
  const primary = clean(r.primary) || null;
  if (primary && fields.length && !names.has(primary)) throw bad(tr('result.primary「{name}」不在返回欄位裡', { name: primary }));
  out.primary = primary || fields[0]?.name || null;
  return out;
}

/** 問答說明（能回答什麼）、快取秒數、每分鐘次數。HTTP 與 RPA 取值共用。 */
export function normalizeFetchExtras(input) {
  const list = (v, max, len) => (Array.isArray(v) ? [...new Set(v.map(x => clean(String(x ?? ''))).filter(Boolean).map(x => x.slice(0, len)))].slice(0, max) : []);
  const answers = { questions: list(input.answers?.questions, 10, 200), keywords: list(input.answers?.keywords, 20, 40) };
  const cacheSec = intIn(input.cacheSec, DEFAULT_CACHE_SEC, 0, MAX_CACHE_SEC);
  const per = Number(input.limits?.perMinute);
  const limits = Number.isFinite(per) && per > 0 ? { perMinute: Math.min(600, Math.round(per)) } : null;
  return { answers, cacheSec, limits };
}

// ------------------------------------------------------------------ 結果整理
const getPath = (obj, dotted) => (!dotted ? obj : String(dotted).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj));

/** 按欄位名取值：先找同名的鍵（不分大小寫），沒有而且帶「.」時按路徑找（例如出參 response 裡的 response.value）。 */
function readField(row, name) {
  const key = Object.hasOwn(row, name) ? name : Object.keys(row).find(k => k.toLowerCase() === name.toLowerCase());
  if (key !== undefined) return row[key];
  if (!name.includes('.')) return undefined;
  return name.split('.').reduce((o, k) => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined), row);
}

function pick(row, fields) {
  if (!fields.length) return { ...row };
  return Object.fromEntries(fields.map(f => [f.name, readField(row, f.name) ?? null]));
}

const shown = v => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** 一列的顯示文字：代碼翻譯（codes）或附件查表（lookup）；查不到時返回 null。 */
function displayOf(field, value, lookups) {
  if (value === null || value === undefined || value === '') return null;
  if (field.codes && field.codes[String(value)] !== undefined) return field.codes[String(value)];
  const map = lookups?.[field.name];
  if (map && map.has(String(value))) return map.get(String(value));
  return null;
}

/** 數據本身的時間（observedAt 欄位）：能解析就給 ISO，否則原樣。 */
function observedIso(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  const iso = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s) ? s.replace(' ', 'T') : s;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? s : new Date(t).toISOString();
}

/**
 * 把管道返回的原始結果整理成 §6.4 的形狀：表格（columns + rows，或對象陣列）、記錄（一個對象）或單值；
 * 只留宣告的欄位（沒有宣告欄位時保留全部，只用於試取值），按 maxRows 截斷，翻譯代碼。
 *   raw：HTTP 的響應體，或 RPA 的出參；lookups：{ 欄位名: Map(代碼 → 名稱) }
 */
export function shapeResult(result, raw, { lookups = {}, legacyValue } = {}) {
  const fields = result.fields || [];
  let rows = null;
  let record = null;
  let total = null;
  const src = raw ?? null;
  if (result.table && src && Array.isArray(src[result.table.columns]) && Array.isArray(src[result.table.rows])) {
    const cols = src[result.table.columns].map(String);
    rows = src[result.table.rows].map(r => (Array.isArray(r) ? Object.fromEntries(cols.map((c, i) => [c, r[i] ?? null])) : r && typeof r === 'object' ? r : { value: r }));
    total = Number.isFinite(Number(src.rowCount)) && Number(src.rowCount) >= rows.length ? Number(src.rowCount) : rows.length;
  } else {
    const data = result.path ? getPath(src, result.path) : src;
    if (Array.isArray(data)) { rows = data.map(r => (r && typeof r === 'object' ? r : { value: r })); total = rows.length; }
    else if (data && typeof data === 'object') record = data;
    else if (data !== undefined && data !== null) record = { [result.primary || 'value']: data };
  }
  const allColumns = rows ? [...new Set(rows.flatMap(r => Object.keys(r)))] : record ? Object.keys(record) : [];
  const usedFields = fields.length ? fields : allColumns.map(name => ({ name, label: null, type: 'string' }));
  const out = { shape: result.shape, fields: usedFields.map(f => ({ name: f.name, label: f.label || null, type: f.type || 'string', ...(f.unit ? { unit: f.unit } : {}), ...(f.private ? { private: true } : {}) })), unfiltered: !fields.length, columns: allColumns };
  const primaryName = result.primary && usedFields.some(f => f.name === result.primary) ? result.primary : usedFields[0]?.name || null;
  const primaryField = usedFields.find(f => f.name === primaryName) || null;
  const disp = row => {
    const d = {};
    for (const f of usedFields) { const x = displayOf(f, row[f.name], lookups); if (x !== null) d[f.name] = x; }
    return d;
  };
  const obsField = usedFields.find(f => f.observedAt);
  if (result.shape === 'table') {
    const list = (rows || (record ? [record] : [])).map(r => pick(r, fields));
    out.rowCount = total ?? list.length;
    out.truncated = list.length > result.maxRows || out.rowCount > list.length;
    out.rows = list.slice(0, result.maxRows);
    out.display = out.rows.map(disp);
    out.empty = out.rowCount === 0;
    if (obsField && out.rows[0]) out.observedAt = observedIso(out.rows[0][obsField.name]);
    if (primaryField && out.rows.length === 1) out.primary = { field: primaryName, value: out.rows[0][primaryName], text: out.display[0][primaryName] ?? shown(out.rows[0][primaryName]) };
  } else {
    const first = rows ? rows[0] || null : record;
    out.rowCount = rows ? total : first ? 1 : 0;
    out.truncated = !!rows && rows.length > 1;
    if (result.shape === 'value') {
      let v;
      if (legacyValue !== undefined) v = legacyValue;
      else if (result.output && src && typeof src === 'object' && result.output in src) v = src[result.output];
      else if (first) v = primaryName && (primaryName in first || primaryName.includes('.')) ? readField(first, primaryName) : Object.values(first)[0];
      out.value = v ?? null;
      out.record = primaryName ? { [primaryName]: out.value } : null;
      out.display = primaryField ? disp({ [primaryName]: out.value }) : {};
      out.empty = out.value === null || out.value === '';
      out.rowCount = out.empty ? 0 : 1;
    } else {
      out.record = first ? pick(first, fields) : null;
      out.display = out.record ? disp(out.record) : {};
      out.empty = !out.record;
    }
    if (obsField && out.record) out.observedAt = observedIso(out.record[obsField.name]);
    const pv = out.record && primaryName ? out.record[primaryName] : out.value;
    if (primaryField && !out.empty) out.primary = { field: primaryName, value: pv ?? null, text: out.display?.[primaryName] ?? shown(pv) };
  }
  return out;
}

/** 交給模型前去掉 private 欄位（調用者自己看到的結果不變）。 */
export function withoutPrivate(view) {
  const priv = new Set((view.fields || []).filter(f => f.private).map(f => f.name));
  if (!priv.size) return view;
  const strip = o => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([k]) => !priv.has(k))) : o);
  return {
    ...view,
    fields: view.fields.filter(f => !priv.has(f.name)),
    record: strip(view.record),
    rows: view.rows ? view.rows.map(strip) : view.rows,
    display: Array.isArray(view.display) ? view.display.map(strip) : strip(view.display),
    primary: view.primary && priv.has(view.primary.field) ? null : view.primary,
    value: view.primary && priv.has(view.primary.field) ? null : view.value
  };
}

/** 模板引用了調用者入參 {input.x} 的名稱。 */
export function inputRefs(value) {
  const out = new Set();
  const walk = v => {
    if (typeof v === 'string') for (const m of v.matchAll(TEMPLATE)) { const [root, name] = m[1].split('.'); if (root === 'input' && name) out.add(name); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(value);
  return [...out];
}

/** 從校驗轉成取值時，判斷哪個場景入參是 SQL：名字叫 sql，或值是 SELECT / WITH 開頭的語句。 */
export function detectSqlInput(inputs = {}, contract = null) {
  for (const [k, v] of Object.entries(inputs)) if (typeof v === 'string' && /^\s*(SELECT|WITH)\b/i.test(v)) return k;
  const named = Object.keys(contract?.inputs || inputs).find(k => /^sql(text)?$/i.test(k));
  return named || null;
}
