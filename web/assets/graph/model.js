// 圖譜頁的資料處理（純函數）：別名收進主體、篩選與計數、領域彙總、網址狀態。
import { TYPE_ORDER, LEVELS } from './shared.js';

export const FACETS = ['domain', 'type', 'level', 'rel'];
export const emptyFilters = () => Object.fromEntries(FACETS.map(f => [f, { inc: new Set(), exc: new Set() }]));

/**
 * 按顯示選項整理資料。
 * @param data { nodes, edges }：`GET /graph?aliases=1&e1=1` 的結果
 * @param opts.aliases 'fold'（收進主體，預設）或 'nodes'（畫成點）
 * @param opts.e1 是否包含失效（E1）關係
 * @returns {{ nodes, edges, aliasesOf: Map<id, string[]> }}
 */
export function prepare(data, { aliases = 'fold', e1 = false } = {}) {
  const byId = new Map(data.nodes.map(n => [n.id, n]));
  const aliasesOf = new Map();
  for (const e of data.edges) {
    if (e.type !== '別名' || !byId.has(e.from) || !byId.has(e.to)) continue;
    if (!aliasesOf.has(e.to)) aliasesOf.set(e.to, []);
    aliasesOf.get(e.to).push(byId.get(e.from).name);
  }
  const fold = aliases !== 'nodes';
  const nodes = data.nodes.filter(n => !(fold && n.type === '別名'));
  const ids = new Set(nodes.map(n => n.id));
  const edges = data.edges.filter(e => ids.has(e.from) && ids.has(e.to) && (e1 || e.level !== 'E1') && !(fold && e.type === '別名'));
  return { nodes, edges, aliasesOf };
}

const valueOf = (facet, n) => (facet === 'domain' ? n.domain || '—' : facet === 'type' ? n.type : facet === 'level' ? n.level || '—' : null);
const passes = (g, v) => (!g.inc.size || g.inc.has(v)) && !g.exc.has(v);

/** 主體是否通過篩選（skip：計數時跳過的那一組）。別名沒有層級，不受層級篩選影響。 */
export function nodeMatch(n, f, skip = null, ids = null) {
  if (ids && !ids.has(n.id)) return false;
  for (const facet of ['domain', 'type', 'level']) {
    if (facet === skip) continue;
    if (facet === 'level' && n.type === '別名') continue;
    if (!passes(f[facet], valueOf(facet, n))) return false;
  }
  return true;
}
export const edgeMatch = (e, f) => passes(f.rel, e.type);

/**
 * 篩選結果和每一項的數量（在其他已選條件下，選了它會剩幾個）。
 * @param opts.ids 只看這些主體（從主體工作台帶過來的選擇）
 * @param opts.force 暫時顯示的主體（搜索到被篩掉的主體時）
 */
export function applyFilters(graph, f, { ids = null, force = null } = {}) {
  const visible = new Set();
  for (const n of graph.nodes) if (nodeMatch(n, f, null, ids) || force?.has(n.id)) visible.add(n.id);
  const edges = graph.edges.filter(e => visible.has(e.from) && visible.has(e.to) && edgeMatch(e, f));
  const counts = { domain: new Map(), type: new Map(), level: new Map(), rel: new Map() };
  for (const facet of ['domain', 'type', 'level']) {
    for (const n of graph.nodes) {
      if (facet === 'level' && n.type === '別名') continue;
      if (!nodeMatch(n, f, facet, ids)) continue;
      const v = valueOf(facet, n);
      counts[facet].set(v, (counts[facet].get(v) || 0) + 1);
    }
  }
  for (const e of graph.edges) if (visible.has(e.from) && visible.has(e.to)) counts.rel.set(e.type, (counts.rel.get(e.type) || 0) + 1);
  return { visible, edges, counts };
}

/** 左欄點選：點 = 只看它（已經只看它時取消）；mod = 加選或取消；alt = 排除或取消排除。 */
export function toggleFacet(f, facet, value, { mod = false, alt = false } = {}) {
  const g = f[facet];
  if (alt) {
    g.inc.delete(value);
    if (g.exc.has(value)) g.exc.delete(value); else g.exc.add(value);
  } else if (mod) {
    g.exc.delete(value);
    if (g.inc.has(value)) g.inc.delete(value); else g.inc.add(value);
  } else {
    g.exc.delete(value);
    if (g.inc.size === 1 && g.inc.has(value)) g.inc.clear(); else { g.inc.clear(); g.inc.add(value); }
  }
  return f;
}
export const facetActive = g => g.inc.size > 0 || g.exc.size > 0;

