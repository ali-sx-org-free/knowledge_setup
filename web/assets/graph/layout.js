// 圖譜畫布的排版（純函數，不碰 DOM；Node 測試直接調用）。
//   islandLayout   全景：按領域分區（設計 §4）
//   columnLayout   聚焦：分欄，左邊指向它的、右邊它指向的，按關係類型分組（設計 §7）
//   placeLabels    名稱擺放：按重要性依次試下、右、左、上，放不下就藏（設計 §5）
import { REL_ORDER, radius, fitText, hashUnit } from './shared.js';

export const LABEL_FONT = '11px system-ui, sans-serif';
export const LABEL_MAX = 116;

// ------------------------------------------------------------ 共用：網格（只比較相鄰格子裡的點）
function nearPairs(pts, cell, fn) {
  const grid = new Map();
  pts.forEach((p, i) => {
    const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
    let a = grid.get(k);
    if (!a) grid.set(k, (a = []));
    a.push(i);
  });
  for (const [k, a] of grid) {
    const [gx, gy] = k.split(',').map(Number);
    for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) fn(a[i], a[j]);
    for (const [dx, dy] of [[1, 0], [-1, 1], [0, 1], [1, 1]]) {
      const b = grid.get(`${gx + dx},${gy + dy}`);
      if (b) for (const i of a) for (const j of b) fn(i, j);
    }
  }
}
function allPairs(n, fn) { for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) fn(i, j); }

// ------------------------------------------------------------ 全景：按領域分區
/**
 * 領域放進格子：跨領域關係越多的兩個領域放得越近。8 個以內窮舉，更多時逐個貪心放。
 * @returns {{ slot: Map<string, [number, number]>, cols: number, rows: number }}
 */
export function arrangeDomains(domains, cross, sizes = new Map()) {
  const k = domains.length;
  const cols = Math.max(1, Math.round(Math.sqrt(k * 1.5)));
  const rows = Math.max(1, Math.ceil(k / cols));
  const slots = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) slots.push([c, r]);
  const cc = (cols - 1) / 2, cr = (rows - 1) / 2;
  const dist = (a, b) => Math.hypot(a[0] - b[0], (a[1] - b[1]) * 1.2);
  const total = [...sizes.values()].reduce((a, b) => a + b, 0) || 1;
  const c2 = (a, b) => cross.get(a < b ? `${a}|${b}` : `${b}|${a}`) || 0;
  const bias = (d, s) => ((sizes.get(d) || 0) / total) * Math.hypot(s[0] - cc, s[1] - cr) * 0.3;
  const order = [...domains];
  const assign = new Array(k);
  if (k <= 8) {
    let best = Infinity, bestAssign = null;
    const used = new Array(slots.length).fill(false);
    const dfs = (i, cost) => {
      if (cost >= best) return;
      if (i === k) { best = cost; bestAssign = assign.slice(); return; }
      for (let s = 0; s < slots.length; s++) {
        if (used[s]) continue;
        let add = bias(order[i], slots[s]);
        for (let j = 0; j < i; j++) add += c2(order[i], order[j]) * dist(slots[s], slots[assign[j]]);
        used[s] = true; assign[i] = s;
        dfs(i + 1, cost + add);
        used[s] = false;
      }
    };
    dfs(0, 0);
    return { slot: new Map(order.map((d, i) => [d, slots[bestAssign[i]]])), cols, rows };
  }
  // 貪心：跨領域關係最多的放中間，其餘依次放到「和已放領域的加權距離最小」的空格
  const weight = d => order.reduce((s, o) => s + (o === d ? 0 : c2(d, o)), 0);
  order.sort((a, b) => weight(b) - weight(a) || (sizes.get(b) || 0) - (sizes.get(a) || 0) || (a < b ? -1 : 1));
  const free = new Set(slots.map((_, i) => i));
  const placed = [];
  const slotOf = new Map();
  for (const d of order) {
    let bestS = null, bestC = Infinity;
    for (const s of free) {
      let c = placed.length ? 0 : Math.hypot(slots[s][0] - cc, slots[s][1] - cr);
      for (const p of placed) c += c2(d, p) * dist(slots[s], slotOf.get(p));
      c += bias(d, slots[s]);
      if (c < bestC - 1e-9) { bestC = c; bestS = s; }
    }
    free.delete(bestS);
    placed.push(d);
    slotOf.set(d, slots[bestS]);
  }
  return { slot: slotOf, cols, rows };
}

