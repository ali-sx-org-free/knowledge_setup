// 取值 Action 的原生入參契約，服務端這一側（docs/api/input-contracts.md）。規則和後台共用 web/assets/input-contract.js；
// 這裡加上翻譯、正則的時間上限，以及記錄裡用的摘要：對象、陣列和長文字不原樣留在記錄、日誌和錯誤裡。
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { RuleError } from './validity.js';
import { tr } from '../i18n/index.js';
import { exact, copy, eachLeaf } from './structure.js';
import { isStructured, isLongText, isNative, isContract, hasContract, checkValue, checkSchema, checkLongText, typeOf } from '../../web/assets/input-contract.js';

export { isStructured, isLongText, isNative, isContract, hasContract };

const NATIVE_TYPES = ['object', 'array'];
const MATCH_MS = 250; // 一個入參的檢查最多用多久
const PROBE_MS = 200; // 保存時試每條 pattern 最多用多久
const isSet = v => v !== undefined && v !== null;

/** 帶時間上限執行一段同步檢查：寫得不好的正則可能算很久，到時間就中止。超時返回 undefined。 */
const sandbox = vm.createContext({ run: null });
const script = new vm.Script('run()');
function bounded(fn, timeout) {
  let out;
  sandbox.run = () => { out = fn(); };
  try { script.runInContext(sandbox, { timeout }); } catch (err) {
    if (err?.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw err;
    return undefined;
  } finally { sandbox.run = null; }
  return out;
}

const told = p => ({ path: p.path, code: p.code, message: tr(p.key, p.params), ...(isSet(p.params.actual) ? { actual: p.params.actual } : {}), ...(isSet(p.params.limit) ? { limit: p.params.limit } : {}) });
const contractError = (problems, code) => Object.assign(new RuleError(`${problems.slice(0, 5).map(p => `${p.path}：${p.message}`).join(tr('；'))}${problems.length > 5 ? tr('；另有 {n} 項', { n: problems.length - 5 }) : ''}`, 400, code), { problems: problems.map(p => ({ name: p.path, ...p })) });

// ------------------------------------------------------------------ 保存時
/** schema 裡（或長文字入參上）的每一條 pattern：[{ pattern, maxLength, path }]。 */
function patternsOf(def, path) {
  const out = [];
  const walk = (s, p) => {
    if (s.pattern !== undefined) out.push({ pattern: s.pattern, maxLength: s.maxLength ?? 200, path: `${p}.pattern` });
    if (s.items) walk(s.items, `${p}.items`);
    for (const [k, x] of Object.entries(s.properties || {})) walk(x, `${p}.properties.${k}`);
  };
  walk(isStructured(def) ? def.schema : def, isStructured(def) ? `${path}.schema` : path);
  return out;
}

/** 用一長串同樣的字試每條 pattern：會讓檢查卡住的（例如 (a+)+）不能保存。 */
export function slowPatternProblems(defs) {
  return defs.flatMap(def => patternsOf(def, `inputs.${def.name}`)).filter(({ pattern, maxLength }) => {
    const re = new RegExp(`^(?:${pattern})$`, 'u');
    const chars = new Set(['a', 'A', '0', '-', '_', '=', '+', '/', '.', ' ', ...[...String(pattern).replace(/\\./g, '')].filter(c => /[\p{L}\p{N}]/u.test(c)).slice(0, 20)]);
    return bounded(() => { for (const c of chars) re.test(`${c.repeat(Math.min(maxLength, 2000))}\u0001`); return true; }, PROBE_MS) === undefined;
  }).map(({ path }) => ({ path, code: 'schema_pattern_slow', message: tr('這條 pattern 對長文字算得太慢，可能是重複裡面又有重複，例如 (a+)+：請改寫') }));
}

/**
 * 一個用了契約欄位的入參 → 規範形態。缺少或不支持的約束一律拒絕並說明，不會默默丟掉。
 *   對象、陣列：schema 必填，其餘約束都寫在 schema 裡；長文字（maxLength）：pattern 必填；nullable：可以明確給 null。
 *   可選（required: false）必須有 default，場景才拿得到固定個數的參數。
 */
export function contractInput(d, { name, type, label, legacy }) {
  const path = `inputs.${name}`;
  const problems = [];
  const fail = (key, message) => problems.push({ path: key ? `${path}.${key}` : path, code: 'invalid_input', message });
  const native = isNative({ ...d, type });
  if (isSet(d.nullable) && typeof d.nullable !== 'boolean') fail('nullable', tr('{name} 必須是 true 或 false', { name: 'nullable' }));
  let out = { name, label, type, required: d.required === true };
  if (isStructured({ type })) {
    const outside = ['pattern', 'enum', 'labels', 'from', 'fromObjects', 'maxLength'].filter(k => isSet(d[k]) && d[k] !== '');
    if (outside.length) fail(null, tr('對象和陣列不能用 {list}：約束寫在 schema 裡', { list: outside.join(', ') }));
    problems.push(...checkSchema(d.schema, type, `${path}.schema`).map(told));
    out.schema = d.schema;
  } else {
    if (isSet(d.schema)) fail('schema', tr('只能用在 object 和 array'));
    if (isLongText(d)) {
      const outside = ['enum', 'labels', 'from', 'fromObjects'].filter(k => isSet(d[k]));
      if (type !== 'string') fail('maxLength', tr('只能用在 string'));
      else if (outside.length) fail(null, tr('長文字逐字傳遞，不能用 {list}', { list: outside.join(', ') }));
      problems.push(...checkLongText({ maxLength: d.maxLength, pattern: d.pattern }, path).map(told));
      Object.assign(out, { maxLength: d.maxLength, pattern: d.pattern });
    } else if (type === 'list') fail('nullable', tr('清單不能是 null：請用 type: array'));
    else out = { ...legacy(), required: d.required === true };
  }
  if (d.nullable === true) out.nullable = true;
  if (problems.length) throw contractError(problems, 'input_contract_invalid');
  const check = (key, value) => problems.push(...checkValue(out, value, `${path}.${key}`).map(told));
  if (native) {
    delete out.example;
    if (isSet(d.example) && d.example !== '') { check('example', d.example); out.example = d.example; }
  }
  const given = d.default !== undefined && (native || d.default !== '');
  if (given) {
    if (native || d.default === null) { check('default', d.default); out.default = d.default; }
    if (d.required === true) fail('default', tr('必填的入參不會用到 default：要讓調用者可以省略，請寫 required: false'));
  } else if (d.required === false) fail('default', tr('可選的入參要寫 default：省略時交給場景的值'));
  else out.required = true;
  if (problems.length) throw contractError(problems, 'input_contract_invalid');
  return copy(out);
}

/** 保存時不認識的約束：以前會默默丟掉，現在說明該怎麼寫。 */
const UNSUPPORTED = ['minLength', 'minItems', 'maxItems', 'uniqueItems', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'format', 'const', 'items', 'properties', 'additionalProperties', 'oneOf', 'anyOf', 'allOf', 'not', '$ref'];
export function unsupportedMessage(d, name, limit) {
  const list = UNSUPPORTED.filter(k => isSet(d[k]));
  return list.length ? tr('入參 {name} 不支持 {list}：對象和陣列的約束寫在 schema 裡；清單固定最多 {n} 個、會去重並轉成文字，要別的上限或要保留型別、順序和重複，請用 type: array', { name, list: list.join(', '), n: limit }) : null;
}
export const isNativeType = type => NATIVE_TYPES.includes(type);

// ------------------------------------------------------------------ 調用時
/** 調用者給的值按契約檢查，原樣返回；不符合時拋 400 invalid_input，problems 逐項帶路徑、原因、長度或個數和上限。 */
export function acceptNative(def, value) {
  const problems = bounded(() => checkValue(def, value), MATCH_MS);
  if (problems === undefined) throw contractError([{ path: def.name, code: 'pattern_timeout', message: tr('格式檢查太久，已中止：請負責人改寫這個入參的 pattern') }], 'invalid_input');
  if (problems.length) throw contractError(problems.map(told), 'invalid_input');
  return value;
}

/** 契約 Action 不理會沒宣告的入參會讓人以為生效了：一律拒絕。_object 是選客體用的。 */
export function undeclared(defs, given) {
  if (!hasContract(defs)) return [];
  return Object.keys(given || {}).filter(k => k !== '_object' && !defs.some(d => d.name === k)).slice(0, 20).map(k => {
    const name = k.length > 60 ? `${k.slice(0, 60)}…` : k;
    return { name, label: name, path: name, code: 'unknown_field', message: tr('沒有宣告這個入參') };
  });
}

// ------------------------------------------------------------------ 記錄和訊息
const sha256 = text => createHash('sha256').update(text).digest('hex');
/** 快取和合併用的鍵；有原生入參時只留雜湊。 */
export function inputsKey(defs, inputs) {
  const rows = Object.keys(inputs).sort().map(k => [k, inputs[k]]);
  return holdsNative(defs, inputs) ? `sha256:${sha256(exact(rows))}` : JSON.stringify(rows);
}
/** 這次調用有沒有對象、陣列或長文字的值（null 不算）。 */
export const holdsNative = (defs, inputs) => (defs || []).some(d => isNative(d) && isSet(inputs?.[d.name]));

/** 一個值的摘要：型別、大小和內容雜湊的前 12 位，用來核對是不是同一個值。 */
export function sealValue(value) {
  if (!isSet(value)) return value;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { sealed: true, type: typeOf(value), size: text.length, ...(Array.isArray(value) ? { items: value.length } : {}), sha256: sha256(text).slice(0, 12) };
}
export const sealInputs = (defs, inputs) => Object.fromEntries(Object.entries(inputs || {}).map(([k, v]) => [k, (defs || []).some(d => d.name === k && isNative(d)) ? sealValue(v) : v]));
const isSealed = v => v?.sealed === true && typeof v.sha256 === 'string';
/** 參數寫進一句話時的文字：摘要、清單和單個值。 */
export function inputText(v) {
  if (isSealed(v)) return v.type === 'string' ? tr('長文字（{n} 字，摘要 {hash}）', { n: v.size, hash: v.sha256 }) : v.type === 'array' ? tr('陣列（{n} 項，摘要 {hash}）', { n: v.items, hash: v.sha256 }) : tr('對象（{n} 字，摘要 {hash}）', { n: v.size, hash: v.sha256 });
  return Array.isArray(v) ? v.join(',') : String(v);
}

/** 外部返回的文字（RPA 的錯誤訊息）裡出現的原生入參換成 …，並限制長度。 */
export function scrubText(text, defs, inputs) {
  const found = new Set();
  const add = s => {
    if (s.length < 6) return;
    found.add(s).add(JSON.stringify(s).slice(1, -1));
    try { found.add(encodeURIComponent(s)); } catch { /* 不成對的代理字元 */ }
  };
  for (const d of defs || []) {
    const v = inputs?.[d.name];
    if (!isNative(d) || !isSet(v)) continue;
    if (typeof v !== 'string') { const json = JSON.stringify(v); add(json); found.add(json.replace(/,/g, ', ')); }
    eachLeaf(v, '', x => { if (typeof x === 'string') add(x); });
  }
  const out = [...found].sort((a, b) => b.length - a.length).reduce((s, x) => s.split(x).join('…'), String(text));
  return out.length > 500 ? `${out.slice(0, 500)}…` : out;
}
