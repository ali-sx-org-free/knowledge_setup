// 用例頁的原版風格（docs/design/usecase-style.md）：欄位卡、主路徑（步驟 / 時序圖）、分支依次往下排，2026-12-24 改版之前的樣子。
// 舊用例預設用它；新版在 usecase-view.js。兩邊的數據相同（GET /docs/{id} 的 usecase 或 POST /usecases/preview），這裡只負責顯示。
import { esc } from './core.js';
import { t, tv } from './i18n.js';
import { itemChip, docChip, stateBadge, versionPill, confirmedNote, markBadge, viaHtml, stepRows } from './usecases.js';

// 顯示方式和子用例的展開：和新版記在同一處，換風格時不用重選
const VIEW_KEY = 'usecase.view';
const EXPAND_KEY = 'usecase.expand';
const EXPANDS = ['none', 'one', 'all'];
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 隱私模式：不記住就好 */ } }
};
const BROKEN = ['missing', 'not_usecase', 'obsolete'];

// ------------------------------------------------------------------ 步驟
/** 一步；o：{ label 顯示編號, depth 第幾層子用例, stack 上層展開過的子用例, children 子用例的路徑, isOpen(key, depth) 子用例是否展開 }。 */
function stepHtml(s, key, o = {}) {
  const label = o.label ?? String(s.n);
  if (s.kind === 'include') return includeHtml(s, key, { ...o, label });
  return `<li class="uc-step${s.mark ? ` mark-${esc(s.mark)}` : ''}" id="uc-step-${esc(key)}-${esc(label)}"><span class="uc-n">${esc(label)}</span><div class="uc-body"><div class="uc-head">${s.system ? itemChip(s.system) : `<span class="badge red">${t('缺少執行系統')}</span>`}<span class="uc-text">${esc(s.text)}</span>${markBadge(s)}</div>${stepRows(s)}</div></li>`;
}
/** 包含步驟：卡片（子用例、版本和狀態、經過的系統、結果），展開時子用例的主路徑放進框裡，編號 2.1、2.2。 */
function includeHtml(s, key, { label, depth = 0, stack = [], children = {}, isOpen }) {
  const b = s.usecase;
  const incKey = `${key}:${label}`;
  const child = children[b.id];
  const cyc = stack.includes(b.id);
  const can = !!child && !cyc;
  const open = can && isOpen(incKey, depth + 1);
  const rows = [];
  const row = (k, html) => { if (html) rows.push(`<div class="uc-row"><span class="uc-k">${esc(k)}</span><span class="uc-v">${html}</span></div>`); };
  row(t('版本'), [versionPill(b), stateBadge(b), confirmedNote(b)].filter(Boolean).join(' '));
  if (b.systems?.length) row(t('系統'), b.systems.map(itemChip).join(''));
  if (b.result) row(t('結果'), esc(b.result));
  if (s.via) row(t('經'), viaHtml(s.via));
  for (const n of s.notes || []) row(t('說明'), esc(n));
  if (cyc) row(t('展開'), `<span class="uc-mark changed">${esc(t('〈循環：{id} 已在上層展開〉', { id: b.id }))}</span>`);
  const main = child?.paths.find(p => p.key === 'main');
  const cite = `〔${b.id}§${child?.sections?.main?.heading || t('主路徑')}·n${child?.version ? `·v${child.version}` : ''}〕`;
  const box = can ? `<div class="uc-inc-box"${open ? '' : ' hidden'}><div class="uc-inc-head"><span class="grow">${esc(t('{id} {v} 的主路徑 · {n} 步（編號 {label}.1、{label}.2 只用於顯示，引用寫{cite}）', { id: b.id, v: child.version ? `v${child.version}` : t('草稿'), n: main?.steps.length || 0, label, cite }))}</span><a class="text-btn" href="#doc/${esc(b.id)}">${t('打開子用例')}</a></div>
      <ol class="uc-steps">${(main?.steps || []).map(cs => stepHtml(cs, 'inc', { label: `${label}.${cs.n}`, depth: depth + 1, stack: [...stack, b.id], children, isOpen })).join('')}</ol>
      ${b.branchList?.length ? `<div class="uc-inc-foot">${esc(t('子用例的分支：'))}${b.branchList.map(x => `<span class="uc-mark ${x.untraced ? 'untraced' : 'ok'}">${esc(`${x.id || ''} ${x.name}`)}${x.untraced ? esc(t('〈未追蹤〉')) : ''}</span>`).join('')}<span>${t('在子用例裡看')}</span></div>` : ''}</div>` : '';
  const toggle = can ? `<button type="button" class="uc-toggle" data-uc-inc-toggle="${esc(incKey)}" data-depth="${depth + 1}" aria-expanded="${open}">${open ? t('收起 ▴') : t('展開 ▾')}</button>` : '';
  return `<li class="uc-step uc-inc${s.mark ? ` mark-${esc(s.mark)}` : ''}${b.state === 'unpublished' ? ' candidate' : ''}" id="uc-step-${esc(key)}-${esc(label)}"><span class="uc-n">${esc(label)}</span><div class="uc-body"><div class="uc-head"><span class="uc-inc-tag">⤵ ${esc(t('子用例'))}</span>${docChip(b)}<span class="uc-text">${esc(s.text)}</span>${markBadge(s)}${toggle}</div>${rows.join('')}${box}</div></li>`;
}
function branchesHtml(paths, o = {}) {
  const branches = paths.filter(p => p.key !== 'main');
  if (!branches.length) return '';
  return `<h2 class="uc-h">${t('分支')}</h2>${branches.map(b => `<section class="uc-branch"><h3>${esc(b.id || '')} ${esc(b.name)} <small class="muted">${esc(t('從第 {n} 步', { n: b.from ?? '?' }))}</small></h3><ol class="uc-steps">${b.steps.map(s => stepHtml(s, b.key, { ...o, label: s.kind === 'include' ? `${b.id || b.key}·${s.n}` : String(s.n) })).join('')}</ol></section>`).join('')}`;
}

