// 取值 Action 的結構化場景入參在後台怎麼顯示和編輯（docs/api/structured-inputs.md）。純函數，不依賴 DOM。
// 這裡只做表單要的檢查（JSON 格式、型別、數字精度）；其餘規則以服務端為準。
import { t } from './i18n.js';
import { valueText } from './value-view.js';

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

/** 允許的組合（rpa.combinations）：留空返回 undefined。 */
export const parseCombinations = raw => (String(raw ?? '').trim() ? parseNested(raw, 'array', 'rpa.combinations') : undefined);

/** 進階 JSON 帶回表單之後，表單裡沒有的內容（返回路徑）：這些按保存時不會帶上，要告訴使用者。空值不算。 */
export function lostPaths(json, form, path = '') {
  if (json === null || json === undefined || json === '') return [];
  if (!isNested(json)) return json === form ? [] : [path];
  if (!isNested(form) || Array.isArray(json) !== Array.isArray(form)) return Object.keys(json).length ? [path] : [];
  return Object.keys(json).flatMap(k => lostPaths(json[k], form[k], path ? key(path, Array.isArray(json) ? Number(k) : k) : k));
}