/** 鳥瞰用：每個領域的數量、類型構成、層級、內部關係數、被問最多的 3 個主體；領域之間的關係數。 */
export function aggregateDomains(nodes, edges) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const dom = new Map();
  const D = n => n.domain || '—';
  for (const n of nodes) {
    if (!dom.has(D(n))) dom.set(D(n), { code: D(n), n: 0, types: Object.fromEntries(TYPE_ORDER.map(t => [t, 0])), levels: Object.fromEntries(LEVELS.map(l => [l, 0])), inner: 0, members: [] });
    const d = dom.get(D(n));
    d.n++;
    d.types[n.type] = (d.types[n.type] || 0) + 1;
    if (n.level) d.levels[n.level] = (d.levels[n.level] || 0) + 1;
    d.members.push(n);
  }
  const pairs = new Map();
  const deg = new Map();
  for (const e of edges) {
    if (byId.has(e.from) && byId.has(e.to)) for (const id of [e.from, e.to]) deg.set(id, (deg.get(id) || 0) + 1);
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) continue;
    if (D(a) === D(b)) { dom.get(D(a)).inner++; continue; }
    const [x, y] = [D(a), D(b)].sort();
    const k = `${x}|${y}`;
    if (!pairs.has(k)) pairs.set(k, { a: x, b: y, n: 0, dir: {}, types: {} });
    const p = pairs.get(k);
    p.n++;
    const dk = `${D(a)}→${D(b)}`;
    p.dir[dk] = (p.dir[dk] || 0) + 1;
    p.types[e.type] = (p.types[e.type] || 0) + 1;
  }
  for (const d of dom.values()) {
    // 被問最多的排前面；都沒被問過時按關係數（連得最多的通常最重要）
    d.top = [...d.members].sort((a, b) => (b.usage || 0) - (a.usage || 0) || (deg.get(b.id) || 0) - (deg.get(a.id) || 0) || (a.name < b.name ? -1 : 1)).slice(0, 3);
    delete d.members;
  }
  return { domains: dom, pairs: [...pairs.values()] };
}

// ------------------------------------------------------------ 網址狀態（設計 §9）
//   #graph?view=focus&center=S-WMS-0001&expand=S-PLN-0001&domain=WMS,INV&xtype=規則&rel=依賴&sel=S-…
//   舊網址 #graph/S-WMS-0001 等於以它為中心
const LIST = s => (s ? s.split(',').map(x => x.trim()).filter(Boolean) : []);
export function parseState(hash) {
  const h = String(hash || '').replace(/^#/, '');
  const [path, query = ''] = h.split('?');
  const legacy = decodeURIComponent(path.split('/').slice(1).join('/') || '');
  const q = new URLSearchParams(query);
  const filters = emptyFilters();
  for (const f of FACETS) { LIST(q.get(f)).forEach(v => filters[f].inc.add(v)); LIST(q.get('x' + f)).forEach(v => filters[f].exc.add(v)); }
  const center = q.get('center') || legacy || null;
  return {
    view: q.get('view') === 'focus' || (center && q.get('view') !== 'overview') ? 'focus' : 'overview',
    center,
    expand: LIST(q.get('expand')),
    sel: q.get('sel') || null,
    selection: q.get('selection') === '1',
    filters
  };
}
export function stateHash(s) {
  const q = new URLSearchParams();
  if (s.view === 'focus' && s.center) { q.set('view', 'focus'); q.set('center', s.center); const ex = [...(s.expand || [])]; if (ex.length) q.set('expand', ex.join(',')); }
  for (const f of FACETS) {
    const g = s.filters[f];
    if (g.inc.size) q.set(f, [...g.inc].join(','));
    if (g.exc.size) q.set('x' + f, [...g.exc].join(','));
  }
  if (s.sel) q.set('sel', s.sel);
  if (s.selection) q.set('selection', '1');
  const str = q.toString().replace(/%2C/gi, ','); // 逗號不轉義，地址好讀
  return 'graph' + (str ? '?' + str : '');
}
