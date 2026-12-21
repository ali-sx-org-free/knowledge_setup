// 文檔庫列表的純函數：排序、分組、審閱隊列的上一篇和下一篇。
// 前後端共用（不依賴 DOM 和介面文字）：服務端 GET /docs 的 sort、後台列表和測試都 import 這裡。
// 列表項是 GET /docs 返回的摘要（id、title、status、revision、owner、updatedAt、submitted、review、subjects、tags、folder、template）。

// 名稱和編號按自然順序：UC-2 在 UC-10 前面。數字、字母開頭的在前，漢字開頭的在後（和常見的文件管理器一樣），
// 漢字按語言的排序規則：簡體中文按拼音，繁體中文按筆畫。locale 不給時用執行環境的預設語言。
const collators = new Map();
const collatorOf = locale => {
  const k = locale || '';
  if (!collators.has(k)) collators.set(k, new Intl.Collator(locale || undefined, { numeric: true, sensitivity: 'base' }));
  return collators.get(k);
};
const HAN = /^\s*\p{Script=Han}/u;
export function naturalCompare(a, b, locale) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  return HAN.test(x) - HAN.test(y) || collatorOf(locale).compare(x, y);
}

/** 狀態的先後：等人處理的（待審、修訂待審）在前，其次草稿、修訂中、已發布、已廢止。 */
export function statusRank(d) {
  if (d.status === '待審' || d.revision === '修訂待審') return 0;
  if (d.status === '草稿') return 1;
  if (d.revision) return 2;
  return d.status === '已發布' ? 3 : 4;
}
const timeOf = v => (v ? Date.parse(v) || 0 : 0);
const lastIfEmpty = (a, b) => (!a) - (!b);

/**
 * 排序鍵和每個鍵的預設順序；sort 前綴 - 反轉。
 * updated 最新的在前；title、id、owner 正序；status 待審在前；submitted 等得最久的在前（沒有待審的排最後）；review 最快到期的在前。
 */
export const DOC_SORTS = {
  updated: (a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt),
  title: (a, b, cmp = naturalCompare) => cmp(a.title, b.title),
  id: (a, b, cmp = naturalCompare) => cmp(a.id, b.id),
  status: (a, b) => statusRank(a) - statusRank(b),
  owner: (a, b, cmp = naturalCompare) => lastIfEmpty(a.owner, b.owner) || cmp(a.owner, b.owner),
  submitted: (a, b) => lastIfEmpty(a.submitted, b.submitted) || timeOf(a.submitted?.at) - timeOf(b.submitted?.at),
  review: (a, b) => lastIfEmpty(a.review?.nextAt, b.review?.nextAt) || String(a.review?.nextAt || '').localeCompare(String(b.review?.nextAt || ''))
};
export const SORT_KEYS = Object.keys(DOC_SORTS);
/** 'title' → { key: 'title', reverse: false }；'-title' → reverse: true；不認識的鍵返回 null。 */
export function parseSort(sort) {
  const s = String(sort || '').trim();
  const key = s.replace(/^-/, '');
  return DOC_SORTS[key] ? { key, reverse: s.startsWith('-') } : null;
}

/**
 * 按 sort 排序（返回新數組）。sort 為空時保持原順序（搜索結果按相關度）。locale 決定漢字的排序規則。
 * 「空值排最後」不跟著反轉：倒序看負責人時，沒有負責人的仍在最後。同順序時按編號。
 */
export function sortDocs(items, sort, { locale } = {}) {
  const p = parseSort(sort);
  if (!p) return [...items];
  const by = DOC_SORTS[p.key];
  const text = (x, y) => naturalCompare(x, y, locale);
  const dir = p.reverse ? -1 : 1;
  const empty = { owner: d => !d.owner, submitted: d => !d.submitted, review: d => !d.review?.nextAt }[p.key];
  return [...items].sort((a, b) => (empty ? empty(a) - empty(b) : 0) || by(a, b, text) * dir || text(a.id, b.id));
}

