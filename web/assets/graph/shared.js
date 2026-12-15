// 圖譜畫布共用的常量與小工具（純函數，瀏覽器和 Node 測試都能用）。
export const TYPE_COLORS = { 系統: '#147fe6', 業務對象: '#248569', 流程: '#7a5af5', 規則: '#b8661f', 指標: '#0b8fa3', 別名: '#8a99ad' };
export const TYPE_ORDER = ['系統', '業務對象', '流程', '規則', '指標', '別名'];
// 關係類型的顏色只在懸停、選中和分欄裡出現；預設的線都是淺灰色（設計 §4）
export const REL_COLORS = { 依賴: '#3b5bdb', 擁有: '#1971c2', 產出: '#2b8a3e', 消費: '#d9480f', 約束: '#a65f1c', 計算自: '#0c8599', 組成: '#6741d9', 是一種: '#495057', 後續: '#9c36b5', 關聯: '#7b8794', 別名: '#98a6b5' };
// 分欄的組順序（設計 §7）
export const REL_ORDER = ['依賴', '擁有', '產出', '消費', '約束', '計算自', '組成', '是一種', '後續', '關聯', '別名'];
export const LEVELS = ['L0', 'L1', 'L2'];

/** 主體圓點半徑：被問次數越多越大（6–13）。 */
export const radius = d => 6 + Math.min(7, Math.log2((d.usage || 0) + 1) * 1.1);

/** 沒有 canvas 時估算文字寬度：中日韓字一個字寬，其他約 0.58 個字寬。 */
export function estimateWidth(text, px = 11) {
  let w = 0;
  for (const ch of String(text || '')) w += /[⺀-鿿豈-﫿＀-￯]/.test(ch) ? px : px * 0.58;
  return w;
}

/** 量文字寬度：瀏覽器用 canvas，Node 測試用估算；結果按（字體, 文字）快取。 */
export function makeMeasure() {
  const cache = new Map();
  let ctx = null;
  try { ctx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null; } catch { ctx = null; }
  return (text, font = '11px system-ui, sans-serif') => {
    const key = font + '\u0000' + text;
    if (cache.has(key)) return cache.get(key);
    let w;
    if (ctx) { ctx.font = font; w = ctx.measureText(String(text)).width; } else w = estimateWidth(text, parseFloat(font) || 11);
    cache.set(key, w);
    return w;
  };
}

/** 超過 maxW 的文字截斷並加「…」。 */
export function fitText(text, maxW, measure, font) {
  const s = String(text ?? '');
  if (measure(s, font) <= maxW) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure(s.slice(0, mid) + '…', font) <= maxW) lo = mid; else hi = mid - 1;
  }
  return s.slice(0, Math.max(1, lo)) + '…';
}

/** ID → [0, 1) 的穩定雜湊（FNV-1a）：初始位置由 ID 決定，新增主體不會打亂其他主體。 */
export function hashUnit(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 100000) / 100000;
}

/** 一組字串的雜湊（用作排版快取的鍵）。 */
export function hashKey(parts) {
  let h = 2166136261;
  for (const p of parts) for (let i = 0; i < p.length; i++) { h ^= p.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36) + ':' + parts.length;
}

/** 每個主體的鄰居集合。 */
export function neighbors(edges) {
  const m = new Map();
  const add = (a, b) => { if (!m.has(a)) m.set(a, new Set()); m.get(a).add(b); };
  for (const e of edges) { add(e.from, e.to); add(e.to, e.from); }
  return m;
}
