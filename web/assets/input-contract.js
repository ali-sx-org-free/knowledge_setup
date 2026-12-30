// 取值 Action 的原生入參契約（docs/api/input-contracts.md）：調用者直接給對象、陣列和長文字，按宣告逐層檢查，不轉型、不改內容。
// 後台和服務端用同一份規則（服務端直接 import）：純函數，不依賴 DOM，也不翻譯，問題以 { path, code, key, params } 返回。
const tk = s => s;

/** 一個值最多幾層、幾個節點、幾個位元組；代入後整份場景入參再按同樣的上限查一次。 */
export const VALUE_LIMITS = { depth: 12, nodes: 2000, bytes: 64 * 1024 };
const SCHEMA_LIMITS = { depth: 30, nodes: 2000, bytes: 32 * 1024 };
/** 宣告得到的上限，以及沒有宣告時的上限（和舊的文字、清單入參一樣）。 */
export const MAX_LENGTH = 8192;
export const MAX_ITEMS = 1000;
export const DEFAULT_LENGTH = 200;
export const DEFAULT_ITEMS = 50;
const MAX_ENUM = 200;
const MAX_PROBLEMS = 20;

/** 問題代碼 → 說明（字典鍵）。訊息只寫路徑、原因、長度或個數和上限，不帶調用者給的值。 */
const TEXT = {
  type_mismatch: tk('要的是 {want}，得到的是 {got}'),
  null_not_allowed: tk('不能是 null'),
  missing_field: tk('缺少這個必填欄位'),
  unknown_field: tk('沒有宣告這個欄位'),
  too_long: tk('長度 {actual}，上限 {limit}'),
  too_short: tk('長度 {actual}，至少要 {limit}'),
  too_many: tk('有 {actual} 項，上限 {limit}'),
  too_few: tk('有 {actual} 項，至少要 {limit}'),
  below_minimum: tk('小於下限 {limit}'),
  above_maximum: tk('大於上限 {limit}'),
  not_above: tk('必須大於 {limit}'),
  not_below: tk('必須小於 {limit}'),
  pattern_mismatch: tk('格式不符（{pattern}）'),
  not_in_enum: tk('不在可選值 {values} 內'),
  not_const: tk('只能是 {value}'),
  dangerous_key: tk('不能用「{key}」當鍵'),
  unsafe_number: tk('數字超出能準確表示的範圍：請改用文字'),
  too_deep: tk('嵌套太深（上限 {limit} 層）'),
  too_many_nodes: tk('節點太多（上限 {limit} 個）'),
  too_large: tk('內容太大：{actual} 位元組，上限 {limit}'),
  schema_shape: tk('要寫成對象，例如 {"type": "string"}'),
  schema_missing: tk('缺少 {keyword}'),
  schema_unsupported: tk('不支持 {keyword}；{type} 可以用：{list}'),
  schema_type: tk('type 要是 {list} 其中一個；允許 null 時寫成 ["string", "null"]'),
  schema_root: tk('最外層的 type 必須是 {type}；要允許 null，請在入參上寫 nullable: true'),
  schema_closed: tk('要寫 additionalProperties: false：沒有宣告的欄位一律拒絕'),
  schema_required: tk('required 要是 properties 裡有的欄位名列表'),
  schema_name: tk('屬性名不能用「{key}」'),
  schema_integer: tk('{keyword} 要是 {min} 到 {max} 的整數'),
  schema_number: tk('{keyword} 要是數字'),
  schema_text: tk('{keyword} 要是文字'),
  schema_order: tk('{low} 不能大於 {high}'),
  schema_enum: tk('enum 要是 1 到 {limit} 個單個值的列表'),
  schema_value: tk('{keyword} 的值和 type 對不上'),
  schema_pattern: tk('pattern 不是合法的正則：{message}')
};
export const problem = (path, code, params = {}) => ({ path, code, key: TEXT[code], params });