/** 一個領域內部：力導向 + 朝相鄰領域的方向拉 + 主體連名稱的矩形去重疊。返回以 0 為中心的座標。 */
function layoutIsland(mem, edges, { pull, fixed, measure }) {
  const n = mem.length;
  const idx = new Map(mem.map((m, i) => [m.id, i]));
  const local = [];
  for (const e of edges) { const a = idx.get(e.from), b = idx.get(e.to); if (a !== undefined && b !== undefined && a !== b) local.push([a, b]); }
  const k = 50;
  const p = mem.map(m => {
    const f = fixed?.get(m.id);
    if (f) return { x: f.x, y: f.y };
    const a = hashUnit(m.id) * Math.PI * 2, r = 20 + hashUnit(m.id + '#') * 12 * Math.sqrt(n);
    return { x: Math.cos(a) * r, y: Math.sin(a) * r };
  });
  const isFixed = mem.map(m => !!fixed?.has(m.id));
  // 大領域：再按類型排成幾個小團（設計 §4「大領域」）
  let anchor = null;
  if (n > 80) {
    const types = [...new Set(mem.map(m => m.type))];
    const R = k * Math.sqrt(n) * 0.45;
    const at = new Map(types.map((t, i) => [t, { x: Math.cos((i / types.length) * Math.PI * 2) * R, y: Math.sin((i / types.length) * Math.PI * 2) * R }]));
    anchor = mem.map(m => at.get(m.type));
  }
  const big = n > 200;
  const iters = big ? 220 : n > 60 ? 260 : 400;
  let temp = 40;
  const disp = p.map(() => ({ x: 0, y: 0 }));
  for (let it = 0; it < iters; it++) {
    for (const d of disp) { d.x = 0; d.y = 0; }
    const rep = (i, j) => {
      let dx = p[i].x - p[j].x, dy = p[i].y - p[j].y;
      let dd = Math.sqrt(dx * dx + dy * dy);
      if (dd < 0.01) { dx = 0.01 * ((i % 7) - 3 || 1); dy = 0.01; dd = 0.015; }
      const f = (k * k) / dd;
      disp[i].x += (dx / dd) * f; disp[i].y += (dy / dd) * f;
      disp[j].x -= (dx / dd) * f; disp[j].y -= (dy / dd) * f;
    };
    if (big) nearPairs(p, k * 3, rep); else allPairs(n, rep);
    for (const [a, b] of local) {
      const dx = p[a].x - p[b].x, dy = p[a].y - p[b].y, dd = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const f = (dd * dd) / k;
      disp[a].x -= (dx / dd) * f; disp[a].y -= (dy / dd) * f;
      disp[b].x += (dx / dd) * f; disp[b].y += (dy / dd) * f;
    }
    for (let i = 0; i < n; i++) {
      if (isFixed[i]) continue;
      disp[i].x += -p[i].x * 1.2 + pull[i].x * k * 0.8;
      disp[i].y += -p[i].y * 1.4 + pull[i].y * k * 0.8;
      if (anchor) { disp[i].x += (anchor[i].x - p[i].x) * 0.8; disp[i].y += (anchor[i].y - p[i].y) * 0.8; }
      const l = Math.sqrt(disp[i].x * disp[i].x + disp[i].y * disp[i].y) || 1;
      p[i].x += (disp[i].x / l) * Math.min(l, temp);
      p[i].y += (disp[i].y / l) * Math.min(l, temp);
    }
    temp = Math.max(0.5, temp * 0.985);
  }
  // 去重疊：每個主體連同名稱（畫在圓點下方）算一個矩形，互相重疊的推開
  const box = mem.map(m => {
    const r = radius(m);
    const lw = measure(fitText(m.name, LABEL_MAX, measure, LABEL_FONT), LABEL_FONT);
    return { w: Math.max(2 * r, lw) + 14, h: 2 * r + 24, oy: 9 };
  });
  const maxW = Math.max(...box.map(b => b.w), 40);
  for (let it = 0; it < (big ? 120 : 400); it++) {
    let moved = false;
    const push = (i, j) => {
      const ax = p[i].x, ay = p[i].y + box[i].oy, bx = p[j].x, by = p[j].y + box[j].oy;
      const ox = (box[i].w + box[j].w) / 2 - Math.abs(ax - bx);
      const oy = (box[i].h + box[j].h) / 2 - Math.abs(ay - by);
      if (ox <= 0 || oy <= 0) return;
      moved = true;
      const fi = isFixed[i] ? 0 : isFixed[j] ? 1 : 0.5, fj = 1 - fi;
      if (ox / box[i].w < (oy / box[i].h) * 0.8) {
        const s = (ax < bx ? -1 : ax > bx ? 1 : i < j ? -1 : 1) * (ox + 1);
        p[i].x += s * fi; p[j].x -= s * fj;
      } else {
        const s = (ay < by ? -1 : ay > by ? 1 : i < j ? -1 : 1) * (oy + 1);
        p[i].y += s * fi; p[j].y -= s * fj;
      }
    };
    if (big) nearPairs(p, maxW, push); else allPairs(n, push);
    if (!moved) break;
  }
  return { p, box };
}

