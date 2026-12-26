// 用例（代碼知識，docs/design/code-knowledge-usecases.md §15）：可信度、用例層級、經過的主體、用例卡，
// 發布時沉澱、編輯器的步驟工具與路徑解析、主體頁的「經過它的用例」、代碼反查頁、規則參數的代碼倉庫。
// 路徑由服務端解析（GET /docs/{id} 的 usecase、POST /usecases/preview），這裡只負責顯示。
// 文檔頁的「怎麼走」（選走法、步驟、時序圖）在 usecase-view.js；改版前的原版在 usecase-classic.js。
import { $, $$, esc, setHeading, toast, modal, closeModal, showError, copy, api, get, post, panel, table, field, input, select, textarea, pill, level, fmtTime } from './core.js';
import { t, tk, tv, locale } from './i18n.js';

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
export const markBadge = s => (s.mark ? `<span class="uc-mark ${esc(s.mark)}" title="${esc(s.markNote || '')}">${esc(s.mark === 'untraced' ? t('〈未追蹤〉') : t('〈推測〉'))}${s.markNote ? `<small>${esc(s.markNote)}</small>` : ''}</span>` : '');
export function viaHtml(v) {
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
export const versionPill = b => (b.state === 'unpublished' ? pill(t('草稿 · 候選'), 'amber') : b.version ? pill(t('已發布 v{v}', { v: b.version }), b.state === 'obsolete' ? 'red' : 'green') : '');
export const confirmedNote = b => (b.recorded?.confirmedBy && b.state === 'ok' ? `<span class="muted small">${esc(t('{who} 於 {date} 確認仍適用', { who: confirmer(b.recorded.confirmedBy), date: day(b.recorded.confirmedAt) }))}</span>` : '');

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

/** 文檔頁右欄：可信度。reviewHtml 是「下次複審」一格（文檔頁給：日期和「確認複審」）。 */
export function trustPanel(d, { reviewHtml = '' } = {}) {
  const st = d.usecase.stats;
  const view = d.usecase;
  const pubBy = d.change?.publishedBy;
  const version = d.version ? `${pill(t('已發布 v{v}', { v: d.version }), 'green')} ${esc(pubBy?.name || pubBy?.id || '')} ${esc(day(d.change?.publishedAt))}` : pill(tv(d.status), 'amber');
  const marks = [st.untraced ? `<span class="uc-mark untraced">${esc(t('〈未追蹤 {n}〉', { n: st.untraced }))}</span>` : '', st.guess ? `<span class="uc-mark guess">${esc(t('〈推測 {n}〉', { n: st.guess }))}</span>` : ''].filter(Boolean).join(' ') || esc(st.steps ? t('無，每一步都有代碼依據') : t('無'));
  const kids = new Map((view.includes || []).map(x => [x.id, x]));
  const kidStates = [...kids.values()];
  const changed = kidStates.filter(x => x.state === 'changed').length;
  const unpub = kidStates.filter(x => x.state === 'unpublished').length;
  const parents = view.includedBy || [];
  const pending = parents.filter(x => x.state === 'changed').length;
  const rows = [
    [t('審閱'), version],
    [t('路徑'), esc([st.includes ? t('主路徑 {n} 步，其中 {i} 步是子用例（展開後 {e} 步）；分支 {b} 條', { n: st.steps, i: (view.paths.find(p => p.key === 'main')?.steps || []).filter(s => s.kind === 'include').length, e: st.expandedSteps, b: st.branches }) : t('主路徑 {n} 步，分支 {b} 條', { n: st.steps, b: st.branches }), st.scenarios ? t('場景 {n} 個', { n: st.scenarios }) : ''].filter(Boolean).join(t('；')))],
    ...(kids.size ? [[t('子用例'), `${esc(t('{n} 個', { n: kids.size }))}${changed ? ` <span class="uc-mark changed">${esc(t('已變更 {n}', { n: changed }))}</span>` : ''}${unpub ? ` <span class="uc-mark untraced">${esc(t('未發布 {n}', { n: unpub }))}</span>` : ''}`]] : []),
    ...(parents.length ? [[t('被包含'), esc(pending ? t('{n} 個用例（{p} 個待複核）', { n: parents.length, p: pending }) : t('{n} 個用例', { n: parents.length }))]] : []),
    [t('步驟標記'), marks],
    [t('代碼引用'), `${esc(t('{n} 個，其中 {r} 個已登記為客體', { n: st.codeRefs, r: st.registered }))}${st.codeRefs ? `<span class="cell-sub">${esc(t('{n} 個也出現在其他用例', { n: st.reused }))}</span>` : ''}${kids.size ? `<span class="cell-sub">${esc(t('子用例裡的代碼引用在子用例裡算，不重複計算'))}</span>` : ''}`],
    ...(reviewHtml ? [[t('下次複審'), reviewHtml]] : [])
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

/** 文檔頁綁定：用例卡、確認仍適用、影響範圍（「怎麼走」的互動在 usecase-view.js）。 */
export function bindUsecaseActions(root, d, { reload = null } = {}) {
  root.addEventListener('click', e => {
    if (e.target.closest('[data-uc-card]')) return traceCardDialog(d.id, { draft: d.side === 'draft' && !d.version }).catch(showError);
    if (e.target.closest('[data-uc-confirm]')) return confirmIncludesDialog(d, reload).catch(showError);
    if (e.target.closest('[data-uc-tree]')) return includeTreeDialog(d.id).catch(showError);
    return null;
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
export const USECASE_TOOLS = [['uc-step', tk('+ 步驟'), tk('在游標處插入一步：1. [[系統]]：一句話')], ['uc-include', tk('+ 子用例'), tk('插入包含步驟：這一步走另一個用例的整條主路徑')], ['uc-branch', tk('+ 分支'), tk('插入分支：2a 名稱（從第 2 步）')], ['uc-scenario', tk('+ 場景'), tk('寫一種實際走法：每次請求由誰發起、走了哪幾步、返回什麼、業務停在什麼狀態')], ['uc-code', tk('代碼引用'), tk('搜索已引用的代碼，或按倉庫、路徑、符號寫一個代碼引用')], ['uc-extract', tk('抽出為子用例'), tk('把連續的幾步抽成一個子用例，本用例改為包含它')]];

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
  if (kind === 'uc-scenario') {
    scenarioDialog(ta, insert, ed).catch(showError);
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

// 正文裡「場景」的寫法（和 src/services/usecase.js 的 REQUEST_KEYS 一致，三種語言都認得）：按介面語言寫
const SCENARIO_WORDS = {
  'zh-TW': { title: '場景', time: '時間', via: '經', from: '，從', steps: '走', result: '返回', state: '狀態', done: '（完結）', colon: '：' },
  'zh-CN': { title: '场景', time: '时间', via: '经', from: '，从', steps: '走', result: '返回', state: '状态', done: '（完结）', colon: '：' },
  en: { title: 'Scenarios', time: 'time', via: 'via', from: ', from', steps: 'steps', result: 'result', state: 'state', done: ' (done)', colon: ': ' }
};
/** 「場景」一節在哪一行結束（新場景接在後面）；沒有這一節時放在分支之後，沒有分支就在主路徑之後。 */
function scenarioSpot(text) {
  const lines = text.split('\n');
  const heads = [];
  let fence = null;
  lines.forEach((l, i) => { const f = /^\s*(```|~~~)/.exec(l); if (f) fence = fence ? (f[1] === fence ? null : fence) : f[1]; const h = fence ? null : /^#{1,2}\s+(.+?)\s*#*\s*$/.exec(l); if (h) heads.push({ i, name: h[1] }); });
  const at = re => heads.findIndex(h => re.test(h.name));
  const own = at(/^(場景|场景|Scenarios)$/i);
  const k = own >= 0 ? own : Math.max(at(/^(主路徑|主路径|Main path)$/i), at(/^(分支|Branches)$/i));
  let end = k >= 0 && heads[k + 1] ? heads[k + 1].i : lines.length;
  while (end > 0 && !lines[end - 1].trim()) end--;
  return { has: own >= 0, pos: lines.slice(0, end).join('\n').length };
}
/**
 * 插入場景：每行一次請求，經、走、返回、狀態分開填；步驟從已寫的路徑裡勾選順序（寫編號）。
 * 第一次請求預填本用例的入口；填不全也能插入，體檢 U13 會指出缺什麼。
 */
async function scenarioDialog(ta, insert, ed) {
  const r = await previewUsecase(ed.id, ta.value);
  const main = r.paths.find(p => p.key === 'main');
  const f = name => $(`#doc-editor [name="f:${name}"]`)?.value || '';
  const actor = f('actor').replace(/\s*[（(].*$/, '').trim();
  const refs = r.paths.flatMap(p => p.steps.map(s => [p.key === 'main' ? String(s.n) : `${p.id || p.key}.${s.n}`, s.kind === 'include' ? s.usecase?.title || s.usecase?.id : s.system?.name || '', s.text]));
  let rows = [{ name: '', time: '', type: 'http', through: /^[A-Z]+\s+\//.test(f('trigger')) ? f('trigger') : '', from: actor, steps: (main?.steps || []).map(s => s.n).join('、'), result: '', state: '', done: true }];
  const text = (k, v, ph, extra = '') => `<input data-k="${k}" value="${esc(v)}" placeholder="${esc(ph)}" ${extra}>`;
  const rowHtml = (x, i) => `<fieldset class="scn-row" data-i="${i}"><legend>${esc(t('第 {n} 次請求', { n: i + 1 }))}${rows.length > 1 ? ` <button type="button" class="text-btn danger-text" data-scn-del="${i}">${esc(t('刪除'))}</button>` : ''}</legend>
    <div class="scn-grid">${field(t('做什麼'), text('name', x.name, t('例如：顧客提交')))}${i ? field(t('隔多久'), text('time', x.time, t('例如：15 分鐘後'))) : ''}${field(t('誰發起'), text('from', x.from, t('例如：顧客、定時任務平台')))}
    ${field(t('經'), `<span class="scn-via"><select data-k="type">${['http', 'rpc', 'mq', 'job', 'call'].map(v => `<option${v === x.type ? ' selected' : ''}>${v}</option>`).join('')}</select>${text('through', x.through, 'POST /orders')}</span>`)}
    ${field(t('走哪幾步（按順序）'), text('steps', x.steps, '1、2、3a.1'))}${field(['mq', 'job'].includes(x.type) ? t('處理結果') : t('返回什麼'), text('result', x.result, t('例如：訂單號')))}
    ${field(t('業務停在什麼狀態'), text('state', x.state, t('例如：等待支付')))}<label class="chk scn-done"><input type="checkbox" data-k="done"${x.done ? ' checked' : ''}> ${esc(t('業務到此完結'))}</label></div></fieldset>`;
  const draw = () => { $('#scn-rows').innerHTML = rows.map(rowHtml).join(''); };
  modal(t('插入場景'), `<div id="scn-root" class="stack-sm"><p class="muted small">${esc(t('一個場景是一種真實發生的走法。中間要等人或等時間的，拆成幾次請求：每次請求從頭畫起，兩次之間不會連成一條線。'))}</p>
    ${field(t('場景名稱'), input('scn-name', '', `maxlength="40" placeholder="${esc(t('例如：庫存足，下單成功'))}"`))}<div id="scn-rows"></div><button type="button" class="button" id="scn-add">${esc(t('再加一次請求'))}</button>
    <details><summary>${esc(t('步驟編號（{n}）', { n: refs.length }))}</summary><ol class="uc-parse">${refs.map(([k, who, tx]) => `<li><span class="uc-n">${esc(k)}</span><span class="grow"><b>${esc(who)}</b> ${esc(tx)}</span></li>`).join('')}</ol></details></div>`, {
    label: t('插入'),
    run: async () => {
      const name = $('[name=scn-name]').value.trim();
      if (!name) throw new Error(t('寫上場景名稱'));
      const w = SCENARIO_WORDS[locale()] || SCENARIO_WORDS['zh-TW'];
      const sub = (k, v) => (v ? `   - ${w[k]}${w.colon}${v}` : '');
      const reqs = rows.map((x, i) => [`${i + 1}. ${x.name || t('第 {n} 次請求', { n: i + 1 })}`, sub('time', i ? x.time : ''), sub('via', `${x.type} ${x.through}${x.from ? `${w.from} ${x.from}` : ''}`), sub('steps', x.steps || '?'), sub('result', x.result), sub('state', x.state && `${x.state}${x.done ? w.done : ''}`)].filter(Boolean).join('\n')).join('\n');
      const { has, pos } = scenarioSpot(ta.value);
      insert(`\n\n${has ? '' : `## ${w.title}\n\n`}### ${name}\n\n${reqs}\n`, { s: pos, e: pos });
    }
  }, { wide: true });
  draw();
  const root = $('#scn-root');
  const sync = e => { const i = e.target.closest('[data-i]')?.dataset.i; const k = e.target.dataset?.k; if (i !== undefined && k) rows[i][k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value.trim(); };
  root.addEventListener('input', sync);
  root.addEventListener('change', e => { sync(e); if (e.target.dataset?.k === 'type') draw(); });
  root.addEventListener('click', e => {
    const del = e.target.closest('[data-scn-del]');
    if (del) { rows.splice(Number(del.dataset.scnDel), 1); return draw(); }
    if (e.target.closest('#scn-add')) { rows[rows.length - 1].done = false; rows.push({ name: '', time: '', type: 'http', through: '', from: actor, steps: '', result: '', state: '', done: true }); draw(); $(`[data-i="${rows.length - 1}"] [data-k=name]`, root)?.focus(); }
    return null;
  });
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
    ${r.scenarios?.length ? `<p class="small"><b>${esc(t('場景（{n}）', { n: r.scenarios.length }))}</b></p><ol class="uc-parse">${r.scenarios.map(x => `<li><span class="uc-n">${x.requests.length}</span><span class="grow"><b>${esc(x.name)}</b> <small class="muted">${esc(x.requests.map(q => q.steps.join('、')).join(' ┊ '))}</small>${x.problems.length ? `<br><span class="uc-mark changed">${esc(x.problems.join(t('；')))}</span>` : ''}</span></li>`).join('')}</ol>` : ''}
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
    ${field(t('uc|目標'), textarea('goal', '', 'rows="2"'))}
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
