// 取值 Action 的結構化場景入參（docs/api/structured-inputs.md）：陣列、對象的檢查、渲染和比對。純函數。
// 結構由 Action 的配置決定，調用者只給得了 {input.x} 的值。值只代入一次，不會再當成模板或 JSON 解析；
// 陣列的順序和重複項、空陣列、空對象、內層的 null / false / 0 都照原樣保留。
import { RuleError } from './validity.js';
import { tr } from '../i18n/index.js';
import { looksLikeWriteSql } from './write-sql.js';

/** 上限：一個入參最多幾層；整份映射（代入前、代入後各算一次）最多幾個節點、JSON 最多幾個位元組。 */
export const STRUCTURE_LIMITS = { depth: 12, nodes: 2000, bytes: 64 * 1024 };
export const MAX_COMBINATIONS = 50;

const TEMPLATE = /\{([a-zA-Z_][\w.]*)\}/g;
const WHOLE = /^\{([a-zA-Z_][\w.]*)\}$/;
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);
const NESTED_SQL = /^\s*(?:SELECT\b[\s\S]*\bFROM\b|WITH\s+\w+\s+AS\s*\()/i;

export const isStructure = v => v !== null && typeof v === 'object';
export const hasStructure = inputs => Object.values(inputs || {}).some(isStructure);
export const isDangerousKey = k => DANGEROUS.has(k);
/** 欄位路徑：rpa.inputs.args[0].limit；不是識別符的鍵寫成 ["/success"]。 */
export const at = (path, key) => (typeof key === 'number' ? `${path}[${key}]` : /^[A-Za-z_]\w*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`);
export const wholeRef = v => (typeof v === 'string' ? WHOLE.exec(v)?.[1] ?? null : null);

const problem = (path, code, message) => ({ path, code, message });
/** 問題 → 400，error.problems 逐項帶欄位路徑。 */
export const structureError = problems => Object.assign(new RuleError(problems.map(p => `${p.path}：${p.message}`).join(tr('；')), 400, problems[0].code), { problems: problems.map(p => ({ name: p.path, ...p })) });

/**
 * 檢查一份映射（{ 場景入參: 值 }）：深度、節點數、位元組數、鍵和數字。返回問題列表，遇到超限就停（不會遞歸到底）。
 * root 是路徑的開頭；values 是要不要連頂層的標量一起算（位元組數一律算整份）。
 */
export function structureProblems(inputs, root = 'rpa.inputs', limits = STRUCTURE_LIMITS) {
  const out = [];
  let nodes = 0;
  const walk = (v, path, depth) => {
    if (++nodes > limits.nodes) { out.push(problem(path, 'structure_too_large', tr('節點太多（上限 {n} 個）', { n: limits.nodes }))); return false; }
    if (typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))) out.push(problem(path, 'invalid_input', tr('數字超出能準確表示的範圍：請改用文字')));
    if (!isStructure(v)) return true;
    if (depth > limits.depth) { out.push(problem(path, 'structure_too_large', tr('嵌套太深（上限 {n} 層）', { n: limits.depth }))); return false; }
    if (Array.isArray(v)) return v.every((x, i) => walk(x, at(path, i), depth + 1));
    return Object.keys(v).every(k => {
      const p = at(path, k);
      if (isDangerousKey(k)) { out.push(problem(p, 'invalid_input', tr('不能用「{key}」當鍵', { key: k }))); return true; }
      if (new RegExp(TEMPLATE.source).test(k)) { out.push(problem(p, 'invalid_input', tr('對象的鍵是固定的，不能放 {…} 變量'))); return true; }
      return walk(v[k], p, depth + 1);
    });
  };
  const done = Object.entries(inputs || {}).every(([k, v]) => walk(v, at(root, k), 1));
  if (done && !out.length) {
    const bytes = Buffer.byteLength(JSON.stringify(inputs ?? {}));
    if (bytes > limits.bytes) out.push(problem(root, 'structure_too_large', tr('內容太大：{n} 位元組，上限 {max}', { n: bytes, max: limits.bytes })));
  }
  return out;
}

/** 複製一份（檢查過之後才調用）：不和調用者的對象共用，寫進 YAML 時也不會變成引用。 */
export const copy = v => (Array.isArray(v) ? v.map(copy) : isStructure(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) : v);

/** 逐個走過葉子：fn(值, 路徑)。 */
export function eachLeaf(value, path, fn) {
  if (Array.isArray(value)) value.forEach((x, i) => eachLeaf(x, at(path, i), fn));
  else if (isStructure(value)) for (const [k, x] of Object.entries(value)) eachLeaf(x, at(path, k), fn);
  else fn(value, path);
}

/** 映射裡的變量和它們的位置：[{ ref, path, nested }]；nested 表示在陣列或對象裡面。 */
export function refsAt(inputs, root = 'rpa.inputs') {
  const out = [];
  for (const [k, v] of Object.entries(inputs || {})) {
    eachLeaf(v, at(root, k), (x, path) => {
      if (typeof x === 'string') for (const m of x.matchAll(TEMPLATE)) out.push({ ref: m[1], path, nested: isStructure(v) });
    });
  }
  return out;
}

/** 嵌套的文字裡不能藏 SQL：寫入語句一律不行；查詢語句不能放 {input.x}，嵌套裡的值不會轉成 SQL 字面量。 */
export function nestedSqlProblems(inputs, root = 'rpa.inputs') {
  const out = [];
  for (const [k, v] of Object.entries(inputs || {})) {
    if (!isStructure(v)) continue;
    eachLeaf(v, at(root, k), (x, path) => {
      if (looksLikeWriteSql(x)) out.push(problem(path, 'write_sql', tr('是寫入語句，不能登記成只讀的 Action')));
      else if (typeof x === 'string' && NESTED_SQL.test(x) && /\{input\./.test(x)) out.push(problem(path, 'sql_invalid', tr('嵌套的 SQL 不能放 {input.x}：把 SQL 放在頂層入參，並用 rpa.sqlInput 指出來')));
    });
  }
  return out;
}

const plain = v => isStructure(v) && !Array.isArray(v);
const MATCH = { array: Array.isArray, object: plain, string: v => typeof v === 'string', integer: v => Number.isInteger(v), number: v => typeof v === 'number' && Number.isFinite(v), boolean: v => typeof v === 'boolean' };
export const typeOf = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' && Number.isInteger(v) ? 'integer' : typeof v);
/** 值和場景宣告的型別對不對得上；沒有宣告、或不認識的型別不檢查（交給 RPA）。 */
export const matchesType = (v, type) => !Object.hasOwn(MATCH, type || '') || MATCH[type](v);

/**
 * 代入變量，返回 { value, problems }。
 *   整個值只有一個 {…}：保留原型別；夾在文字裡：換成文字。
 *   缺值不當成空字串；以 / 開頭的文字當作路徑，代入的值不能帶 / 或 ~，免得指到別的位置。
 * get(ref) 取變量的值；nullable(ref) 為 true 的變量，值是 null 時照 null 代入，不算缺值。
 */
export function renderStructure(template, path, get, nullable = () => false) {
  const problems = [];
  const missing = (p, ref) => { problems.push({ ...problem(p, 'missing_inputs', tr('{ref} 沒有值', { ref: `{${ref}}` })), ref }); };
  const walk = (v, p) => {
    if (Array.isArray(v)) return v.map((x, i) => walk(x, at(p, i)));
    if (isStructure(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, at(p, k))]));
    if (typeof v !== 'string') return v;
    const ref = wholeRef(v);
    if (ref) {
      const x = get(ref);
      if (x === null && nullable(ref)) return null;
      if (x === undefined || x === null) { missing(p, ref); return null; }
      return copy(x);
    }
    return v.replace(TEMPLATE, (all, r) => {
      const x = get(r);
      if (x === undefined || x === null) { missing(p, r); return ''; }
      const s = String(x);
      if (v.startsWith('/') && /[/~]/.test(s)) problems.push(problem(p, 'invalid_input', tr('{ref} 的值放在路徑裡，不能有 / 或 ~', { ref: `{${r}}` })));
      return s;
    });
  };
  const value = walk(template, path);
  return { value, problems };
}

/** 內容相等：對象不看鍵的順序，陣列看順序，型別要一樣。 */
export const exact = v => JSON.stringify(v, (k, x) => (plain(x) ? Object.fromEntries(Object.keys(x).sort().map(n => [n, x[n]])) : x)) ?? 'undefined';
export const sameValue = (a, b) => exact(a) === exact(b);

// ------------------------------------------------------------------ 允許的組合（rpa.combinations）
/**
 * 允許的組合：[{ 場景入參: 值, … }]，每一組列出同樣的入參。代入後的入參必須整組等於其中一組，否則不派發。
 *   - 入參要在 rpa.inputs 裡映射過；固定值的入參，組合裡寫的必須就是那個固定值；
 *   - 整個值由調用者的可選值決定時，組合裡的值要在可選值內；
 *   - 組合裡可以用映射同一個入參時用過的變量，但不能整個就是一個調用者入參（那等於沒有限制）。
 */
export function normalizeCombinations(list, inputs, callerInputs = []) {
  if (list === undefined || list === null) return null;
  const fail = (path, message) => { throw structureError([problem(path, 'invalid_input', message)]); };
  const root = 'rpa.combinations';
  if (!Array.isArray(list) || !list.length || list.length > MAX_COMBINATIONS || list.some(c => !plain(c) || !Object.keys(c).length)) fail(root, tr('必須是 1 到 {n} 個組合的列表，每個組合寫成 { 場景入參: 值 }', { n: MAX_COMBINATIONS }));
  const problems = list.flatMap((c, i) => structureProblems(c, at(root, i)));
  if (problems.length) throw structureError(problems);
  const keys = Object.keys(list[0]).sort();
  list.forEach((c, i) => {
    const p = at(root, i);
    if (!sameValue(Object.keys(c).sort(), keys)) fail(p, tr('每個組合要列出同樣的入參：{list}', { list: keys.join(tr('、')) }));
    for (const [k, v] of Object.entries(c)) {
      const path = at(p, k);
      if (!Object.hasOwn(inputs, k)) fail(path, tr('rpa.inputs 裡沒有映射這個入參'));
      if (v === null) fail(path, tr('不能是 null'));
      const used = new Set(refsAt({ [k]: inputs[k] }).map(r => r.ref));
      const refs = refsAt({ [k]: v }).map(r => r.ref);
      const strange = refs.find(r => !used.has(r));
      if (strange) fail(path, tr('{ref} 沒有用在這個入參的映射裡', { ref: `{${strange}}` }));
      if (wholeRef(v)?.startsWith('input.')) fail(path, tr('不能整個由調用者決定：要寫出允許的值'));
      if (!used.size && !sameValue(v, inputs[k])) fail(path, tr('這個入參固定是 {value}，這個組合永遠不會成立', { value: JSON.stringify(inputs[k]) }));
      const ref = wholeRef(inputs[k]);
      const def = ref && callerInputs.find(d => `input.${d.name}` === ref);
      if (def?.enum && !refs.length && !def.enum.some(e => String(e) === String(v))) fail(path, tr('{value} 不在入參 {name} 的可選值內，這個組合永遠不會成立', { value: JSON.stringify(v), name: def.name }));
    }
  });
  return copy(list);
}

/**
 * 管道登記的「決定調用什麼」的入參（rpa.operationInputs[場景 ID]，例如接口、方法、參數簽名）：
 * 只能是固定值，或列在 rpa.combinations 裡逐組寫死。返回沒有寫死的入參名。
 */
export function looseOperationInputs(rpa, names = []) {
  const fixed = v => !refsAt({ v }).length;
  return names.filter(n => {
    const v = rpa?.inputs?.[n];
    if (v === undefined || fixed(v)) return false;
    return !(rpa.combinations?.length && rpa.combinations.every(c => Object.hasOwn(c, n) && fixed(c[n])));
  });
}