/**
 * 全景排版：每個領域一塊區域，區域按格子排。
 * @param nodes 要排的主體（通常不含別名）
 * @param edges 這些主體之間的關係
 * @param opts.fixed Map<id, {x, y}>：釘住的主體在所屬區域內的座標（重新排列時保持）
 * @returns {{ pos: Map<string, {x:number,y:number}>, islands: Array, W: number, H: number }}
 */
export function islandLayout(nodes, edges, { measure, fixed = null } = {}) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const domOf = n => n.domain || '—';
  const sizes = new Map();
  for (const n of nodes) sizes.set(domOf(n), (sizes.get(domOf(n)) || 0) + 1);
  const domains = [...sizes.keys()].sort((a, b) => sizes.get(b) - sizes.get(a) || (a < b ? -1 : 1));
  const cross = new Map();
  for (const e of edges) {
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b || domOf(a) === domOf(b)) continue;
    const [x, y] = [domOf(a), domOf(b)].sort();
    cross.set(`${x}|${y}`, (cross.get(`${x}|${y}`) || 0) + 1);
  }
  const { slot, cols, rows } = arrangeDomains(domains, cross, sizes);
  const islands = [];
  for (const d of domains) {
    const mem = nodes.filter(n => domOf(n) === d).sort((a, b) => (a.id < b.id ? -1 : 1));
    const idx = new Map(mem.map((m, i) => [m.id, i]));
    const pull = mem.map(() => ({ x: 0, y: 0 }));
    const [sx, sy] = slot.get(d);
    for (const e of edges) {
      for (const [a, b] of [[e.from, e.to], [e.to, e.from]]) {
        if (!idx.has(a) || idx.has(b) || !byId.has(b)) continue;
        const [tx, ty] = slot.get(domOf(byId.get(b)));
        const vx = tx - sx, vy = (ty - sy) * 0.8, l = Math.hypot(vx, vy) || 1;
        pull[idx.get(a)].x += vx / l; pull[idx.get(a)].y += vy / l;
      }
    }
    for (const q of pull) { const l = Math.hypot(q.x, q.y); if (l > 1.5) { q.x *= 1.5 / l; q.y *= 1.5 / l; } }
    const { p, box } = layoutIsland(mem, edges, { pull, fixed, measure });
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    p.forEach((q, i) => {
      minX = Math.min(minX, q.x - box[i].w / 2); maxX = Math.max(maxX, q.x + box[i].w / 2);
      minY = Math.min(minY, q.y + box[i].oy - box[i].h / 2); maxY = Math.max(maxY, q.y + box[i].oy + box[i].h / 2);
    });
    const pad = 14, title = 36;
    const w = Math.max(maxX - minX + pad * 2, 190);
    const h = maxY - minY + pad * 2 + title;
    islands.push({ d, ids: mem.map(m => m.id), local: p, slot: slot.get(d), w, h, ox: (w - (maxX - minX)) / 2 - minX, oy: -minY + pad + title });
  }
  const gap = 30;
  const colW = new Array(cols).fill(0), rowH = new Array(rows).fill(0);
  for (const is of islands) { colW[is.slot[0]] = Math.max(colW[is.slot[0]], is.w); rowH[is.slot[1]] = Math.max(rowH[is.slot[1]], is.h); }
  const colX = colW.map((_, i) => colW.slice(0, i).reduce((a, b) => a + b + gap, 0));
  const rowY = rowH.map((_, i) => rowH.slice(0, i).reduce((a, b) => a + b + gap, 0));
  const pos = new Map();
  for (const is of islands) {
    const [c, r] = is.slot;
    is.x = colX[c] + (colW[c] - is.w) / 2;
    is.y = rowY[r] + (rows === 1 ? (rowH[r] - is.h) / 2 : r === 0 ? rowH[r] - is.h : r === rows - 1 ? 0 : (rowH[r] - is.h) / 2);
    is.ids.forEach((id, i) => pos.set(id, { x: is.x + is.ox + is.local[i].x, y: is.y + is.oy + is.local[i].y }));
    delete is.local;
  }
  const W = colX[cols - 1] + colW[cols - 1], H = rowY[rows - 1] + rowH[rows - 1];
  return { pos, islands, W: Math.max(W, 1), H: Math.max(H, 1) };
}