const isNested = v => v !== null && typeof v === 'object';
const isPlain = v => isNested(v) && !Array.isArray(v);
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);
const clip = s => (s.length > 60 ? `${s.slice(0, 60)}…` : s);
/** 欄位路徑：query.options.limit、ids[2]；不是識別符的鍵寫成 ["a-b"]。 */
export const at = (path, key) => (typeof key === 'number' ? `${path}[${key}]` : /^[A-Za-z_]\w*$/.test(key) ? `${path}.${clip(key)}` : `${path}[${JSON.stringify(clip(key))}]`);
export const typeOf = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' && Number.isInteger(v) ? 'integer' : typeof v);
const MATCH = { object: isPlain, array: Array.isArray, string: v => typeof v === 'string', integer: v => Number.isInteger(v), number: v => typeof v === 'number' && Number.isFinite(v), boolean: v => typeof v === 'boolean' };
const TYPES = Object.keys(MATCH);

// ------------------------------------------------------------------ 入參用的是哪一種規則
/** 對象、陣列：內容按 schema 檢查。 */
export const isStructured = def => def?.type === 'object' || def?.type === 'array';
/** 逐字保留的長文字：宣告了 maxLength 的文字，不去空白、不改大小寫、不解碼。 */
export const isLongText = def => def?.maxLength !== undefined && def?.maxLength !== null;
/** 值不轉型、也不出現在記錄和訊息裡的入參。 */
export const isNative = def => isStructured(def) || isLongText(def);
/** 用了契約欄位的入參；其餘照舊的規則（轉型、去空白、清單去重、文字 200 字、清單 50 個）。 */
export const isContract = def => isNative(def) || def?.nullable === true || (def?.schema !== undefined && def?.schema !== null);
export const hasContract = defs => Array.isArray(defs) && defs.some(d => isNested(d) && isContract(d));

// ------------------------------------------------------------------ 值
/** 深度、節點數、危險的鍵、不能準確表示的數字；超過上限就停，不會走到底。 */
function bounds(value, path, limits) {
  const out = [];
  let nodes = 0;
  const walk = (v, p, depth) => {
    if (++nodes > limits.nodes) { out.push(problem(p, 'too_many_nodes', { limit: limits.nodes })); return false; }
    if (typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))) out.push(problem(p, 'unsafe_number'));
    if (!isNested(v)) return true;
    if (depth > limits.depth) { out.push(problem(p, 'too_deep', { limit: limits.depth })); return false; }
    if (Array.isArray(v)) return v.every((x, i) => walk(x, at(p, i), depth + 1));
    return Object.keys(v).every(k => {
      if (DANGEROUS.has(k)) { out.push(problem(at(p, k), 'dangerous_key', { key: k })); return true; }
      return walk(v[k], at(p, k), depth + 1);
    });
  };
  walk(value, path, 1);
  return out.slice(0, MAX_PROBLEMS);
}

function size(value, path, limits) {
  const n = new TextEncoder().encode(JSON.stringify(value) ?? '').length;
  return n > limits.bytes ? [problem(path, 'too_large', { actual: n, limit: limits.bytes })] : [];
}

const compiled = new Map();
/** 整段匹配、分大小寫。 */
function whole(pattern) {
  if (!compiled.has(pattern)) {
    if (compiled.size > 500) compiled.clear();
    compiled.set(pattern, new RegExp(`^(?:${pattern})$`, 'u'));
  }
  return compiled.get(pattern);
}

function checkText(v, { pattern, minLength, maxLength = DEFAULT_LENGTH }, path, out) {
  // 先看長度，再比對格式：超長的內容不會進正則
  if (v.length > maxLength) out.push(problem(path, 'too_long', { actual: v.length, limit: maxLength }));
  else if (v.length < (minLength ?? 0)) out.push(problem(path, 'too_short', { actual: v.length, limit: minLength }));
  else if (pattern !== undefined && !whole(pattern).test(v)) out.push(problem(path, 'pattern_mismatch', { pattern }));
}

