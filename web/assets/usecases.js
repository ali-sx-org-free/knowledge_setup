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
function stepHtml(s, key) {
  const rows = [];
  const row = (label, html) => { if (html) rows.push(`<div class="uc-row"><span class="uc-k">${esc(t(label))}</span><span class="uc-v">${html}</span></div>`); };
  if (s.via) row(tk('經'), viaHtml(s.via));
  if (s.code.length) row(tk('代碼'), s.code.map(codeChip).join(''));
  if (s.reads.length) row(tk('讀'), s.reads.map(itemChip).join(''));
  if (s.writes.length) row(tk('寫'), s.writes.map(itemChip).join(''));
  if (s.rules.length) row(tk('規則'), s.rules.map(itemChip).join(''));
  if (s.config.length) row(tk('配置'), s.config.map(itemChip).join(''));
  for (const n of s.notes || []) row(tk('說明'), esc(n));
  return `<li class="uc-step${s.mark ? ` mark-${esc(s.mark)}` : ''}" id="uc-step-${esc(key)}-${s.n}"><span class="uc-n">${esc(s.n)}</span><div class="uc-body"><div class="uc-head">${s.system ? itemChip(s.system) : `<span class="badge red">${t('缺少執行系統')}</span>`}<span class="uc-text">${esc(s.text)}</span>${markBadge(s)}</div>${rows.join('')}</div></li>`;
}
function branchesHtml(paths) {
  const branches = paths.filter(p => p.key !== 'main');
  if (!branches.length) return '';
  return `<h2 class="uc-h">${t('分支')}</h2>${branches.map(b => `<section class="uc-branch"><h3>${esc(b.id || '')} ${esc(b.name)} <small class="muted">${esc(t('從第 {n} 步', { n: b.from ?? '?' }))}</small></h3><ol class="uc-steps">${b.steps.map(s => stepHtml(s, b.key)).join('')}</ol></section>`).join('')}`;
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
/** 主路徑和分支畫成時序圖：泳道是參與者和經過的系統，箭頭來自步驟的「經」。 */
export function sequenceSvg(view, fields = {}) {
  const lanes = [];
  const laneOf = id => { let i = lanes.findIndex(l => l.id === id); if (i < 0) { i = lanes.length; lanes.push({ id }); } return i; };
  const actor = fields.actor ? '@actor' : null;
  if (actor) lanes.push({ id: actor, name: wrap(fields.actor, 150, 1)[0], actor: true });
  const named = new Map();
  const note = s => { if (s?.id) named.set(s.id, s); };
  for (const p of view.paths) for (const s of p.steps) { if (s.via?.from) note(s.via.from); if (s.system) { note(s.system); laneOf(s.system.id); } }
  for (const p of view.paths) for (const s of p.steps) if (s.via?.from && !lanes.some(l => l.id === s.via.from.id)) laneOf(s.via.from.id);
  for (const l of lanes) if (!l.actor) { const s = named.get(l.id); l.name = s?.name || l.id; }
  if (!lanes.length) return `<p class="muted">${t('還沒有步驟')}</p>`;
  const cx = i => 20 + i * LANE + LANE / 2;
  const parts = [];
  let y = 84;
  const arrow = (from, to, label, cls) => {
    const x1 = cx(from);
    const x2 = cx(to);
    const dir = x2 > x1 ? 1 : -1;
    y += 12;
    parts.push(`<g class="seq-arrow ${cls}"><line x1="${x1}" y1="${y}" x2="${x2 - dir * 8}" y2="${y}"/><path d="M${x2},${y} l${-dir * 9},-5 v10 z"/>${label ? `<text x="${(x1 + x2) / 2}" y="${y - 7}" text-anchor="middle">${esc(wrap(label, Math.max(Math.abs(x2 - x1) - 10, 210), 1)[0] || '')}</text>` : ''}</g>`);
    y += 18;
  };
  const box = (lane, s, label, key, cls) => {
    const lines = wrap(s.text, BOX_W - 46, 2);
    const h = 16 + lines.length * 15;
    const x = cx(lane) - BOX_W / 2;
    parts.push(`<g class="seq-box ${cls}${s.mark ? ` mark-${s.mark}` : ''}" data-goto="${esc(key)}-${esc(s.n)}" tabindex="0" role="button" aria-label="${esc(`${label} ${s.text}`)}"><rect x="${x}" y="${y}" width="${BOX_W}" height="${h}" rx="7"/><circle cx="${x + 17}" cy="${y + h / 2}" r="10"/><text class="seq-n" x="${x + 17}" y="${y + h / 2 + 4}" text-anchor="middle">${esc(label)}</text>${lines.map((l, i) => `<text x="${x + 34}" y="${y + 20 + i * 15}">${esc(l)}</text>`).join('')}${s.mark ? `<title>${esc(s.mark === 'untraced' ? t('〈未追蹤〉') : t('〈推測〉'))}</title>` : ''}</g>`);
    y += h + 10;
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
  let prev = actor ? 0 : null;
  (main?.steps || []).forEach((s, i) => {
    let lane;
    if (i === 0 && actor && s.system) { lane = laneOf(s.system.id); arrow(0, lane, fields.trigger || '', 'sync'); }
    else lane = viaArrow(s, prev);
    if (lane === null) return;
    box(lane, s, String(s.n), 'main', 'main');
    prev = lane;
    for (const b of branches.filter(x => x.from === s.n)) {
      let bp = lane;
      b.steps.forEach((bs, j) => {
        const bl = viaArrow(bs, bp);
        if (bl === null) return;
        box(bl, bs, j ? `${b.id}${bs.n}` : b.id || '?', b.key, 'branch');
        bp = bl;
      });
    }
  });
  // 從不存在的步驟分出的分支，畫在最後
  for (const b of branches.filter(x => !main?.steps.some(s => s.n === x.from))) b.steps.forEach((bs, j) => { const bl = viaArrow(bs, null); if (bl !== null) box(bl, bs, j ? `${b.id}${bs.n}` : b.id || '?', b.key, 'branch'); });
  const height = y + 16;
  const width = 40 + lanes.length * LANE;
  const heads = lanes.map((l, i) => `<g class="seq-lane${l.actor ? ' actor' : ''}"><line x1="${cx(i)}" y1="56" x2="${cx(i)}" y2="${height - 6}"/><rect x="${cx(i) - 82}" y="10" width="164" height="${l.actor ? 40 : 44}" rx="7"/><text class="seq-lane-name" x="${cx(i)}" y="${l.actor ? 35 : 30}" text-anchor="middle">${esc(wrap(l.name, 150, 1)[0] || '')}</text>${l.actor ? '' : `<text class="seq-lane-id" x="${cx(i)}" y="46" text-anchor="middle">${esc(l.id)}</text>`}</g>`).join('');
  return `<div class="seq-wrap"><svg class="seq" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(t('時序圖'))}">${heads}${parts.join('')}</svg></div><div class="seq-legend"><span class="lg sync"></span>${t('同步調用')}<span class="lg async"></span>${t('消息（從步驟的「經」生成）')}<span class="lg untraced"></span>${t('未追蹤')}<span class="muted">${t('點擊編號跳到該步驟的代碼和讀寫')}</span></div>`;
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

/** 文檔頁的用例部分：欄位卡、主路徑（步驟 / 時序圖）、分支。renderMd 把 Markdown 渲染成 HTML（沿用文檔頁的引用解析）。 */
export function usecaseArticleHtml(d, renderMd) {
  const view = d.usecase;
  const f = d.fields || {};
  const { before, after } = splitUsecaseBody(d.body, view);
  const main = view.paths.find(p => p.key === 'main');
  const mode = localStorage.getItem('usecase.view') === 'sequence' ? 'sequence' : 'steps';
  const entry = f.entry ? `${t('入口')} · ${tv(f.entry)}` : t('入口');
  const facts = `<div class="uc-facts"><div><span>${t('參與者')}</span><p>${esc(f.actor || '—')}</p></div><div><span>${esc(entry)}</span><p>${f.trigger ? `<code>${esc(f.trigger)}</code>` : '—'}</p></div><div><span>${t('目標')}</span><p>${esc(f.goal || '—')}</p></div><div><span>${t('結果')}</span><p>${esc(f.result || '—')}</p></div></div>`;
  const mainHead = `<div class="uc-main-head"><h2 class="uc-h">${esc(view.sections?.main?.heading || t('主路徑'))}</h2><div class="segmented" role="group" aria-label="${esc(t('顯示方式'))}"><button type="button" data-uc-view="steps" class="${mode === 'steps' ? 'active' : ''}">${t('步驟')}</button><button type="button" data-uc-view="sequence" class="${mode === 'sequence' ? 'active' : ''}">${t('時序圖')}</button></div></div>`;
  const steps = main?.steps.length ? `<ol class="uc-steps">${main.steps.map(s => stepHtml(s, 'main')).join('')}</ol>` : `<p class="notice warn">${t('主路徑還沒有步驟。')}</p>`;
  return `${facts}${renderMd(before)}${mainHead}<div class="uc-view" data-mode="${mode}"><div class="uc-steps-view">${steps}${branchesHtml(view.paths)}</div><div class="uc-seq-view">${sequenceSvg(view, f)}${branchesHtml(view.paths)}</div></div>${renderMd(after)}`;
}

/** 文檔頁右欄：可信度。 */
export function trustPanel(d) {
  const st = d.usecase.stats;
  const pubBy = d.change?.publishedBy;
  const version = d.version ? `${pill(t('已發布 v{v}', { v: d.version }), 'green')} ${esc(pubBy?.name || pubBy?.id || '')} ${esc(day(d.change?.publishedAt))}` : pill(tv(d.status), 'amber');
  const marks = [st.untraced ? `<span class="uc-mark untraced">${esc(t('〈未追蹤 {n}〉', { n: st.untraced }))}</span>` : '', st.guess ? `<span class="uc-mark guess">${esc(t('〈推測 {n}〉', { n: st.guess }))}</span>` : ''].join(' ') || `<span class="muted">${t('無')}</span>`;
  const rows = [
    [t('版本'), version],
    [t('路徑'), esc(t('主路徑 {n} 步，分支 {b} 條', { n: st.steps, b: st.branches }))],
    [t('步驟標記'), marks],
    [t('代碼引用'), `${esc(t('{n} 個，其中 {r} 個已登記為客體', { n: st.codeRefs, r: st.registered }))}${st.codeRefs ? `<span class="cell-sub">${esc(t('{n} 個也出現在其他用例', { n: st.reused }))}</span>` : ''}`],
    ...(d.review ? [[t('下次複審'), esc(`${day(d.review.nextAt)}${d.review.everyDays ? t('（每 {n} 天）', { n: d.review.everyDays }) : ''}`)]] : [])
  ];
  return panel(t('可信度'), `<div class="panel-body"><dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl></div>`, `<button type="button" class="text-btn" data-uc-card="1">${t('用例卡')}</button>`);
}

/** 文檔頁右欄：經過的主體（按角色分組）。 */
export function pathSubjectsPanel(d) {
  const groups = { system: new Map(), io: new Map(), rules: new Map() };
  const add = (g, x) => { if (x?.id && x.ref !== 'object' && !x.locator) groups[g].set(x.id, x); };
  for (const p of d.usecase.paths) for (const s of p.steps) {
    add('system', s.system);
    if (s.via?.from) add('system', s.via.from);
    for (const x of [...s.reads, ...s.writes]) if (x.id?.startsWith('S-')) add('io', x);
    for (const x of s.rules) if (x.id?.startsWith('S-')) add('rules', x);
  }
  const process = d.fields?.process ? (d.subjectInfo || []).find(x => x.id === d.fields.process) || { id: d.fields.process } : null;
  const total = new Set([...groups.system.keys(), ...groups.io.keys(), ...groups.rules.keys(), ...(process ? [process.id] : [])]).size;
  const block = (label, list) => (list.length ? `<h3>${esc(label)}</h3><div class="chip-col">${list.map(itemChip).join('')}</div>` : '');
  return panel(t('經過的主體（{n}）', { n: total }), `<div class="panel-body doc-links">${block(t('執行系統'), [...groups.system.values()])}${block(t('讀寫'), [...groups.io.values()])}${block(t('規則'), [...groups.rules.values()])}${process ? block(t('所屬流程'), [process]) : ''}${total ? '' : `<p class="muted">—</p>`}</div>`, `<small class="muted">${t('保存時從路徑收集')}</small>`);
}

/** 文檔頁綁定：步驟 / 時序圖切換，點時序圖的框跳到步驟，用例卡。 */
export function bindUsecaseArticle(root, d) {
  root.addEventListener('click', e => {
    const v = e.target.closest('[data-uc-view]');
    if (v) {
      localStorage.setItem('usecase.view', v.dataset.ucView);
      $('.uc-view', root).dataset.mode = v.dataset.ucView;
      $$('[data-uc-view]', root).forEach(x => x.classList.toggle('active', x === v));
      return;
    }
    const g = e.target.closest('[data-goto]');
    if (g) {
      $('.uc-view', root).dataset.mode = 'steps';
      $$('[data-uc-view]', root).forEach(x => x.classList.toggle('active', x.dataset.ucView === 'steps'));
      const el = document.getElementById(`uc-step-${g.dataset.goto}`);
      if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1500); }
      return;
    }
    if (e.target.closest('[data-uc-card]')) traceCardDialog(d.id, { draft: d.side === 'draft' && !d.version }).catch(showError);
  });
  root.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-goto]')) { e.preventDefault(); e.target.closest('[data-goto]').dispatchEvent(new MouseEvent('click', { bubbles: true })); } });
}

