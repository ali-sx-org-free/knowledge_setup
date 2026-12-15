// 知識圖譜畫布（設計稿 docs/design/graph-canvas.md）：無外部依賴的 SVG。
//   GraphCanvas         圖譜頁的畫布：全景按領域分區、聚焦分欄、縮小到 50% 以下換成領域鳥瞰；
//                       懸停或選中時鄰居亮起、其餘變淡，只有這些關係顯示名稱；名稱不重疊。
//   renderNeighborhood  主體頁的「一跳鄰域」：只有一層的分欄。
// 排版與資料處理是純函數，在 ./graph/layout.js、./graph/model.js。
import { esc } from './core.js';
import { t, tv } from './i18n.js';
import { TYPE_COLORS, TYPE_ORDER, REL_COLORS, radius, makeMeasure, fitText } from './graph/shared.js';
import { placeLabels, columnLayout, labelBox, LABEL_FONT, LABEL_MAX } from './graph/layout.js';
import { aggregateDomains } from './graph/model.js';

export { TYPE_COLORS, REL_COLORS };
const SVGNS = 'http://www.w3.org/2000/svg';
const BIRD_K = 0.5; // 縮小到這個比例以下換成領域鳥瞰（設計 §8）
const MIN_K = 0.08, MAX_K = 3;
const measure = makeMeasure();
const relName = types => types.map(x => tv(x, 'rel')).join(' · ');
const relColor = type => REL_COLORS[type] || '#7b8794';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const markers = () => `<marker id="gm-bg" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#aebccd"/></marker><marker id="gm-e1" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#d48c89"/></marker>` +
  Object.entries(REL_COLORS).map(([k, c]) => `<marker id="gm-${encodeURIComponent(k).replace(/%/g, '')}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${c}"/></marker>`).join('');
const markerId = type => (REL_COLORS[type] ? `gm-${encodeURIComponent(type).replace(/%/g, '')}` : 'gm-bg');

/** 二次貝茲曲線：從 a 的邊緣到 b 的邊緣，bend 決定彎曲方向和程度。 */
function curve(a, b, ra, rb, bend) {
  const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
  const cx = (a.x + b.x) / 2 - (dy / l) * l * bend, cy = (a.y + b.y) / 2 + (dx / l) * l * bend;
  const la = Math.hypot(cx - a.x, cy - a.y) || 1, lb = Math.hypot(cx - b.x, cy - b.y) || 1;
  const s = { x: a.x + ((cx - a.x) / la) * ra, y: a.y + ((cy - a.y) / la) * ra };
  const e = { x: b.x + ((cx - b.x) / lb) * rb, y: b.y + ((cy - b.y) / lb) * rb };
  return { d: `M${s.x.toFixed(1)} ${s.y.toFixed(1)}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${e.x.toFixed(1)} ${e.y.toFixed(1)}`, at: u => ({ x: (1 - u) ** 2 * s.x + 2 * (1 - u) * u * cx + u * u * e.x, y: (1 - u) ** 2 * s.y + 2 * (1 - u) * u * cy + u * u * e.y }) };
}
const bez = (x1, y1, x2, y2) => { const mx = (x1 + x2) / 2; return `M${x1.toFixed(1)} ${y1.toFixed(1)}C${mx.toFixed(1)} ${y1.toFixed(1)} ${mx.toFixed(1)} ${y2.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`; };
const typeBar = (counts, total, w, h = 3) => {
  let x = 0;
  return TYPE_ORDER.filter(tp => counts[tp]).map(tp => { const ww = (counts[tp] / Math.max(1, total)) * w; const s = `<rect x="${x.toFixed(1)}" width="${Math.max(0.5, ww - 1.2).toFixed(1)}" height="${h}" rx="${h / 2}" fill="${TYPE_COLORS[tp]}"/>`; x += ww; return s; }).join('');
};