/** 按 schema 逐層檢查；任何一處對不上都帶路徑。 */
function checkNode(schema, v, path, out) {
  if (out.length >= MAX_PROBLEMS) return;
  const types = [].concat(schema.type);
  const type = types.find(x => x !== 'null');
  if (v === null && !types.includes('null')) { out.push(problem(path, 'null_not_allowed')); return; }
  if (v !== null && !MATCH[type](v)) { out.push(problem(path, 'type_mismatch', { want: types.join(' / '), got: typeOf(v) })); return; }
  if (schema.const !== undefined && v !== schema.const) out.push(problem(path, 'not_const', { value: JSON.stringify(schema.const) }));
  if (schema.enum && !schema.enum.includes(v)) out.push(problem(path, 'not_in_enum', { values: schema.enum.map(x => JSON.stringify(x)).join(' / ') }));
  if (v === null) return;
  if (type === 'string') checkText(v, schema, path, out);
  else if (type === 'integer' || type === 'number') {
    if (v < schema.minimum) out.push(problem(path, 'below_minimum', { limit: schema.minimum }));
    if (v > schema.maximum) out.push(problem(path, 'above_maximum', { limit: schema.maximum }));
    if (v <= schema.exclusiveMinimum) out.push(problem(path, 'not_above', { limit: schema.exclusiveMinimum }));
    if (v >= schema.exclusiveMaximum) out.push(problem(path, 'not_below', { limit: schema.exclusiveMaximum }));
  } else if (type === 'array') {
    const max = schema.maxItems ?? DEFAULT_ITEMS;
    if (v.length > max) { out.push(problem(path, 'too_many', { actual: v.length, limit: max })); return; }
    if (v.length < (schema.minItems ?? 0)) out.push(problem(path, 'too_few', { actual: v.length, limit: schema.minItems }));
    v.forEach((x, i) => checkNode(schema.items, x, at(path, i), out));
  } else if (type === 'object') {
    for (const k of schema.required || []) if (!Object.hasOwn(v, k)) out.push(problem(at(path, k), 'missing_field'));
    for (const k of Object.keys(v)) {
      if (Object.hasOwn(schema.properties, k)) checkNode(schema.properties[k], v[k], at(path, k), out);
      else out.push(problem(at(path, k), 'unknown_field'));
    }
  }
}

/** 調用者給的值符不符合這個入參的契約（對象、陣列、長文字，或任何入參的 null）。返回問題列表，最多 20 條。 */
export function checkValue(def, value, path = def.name) {
  if (value === null) return def.nullable === true ? [] : [problem(path, 'null_not_allowed')];
  const out = bounds(value, path, VALUE_LIMITS);
  if (out.length) return out;
  if (isStructured(def)) checkNode(def.schema, value, path, out);
  else if (typeof value !== 'string') out.push(problem(path, 'type_mismatch', { want: 'string', got: typeOf(value) }));
  else checkText(value, def, path, out);
  return out.length ? out.slice(0, MAX_PROBLEMS) : size(value, path, VALUE_LIMITS);
}