/** 主體在所屬區域內的座標（重新排列時用來保持釘住的主體）。 */
export function localOf(layout, id, world) {
  const is = layout.islands.find(x => x.ids.includes(id));
  return is ? { x: world.x - is.x - is.ox, y: world.y - is.y - is.oy } : null;
}

// ------------------------------------------------------------ 名稱擺放
const CANDIDATES = ['b', 'r', 'l', 't'];
/** 名稱矩形（螢幕座標）。 */
export function labelBox(it, pos) {
  const { x, y, r, w, h } = it;
  if (pos === 'b') return { x: x - w / 2, y: y + r + 1, w, h };
  if (pos === 'r') return { x: x + r + 3, y: y - h / 2, w, h };
  if (pos === 'l') return { x: x - r - 3 - w, y: y - h / 2, w, h };
  return { x: x - w / 2, y: y - r - 1 - h, w, h };
}
const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * 按優先順序擺名稱：依次試下、右、左、上；四個位置都和已擺的名稱或其他圓點重疊就藏起來。
 * @param items [{ id, x, y, r, w, h, pri }]（螢幕座標）
 * @param opts.obstacles 額外不能蓋住的矩形（例如區域標題）
 * @returns Map<id, 'b'|'r'|'l'|'t'|null>
 */
export function placeLabels(items, { obstacles = [] } = {}) {
  const cell = 64;
  const grid = new Map();
  const put = (b, tag) => {
    for (let gx = Math.floor(b.x / cell); gx <= Math.floor((b.x + b.w) / cell); gx++) {
      for (let gy = Math.floor(b.y / cell); gy <= Math.floor((b.y + b.h) / cell); gy++) {
        const k = gx * 73856093 ^ gy * 19349663;
        let a = grid.get(k);
        if (!a) grid.set(k, (a = []));
        a.push({ b, tag });
      }
    }
  };
  const blocked = (b, self) => {
    for (let gx = Math.floor(b.x / cell); gx <= Math.floor((b.x + b.w) / cell); gx++) {
      for (let gy = Math.floor(b.y / cell); gy <= Math.floor((b.y + b.h) / cell); gy++) {
        const a = grid.get(gx * 73856093 ^ gy * 19349663);
        if (a && a.some(o => o.tag !== self && hit(o.b, b))) return true;
      }
    }
    return false;
  };
  for (const it of items) put({ x: it.x - it.r, y: it.y - it.r, w: it.r * 2, h: it.r * 2 }, it.id);
  for (const o of obstacles) put(o, '#');
  const out = new Map();
  const sorted = [...items].sort((a, b) => b.pri - a.pri || (a.id < b.id ? -1 : 1));
  for (const it of sorted) {
    let chosen = null;
    for (const c of CANDIDATES) {
      const b = labelBox(it, c);
      if (!blocked(b, it.id)) { chosen = c; put(b, it.id); break; }
    }
    out.set(it.id, chosen);
  }
  return out;
}

// ------------------------------------------------------------ 聚焦：分欄
const ROW_H = 26, HEAD_H = 22, GROUP_GAP = 12, BLOCK_GAP = 18;
const ROW_FONT = '12px system-ui, sans-serif';
const DOM_FONT = '10px ui-monospace, SFMono-Regular, Consolas, monospace';

/**
 * 聚焦的分欄排版。
 * @param graph { nodes, edges }（已按篩選過濾；別名收進主體時不含別名）
 * @param opts.center 中心主體 ID
 * @param opts.expanded Set：展開的主體（它的其他鄰居排到外側一欄）
 * @param opts.openGroups Set：已點「另外 N 個」的組
 * @param opts.groupLimit 每組先顯示幾個（預設 8）
 * @param opts.compact 主體頁用：中心只畫一個點、不展開、名稱截斷到 labelMax
 * @returns {{ center, rows, heads, more, lines, bounds }}
 */
