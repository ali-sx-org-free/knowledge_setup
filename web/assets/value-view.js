// 一個值該怎麼顯示：短值放大、一句話用正文字號、長文字放進保留換行的方框。
// 取值卡片、答案面板、執行記錄和規則模板的答案共用（不依賴 DOM，服務端與測試直接 import）。

/** 顯示寬度：中日韓文字和全形標點算 2，其餘算 1。 */
export const textWidth = s => [...String(s ?? '')].reduce((n, c) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(c) ? 2 : 1), 0);

const LONG = 120; // 超過這麼多字就是長文字
const SHORT = 40; // 顯示寬度不超過這個數才可以放大
const COMPACT_JSON = 60; // 不超過的對象和陣列留在一行

/** 值的文字：對象和陣列寫成 JSON（長的分行），其他照原樣，不改換行、縮排和內容。 */
export function valueText(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value !== 'object') return String(value);
  const compact = JSON.stringify(value);
  return compact.length <= COMPACT_JSON ? compact : JSON.stringify(value, null, 2);
}

/**
 * 一個值的顯示方式：{ kind, text }。short 短值；line 一句話；block 長文字，放進方框。
 * 欄位宣告為長文字（type = text）、有換行、或超過 120 個字的，都是長文字。
 */
export function valueView(value, type = null) {
  const text = valueText(value);
  if (text === '—') return { kind: 'short', text };
  if (type === 'text' || /[\r\n]/.test(text) || text.length > LONG) return { kind: 'block', text };
  return { kind: typeof value !== 'object' && textWidth(text) <= SHORT ? 'short' : 'line', text };
}

export const isBlock = view => view.kind === 'block';

/** 值放進 Markdown 代碼塊；值裡有 ``` 時用更長的圍欄。 */
export function fenced(value) {
  const text = valueText(value);
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(m => m[0].length + 1)));
  return `${fence}\n${text}\n${fence}`;
}