// ------------------------------------------------------------------ 時序圖
const LANE = 190;
const BOX_W = 168;
/** 按顯示寬度折行：中文約 13px，英數約 7px；超過 lines 行加省略號。 */
function wrap(text, maxW = 120, lines = 2) {
  const out = [];
  let cur = '';
  let w = 0;
  let cut = false;
  for (const ch of String(text || '')) {
    const cw = /[\u0000-ÿ]/.test(ch) ? 7 : 13;
    if (w + cw > maxW) {
      out.push(cur);
      cur = '';
      w = 0;
      if (out.length === lines) { cut = true; break; }
    }
    cur += ch;
    w += cw;
  }
  if (!cut && cur) out.push(cur);
  if (cut) out[lines - 1] = `${out[lines - 1].slice(0, -1)}…`;
  return out;
}
const textW = s => [...String(s || '')].reduce((w, ch) => w + (/[\u0000-ÿ]/.test(ch) ? 7 : 12), 0);
/**
 * 主路徑和分支畫成時序圖：泳道是參與者和經過的系統，箭頭來自步驟的「經」。
 * 包含步驟畫成 UML 的 ref 框（§8.2）：收起時框跨過子用例經過的系統，展開時框裡是子用例的步驟（編號 2.1、2.2）。
 * 泳道按全部展開時第一次出現的順序排，展開、收起時不跳動。
 */