/** 用例卡：智能體讀到的內容（Markdown 或 JSON），可以複製或拿到 API 地址。 */
export async function traceCardDialog(id, { draft = false } = {}) {
  const q = draft ? '&draft=1' : '';
  const [md, json] = await Promise.all([api('GET', `/api/v1/usecases/${enc(id)}/trace?format=md${q}`).then(r => r.raw ?? ''), get(`/api/v1/usecases/${enc(id)}/trace?depth=full${q}`)]);
  const url = `${location.origin}/api/v1/usecases/${enc(id)}/trace?format=md${q}`;
  modal(t('用例卡（智能體讀到的內容）· {id}', { id }), `<p class="muted small">${t('智能體調用 GET /usecases/{id}/trace 得到這張卡片：路徑、規則（帶層級）、詞彙、相關用例和已知未知一次給齊；depth=summary 只看概況和可信度。')}</p>
    <div class="uc-card-tabs"><div class="segmented" role="group"><button type="button" class="active" data-card-tab="md">Markdown</button><button type="button" data-card-tab="json">JSON</button></div><button type="button" class="button" id="card-copy">${t('複製')}</button><button type="button" class="button" id="card-url">${t('複製 API 地址')}</button></div>
    <pre class="uc-card" id="card-body">${esc(md)}</pre>`, null, { wide: true });
  let tab = 'md';
  const text = () => (tab === 'md' ? md : JSON.stringify(json, null, 2));
  $$('[data-card-tab]').forEach(b => (b.onclick = () => { tab = b.dataset.cardTab; $$('[data-card-tab]').forEach(x => x.classList.toggle('active', x === b)); $('#card-body').textContent = text(); }));
  $('#card-copy').onclick = () => copy(text());
  $('#card-url').onclick = () => copy(url);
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
export const loadSettle = id => get(`/api/v1/usecases/${enc(id)}/settle`).then(r => r.candidates).catch(() => []);

// ------------------------------------------------------------------ 編輯器
export const USECASE_TOOLS = [['uc-step', tk('+ 步驟'), tk('在游標處插入一步：1. [[系統]]：一句話')], ['uc-branch', tk('+ 分支'), tk('插入分支：2a 名稱（從第 2 步）')], ['uc-code', tk('代碼引用'), tk('搜索已引用的代碼，或按倉庫、路徑、符號寫一個代碼引用')]];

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
/** 編輯器的用例工具。insert(text, { s, e }) 插入文字；返回 true 表示已處理。 */
export function usecaseTool(ta, kind, insert) {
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
  const line = s => `<li class="${s.mark ? `mark-${esc(s.mark)}` : ''}"><span class="uc-n">${esc(s.n)}</span><span class="grow">${s.system ? `<b>${esc(s.system.name || s.system.id)}</b>` : `<span class="badge red">${t('缺少執行系統')}</span>`} ${esc(s.text)}${markBadge(s)}</span><small class="muted">${s.code.length ? `&lt;/&gt; ${s.code.length}` : ''}</small></li>`;
  return `<p class="small">${esc(t('主路徑 {n} 步 · 分支 {b} 條 · 代碼引用 {c} 個（{r} 個也在其他用例）', { n: st.steps, b: st.branches, c: st.codeRefs, r: st.reused }))}${st.untraced ? ` · <span class="uc-mark untraced">${esc(t('〈未追蹤 {n}〉', { n: st.untraced }))}</span>` : ''}${st.guess ? ` <span class="uc-mark guess">${esc(t('〈推測 {n}〉', { n: st.guess }))}</span>` : ''}</p>
    <ol class="uc-parse">${(main?.steps || []).map(line).join('') || `<li class="muted">${t('主路徑還沒有步驟。')}</li>`}</ol>
    ${r.paths.filter(p => p.key !== 'main').map(b => `<p class="small"><b>${esc(b.id || '?')} ${esc(b.name)}</b> <span class="muted">${esc(t('從第 {n} 步', { n: b.from ?? '?' }))}</span></p><ol class="uc-parse">${b.steps.map(line).join('')}</ol>`).join('')}
    <p class="muted small">${esc(t('規則與約束 {n} 條 · 已知未知 {u} 條', { n: r.constraints.length, u: r.unknowns.length }))}</p>`;
}
export const previewUsecase = (id, body) => post('/api/v1/usecases/preview', { id, body }).then(r => r.data);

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
    <div class="field-pair">${field(t('領域'), select('domain', [['', t('（放在「通用/用例」）')], ...domains], preset.domain || ''), t('放在該領域文件夾下的「用例」'))}${field(t('入口種類'), select('entry', [['接口', tv('接口')], ['頁面', tv('頁面')], ['定時任務', tv('定時任務')], ['消息', tv('消息')]]))}</div>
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