export function columnLayout(graph, { center, expanded = new Set(), openGroups = new Set(), groupLimit = 8, measure, compact = false, labelMax = 170, centerW = 200 } = {}) {
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const c = byId.get(center);
  if (!c) return null;
  const adj = new Map();
  for (const e of graph.edges) {
    if (!byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
    for (const [a, b, dir] of [[e.from, e.to, 'out'], [e.to, e.from, 'in']]) {
      if (!adj.has(a)) adj.set(a, []);
      adj.get(a).push({ other: b, dir, e });
    }
  }
  const usage = id => byId.get(id)?.usage || 0;
  const byUsage = (a, b) => usage(b) - usage(a) || (byId.get(a).name < byId.get(b).name ? -1 : 1);
  const relIdx = t => { const i = REL_ORDER.indexOf(t); return i < 0 ? 99 : i; };
  /** 一個主體的未顯示鄰居按（方向, 關係）分組。兩個方向都有的放「它指向的」一邊。 */
  const groupsOf = (id, shown) => {
    const per = new Map();
    for (const { other, dir, e } of adj.get(id) || []) {
      if (shown.has(other)) continue;
      if (!per.has(other)) per.set(other, []);
      per.get(other).push({ dir, type: e.type });
    }
    const groups = new Map();
    for (const [other, rels] of per) {
      const outs = rels.filter(r => r.dir === 'out').sort((a, b) => relIdx(a.type) - relIdx(b.type));
      const ins = rels.filter(r => r.dir === 'in').sort((a, b) => relIdx(a.type) - relIdx(b.type));
      const primary = outs[0] || ins[0];
      const key = `${primary.dir}|${primary.type}`;
      if (!groups.has(key)) groups.set(key, { dir: primary.dir, type: primary.type, ids: [], both: new Set() });
      const g = groups.get(key);
      g.ids.push(other);
      if (outs.length && ins.length) g.both.add(other);
    }
    return [...groups.values()].sort((a, b) => (a.dir === b.dir ? relIdx(a.type) - relIdx(b.type) : a.dir === 'out' ? -1 : 1)).map(g => ({ ...g, ids: g.ids.sort(byUsage) }));
  };
  const shown = new Set([center]);
  const rows = [], heads = [], more = [];
  const rowOf = new Map();
  const nameW = id => Math.min(measure(byId.get(id).name, ROW_FONT), labelMax);
  const centerBox = compact ? { w: 16, h: 16 } : { w: centerW, h: 92 };
  // 第一層：左邊 in，右邊 out
  const first = groupsOf(center, shown);
  const sides = { L: first.filter(g => g.dir === 'in'), R: first.filter(g => g.dir === 'out') };
  for (const g of first) g.ids.forEach(id => shown.add(id));
  const gapX = compact ? 80 : 150;
  const colX = { R: [0, centerBox.w / 2 + gapX], L: [0, -(centerBox.w / 2 + gapX)] };
  const placeBlock = (side, col, groups, y0, parent) => {
    let y = y0;
    for (const g of groups) {
      const key = `${parent || center}|${g.dir}|${g.type}`;
      const limit = openGroups.has(key) ? Infinity : groupLimit;
      heads.push({ side, col, x: colX[side][col], y: y + 13, type: g.type, dir: g.dir, parent: parent || null, n: g.ids.length });
      y += HEAD_H;
      for (const id of g.ids.slice(0, limit)) {
        const row = { id, side, col, x: colX[side][col], y: y + ROW_H / 2, type: g.type, dir: g.dir, both: g.both.has(id), parent: parent || center };
        rows.push(row); rowOf.set(id, row);
        y += ROW_H;
      }
      if (g.ids.length > limit) {
        more.push({ key, side, col, x: colX[side][col], y: y + ROW_H / 2, n: g.ids.length - limit, ids: g.ids.slice(limit) });
        y += ROW_H;
      }
      y += GROUP_GAP;
    }
    return y - GROUP_GAP;
  };
  const blockH = groups => groups.reduce((s, g) => s + HEAD_H + Math.min(g.ids.length, groupLimit + 1) * ROW_H + GROUP_GAP, -GROUP_GAP);
  for (const side of ['L', 'R']) placeBlock(side, 1, sides[side], -blockH(sides[side]) / 2, null);
  // 藏在「另外 N 個」裡的主體不算顯示中
  for (const m of more) m.ids.forEach(id => shown.delete(id));
  // 展開：一欄一欄往外排，每個展開的主體的新鄰居對齊在它旁邊
  if (!compact) {
    for (let col = 1; col < 6; col++) {
      for (const side of ['L', 'R']) {
        const parents = rows.filter(r => r.side === side && r.col === col && expanded.has(r.id)).sort((a, b) => a.y - b.y);
        if (!parents.length) continue;
        const inner = rows.filter(r => r.side === side && r.col === col);
        const widest = Math.max(...inner.map(r => nameW(r.id))) + 100;
        colX[side][col + 1] = colX[side][col] + (side === 'R' ? 1 : -1) * (widest + 90);
        let bottom = -Infinity;
        for (const p of parents) {
          const groups = groupsOf(p.id, shown);
          if (!groups.length) continue;
          groups.forEach(g => g.ids.forEach(id => shown.add(id)));
          const h = blockH(groups);
          const y0 = Math.max(p.y - h / 2, bottom + BLOCK_GAP);
          bottom = placeBlock(side, col + 1, groups, y0, p.id);
          for (const m of more.filter(m => m.key.startsWith(p.id + '|'))) m.ids.forEach(id => shown.delete(id));
        }
      }
    }
  }
  // 每一行的幾何：名稱、領域代碼、+N
  const hiddenOf = id => { let n = 0; const seen = new Set(); for (const { other } of adj.get(id) || []) { if (seen.has(other)) continue; seen.add(other); if (!shown.has(other)) n++; } return n; };
  for (const r of rows) {
    const node = byId.get(r.id);
    r.node = node;
    r.label = fitText(node.name, labelMax, measure, ROW_FONT);
    r.nameW = measure(r.label, ROW_FONT);
    r.domW = measure(node.domain || '', DOM_FONT);
    r.hidden = compact ? 0 : hiddenOf(r.id);
    r.expanded = expanded.has(r.id);
    r.badgeW = r.expanded ? 22 : r.hidden ? 22 + (String(r.hidden).length - 1) * 6 : 0;
    r.width = 14 + r.nameW + 6 + r.domW + (r.badgeW ? 6 + r.badgeW : 0);
    r.end = r.x + (r.side === 'R' ? 1 : -1) * (r.width + 4); // 行的外端（展開的線從這裡出去）
  }
  // 線
  const lines = [];
  const seenEdge = new Set();
  const isVisible = id => id === center || rowOf.has(id);
  for (const e of graph.edges) {
    if (seenEdge.has(e.id) || !isVisible(e.from) || !isVisible(e.to)) continue;
    const a = e.from === center ? null : rowOf.get(e.from), b = e.to === center ? null : rowOf.get(e.to);
    let kind;
    if (!a || !b) kind = 'center';
    else if (b.parent === a.id || a.parent === b.id) kind = 'expand';
    // 展開的主體和其他已在畫面上的主體之間的線，和兄弟之間的線一樣只在懸停時畫
    else kind = 'sibling';
    // 中心和第一欄以外的主體之間的線（例如第二欄的主體也連著中心）只在懸停時畫
    if (kind === 'center' && ((a && a.col > 1) || (b && b.col > 1))) kind = 'sibling';
    seenEdge.add(e.id);
    lines.push({ id: e.id, from: e.from, to: e.to, type: e.type, level: e.level, kind });
  }
  // 範圍
  const xs = [-centerBox.w / 2, centerBox.w / 2], ys = [-centerBox.h / 2, centerBox.h / 2];
  for (const r of rows) { xs.push(r.end, r.x); ys.push(r.y - ROW_H / 2, r.y + ROW_H / 2); }
  for (const h of heads) ys.push(h.y - 14);
  for (const m of more) ys.push(m.y + ROW_H / 2);
  return {
    center: { id: center, node: c, x: 0, y: 0, w: centerBox.w, h: centerBox.h },
    rows, heads, more, lines,
    bounds: { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) },
    counts: { in: sides.L.reduce((s, g) => s + g.ids.length, 0), out: sides.R.reduce((s, g) => s + g.ids.length, 0) }
  };
}
