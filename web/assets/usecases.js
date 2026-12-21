// 用例（代碼知識，docs/design/code-knowledge-usecases.md §15）：文檔頁的步驟與時序圖、可信度、經過的主體、用例卡，
// 發布時沉澱、編輯器的步驟工具與路徑解析、主體頁的「經過它的用例」、代碼反查頁、規則參數的代碼倉庫。
// 路徑由服務端解析（GET /docs/{id} 的 usecase、POST /usecases/preview），這裡只負責顯示。
import { $, $$, esc, setHeading, toast, modal, closeModal, showError, copy, api, get, post, panel, table, field, input, select, textarea, pill, level, fmtTime } from './core.js';
import { t, tk, tv } from './i18n.js';

let ctx = null;
const enc = encodeURIComponent;
const me = () => ctx?.me() || null;
const canWrite = () => { const m = me(); return !!m && (m.isAdmin || m.role === 'contributor' || m.role === 'owner'); };
const content = () => $('#content');
const setActions = html => ($('#page-actions').innerHTML = html);
const day = iso => (iso ? String(iso).slice(0, 10) : '—');

export const isUsecaseTpl = tpl => tpl?.kind === 'usecase';
const ROLE_TEXT = { system: tk('執行'), caller: tk('調用方'), reads: tk('讀'), writes: tk('寫'), rules: tk('規則'), process: tk('所屬流程'), code: tk('代碼'), via: tk('經'), config: tk('配置'), entry: tk('入口') };
const MARK_TEXT = { untraced: tk('〈未追蹤〉'), guess: tk('〈推測〉') };
// 入口種類（模板的選項值）：介面按值翻譯
const ENTRY_KINDS = [tk('接口'), tk('頁面'), tk('定時任務'), tk('消息'), tk('子流程')];

// ------------------------------------------------------------------ 小部件
const hrefOf = id => (id.startsWith('S-') ? `#subject/${id}` : id.startsWith('O-') ? `#object/${id}` : id.startsWith('DOC-') ? `#doc/${id}` : `#item/${id}`);
/** 主體、客體、斷言的引用片：ID + 名稱 + 層級。 */
export function itemChip(x) {
  if (!x) return '';
  if (!x.id) return `<code class="uc-loc" title="${esc(x.locator)}">${esc(x.locator)}</code>`;
  return `<a class="ref ref-${x.missing ? 'missing' : 'ok'}" href="${hrefOf(x.id)}" title="${esc(x.id)}"><span class="ref-id">${esc(x.id)}</span>${esc(x.name || '')}${x.level ? `<span class="ref-level lvl-${esc(x.level)}">${esc(x.level)}</span>` : ''}</a>`;
}
/** 代碼引用片：倉庫 + 符號，有網頁鏈接時可點，升格的客體帶編號，另有反查入口。 */
export function codeChip(c, { links = true } = {}) {
  const name = c.symbol || (c.path ? c.path.split('/').pop() : '') || c.locator;
  const inner = `<span class="uc-code-icon" aria-hidden="true">&lt;/&gt;</span><span class="uc-code-repo">${esc(c.repo || c.scheme || '')}</span><span class="uc-code-sym">${esc(name)}</span>`;
  const main = c.url && links ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer" class="uc-code-main">${inner}</a>` : `<span class="uc-code-main">${inner}</span>`;
  const warn = c.error ? ` title="${esc(c.error)}"` : !c.registered ? ` title="${esc(t('倉庫 {repo} 沒有登記', { repo: c.repo }))}"` : ` title="${esc(c.locator)}"`;
  return `<span class="uc-code${c.error || !c.registered ? ' bad' : ''}"${warn}>${main}${c.object ? (links ? `<a class="uc-code-obj" href="#object/${esc(c.object.id)}" title="${esc(t('已登記為客體：{name}', { name: c.object.name }))}">${esc(c.object.id)}</a>` : `<span class="uc-code-obj">${esc(c.object.id)}</span>`) : ''}${links ? `<a class="uc-code-find" href="#code?locator=${enc(c.locator)}" title="${esc(t('反查：哪些用例經過這段代碼'))}" aria-label="${esc(t('反查'))}">⌕</a>` : ''}</span>`;
}
const markBadge = s => (s.mark ? `<span class="uc-mark ${esc(s.mark)}" title="${esc(s.markNote || '')}">${esc(s.mark === 'untraced' ? t('〈未追蹤〉') : t('〈推測〉'))}${s.markNote ? `<small>${esc(s.markNote)}</small>` : ''}</span>` : '');
function viaHtml(v) {
  const from = v.from ? `${esc(v.from.name || v.from.id)} → ` : '';
  return `<span class="uc-via">${from}${v.type ? `<b>${esc(v.type)}</b> ` : ''}<span class="mono">${esc(v.through || '')}</span>${v.throughRef ? ` ${itemChip(v.throughRef)}` : ''}</span>`;
}

// ------------------------------------------------------------------ 嵌套：子用例（docs/design/usecase-nesting.md §8）
const BROKEN = ['missing', 'not_usecase', 'obsolete'];
/** 子用例的引用片：候選是虛線，失效是紅色。 */
export function docChip(b) {
  if (!b) return '';
  const cls = BROKEN.includes(b.state) ? ' ref-missing' : b.state === 'unpublished' ? ' ref-draft' : '';
  return `<a class="ref ref-doc${cls}" href="#doc/${esc(b.id)}" title="${esc(b.id)}"><span class="ref-id">${esc(b.id)}</span>${esc(b.title || '')}</a>`;
}
/** 確認人：智能體確認的寫明。 */
const confirmer = by => (!by ? '—' : by.kind === 'agent' ? t('智能體 {name}', { name: by.name || by.id }) : by.name || by.id);
/** 一條包含的狀態（§6.3）。 */
export function stateBadge(b) {
  switch (b?.state) {
    case 'followed': return `<span class="uc-mark ok">${esc(t('v{from} → v{to} 小修，已跟隨', { from: b.recorded?.version ?? '—', to: b.version }))}</span>`;
    case 'changed': return `<span class="uc-mark changed">${esc(b.recorded?.version ? t('〈子用例已變更：本用例按 v{v} 審閱〉', { v: b.recorded.version }) : t('〈子用例已變更：本用例發布時它還是候選〉'))}</span>`;
    case 'unrecorded': return `<span class="muted small">${esc(t('發布本用例時記下審閱的版本'))}</span>`;
    case 'unpublished': return `<span class="uc-mark untraced">${esc(t('〈候選：還沒有發布〉'))}</span>`;
    case 'obsolete': return `<span class="uc-mark changed">${esc(b.replacedBy ? t('〈已廢止，替代者是 {id}〉', { id: b.replacedBy }) : t('〈已廢止〉'))}</span>`;
    case 'missing': return `<span class="badge red">${esc(t('不存在'))}</span>`;
    case 'not_usecase': return `<span class="badge red">${esc(t('不是用例'))}</span>`;
    case 'cycle': return `<span class="badge red">${esc(t('〈循環〉'))}</span>`;
    default: return '';
  }
}
const versionPill = b => (b.state === 'unpublished' ? pill(t('草稿 · 候選'), 'amber') : b.version ? pill(t('已發布 v{v}', { v: b.version }), b.state === 'obsolete' ? 'red' : 'green') : '');
const confirmedNote = b => (b.recorded?.confirmedBy && b.state === 'ok' ? `<span class="muted small">${esc(t('{who} 於 {date} 確認仍適用', { who: confirmer(b.recorded.confirmedBy), date: day(b.recorded.confirmedAt) }))}</span>` : '');

/** 展開狀態：none 全部收起、one 展開一層、all 全部展開；點單個子用例時另記。文檔頁預設展開一層（§8.1）。 */
const EXPAND_KEY = 'usecase.expand';
const expandMode = () => (['none', 'one', 'all'].includes(localStorage.getItem(EXPAND_KEY)) ? localStorage.getItem(EXPAND_KEY) : 'one');
let openOverrides = new Map();
const isOpen = (key, depth) => (openOverrides.has(key) ? openOverrides.get(key) : expandMode() === 'all' ? true : expandMode() === 'one' ? depth <= 1 : false);