export const GROUP_KEYS = ['subject', 'status', 'folder', 'template', 'owner', 'tag'];
const STATUS_GROUPS = ['待審', '草稿', '修訂中', '已發布', '已廢止'];
/** 狀態分組：修訂待審歸「待審」，修訂中歸「修訂中」。 */
export const statusGroupOf = d => (d.revision === '修訂待審' ? '待審' : d.revision === '修訂中' ? '修訂中' : d.status);

/**
 * 分組。by：subject（關聯主體）、status、folder、template、owner、tag。
 * 主體和標籤是多值的：一篇文檔在它的每個主體（標籤）下都出現一次；沒有的歸進 key 為 '' 的一組，放在最後。
 * 組的順序：主體、標籤、負責人按篇數多的在前（同數按名稱）；狀態按待審、草稿、修訂中、已發布、已廢止；文件夾、模板按名稱。
 * 組內保持傳入的順序（先排序再分組）。label(key) 給出組名，用來排序同數的組。返回 [{ key, items }]。
 */
export function groupDocs(items, by, { label = k => k, locale } = {}) {
  if (!GROUP_KEYS.includes(by)) return [{ key: null, items: [...items] }];
  const keysOf = {
    subject: d => d.subjects || [],
    tag: d => d.tags || [],
    owner: d => (d.owner ? [d.owner] : []),
    status: d => [statusGroupOf(d)],
    folder: d => [d.folder || ''],
    template: d => [d.template || '']
  }[by];
  const buckets = new Map();
  for (const d of items) {
    const keys = [...new Set(keysOf(d))];
    for (const k of keys.length ? keys : ['']) {
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(d);
    }
  }
  const groups = [...buckets].map(([key, list]) => ({ key, items: list }));
  const byName = (a, b) => naturalCompare(label(a.key), label(b.key), locale);
  const order = by === 'status'
    ? (a, b) => rankOf(STATUS_GROUPS, a.key) - rankOf(STATUS_GROUPS, b.key)
    : by === 'folder' || by === 'template' ? byName : (a, b) => b.items.length - a.items.length || byName(a, b);
  return groups.sort((a, b) => (a.key === '') - (b.key === '') || order(a, b));
}
const rankOf = (list, v) => { const i = list.indexOf(v); return i < 0 ? list.length : i; };

/** 待審了幾天（不足一天為 0）；沒有提交時間時為 null。 */
export function waitingDays(submitted, now = Date.now()) {
  const at = timeOf(submitted?.at);
  return at ? Math.max(0, Math.floor((now - at) / 86400000)) : null;
}

/** 列表中顯示前 n 個，其餘收成 +N：返回 { shown, rest }。 */
export function clip(list, n) {
  const arr = Array.isArray(list) ? list : [];
  return { shown: arr.slice(0, n), rest: arr.slice(n) };
}

/**
 * 審閱隊列：從列表打開文檔時記下列表的順序（去重），文檔頁據此顯示「第 i / n 篇」、上一篇和下一篇。
 * 返回 { index, total, prev, next }；文檔不在隊列裡時返回 null。skip 是已經處理掉、要跳過的文檔。
 */
export function queuePosition(ids, id, { skip = [] } = {}) {
  const list = Array.isArray(ids) ? ids : [];
  const i = list.indexOf(id);
  if (i < 0) return null;
  const gone = new Set(skip);
  let prev = null;
  for (let j = i - 1; j >= 0; j--) if (!gone.has(list[j])) { prev = list[j]; break; }
  let next = null;
  for (let j = i + 1; j < list.length; j++) if (!gone.has(list[j])) { next = list[j]; break; }
  return { index: i, total: list.length, prev, next };
}

/** 列表順序去重（分組時一篇文檔可能出現幾次）。 */
export const uniqueIds = rows => [...new Set(rows)];