export class GraphCanvas {
  /**
   * @param host 容器（定位為 relative）
   * @param opts.domainLabel code → 顯示名
   * @param opts.on { select(id|null), center(id), expand(id), more(key), open(id), openEdge(id), domainPair(a, b), zoom(k), view() }
   */
  constructor(host, { domainLabel = d => d, on = {} } = {}) {
    this.host = host;
    this.domainLabel = domainLabel;
    this.on = on;
    this.view = { x: 0, y: 0, k: 1 };
    this.mode = 'overview';
    this.sel = null;
    this.hover = null;
    this.relHi = null;
    this.edgeLabels = 'hover';
    this.pinned = new Set();
    this.inset = 0; // 右側浮動卡片佔的寬度：適應畫面時避開
    host.innerHTML = `<svg class="gc-svg" tabindex="0" role="img"><defs>${markers()}</defs><g class="gc-vp"><g class="gc-islands"></g><g class="gc-edges"></g><g class="gc-hits"></g><g class="gc-hi"></g><g class="gc-nodes"></g><g class="gc-labels"></g><g class="gc-pills"></g><g class="gc-bird"></g><g class="gc-focus"></g></g></svg><div class="gc-tip" hidden></div>`;
    this.svg = host.querySelector('svg');
    this.vp = this.svg.querySelector('.gc-vp');
    this.layers = Object.fromEntries(['islands', 'edges', 'hits', 'hi', 'nodes', 'labels', 'pills', 'bird', 'focus'].map(k => [k, this.svg.querySelector(`.gc-${k}`)]));
    this.tip = host.querySelector('.gc-tip');
    this.bind();
    this.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.resized()) : null;
    this.ro?.observe(host);
  }

  get size() { const r = this.svg.getBoundingClientRect(); return { w: r.width || this.host.clientWidth || 900, h: r.height || this.host.clientHeight || 600 }; }
  resized() { const s = this.size; if (this.lastSize && Math.abs(s.w - this.lastSize.w) < 2 && Math.abs(s.h - this.lastSize.h) < 2) return; this.lastSize = s; this.settle(); }

  // ------------------------------------------------------------ 視圖：平移、縮放
  apply() {
    const { x, y, k } = this.view;
    this.vp.setAttribute('transform', `translate(${x.toFixed(2)},${y.toFixed(2)}) scale(${k.toFixed(4)})`);
    this.svg.style.setProperty('--inv', String(1 / k));
    const bird = this.mode === 'overview' && k < BIRD_K;
    if (bird !== this.svg.classList.contains('gc-birdview')) { this.svg.classList.toggle('gc-birdview', bird); this.settleNow(); this.on.bird?.(bird); }
    // 鳥瞰的卡片畫在螢幕座標裡：縮放時馬上重畫（平移不用，整層跟著平移就對了）
    else if (bird && this.g && k !== this.birdK) this.drawBird();
    this.on.zoom?.(k);
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.settleNow(), 110);
  }
  settle() { clearTimeout(this.settleTimer); this.settleTimer = setTimeout(() => this.settleNow(), 30); }
  /** 視圖停下來以後：重新擺名稱、關係名稱、鳥瞰卡片。 */
  settleNow() {
    if (this.mode !== 'overview' || !this.g) return;
    if (this.view.k < BIRD_K) this.drawBird(); else { this.fitIslandHeads(); this.placeNodeLabels(); this.drawPills(); }
  }
  toScreen(p) { return { x: p.x * this.view.k + this.view.x, y: p.y * this.view.k + this.view.y }; }
  toWorld(cx, cy) { const r = this.svg.getBoundingClientRect(); return { x: (cx - r.left - this.view.x) / this.view.k, y: (cy - r.top - this.view.y) / this.view.k }; }
  animateTo(target, ms = 260) {
    cancelAnimationFrame(this.anim);
    const from = { ...this.view };
    if (ms <= 0 || typeof requestAnimationFrame === 'undefined') { this.view = target; this.apply(); return; }
    const t0 = performance.now();
    const step = now => {
      const u = Math.min(1, (now - t0) / ms), e = 1 - (1 - u) ** 3;
      this.view = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, k: from.k * (target.k / from.k) ** e };
      this.apply();
      if (u < 1) this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }
  /** 把一個範圍放進畫面（pad：上右下左留白）。 */
  fitBox(b, { animate = true, maxK = 1.15, pad = [56, 24, 36, 24] } = {}) {
    if (!b || !isFinite(b.w)) return;
    const { w, h } = this.size;
    pad = [pad[0], pad[1] + this.inset, pad[2], pad[3]];
    const aw = Math.max(80, w - pad[1] - pad[3]), ah = Math.max(80, h - pad[0] - pad[2]);
    const k = clamp(Math.min(aw / Math.max(1, b.w), ah / Math.max(1, b.h), maxK), MIN_K, MAX_K);
    const target = { k, x: pad[3] + (aw - b.w * k) / 2 - b.x * k, y: pad[0] + (ah - b.h * k) / 2 - b.y * k };
    this.animateTo(target, animate ? 280 : 0);
  }
  fit({ ids = null, animate = true } = {}) {
    if (this.mode === 'focus') return this.cols && this.fitBox(this.cols.bounds, { animate, maxK: 1 });
    if (!this.g) return;
    const list = ids ? ids.filter(id => this.visible.has(id)) : null;
    if (list?.length) {
      const ps = list.map(id => this.pos.get(id));
      const x0 = Math.min(...ps.map(p => p.x)) - 70, x1 = Math.max(...ps.map(p => p.x)) + 70, y0 = Math.min(...ps.map(p => p.y)) - 40, y1 = Math.max(...ps.map(p => p.y)) + 40;
      return this.fitBox({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, { animate, maxK: 1.3 });
    }
    this.fitBox(this.contentBox(), { animate });
  }
  contentBox() {
    const isl = this.islandsShown();
    if (!isl.length) return { x: 0, y: 0, w: 1, h: 1 };
    const x0 = Math.min(...isl.map(i => i.x)), y0 = Math.min(...isl.map(i => i.y)), x1 = Math.max(...isl.map(i => i.x + i.w)), y1 = Math.max(...isl.map(i => i.y + i.h));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  zoomBy(f, at = null) {
    const { w, h } = this.size;
    const c = at || { x: w / 2, y: h / 2 };
    const k = clamp(this.view.k * f, MIN_K, MAX_K);
    this.view = { k, x: c.x - ((c.x - this.view.x) / this.view.k) * k, y: c.y - ((c.y - this.view.y) / this.view.k) * k };
    this.apply();
  }
  zoomTo(k) { this.zoomBy(k / this.view.k); }
  /** 讓這些主體不被右側卡片蓋住（right：卡片佔的寬度）。 */
  ensureVisible(ids, { right = 0 } = {}) {
    const pts = ids.map(id => this.pointOf(id)).filter(Boolean).map(p => this.toScreen(p));
    if (!pts.length) return;
    const { w, h } = this.size;
    const x0 = Math.min(...pts.map(p => p.x)) - 60, x1 = Math.max(...pts.map(p => p.x)) + 60, y0 = Math.min(...pts.map(p => p.y)) - 30, y1 = Math.max(...pts.map(p => p.y)) + 30;
    const availW = w - right - 16;
    let dx = 0, dy = 0;
    if (x1 - x0 <= availW) { if (x1 > availW) dx = availW - x1; else if (x0 < 16) dx = 16 - x0; } else dx = 16 - x0;
    if (y1 - y0 <= h - 70) { if (y1 > h - 20) dy = h - 20 - y1; else if (y0 < 56) dy = 56 - y0; }
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) this.animateTo({ ...this.view, x: this.view.x + dx, y: this.view.y + dy });
  }
  flyTo(id) {
    const p = this.pointOf(id);
    if (!p) return;
    const { w, h } = this.size;
    const k = Math.max(this.view.k, this.mode === 'overview' ? 1 : this.view.k);
    this.animateTo({ k, x: w / 2 - p.x * k, y: h / 2 - p.y * k }, 320);
  }
  pointOf(id) {
    if (this.mode === 'focus') { if (this.cols?.center.id === id) return { x: 0, y: 0 }; const r = this.rowOf?.get(id); return r ? { x: r.x, y: r.y } : null; }
    return this.visible?.has(id) ? this.pos.get(id) : null;
  }

  // ------------------------------------------------------------ 事件
  bind() {
    const svg = this.svg;
    svg.addEventListener('wheel', e => {
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      this.zoomBy(f, { x: e.clientX - r.left, y: e.clientY - r.top });
    }, { passive: false });
    let drag = null;
    svg.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const el = e.target.closest('[data-act], [data-id], [data-key], [data-d], [data-pair], .gc-hit');
      const w = this.toWorld(e.clientX, e.clientY);
      drag = { el, sx: e.clientX, sy: e.clientY, ox: this.view.x, oy: this.view.y, w, moved: false, node: el?.classList.contains('gc-n') ? el.dataset.id : null };
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener('pointermove', e => {
      if (!drag) return this.pointerHover(e);
      if (!drag.moved && Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 4) { drag.moved = true; this.hideTip(); }
      if (!drag.moved) return;
      if (drag.node && this.mode === 'overview' && this.view.k >= BIRD_K) {
        const w = this.toWorld(e.clientX, e.clientY);
        this.moveNode(drag.node, w);
      } else {
        this.view = { ...this.view, x: drag.ox + (e.clientX - drag.sx), y: drag.oy + (e.clientY - drag.sy) };
        this.apply();
      }
    });
    svg.addEventListener('pointerup', e => {
      const d = drag;
      drag = null;
      if (!d) return;
      if (d.moved) { if (d.node && this.mode === 'overview') { this.pinned.add(d.node); this.markPinned(d.node); this.on.pinned?.(d.node, this.pos.get(d.node)); this.settle(); } return; }
      this.clicked(d.el, e);
    });
    svg.addEventListener('pointerleave', () => { if (!drag) { this.setHover(null); this.hideTip(); } });
    svg.addEventListener('contextmenu', e => {
      const el = e.target.closest('.gc-n');
      if (el && this.pinned.has(el.dataset.id)) { e.preventDefault(); this.pinned.delete(el.dataset.id); this.markPinned(el.dataset.id); this.on.unpinned?.(el.dataset.id); }
    });
  }
  clicked(el, e) {
    const now = Date.now();
    if (!el) { this.lastClick = null; this.on.select?.(null); return; }
    if (el.dataset.act === 'expand') { this.on.expand?.(el.closest('[data-id]').dataset.id); return; }
    if (el.dataset.edge) { this.on.openEdge?.(this.merged?.get(el.dataset.edge)?.[0]?.id); return; }
    if (el.dataset.key) { this.on.more?.(el.dataset.key); return; }
    if (el.dataset.pair) { const [a, b] = el.dataset.pair.split('|'); this.on.domainPair?.(a, b); return; }
    if (el.dataset.d) {
      const dbl = this.lastClick && this.lastClick.d === el.dataset.d && now - this.lastClick.t < 380;
      this.lastClick = { d: el.dataset.d, t: now };
      if (dbl) this.zoomIsland(el.dataset.d); else this.on.select?.(null);
      return;
    }
    const id = el.dataset.id;
    const dbl = this.lastClick && this.lastClick.id === id && now - this.lastClick.t < 380;
    this.lastClick = { id, t: now };
    if (dbl) this.on.center?.(id); else this.on.select?.(id, e);
  }
  zoomIsland(d) {
    const is = this.layout?.islands.find(i => i.d === d);
    if (!is) return;
    const { w, h } = this.size;
    const k = clamp(Math.min((w - 48) / is.w, (h - 92) / is.h, 1.1), 0.55, MAX_K);
    this.animateTo({ k, x: w / 2 - (is.x + is.w / 2) * k, y: 56 + (h - 92) / 2 - (is.y + is.h / 2) * k }, 320);
  }
  pointerHover(e) {
    const el = e.target.closest('.gc-n, .gc-row, .gc-center, .gc-hit, .gc-agg-hit, .gc-agg-pill');
    if (!el) { this.setHover(null); this.hideTip(); return; }
    if (el.classList.contains('gc-hit')) { this.setHover(null); this.showEdgeTip(el.dataset.edge, e); return; }
    if (el.dataset.pair) { this.showPairTip(el.dataset.pair, e); return; }
    this.setHover(el.dataset.id);
    if (this.mode === 'overview') this.showNodeTip(el.dataset.id, e); else this.hideTip();
  }
  hideTip() { this.tip.hidden = true; }
  tipAt(html, e) {
    const r = this.host.getBoundingClientRect();
    this.tip.innerHTML = html;
    this.tip.hidden = false;
    const x = e.clientX - r.left + 14, y = e.clientY - r.top + 14;
    const tw = this.tip.offsetWidth, th = this.tip.offsetHeight;
    this.tip.style.left = `${Math.min(x, r.width - tw - 8)}px`;
    this.tip.style.top = `${y + th > r.height - 8 ? e.clientY - r.top - th - 10 : y}px`;
  }
  showNodeTip(id, e) {
    const n = this.byId.get(id);
    if (!n) return;
    const al = this.aliasesOf?.get(id);
    this.tipAt(`<b>${esc(n.name)}</b><span>${esc(n.id)} · ${esc(tv(n.type))} · ${esc(this.domainLabel(n.domain))}${n.level ? ' · ' + esc(n.level) : ''}</span>${al?.length ? `<span>${esc(t('別名：{names}', { names: al.join('、') }))}</span>` : ''}`, e);
  }
  showEdgeTip(key, e) {
    const list = this.merged?.get(key);
    if (!list) return;
    const a = this.byId.get(list[0].from), b = this.byId.get(list[0].to);
    this.tipAt(list.map(x => `<b>${esc(a.name)} <span style="color:${relColor(x.type)}">${esc(tv(x.type, 'rel'))}</span> ${esc(b.name)}</b><span>${esc(x.id)} · ${esc(x.level)}${x.note ? ' · ' + esc(x.note) : ''}</span>`).join(''), e);
  }
  showPairTip(key, e) {
    const p = this.agg?.pairs.find(x => `${x.a}|${x.b}` === key);
    if (!p) return;
    const dirs = Object.entries(p.dir).map(([k, v]) => `${esc(k.replace('→', ' → '))} <em>${v}</em>`).join('　');
    const types = Object.entries(p.types).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(tv(k, 'rel'))} ${v}`).join(' · ');
    this.tipAt(`<b>${esc(t('{a} ↔ {b} · {n} 條關係', { a: p.a, b: p.b, n: p.n }))}</b><span>${dirs}</span><span>${types}</span><span class="muted">${esc(t('點選線 = 只看這兩個領域'))}</span>`, e);
  }

  // ------------------------------------------------------------ 全景
  /**
   * @param s.graph { nodes, edges }（已整理，未篩選）
   * @param s.layout islandLayout 的結果（含別名點的位置）
   * @param s.visible Set：通過篩選的主體
   * @param s.edges 通過篩選的關係
   */
  setOverview({ graph, layout, visible, edges, aliasesOf, edgeLabels = 'hover', fit = false }) {
    const wasMode = this.mode;
    this.mode = 'overview';
    this.svg.classList.remove('gc-focusview');
    this.layers.focus.innerHTML = '';
    this.g = graph; this.layout = layout; this.pos = layout.pos; this.visible = visible; this.vedges = edges; this.aliasesOf = aliasesOf; this.edgeLabels = edgeLabels;
    this.byId = new Map(graph.nodes.map(n => [n.id, n]));
    this.cols = null; this.rowOf = null;
    // 同一對主體同方向的多條關係合成一條線
    this.merged = new Map();
    for (const e of edges) { const k = `${e.from}>${e.to}`; if (!this.merged.has(k)) this.merged.set(k, []); this.merged.get(k).push(e); }
    this.adj = new Map();
    for (const e of edges) for (const [a, b] of [[e.from, e.to], [e.to, e.from]]) { if (!this.adj.has(a)) this.adj.set(a, new Set()); this.adj.get(a).add(b); }
    this.drawIslands();
    this.drawEdges();
    this.drawNodes();
    this.agg = aggregateDomains(graph.nodes.filter(n => visible.has(n.id)), edges);
    this.svg.setAttribute('aria-label', t('知識圖譜：{nodes} 個主體、{edges} 條關係', { nodes: visible.size, edges: edges.length }));
    if (this.sel && !visible.has(this.sel)) this.sel = null;
    if (fit || wasMode !== 'overview') this.fit({ animate: false });
    this.refreshHighlight();
    this.apply();
    this.settleNow();
  }
  islandsShown() { return (this.layout?.islands || []).filter(is => is.ids.some(id => this.visible.has(id))); }
  drawIslands() {
    const counts = new Map();
    for (const n of this.g.nodes) if (this.visible.has(n.id)) { const d = n.domain || '—'; if (!counts.has(d)) counts.set(d, { n: 0, L0: 0, types: {} }); const c = counts.get(d); c.n++; if (n.level === 'L0') c.L0++; c.types[n.type] = (c.types[n.type] || 0) + 1; }
    this.layers.islands.innerHTML = this.islandsShown().map(is => {
      const c = counts.get(is.d) || { n: 0, L0: 0, types: {} };
      const title = this.domainLabel(is.d), stats = t('{n} 個主體 · L0 {l0}', { n: c.n, l0: c.L0 });
      const need = measure(title, '650 12.5px system-ui') + measure(stats, '11px system-ui') + 16;
      return `<g class="gc-island" data-d="${esc(is.d)}" data-need="${need.toFixed(0)}" data-w="${is.w.toFixed(0)}"><rect class="gc-island-bg" x="${is.x}" y="${is.y}" width="${is.w}" height="${is.h}" rx="14"/><g transform="translate(${is.x + 14},${is.y + 7})">${typeBar(c.types, c.n, is.w - 28)}</g><g transform="translate(${is.x + 14},${is.y + 12})"><g class="gc-s"><text class="gc-it" y="13">${esc(title)}</text></g></g><g class="gc-icw" transform="translate(${is.x + is.w - 14},${is.y + 12})"><g class="gc-s"><text class="gc-ic" y="13" text-anchor="end">${esc(stats)}</text></g></g></g>`;
    }).join('');
    this.fitIslandHeads();
  }
  /** 區域標題是固定螢幕大小的：區域在螢幕上太窄時，右邊的數量先藏起來，不和標題疊在一起。 */
  fitIslandHeads() {
    const k = this.view.k;
    for (const g of this.layers.islands.children) g.classList.toggle('gc-narrow', Number(g.dataset.w) * k - 28 < Number(g.dataset.need));
  }
  edgeGeom(list) {
    const e = list[0];
    const a = this.pos.get(e.from), b = this.pos.get(e.to);
    const na = this.byId.get(e.from), nb = this.byId.get(e.to);
    const cross = (na.domain || '—') !== (nb.domain || '—');
    const back = this.merged.has(`${e.to}>${e.from}`);
    return curve(a, b, radius(na) + 2, radius(nb) + 4, (cross ? 0.14 : back ? 0.12 : 0.06) * (e.from < e.to ? 1 : -1));
  }
  drawEdges() {
    const paths = [], hits = [];
    this.edgeCurve = new Map();
    for (const [key, list] of this.merged) {
      const e = list[0];
      const g = this.edgeGeom(list);
      this.edgeCurve.set(key, g);
      const na = this.byId.get(e.from), nb = this.byId.get(e.to);
      const cls = `gc-e${(na.domain || '—') !== (nb.domain || '—') ? ' cross' : ''}${list.every(x => x.level === 'L2') ? ' l2' : ''}${list.every(x => x.level === 'E1') ? ' e1' : ''}`;
      paths.push(`<path class="${cls}" data-key="${esc(key)}" data-edge="${esc(key)}" d="${g.d}" marker-end="url(#${list.every(x => x.level === 'E1') ? 'gm-e1' : 'gm-bg'})"/>`);
      hits.push(`<path class="gc-hit" data-edge="${esc(key)}" d="${g.d}"/>`);
    }
    this.layers.edges.innerHTML = paths.join('');
    this.layers.hits.innerHTML = hits.join('');
    this.layers.hi.innerHTML = '';
    this.edgeEls = new Map([...this.layers.edges.children].map(el => [el.dataset.key, el]));
    // pointerdown 用 [data-key] 找 more；關係線不該被當成「另外 N 個」
    for (const el of this.edgeEls.values()) el.removeAttribute('data-key');
  }
  drawNodes() {
    const nodes = this.g.nodes.filter(n => this.visible.has(n.id));
    this.layers.nodes.innerHTML = nodes.map(n => {
      const p = this.pos.get(n.id), r = radius(n);
      const ring = n.level === 'L2' ? `<circle class="gc-ring" r="${r + 2.5}"/>` : '';
      return `<g class="gc-n${n.level === 'L0' ? ' l0' : ''}${n.type === '別名' ? ' alias' : ''}" data-id="${esc(n.id)}" transform="translate(${p.x.toFixed(1)},${p.y.toFixed(1)})">${ring}<circle class="gc-dot" r="${r}" fill="${TYPE_COLORS[n.type] || '#8a99ad'}"/>${this.pinned.has(n.id) ? this.pinSvg(r) : ''}</g>`;
    }).join('');
    this.layers.labels.innerHTML = nodes.map(n => `<g class="gc-l" data-for="${esc(n.id)}"><g class="gc-s"><text>${esc(fitText(n.name, LABEL_MAX, measure, LABEL_FONT))}</text></g></g>`).join('');
    this.nodeEls = new Map([...this.layers.nodes.children].map(el => [el.dataset.id, el]));
    this.labelEls = new Map([...this.layers.labels.children].map(el => [el.dataset.for, el]));
  }
  pinSvg(r) { return `<g class="gc-pin" transform="translate(${r * 0.7},${-r * 0.9})"><circle r="3.2"/></g>`; }
  markPinned(id) {
    const el = this.nodeEls?.get(id);
    if (!el) return;
    el.querySelector('.gc-pin')?.remove();
    if (this.pinned.has(id)) el.insertAdjacentHTML('beforeend', this.pinSvg(radius(this.byId.get(id))));
  }
  moveNode(id, w) {
    this.pos.set(id, { x: w.x, y: w.y });
    this.nodeEls.get(id)?.setAttribute('transform', `translate(${w.x.toFixed(1)},${w.y.toFixed(1)})`);
    for (const [key, list] of this.merged) {
      if (list[0].from !== id && list[0].to !== id) continue;
      const g = this.edgeGeom(list);
      this.edgeCurve.set(key, g);
      this.edgeEls.get(key)?.setAttribute('d', g.d);
      this.layers.hits.querySelector(`[data-edge="${CSS.escape(key)}"]`)?.setAttribute('d', g.d);
    }
    const lb = this.labelEls.get(id);
    if (lb) lb.style.display = 'none';
    this.layers.pills.innerHTML = '';
  }

  /** 現在要亮起的主體：懸停優先，其次是選中。 */
  focusId() { return this.hover && (this.visible?.has(this.hover) || this.rowOf?.has(this.hover) || this.cols?.center.id === this.hover) ? this.hover : this.sel; }
  setHover(id) { if (id === this.hover) return; this.hover = id; this.refreshHighlight(); }
  select(id) { this.sel = id || null; this.refreshHighlight(); }
  highlightType(type) { this.relHi = type || null; this.refreshHighlight(); }
  refreshHighlight() {
    if (this.mode === 'focus') return this.focusHighlight();
    if (!this.g) return;
    const f = this.focusId();
    for (const el of this.layers.hi.querySelectorAll('.gc-e')) this.layers.edges.appendChild(el);
    for (const el of this.svg.querySelectorAll('.gc-n.on, .gc-l.on, .gc-e.on, .gc-n.sel')) el.classList.remove('on', 'sel');
    for (const el of this.edgeEls.values()) { el.style.stroke = ''; el.setAttribute('marker-end', `url(#${el.classList.contains('e1') ? 'gm-e1' : 'gm-bg'})`); }
    const on = new Set(), hiEdges = [];
    if (f && this.visible.has(f)) {
      on.add(f);
      for (const [key, list] of this.merged) if (list[0].from === f || list[0].to === f) { hiEdges.push(key); on.add(list[0].from); on.add(list[0].to); }
    } else if (this.relHi) {
      for (const [key, list] of this.merged) if (list.some(x => x.type === this.relHi)) { hiEdges.push(key); on.add(list[0].from); on.add(list[0].to); }
    }
    this.svg.classList.toggle('gc-dim', on.size > 0);
    for (const id of on) { this.nodeEls.get(id)?.classList.add('on'); this.labelEls.get(id)?.classList.add('on'); }
    if (this.sel && this.nodeEls.get(this.sel)) this.nodeEls.get(this.sel).classList.add('sel');
    for (const key of hiEdges) {
      const el = this.edgeEls.get(key), list = this.merged.get(key);
      const tp = (this.relHi && list.find(x => x.type === this.relHi)?.type) || list[0].type;
      el.classList.add('on');
      el.style.stroke = relColor(tp);
      el.setAttribute('marker-end', `url(#${markerId(tp)})`);
      this.layers.hi.appendChild(el);
    }
    this.hiEdges = hiEdges;
    this.hiNodes = on;
    this.placeNodeLabels();
    this.drawPills();
  }

  /** 名稱擺放（設計 §5）：螢幕座標，按重要性依次試下、右、左、上，放不下就藏。 */
  placeNodeLabels() {
    if (this.mode !== 'overview' || !this.g || this.view.k < BIRD_K) return;
    const { w, h } = this.size;
    const k = this.view.k;
    const items = [];
    const deg = id => this.adj.get(id)?.size || 0;
    for (const n of this.g.nodes) {
      if (!this.visible.has(n.id)) continue;
      const s = this.toScreen(this.pos.get(n.id));
      if (s.x < -150 || s.y < -40 || s.x > w + 150 || s.y > h + 40) { const el = this.labelEls.get(n.id); if (el) el.style.display = 'none'; continue; }
      const text = this.labelEls.get(n.id)?.textContent || n.name;
      let pri = (n.usage || 0) + deg(n.id) * 3;
      if (this.hiNodes?.has(n.id)) pri += 1e6;
      if (n.id === this.sel) pri += 1e7;
      items.push({ id: n.id, x: s.x, y: s.y, r: radius(n) * k, w: measure(text, LABEL_FONT) + 2, h: 14, pri });
    }
    const obstacles = this.islandsShown().map(is => { const s = this.toScreen({ x: is.x, y: is.y }); return { x: s.x, y: s.y, w: is.w * k, h: 30 }; });
    const placed = placeLabels(items, { obstacles });
    this.labelBoxes = [];
    for (const it of items) {
      const el = this.labelEls.get(it.id);
      if (!el) continue;
      const pos = placed.get(it.id);
      if (!pos) { el.style.display = 'none'; continue; }
      el.style.display = '';
      const p = this.pos.get(it.id), r = radius(this.byId.get(it.id));
      const [ax, ay, tx, ty, anchor] = pos === 'b' ? [p.x, p.y + r, 0, 12, 'middle'] : pos === 'r' ? [p.x + r, p.y, 4, 4, 'start'] : pos === 'l' ? [p.x - r, p.y, -4, 4, 'end'] : [p.x, p.y - r, 0, -4, 'middle'];
      el.setAttribute('transform', `translate(${ax.toFixed(1)},${ay.toFixed(1)})`);
      const text = el.querySelector('text');
      text.setAttribute('x', tx); text.setAttribute('y', ty); text.setAttribute('text-anchor', anchor);
      this.labelBoxes.push(labelBox(it, pos));
    }
  }

  /** 關係名稱（設計 §5）：預設只畫亮起的關係；沿線找不蓋住主體和名稱的位置。 */
  drawPills() {
    if (this.mode !== 'overview' || !this.g || this.view.k < BIRD_K) { this.layers.pills.innerHTML = ''; return; }
    const k = this.view.k;
    let keys = this.hiEdges || [];
    const all = this.edgeLabels === 'always' || (this.edgeLabels === 'zoom' && k >= 1.5);
    if (all && !keys.length) keys = [...this.merged.keys()];
    const { w, h } = this.size;
    const boxes = [...(this.labelBoxes || [])];
    for (const n of this.g.nodes) {
      if (!this.visible.has(n.id)) continue;
      const s = this.toScreen(this.pos.get(n.id)), r = radius(n) * k + 2;
      boxes.push({ x: s.x - r, y: s.y - r, w: 2 * r, h: 2 * r });
    }
    const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const out = [];
    for (const key of keys.slice(0, 400)) {
      const list = this.merged.get(key), g = this.edgeCurve.get(key);
      if (!list || !g) continue;
      const label = relName([...new Set(list.map(x => x.type))]);
      const pw = measure(label, '600 10px system-ui, sans-serif') + 12, ph = 16;
      for (const u of [0.5, 0.4, 0.6, 0.32, 0.68, 0.25, 0.75, 0.2, 0.8]) {
        const q = this.toScreen(g.at(u));
        const b = { x: q.x - pw / 2, y: q.y - ph / 2, w: pw, h: ph };
        if (b.x < 0 || b.y < 0 || b.x + b.w > w || b.y + b.h > h) continue;
        if (boxes.some(o => hit(o, b))) continue;
        boxes.push(b);
        const wp = g.at(u), c = relColor(list[0].type);
        out.push(`<g class="gc-pill" transform="translate(${wp.x.toFixed(1)},${wp.y.toFixed(1)})"><g class="gc-s"><rect x="${-pw / 2}" y="-8" width="${pw}" height="16" rx="8" stroke="${c}"/><text y="3.6" fill="${c}">${esc(label)}</text></g></g>`);
        break;
      }
    }
    this.layers.pills.innerHTML = out.join('');
  }

  // ------------------------------------------------------------ 鳥瞰（設計 §8）
  /**
   * 領域鳥瞰（設計 §8）：每個領域一張固定大小的卡片，按島的格位排成網格，
   * 網格中心跟著整張圖的中心走（所以平移照常），卡片和線都畫在螢幕座標裡。
   */
  drawBird() {
    if (!this.layout) return;
    const { x: vx, y: vy, k } = this.view;
    this.birdK = k;
    const shown = this.islandsShown();
    const { w: SW } = this.size;
    // 只用有主體顯示的島的格位，去掉空行空列
    const colsU = [...new Set(shown.map(i => i.slot[0]))].sort((a, b) => a - b), rowsU = [...new Set(shown.map(i => i.slot[1]))].sort((a, b) => a - b);
    const CW = 232, CH = 148;
    const GX = clamp((SW - 48 - colsU.length * CW) / Math.max(1, colsU.length - 1), 40, 110), GY = 64;
    const GW = colsU.length * CW + (colsU.length - 1) * GX, GH = rowsU.length * CH + (rowsU.length - 1) * GY;
    const mid = this.toScreen({ x: this.layout.W / 2, y: this.layout.H / 2 });
    const box = new Map(shown.map(i => [i.d, { i, x: mid.x - GW / 2 + colsU.indexOf(i.slot[0]) * (CW + GX), y: mid.y - GH / 2 + rowsU.indexOf(i.slot[1]) * (CH + GY), w: CW, h: CH }]));
    const center = b => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
    const clip = (b, toward) => { const c = center(b); const dx = toward.x - c.x, dy = toward.y - c.y; const s = Math.min(Math.abs((b.w / 2 + 6) / (dx || 1e-6)), Math.abs((b.h / 2 + 6) / (dy || 1e-6))); return { x: c.x + dx * s, y: c.y + dy * s }; };
    const lines = [], pills = [], placed = [];
    for (const p of this.agg.pairs) {
      const A = box.get(p.a), B = box.get(p.b);
      if (!A || !B) continue;
      // 線穿過別的卡片時加大彎曲，繞過去
      const others = [...box.values()].filter(o => o !== A && o !== B);
      const inCard = q => others.some(o => q.x > o.x - 4 && q.x < o.x + o.w + 4 && q.y > o.y - 4 && q.y < o.y + o.h + 4);
      const bez = (a, c, b, u) => ({ x: (1 - u) ** 2 * a.x + 2 * (1 - u) * u * c.x + u * u * b.x, y: (1 - u) ** 2 * a.y + 2 * (1 - u) * u * c.y + u * u * b.y });
      let s0, e0, c;
      for (const bend of [0.06, 0.18, -0.18, 0.3, -0.3, 0.45, -0.45]) {
        const ca = center(A), cb = center(B), ddx = cb.x - ca.x, ddy = cb.y - ca.y;
        const ctrl = { x: (ca.x + cb.x) / 2 - ddy * bend, y: (ca.y + cb.y) / 2 + ddx * bend };
        s0 = clip(A, ctrl); e0 = clip(B, ctrl);
        c = { x: 2 * ctrl.x - (s0.x + e0.x) / 2, y: 2 * ctrl.y - (s0.y + e0.y) / 2 };
        if (Math.abs(bend) < 0.1) c = { x: (s0.x + e0.x) / 2 - (e0.y - s0.y) * bend, y: (s0.y + e0.y) / 2 + (e0.x - s0.x) * bend };
        let hit = false;
        for (let u = 0.1; u < 0.95 && !hit; u += 0.1) hit = inCard(bez(s0, c, e0, u));
        if (!hit) break;
      }
      const d = `M${s0.x.toFixed(1)} ${s0.y.toFixed(1)}Q${c.x.toFixed(1)} ${c.y.toFixed(1)} ${e0.x.toFixed(1)} ${e0.y.toFixed(1)}`;
      const sw = Math.min(12, 1.6 + p.n * 1.1);
      const pair = `${esc(p.a)}|${esc(p.b)}`;
      lines.push(`<path class="gc-agg-hit" data-pair="${pair}" d="${d}"/><path class="gc-agg" d="${d}" stroke-width="${sw.toFixed(1)}"/>`);
      // 數字標記：避開卡片和其他標記
      const label = String(p.n), pw = Math.max(26, measure(label, '650 11px system-ui') + 14);
      const hitsCard = q => [...box.values()].some(o => q.x > o.x - pw / 2 - 2 && q.x < o.x + o.w + pw / 2 + 2 && q.y > o.y - 12 && q.y < o.y + o.h + 12);
      const us = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82];
      const qs = us.map(u => bez(s0, c, e0, u)).filter(q => !hitsCard(q));
      const m = qs.find(q => !placed.some(o => Math.abs(o.x - q.x) < 34 && Math.abs(o.y - q.y) < 24)) || qs[0] || bez(s0, c, e0, 0.5);
      placed.push(m);
      pills.push(`<g class="gc-agg-pill" data-pair="${pair}" transform="translate(${m.x.toFixed(1)},${m.y.toFixed(1)})"><rect x="${-pw / 2}" y="-10" width="${pw}" height="20" rx="10"/><text y="4">${label}</text></g>`);
    }
    const inner = CW - 28;
    const cards = [...box.values()].map(({ i, x, y }) => {
      const d = this.agg.domains.get(i.d) || { n: 0, types: {}, levels: {}, inner: 0, top: [] };
      const nW = measure(String(d.n), '650 20px system-ui');
      const head = `<text class="gc-bt" x="14" y="26">${esc(fitText(this.domainLabel(i.d), inner - nW - 10, measure, '650 14px system-ui'))}</text><text class="gc-bn" x="${CW - 14}" y="27" text-anchor="end">${d.n}</text><g transform="translate(14,38)">${typeBar(d.types, d.n, inner, 4)}</g>`;
      const stats = `<text class="gc-bs" x="14" y="62">${esc(fitText(t('L0 {l0} · L1 {l1} · L2 {l2} · 內部關係 {inner}', { l0: d.levels.L0 || 0, l1: d.levels.L1 || 0, l2: d.levels.L2 || 0, inner: d.inner }), inner, measure, '11px system-ui'))}</text>`;
      const top = d.top.slice(0, 3).map((n, j) => {
        const u = n.usage ? t('被問 {n}', { n: n.usage }) : '';
        const uW = u ? measure(u, '11px system-ui') + 10 : 0;
        return `<g transform="translate(14,${86 + j * 20})"><circle cx="5" cy="-4" r="4.5" fill="${TYPE_COLORS[n.type] || '#8a99ad'}"/><text class="gc-bi" x="16">${esc(fitText(n.name, inner - 16 - uW, measure, '12px system-ui'))}</text>${u ? `<text class="gc-bu" x="${inner}" text-anchor="end">${esc(u)}</text>` : ''}</g>`;
      }).join('');
      return `<g class="gc-card" data-d="${esc(i.d)}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})"><rect width="${CW}" height="${CH}" rx="12" class="gc-card-bg"/>${head}${stats}${top}</g>`;
    }).join('');
    // 外層把 .gc-vp 的平移縮放抵消掉：裡面的座標就是螢幕座標
    this.layers.bird.innerHTML = `<g transform="translate(${(-vx / k).toFixed(3)},${(-vy / k).toFixed(3)})"><g class="gc-s"><g>${lines.join('')}</g>${cards}<g>${pills.join('')}</g></g></g>`;
  }

  // ------------------------------------------------------------ 聚焦（設計 §7）
  /**
   * @param s.cols columnLayout 的結果
   * @param s.graph 篩選後的圖（用來畫懸停時鄰居之間的線）
   */
  setFocus({ cols, graph, aliasesOf, fit = true, animate = true }) {
    const prevRows = this.mode === 'focus' && this.rowOf ? new Map([...this.rowOf].map(([id, r]) => [id, { x: r.x, y: r.y }])) : null;
    if (prevRows && this.cols) prevRows.set(this.cols.center.id, { x: 0, y: 0 });
    this.mode = 'focus';
    this.svg.classList.add('gc-focusview');
    this.svg.classList.remove('gc-birdview', 'gc-dim');
    for (const k of ['islands', 'edges', 'hits', 'hi', 'nodes', 'labels', 'pills', 'bird']) this.layers[k].innerHTML = '';
    this.g = null;
    this.cols = cols;
    this.fgraph = graph;
    this.aliasesOf = aliasesOf;
    this.byId = new Map(graph.nodes.map(n => [n.id, n]));
    this.rowOf = new Map(cols.rows.map(r => [r.id, r]));
    const L = this.layers.focus;
    L.innerHTML = `<g class="gc-flines">${this.focusLines()}</g><g class="gc-fheads">${this.focusHeads()}</g>${this.focusCenter()}<g class="gc-frows">${cols.rows.map(r => this.focusRow(r)).join('')}${cols.more.map(m => this.focusMore(m)).join('')}</g>`;
    this.svg.setAttribute('aria-label', t('以 {name} 為中心：{n} 個相鄰主體', { name: cols.center.node.name, n: cols.rows.length }));
    if (fit) this.fitBox(cols.bounds, { animate: false, maxK: 1 });
    this.apply();
    this.focusHighlight();
    if (animate && prevRows) this.tweenRows(prevRows);
  }
  /** 一行的錨點：side 那一邊的外端，或圓點。 */
  focusAnchor(id, toward) {
    const c = this.cols;
    if (id === c.center.id) {
      const w = c.center.w / 2;
      return toward === 'L' ? { x: -w - 2, y: 0 } : { x: w + 2, y: 0 };
    }
    const r = this.rowOf.get(id);
    if (!r) return null;
    // toward：線往哪一邊走。往外（遠離中心）走時從行的外端出去，往內走時從圓點進來
    const out = (r.side === 'R' && toward === 'R') || (r.side === 'L' && toward === 'L');
    return out ? { x: r.end, y: r.y } : { x: r.x + (r.side === 'R' ? -9 : 9), y: r.y };
  }
  linePath(l) {
    const c = this.cols;
    const a = l.from === c.center.id ? null : this.rowOf.get(l.from), b = l.to === c.center.id ? null : this.rowOf.get(l.to);
    const colOf = r => (r ? (r.side === 'R' ? r.col : -r.col) : 0);
    const ca = colOf(a), cb = colOf(b);
    if (ca === cb && a && b) {
      // 同一欄：欄外側的小弧線
      const pa = { x: a.end, y: a.y }, pb = { x: b.end, y: b.y }, sgn = a.side === 'R' ? 1 : -1;
      const bulge = (sgn > 0 ? Math.max(pa.x, pb.x) : Math.min(pa.x, pb.x)) + sgn * (16 + Math.min(40, Math.abs(pa.y - pb.y) * 0.08));
      return `M${pa.x.toFixed(1)} ${pa.y.toFixed(1)}C${bulge.toFixed(1)} ${pa.y.toFixed(1)} ${bulge.toFixed(1)} ${pb.y.toFixed(1)} ${(pb.x + sgn * 3).toFixed(1)} ${pb.y.toFixed(1)}`;
    }
    const toward = (x, y) => (y > x ? 'R' : 'L');
    const pa = this.focusAnchor(l.from, toward(ca, cb)), pb = this.focusAnchor(l.to, toward(cb, ca));
    if (!pa || !pb) return '';
    return bez(pa.x, pa.y, pb.x, pb.y);
  }
  focusLines() {
    return this.cols.lines.map(l => {
      const d = this.linePath(l);
      if (!d) return '';
      const c = relColor(l.type);
      const both = l.kind === 'center' && this.rowOf.get(l.from === this.cols.center.id ? l.to : l.from)?.both;
      return `<path class="gc-fl ${l.kind}${l.level === 'L2' ? ' l2' : ''}${l.level === 'E1' ? ' e1' : ''}" data-edge-id="${esc(l.id)}" data-from="${esc(l.from)}" data-to="${esc(l.to)}" d="${d}" stroke="${c}" marker-end="url(#${markerId(l.type)})"${both ? ` marker-start="url(#${markerId(l.type)})"` : ''}/>`;
    }).join('');
  }
  focusHeads() {
    return this.cols.heads.map(h => {
      const label = h.dir === 'out' ? `${tv(h.type, 'rel')} →` : `→ ${tv(h.type, 'rel')}`;
      const x = h.side === 'R' ? h.x - 8 : h.x + 8;
      return `<text class="gc-fh" x="${x}" y="${h.y}" fill="${relColor(h.type)}"${h.side === 'L' ? ' text-anchor="end"' : ''}>${esc(label)} <tspan class="gc-fhn">${h.n}</tspan></text>`;
    }).join('');
  }
  focusCenter() {
    const c = this.cols.center, n = c.node;
    const w = c.w, x = -w / 2;
    const name = fitText(n.name, w - 46, measure, '650 14px system-ui');
    const meta = fitText(`${n.id} · ${tv(n.type)} · ${n.domain || '—'}${n.level ? ' · ' + n.level : ''}`, w - 30, measure, '11px system-ui');
    const al = this.aliasesOf?.get(n.id);
    return `<g class="gc-center" data-id="${esc(n.id)}"><rect x="${x}" y="${-c.h / 2}" width="${w}" height="${c.h}" rx="12"/><circle cx="${x + 18}" cy="${-c.h / 2 + 22}" r="7" fill="${TYPE_COLORS[n.type] || '#8a99ad'}" class="${n.level === 'L0' ? 'l0' : ''}"/><text class="gc-cname" x="${x + 32}" y="${-c.h / 2 + 27}">${esc(name)}</text><text class="gc-cm" x="${x + 16}" y="${-c.h / 2 + 50}">${esc(meta)}</text><text class="gc-cm" x="${x + 16}" y="${-c.h / 2 + 72}">${esc(t('指向它 {in} · 它指向 {out}', { in: this.cols.counts.in, out: this.cols.counts.out }))}${al?.length ? ` · ${esc(t('別名 {n}', { n: al.length }))}` : ''}</text></g>`;
  }
  focusRow(r) {
    const n = r.node, R = r.side === 'R', sg = R ? 1 : -1;
    const anchor = R ? '' : ' text-anchor="end"';
    const ring = n.level === 'L2' ? ' l2' : n.level === 'L0' ? ' l0' : '';
    const domX = sg * (14 + r.nameW + 6);
    const bx = R ? 14 + r.nameW + 6 + r.domW + 6 : -(14 + r.nameW + 6 + r.domW + 6 + r.badgeW);
    const badge = r.expanded ? `<g class="gc-badge on" data-act="expand" transform="translate(${bx},-8)"><rect width="22" height="16" rx="8"/><text x="11" y="12">−</text></g>` : r.hidden ? `<g class="gc-badge" data-act="expand" transform="translate(${bx},-8)"><rect width="${r.badgeW}" height="16" rx="8"/><text x="${r.badgeW / 2}" y="12">+${r.hidden}</text></g>` : '';
    return `<g class="gc-row" data-id="${esc(r.id)}" transform="translate(${r.x.toFixed(1)},${r.y.toFixed(1)})"><rect class="gc-row-hit" x="${R ? -10 : -(r.width + 4)}" y="-12" width="${r.width + 14}" height="24" rx="5"/><circle r="6.5" fill="${TYPE_COLORS[n.type] || '#8a99ad'}" class="gc-rdot${ring}"/><text class="gc-rl" x="${sg * 14}" y="4"${anchor}>${esc(r.label)}${r.both ? ' ⇄' : ''}</text><text class="gc-rd" x="${domX}" y="4"${anchor}>${esc(n.domain || '')}</text>${badge}<title>${esc(n.id)} ${esc(n.name)} · ${esc(tv(n.type))}${n.level ? ' · ' + n.level : ''}</title></g>`;
  }
  focusMore(m) {
    const R = m.side === 'R';
    return `<g class="gc-more" data-key="${esc(m.key)}" transform="translate(${m.x},${m.y})"><text x="${R ? 14 : -14}" y="4"${R ? '' : ' text-anchor="end"'}>${esc(t('另外 {n} 個 ▾', { n: m.n }))}</text></g>`;
  }
  focusHighlight() {
    if (this.mode !== 'focus' || !this.cols) return;
    const f = this.focusId();
    const L = this.layers.focus;
    for (const el of L.querySelectorAll('.on, .sel')) el.classList.remove('on', 'sel');
    L.classList.toggle('gc-fdim', !!f);
    if (!f) return;
    L.querySelector(`[data-id="${CSS.escape(f)}"]`)?.classList.add('on');
    if (this.sel) L.querySelector(`.gc-row[data-id="${CSS.escape(this.sel)}"], .gc-center[data-id="${CSS.escape(this.sel)}"]`)?.classList.add('sel');
    for (const p of L.querySelectorAll('.gc-fl')) {
      if (p.dataset.from !== f && p.dataset.to !== f) continue;
      p.classList.add('on');
      L.querySelector(`[data-id="${CSS.escape(p.dataset.from === f ? p.dataset.to : p.dataset.from)}"]`)?.classList.add('on');
    }
  }
  tweenRows(prev) {
    const els = [...this.layers.focus.querySelectorAll('.gc-row, .gc-center')];
    const moves = [];
    for (const el of els) {
      const id = el.dataset.id;
      const to = el.classList.contains('gc-center') ? { x: 0, y: 0 } : this.rowOf.get(id);
      const from = prev.get(id);
      if (from && to) moves.push({ el, from, to, center: el.classList.contains('gc-center') });
      else el.classList.add('gc-fadein');
    }
    const lines = this.layers.focus.querySelector('.gc-flines');
    lines.classList.add('gc-hidden');
    const ms = 300, t0 = performance.now();
    const step = now => {
      const u = Math.min(1, (now - t0) / ms), e = 1 - (1 - u) ** 3;
      for (const m of moves) {
        const x = m.from.x + (m.to.x - m.from.x) * e, y = m.from.y + (m.to.y - m.from.y) * e;
        m.el.setAttribute('transform', `translate(${x.toFixed(1)},${y.toFixed(1)})`);
      }
      if (u < 1) requestAnimationFrame(step);
      else { lines.classList.remove('gc-hidden'); for (const m of moves) m.el.setAttribute('transform', m.center ? '' : `translate(${m.to.x.toFixed(1)},${m.to.y.toFixed(1)})`); }
    };
    requestAnimationFrame(step);
  }

  /** 方向鍵：從 id 往 dir（left/right/up/down）找最近的主體，先找相鄰的。 */
  nearest(id, dir) {
    const p = this.pointOf(id);
    if (!p) return null;
    const cands = [];
    if (this.mode === 'focus') { cands.push(this.cols.center.id, ...this.cols.rows.map(r => r.id)); }
    else for (const n of this.g.nodes) if (this.visible.has(n.id)) cands.push(n.id);
    const nb = this.mode === 'focus' ? null : this.adj.get(id);
    const v = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[dir];
    const score = q => { const dx = q.x - p.x, dy = q.y - p.y; const along = dx * v[0] + dy * v[1]; if (along <= 1) return Infinity; const across = Math.abs(dx * v[1] - dy * v[0]); return along + across * 2; };
    const best = list => { let b = null, bs = Infinity; for (const c of list) { if (c === id) continue; const s = score(this.pointOf(c)); if (s < bs) { bs = s; b = c; } } return b; };
    return (nb && best([...nb].filter(x => this.visible.has(x)))) || best(cands);
  }
  destroy() { this.ro?.disconnect(); cancelAnimationFrame(this.anim); clearTimeout(this.settleTimer); }
}