function sequenceSvg(view, fields, isOpen) {
  const lanes = [];
  const laneOf = id => { let i = lanes.findIndex(l => l.id === id); if (i < 0) { i = lanes.length; lanes.push({ id }); } return i; };
  const actor = fields.actor ? '@actor' : null;
  if (actor) lanes.push({ id: actor, name: wrap(fields.actor, 150, 1)[0], actor: true });
  const children = view.children || {};
  const named = new Map();
  const note = s => { if (s?.id) named.set(s.id, s); };
  const visit = (paths, stack) => {
    for (const p of paths) for (const s of p.steps) {
      if (s.via?.from) note(s.via.from);
      if (s.kind === 'include') {
        const c = children[s.usecase.id];
        if (c && !stack.includes(s.usecase.id)) visit(c.paths, [...stack, s.usecase.id]);
        for (const x of s.usecase.systems || []) { note(x); laneOf(x.id); }
      } else if (s.system) { note(s.system); laneOf(s.system.id); }
    }
    for (const p of paths) for (const s of p.steps) if (s.via?.from && !lanes.some(l => l.id === s.via.from.id)) laneOf(s.via.from.id);
  };
  visit(view.paths, []);
  for (const l of lanes) if (!l.actor) { const s = named.get(l.id); l.name = s?.name || l.id; }
  if (!lanes.length) return `<p class="muted">${t('還沒有步驟')}</p>`;
  const cx = i => 20 + i * LANE + LANE / 2;
  const parts = [];
  const frames = [];
  const tracks = [];
  const use = lane => { for (const tr of tracks) tr.add(lane); };
  let y = 84;
  const arrow = (from, to, label, cls) => {
    const x1 = cx(from);
    const x2 = cx(to);
    const dir = x2 > x1 ? 1 : -1;
    use(from); use(to);
    y += 12;
    parts.push(`<g class="seq-arrow ${cls}"><line x1="${x1}" y1="${y}" x2="${x2 - dir * 8}" y2="${y}"/><path d="M${x2},${y} l${-dir * 9},-5 v10 z"/>${label ? `<text x="${(x1 + x2) / 2}" y="${y - 7}" text-anchor="middle">${esc(wrap(label, Math.max(Math.abs(x2 - x1) - 10, 210), 1)[0] || '')}</text>` : ''}</g>`);
    y += 18;
  };
  const box = (lane, s, label, gotoKey, cls) => {
    const lines = wrap(s.text, BOX_W - 46 - Math.max(0, String(label).length - 3) * 6, 2);
    const h = 16 + lines.length * 15;
    const x = cx(lane) - BOX_W / 2;
    const r = String(label).length > 3 ? 13 : 10;
    use(lane);
    parts.push(`<g class="seq-box ${cls}${s.mark ? ` mark-${s.mark}` : ''}" data-goto="${esc(gotoKey)}" tabindex="0" role="button" aria-label="${esc(`${label} ${s.text}`)}"><rect x="${x}" y="${y}" width="${BOX_W}" height="${h}" rx="7"/><circle cx="${x + 17 + (r - 10)}" cy="${y + h / 2}" r="${r}"/><text class="seq-n" x="${x + 17 + (r - 10)}" y="${y + h / 2 + 4}" text-anchor="middle">${esc(label)}</text>${lines.map((l, i) => `<text x="${x + 34 + (r - 10) * 2}" y="${y + 20 + i * 15}">${esc(l)}</text>`).join('')}${s.mark ? `<title>${esc(s.mark === 'untraced' ? t('〈未追蹤〉') : t('〈推測〉'))}</title>` : ''}</g>`);
    y += h + 10;
  };
  const frame = (used, y1, y2, s, label, incKey, { collapsed, depth }) => {
    const ls = [...used];
    if (!ls.length) return;
    const lo = Math.min(...ls);
    const hi = Math.max(...ls);
    const b = s.usecase;
    const x1 = cx(lo) - BOX_W / 2 - 12 + depth * 3;
    const x2 = cx(hi) + BOX_W / 2 + 12 - depth * 3;
    const title = `${label} ⤵ ${t('子用例')}`;
    const tw = 14 + textW(title);
    const sub = `${b.id} ${b.state === 'unpublished' ? t('草稿') : b.version ? `v${b.version}` : ''} · ${collapsed ? t('點擊展開') : t('點擊收起')}`;
    const changed = b.state === 'changed' ? t('〈已變更〉') : BROKEN.includes(b.state) ? t('〈失效〉') : '';
    const cls = `${collapsed ? 'collapsed' : ''}${b.state === 'unpublished' || s.mark === 'untraced' ? ' untraced' : ''}`;
    const body = collapsed ? `<text class="fr-t" x="${(x1 + x2) / 2}" y="${y1 + 42}" text-anchor="middle">${esc(wrap(`${b.title || b.id}${b.steps !== undefined && b.steps !== null ? t('（{n} 步 · 分支 {b} 條）', { n: b.steps, b: b.branches ?? 0 }) : ''}`, Math.max(x2 - x1 - 20, 150), 1)[0] || '')}</text>` : '';
    frames.push({ depth, svg: `<g class="seq-frame ${cls}" data-uc-inc-toggle="${esc(incKey)}" data-depth="${depth + 1}" tabindex="0" role="button" aria-label="${esc(`${title} ${b.title || b.id}`)}"><rect class="fr" x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}" rx="4"/><path class="tab" d="M${x1},${y1} h${tw} v12 l-8,8 h${-(tw - 8)} z"/><text class="tab-t" x="${x1 + 6}" y="${y1 + 14}">${esc(title)}</text><text class="tab-s" x="${x1 + tw + 8}" y="${y1 + 14}">${esc(sub)}</text>${changed ? `<text class="changed" x="${x2 - 8}" y="${y1 + 14}" text-anchor="end">${esc(changed)}</text>` : ''}${body}</g>` });
  };
  // 一段步驟（主路徑、分支或展開的子用例）；返回最後一步所在的泳道
  const run = (steps, { key, prefix, prev, depth, stack, branches = [], branchKey }) => {
    steps.forEach((s, i) => {
      const label = prefix ? `${prefix}.${s.n}` : String(s.n);
      if (s.kind === 'include') prev = include(s, label, key, { prev, depth, stack, first: i === 0 && !prefix && depth === 0 });
      else {
        let lane;
        if (i === 0 && depth === 0 && !prefix && actor && s.system && key === 'main') { lane = laneOf(s.system.id); arrow(0, lane, fields.trigger || '', 'sync'); }
        else lane = viaArrow(s, prev);
        if (lane === null) return;
        box(lane, s, label, `${key}-${label}`, depth ? 'main inner' : 'main');
        prev = lane;
      }
      for (const b of branches.filter(x => x.from === s.n)) {
        const bl = prefix ? `${prefix}.${b.id}` : b.id || '?';
        let bp = prev;
        b.steps.forEach((bs, j) => {
          const lab = j ? `${bl}${bs.n}` : bl;
          if (bs.kind === 'include') { bp = include(bs, `${bl}·${bs.n}`, branchKey ? `${branchKey}` : b.key, { prev: bp, depth, stack }); return; }
          const blane = viaArrow(bs, bp);
          if (blane === null) return;
          box(blane, bs, lab, depth ? `inc-${lab}` : `${b.key}-${bs.n}`, 'branch');
          bp = blane;
        });
      }
    });
    return prev;
  };
  const include = (s, label, key, { prev, depth, stack, first }) => {
    const b = s.usecase;
    const c = children[b.id];
    const incKey = `${key}:${label}`;
    const open = !!c && !stack.includes(b.id) && isOpen(incKey, depth + 1);
    const sys = (b.systems || []).map(x => laneOf(x.id));
    if (first && actor && sys.length) arrow(0, sys[0], fields.trigger || '', 'sync');
    else if (s.via?.from && sys.length && laneOf(s.via.from.id) !== sys[0]) arrow(laneOf(s.via.from.id), sys[0], [s.via.type, s.via.through].filter(Boolean).join(' '), s.via.type === 'mq' ? 'async' : 'sync');
    const used = new Set(sys.length ? sys : prev !== null ? [prev] : [0]);
    tracks.push(used);
    const y1 = y;
    if (open) {
      y += 26;
      const main = c.paths.find(p => p.key === 'main');
      const last = run(main?.steps || [], { key: 'inc', prefix: label, prev, depth: depth + 1, stack: [...stack, b.id], branches: c.paths.filter(p => p.key !== 'main'), branchKey: 'inc' });
      y += 6;
      tracks.pop();
      frame(used, y1, y, s, label, incKey, { collapsed: false, depth });
      y += 12;
      return last ?? prev;
    }
    y += 58;
    tracks.pop();
    for (const tr of tracks) for (const l of used) tr.add(l);
    frame(used, y1, y, s, label, incKey, { collapsed: true, depth });
    y += 12;
    return sys.length ? sys[sys.length - 1] : prev;
  };
  const viaArrow = (s, prevLane) => {
    const to = s.system ? laneOf(s.system.id) : null;
    if (to === null) return to;
    const from = s.via?.from ? laneOf(s.via.from.id) : null;
    const label = s.via ? [s.via.type, s.via.through].filter(Boolean).join(' ') : '';
    const cls = s.mark === 'untraced' ? 'untraced' : s.via?.type === 'mq' ? 'async' : 'sync';
    if (from !== null && from !== to) arrow(from, to, label, cls);
    else if (s.via && prevLane !== null && prevLane !== to) arrow(prevLane, to, label, cls);
    return to;
  };
  const main = view.paths.find(p => p.key === 'main');
  const branches = view.paths.filter(p => p.key !== 'main');
  run(main?.steps || [], { key: 'main', prefix: '', prev: actor ? 0 : null, depth: 0, stack: [], branches });
  // 從不存在的步驟分出的分支，畫在最後
  for (const b of branches.filter(x => !main?.steps.some(s => s.n === x.from))) b.steps.forEach((bs, j) => { if (bs.kind === 'include') return; const bl = viaArrow(bs, null); if (bl !== null) box(bl, bs, j ? `${b.id}${bs.n}` : b.id || '?', `${b.key}-${bs.n}`, 'branch'); });
  const height = y + 16;
  const width = 40 + lanes.length * LANE;
  const heads = lanes.map((l, i) => `<g class="seq-lane${l.actor ? ' actor' : ''}"><line x1="${cx(i)}" y1="56" x2="${cx(i)}" y2="${height - 6}"/><rect x="${cx(i) - 82}" y="10" width="164" height="${l.actor ? 40 : 44}" rx="7"/><text class="seq-lane-name" x="${cx(i)}" y="${l.actor ? 35 : 30}" text-anchor="middle">${esc(wrap(l.name, 150, 1)[0] || '')}</text>${l.actor ? '' : `<text class="seq-lane-id" x="${cx(i)}" y="46" text-anchor="middle">${esc(l.id)}</text>`}</g>`).join('');
  const frameSvg = frames.sort((a, b) => a.depth - b.depth).map(f => f.svg).join('');
  const hasInc = Object.keys(children).length || view.paths.some(p => p.steps.some(s => s.kind === 'include'));
  return `<div class="seq-wrap"><svg class="seq" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(t('時序圖'))}">${heads}${frameSvg}${parts.join('')}</svg></div><div class="seq-legend"><span class="lg sync"></span>${t('同步調用')}<span class="lg async"></span>${t('消息（從步驟的「經」生成）')}<span class="lg untraced"></span>${t('未追蹤')}${hasInc ? `<span class="lg frame"></span>${t('子用例（ref 框，點擊展開或收起）')}` : ''}<span class="muted">${t('點擊編號跳到該步驟的代碼和讀寫')}</span></div>`;
}