/** 一步的詳情：經、代碼、讀、寫、規則、配置、說明（聯審組件 uc-review.js 也用）。 */
export function stepRows(s) {
  const rows = [];
  const row = (label, html) => { if (html) rows.push(`<div class="uc-row"><span class="uc-k">${esc(t(label))}</span><span class="uc-v">${html}</span></div>`); };
  if (s.via) row(tk('經'), viaHtml(s.via));
  if (s.code.length) row(tk('代碼'), s.code.map(codeChip).join(''));
  if (s.reads.length) row(tk('讀'), s.reads.map(itemChip).join(''));
  if (s.writes.length) row(tk('寫'), s.writes.map(itemChip).join(''));
  if (s.rules.length) row(tk('規則'), s.rules.map(itemChip).join(''));
  if (s.config.length) row(tk('配置'), s.config.map(itemChip).join(''));
  for (const n of s.notes || []) row(tk('說明'), esc(n));
  return rows.join('');
}
/** 一步；o：{ label 顯示編號, depth 第幾層子用例, stack 上層展開過的子用例, children 子用例的路徑 }。 */
function stepHtml(s, key, o = {}) {
  const label = o.label ?? String(s.n);
  if (s.kind === 'include') return includeHtml(s, key, { ...o, label });
  return `<li class="uc-step${s.mark ? ` mark-${esc(s.mark)}` : ''}" id="uc-step-${esc(key)}-${esc(label)}"><span class="uc-n">${esc(label)}</span><div class="uc-body"><div class="uc-head">${s.system ? itemChip(s.system) : `<span class="badge red">${t('缺少執行系統')}</span>`}<span class="uc-text">${esc(s.text)}</span>${markBadge(s)}</div>${stepRows(s)}</div></li>`;
}
/** 包含步驟：卡片（子用例、版本和狀態、經過的系統、結果），展開時子用例的主路徑放進框裡，編號 2.1、2.2。 */
function includeHtml(s, key, { label, depth = 0, stack = [], children = {} }) {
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
      <ol class="uc-steps">${(main?.steps || []).map(cs => stepHtml(cs, 'inc', { label: `${label}.${cs.n}`, depth: depth + 1, stack: [...stack, b.id], children })).join('')}</ol>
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
export function sequenceSvg(view, fields = {}) {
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
export function splitUsecaseBody(body, view) {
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

const hasIncludes = view => view.paths.some(p => p.steps.some(s => s.kind === 'include'));
/** 步驟 / 時序圖兩種顯示的內容（展開、收起子用例時重畫）。 */
function ucViewInner(d) {
  const view = d.usecase;
  const f = d.fields || {};
  const main = view.paths.find(p => p.key === 'main');
  const o = { depth: 0, stack: [d.id], children: view.children || {} };
  const steps = main?.steps.length ? `<ol class="uc-steps">${main.steps.map(s => stepHtml(s, 'main', o)).join('')}</ol>` : `<p class="notice warn">${t('主路徑還沒有步驟。')}</p>`;
  const truncated = view.truncated ? `<p class="muted small">${esc(t('子用例太多：展開到 200 步為止，其餘只給摘要，打開子用例看。'))}</p>` : '';
  return `<div class="uc-steps-view">${steps}${branchesHtml(view.paths, o)}${truncated}</div><div class="uc-seq-view">${sequenceSvg(view, f)}${branchesHtml(view.paths, o)}</div>`;
}

/** 文檔頁的用例部分：欄位卡、主路徑（步驟 / 時序圖）、分支。renderMd 把 Markdown 渲染成 HTML（沿用文檔頁的引用解析）。 */
export function usecaseArticleHtml(d, renderMd) {
  const view = d.usecase;
  const f = d.fields || {};
  openOverrides = new Map();
  const { before, after } = splitUsecaseBody(d.body, view);
  const mode = localStorage.getItem('usecase.view') === 'sequence' ? 'sequence' : 'steps';
  const entry = f.entry ? `${t('入口')} · ${tv(f.entry)}` : t('入口');
  const facts = `<div class="uc-facts"><div><span>${t('參與者')}</span><p>${esc(f.actor || '—')}</p></div><div><span>${esc(entry)}</span><p>${f.trigger ? `<code>${esc(f.trigger)}</code>` : '—'}</p></div><div><span>${t('目標')}</span><p>${esc(f.goal || '—')}</p></div><div><span>${t('結果')}</span><p>${esc(f.result || '—')}</p></div></div>`;
  const ex = expandMode();
  const expandCtl = hasIncludes(view) ? `<div class="segmented uc-expand-ctl" role="group" aria-label="${esc(t('子用例'))}">${[['none', t('全部收起')], ['one', t('展開一層')], ['all', t('全部展開')]].map(([k, l]) => `<button type="button" data-uc-expand="${k}" class="${ex === k ? 'active' : ''}">${l}</button>`).join('')}</div>` : '';
  const mainHead = `<div class="uc-main-head"><h2 class="uc-h">${esc(view.sections?.main?.heading || t('主路徑'))}</h2>${expandCtl}<div class="segmented" role="group" aria-label="${esc(t('顯示方式'))}"><button type="button" data-uc-view="steps" class="${mode === 'steps' ? 'active' : ''}">${t('步驟')}</button><button type="button" data-uc-view="sequence" class="${mode === 'sequence' ? 'active' : ''}">${t('時序圖')}</button></div></div>`;
  return `${facts}${renderMd(before)}${mainHead}<div class="uc-view" data-mode="${mode}">${ucViewInner(d)}</div>${renderMd(after)}`;
}

/** 子用例從審閱時的版本到當前版本的差異（沒有記下版本時看最新一版的改動）。 */
const diffHref = x => `#doc/${esc(x.id)}?diff=${esc(x.version)}${x.recorded?.version ? `&from=${esc(x.recorded.version)}` : ''}`;

/** 文檔頁頂部：〈子用例已變更〉時提醒，給看差異、確認仍適用、修訂本用例（§8.1）。 */
export function usecaseNotes(d, { canEdit = false } = {}) {
  const view = d.usecase;
  if (!view || !d.version || d.side === 'draft') return '';
  const changed = (view.includes || []).filter(x => x.state === 'changed');
  const broken = (view.includes || []).filter(x => BROKEN.includes(x.state));
  const out = [];
  if (changed.length) {
    const seen = new Set();
    const list = changed.filter(x => !seen.has(x.id) && seen.add(x.id)).map(x => (x.recorded?.version ? t('第 {at} 步包含的《{title}》{id} 已從 v{from} 變到 v{to}（{why}），本用例按 v{from} 審閱', { at: x.n, title: x.title || x.id, id: x.id, from: x.recorded.version, to: x.version, why: x.contractChanged ? t('入口或結果變了') : t('重大修訂') }) : t('第 {at} 步包含的《{title}》{id} 已經發布（v{to}），本用例發布時它還是候選', { at: x.n, title: x.title || x.id, id: x.id, to: x.version })));
    out.push(`<div class="notice inc"><span class="grow"><b>${esc(t('子用例已變更：'))}</b>${esc(list.join(t('；')))}${esc(t('。頁面已顯示子用例的當前版本，請確認本用例對它的假設仍然成立。'))}</span>${[...seen].map(id => `<a class="button" href="${diffHref(changed.find(x => x.id === id))}">${esc(t('看 {id} 的差異', { id }))}</a>`).join('')}${canEdit ? `<button type="button" class="button" data-uc-confirm="1">${t('確認仍適用')}</button><a class="button primary" href="#doc-edit/${esc(d.id)}">${t('修訂本用例')}</a>` : ''}</div>`);
  }
  if (broken.length) out.push(`<div class="notice warn">${esc(t('包含的子用例已失效：{list}。修訂本用例，換成替代者或改寫這一步。', { list: broken.map(x => `${x.id}${x.replacedBy ? ` → ${x.replacedBy}` : ''}`).join(t('、')) }))}</div>`);
  return out.join('');
}

/** 文檔頁右欄：可信度。 */
export function trustPanel(d) {
  const st = d.usecase.stats;
  const view = d.usecase;
  const pubBy = d.change?.publishedBy;
  const version = d.version ? `${pill(t('已發布 v{v}', { v: d.version }), 'green')} ${esc(pubBy?.name || pubBy?.id || '')} ${esc(day(d.change?.publishedAt))}` : pill(tv(d.status), 'amber');
  const marks = [st.untraced ? `<span class="uc-mark untraced">${esc(t('〈未追蹤 {n}〉', { n: st.untraced }))}</span>` : '', st.guess ? `<span class="uc-mark guess">${esc(t('〈推測 {n}〉', { n: st.guess }))}</span>` : ''].join(' ') || `<span class="muted">${t('無')}</span>`;
  const kids = new Map((view.includes || []).map(x => [x.id, x]));
  const kidStates = [...kids.values()];
  const changed = kidStates.filter(x => x.state === 'changed').length;
  const unpub = kidStates.filter(x => x.state === 'unpublished').length;
  const parents = view.includedBy || [];
  const pending = parents.filter(x => x.state === 'changed').length;
  const rows = [
    [t('版本'), version],
    [t('路徑'), esc(st.includes ? t('主路徑 {n} 步，其中 {i} 步是子用例（展開後 {e} 步）；分支 {b} 條', { n: st.steps, i: (view.paths.find(p => p.key === 'main')?.steps || []).filter(s => s.kind === 'include').length, e: st.expandedSteps, b: st.branches }) : t('主路徑 {n} 步，分支 {b} 條', { n: st.steps, b: st.branches }))],
    ...(kids.size ? [[t('子用例'), `${esc(t('{n} 個', { n: kids.size }))}${changed ? ` <span class="uc-mark changed">${esc(t('已變更 {n}', { n: changed }))}</span>` : ''}${unpub ? ` <span class="uc-mark untraced">${esc(t('未發布 {n}', { n: unpub }))}</span>` : ''}`]] : []),
    ...(parents.length ? [[t('被包含'), esc(pending ? t('{n} 個用例（{p} 個待複核）', { n: parents.length, p: pending }) : t('{n} 個用例', { n: parents.length }))]] : []),
    [t('步驟標記'), marks],
    [t('代碼引用'), `${esc(t('{n} 個，其中 {r} 個已登記為客體', { n: st.codeRefs, r: st.registered }))}${st.codeRefs ? `<span class="cell-sub">${esc(t('{n} 個也出現在其他用例', { n: st.reused }))}</span>` : ''}${kids.size ? `<span class="cell-sub">${esc(t('子用例裡的代碼引用在子用例裡算，不重複計算'))}</span>` : ''}`],
    ...(d.review ? [[t('下次複審'), esc(`${day(d.review.nextAt)}${d.review.everyDays ? t('（每 {n} 天）', { n: d.review.everyDays }) : ''}`)]] : [])
  ];
  return panel(t('可信度'), `<div class="panel-body"><dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl></div>`, `<button type="button" class="text-btn" data-uc-card="1">${t('用例卡')}</button>`);
}

/** 文檔頁右欄：用例層級（上層、本用例、下層），只在有包含關係時出現（§8.1、§8.3）。 */
export function hierarchyPanel(d) {
  const view = d.usecase;
  const up = view.includedBy || [];
  const indirect = view.indirectParents || [];
  const seen = new Set();
  const down = (view.includes || []).filter(x => !seen.has(`${x.id}|${x.at}`) && seen.add(`${x.id}|${x.at}`));
  if (!up.length && !down.length && !indirect.length) return '';
  const upState = x => (x.state === 'changed' ? `<span class="uc-mark changed">${esc(t('待複核'))}</span>` : x.state === 'ok' && x.recorded?.confirmedBy ? `<span class="uc-mark ok">${esc(t('已確認'))}</span>` : x.state === 'followed' ? `<span class="uc-mark ok">${esc(t('已跟隨'))}</span>` : '');
  const atOf = x => (Array.isArray(x.at) ? x.at : [x.at]).filter(Boolean).join(t('、'));
  const upRows = up.map(x => `<div class="uc-tree-row">${docChip({ id: x.id, title: x.title, state: 'ok' })}</div><div class="uc-tree-row indent"><small>${esc(atOf(x))}${x.recorded ? ` · ${esc(x.recorded.version ? t('按 v{v} 審閱', { v: x.recorded.version }) : t('按候選審閱'))}` : ''}</small>${upState(x)}</div>`).join('');
  const indRows = indirect.map(x => `<div class="uc-tree-row">${docChip({ id: x.id, title: x.title, state: 'ok' })}<small>${esc(t('經 {chain}', { chain: x.through.join(' → ') || '—' }))}</small></div>`).join('');
  const downRows = down.map(x => `<div class="uc-tree-row"><span class="at">${esc(x.path === 'main' ? x.n : `${x.branch}·${x.n}`)}</span>${docChip(x)}${x.state === 'unpublished' ? pill(t('草稿'), 'amber') : stateBadge(x)}</div>`).join('');
  const c = view.chain || { levels: 1, above: 0, below: 0 };
  const body = `<div class="panel-body uc-tree">
    ${up.length ? `<div class="uc-tree-h">${esc(t('上層：包含本用例的（{n}）', { n: up.length }))}</div>${upRows}` : ''}
    ${indirect.length ? `<div class="uc-tree-h">${esc(t('間接包含的'))}</div>${indRows}` : ''}
    <div class="uc-tree-me"><span class="ref-id">${esc(d.id)}</span>${esc(t('本用例'))}</div>
    ${down.length ? `<div class="uc-tree-h">${esc(t('下層：本用例包含的（{n}）', { n: down.length }))}</div>${downRows}` : `<div class="uc-tree-h">${esc(t('本用例不包含其他用例'))}</div>`}
    <p class="muted small" style="margin:10px 0 0">${esc(t('包含鏈：上 {a} 層、下 {b} 層，共 {n} 層（超過 3 層提醒，超過 5 層不能發布）', { a: c.above, b: c.below, n: c.levels }))}</p></div>`;
  return panel(up.length && !down.length ? t('被包含（{n}）', { n: up.length }) : t('用例層級'), body, `<button type="button" class="text-btn" data-uc-tree="1">${t('影響範圍')}</button>`);
}

/** 文檔頁右欄：經過的主體（按角色分組）；子用例經過的另列一組，不寫進本文檔的關聯。 */
export function pathSubjectsPanel(d) {
  const groups = { system: new Map(), io: new Map(), rules: new Map(), nested: new Map() };
  const add = (g, x) => { if (x?.id && x.ref !== 'object' && !x.locator) groups[g].set(x.id, x); };
  for (const p of d.usecase.paths) for (const s of p.steps) {
    if (s.kind === 'include') { if (s.via?.from) add('system', s.via.from); continue; }
    add('system', s.system);
    if (s.via?.from) add('system', s.via.from);
    for (const x of [...s.reads, ...s.writes]) if (x.id?.startsWith('S-')) add('io', x);
    for (const x of s.rules) if (x.id?.startsWith('S-')) add('rules', x);
  }
  // 經子用例：展開數據裡子用例路徑上的主體（去掉本用例自己已有的）
  for (const c of Object.values(d.usecase.children || {})) for (const p of c.paths) for (const s of p.steps) {
    if (s.kind === 'include') continue;
    for (const x of [s.system, s.via?.from, ...s.reads, ...s.writes, ...s.rules]) if (x?.id?.startsWith('S-') && !groups.system.has(x.id) && !groups.io.has(x.id) && !groups.rules.has(x.id)) add('nested', x);
  }
  const process = d.fields?.process ? (d.subjectInfo || []).find(x => x.id === d.fields.process) || { id: d.fields.process } : null;
  const own = new Set([...groups.system.keys(), ...groups.io.keys(), ...groups.rules.keys(), ...(process ? [process.id] : [])]).size;
  const nested = groups.nested.size;
  const block = (label, list, cls = '') => (list.length ? `<h3>${esc(label)}</h3><div class="chip-col ${cls}">${list.map(itemChip).join('')}</div>` : '');
  return panel(nested ? t('經過的主體（{n} + {m}）', { n: own, m: nested }) : t('經過的主體（{n}）', { n: own }), `<div class="panel-body doc-links">${block(t('執行系統'), [...groups.system.values()])}${block(t('讀寫'), [...groups.io.values()])}${block(t('規則'), [...groups.rules.values()])}${process ? block(t('所屬流程'), [process]) : ''}${block(t('經子用例（不寫進本文檔的關聯）'), [...groups.nested.values()], 'muted-chips')}${own || nested ? '' : `<p class="muted">—</p>`}</div>`, `<small class="muted">${t('保存時從路徑收集')}</small>`);
}

/** 文檔頁綁定：步驟 / 時序圖切換，點時序圖的框跳到步驟，用例卡，展開和收起子用例，確認仍適用，影響範圍。 */
export function bindUsecaseArticle(root, d, { reload = null } = {}) {
  const redraw = () => {
    const v = $('.uc-view', root);
    if (v) v.innerHTML = ucViewInner(d);
  };
  root.addEventListener('click', e => {
    const v = e.target.closest('[data-uc-view]');
    if (v) {
      localStorage.setItem('usecase.view', v.dataset.ucView);
      $('.uc-view', root).dataset.mode = v.dataset.ucView;
      $$('[data-uc-view]', root).forEach(x => x.classList.toggle('active', x === v));
      return;
    }
    const ex = e.target.closest('[data-uc-expand]');
    if (ex) {
      localStorage.setItem(EXPAND_KEY, ex.dataset.ucExpand);
      openOverrides = new Map();
      $$('[data-uc-expand]', root).forEach(x => x.classList.toggle('active', x === ex));
      return redraw();
    }
    const tg = e.target.closest('[data-uc-inc-toggle]');
    if (tg) {
      const key = tg.dataset.ucIncToggle;
      openOverrides.set(key, !isOpen(key, Number(tg.dataset.depth) || 1));
      return redraw();
    }
    const g = e.target.closest('[data-goto]');
    if (g) {
      $('.uc-view', root).dataset.mode = 'steps';
      $$('[data-uc-view]', root).forEach(x => x.classList.toggle('active', x.dataset.ucView === 'steps'));
      const el = document.getElementById(`uc-step-${g.dataset.goto}`);
      if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1500); }
      return;
    }
    if (e.target.closest('[data-uc-card]')) return traceCardDialog(d.id, { draft: d.side === 'draft' && !d.version }).catch(showError);
    if (e.target.closest('[data-uc-confirm]')) return confirmIncludesDialog(d, reload).catch(showError);
    if (e.target.closest('[data-uc-tree]')) return includeTreeDialog(d.id).catch(showError);
  });
  root.addEventListener('keydown', e => {
    const el = e.target.closest('[data-goto], .seq-frame[data-uc-inc-toggle]');
    if ((e.key === 'Enter' || e.key === ' ') && el) { e.preventDefault(); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
  });
}

/** 確認仍適用（§11）：勾選要確認的子用例，寫一句說明；不改版本號。 */
async function confirmIncludesDialog(d, reload) {
  const seen = new Set();
  const list = (d.usecase.includes || []).filter(x => ['changed', 'unrecorded'].includes(x.state) && !seen.has(x.id) && seen.add(x.id));
  modal(t('確認仍適用 · {id}', { id: d.id }), `<div id="ucc-root" class="stack-sm"><p class="muted small">${esc(t('子用例本身審閱過；這裡確認的是本用例對它的假設（這一步前後怎麼銜接）仍然成立。確認後記下子用例的當前版本和確認人，本用例的版本號不變。'))}</p>
    ${list.map(x => `<label class="impact-pick"><input type="checkbox" name="ucc" value="${esc(x.id)}" checked><span class="grow">${docChip(x)} <small class="muted">${esc(x.recorded?.version ? t('按 v{from} 審閱 → 現在 v{to}', { from: x.recorded.version, to: x.version }) : t('現在 v{to}', { to: x.version }))}</small></span><a class="text-btn" href="${diffHref(x)}">${t('看差異')}</a></label>`).join('')}
    ${field(t('說明（寫進提交記錄）'), input('note', '', `maxlength="200" placeholder="${esc(t('例如：v2 只改了回滾方式，本用例第 3 步不受影響'))}"`))}</div>`, {
    label: t('確認仍適用'),
    run: async () => {
      const ids = $$('[name=ucc]:checked').map(x => x.value);
      if (!ids.length) throw new Error(t('至少勾選一個子用例'));
      const r = await post(`/api/v1/usecases/${enc(d.id)}/includes/confirm`, { usecases: ids, note: $('#ucc-root [name=note]').value });
      toast(t('已確認：{list}', { list: r.data.confirmed.map(c => `${c.id} v${c.to}`).join(t('、')) }));
      if (reload) reload();
    }
  });
}

/** 影響範圍：完整的上下層樹（GET /usecases/{id}/includes）。 */
async function includeTreeDialog(id) {
  const tr0 = await get(`/api/v1/usecases/${enc(id)}/includes?direction=both`);
  const downHtml = list => (list.length ? `<ul class="uc-tree-list">${list.map(x => `<li><span class="at">${esc(x.path === 'main' ? x.n : `${x.branch}·${x.n}`)}</span> ${docChip(x)} ${x.state === 'unpublished' ? pill(t('草稿'), 'amber') : stateBadge(x)}${downHtml(x.children || [])}</li>`).join('')}</ul>` : '');
  const upHtml = list => (list.length ? `<ul class="uc-tree-list">${list.map(x => `<li>${docChip({ id: x.id, title: x.title, state: 'ok' })} <small class="muted">${esc((Array.isArray(x.at) ? x.at : [x.at]).join(t('、')))}</small> ${x.state === 'changed' ? `<span class="uc-mark changed">${esc(t('待複核'))}</span>` : ''}${upHtml(x.parents || [])}</li>`).join('')}</ul>` : '');
  modal(t('用例層級 · {id}', { id }), `<div class="stack-sm uc-tree"><p class="muted small">${esc(t('上層是包含本用例的用例：改本用例會影響它們。下層是本用例包含的子用例。包含鏈共 {n} 層。', { n: tr0.levels }))}</p>
    <h3 class="dialog-h">${t('上層（影響範圍）')}</h3>${upHtml(tr0.up || []) || `<p class="muted small">${t('沒有用例包含本用例。')}</p>`}
    <h3 class="dialog-h">${t('下層')}</h3>${downHtml(tr0.down || []) || `<p class="muted small">${t('本用例不包含其他用例。')}</p>`}</div>`, null, { wide: true });
}

/** 用例卡：智能體讀到的內容（Markdown 或 JSON），可以複製或拿到 API 地址；expand 控制子用例展開幾層。 */
export async function traceCardDialog(id, { draft = false } = {}) {
  const q = draft ? '&draft=1' : '';
  let expand = '0';
  const load = () => Promise.all([api('GET', `/api/v1/usecases/${enc(id)}/trace?format=md&expand=${expand}${q}`).then(r => r.raw ?? ''), get(`/api/v1/usecases/${enc(id)}/trace?depth=full&expand=${expand}${q}`)]);
  let [md, json] = await load();
  const url = () => `${location.origin}/api/v1/usecases/${enc(id)}/trace?format=md${expand !== '0' ? `&expand=${expand}` : ''}${q}`;
  const hasInc = !!json.trust?.includes;
  modal(t('用例卡（智能體讀到的內容）· {id}', { id }), `<p class="muted small">${t('智能體調用 GET /usecases/{id}/trace 得到這張卡片：路徑、規則（帶層級）、詞彙、相關用例和已知未知一次給齊；depth=summary 只看概況和可信度。')}${hasInc ? ` ${esc(t('expand 控制子用例：0 只給摘要和讀卡地址（預設），1 內聯一層，all 展開到底（最多 5 層、200 步）。'))}` : ''}</p>
    <div class="uc-card-tabs"><div class="segmented" role="group"><button type="button" class="active" data-card-tab="md">Markdown</button><button type="button" data-card-tab="json">JSON</button></div>${hasInc ? `<span class="uc-expand">${t('子用例：')}<span class="segmented">${[['0', t('不展開')], ['1', t('展開一層')], ['all', t('全部展開')]].map(([k, l]) => `<button type="button" data-card-expand="${k}" class="${k === expand ? 'active' : ''}">${l}</button>`).join('')}</span></span>` : ''}<button type="button" class="button" id="card-copy">${t('複製')}</button><button type="button" class="button" id="card-url">${t('複製 API 地址')}</button></div>
    <pre class="uc-card" id="card-body">${esc(md)}</pre>`, null, { wide: true });
  let tab = 'md';
  const text = () => (tab === 'md' ? md : JSON.stringify(json, null, 2));
  $$('[data-card-tab]').forEach(b => (b.onclick = () => { tab = b.dataset.cardTab; $$('[data-card-tab]').forEach(x => x.classList.toggle('active', x === b)); $('#card-body').textContent = text(); }));
  $$('[data-card-expand]').forEach(b => (b.onclick = async () => {
    expand = b.dataset.cardExpand;
    $$('[data-card-expand]').forEach(x => x.classList.toggle('active', x === b));
    try { [md, json] = await load(); $('#card-body').textContent = text(); } catch (err) { showError(err); }
  }));
  $('#card-copy').onclick = () => copy(text());
  $('#card-url').onclick = () => copy(url());
}

// ------------------------------------------------------------------ 發布：沉澱
const relText = c => t('{from} –{type}→ {to}', { from: c.from.name || c.from.id, type: tv(c.type, 'rel'), to: c.to.name || c.to.id });
function candidateText(c) {
  if (c.kind === 'relation') return c.action === 'create' ? t('新增關係：{rel}（L1，證據是本用例）', { rel: relText(c) }) : t('補證據：{id} {rel}', { id: c.itemId, rel: relText(c) });
  if (c.kind === 'evidence') return t('補代碼證據：{id}「{content}」← {code}{promote}', { id: c.itemId, content: c.content, code: c.label, promote: c.promote ? t('（登記為代碼符號客體）') : '' });
  return c.action === 'create' ? t('新增約束斷言：{name}「{content}」（L1）', { name: c.subject.name || c.subject.id, content: c.content }) : t('補證據：{id}「{content}」', { id: c.itemId, content: c.content });
}
/** 發布對話框裡「發布時沉澱」一節；預設勾選 checked 的候選。 */
export function settleHtml(cands) {
  if (!cands?.length) return '';
  return `<h3 class="dialog-h">${esc(t('發布時沉澱到知識（{n}）', { n: cands.length }))}</h3><p class="muted small">${t('從路徑上找出的長期事實：已有的只補證據，沒有的新增為 L1，證據都是本用例。步驟本身不寫成斷言。')}</p>${cands.map(c => `<label class="impact-pick"><input type="checkbox" name="settle" value="${esc(c.key)}"${c.checked ? ' checked' : ''}><span class="grow">${esc(candidateText(c))}<small class="muted"> · § ${esc(c.at)}${c.why ? ` · ${esc(c.why)}` : ''}</small></span>${c.level ? level(c.level) : pill(t('新增'), 'blue')}</label>`).join('')}`;
}
export const settleKeys = root => $$('[name=settle]:checked', root).map(x => x.value);

/**
 * 發布對話框裡的嵌套部分（§11）：一併發布的候選子用例（從本用例抽出、還沒有發布的），
 * 和「包含本用例的用例」發布後會怎樣。dry 是 publish 的 dryRun 回應。
 */
export function nestingPublishHtml(d, dry) {
  if (!dry) return '';
  const out = [];
  const seen = new Set();
  const cands = (d.usecase?.includes || []).filter(x => x.state === 'unpublished' && !seen.has(x.id) && seen.add(x.id));
  if (cands.length) out.push(`<h3 class="dialog-h">${esc(t('一併發布子用例（{n}）', { n: cands.length }))}</h3><p class="muted small">${esc(t('這些子用例還沒有發布。勾選後和本用例在同一個提交裡發布，包含步驟上的〈未追蹤〉會去掉；要有它們的發布權限。不勾時本用例照樣可以發布，包含步驟保持〈未追蹤〉。'))}</p>${cands.map(x => `<label class="impact-pick"><input type="checkbox" name="with-uc" value="${esc(x.id)}"><span class="grow">${docChip(x)} <small class="muted">${esc(t('第 {at} 步', { at: x.path === 'main' ? x.n : `${x.branch}·${x.n}` }))}</small></span>${pill(t('首次發布'), 'blue')}</label>`).join('')}`);
  const parents = dry.includedBy || [];
  if (parents.length) {
    const after = x => (x.after === 'changed' ? `<span class="uc-mark changed">${esc(t('〈子用例已變更〉待複核'))}</span>` : x.after === 'followed' ? `<span class="uc-mark ok">${esc(t('直接跟隨'))}</span>` : x.after === 'ok' ? `<span class="muted small">${esc(t('不變'))}</span>` : `<span class="muted small">${esc(t('沒有記錄'))}</span>`);
    out.push(`<h3 class="dialog-h">${esc(t('包含本用例的用例（{n}）', { n: parents.length }))}</h3><p class="muted small">${esc(t('它們只引用本用例，發布後頁面和用例卡直接顯示新版本。重大修訂，或改了入口、結果時，它們標〈子用例已變更〉，等人或智能體確認仍適用，或者修訂；它們的知識層級不變。'))}</p>
      <table class="inc-table"><thead><tr><th>${t('用例')}</th><th>${t('在哪一步')}</th><th>${t('審閱時')}</th><th>${t('發布後')}</th></tr></thead><tbody>${parents.map(x => `<tr><td>${docChip({ id: x.id, title: x.title, state: 'ok' })}</td><td>${esc((Array.isArray(x.at) ? x.at : [x.at]).join(t('、')))}</td><td>${x.recorded ? `v${esc(x.recorded)}` : esc(t('候選'))}</td><td>${after(x)}</td></tr>`).join('')}</tbody></table>
      ${parents.some(x => x.contractChanged) ? `<p class="notice warn">${esc(t('入口或結果和它們審閱時不同：不管小修還是重大修訂，它們都要複核。'))}</p>` : ''}`);
  }
  return out.length ? `<div id="pub-nesting">${out.join('')}</div>` : '';
}
export const withUsecasesPicked = root => $$('[name=with-uc]:checked', root).map(x => x.value);
export const loadSettle = id => get(`/api/v1/usecases/${enc(id)}/settle`).then(r => r.candidates).catch(() => []);

// ------------------------------------------------------------------ 編輯器
export const USECASE_TOOLS = [['uc-step', tk('+ 步驟'), tk('在游標處插入一步：1. [[系統]]：一句話')], ['uc-include', tk('+ 子用例'), tk('插入包含步驟：這一步走另一個用例的整條主路徑')], ['uc-branch', tk('+ 分支'), tk('插入分支：2a 名稱（從第 2 步）')], ['uc-code', tk('代碼引用'), tk('搜索已引用的代碼，或按倉庫、路徑、符號寫一個代碼引用')], ['uc-extract', tk('抽出為子用例'), tk('把連續的幾步抽成一個子用例，本用例改為包含它')]];

/** 游標所在的有序列表的下一個序號。 */
function nextNumber(ta) {
  const lines = ta.value.slice(0, ta.selectionStart).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^#{1,3}\s/.test(lines[i])) break;
    const m = /^(\d+)[.)]\s/.exec(lines[i]);
    if (m) return Number(m[1]) + 1;
  }
  return 1;
}
/** 編輯器的用例工具。insert(text, { s, e }) 插入文字；ed：{ id, save, state }（抽出時先保存）。返回 true 表示已處理。 */
export function usecaseTool(ta, kind, insert, ed = {}) {
  if (kind === 'uc-include') {
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    includePickerDialog(ed.id, x => {
      const n = nextNumber(ta);
      const before = ta.value.slice(0, s);
      const lead = !before || before.endsWith('\n') ? '' : '\n';
      insert(`${lead}${n}. [[${x.id}]]：${x.title}${x.status === '已發布' || x.version ? '' : t('〈未追蹤〉')}\n`, { s, e });
    }).catch(showError);
    return true;
  }
  if (kind === 'uc-extract') {
    extractDialog(ta, ed).catch(showError);
    return true;
  }
  if (kind === 'uc-step') {
    const n = nextNumber(ta);
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos);
    const lead = !before || before.endsWith('\n') ? '' : '\n';
    const text = `${lead}${n}. [[S-]]：\n   - ${t('代碼')}：\`code://\`\n`;
    insert(text);
    const at = pos + lead.length + `${n}. [[S-`.length;
    ta.setSelectionRange(at, at);
    ta.focus();
    return true;
  }
  if (kind === 'uc-branch') {
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    modal(t('插入分支'), `<form id="br-form">${field(t('從主路徑第幾步分出'), input('from', '2', 'type="number" min="1" required'))}${field(t('分支名稱'), input('name', '', `required maxlength="30" placeholder="${esc(t('例如：無倉可用'))}"`))}</form>`, {
      label: t('插入'),
      run: async () => {
        const from = Math.max(1, Number($('#br-form [name=from]').value) || 1);
        const name = $('#br-form [name=name]').value.trim() || t('分支');
        const used = new Set([...ta.value.matchAll(/^###\s+(\d+[a-z])\b/gm)].map(m => m[1]));
        let c = 97;
        while (used.has(`${from}${String.fromCharCode(c)}`)) c++;
        const hasSection = /^##\s+(分支|Branches)\s*$/m.test(ta.value);
        insert(`\n${hasSection ? '' : `## ${t('分支')}\n\n`}### ${from}${String.fromCharCode(c)} ${name}${t('（從第 {n} 步）', { n: from })}\n\n1. [[S-]]：\n`, { s, e });
      }
    });
    return true;
  }
  if (kind === 'uc-code') {
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    codeRefDialog(loc => insert(`\`${loc}\``, { s, e }));
    return true;
  }
  return false;
}

/**
 * 插入子用例（§9）：搜索用例，每個候選顯示狀態、入口種類、經過的系統、步數、被幾個用例包含。
 * 本用例、會形成循環的（包含了本用例的）灰掉並寫明原因；候選（未發布）的可以插入，自動標〈未追蹤〉。
 */
async function includePickerDialog(selfId, onPick) {
  const [up, subjects] = await Promise.all([selfId ? get(`/api/v1/usecases/${enc(selfId)}/includes?direction=up`).catch(() => ({ up: [] })) : { up: [] }, get('/api/v1/subjects?limit=1000').catch(() => [])]);
  const names = new Map((Array.isArray(subjects) ? subjects : []).map(s => [s.id, s.name]));
  const nameOfSubject = id => names.get(id) || id;
  const above = new Map();
  const walk = (list, chain) => { for (const x of list) { if (!above.has(x.id)) above.set(x.id, [...chain, x.id]); walk(x.parents || [], [...chain, x.id]); } };
  walk(up.up || [], []);
  modal(t('插入子用例'), `<div class="stack-sm" id="uci-root"><p class="muted small">${esc(t('這一步走另一個用例的整條主路徑：從它的入口走到它的結果。子用例的代碼、讀寫、規則不用重寫。'))}</p>
    ${field(t('搜索用例'), input('q', '', `placeholder="${esc(t('標題、ID、入口或經過的系統'))}" autocomplete="off"`))}
    <div id="uci-hits" class="uc-picks"><p class="muted small">${t('載入中…')}</p></div>
    <p class="muted small">${esc(t('插入「n. [[DOC-…]]：子用例標題」，一句話可以改成本用例的說法；候選子用例自動標〈未追蹤〉。'))}</p></div>`, null, { wide: true });
  const render = items => {
    $('#uci-hits').innerHTML = items.length ? items.map(x => {
      const self = x.id === selfId;
      const loop = above.get(x.id);
      const off = self ? t('不能包含自己') : loop ? t('不能插入：它包含本用例，會形成循環 {chain}', { chain: [x.id, ...loop.slice(0, -1).reverse(), selfId, x.id].filter((v, i, a) => i === 0 || v !== a[i - 1]).join(' → ') }) : '';
      const u = x.usecase || {};
      const meta = [x.version ? pill(t('已發布 v{v}', { v: x.version }), 'green') : pill(t('草稿 · 候選'), 'amber'), x.fields?.entry ? `<span>${esc(tv(x.fields.entry))}</span>` : '', u.systems?.length ? `<span>${esc(u.systems.map(id => nameOfSubject(id)).join(t('、')))}</span>` : '', `<span>${esc(t('主路徑 {n} 步 · 分支 {b} 條', { n: u.steps ?? 0, b: u.branches ?? 0 }))}</span>`, u.includedBy ? `<span>${esc(t('已被 {n} 個用例包含', { n: u.includedBy }))}</span>` : ''].filter(Boolean).join('');
      return `<div class="uc-pick${off ? ' off' : ''}"><div class="grow"><div class="t"><span class="ref-id">${esc(x.id)}</span>${esc(x.title)}</div><div class="m">${meta}</div>${off ? `<div class="why">${esc(off)}</div>` : ''}</div>${off ? '' : `<button type="button" class="button" data-uci="${esc(x.id)}">${t('插入')}</button>`}</div>`;
    }).join('') : `<p class="muted small">${t('沒有找到用例。')}</p>`;
  };
  let items = [];
  const search = async q => {
    try { items = (await api('GET', `/api/v1/usecases?limit=30${q ? `&q=${enc(q)}` : ''}`)).data || []; render(items); } catch (err) { $('#uci-hits').innerHTML = `<p class="notice warn">${esc(err.message)}</p>`; }
  };
  let timer = null;
  $('#uci-root [name=q]').addEventListener('input', e => { clearTimeout(timer); timer = setTimeout(() => search(e.target.value.trim()), 250); });
  $('#uci-hits').addEventListener('click', e => {
    const b = e.target.closest('[data-uci]');
    if (!b) return;
    const x = items.find(i => i.id === b.dataset.uci);
    if (x) onPick(x);
    closeModal();
  });
  search('');
}

/**
 * 抽出為子用例（§9）：選中連續的幾步，一次提交裡新建子用例的草稿，本用例的草稿改為包含它。
 * 先保存本用例（服務端按保存的草稿抽出），完成後打開子用例的編輯頁，補上結果。
 */
async function extractDialog(ta, ed) {
  if (!ed.id) throw new Error(t('先保存草稿再抽出'));
  const r = await previewUsecase(ed.id, ta.value);
  const paths = r.paths;
  const opts = paths.map(p => [p.key === 'main' ? 'main' : p.id, p.key === 'main' ? t('主路徑（{n} 步）', { n: p.steps.length }) : t('分支 {id} {name}（{n} 步）', { id: p.id, name: p.name, n: p.steps.length })]);
  // 游標所在的步驟作為預設的起點
  const line = ta.value.slice(0, ta.selectionStart).split('\n').length;
  const lineEnd = ta.value.slice(0, ta.selectionEnd).split('\n').length;
  modal(t('抽出為子用例'), `<form id="ucx" class="stack-sm"><p class="muted small">${esc(t('選中的步驟原樣搬到新的子用例（重新編號），從這幾步分出的分支一起搬；本用例把它們換成一個包含步驟，暫時標〈未追蹤〉。一次提交。'))}</p>
    <div class="field-pair" style="grid-template-columns:2fr 1fr 1fr">${field(t('路徑'), select('path', opts))}${field(t('從第幾步'), input('from', '1', 'type="number" min="1" required'))}${field(t('到第幾步'), input('to', '1', 'type="number" min="1" required'))}</div>
    <ol class="uc-parse" id="ucx-steps"></ol>
    ${field(t('子用例標題'), input('title', '', `maxlength="40" placeholder="${esc(t('預設用第一步的一句話'))}"`))}
    ${field(t('結果'), textarea('result', '', `rows="2" placeholder="${esc(t('走完後數據變成什麼樣；成功和失敗分別留下什麼（發布前必填）'))}"`), t('入口種類是「子流程」，入口取第一步的第一個代碼引用，參與者寫上層用例；建立後可以改。'))}
  </form>`, {
    label: t('抽出'),
    run: async () => {
      const f = Object.fromEntries(new FormData($('#ucx')).entries());
      if (ed.state?.dirty && ed.save && !(await ed.save({ quiet: true }))) throw new Error(t('先保存草稿再抽出'));
      const out = await post(`/api/v1/usecases/${enc(ed.id)}/extract`, { etag: ed.state?.etag, path: f.path, from: Number(f.from), to: Number(f.to), title: f.title.trim() || undefined, result: f.result.trim() || undefined });
      toast(t('已抽出 {id}《{title}》：本用例的{where}改為包含它', { id: out.data.child.id, title: out.data.child.title, where: out.data.where }), 6000);
      if (ed.state) ed.state.dirty = false;
      location.hash = `doc-edit/${out.data.child.id}`;
    }
  });
  const form = $('#ucx');
  const show = () => {
    const p = paths.find(x => (x.key === 'main' ? 'main' : x.id) === form.path.value) || paths[0];
    const from = Number(form.from.value) || 1;
    const to = Number(form.to.value) || from;
    form.from.max = form.to.max = String(p.steps.length);
    $('#ucx-steps').innerHTML = p.steps.map(s => `<li class="${s.n >= from && s.n <= to ? 'picked' : 'muted'}"><span class="uc-n">${esc(s.n)}</span><span class="grow">${s.kind === 'include' ? `⤵ <b>${esc(s.usecase.id)}</b>` : `<b>${esc(s.system?.name || s.system?.id || '?')}</b>`} ${esc(s.text)}</span></li>`).join('');
    if (!form.title.value && p.steps[from - 1]) form.title.placeholder = p.steps[from - 1].text.replace(/[，,；;。].*$/, '').slice(0, 40);
  };
  // 預設：游標所在的主路徑步驟
  const main = paths.find(p => p.key === 'main');
  const hit = (main?.steps || []).filter(s => s.line >= line && s.line <= lineEnd);
  if (hit.length) { form.from.value = hit[0].n; form.to.value = hit[hit.length - 1].n; }
  form.addEventListener('input', show);
  form.addEventListener('change', show);
  show();
}

/** 代碼引用對話框：先搜已經引用過的代碼（重用同一個寫法），沒有就按倉庫、路徑、符號寫一個。 */
export async function codeRefDialog(onPick) {
  const repos = await get('/api/v1/code/repos').catch(() => ({ repos: [] }));
  const opts = repos.repos.map(r => [r.name, `${r.name}${r.systemName ? ` · ${r.systemName}` : ''}`]);
  modal(t('插入代碼引用'), `<div class="stack-sm" id="cr-root">
    ${field(t('搜索已經引用過的代碼'), input('q', '', `placeholder="${esc(t('類名、方法名或路徑，至少 2 個字'))}" autocomplete="off"`))}
    <div id="cr-hits" class="cr-hits"><p class="muted small">${t('別的用例已經追過的代碼，用同一個寫法才能反查到。')}</p></div>
    <h3 class="dialog-h">${t('寫一個新的代碼引用')}</h3>
    <div class="field-pair">${field(t('倉庫'), opts.length ? select('repo', opts) : input('repo', '', 'placeholder="order-center"'), opts.length ? '' : t('還沒有登記代碼倉庫：在「規則參數」登記後才能檢查倉庫名'))}${field(t('種類'), select('scheme', [['code', 'code://'], ['job', 'job://'], ['mq', 'mq://'], ['page', 'page://']]))}</div>
    ${field(t('文件路徑或任務名'), input('path', '', 'placeholder="src/main/java/com/example/order/OrderService.java"'))}
    ${field(t('符號'), input('symbol', '', 'placeholder="OrderService.submit"'), t('寫成 類名.方法名，重載時加參數類型；不寫行號'))}
    <p class="mono small" id="cr-out"></p></div>`, {
    label: t('插入'),
    run: async () => {
      const loc = build();
      if (!loc) throw new Error(t('代碼引用不完整'));
      if (/:\d+$|#L\d+/i.test(loc)) throw new Error(t('代碼引用不帶行號（行號會隨提交變動）'));
      onPick(loc);
    }
  });
  const root = $('#cr-root');
  const val = n => ($(`[name=${n}]`, root)?.value || '').trim();
  const build = () => {
    const scheme = val('scheme');
    if (scheme === 'mq') return val('path') ? `mq://${val('path')}` : '';
    const repo = val('repo');
    if (!repo) return '';
    const p = val('path').replace(/^\/+/, '');
    if (scheme === 'job') return p ? `job://${repo}/${p}` : '';
    return `${scheme}://${repo}${p ? `/${p}` : ''}${val('symbol') ? `#${val('symbol')}` : ''}`;
  };
  const show = () => ($('#cr-out').textContent = build());
  root.addEventListener('input', e => { if (e.target.name !== 'q') show(); });
  root.addEventListener('change', show);
  let timer = null;
  $('[name=q]', root).addEventListener('input', e => {
    clearTimeout(timer);
    const q = e.target.value.trim();
    if (q.length < 2) return;
    timer = setTimeout(async () => {
      try {
        const r = await get(`/api/v1/code/lookup?q=${enc(q)}&limit=20${canWrite() ? '&drafts=1' : ''}`);
        $('#cr-hits').innerHTML = r.items.length ? r.items.map(x => `<button type="button" class="cr-hit" data-loc="${esc(x.locator)}" title="${esc(x.locator)}">${codeChip(x, { links: false })}<small class="muted">${esc(t('{n} 個用例', { n: new Set(x.usecases.map(u => u.docId)).size }))}</small></button>`).join('') : `<p class="muted small">${t('沒有找到：用下面的表單寫一個新的。')}</p>`;
      } catch (err) { $('#cr-hits').innerHTML = `<p class="notice warn">${esc(err.message)}</p>`; }
    }, 250);
  });
  $('#cr-hits').addEventListener('click', e => {
    const b = e.target.closest('[data-loc]');
    if (!b) return;
    onPick(b.dataset.loc);
    closeModal();
  });
}

/** 編輯器右欄「路徑解析」：服務端解析的步驟和概況。 */
export function parsePanelHtml(r) {
  if (!r) return `<p class="muted">${t('載入中…')}</p>`;
  const st = r.stats;
  const main = r.paths.find(p => p.key === 'main');
  const line = s => (s.kind === 'include'
    ? `<li class="uc-parse-inc${s.mark ? ` mark-${esc(s.mark)}` : ''}"><span class="uc-n">${esc(s.n)}</span><span class="grow"><span class="uc-inc-tag">⤵</span> ${docChip(s.usecase)} ${versionPill(s.usecase)}${markBadge(s)} ${stateBadge(s.usecase)}${s.usecase.steps !== undefined && s.usecase.steps !== null ? `<br><small class="muted">${esc(t('{n} 步：{systems}', { n: s.usecase.steps, systems: (s.usecase.systems || []).map(x => x.name || x.id).join(' → ') || '—' }))}</small>` : ''}</span></li>`
    : `<li class="${s.mark ? `mark-${esc(s.mark)}` : ''}"><span class="uc-n">${esc(s.n)}</span><span class="grow">${s.system ? `<b>${esc(s.system.name || s.system.id)}</b>` : `<span class="badge red">${t('缺少執行系統')}</span>`} ${esc(s.text)}${markBadge(s)}</span><small class="muted">${s.code.length ? `&lt;/&gt; ${s.code.length}` : ''}</small></li>`);
  const inc = (main?.steps || []).filter(s => s.kind === 'include').length;
  const nest = r.nesting;
  const chainText = nest && nest.levels > 1 ? `<p class="small ${nest.levels > 5 ? 'danger-text' : 'muted'}" style="margin:6px 0 0">${esc(t('包含鏈：{chain}（{n} 層，提醒線 3、上限 5）', { chain: nest.chain.map(x => x || t('本用例')).join(' → '), n: nest.levels }))}</p>` : '';
  const cycleText = nest?.cycle ? `<p class="notice warn small">${esc(t('包含會形成循環：{chain}', { chain: nest.cycle.join(' → ') }))}</p>` : '';
  return `<p class="small">${esc(inc ? t('主路徑 {n} 步（{i} 步是子用例，展開後 {e} 步） · 分支 {b} 條 · 代碼引用 {c} 個', { n: st.steps, i: inc, e: st.expandedSteps, b: st.branches, c: st.codeRefs }) : t('主路徑 {n} 步 · 分支 {b} 條 · 代碼引用 {c} 個（{r} 個也在其他用例）', { n: st.steps, b: st.branches, c: st.codeRefs, r: st.reused }))}${st.untraced ? ` · <span class="uc-mark untraced">${esc(t('〈未追蹤 {n}〉', { n: st.untraced }))}</span>` : ''}${st.guess ? ` <span class="uc-mark guess">${esc(t('〈推測 {n}〉', { n: st.guess }))}</span>` : ''}</p>${cycleText}
    <ol class="uc-parse">${(main?.steps || []).map(line).join('') || `<li class="muted">${t('主路徑還沒有步驟。')}</li>`}</ol>
    ${r.paths.filter(p => p.key !== 'main').map(b => `<p class="small"><b>${esc(b.id || '?')} ${esc(b.name)}</b> <span class="muted">${esc(t('從第 {n} 步', { n: b.from ?? '?' }))}</span></p><ol class="uc-parse">${b.steps.map(line).join('')}</ol>`).join('')}
    <p class="muted small">${esc(t('規則與約束 {n} 條 · 已知未知 {u} 條', { n: r.constraints.length, u: r.unknowns.length }))}</p>${chainText}`;
}
export const previewUsecase = (id, body) => post('/api/v1/usecases/preview', { id, body }).then(r => r.data);

/** 文檔列表裡用例的嵌套摘要：含幾個子用例、被幾個用例包含、子用例已變更幾個（§8.4）。 */
export function usecaseListBrief(u) {
  if (!u) return '';
  const parts = [u.includes ? t('含 {n} 個子用例', { n: u.includes }) : '', u.includedBy ? t('被 {n} 個用例包含', { n: u.includedBy }) : ''].filter(Boolean);
  return `${parts.length ? ` · ${esc(parts.join(' · '))}` : ''}${u.changed ? ` <span class="uc-mark changed">${esc(t('子用例已變更 {n}', { n: u.changed }))}</span>` : ''}`;
}

// ------------------------------------------------------------------ 主體頁
/** 主體頁「經過它的用例」：按用例分組，列出它在哪一步、什麼角色。 */
export function subjectUsecasesPanel(list = []) {
  const byDoc = new Map();
  for (const u of list) { if (!byDoc.has(u.docId)) byDoc.set(u.docId, { ...u, steps: [] }); byDoc.get(u.docId).steps.push(u); }
  const rows = [...byDoc.values()].map(d => `<tr><td><a href="#doc/${esc(d.docId)}">${esc(d.title)}</a><span class="cell-sub mono">${esc(d.docId)} · v${esc(d.version ?? '—')}</span></td><td class="wrap">${d.steps.map(s => `<div>${s.n ? `<span class="badge">${esc(s.branch ? `${s.branch} ${s.n}` : s.n)}</span> ` : ''}<b>${esc(t(ROLE_TEXT[s.role] || s.role))}</b>${s.text ? ` · ${esc(s.text)}` : ''}${s.role !== 'system' && s.system ? ` <span class="muted small">(${esc(s.system.name)})</span>` : ''}</div>`).join('')}</td></tr>`);
  return panel(t('經過它的用例（{n}）', { n: byDoc.size }), table([t('用例'), t('在哪一步、什麼角色')], rows, t('還沒有已發布的用例經過這個主體。')), canWrite() ? `<a class="text-btn" href="#code">${t('代碼反查')}</a>` : '');
}

// ------------------------------------------------------------------ 代碼反查頁
const lookupItemHtml = x => {
  const docs = new Map();
  for (const u of x.usecases) { if (!docs.has(u.docId)) docs.set(u.docId, []); docs.get(u.docId).push(u); }
  const rules = x.usecases.flatMap(u => u.rules || []);
  const seenRule = new Set();
  return `<article class="panel lookup-item"><div class="panel-header"><h2 class="lookup-title">${codeChip(x)}</h2>${x.object ? `<small class="muted">${esc(tv(x.object.kind))}</small>` : ''}</div><div class="panel-body stack-sm">
    <p class="mono small muted">${esc(x.locator)}</p>
    ${[...docs].map(([id, steps]) => `<div class="lookup-doc"><a href="#doc/${esc(id)}"><b>${esc(steps[0].title)}</b></a> <span class="muted small">${esc(id)}${steps[0].side === 'draft' ? ` · ${esc(t('草稿'))}` : ` · v${esc(steps[0].version ?? '—')}`}</span>${steps.map(s => `<div class="lookup-step">${s.n ? `<span class="badge">${esc(s.branch ? `${s.branch} ${s.n}` : s.n)}</span>` : ''} <b>${esc(t(ROLE_TEXT[s.role] || s.role))}</b> ${s.system ? itemChip(s.system) : ''} ${esc(s.text || '')}</div>`).join('')}</div>`).join('')}
    ${x.indirect?.length ? `<h3>${t('間接經過（經子用例）')}</h3>${x.indirect.map(u => `<div class="lookup-doc lk-indirect"><a href="#doc/${esc(u.docId)}"><b>${esc(u.title)}</b></a> <span class="muted small">${esc(u.docId)} · v${esc(u.version ?? '—')}</span>${u.steps.map(s => `<div class="lookup-step"><span class="badge">${esc(s.branch ? `${s.branch} ${s.n}` : s.n)}</span> ${esc(t('經 {chain}', { chain: u.through.join(' → ') }))}</div>`).join('')}</div>`).join('')}<p class="muted small">${esc(t('改這段代碼前，這些用例也要通知：它們經子用例走到這裡。'))}</p>` : ''}
    ${rules.length ? `<h3>${t('這些步驟執行的規則')}</h3>${rules.filter(r => !seenRule.has(r.subject.id) && seenRule.add(r.subject.id)).map(r => `<div>${itemChip(r.subject)}${r.assertions.map(a => `<div class="lookup-step">${esc(a.content)} <span class="mono small">${esc(a.id)}</span> ${level(a.level)}</div>`).join('')}</div>`).join('')}` : ''}
    ${x.boundSubjects?.length ? `<h3>${t('綁定它的主體')}</h3><div class="chip-row">${x.boundSubjects.map(itemChip).join('')}</div>` : ''}
    ${x.evidenceOf?.length ? `<h3>${t('以它為證據的知識')}</h3>${x.evidenceOf.map(e => `<div class="lookup-step"><span class="mono small">${esc(e.id)}</span> ${esc(e.content || '')} ${level(e.level)}</div>`).join('')}` : ''}
  </div></article>`;
};

async function pageCode() {
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  const q = p.get('q') || '';
  const locator = p.get('locator') || '';
  const repo = p.get('repo') || '';
  setActions(canWrite() ? `<button class="button primary" id="new-usecase">+ ${t('新建用例')}</button>` : '');
  const [repos, ucs, hits] = await Promise.all([
    get('/api/v1/code/repos'),
    api('GET', '/api/v1/usecases?limit=50').catch(() => ({ data: [] })),
    q.length >= 2 || locator || repo ? get(`/api/v1/code/lookup?${new URLSearchParams(Object.entries({ q, locator, repo }).filter(([, v]) => v)).toString()}`) : null
  ]);
  const repoRows = repos.repos.map(r => `<tr><td><a href="#code?repo=${enc(r.name)}" class="mono">${esc(r.name)}</a>${r.service ? `<span class="cell-sub">${esc(r.service)}</span>` : ''}</td><td>${r.system ? `<a href="#subject/${esc(r.system)}">${esc(r.systemName || r.system)}</a>` : '—'}</td><td>${r.usecases}</td><td>${r.refs}</td></tr>`);
  const ucRows = (ucs.data || []).map(d => `<tr><td><a href="#doc/${esc(d.id)}">${esc(d.title)}</a><span class="cell-sub mono">${esc(d.id)} · ${esc(tv(d.status))}</span></td><td>${d.usecase?.steps ?? '—'}</td><td>${d.usecase?.branches ?? '—'}</td><td>${d.usecase?.untraced ? `<span class="uc-mark untraced">${d.usecase.untraced}</span>` : ''} ${d.usecase?.guess ? `<span class="uc-mark guess">${d.usecase.guess}</span>` : ''}</td></tr>`);
  const results = hits ? (hits.items.length ? hits.items.map(lookupItemHtml).join('') : `<p class="notice">${t('沒有用例引用這段代碼。可以從入口追蹤一個用例，或請智能體按「代碼追蹤教程」寫。')}</p>`) : `<p class="muted">${t('輸入類名、方法名或路徑，查哪些用例經過這段代碼、它執行哪些規則。也可以從用例頁的代碼引用點 ⌕ 進來。')}</p>`;
  content().innerHTML = `<div class="two-col code-page"><div class="stack">
      ${panel(t('代碼反查'), `<form class="panel-body copy-row" id="code-search"><input name="q" value="${esc(q || locator)}" placeholder="${esc(t('例如 ReserveService、OrderController.create、src/main/java/…'))}" autocomplete="off" aria-label="${esc(t('代碼反查'))}"><button class="button primary" type="submit">${t('查')}</button></form>`, hits ? `<small class="muted">${esc(t('{n} 個代碼引用', { n: hits.total }))}</small>` : '')}
      <div class="stack" id="code-results">${results}</div>
    </div><div class="stack">
      ${panel(t('用例（{n}）', { n: ucs.total ?? (ucs.data || []).length }), table([t('用例'), t('步'), t('分支'), t('標記')], ucRows, t('還沒有用例。')), `<a class="text-btn" href="#docs?view=usecases">${t('在文檔庫中看')}</a>`)}
      ${panel(t('代碼倉庫'), `${table([t('倉庫'), t('系統'), t('用例'), t('引用')], repoRows, t('還沒有登記代碼倉庫。'))}${repos.unregistered.length ? `<p class="notice warn" style="margin:10px">${esc(t('引用了但沒有登記：{list}', { list: repos.unregistered.join(t('、')) }))}</p>` : ''}<p class="muted small" style="margin:10px">${esc(t('已升格的代碼符號客體：{n} 個（知識依賴它時才登記）', { n: repos.objects }))}</p>`, me()?.isAdmin ? `<a class="text-btn" href="#rules">${t('登記')}</a>` : '')}
      ${panel(t('讓智能體追蹤代碼'), `<div class="panel-body"><p class="small">${t('把代碼追蹤教程交給能讀代碼的智能體：它從入口一步步追，按寫法寫成用例草稿，由人審閱發布。')}</p><div class="copy-row" style="margin-top:8px"><code>${esc(`${location.origin}/api/v1/prompt/tracer`)}</code><button type="button" class="button" id="copy-tracer">${t('複製')}</button></div></div>`)}
    </div></div>`;
  $('#code-search').onsubmit = e => {
    e.preventDefault();
    const v = e.target.q.value.trim();
    location.hash = /^[a-z]+:\/\//.test(v) ? `code?locator=${enc(v)}` : `code?q=${enc(v)}`;
  };
  $('#copy-tracer').onclick = () => copy(`${location.origin}/api/v1/prompt/tracer`);
  $('#new-usecase')?.addEventListener('click', () => newUsecaseDialog().catch(showError));
}

/** 新建用例：POST /usecases（舊倉庫沒有用例模板時會自動補上）。 */
export async function newUsecaseDialog(preset = {}) {
  const schema = ctx.schema?.() || null;
  const domains = (schema?.domains || []).map(d => [d.code, `${d.code} ${d.label || d.name}`]);
  modal(t('新建用例'), `<form id="uc-new" class="stack-sm">
    ${field(t('標題'), input('title', preset.title || '', `required maxlength="40" placeholder="${esc(t('誰 + 做什麼，例如：顧客提交訂單：預佔庫存並分倉'))}"`))}
    <div class="field-pair">${field(t('領域'), select('domain', [['', t('（放在「通用/用例」）')], ...domains], preset.domain || ''), t('放在該領域文件夾下的「用例」'))}${field(t('入口種類'), select('entry', ENTRY_KINDS.map(k => [k, tv(k)])))}</div>
    ${field(t('參與者'), input('actor', '', `placeholder="${esc(t('例如：顧客（經商城 App）'))}"`))}
    ${field(t('入口'), input('trigger', '', 'placeholder="POST /order/v1/orders"'))}
    ${field(t('目標'), textarea('goal', '', 'rows="2"'))}
    ${field(t('結果'), textarea('result', '', 'rows="2"'))}
  </form>`, {
    label: t('建立並編輯'),
    run: async () => {
      const f = Object.fromEntries(new FormData($('#uc-new')).entries());
      if (!f.title?.trim()) throw new Error(t('請填寫標題'));
      const r = await post('/api/v1/usecases', { title: f.title.trim(), domain: f.domain || undefined, fields: { actor: f.actor, entry: f.entry, trigger: f.trigger, goal: f.goal, result: f.result } });
      toast(t('已建立 {id}', { id: r.data.id }));
      location.hash = `doc-edit/${r.data.id}`;
    }
  });
}

// ------------------------------------------------------------------ 規則參數：代碼倉庫
/** codeRepos ↔ 每行一個「名稱 system=S-… service=… branch=… web=… url=…」。 */
export const codeReposText = list => (list || []).map(r => [r.name, ...['system', 'service', 'branch', 'web', 'url'].filter(k => r[k]).map(k => `${k}=${r[k]}`)].join(' ')).join('\n');
export function parseCodeRepos(text) {
  return String(text || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const [name, ...rest] = l.split(/\s+/);
    const out = { name };
    for (const kv of rest) {
      const i = kv.indexOf('=');
      if (i <= 0) throw new Error(t('「{text}」要寫成 鍵=值（system、service、branch、web、url）', { text: kv }));
      out[kv.slice(0, i)] = kv.slice(i + 1);
    }
    return out;
  });
}
export function codeReposPanel(rules) {
  return panel(t('代碼倉庫（用例的代碼引用）'), `<div class="panel-body">${field(t('每行一個：倉庫名 system=系統主體 web=網頁鏈接模板 branch=分支'), textarea('codeRepos', codeReposText(rules.codeRepos), 'style="min-height:110px" class="mono" spellcheck="false"'), t('倉庫名就是 code://倉庫名/… 裡的名字；web 可用 {branch} {path}；地址不要帶密碼'))}${field(t('共用的網頁鏈接模板（倉庫沒寫 web 時用）'), input('codeWeb', rules.codeWeb || '', 'placeholder="https://gitlab.example.com/{repo}/-/blob/{branch}/{path}"'))}</div>`);
}

export function registerUsecasePages(PAGES, context) {
  ctx = context;
  PAGES.code = pageCode;
}
