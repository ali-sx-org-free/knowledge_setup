// 讀者對 CSV 某一列的「列格式」（docs/design/number-display.md §5）：只影響自己在這個瀏覽器裡看到的樣子，存在 localStorage，不送到服務端。
// 按使用者、附件、版本（草稿按內容標識）、表頭摘要和列的序號分開，換人、換版本、重名的列都不會串用。
// 只存格式參數；列名只存摘要，不存儲存格內容。缺使用者或版本標識、或瀏覽器不讓存時，只在這次打開頁面期間有效。
import { manualRule } from './number-format.js';

const KEY = 'knowledge.columnFormats';
const MAX_TABLES = 300;
let user = null;
const memory = new Map();

/** 登入、登出時由 app.js 調用。換了人就清掉只在這次有效的設置。 */
export function setFormatUser(id) {
  if (id === user) return;
  user = id || null;
  memory.clear();
}

/** 表頭 → 摘要（53 位）。不用 crypto.subtle：用 http 打開內網地址時沒有它。 */
export function headerDigest(header) {
  const s = JSON.stringify(header);
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${header.length}.${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}`;
}

/** 一張表的標識。待發布版本的內容可以換，用 etag 認；沒有 etag 就不算可靠。 */
export function formatScope({ fileId, version, pending = false, etag = null, header }) {
  const at = pending ? (etag ? `p:${etag}` : null) : version ? `v${version}` : null;
  return { key: JSON.stringify([user, fileId, at || `${pending ? 'p' : 'v'}?${version ?? ''}`, headerDigest(header)]), lasting: !!(user && at) };
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
/** 整份設置；瀏覽器不讓讀時返回 null，內容壞了當作沒有。 */
function load() {
  let raw;
  try { raw = localStorage.getItem(KEY); } catch { return null; }
  try { const all = JSON.parse(raw || '{}'); return isObj(all) ? all : {}; } catch { return {}; }
}

/** 這張表手動設過的列：{ 列序號: 設置 }，不認識的設置去掉。 */
export function columnFormats(scope) {
  const cols = memory.get(scope.key) || (scope.lasting ? load()?.[scope.key]?.cols : null);
  return Object.fromEntries(Object.entries(isObj(cols) ? cols : {}).filter(([j, set]) => /^\d+$/.test(j) && manualRule(set)));
}

function save(scope, cols) {
  const empty = !Object.keys(cols).length;
  const all = scope.lasting ? load() : null;
  if (all) {
    delete all[scope.key];
    if (!empty) all[scope.key] = { at: Date.now(), cols };
    const old = Object.keys(all).sort((a, b) => (all[b]?.at || 0) - (all[a]?.at || 0)).slice(MAX_TABLES);
    for (const k of old) delete all[k];
    try { localStorage.setItem(KEY, JSON.stringify(all)); memory.delete(scope.key); return; } catch { /* 存不下：只在這次有效 */ }
  }
  // 清空也要記住：瀏覽器裡可能還有一份改不掉的舊設置
  if (empty && !scope.lasting) memory.delete(scope.key); else memory.set(scope.key, cols);
}

/** 設置一列；set 為 null 是恢復自動。 */
export function setColumnFormat(scope, j, set) {
  const cols = columnFormats(scope);
  if (set) cols[j] = set; else delete cols[j];
  save(scope, cols);
}
export const resetColumnFormats = scope => save(scope, {});
