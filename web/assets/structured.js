// 取值 Action 的結構化場景入參在後台怎麼顯示和編輯（docs/api/structured-inputs.md）。純函數，不依賴 DOM。
// 這裡只做表單要的檢查（JSON 格式、型別、數字精度）；其餘規則以服務端為準。
import { t } from './i18n.js';
import { valueText } from './value-view.js';
import { isStructured, isLongText, isNative, isContract, checkValue, checkSchema, checkLongText } from './input-contract.js';

export const isNested = v => v !== null && typeof v === 'object';
/** 這個場景入參用 JSON 編輯：契約宣告為陣列或對象，或映射裡已經是。 */
export const usesJson = (spec, value) => ['array', 'object'].includes(spec?.type) || isNested(value);
/** 顯示一個值：空字串寫成 ""，陣列和對象寫成 JSON。 */
export const showValue = v => (v === '' ? '""' : isNested(v) ? JSON.stringify(v) : String(v));
/** 放進編輯框的文字：短的一行，長的分行縮排。 */
export const editText = v => (v === undefined || v === null ? '' : isNested(v) ? valueText(v) : String(v));

const WHOLE = /^\{[A-Za-z_][\w.]*\}$/;
const key = (path, k) => (typeof k === 'number' ? `${path}[${k}]` : /^[A-Za-z_]\w*$/.test(k) ? `${path}.${k}` : `${path}[${JSON.stringify(k)}]`);
const fail = (path, message) => { throw Object.assign(new Error(`${path}：${message}`), { path }); };

function parseJson(text, path) {
  let v;
  try { v = JSON.parse(text); } catch (e) {
    const bare = /(^|[^"\w}])\{[A-Za-z_][\w.]*\}/.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '""')) ? t('。變量要放在引號裡，例如 "{input.key}"') : '';
    fail(path, `${t('JSON 格式錯誤：{message}', { message: e.message })}${bare}`);
  }
  const walk = (x, p) => {
    if (typeof x === 'number' && Number.isInteger(x) && !Number.isSafeInteger(x)) fail(p, t('數字太大，不能準確表示：請加引號改成文字'));
    if (Array.isArray(x)) x.forEach((y, i) => walk(y, key(p, i)));
    else if (isNested(x)) for (const [k, y] of Object.entries(x)) walk(y, key(p, k));
  };
  walk(v, path);
  return v;
}

/**
 * 編輯框的文字 → 映射的值。留空返回 undefined（不寫這個入參，用場景的預設值）；整個是一個 {…} 變量時照文字保留。
 * 格式或型別不對時拋錯，訊息和 error.path 指出欄位；編輯框的內容由調用者保留。
 */
export function parseNested(raw, type, path) {
  const text = String(raw ?? '').trim();
  if (!text) return undefined;
  if (WHOLE.test(text)) return text;
  const v = parseJson(text, path);
  if (type === 'array' && !Array.isArray(v)) fail(path, t('要的是陣列，例如 [] 或 ["a"]'));
  if (type === 'object' && (!isNested(v) || Array.isArray(v))) fail(path, t('要的是對象，例如 {} 或 {"a": 1}'));
  return v;
}

// ------------------------------------------------------------------ 調用者的原生入參（docs/api/input-contracts.md）
const problemText = list => `${list.slice(0, 3).map(p => `${p.path}：${t(p.key, p.params)}`).join(t('；'))}${list.length > 3 ? t('；另有 {n} 項', { n: list.length - 3 }) : ''}`;

/** 一段 JSON 文字 → 值；留空返回 undefined。格式錯誤和不能準確表示的數字都帶路徑拋錯。 */
export const parseValue = (raw, path) => (String(raw ?? '').trim() ? parseJson(String(raw).trim(), path) : undefined);

/** 入參的契約寫得對不對：和保存時服務端用同一份規則。返回說明文字，沒問題返回空字串。 */
export function contractProblem(def) {
  const path = `inputs.${def.name}`;
  const problems = isStructured(def) ? checkSchema(def.schema, def.type, `${path}.schema`) : isLongText(def) ? checkLongText(def, path) : [];
  if (!problems.length && isNative(def)) for (const k of ['default', 'example']) if (def[k] !== undefined && !(k === 'example' && def[k] === null)) problems.push(...checkValue(def, def[k], `${path}.${k}`));
  return problemText(problems);
}

/**
 * 參數框的文字 → 要送出的值；沒有給返回 undefined。對象和陣列按 JSON 讀，長文字一個字都不改；
 * 送出前先按契約檢查（和服務端同一份規則）。其他入參照舊送文字，由服務端轉型。
 */
export function parseInput(def, raw, isNull = false) {
  if (isNull) return null;
  if (!isNative(def)) return raw === '' || raw === null || raw === undefined ? undefined : raw;
  const v = isStructured(def) ? parseValue(raw, def.name) : raw === '' ? undefined : raw;
  if (v === undefined) return undefined;
  const wrong = contractProblem({ ...def, default: undefined, example: undefined }) || problemText(checkValue(def, v));
  if (wrong) throw new Error(wrong);
  return v;
}

/** 契約的重點，寫在參數旁邊：型別、上限、能不能是 null、省略時用什麼。 */
export function contractNotes(def) {
  if (!isContract(def)) return [];
  return [
    def.type === 'object' ? t('對象，按 schema 檢查') : def.type === 'array' ? t('陣列，最多 {n} 項', { n: def.schema?.maxItems ?? 50 }) : isLongText(def) ? t('最多 {n} 個字，逐字傳遞', { n: def.maxLength }) : '',
    def.nullable ? t('可以是 null') : '',
    !def.required && def.default !== undefined ? t('省略時用 {value}', { value: JSON.stringify(def.default) }) : ''
  ].filter(Boolean);
}

/** 記錄裡的摘要（對象、陣列、長文字只留型別、大小和雜湊的開頭）。 */
const isSealed = v => v?.sealed === true && typeof v.sha256 === 'string';
const sealedText = v => (v.type === 'string' ? t('長文字（{n} 字，摘要 {hash}）', { n: v.size, hash: v.sha256 }) : v.type === 'array' ? t('陣列（{n} 項，摘要 {hash}）', { n: v.items, hash: v.sha256 }) : t('對象（{n} 字，摘要 {hash}）', { n: v.size, hash: v.sha256 }));
/** 一個參數寫成文字：摘要、清單和單個值。 */
export const inputText = v => (isSealed(v) ? sealedText(v) : Array.isArray(v) ? v.join(',') : String(v));
/** 場景入參裡的摘要換成一句話，其餘不變。 */
export const readable = v => (isSealed(v) ? sealedText(v) : Array.isArray(v) ? v.map(readable) : isNested(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, readable(x)])) : v);

/** 允許的組合（rpa.combinations）：留空返回 undefined。 */
export const parseCombinations = raw => (String(raw ?? '').trim() ? parseNested(raw, 'array', 'rpa.combinations') : undefined);

/** 進階 JSON 帶回表單之後，表單裡沒有的內容（返回路徑）：這些按保存時不會帶上，要告訴使用者。空值不算。 */
export function lostPaths(json, form, path = '') {
  if (json === null || json === undefined || json === '') return [];
  if (!isNested(json)) return json === form ? [] : [path];
  if (!isNested(form) || Array.isArray(json) !== Array.isArray(form)) return Object.keys(json).length ? [path] : [];
  return Object.keys(json).flatMap(k => lostPaths(json[k], form[k], path ? key(path, Array.isArray(json) ? Number(k) : k) : k));
}