// ------------------------------------------------------------------ 文檔頁
/** 正文拆成三段：主路徑之前、主路徑和分支（結構化顯示）、之後。返回 { before, after }。 */
export function splitClassicBody(body, view) {
  const skip = new Set([view.sections?.main?.heading, view.sections?.branches?.heading].filter(Boolean).map(x => x.toLowerCase()));
  const before = [];
  const after = [];
  let target = before;
  let skipping = false;
  let fence = null;
  for (const line of String(body || '').split('\n')) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (fence) { if (f && f[1] === fence) fence = null; if (!skipping) target.push(line); continue; }
    if (f) { fence = f[1]; if (!skipping) target.push(line); continue; }
    const h = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      skipping = skip.has(h[1].trim().toLowerCase());
      if (skipping) target = after;
    }
    if (!skipping) target.push(line);
  }
  return { before: before.join('\n'), after: after.join('\n') };
}

/** 文檔頁的正文：摘要、欄位卡、概述和前置條件、主路徑和分支（由 mountClassicView 填進 [data-ucc]）、其餘章節。 */
export function classicArticleHtml(d, renderMd) {
  const view = d.usecase;
  const f = d.fields || {};
  const { before, after } = splitClassicBody(d.body, view);
  const entry = f.entry ? `${t('入口')} · ${tv(f.entry)}` : t('入口');
  const cell = (label, html) => `<div><span>${esc(label)}</span><p>${html}</p></div>`;
  const facts = `<div class="uc-facts">${cell(t('參與者'), esc(f.actor || '—'))}${cell(entry, f.trigger ? `<code>${esc(f.trigger)}</code>` : '—')}${cell(t('uc|目標'), esc(f.goal || '—'))}${cell(t('結果'), esc(f.result || '—'))}</div>`;
  return `${d.summary ? `<p class="doc-summary">${esc(d.summary)}</p>` : ''}${facts}${renderMd(before)}<div data-ucc></div>${renderMd(after)}`;
}