// ------------------------------------------------------------------ 契約本身
const COMMON = ['type', 'title', 'description'];
const SCALAR = [...COMMON, 'enum', 'const'];
const KEYWORDS = {
  string: [...SCALAR, 'pattern', 'minLength', 'maxLength'],
  integer: [...SCALAR, 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'],
  number: [...SCALAR, 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'],
  boolean: SCALAR,
  object: [...COMMON, 'properties', 'required', 'additionalProperties'],
  array: [...COMMON, 'items', 'minItems', 'maxItems']
};

function checkPattern(pattern, path, out) {
  if (typeof pattern !== 'string' || !pattern) { out.push(problem(path, 'schema_text', { keyword: 'pattern' })); return; }
  try { whole(pattern); } catch (err) { out.push(problem(path, 'schema_pattern', { message: err.message })); }
}

function checkCount(node, keyword, max, path, out, min = 0) {
  if (node[keyword] !== undefined && !(Number.isInteger(node[keyword]) && node[keyword] >= min && node[keyword] <= max)) out.push(problem(at(path, keyword), 'schema_integer', { keyword, min, max }));
}

function checkSchemaNode(node, path, out) {
  if (out.length >= MAX_PROBLEMS) return;
  if (!isPlain(node)) { out.push(problem(path, 'schema_shape')); return; }
  if (node.type === undefined) { out.push(problem(path, 'schema_missing', { keyword: 'type' })); return; }
  const types = [].concat(node.type);
  const type = types.find(x => x !== 'null');
  if (!TYPES.includes(type) || types.length > 2 || (types.length === 2 && !types.includes('null'))) { out.push(problem(at(path, 'type'), 'schema_type', { list: TYPES.join(' / ') })); return; }
  for (const k of Object.keys(node)) if (!KEYWORDS[type].includes(k)) out.push(problem(at(path, k), 'schema_unsupported', { keyword: clip(k), type, list: KEYWORDS[type].join(', ') }));
  for (const k of ['title', 'description']) if (node[k] !== undefined && typeof node[k] !== 'string') out.push(problem(at(path, k), 'schema_text', { keyword: k }));
  const order = (low, high) => { if (node[low] > node[high]) out.push(problem(path, 'schema_order', { low, high })); };
  if (type === 'string') {
    if (node.pattern !== undefined) checkPattern(node.pattern, at(path, 'pattern'), out);
    checkCount(node, 'minLength', MAX_LENGTH, path, out);
    checkCount(node, 'maxLength', MAX_LENGTH, path, out);
    order('minLength', 'maxLength');
  } else if (type === 'integer' || type === 'number') {
    for (const k of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']) if (node[k] !== undefined && !MATCH.number(node[k])) out.push(problem(at(path, k), 'schema_number', { keyword: k }));
    order('minimum', 'maximum');
  } else if (type === 'array') {
    checkCount(node, 'minItems', MAX_ITEMS, path, out);
    checkCount(node, 'maxItems', MAX_ITEMS, path, out);
    order('minItems', 'maxItems');
    if (node.items === undefined) out.push(problem(path, 'schema_missing', { keyword: 'items' }));
    else checkSchemaNode(node.items, at(path, 'items'), out);
  } else if (type === 'object') {
    if (node.additionalProperties !== false) out.push(problem(path, 'schema_closed'));
    if (!isPlain(node.properties)) { out.push(problem(path, 'schema_missing', { keyword: 'properties' })); return; }
    const names = Object.keys(node.properties);
    if (node.required !== undefined && !(Array.isArray(node.required) && node.required.every(k => names.includes(k)))) out.push(problem(at(path, 'required'), 'schema_required'));
    for (const k of names) {
      const p = at(at(path, 'properties'), k);
      if (/\{[a-zA-Z_][\w.]*\}/.test(k)) out.push(problem(p, 'schema_name', { key: clip(k) }));
      checkSchemaNode(node.properties[k], p, out);
    }
  }
  const fits = v => (v === null ? types.includes('null') : MATCH[type](v));
  if (node.enum !== undefined && KEYWORDS[type].includes('enum')) {
    if (!Array.isArray(node.enum) || !node.enum.length || node.enum.length > MAX_ENUM || node.enum.some(isNested)) out.push(problem(at(path, 'enum'), 'schema_enum', { limit: MAX_ENUM }));
    else if (!node.enum.every(fits)) out.push(problem(at(path, 'enum'), 'schema_value', { keyword: 'enum' }));
  }
  if (node.const !== undefined && KEYWORDS[type].includes('const') && !fits(node.const)) out.push(problem(at(path, 'const'), 'schema_value', { keyword: 'const' }));
}

/** 對象、陣列入參的 schema 能不能用：缺少的、不支持的約束都逐項指出，不會默默忽略。 */
export function checkSchema(schema, type, path = 'schema') {
  if (!isPlain(schema)) return [problem(path, 'schema_shape')];
  const out = bounds(schema, path, SCHEMA_LIMITS);
  if (!out.length) checkSchemaNode(schema, path, out);
  if (!out.length && schema.type !== type) out.push(problem(at(path, 'type'), 'schema_root', { type }));
  return out.length ? out.slice(0, MAX_PROBLEMS) : size(schema, path, SCHEMA_LIMITS);
}

/** 長文字入參的 maxLength 和 pattern。 */
export function checkLongText(def, path = def.name) {
  const out = [];
  checkCount(def, 'maxLength', MAX_LENGTH, path, out, 1);
  if (def.pattern === undefined || def.pattern === null || def.pattern === '') out.push(problem(path, 'schema_missing', { keyword: 'pattern' }));
  else checkPattern(def.pattern, at(path, 'pattern'), out);
  return out;
}