/**
 * 主體頁的「一跳鄰域」：只有一層的分欄（設計 §12）。
 * @param data `GET /graph?focus=…&depth=1` 的結果
 * @param opts.onSelect 點鄰居
 */
export function renderNeighborhood(container, data, { focus, onSelect } = {}) {
  const fold = { nodes: data.nodes.filter(n => n.type !== '別名' || n.id === focus), edges: data.edges.filter(e => e.type !== '別名' && e.level !== 'E1') };
  const openGroups = new Set();
  const draw = () => {
    const width = Math.max(300, container.clientWidth || 460);
    const c = fold.nodes.find(n => n.id === focus);
    if (!c) { container.innerHTML = ''; return; }
    const centerW = Math.min(measure(c.name, '600 12px system-ui') + 26, 140);
    const labelMax = clamp((width - centerW - 2 * 80) / 2 - 52, 64, 170);
    const cols = columnLayout(fold, { center: focus, compact: true, measure, labelMax, centerW, openGroups, groupLimit: 6 });
    if (!cols.rows.length) { container.innerHTML = `<p class="muted gn-empty">${esc(t('這個主體還沒有關係。'))}</p>`; return; }
    const b = cols.bounds, pad = 12;
    const h = Math.ceil(b.h + pad * 2 + 6);
    const scale = Math.min(1, (width - pad * 2) / b.w);
    const ox = (width - b.w * scale) / 2 - b.x * scale, oy = pad + 6 - b.y * scale;
    const rowOf = new Map(cols.rows.map(r => [r.id, r]));
    const lines = cols.lines.filter(l => l.kind === 'center').map(l => {
      const other = rowOf.get(l.from === focus ? l.to : l.from);
      const out = l.from === focus;
      const cx = other.side === 'R' ? centerW / 2 + 2 : -centerW / 2 - 2;
      const ox2 = other.x + (other.side === 'R' ? -9 : 9);
      const d = out ? bez(cx, 0, ox2, other.y) : bez(ox2, other.y, cx, 0);
      return `<path class="gc-fl center" d="${d}" stroke="${relColor(l.type)}" marker-end="url(#${markerId(l.type)})"${other.both ? ` marker-start="url(#${markerId(l.type)})"` : ''}/>`;
    }).join('');
    const heads = cols.heads.map(hh => `<text class="gc-fh" x="${hh.side === 'R' ? hh.x - 8 : hh.x + 8}" y="${hh.y}" fill="${relColor(hh.type)}"${hh.side === 'L' ? ' text-anchor="end"' : ''}>${esc(hh.dir === 'out' ? `${tv(hh.type, 'rel')} →` : `→ ${tv(hh.type, 'rel')}`)} <tspan class="gc-fhn">${hh.n}</tspan></text>`).join('');
    const rows = cols.rows.map(r => {
      const R = r.side === 'R', sg = R ? 1 : -1, n = r.node;
      return `<g class="gc-row gn-row" data-id="${esc(r.id)}" transform="translate(${r.x.toFixed(1)},${r.y.toFixed(1)})" tabindex="0" role="link" aria-label="${esc(n.name)}"><rect class="gc-row-hit" x="${R ? -10 : -(r.width + 4)}" y="-12" width="${r.width + 14}" height="24" rx="5"/><circle r="6" fill="${TYPE_COLORS[n.type] || '#8a99ad'}" class="gc-rdot${n.level === 'L0' ? ' l0' : n.level === 'L2' ? ' l2' : ''}"/><text class="gc-rl" x="${sg * 14}" y="4"${R ? '' : ' text-anchor="end"'}>${esc(r.label)}</text><text class="gc-rd" x="${sg * (14 + r.nameW + 6)}" y="4"${R ? '' : ' text-anchor="end"'}>${esc(n.domain || '')}</text><title>${esc(n.id)} ${esc(n.name)} · ${esc(tv(n.type))}</title></g>`;
    }).join('');
    const more = cols.more.map(m => `<g class="gc-more" data-key="${esc(m.key)}" transform="translate(${m.x},${m.y})" tabindex="0" role="button"><text x="${m.side === 'R' ? 14 : -14}" y="4"${m.side === 'R' ? '' : ' text-anchor="end"'}>${esc(t('另外 {n} 個 ▾', { n: m.n }))}</text></g>`).join('');
    const cname = fitText(c.name, centerW - 22, measure, '600 12px system-ui');
    const center = `<g class="gn-center"><rect x="${-centerW / 2}" y="-14" width="${centerW}" height="28" rx="14"/><circle cx="${-centerW / 2 + 13}" r="5" fill="${TYPE_COLORS[c.type] || '#8a99ad'}"/><text x="${-centerW / 2 + 23}" y="4">${esc(cname)}</text></g>`;
    container.innerHTML = `<svg class="gc-svg gn-svg" width="100%" height="${h}" viewBox="0 0 ${width} ${h}" role="img" aria-label="${esc(t('一跳鄰域：{n} 個相鄰主體', { n: cols.rows.length }))}"><defs>${markers()}</defs><g transform="translate(${ox.toFixed(1)},${oy.toFixed(1)}) scale(${scale.toFixed(3)})"><g>${lines}</g><g>${heads}</g>${center}<g>${rows}${more}</g></g></svg>`;
    const act = el => {
      const row = el.closest('.gn-row'), m = el.closest('.gc-more');
      if (m) { openGroups.add(m.dataset.key); draw(); } else if (row) onSelect?.(row.dataset.id);
    };
    container.querySelector('svg').onclick = e => act(e.target);
    container.querySelector('svg').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(e.target); } };
  };
  draw();
}