/**
 * 主路徑和分支：步驟 / 時序圖切換、子用例展開。o：view、fields、id 文檔編號、mode 初始的顯示方式；state 重畫時沿用的狀態（編輯器）。
 * 返回 { state, destroy }，和 mountUsecaseView 一樣。
 */
export function mountClassicView(root, o) {
  const { view, fields = {} } = o;
  const s = o.state || {};
  s.mode ||= o.mode || (store.get(VIEW_KEY) === 'sequence' ? 'sequence' : 'steps');
  s.expand ||= EXPANDS.includes(store.get(EXPAND_KEY)) ? store.get(EXPAND_KEY) : 'one';
  s.open ||= new Map(); // 單獨點開或收起的子用例
  const isOpen = (key, depth) => (s.open.has(key) ? s.open.get(key) : s.expand === 'all' || (s.expand === 'one' && depth <= 1));
  const main = view.paths.find(p => p.key === 'main');
  const hasInc = view.paths.some(p => p.steps.some(x => x.kind === 'include'));
  const head = k => view.sections?.[k]?.heading;
  const anchor = h => (h ? `<span class="uc-anchor" id="sec-${esc(h)}"></span>` : '');
  const seg = (attr, list, cur, label, cls = '') => `<div class="segmented${cls}" role="group" aria-label="${esc(label)}">${list.map(([k, l]) => `<button type="button" ${attr}="${k}" class="${k === cur ? 'active' : ''}" aria-pressed="${k === cur}">${esc(l)}</button>`).join('')}</div>`;

  function draw() {
    const opt = { depth: 0, stack: [o.id], children: view.children || {}, isOpen };
    const list = main?.steps.length ? `<ol class="uc-steps">${main.steps.map(x => stepHtml(x, 'main', opt)).join('')}</ol>` : `<p class="notice warn">${esc(t('主路徑還沒有步驟。'))}</p>`;
    const cut = view.truncated ? `<p class="muted small">${esc(t('子用例太多：展開到 200 步為止，其餘只給摘要，打開子用例看。'))}</p>` : '';
    root.innerHTML = `<div class="uc-main-head"><h2 class="uc-h">${anchor(head('main'))}${esc(head('main') || t('主路徑'))}</h2>${hasInc ? seg('data-uc-expand', [['none', t('全部收起')], ['one', t('展開一層')], ['all', t('全部展開')]], s.expand, t('子用例'), ' uc-expand-ctl') : ''}${seg('data-uc-view', [['steps', t('uc|步驟')], ['sequence', t('時序圖')]], s.mode, t('顯示方式'))}</div>
      ${s.mode === 'steps' ? list : sequenceSvg(view, fields, isOpen)}${anchor(head('branches'))}${branchesHtml(view.paths, opt)}${cut}`;
  }
  /** 重畫以後焦點留在剛才的按鈕上，鍵盤操作不用從頭 Tab。 */
  const redraw = attr => {
    draw();
    if (attr) [...root.querySelectorAll(`[${attr[0]}]`)].find(x => x.getAttribute(attr[0]) === attr[1])?.focus({ preventScroll: true });
  };

  const click = e => {
    const hit = a => { const el = e.target.closest(`[${a}]`); return el && root.contains(el) ? el.getAttribute(a) : null; };
    const mode = hit('data-uc-view');
    if (mode) { s.mode = mode; store.set(VIEW_KEY, mode); return redraw(['data-uc-view', mode]); }
    const expand = hit('data-uc-expand');
    if (expand) { s.expand = expand; s.open.clear(); store.set(EXPAND_KEY, expand); return redraw(['data-uc-expand', expand]); }
    const key = hit('data-uc-inc-toggle');
    if (key) { s.open.set(key, !isOpen(key, Number(e.target.closest('[data-uc-inc-toggle]').dataset.depth) || 1)); return redraw(['data-uc-inc-toggle', key]); }
    // 時序圖的編號：跳到這一步的代碼和讀寫（只這一次換成步驟，不改記住的顯示方式）
    const to = hit('data-goto');
    if (!to) return null;
    s.mode = 'steps';
    draw();
    const el = document.getElementById(`uc-step-${to}`);
    if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1500); }
    return null;
  };
  const key = e => {
    const el = e.target.closest('[data-goto], .seq-frame[data-uc-inc-toggle]');
    if ((e.key === 'Enter' || e.key === ' ') && el) { e.preventDefault(); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
  };
  root.addEventListener('click', click);
  root.addEventListener('keydown', key);
  draw();
  return { state: s, destroy: () => { root.removeEventListener('click', click); root.removeEventListener('keydown', key); } };
}
