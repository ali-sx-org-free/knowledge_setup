// 圖譜頁（設計稿 docs/design/graph-canvas.md）：左欄篩選與搜索、畫布（全景 / 聚焦 / 鳥瞰）、浮動卡片、快捷鍵、網址狀態。
import { $, $$, esc, get, tag, vpill, level, toast } from './core.js';
import { t, tv } from './i18n.js';
import { setPageKeys, kbd } from './keys.js';
import { local } from './workspace.js';
import { GraphCanvas } from './graph.js';
import { islandLayout, columnLayout, localOf } from './graph/layout.js';
import { TYPE_COLORS, REL_COLORS, TYPE_ORDER, REL_ORDER, LEVELS, makeMeasure, hashKey, hashUnit, radius } from './graph/shared.js';
import { prepare, applyFilters, edgeMatch, toggleFacet, facetActive, parseState, stateHash } from './graph/model.js';

const measure = makeMeasure();
const LAYOUT_KEY = 'graph.layout';
const CARD_W = 304;

export function registerGraphPage(PAGES, { schema }) {
  PAGES.graph = async () => {
    const sc = schema();
    const domainNames = new Map((sc.domains || []).map(d => [d.code, tv(d.name)]));
    const domainLabel = code => (domainNames.has(code) ? `${code} ${domainNames.get(code)}` : code || '—');
    const init = parseState(location.hash);
    const raw = await get('/api/v1/graph?aliases=1&e1=1');
    let ids = null;
    if (init.selection) { try { ids = new Set(JSON.parse(sessionStorage.getItem('graph.ids') || '[]')); } catch { ids = null; } }
    const S = {
      raw, ids,
      opts: { edgeLabels: local.get('graph.edgeLabels', 'hover'), aliases: local.get('graph.aliases', 'fold'), e1: !!local.get('graph.e1', false) },
      filters: init.filters, view: init.view, center: init.center, expand: new Set(init.expand), sel: init.sel || null,
      trail: [], openGroups: new Set(), force: new Set(), hidden: new Set(), k: 1
    };
    $('#page-actions').innerHTML = '';
    $('#content').innerHTML = `${ids ? `<p class="notice" id="gp-selection" style="margin-bottom:12px">${esc(t('只顯示從主體工作台選中的 {n} 個主體和它們之間的關係。', { n: ids.size }))} <a href="#graph" id="gp-all">${t('顯示全圖')}</a></p>` : ''}
      <section class="gp" id="gp">
        <aside class="gp-rail" id="gp-rail" aria-label="${esc(t('篩選'))}"></aside>
        <div class="gp-canvas">
          <div class="gp-host" id="gp-host"></div>
          <div class="gp-crumbs" id="gp-crumbs"></div>
          <div class="gp-tools" id="gp-tools"></div>
          <div class="gp-card" id="gp-card" hidden></div>
          <div class="gp-hint" id="gp-hint"></div>
        </div>
      </section>`;
    if (!raw.nodes.length) {
      $('#gp').innerHTML = `<div class="empty" style="grid-column:1/-1"><h2>${t('沒有可顯示的主體')}</h2><p>${t('先在知識庫中新增主體與關係。')}</p></div>`;
      return;
    }
    $('#gp-all')?.addEventListener('click', () => sessionStorage.removeItem('graph.ids'));

    // ------------------------------------------------------------ 資料與排版
    let base; // 排版用：別名收進主體、不含 E1
    const prepareAll = () => {
      S.g = prepare(raw, S.opts);
      base = prepare(raw, { aliases: 'fold', e1: false });
      S.byId = new Map(S.g.nodes.map(n => [n.id, n]));
    };
    const layoutKey = () => hashKey([...base.nodes.map(n => `${n.id}@${n.domain || ''}`).sort(), ...base.edges.map(e => `${e.from}>${e.to}`).sort()]);
    const loadCache = key => { try { const c = JSON.parse(sessionStorage.getItem(LAYOUT_KEY) || 'null'); return c && c.key === key ? c : null; } catch { return null; } };
    const saveCache = () => {
      try { sessionStorage.setItem(LAYOUT_KEY, JSON.stringify({ key: S.layoutKey, pos: [...S.layout.pos].map(([id, p]) => [id, Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]), islands: S.layout.islands, W: S.layout.W, H: S.layout.H, laid: S.layout.laid ? [...S.layout.laid] : null, pinned: [...canvas.pinned] })); } catch { /* 存不下就不快取 */ }
    };
    const computeLayout = (nodes, fixed = null) => {
      const set = new Set(nodes.map(n => n.id));
      const L = islandLayout(nodes, base.edges.filter(e => set.has(e.from) && set.has(e.to)), { measure, fixed });
      L.laid = set.size === base.nodes.length ? null : set;
      return L;
    };
    const ensureLayout = () => {
      const key = layoutKey();
      if (S.layout && S.layoutKey === key) return;
      S.layoutKey = key;
      const c = loadCache(key);
      if (c) {
        S.layout = { pos: new Map(c.pos.map(([id, x, y]) => [id, { x, y }])), islands: c.islands, W: c.W, H: c.H, laid: c.laid ? new Set(c.laid) : null };
        canvas.pinned = new Set(c.pinned || []);
      } else {
        S.layout = computeLayout(base.nodes);
        canvas.pinned = new Set();
        saveCache();
      }
    };
    /** 別名畫成點時：放在它指向的主體旁邊。 */
    const withAliases = () => {
      if (S.opts.aliases !== 'nodes') return S.layout;
      const pos = new Map(S.layout.pos);
      for (const n of S.g.nodes) {
        if (n.type !== '別名' || pos.has(n.id)) continue;
        const e = S.g.edges.find(x => x.type === '別名' && x.from === n.id && pos.has(x.to));
        const tp = e ? pos.get(e.to) : null;
        const a = hashUnit(n.id) * Math.PI * 2;
        if (tp) { const r = radius(S.byId.get(e.to)) + 34; pos.set(n.id, { x: tp.x + Math.cos(a) * r, y: tp.y + Math.sin(a) * r }); }
        else { const is = S.layout.islands.find(i => i.d === (n.domain || '—')) || S.layout.islands[0]; pos.set(n.id, { x: is.x + 24 + hashUnit(n.id) * (is.w - 48), y: is.y + is.h - 20 }); }
      }
      const islands = S.layout.islands.map(is => ({ ...is, ids: [...is.ids, ...S.g.nodes.filter(n => n.type === '別名' && (n.domain || '—') === is.d).map(n => n.id)] }));
      return { ...S.layout, pos, islands };
    };

    // ------------------------------------------------------------ 畫布
    const canvas = new GraphCanvas($('#gp-host'), {
      domainLabel,
      on: {
        select: id => selectNode(id),
        center: id => setCenter(id),
        expand: id => { if (S.expand.has(id)) S.expand.delete(id); else S.expand.add(id); renderAll({ refit: true }); },
        more: key => { S.openGroups.add(key); renderAll({ refit: true }); },
        openEdge: id => { if (id) location.hash = `item/${id}`; },
        domainPair: (a, b) => { S.filters.domain.inc = new Set([a, b]); S.filters.domain.exc.clear(); renderAll({ fit: true }); },
        zoom: k => updateZoom(k),
        pinned: () => saveCache(),
        unpinned: () => saveCache()
      }
    });

    // ------------------------------------------------------------ 繪製
    let lastBird = null;
    function updateZoom(k) {
      S.k = k;
      const z = $('#gp-zoom');
      if (z) z.textContent = `${Math.round(k * 100)}%`;
      const bird = S.view === 'overview' && k < 0.5;
      if (bird !== lastBird) { lastBird = bird; renderHint(); if (S.sel) renderCard(); }
    }
    function renderAll({ fit = false, refit = false, animate = true } = {}) {
      const r = applyFilters(S.g, S.filters, { ids: S.ids, force: S.force });
      for (const id of S.hidden) r.visible.delete(id);
      r.edges = r.edges.filter(e => r.visible.has(e.from) && r.visible.has(e.to));
      S.r = r;
      canvas.inset = S.sel ? CARD_W + 16 : 0;
      if (S.view === 'focus' && (!S.center || !S.byId.has(S.center))) S.view = 'overview';
      if (S.view === 'focus') {
        const vis = new Set(r.visible); vis.add(S.center);
        const fg = { nodes: S.g.nodes.filter(n => vis.has(n.id)), edges: S.g.edges.filter(e => vis.has(e.from) && vis.has(e.to) && edgeMatch(e, S.filters)) };
        S.fg = fg;
        S.cols = columnLayout(fg, { center: S.center, expanded: S.expand, openGroups: S.openGroups, measure });
        const shown = new Set([S.center, ...S.cols.rows.map(x => x.id)]);
        if (S.sel && !shown.has(S.sel)) S.sel = S.center;
        canvas.setFocus({ cols: S.cols, graph: fg, aliasesOf: S.g.aliasesOf, fit: fit || refit || canvas.mode !== 'focus', animate });
      } else {
        ensureLayout();
        if (S.layout.laid && [...r.visible].some(id => S.byId.get(id)?.type !== '別名' && !S.layout.laid.has(id))) { S.layout = computeLayout(base.nodes); saveCache(); }
        if (S.sel && !r.visible.has(S.sel)) S.sel = null;
        const wasFocus = canvas.mode === 'focus';
        canvas.setOverview({ graph: S.g, layout: withAliases(), visible: r.visible, edges: r.edges, aliasesOf: S.g.aliasesOf, edgeLabels: S.opts.edgeLabels, fit: fit || wasFocus || !S.drawn });
        if (wasFocus && S.sel) setTimeout(() => canvas.flyTo(S.sel), 30);
        else if (fit && S.drawn) canvas.fit();
      }
      if (refit && S.view === 'focus') canvas.fit();
      S.drawn = true;
      canvas.select(S.sel);
      renderRail(); renderCrumbs(); renderTools(); renderHint(); renderCard(); syncHash();
    }
    function syncHash() {
      const h = '#' + stateHash({ view: S.view, center: S.center, expand: S.expand, filters: S.filters, sel: S.sel, selection: !!S.ids });
      if (location.hash !== h) history.replaceState(null, '', h);
    }

    // ------------------------------------------------------------ 左欄
    function renderRail() {
      const c = S.r.counts;
      const f = S.filters;
      const rowState = (facet, v) => (f[facet].exc.has(v) ? ' exc' : f[facet].inc.has(v) ? ' inc' : '');
      const clear = facet => (facetActive(f[facet]) ? `<button type="button" class="text-btn" data-clear="${facet}">${t('清除')}</button>` : '');
      const domains = [...new Set([...(sc.domains || []).map(d => d.code), ...S.g.nodes.map(n => n.domain || '—')])].filter(d => S.g.nodes.some(n => (n.domain || '—') === d));
      const types = TYPE_ORDER.filter(x => S.g.nodes.some(n => n.type === x));
      const rels = REL_ORDER.filter(x => S.g.edges.some(e => e.type === x));
      const lv = LEVELS.filter(l => S.g.nodes.some(n => n.level === l));
      const q = $('#gp-q')?.value || '';
      $('#gp-rail').innerHTML = `
        <div class="gp-search"><input id="gp-q" type="search" placeholder="${esc(t('在圖中找主體'))}" aria-label="${esc(t('在圖中找主體'))}" autocomplete="off" value="${esc(q)}">${kbd('/')}<div class="gp-results" id="gp-results" role="listbox" hidden></div></div>
        <div class="segmented gp-mode" role="group" aria-label="${esc(t('看法'))}"><button type="button" data-view="overview" class="${S.view === 'overview' ? 'active' : ''}">${t('全景')}</button><button type="button" data-view="focus" class="${S.view === 'focus' ? 'active' : ''}" ${S.center || S.sel ? '' : 'disabled'} title="${esc(t('以選中的主體為中心'))}">${t('聚焦')}</button></div>
        <section class="gp-sec"><header>${t('領域')} ${clear('domain')}</header>${domains.map(d => `<button type="button" class="gp-row${rowState('domain', d)}" data-facet="domain" data-v="${esc(d)}"><i class="cb"></i><b class="mono">${esc(d)}</b><span>${esc(domainNames.get(d) || '')}</span><em>${c.domain.get(d) || 0}</em></button>`).join('')}</section>
        <section class="gp-sec"><header>${t('主體類型')} ${clear('type')}</header>${types.map(x => `<button type="button" class="gp-row${rowState('type', x)}" data-facet="type" data-v="${esc(x)}"><i class="dot" style="background:${TYPE_COLORS[x]}"></i><span>${esc(tv(x))}</span><em>${c.type.get(x) || 0}</em></button>`).join('')}</section>
        <section class="gp-sec"><header>${t('關係')} <small>${t('懸停 = 高亮')}</small> ${clear('rel')}</header><div class="gp-chips">${rels.map(x => `<button type="button" class="gp-chip${rowState('rel', x)}" data-facet="rel" data-v="${esc(x)}" data-rel="${esc(x)}"><svg width="14" height="6" aria-hidden="true"><line x1="0" y1="3" x2="14" y2="3" stroke="${REL_COLORS[x]}" stroke-width="2"/></svg>${esc(tv(x, 'rel'))}<em>${c.rel.get(x) || 0}</em></button>`).join('')}</div></section>
        <section class="gp-sec"><header>${t('主體層級')} ${clear('level')}</header><div class="gp-chips">${lv.map(l => `<button type="button" class="gp-chip${rowState('level', l)}" data-facet="level" data-v="${l}">${l}<em>${c.level.get(l) || 0}</em></button>`).join('')}</div></section>
        <section class="gp-sec gp-show"><header>${t('顯示')}</header>
          <label>${t('關係名稱')}<select id="gp-edge-labels"><option value="hover">${t('懸停或選中時')}</option><option value="zoom">${t('放大到 150% 以上時')}</option><option value="always">${t('一直')}</option></select></label>
          <label>${t('nav|別名')}<select id="gp-aliases"><option value="fold">${t('收進主體')}</option><option value="nodes">${t('畫成點')}</option></select></label>
          <label class="check"><input type="checkbox" id="gp-e1" ${S.opts.e1 ? 'checked' : ''}> ${t('含失效關係（E1）')}</label>
        </section>
        <p class="gp-foot">${t('點選 = 只看它 · {mod} 點選 = 加選 · {alt} 點選 = 排除', { mod: kbd('mod').replace(/<\/?kbd>/g, ''), alt: /Mac/.test(navigator.platform || '') ? '⌥' : 'Alt' })}</p>`;
      $('#gp-edge-labels').value = S.opts.edgeLabels;
      $('#gp-aliases').value = S.opts.aliases;
      bindRail();
    }
    function bindRail() {
      const rail = $('#gp-rail');
      rail.onclick = e => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.view) return setView(b.dataset.view);
        if (b.dataset.clear) { const g = S.filters[b.dataset.clear]; g.inc.clear(); g.exc.clear(); return renderAll({ fit: true }); }
        if (b.dataset.facet) { toggleFacet(S.filters, b.dataset.facet, b.dataset.v, { mod: e.metaKey || e.ctrlKey, alt: e.altKey }); S.force.clear(); return renderAll({ fit: true }); }
        if (b.dataset.pick) pick(b.dataset.pick);
      };
      for (const chip of $$('[data-rel]', rail)) {
        chip.onmouseenter = () => canvas.highlightType(chip.dataset.rel);
        chip.onmouseleave = () => canvas.highlightType(null);
      }
      $('#gp-edge-labels').onchange = e => { S.opts.edgeLabels = e.target.value; local.set('graph.edgeLabels', S.opts.edgeLabels); renderAll(); };
      $('#gp-aliases').onchange = e => { S.opts.aliases = e.target.value; local.set('graph.aliases', S.opts.aliases); prepareAll(); renderAll(); };
      $('#gp-e1').onchange = e => { S.opts.e1 = e.target.checked; local.set('graph.e1', S.opts.e1); prepareAll(); renderAll(); };
      const q = $('#gp-q');
      q.oninput = () => searchResults();
      q.onkeydown = e => {
        const list = $$('#gp-results button');
        const cur = list.findIndex(x => x.classList.contains('active'));
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = list.length ? (cur + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length : -1; list.forEach((x, i) => x.classList.toggle('active', i === n)); }
        else if (e.key === 'Enter') { e.preventDefault(); const b = list[Math.max(0, cur)]; if (b) pick(b.dataset.pick); }
        else if (e.key === 'Escape') { e.preventDefault(); q.value = ''; $('#gp-results').hidden = true; q.blur(); }
      };
      q.onblur = () => setTimeout(() => { const r = $('#gp-results'); if (r) r.hidden = true; }, 150);
    }
    function searchResults() {
      const q = $('#gp-q').value.trim().toLowerCase();
      const box = $('#gp-results');
      if (!q) { box.hidden = true; return; }
      const hits = [];
      for (const n of S.g.nodes) {
        const al = S.g.aliasesOf.get(n.id) || [];
        const hay = [n.name, n.id, ...al].map(x => String(x).toLowerCase());
        const i = hay.findIndex(x => x.includes(q));
        if (i < 0) continue;
        hits.push({ n, score: (hay[i].startsWith(q) ? 0 : 1) + (i > 1 ? 0.5 : 0) - Math.min(0.4, (n.usage || 0) / 500), alias: i > 1 ? al[i - 2] : null });
      }
      hits.sort((a, b) => a.score - b.score || (a.n.name < b.n.name ? -1 : 1));
      box.innerHTML = hits.length ? hits.slice(0, 8).map((h, i) => `<button type="button" role="option" class="${i === 0 ? 'active' : ''}" data-pick="${esc(h.n.id)}"><i class="dot" style="background:${TYPE_COLORS[h.n.type] || '#8a99ad'}"></i><span>${esc(h.n.name)}${h.alias ? ` <small>${esc(t('別名：{names}', { names: h.alias }))}</small>` : ''}</span><small class="mono">${esc(h.n.id)}</small></button>`).join('') : `<p class="muted">${t('沒有相符的主體')}</p>`;
      box.hidden = false;
    }
    function pick(id) {
      $('#gp-q').value = '';
      $('#gp-results').hidden = true;
      if (S.view === 'focus') return setCenter(id);
      if (!S.r.visible.has(id)) { S.force.add(id); S.hidden.delete(id); toast(t('這個主體被篩選隱藏了，暫時顯示')); }
      S.sel = id;
      renderAll();
      setTimeout(() => canvas.flyTo(id), 20);
    }

    // ------------------------------------------------------------ 頂部路徑、工具列、提示
    function renderCrumbs() {
      const el = $('#gp-crumbs');
      const extra = S.hidden.size ? ` · <button type="button" class="text-btn" id="gp-unhide">${esc(t('已隱藏 {n} 個，全部顯示', { n: S.hidden.size }))}</button>` : '';
      if (S.view === 'overview') {
        el.innerHTML = `<b>${t('全景')}</b><span>${esc(t('按領域分區 · {n} 個主體 · {e} 條關係', { n: S.r.visible.size, e: S.r.edges.length }))}</span>${extra}`;
      } else {
        const trail = S.trail.map((x, i) => `<button type="button" class="text-btn" data-trail="${i}">${esc(S.byId.get(x.center)?.name || x.center)}</button><span class="sep">›</span>`).join('');
        el.innerHTML = `<button type="button" class="text-btn" data-go="overview">${t('全景')}</button><span class="sep">›</span>${trail}<b>${esc(S.byId.get(S.center)?.name || S.center)}</b><span>${esc(t('分欄 · 已展開 {x} 個 · {n} 個主體', { x: S.expand.size, n: S.cols.rows.length + 1 }))}</span><button type="button" class="text-btn" id="gp-back">← ${t('返回')} ${kbd('Backspace')}</button>${extra}`;
      }
      el.onclick = e => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.id === 'gp-unhide') { S.hidden.clear(); renderAll(); }
        else if (b.id === 'gp-back') back();
        else if (b.dataset.go === 'overview') setView('overview');
        else if (b.dataset.trail) { const i = Number(b.dataset.trail); const x = S.trail[i]; S.trail = S.trail.slice(0, i); S.center = x.center; S.expand = new Set(x.expand); S.sel = null; S.openGroups = new Set(); renderAll({ fit: true }); }
      };
    }
    function renderTools() {
      const focus = S.view === 'focus';
      $('#gp-tools').innerHTML = `${focus ? `<button type="button" class="button" id="gp-expand-all" title="${esc(t('展開第一欄的每個主體'))}">${t('展開全部一層')}</button>` : `<button type="button" class="button" id="gp-relayout" title="${esc(t('只按現在顯示的主體重新排，釘住的主體位置不變'))}">${t('重新排列')}</button>`}
        <button type="button" class="button" id="gp-fit" title="${esc(t('適應畫面'))}">⤢ ${t('適應')} ${kbd('f')}</button>
        <span class="gp-zoom"><button type="button" id="gp-zout" aria-label="${esc(t('縮小'))}">−</button><button type="button" id="gp-zoom" title="${esc(t('回到 100%'))}">${Math.round(S.k * 100)}%</button><button type="button" id="gp-zin" aria-label="${esc(t('放大'))}">+</button></span>
        <button type="button" class="button" id="gp-full" title="${esc(t('全螢幕'))}" aria-label="${esc(t('全螢幕'))}">⛶</button>`;
      $('#gp-fit').onclick = () => fitNow();
      $('#gp-zin').onclick = () => canvas.zoomBy(1.25);
      $('#gp-zout').onclick = () => canvas.zoomBy(0.8);
      $('#gp-zoom').onclick = () => canvas.zoomTo(1);
      $('#gp-full').onclick = () => { const el = $('#gp'); if (document.fullscreenElement) document.exitFullscreen?.(); else el.requestFullscreen?.(); };
      $('#gp-expand-all')?.addEventListener('click', () => { const first = S.cols.rows.filter(r => r.col === 1 && r.hidden); if (first.every(r => S.expand.has(r.id)) && first.length) first.forEach(r => S.expand.delete(r.id)); else first.forEach(r => S.expand.add(r.id)); renderAll({ refit: true }); });
      $('#gp-relayout')?.addEventListener('click', relayout);
    }
    function renderHint() {
      const el = $('#gp-hint');
      if (!el) return;
      el.innerHTML = S.view === 'focus' ? esc(t('點 +N 展開這個主體的其他鄰居 · 雙擊換中心 · 鄰居之間的關係懸停時才畫'))
        : S.k < 0.5 ? esc(t('領域鳥瞰：線的粗細 = 關係數 · 雙擊領域放大進去 · 點線只看這兩個領域'))
          : `${esc(t('懸停看關係 · 點選固定 · 雙擊以此為中心 · 拖曳主體可釘住'))} · ${kbd('?')} ${esc(t('快捷鍵'))}`;
    }
    function fitNow() {
      if (S.view === 'overview' && S.sel) {
        const nb = [S.sel, ...S.r.edges.filter(e => e.from === S.sel || e.to === S.sel).map(e => (e.from === S.sel ? e.to : e.from))];
        canvas.fit({ ids: nb });
      } else canvas.fit();
    }
    function relayout() {
      const vis = base.nodes.filter(n => S.r.visible.has(n.id));
      if (!vis.length) return;
      const fixed = new Map();
      for (const id of canvas.pinned) { if (!S.r.visible.has(id)) continue; const l = localOf(S.layout, id, S.layout.pos.get(id)); if (l) fixed.set(id, l); }
      const old = S.layout.pos;
      S.layout = computeLayout(vis, fixed);
      for (const [id, p] of old) if (!S.layout.pos.has(id)) S.layout.pos.set(id, p);
      saveCache();
      renderAll({ fit: true });
    }

    // ------------------------------------------------------------ 浮動卡片（設計 §6）
    const defs = new Map();
    function renderCard() {
      const el = $('#gp-card');
      const id = S.sel;
      const n = id && S.byId.get(id);
      // 鳥瞰時看不到主體，卡片先收起來（選取還在，放大回來會再出現）
      if (!n || (S.view === 'overview' && (S.k ?? 1) < 0.5)) { el.hidden = true; return; }
      const edges = S.view === 'focus' ? S.fg.edges : S.r.edges;
      const out = edges.filter(e => e.from === id), inc = edges.filter(e => e.to === id);
      const doms = new Set([...out.map(e => S.byId.get(e.to)?.domain), ...inc.map(e => S.byId.get(e.from)?.domain)].filter(d => d && d !== n.domain));
      const grp = (list, key, dir) => {
        const m = new Map();
        for (const e of list) { if (!m.has(e.type)) m.set(e.type, []); m.get(e.type).push(S.byId.get(e[key])); }
        return REL_ORDER.filter(x => m.has(x)).map(x => `<div class="gc-cg"><div class="gc-cgh"><i style="background:${REL_COLORS[x]}"></i>${esc(dir === 'out' ? `${tv(x, 'rel')} →` : `→ ${tv(x, 'rel')}`)}<em>${m.get(x).length}</em></div>${m.get(x).filter(Boolean).map(o => `<button type="button" class="gc-cn" data-to="${esc(o.id)}"><i style="background:${TYPE_COLORS[o.type] || '#8a99ad'}"></i><span>${esc(o.name)}</span><small class="mono">${esc(o.domain || '')}</small></button>`).join('')}</div>`).join('');
      };
      const al = S.g.aliasesOf.get(id);
      el.innerHTML = `<div class="gc-ctop">${tag(n.id)} ${vpill(n.type, 'blue')} ${n.level ? level(n.level) : ''}<button type="button" class="gc-cx" id="gp-card-close" aria-label="${esc(t('關閉'))}" title="Esc">✕</button></div>
        <h3>${esc(n.name)}</h3><p class="muted">${esc(t('{domain} · 斷言 {a} · 被問 {u} 次', { domain: domainLabel(n.domain), a: n.assertions ?? 0, u: n.usage || 0 }))}</p>
        <p class="gc-def" id="gp-def">${defs.has(id) ? esc(defs.get(id)) : ''}</p>
        ${al?.length ? `<p class="gc-al">${esc(t('別名：{names}', { names: al.join('、') }))}</p>` : ''}
        <div class="gc-csum"><span>${t('它指向')} <b>${out.length}</b></span><span>${t('指向它')} <b>${inc.length}</b></span><span>${esc(t('跨 {n} 個領域', { n: doms.size }))}</span></div>
        <div class="gc-clist">${out.length ? `<div class="gc-csub">${t('它指向')}</div>${grp(out, 'to', 'out')}` : ''}${inc.length ? `<div class="gc-csub">${t('指向它')}</div>${grp(inc, 'from', 'in')}` : ''}${!out.length && !inc.length ? `<p class="muted">${t('沒有顯示中的關係')}</p>` : ''}</div>
        <div class="gc-cact">${S.view === 'focus' && S.center === id ? '' : `<button type="button" class="button primary" id="gp-center">${t('以此為中心')} ${kbd('c')}</button>`}<a class="button" href="#subject/${esc(id)}">${t('打開主體')} ${kbd('Enter')}</a></div>`;
      el.hidden = false;
      el.onclick = e => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.id === 'gp-card-close') selectNode(null);
        else if (b.id === 'gp-center') setCenter(id);
        else if (b.dataset.to) { selectNode(b.dataset.to); canvas.flyTo(b.dataset.to); }
      };
      if (!defs.has(id)) {
        get(`/api/v1/subjects/${encodeURIComponent(id)}`).then(card => {
          const d = card.subject?.definition || card.alias?.guidance || '';
          defs.set(id, d);
          if (S.sel === id && $('#gp-def')) $('#gp-def').textContent = d;
        }).catch(() => defs.set(id, ''));
      }
    }

    // ------------------------------------------------------------ 操作
    function selectNode(id) {
      S.sel = id || null;
      canvas.inset = S.sel ? CARD_W + 16 : 0;
      canvas.select(S.sel);
      renderCard();
      renderRail();
      syncHash();
      if (S.sel && S.view === 'overview') {
        const nb = [S.sel, ...S.r.edges.filter(e => e.from === S.sel || e.to === S.sel).map(e => (e.from === S.sel ? e.to : e.from))];
        canvas.ensureVisible(nb, { right: CARD_W + 16 });
      } else if (S.sel) canvas.ensureVisible([S.sel], { right: CARD_W + 16 });
    }
    function setCenter(id) {
      if (!id || !S.byId.has(id)) return;
      if (S.view === 'focus' && S.center && S.center !== id) S.trail.push({ center: S.center, expand: [...S.expand] });
      if (S.view === 'focus' && S.center === id) return;
      S.center = id; S.view = 'focus'; S.expand = new Set(); S.openGroups = new Set(); S.sel = null;
      renderAll({ fit: true });
    }
    function setView(v) {
      if (v === S.view) return;
      if (v === 'focus') { const c = S.sel || S.center; if (!c) return toast(t('先選一個主體')); if (c !== S.center) { S.center = c; S.expand = new Set(); S.openGroups = new Set(); S.trail = []; } S.view = 'focus'; S.sel = null; }
      else { S.view = 'overview'; S.sel = S.sel || S.center; }
      renderAll({ fit: true });
    }
    function back() {
      if (S.view !== 'focus') return false;
      const x = S.trail.pop();
      if (x) { S.center = x.center; S.expand = new Set(x.expand); S.sel = null; S.openGroups = new Set(); renderAll({ fit: true }); }
      else setView('overview');
    }
    const move = dir => () => { if (!S.sel && S.view === 'focus') return selectNode(S.center); if (!S.sel) return false; const n = canvas.nearest(S.sel, dir); if (n) { selectNode(n); if (S.view === 'overview') canvas.ensureVisible([n], { right: CARD_W + 16 }); } };
    setPageKeys([
      { keys: '/', desc: t('在圖中找主體'), run: () => { $('#gp-q').focus(); $('#gp-q').select(); } },
      { keys: 'f', desc: t('適應畫面（有選中時適應選中和鄰居）'), run: () => fitNow() },
      { keys: '+,=', desc: t('放大'), run: () => canvas.zoomBy(1.25) },
      { keys: '-', desc: t('縮小'), run: () => canvas.zoomBy(0.8) },
      { keys: '0', desc: t('回到 100%'), run: () => canvas.zoomTo(1) },
      { keys: 'c', desc: t('以選中的主體為中心'), run: () => { if (!S.sel) return false; setCenter(S.sel); } },
      { keys: 'Enter', desc: t('打開選中的主體'), when: e => !e.target.closest?.('button, a, .gp-rail'), run: () => { if (!S.sel) return false; location.hash = `subject/${S.sel}`; } },
      { keys: 'e', desc: t('聚焦時展開或收起選中的主體'), run: () => { if (S.view !== 'focus' || !S.sel || S.sel === S.center) return false; if (S.expand.has(S.sel)) S.expand.delete(S.sel); else S.expand.add(S.sel); renderAll({ refit: true }); } },
      { keys: 'ArrowLeft', desc: t('選中時移到那個方向上最近的鄰居'), run: move('left') },
      { keys: 'ArrowRight', run: move('right') },
      { keys: 'ArrowUp', run: move('up') },
      { keys: 'ArrowDown', run: move('down') },
      { keys: 'h', desc: t('這次先隱藏選中的主體'), run: () => { if (!S.sel || S.sel === S.center) return false; S.hidden.add(S.sel); S.sel = null; renderAll(); } },
      { keys: 'Backspace', desc: t('回上一個中心或回到全景'), run: () => back() },
      { keys: 'Escape', desc: t('取消選擇，關閉卡片'), run: () => { if (!S.sel) return false; selectNode(null); } }
    ]);

    prepareAll();
    if (S.center && !S.byId.has(S.center)) { toast(t('找不到主體 {id}', { id: S.center })); S.center = null; S.view = 'overview'; }
    renderAll({ fit: true, animate: false });
    if (S.view === 'overview' && S.sel) setTimeout(() => selectNode(S.sel), 60);
  };
}
