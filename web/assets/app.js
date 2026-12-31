// 管理後台：知識管理與可視化。頁面只填內容區，Portal 外殼與樣式沿用視覺樣式包。
// 介面文字一律經 t() 取譯文（繁體原文即字典鍵，見 i18n.js）；枚舉值經 tv()，服務端寫入倉庫的固定措辭經 td()。
import {
  $, $$, esc, longText, structuredValueText, icon, shell, setHeading, toast, modal, closeModal, showError, download, copy, api, get, post, put, patch, del,
  setUnauthorizedHandler, level, pill, vpill, tag, idLink, fmtTime, ago, pct, panel, table, formData, field, input, select, textarea, markdown, LEVEL_TEXT, importance, importanceOptions, saveOnPick
} from './core.js';
import { renderNeighborhood } from './graph.js';
import { registerGraphPage } from './graph-page.js';
import { groupHistory } from './history.js';
import { compareDdlCommentsFirst } from './assertion-order.js';
import { evidenceSourceHtml, evidenceSourceInfo } from './evidence.js';
import { registerDocPages, subjectDocsPanel, objectDocsHtml, docsDashboardPanel, docNoteHtml, aiDraftDialog, openNewDoc } from './docs.js';
import { t, tk, tv, td, locale, initI18n, setLocale, localeSelect } from './i18n.js';
import { installKeys, bindGlobalKeys, bindGoKeys, setPageKeys, setSingleKeys, showKeyHelp, kbd } from './keys.js';
import { loadPrefs, prefsNow, savePrefs, pushRecent, local } from './workspace.js';
import { registerSubjectPages, subjectDialog, subjectContext, subjectPageKeys, undoBatch, myName, STATE_TEXT } from './subjects.js';
import { registerListPages } from './lists.js';
import { registerUsecasePages, subjectUsecasesPanel, codeReposPanel, parseCodeRepos } from './usecases.js';
import { registerPowerPages } from './power.js';
import { writeExecutionHtml, writeExecutionOps, writeVerdictPill } from './write.js';
import { openFetchGrants, grantPicker, grantCountHtml, canHoldGrants, callersHtml } from './fetch-grants.js';
import { answerHtml, valueCell, realtimeCard, realtimeCards, planHtml, needInputsHtml, needInputsPayload, fetchingHtml, invokeDialog, realtimeSectionHtml } from './fetch.js';
import { inputText, readable } from './structured.js';
import { openPalette, setupPalette } from './palette.js';
import { setFormatUser } from './format-prefs.js';
import { registerPublicQaPages, canSeePublicQa, qaMembershipHtml, publicQaDashboardPanel } from './public-qa.js';

await initI18n();

const NAV = {
  title: t('供應鏈知識體系'),
  subtitle: 'KNOWLEDGE PORTAL',
  groups: [
    { id: 'overview', name: t('總覽'), en: 'OVERVIEW', icon: 'chart', pages: [
      { id: 'dashboard', name: t('健康指標'), desc: t('試點期每週查看：L0 覆蓋率、待重驗數、未收錄查詢數、L0 錯誤反饋數。') },
      { id: 'search', name: t('全局搜索'), icon: 'search', desc: t('主體和文檔一起搜：名稱、別名、ID、定義，以及文檔的標題、摘要、標籤和正文。') },
      { id: 'changes', name: t('變更記錄'), icon: 'list', desc: t('每次知識寫入都是知識 Git 倉庫中的一次提交。') }
    ] },
    { id: 'knowledge', name: t('知識庫'), en: 'KNOWLEDGE', icon: 'grid', pages: [
      { id: 'subjects', name: t('nav|主體'), aliases: ['subject'], desc: t('圖譜的節點；綜合層級由客體綁定計算得出，只讀。') },
      { id: 'assertions', name: t('nav|斷言'), aliases: ['item'], icon: 'list', desc: t('關於主體的具體陳述；一條只說一件事，單獨驗證、單獨失效。') },
      { id: 'objects', name: t('nav|客體'), aliases: ['object'], desc: t('主體在真實世界中的對應物，也是有效性的證據來源。') },
      { id: 'relations', name: t('nav|關係'), icon: 'node', desc: t('11 種關係類型的閉集；邊直接帶有效性。') }
    ] },
    { id: 'documents', name: t('文檔庫'), en: 'DOCUMENTS', icon: 'doc', pages: [
      { id: 'docs', name: t('文檔'), aliases: ['doc', 'doc-edit', 'file'], desc: t('知識倉庫中的 Markdown 文檔。文件夾就是 Git 目錄；內容走版本，整理即時生效。') },
      { id: 'code', name: t('代碼反查'), icon: 'search', desc: t('查哪些用例經過一段代碼、它執行哪些規則；登記的代碼倉庫和用例一覽。') },
      { id: 'doc-templates', name: t('nav|模板'), icon: 'grid', desc: t('知識文檔與管理文檔的模板：欄位、章節、誰能發布、多久複審。') },
      { id: 'doc-tags', name: t('標籤'), icon: 'tag', desc: t('標籤字典：文檔和主體共用；分組、顏色、使用數；重命名與合併會改寫所有用到它的文檔和主體。') }
    ] },
    { id: 'graph', name: t('圖譜'), en: 'GRAPH', icon: 'node', pages: [
      { id: 'graph', name: t('知識圖譜'), desc: t('按領域分區；懸停看關係，點選固定，雙擊以此為中心。縮小到 50% 以下看領域鳥瞰。') },
      { id: 'levels', name: t('層級分佈'), icon: 'chart', desc: t('有效性層級的分佈與遷移規則：只有校驗或確認能升到 L0，任何異常先降回 L1。') }
    ] },
    { id: 'governance', name: t('治理'), en: 'GOVERNANCE', icon: 'shield', pages: [
      { id: 'queue', name: t('重驗隊列'), desc: t('按「被使用頻率 × 出錯代價」排序，先處理被問得最多、錯了代價最大的知識。') },
      { id: 'conflicts', name: t('衝突裁決'), desc: t('兩條知識互相矛盾時雙方降為 L1；裁決後一方回到 L0，另一方轉為 E1。') },
      { id: 'feedback', name: t('使用反饋'), desc: t('用戶或智能體指出知識有誤，觸發降級與重驗。') },
      { id: 'gaps', name: t('知識缺口'), desc: t('智能體回答「未收錄」的問題，用於決定下一批要建設的內容。') }
    ] },
    { id: 'runtime', name: t('動力層'), en: 'RUNTIME', icon: 'bolt', pages: [
      { id: 'actions', name: 'Action', desc: t('對某類客體的一次管道交互：校驗（結果寫回有效性）與取值（實時讀取動態值）只讀；受控寫入（建臨時表）要單獨批准和授權。') },
      { id: 'pipelines', name: t('nav|管道'), icon: 'plug', aliases: ['scenes'], desc: t('到數據源的連接；憑證以 ${env:變數} 引用，不寫入知識倉庫。') },
      { id: 'executions', name: t('執行記錄'), icon: 'list', desc: t('RPA 校驗的異步執行：受理、排隊、執行、判定與寫回。記錄存在服務本地，不進知識倉庫。') }
    ] },
    { id: 'integration', name: t('接入'), en: 'INTEGRATION', icon: 'plug', pages: [
      { id: 'playground', name: t('問答測試'), desc: t('模擬智能體調用消費型 API：結構化知識 + 自然語言答案。') },
      { id: 'public-qa', name: t('對外問答'), icon: 'eye', qa: true, desc: t('給外部非專業人員的獨立問答頁面：只用明確開放的內容回答，不帶內部鏈接和 ID。') },
      { id: 'prompt', name: t('智能體教程'), icon: 'list', desc: t('三方智能體拉取此教程即可學會如何生產與消費知識。') },
      { id: 'keys', name: t('API 金鑰'), adminOnly: true, icon: 'shield', desc: t('為三方智能體、人和管道發放金鑰；角色決定可用的 API。') },
      { id: 'apidoc', name: t('API 參考'), icon: 'list', desc: t('生產型與消費型 API 端點一覽（OpenAPI 3.1）。') }
    ] },
    { id: 'settings', name: t('設定'), en: 'SETTINGS', icon: 'gear', adminOnly: true, pages: [
      { id: 'repo', name: t('知識倉庫'), desc: t('使用你指定的 Git 倉庫作為私有領域知識的持久化存儲。') },
      { id: 'llm', name: t('自然語言'), desc: t('消費型 API 經 OpenRouter 組織自然語言答案；未配置時使用規則模板。') },
      { id: 'rules', name: t('規則參數'), desc: t('領域代碼、有效期初值等，保存在知識倉庫的 config.yaml。') },
      { id: 'account', name: t('帳號'), desc: t('目前身份與管理員密碼。') }
    ] }
  ]
};

// 代碼 → 顯示文字（取用時再經 t() 翻譯）
const PENDING_TEXT = { expired: tk('有效期到期'), mismatch: tk('校驗不符'), conflict: tk('知識衝突'), feedback: tk('使用反饋指出錯誤'), object_offline: tk('證據客體已下線'), object_changed: tk('客體已變化') };
const PENDING_SHORT = { expired: tk('到期'), mismatch: tk('校驗不符'), conflict: tk('衝突'), feedback: tk('反饋'), object_offline: tk('客體下線'), object_changed: tk('內容修改') };
const OUTCOME_TEXT = { pass: tk('通過'), mismatch: tk('不符'), missing: tk('客體不存在'), error: tk('無法完成') };
const SOURCE_KIND = { human: tk('人'), agent: tk('智能體'), pipeline: tk('管道'), system: tk('系統') };
const ROLE_TEXT = { consumer: tk('消費者'), contributor: tk('貢獻者'), owner: tk('負責人') };
const ITEM_KIND = { assertion: tk('斷言'), binding: tk('客體綁定'), relation: tk('關係') };
const ITEM_KIND_SHORT = { assertion: tk('斷言'), binding: tk('綁定'), relation: tk('關係') };
const mapText = (map, k) => (map[k] ? t(map[k]) : k);
const pendingLabel = p => (PENDING_TEXT[p.reason] ? t(PENDING_TEXT[p.reason]) : td(p.label || p.reason));
const domainName = d => `${d.code} ${tv(d.name)}`;

let me = null;
let schema = null;
let subjectsCache = null;
const isOwner = () => me && (me.isAdmin || me.role === 'owner');

function navFor() {
  return { ...NAV, groups: NAV.groups.map(g => ({ ...g, hidden: g.adminOnly && !me?.isAdmin, pages: g.pages.filter(p => (!p.adminOnly || me?.isAdmin) && (!p.qa || canSeePublicQa(me))) })) };
}

function route() {
  const [page, ...rest] = decodeURIComponent(location.hash.slice(1)).split('/');
  return { page: page || 'dashboard', param: rest.join('/') || null };
}

const content = () => $('#content');
// 列表工作台頁面：1280–1599 px 時左側選單自動縮成圖標欄（設計 §3）
const WORKSPACE_PAGES = new Set(['subjects', 'assertions', 'objects', 'relations', 'queue']);
const setActions = html => ($('#page-actions').innerHTML = html);
const qs = obj => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();

// 主體詳情的斷言沿用 main 的分頁條；列表由工作台分批載入。
/** 頁碼不超出範圍，返回當頁的項目。 */
function pageSlice(list, state) {
  state.page = Math.min(Math.max(1, state.page), Math.max(1, Math.ceil(list.length / state.size)));
  const start = (state.page - 1) * state.size;
  return list.slice(start, start + state.size);
}
/** 1 … 4 5 6 … 20：首末頁和當前頁前後各一頁。 */
function pageNumbers(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const keep = [...new Set([1, 2, page - 1, page, page + 1, pages - 1, pages])].filter(n => n >= 1 && n <= pages).sort((a, b) => a - b);
  return keep.flatMap((n, i) => (i && n - keep[i - 1] > 1 ? ['…', n] : [n]));
}
/** 在 el 中渲染分頁條（結果不超過最小的每頁條數時不顯示）；翻頁或改每頁條數後調用 onChange。 */
function renderPager(el, total, state, onChange) {
  const pages = Math.max(1, Math.ceil(total / state.size));
  const start = (state.page - 1) * state.size;
  const button = (n, label, attrs = '') => `<button type="button" class="button${n === state.page && !attrs ? ' current' : ''}" data-page="${n}" ${attrs}${n === state.page && !attrs ? ' aria-current="page"' : ''}>${label}</button>`;
  el.innerHTML = total <= state.sizes[0] ? '' : `<nav class="pagination pager" aria-label="${esc(t('分頁'))}">
    <span>${esc(t('顯示 {start}–{end} 條，共 {total} 條', { start: start + 1, end: Math.min(start + state.size, total), total }))}</span>
    <div class="actions">
      <label>${t('每頁條數')} ${select('page-size', state.sizes, state.size, 'data-page-size')}</label>
      ${button(state.page - 1, '‹', `aria-label="${esc(t('上一頁'))}" ${state.page === 1 ? 'disabled' : ''}`)}
      ${pageNumbers(state.page, pages).map(n => (n === '…' ? '<span class="pager-gap">…</span>' : button(n, n))).join('')}
      ${button(state.page + 1, '›', `aria-label="${esc(t('下一頁'))}" ${state.page === pages ? 'disabled' : ''}`)}
    </div>
  </nav>`;
  const changed = () => {
    onChange();
    const top = el.closest('.panel')?.getBoundingClientRect().top;
    if (top < 56) window.scrollBy({ top: top - 68 }); // 換頁後回到表頭（頂欄固定 56px）
  };
  el.onclick = e => {
    const b = e.target.closest('button[data-page]');
    if (!b || b.disabled) return;
    state.page = Number(b.dataset.page);
    changed();
  };
  el.onchange = e => {
    if (!e.target.matches('[data-page-size]')) return;
    state.size = Number(e.target.value);
    state.page = 1;
    changed();
  };
}

async function subjectOptions(force = false) {
  if (!subjectsCache || force) subjectsCache = await get('/api/v1/subjects?limit=1000');
  return `<datalist id="subject-options">${subjectsCache.map(s => `<option value="${esc(s.id)} ${esc(s.name)}">`).join('')}</datalist>`;
}
const parseId = v => String(v || '').trim().split(/\s+/)[0];

function levelBar(counts, keys = ['L0', 'L1', 'L2', 'E1']) {
  const total = keys.reduce((n, k) => n + (counts[k] || 0), 0);
  const seg = keys.map(k => (counts[k] ? `<i class="${k}" style="width:${(counts[k] / Math.max(1, total)) * 100}%" title="${k} ${counts[k]}"></i>` : '')).join('');
  return { bar: `<div class="bar" role="img" aria-label="${keys.map(k => `${k} ${counts[k] || 0}`).join(t('，'))}">${seg}</div>`, text: keys.map(k => `${k} ${counts[k] || 0}`).join(' · '), total };
}

function evidenceCell(v) {
  const e = v?.evidence || {};
  const parts = (e.objectIds || []).map(id => idLink(id));
  if (e.sourceRef) parts.push(evidenceSourceHtml(e.sourceRef));
  if (e.actionId) parts.push(`<span class="cell-sub">${esc(t('校驗：{id}', { id: e.actionId }))}</span>`);
  return parts.join(' ') || `<span class="muted">${t('無證據')}</span>`;
}
const pendingCell = v => (v?.pending ? pill(pendingLabel(v.pending), 'amber') : '');

function rowOps(id, lvl, { full = false } = {}) {
  const ops = [`<a class="text-btn" href="#item/${esc(id)}">${t('詳情')}</a>`];
  if (lvl !== 'E1') ops.push(`<button class="text-btn" data-op="validate" data-id="${esc(id)}">${t('校驗')}</button>`);
  if (isOwner() && (lvl === 'L1' || lvl === 'L0')) ops.push(`<button class="text-btn" data-op="confirm" data-id="${esc(id)}">${lvl === 'L0' ? t('續期') : t('確認')}</button>`);
  if (full) {
    if (lvl === 'L2' || lvl === 'L1') ops.push(`<button class="text-btn" data-op="evidence" data-id="${esc(id)}">${t('補證據')}</button>`);
    if (lvl !== 'E1') ops.push(`<button class="text-btn" data-op="feedback" data-id="${esc(id)}">${t('反饋有誤')}</button>`, `<button class="text-btn" data-op="conflict" data-id="${esc(id)}">${t('登記衝突')}</button>`);
    if (isOwner() && lvl !== 'E1') ops.push(`<button class="text-btn" data-op="invalidate" data-id="${esc(id)}" style="color:var(--danger)">${t('判定失效')}</button>`);
  }
  return `<div class="cell-actions">${ops.join('')}</div>`;
}

// ------------------------------------------------------------------ 條目操作（事件委派）
const OPS = {
  async validate(id, data = {}) {
    const r = await post(`/api/v1/validate/${id}`, data.action ? { actionId: data.action } : {});
    const d = r.data;
    if (d.executionId) return watchExecution(d.executionId, d.deduped ? t('{id} 已有進行中的校驗', { id }) : t('校驗 {id}（RPA）', { id }));
    const outcome = { pass: t('通過 → L0'), mismatch: t('不符 → L1'), missing: t('客體不存在 → 下線'), error: t('無法完成') }[d.outcome] || d.outcome;
    toast(t('{id} 校驗結果：{outcome}。{detail}', { id, outcome, detail: td(d.detail) || '' }), 6000);
    render();
  },
  confirm(id) {
    modal(t('負責人確認 {id}', { id }), `<p class="notice">${t('確認後晉升為 L0（人工驗證），有效期按規則參數計算；到期自動降為 L1 並排入重驗。')}</p>${field(t('確認說明（選填）'), textarea('note', '', `placeholder="${esc(t('例如：已對照口徑文檔 v3 核實'))}"`))}${field(t('有效期（天，選填）'), input('expiryDays', '', `type="number" min="1" placeholder="${esc(t('留空使用預設'))}"`))}`, {
      label: t('確認為 L0'),
      run: async () => { await post(`/api/v1/items/${id}/confirm`, formData($('#dialog-content'))); toast(t('{id} 已確認為 L0', { id })); render(); }
    });
  },
  invalidate(id) {
    modal(t('判定失效 {id}', { id }), `<p class="notice warn">${t('E1 不刪除：保留失效知識和替代者，智能體才能回答「以前是怎樣、現在改成了什麼」。')}</p>${field(t('失效原因'), textarea('reason', '', 'required'))}${field(t('替代者 ID（選填）'), input('replacedBy', '', `placeholder="${esc(t('例如 A-0001'))}"`))}`, {
      label: t('轉為 E1'),
      run: async () => { await post(`/api/v1/items/${id}/invalidate`, formData($('#dialog-content'))); toast(t('{id} 已轉為 E1', { id })); render(); }
    });
  },
  async evidence(id) {
    const objects = await get('/api/v1/objects');
    modal(t('補充證據 {id}', { id }), `<p class="notice">${t('補充客體證據或明確來源後，L2 升為 L1。')}</p>${field(t('證據客體（可多選）'), `<select name="objectIds" multiple size="6">${objects.map(o => `<option value="${esc(o.id)}">${esc(o.id)} ${esc(o.name)}${o.status === '下線' ? esc(t('（下線）')) : ''}</option>`).join('')}</select>`)}${field(t('明確來源（選填）'), input('sourceRef', '', `placeholder="${esc(t('文檔鏈接、評審記錄編號等'))}"`))}`, {
      label: t('提交證據'),
      run: async () => { await post(`/api/v1/items/${id}/evidence`, formData($('#dialog-content'))); toast(t('證據已補充')); render(); }
    });
  },
  feedback(id) {
    modal(t('反饋知識有誤 {id}', { id }), `<p class="notice warn">${t('提交後，若該知識為 L0 將降為 L1 並排入重驗。')}</p>${field(t('哪裡有誤'), textarea('comment', '', 'required'))}${field(t('相關問題（選填）'), input('question'))}`, {
      label: t('提交反饋'),
      run: async () => { await post('/api/v1/feedback', { targetId: id, ...formData($('#dialog-content')) }); toast(t('反饋已提交')); render(); }
    });
  },
  conflict(id) {
    modal(t('登記衝突 {id}', { id }), `<p class="notice warn">${t('雙方都降為 L1，並通知負責人裁決。')}</p>${field(t('與哪條知識矛盾（ID）'), input('b', '', `placeholder="${esc(t('例如 A-0003 或 R-0002'))}" required`))}${field(t('說明'), textarea('note'))}`, {
      label: t('登記衝突'),
      run: async () => { const d = formData($('#dialog-content')); await post('/api/v1/conflicts', { a: id, b: d.b.trim(), note: d.note }); toast(t('衝突已登記')); render(); }
    });
  },
  offline(id) {
    modal(t('標記客體下線 {id}', { id }), `<p class="notice warn">${t('客體下線後，相關綁定轉為 E1；以它為證據的斷言和關係降為 L1，等待負責人處理。')}</p>${field(t('下線原因'), input('reason', '', `required placeholder="${esc(t('表刪除、接口廢棄、文檔作廢…'))}"`))}`, {
      label: t('確認下線'),
      run: async () => { await patch(`/api/v1/objects/${id}`, { status: '下線', reason: formData($('#dialog-content')).reason }); toast(t('{id} 已下線，相關知識已級聯處理', { id })); render(); }
    });
  },
  invoke: id => invokeDialog(id),
  trialFetch: id => invokeDialog(id, { trial: true }),
  async closeFeedback(id) {
    modal(t('關閉反饋 {id}', { id }), field(t('處理結果'), textarea('resolution', '', 'required')), { label: t('關閉'), run: async () => { await post(`/api/v1/feedback/${id}/close`, formData($('#dialog-content'))); render(); } });
  },
  async closeGap(id) {
    modal(t('標記缺口已處理 {id}', { id }), field(t('處理結果'), textarea('resolution', '', `placeholder="${esc(t('已補充主體 / 斷言 …'))}"`)), { label: t('標記已處理'), run: async () => { await post(`/api/v1/gaps/${id}/close`, formData($('#dialog-content'))); render(); } });
  },
  async resolveConflict(id) {
    const c = (await get('/api/v1/conflicts')).find(x => x.id === id);
    const [a, b] = await Promise.all([get(`/api/v1/items/${c.a}`), get(`/api/v1/items/${c.b}`)]);
    const desc = x => longText(x.content || (x.kind === 'relation' ? `${x.fromSubject?.name} –${tv(x.type, 'rel')}→ ${x.toSubject?.name}` : x.objectId));
    modal(t('裁決衝突 {id}', { id }), `<p class="notice">${t('勝出方回到 L0（負責人確認），另一方轉為 E1 並指向勝出方。')}</p><label class="check"><input type="radio" name="winner" value="${esc(c.a)}" checked> <span class="check-text">${esc(c.a)}${t('：')}${desc(a)}</span></label><label class="check"><input type="radio" name="winner" value="${esc(c.b)}"> <span class="check-text">${esc(c.b)}${t('：')}${desc(b)}</span></label>${field(t('裁決理由'), textarea('reason'))}`, {
      label: t('提交裁決'),
      run: async () => { const winner = $('#dialog-content input[name=winner]:checked').value; await post(`/api/v1/conflicts/${id}/resolve`, { winner, reason: $('#dialog-content textarea').value }); toast(t('已裁決')); render(); }
    });
  }
};

OPS.viewEvidenceSource = (_id, data) => {
  const info = evidenceSourceInfo(data.sourceRef);
  if (!info) return;
  modal(t('證據來源'), `${info.href ? `<p><a href="${esc(info.href)}" target="_blank" rel="noopener noreferrer">${esc(t('打開原始來源'))} ↗</a></p>` : ''}<label class="field"><span>${t('完整來源')}</span><textarea class="evidence-source-full" readonly rows="5">${esc(info.text)}</textarea></label>`, { label: t('複製來源'), run: async () => { await copy(info.text); return true; } });
};
OPS.copyEvidenceSource = (_id, data) => copy(data.sourceRef);
OPS.copyValue = (_id, _data, button) => copy(button.closest('.value-block').querySelector('pre').textContent);

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-op]');
  if (!b || !OPS[b.dataset.op]) return;
  e.preventDefault();
  b.disabled = true;
  try { await OPS[b.dataset.op](b.dataset.id, b.dataset, b); } catch (err) { showError(err); } finally { b.disabled = false; }
});

// ------------------------------------------------------------------ 頁面
const PAGES = {};
registerDocPages(PAGES, { me: () => me, render: () => render(), title: NAV.title, schema: () => schema, subjectOptions: () => subjectOptions(true) });
const pageCtx = {
  me: () => me, schema: () => schema, render: () => render(), isOwner, setActions, content, copy,
  rowOps, evidenceCell, pendingCell, pendingLabel, levelBar, domainName, subjectOptions: () => subjectOptions(true), assertionDialog, bindingDialog, relationDialog, aiDraftDialog, watchExecution,
  statusPill: s => statusPill(s), mapText, ITEM_KIND_SHORT, docNoteHtml, objectDialog, ago, idLink, myName
};
registerSubjectPages(PAGES, pageCtx);
registerListPages(PAGES, pageCtx);
registerUsecasePages(PAGES, { me: () => me, schema: () => schema });
registerPowerPages(PAGES, { ...pageCtx, ROLE_TEXT, OPS });
registerPublicQaPages(PAGES, { me: () => me, render: () => render(), setActions, content });

PAGES.dashboard = async () => {
  const [o, fc] = await Promise.all([get('/admin/api/overview'), get('/api/v1/subjects/facets?view=all&pivot=domain').catch(() => null)]);
  const h = o.health;
  setActions(`<a class="button" href="#playground">${t('問答測試')}</a>${me.isAdmin ? `<button class="button" id="run-expiry">${t('執行到期檢查')}</button>` : ''}<a class="button primary" href="#subjects">${t('管理知識')}</a>`);
  const empty = !h.totals.subjects;
  // 指標卡可點（設計 §13）：L0 覆蓋率 → 高頻未達 L0；待重驗數 → 狀態「待重驗」
  const stat = (label, value, sub, hint, href) => `<${href ? `a href="${href}"` : 'section'} class="panel stat${href ? ' stat-link' : ''}"><small>${label}</small><div class="value">${value}${sub ? `<small>${sub}</small>` : ''}</div><p>${hint}</p></${href ? 'a' : 'section'}>`;
  const lv = h.levels;
  const linkBar = (counts, keys, href) => {
    const total = keys.reduce((n, k) => n + (counts[k] || 0), 0);
    return `<div class="bar bar-links" role="group" aria-label="${esc(keys.map(k => `${k} ${counts[k] || 0}`).join(t('，')))}">${keys.map(k => (counts[k] ? `<a class="${k}" href="${href(k)}" style="width:${(counts[k] / Math.max(1, total)) * 100}%" title="${k} ${counts[k]}" aria-label="${k} ${counts[k]}"></a>` : '')).join('')}</div>`;
  };
  const bars = [[t('nav|主體'), lv.subject, ['L0', 'L1', 'L2'], k => `#subjects?view=all&level=${k}`], [t('nav|客體綁定'), lv.binding, undefined, null], [t('nav|斷言'), lv.assertion, undefined, k => `#assertions?view=all&level=${k}`], [t('nav|關係'), lv.relation, undefined, k => `#relations?view=all&level=${k}`]].map(([n, c, keys, href]) => {
    const b = levelBar(c, keys);
    return `<div class="bar-row"><span>${n}</span>${href ? linkBar(c, keys || ['L0', 'L1', 'L2', 'E1'], href) : b.bar}<small class="muted">${b.text}</small></div>`;
  }).join('');
  const mx = fc?.matrix;
  const cellLink = (n, q) => (n ? `<a href="#subjects?view=all&${q}">${n}</a>` : '<span class="muted">0</span>');
  const matrixPanel = mx ? panel(t('領域 × 層級'), table([t('領域'), '#' + t('主體'), t('分佈'), 'L0', 'L1', 'L2', t('待重驗')], mx.rows.filter(r => r.total).map(r => `<tr><td>${esc(domainName(schema.domains.find(d => d.code === r.key) || { code: r.key, name: '' }))}</td><td class="numeric">${cellLink(r.total, `domain=${encodeURIComponent(r.key)}`)}</td><td style="min-width:120px">${levelBar(r, ['L0', 'L1', 'L2']).bar}</td>${['L0', 'L1', 'L2'].map(l => `<td class="numeric">${cellLink(r[l], `domain=${encodeURIComponent(r.key)}&level=${l}`)}</td>`).join('')}<td class="numeric">${r.pending ? `<a href="#subjects?view=all&domain=${encodeURIComponent(r.key)}&state=pending" class="badge red">${r.pending}</a>` : '0'}</td></tr>`), t('還沒有主體')), `<a class="text-btn" href="#subjects?mode=matrix&rows=domain">${t('完整矩陣')}</a>`) : '';
  const git = o.git;
  const emptyHint = me.isAdmin
    ? t('知識庫目前為空。可在 <a href="#repo">設定 › 知識倉庫</a> 配置 Git 倉庫並載入庫存域示例資料，或讓三方智能體按 <a href="#prompt">智能體教程</a> 提交知識。')
    : t('知識庫目前為空。可讓三方智能體按 <a href="#prompt">智能體教程</a> 提交知識。');
  content().innerHTML = `${empty ? `<div class="notice warn" style="margin-bottom:12px">${emptyHint}</div>` : ''}
  <div class="four-col${h.dynamicFetch ? ' has-five' : ''}">
    ${stat(t('L0 覆蓋率'), pct(h.l0Coverage.value), h.l0Coverage.total ? `${h.l0Coverage.covered}/${h.l0Coverage.total}` : '', esc(h.l0Coverage.basis), '#subjects?view=hot')}
    ${stat(t('待重驗數'), h.pendingRevalidation.value, t('條'), Object.entries(h.pendingRevalidation.byReason).map(([k, v]) => `${mapText(PENDING_SHORT, k)} ${v}`).join(' · ') || t('已到期降級、尚未重驗的條目'), '#subjects?view=all&state=pending')}
    ${stat(t('未收錄查詢數'), h.uncoveredQueries.value, t('近 {n} 天', { n: h.windowDays }), t('累計 {total} 次 · 未處理缺口 {gaps} 個', { total: h.uncoveredQueries.total, gaps: h.uncoveredQueries.openGaps }), '#gaps')}
    ${stat(t('L0 錯誤反饋數'), h.l0ErrorFeedback.value, t('近 {n} 天', { n: h.windowDays }), t('累計 {total} 次 · 應趨近於 0', { total: h.l0ErrorFeedback.total }), '#feedback')}
    ${h.dynamicFetch ? stat(t('動態問題取值率'), pct(h.dynamicFetch.value), h.dynamicFetch.total ? `${h.dynamicFetch.fetched}/${h.dynamicFetch.total}` : '', t('近 {n} 天的動態問題裡，取到實時值的比例；取不到的看缺口「缺取值 Action」', { n: h.windowDays }), '#gaps?reason=missing_fetch') : ''}
  </div>
  <div class="two-col" style="margin-top:12px">
    <div class="stack">
      ${panel(t('有效性層級分佈'), `<div class="panel-body">${bars}</div>`, `<a class="text-btn" href="#levels">${t('層級說明')}</a>`)}
      ${matrixPanel}
      ${panel(t('高頻主體'), table([t('主體'), t('類型'), '#' + t('使用次數'), t('綜合層級'), t('有 L0 知識')], h.topSubjects.map(s => `<tr><td>${idLink(s.id)} ${esc(s.name)}</td><td>${esc(tv(s.type))}</td><td class="numeric">${s.usage}</td><td>${level(s.level)}</td><td>${s.hasL0 ? pill(t('是'), 'green') : pill(t('否'), 'amber')}</td></tr>`), t('尚無使用記錄：智能體通過消費型 API 提問後會累計')), `<a class="text-btn" href="#queue">${t('重驗隊列')}</a>`)}
    </div>
    <div class="stack">
      ${panel(t('知識倉庫'), `<div class="panel-body"><dl class="kv">
        <dt>${t('遠端')}</dt><dd>${esc(git.remote || t('未配置（本地倉庫）'))}</dd>
        <dt>${t('分支 / HEAD')}</dt><dd>${esc(git.branch)} · <span class="mono">${esc(git.head || '—')}</span></dd>
        <dt>${t('認證')}</dt><dd>${esc(authText(git.auth) || '—')}</dd>
        <dt>${t('最近拉取')}</dt><dd>${ago(git.lastPullAt)}</dd><dt>${t('最近推送')}</dt><dd>${ago(git.lastPushAt)}</dd>
        <dt>${t('狀態')}</dt><dd>${git.lastError ? `<span class="badge red">${t('同步異常')}</span> <span class="cell-sub">${esc(git.lastError)}</span>` : `<span class="badge green">${t('正常')}</span>`}${git.loadErrors?.length ? ` <span class="badge amber">${esc(t('{n} 個檔案無法解析', { n: git.loadErrors.length }))}</span>` : ''}</dd>
        <dt>${t('自然語言')}</dt><dd>${o.llm.enabled ? `OpenRouter · ${esc(o.llm.model)}` : t('未配置（使用規則模板）')}</dd>
      </dl></div>`, me.isAdmin ? `<a class="text-btn" href="#repo">${t('設定')}</a>` : '')}
      ${docsDashboardPanel(h.documents)}
      <div id="qa-dash"></div>
      ${panel(t('知識規模'), `<div class="panel-body"><dl class="kv">${[[t('規範主體'), h.totals.subjects], [t('nav|別名'), h.totals.aliases], [t('nav|斷言'), h.totals.assertions], [t('nav|客體'), h.totals.objects], [t('nav|關係'), h.totals.relations], [t('Action / 管道'), `${h.totals.actions} / ${h.totals.pipelines}`], [t('未裁決衝突'), h.totals.openConflicts], [t('未處理反饋'), h.totals.openFeedback]].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></div>`)}
      ${panel(t('最近提交'), `<div class="panel-body"><ul class="timeline">${o.log.map(l => `<li><strong>${esc(l.subject)}</strong><span class="cell-sub">${esc(td(l.author))} · ${ago(l.date)} · <span class="mono">${esc(l.hash)}</span></span></li>`).join('') || `<li>${t('尚無提交')}</li>`}</ul></div>`, `<a class="text-btn" href="#changes">${t('全部')}</a>`)}
    </div>
  </div>`;
  publicQaDashboardPanel(me).then(html => { const el = $('#qa-dash'); if (el) el.outerHTML = html; }).catch(() => {});
  $('#run-expiry')?.addEventListener('click', async () => { const r = await post('/admin/api/maintenance/expiry'); toast(t('到期檢查完成：{n} 條降為 L1', { n: r.data.expired.length })); render(); });
};

PAGES.changes = async () => {
  const log = await get('/admin/api/log?limit=150');
  const isDoc = l => /^\[(文檔|附件)\]/.test(l.subject || '');
  const isBatch = l => /^\[(批量|撤銷)\]/.test(l.subject || '');
  const canUndo = me.isAdmin || me.role !== 'consumer';
  const undoCell = l => (l.batch ? (l.batch.undoneBy ? `<span class="muted small">${esc(t('已撤銷（{commit}）', { commit: l.batch.undoneBy.slice(0, 7) }))}</span>` : canUndo ? `<button type="button" class="text-btn" data-undo="${esc(l.hash)}">${t('撤銷')}</button>` : '') : '');
  const filters = { docs: isDoc, knowledge: l => !isDoc(l), batch: isBatch };
  const rows = filter => log.filter(l => !filters[filter] || filters[filter](l)).map(l => `<tr><td class="mono">${esc(l.hash)}</td><td>${esc(td(l.author))}<span class="cell-sub">${esc(l.email)}</span></td><td>${fmtTime(l.date)}</td><td class="wrap">${esc(l.subject)}</td><td>${undoCell(l)}</td></tr>`);
  const head = [t('commit|提交'), t('作者'), t('時間'), t('說明'), ''];
  const initial = new URLSearchParams(location.hash.split('?')[1] || '').get('filter') || '';
  content().innerHTML = panel(t('提交記錄（{n}）', { n: log.length }), `<div class="toolbar"><label>${t('顯示')} ${select('filter', [['', t('全部')], ['batch', t('只看批量')], ['docs', t('只看文檔')], ['knowledge', t('不含文檔')]], initial, 'id="f-commits"')}</label><small class="muted">${t('批量整理（負責人、標籤、重要性、出錯代價、有效期）可以撤銷：寫一個反向提交，批量之後又被改過的主體跳過。')}</small></div><div id="commit-table">${table(head, rows(initial), t('尚無提交'))}</div>`);
  $('#f-commits').onchange = e => ($('#commit-table').innerHTML = table(head, rows(e.target.value), t('尚無提交')));
  $('#commit-table').onclick = e => {
    const b = e.target.closest('[data-undo]');
    if (!b) return;
    const l = log.find(x => x.hash === b.dataset.undo);
    modal(t('撤銷批量'), `<p>${esc(l.subject)}</p><p class="notice">${t('寫一個反向提交，把這些主體的這些欄位改回原值；批量之後又被改過的主體跳過並說明。不改 Git 歷史。')}</p>`, { label: t('撤銷'), run: () => undoBatch(l.hash, () => render()) });
  };
};

const realtimePanel = actions => {
  const html = realtimeSectionHtml(actions, { owner: isOwner() });
  return html ? panel(t('實時查詢'), `<div class="panel-body stack-sm">${html}<p class="muted small">${esc(t('動態值不存儲：問答時用這些取值 Action 實時讀數據。'))}</p></div>`) : '';
};
const actionLibrary = actions => actions.filter(a => a.kind !== '取值').map(a => `<div class="library-item"><div><strong>${esc(a.name)}</strong><span class="cell-sub">${esc(a.id)} · ${esc(tv(a.kind, 'act'))}</span></div>${a.kind === '取值' ? `<button class="button" data-op="invoke" data-id="${esc(a.id)}">${t('實時取值')}</button>` : pill(tv('校驗', 'act'), 'blue')}</div>`).join('');
const statusPill = status => (status === '下線' ? vpill('下線', 'red') : vpill('在用', 'green'));

// 主體頁（設計 §11）：列表上下文條、標題行、待處理條、區塊導航（1–6）、行內編輯、E1 收起、j/k 到上一個下一個。
PAGES.subject = async ({ param }) => {
  const [id, query] = String(param || '').split('?');
  const jump = new URLSearchParams(query || '').get('sec');
  const [card, history, graph] = await Promise.all([get(`/api/v1/subjects/${id}`), get(`/api/v1/subjects/${id}/history`), get(`/api/v1/graph?focus=${encodeURIComponent(id)}&depth=1`)]);
  const s = card.subject;
  pushRecent('subjects', s.id);
  const ctxBar = subjectContext(s.id);
  setHeading(s.name, s.definition || '', `${t('知識庫')} › ${t('主體')} › ${s.id}`);
  document.title = `${s.name} · ${NAV.title}`;
  $('#title').insertAdjacentHTML('beforeend', ` <span class="title-chips">${tag(s.id)}${s.type === '別名' ? pill(t('別名')) : level(s.level)}${importance(s.importance, true)}<span class="badge">${esc(tv(s.type))} · ${esc(s.domain)}</span></span>`);
  const canWrite = me.isAdmin || me.role !== 'consumer';
  const moreMenu = items => `<details class="menu"><summary class="button">${t('更多')}</summary><div class="menu-list">${items}</div></details>`;
  if (s.type === '別名') {
    setActions(me.isAdmin ? moreMenu(`<button type="button" id="del-subject" style="color:var(--danger)">${t('刪除')}</button>`) : '');
    content().innerHTML = `${ctxBar.html}<div class="two-col"><div class="stack">${panel(t('別名'), `<div class="panel-body"><dl class="kv"><dt>ID</dt><dd>${tag(s.id)}</dd><dt>${t('類型')}</dt><dd>${t('別名')}</dd><dt>${t('指向')}</dt><dd>${card.alias.targets.map(x => `${idLink(x.id)} ${esc(x.name)}`).join('<br>') || '—'}</dd></dl><p class="notice ${card.alias.ambiguous ? 'warn' : ''}" style="margin-top:10px">${esc(card.alias.guidance)}</p></div>`)}</div><div id="sec-history">${panel(t('版本歷史'), historyHtml(history))}</div></div>`;
    subjectPageKeys({ id: s.id, ctx: ctxBar, sections: [{ id: 'sec-history', label: t('版本歷史') }] });
  } else {
    setActions(`<a class="button" href="#graph/${esc(s.id)}">${t('在圖譜中查看')}</a>${moreMenu(`${canWrite ? `<button type="button" id="edit-subject">${t('編輯')} ${kbd('e')}</button>` : ''}<button type="button" id="copy-id">${t('複製主體 ID')} ${kbd('y')}</button>${me.isAdmin ? `<button type="button" id="del-subject" style="color:var(--danger)">${t('刪除')}</button>` : ''}`)}${canWrite ? `<details class="menu" id="new-menu"><summary class="button primary">+ ${t('新增')} ${kbd('n')}</summary><div class="menu-list"><button type="button" id="add-assertion">${t('斷言')}</button><button type="button" id="add-binding">${t('綁定客體')}</button><button type="button" id="add-relation">${t('關係')}</button><button type="button" id="add-alias">${t('別名')}</button><button type="button" id="add-doc">${t('為這個主體寫文檔')}</button></div></details>` : ''}`);
    const assertionRow = a => `<tr><td>${idLink(a.id)}</td><td>${esc(tv(a.type))}</td><td class="wrap">${longText(a.content)}${a.structured ? `<span class="cell-sub mono">${esc(a.structured.key)} = ${longText(structuredValueText(a.structured.value))}</span>` : ''}${a.level === 'E1' ? `<span class="cell-sub">${esc(t('失效原因：{reason}', { reason: td(a.invalidReason) || '—' }))}${a.replacedBy ? `${t('；替代者 ')}${idLink(a.replacedBy)}` : ''}</span>` : ''}</td><td>${level(a.level)} ${pendingCell(a.validity)}</td><td class="wrap">${evidenceCell(a.validity)}</td><td>${rowOps(a.id, a.level)}</td></tr>`;
    const verifyText = v => (v.method === 'auto' ? t('Action 校驗（{by}）', { by: v.verifiedBy || '' }) : v.method === 'manual' ? t('負責人確認（{by}）', { by: v.verifiedBy || '' }) : v.method === 'delegated' ? t('授權確認（{by}）', { by: v.verifiedBy || '' }) : t('未驗證'));
    const bindingRows = card.bindings.map(b => `<tr><td>${idLink(b.id)}</td><td class="wrap">${idLink(b.object.id)} ${esc(b.object.name)}<span class="cell-sub">${esc(tv(b.object.category))} · ${esc(tv(b.object.kind) || '')} ${b.object.locator ? '· ' + esc(b.object.locator) : ''}</span></td><td>${statusPill(b.object.status)}</td><td>${level(b.level)} ${pendingCell(b.validity)}</td><td>${esc(verifyText(b.validity))}<span class="cell-sub">${b.validity.expiresAt ? esc(t('有效期至 {date}', { date: fmtTime(b.validity.expiresAt) })) : ''}</span></td><td>${rowOps(b.id, b.level)}</td></tr>`);
    const relRow = (r, dir) => `<tr><td>${idLink(r.id)}</td><td>${dir === 'out' ? `<strong>${esc(s.name)}</strong>` : `${idLink(r.from.id)} ${esc(r.from.name)}`}</td><td>${vpill(r.type, 'blue', 'rel')}${r.note ? `<div class="muted rel-note">${esc(r.note)}</div>` : ''}</td><td>${dir === 'out' ? `${idLink(r.to.id)} ${esc(r.to.name)}` : `<strong>${esc(s.name)}</strong>`}</td><td>${level(r.level)} ${pendingCell(r.validity)}</td><td>${rowOps(r.id, r.level)}</td></tr>`;
    const relCount = card.relations.outgoing.length + card.relations.incoming.length;
    // 待處理條：這個主體所有待重驗的條目，每條帶就地操作；處理完自動消失
    const pendingItems = [
      ...card.assertions.map(a => ({ id: a.id, level: a.level, v: a.validity, kind: 'assertion', text: a.content })),
      ...card.bindings.map(b => ({ id: b.id, level: b.level, v: b.validity, kind: 'binding', text: `${b.object.id} ${b.object.name || ''}` })),
      ...card.relations.outgoing.map(r => ({ id: r.id, level: r.level, v: r.validity, kind: 'relation', text: `${s.name} –${tv(r.type, 'rel')}→ ${r.to.name}` })),
      ...card.relations.incoming.map(r => ({ id: r.id, level: r.level, v: r.validity, kind: 'relation', text: `${r.from.name} –${tv(r.type, 'rel')}→ ${s.name}` }))
    ].filter(x => x.v?.pending);
    const pendingStrip = pendingItems.length ? `<section class="panel pending-strip" aria-label="${esc(t('待處理'))}"><div class="panel-header"><h2>${esc(t('待處理（{n}）', { n: pendingItems.length }))}</h2><span class="muted small">${t('處理完會自動消失')}</span></div><div class="panel-body stack-sm">${pendingItems.map(p => `<div class="pending-row"><div class="grow">${idLink(p.id)} <span class="muted small">${esc(mapText(ITEM_KIND_SHORT, p.kind))}</span> ${pill(pendingLabel(p.v.pending), 'amber')}<span class="cell-sub">${longText(p.text)}</span></div>${rowOps(p.id, p.level)}</div>`).join('')}</div></section>` : '';
    const docs = card.documents || [];
    const e1Count = card.assertions.filter(a => a.level === 'E1').length;
    const sections = [
      { id: 'subject-assertions', label: t('斷言'), n: card.assertions.length - e1Count },
      { id: 'sec-bindings', label: t('客體綁定'), n: card.bindings.length },
      { id: 'sec-relations', label: t('關係'), n: relCount },
      { id: 'sec-docs', label: t('文檔'), n: docs.length },
      ...(card.usecases?.length ? [{ id: 'sec-usecases', label: t('用例'), n: new Set(card.usecases.map(u => u.docId)).size }] : []),
      { id: 'sec-graph', label: t('一跳鄰域'), n: null },
      { id: 'sec-history', label: t('歷史'), n: history.length }
    ];
    const tabs = `<nav class="sec-tabs" aria-label="${esc(t('區塊'))}">${sections.map((x, i) => `<a href="#subject/${esc(s.id)}?sec=${x.id}" data-sec="${x.id}">${esc(x.label)}${x.n !== null ? ` <small>${x.n}</small>` : ''} <kbd>${i + 1}</kbd></a>`).join('')}</nav>`;
    const editable = (k, html, label) => (canWrite ? `<button type="button" class="inline-edit" data-inline="${k}" title="${esc(t('點擊修改'))}" aria-label="${esc(t('修改{name}', { name: label }))}">${html} <span class="pen" aria-hidden="true">✎</span></button>` : html);
    const info = `<dl class="kv" id="subject-info"><dt>ID</dt><dd>${tag(s.id)}</dd><dt>${t('類型 / 領域')}</dt><dd>${esc(tv(s.type))} · ${esc(s.domain)}</dd><dt>${t('綜合層級')}</dt><dd>${level(s.level)}<span class="cell-sub">${esc(s.levelNote)}</span></dd>
      <dt>${t('定義')}</dt><dd data-field="definition">${editable('definition', longText(s.definition || t('（未填寫定義）')), t('定義'))}</dd>
      <dt>${t('負責人')}</dt><dd data-field="owner">${editable('owner', esc(s.owner || '—'), t('負責人'))}</dd>
      ${s.importance || canWrite ? `<dt>${t('重要性')}</dt><dd data-field="importance">${editable('importance', importance(s.importance) || `<span class="muted">${t('設定等級')}</span>`, t('重要性'))}</dd>` : ''}
      <dt>${t('出錯代價')}</dt><dd data-field="errorCost">${editable('errorCost', `${s.errorCost} / 5`, t('出錯代價'))}</dd>
      <dt>${t('標籤')}</dt><dd data-field="tags">${editable('tags', (s.tags || []).map(x => `<span class="tag-chip">${esc(x)}</span>`).join(' ') || '—', t('標籤'))}</dd>
      <dt>${t('別名')}</dt><dd>${card.aliases.map(a => `${idLink(a.id, a.name)}${a.ambiguous ? ` <span class="badge amber">${t('多義')}</span>` : ''}`).join(' ') || '—'}${canWrite ? ` <button type="button" class="text-btn" id="add-alias-inline">+ ${t('別名')}</button>` : ''}</dd>
      <dt>${t('更新')}</dt><dd>${fmtTime(s.updatedAt)}</dd></dl>`;
    // 保留 main 的左欄佈局，同時保留工作台的區塊定位與行內編輯。
    content().innerHTML = `${ctxBar.html}${pendingStrip}<div id="qa-membership"></div>${tabs}<div class="two-col subject-overview"><div class="stack">
        <div id="sec-bindings" class="sec-anchor">${panel(t('客體綁定（{n}）', { n: card.bindings.length }), table(['ID', t('客體'), t('狀態'), t('層級'), t('驗證'), t('操作')], bindingRows, t('尚無客體綁定：綜合層級為 L2')), `<span class="muted" style="font-size:11px">${t('綜合層級 = 有效綁定中的最高層級')}</span>`)}</div>
        <div id="sec-relations" class="sec-anchor">${panel(t('關係（{n}）', { n: relCount }), table(['ID', t('起點'), t('關係'), t('終點'), t('層級'), t('操作')], [...card.relations.outgoing.map(r => relRow(r, 'out')), ...card.relations.incoming.map(r => relRow(r, 'in'))], t('尚無關係')))}</div>
        <div id="sec-docs" class="sec-anchor">${subjectDocsPanel(s, docs)}</div>
        ${card.usecases?.length ? `<div id="sec-usecases" class="sec-anchor">${subjectUsecasesPanel(card.usecases)}</div>` : ''}
        <div id="subject-assertions" class="sec-anchor">${panel(t('斷言（{n}）', { n: card.assertions.length }), `<div id="subject-assertion-table"></div><p class="e1-fold" id="e1-fold" hidden></p><div id="subject-assertion-pager"></div>`, `<label class="panel-filter">${t('層級')}${select('assertion-level', [['active', t('有效斷言')], ['all', t('全部斷言')], 'L0', 'L1', 'L2', 'E1'], 'active', 'id="assertion-level" aria-controls="subject-assertion-table"')}</label>`, 'subject-assertions')}</div>
      </div><div class="stack">
        ${panel(t('主體資訊'), `<div class="panel-body">${info}</div>`)}
        ${realtimePanel(card.actions)}
        ${panel(t('可用 Action'), `<div class="panel-body stack-sm">${actionLibrary(card.actions) || `<p class="muted">${t('綁定的客體沒有配置校驗 Action。')}</p>`}${card.dynamicValueNote ? `<p class="notice">${esc(card.dynamicValueNote)}</p>` : ''}</div>`)}
        <div id="sec-graph" class="sec-anchor">${panel(t('一跳鄰域'), `<div id="mini-graph"></div>`)}</div>
        <div id="sec-history" class="sec-anchor">${panel(t('版本歷史'), historyHtml(history))}</div>
      </div></div>`;
    if (me.isAdmin || me.role !== 'consumer') qaMembershipHtml(s.id).then(html => { const el = $('#qa-membership'); if (el) el.innerHTML = html; });
    const paging = { page: 1, size: 10, sizes: [10, 20, 50] };
    let assertionLevel = 'active';
    const filteredAssertions = () => card.assertions.filter(a => assertionLevel === 'all' || (assertionLevel === 'active' ? a.level !== 'E1' : a.level === assertionLevel)).sort(compareDdlCommentsFirst);
    const renderAssertions = () => {
      const assertions = filteredAssertions();
      $('#subject-assertions h2').textContent = t('斷言（{n}）', { n: assertions.length });
      $('#subject-assertion-table').innerHTML = table(['ID', t('類型'), t('內容'), t('層級'), t('證據'), t('操作')], pageSlice(assertions, paging).map(assertionRow), card.assertions.length ? t('沒有相符項目') : t('尚無斷言。約束類斷言（否定性知識、邊界情況）最容易被智能體用常識補錯，建議優先收集。'));
      renderPager($('#subject-assertion-pager'), assertions.length, paging, renderAssertions);
      // E1 收起：預設只顯示有效斷言，失效的收成一行
      const fold = $('#e1-fold');
      fold.hidden = !(assertionLevel === 'active' && e1Count);
      fold.innerHTML = fold.hidden ? '' : `${esc(t('另有 {n} 條失效（E1）斷言', { n: e1Count }))} · <button type="button" class="text-btn" id="show-e1">${t('顯示')}</button>`;
    };
    $('#assertion-level').onchange = e => {
      assertionLevel = e.target.value;
      paging.page = 1;
      renderAssertions();
    };
    $('#e1-fold').onclick = e => { if (e.target.closest('#show-e1')) { assertionLevel = 'all'; $('#assertion-level').value = 'all'; paging.page = 1; renderAssertions(); } };
    renderAssertions();
    renderNeighborhood($('#mini-graph'), graph, { focus: s.id, onSelect: id => { if (id !== s.id) location.hash = `subject/${id}`; } });
    const closeMenus = () => $$('#page-actions details[open]').forEach(d => d.removeAttribute('open'));
    const edit = () => { closeMenus(); subjectDialog({ ...s }); };
    const actions = {
      'edit-subject': edit,
      'copy-id': () => { closeMenus(); copy(s.id); },
      'add-assertion': () => { closeMenus(); assertionDialog(s, card); },
      'add-binding': () => { closeMenus(); bindingDialog(s); },
      'add-relation': () => { closeMenus(); relationDialog({ from: `${s.id} ${s.name}` }); },
      'add-alias': () => { closeMenus(); subjectDialog(null, { type: '別名', domain: s.domain, aliasOf: [s.id] }); },
      'add-doc': () => { closeMenus(); openNewDoc({ subjects: [s.id] }).catch(showError); }
    };
    $('#page-actions').onclick = e => { const b = e.target.closest('button[id]'); if (b && actions[b.id]) actions[b.id](); };
    $('#add-alias-inline')?.addEventListener('click', actions['add-alias']);
    $('#subject-info').onclick = e => { const b = e.target.closest('[data-inline]'); if (b) inlineEdit(s, b.dataset.inline, b.closest('dd')); };
    $('.sec-tabs').onclick = e => {
      const a = e.target.closest('[data-sec]');
      if (!a) return;
      e.preventDefault();
      document.getElementById(a.dataset.sec)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    subjectPageKeys({
      id: s.id, ctx: ctxBar, sections,
      onEdit: canWrite ? edit : null,
      onNew: canWrite ? () => { const m = $('#new-menu'); m.open = true; m.querySelector('.menu-list button')?.focus(); } : null
    });
    if (canWrite && new URLSearchParams(query || '').get('new') === 'assertion') assertionDialog(s, card);
    if (jump) requestAnimationFrame(() => document.getElementById(jump === 'docs' ? 'sec-docs' : jump === 'assertions' ? 'subject-assertions' : jump.startsWith('sec-') || jump === 'subject-assertions' ? jump : `sec-${jump}`)?.scrollIntoView({ block: 'start' }));
  }
  $('#del-subject')?.addEventListener('click', () => modal(t('刪除主體 {id}', { id: s.id }), `<p class="notice warn">${t('刪除會同時移除相關關係，僅用於清理錯誤錄入。正常情況請把知識轉為 E1（E1 不刪除）。')}</p>`, { label: t('確認刪除'), run: async () => { await del(`/api/v1/subjects/${s.id}`); location.hash = 'subjects'; } }));
};

/** 主體資訊的行內修改：Enter 保存、Esc 取消；一次一個提交。 */
function inlineEdit(s, field, dd) {
  if (dd.querySelector('input, textarea')) return;
  const old = field === 'tags' ? (s.tags || []).join(', ') : field === 'errorCost' ? String(s.errorCost ?? 3) : s[field] || '';
  const before = dd.innerHTML;
  dd.innerHTML = field === 'importance'
    ? `${select('importance', importanceOptions(), old, `class="inline-input" aria-label="${esc(t('重要性'))}"`)}<small class="muted">${t('選好即保存；用鍵盤時按 Enter 保存 · Esc 取消')}</small>`
    : field === 'definition'
    ? `<textarea class="inline-input" rows="3" aria-label="${esc(t('定義'))}">${esc(old)}</textarea><small class="muted">${t('Enter 保存 · Shift+Enter 換行 · Esc 取消')}</small>`
    : `<input class="inline-input" ${field === 'errorCost' ? 'type="number" min="1" max="5"' : ''} value="${esc(old)}" aria-label="${esc(field)}"><small class="muted">${t('Enter 保存 · Esc 取消')}</small>`;
  const box = dd.querySelector('.inline-input');
  box.focus();
  box.select?.();
  let done = false;
  const finish = async save => {
    if (done) return;
    done = true;
    const v = box.value.trim();
    if (!save || v === old) { dd.innerHTML = before; return; }
    try {
      const body = field === 'tags' ? { tags: v.split(/[,，、]/).map(x => x.trim()).filter(Boolean) } : field === 'errorCost' ? { errorCost: Number(v) } : field === 'importance' ? { importance: v || null } : { [field]: v };
      await patch(`/api/v1/subjects/${s.id}`, body);
      toast(t('已保存'));
      render();
    } catch (err) { dd.innerHTML = before; showError(err); }
  };
  box.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !(field === 'definition' && e.shiftKey)) { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  box.addEventListener('blur', () => finish(false));
  if (field === 'importance') saveOnPick(box, () => finish(true));
}

function historyHtml(history) {
  if (!history.length) return `<div class="panel-body muted">${t('尚無提交')}</div>`;
  const groups = groupHistory(history);
  const meta = (l, hash = true) => `<span class="cell-sub">${esc(td(l.author))} · ${fmtTime(l.date)}${hash ? ` · <span class="mono">${esc(l.hash)}</span>` : ''}</span>`;
  const entryHtml = group => {
    const first = group.entries[0];
    if (group.entries.length > 1) {
      const title = group.operation === 'invalidate' ? t('批量失效 · {n} 次提交', { n: group.entries.length }) : t('批量確認 · {n} 次提交', { n: group.entries.length });
      return `<li><details class="history-entry"><summary><strong class="history-title">${esc(title)}</strong>${meta(first, false)}</summary><ul class="history-raw">${group.entries.map(l => `<li><p>${esc(l.subject)}</p>${meta(l)}</li>`).join('')}</ul></details></li>`;
    }
    const title = `<strong class="history-title">${esc(first.subject)}</strong>${meta(first)}`;
    return `<li><details class="history-entry"><summary>${title}</summary><p class="history-message">${esc(first.subject)}</p></details></li>`;
  };
  return `<div class="panel-body subject-history"><p class="history-caption muted">${esc(t('最近 {n} 次提交，連續重複操作已合併', { n: history.length }))}</p><ul class="timeline">${groups.slice(0, 3).map(entryHtml).join('')}</ul>${groups.length > 3 ? `<details class="history-older"><summary>${esc(t('更早記錄（{n} 組）', { n: groups.length - 3 }))}</summary><ul class="timeline">${groups.slice(3).map(entryHtml).join('')}</ul></details>` : ''}</div>`;
}

async function assertionDialog(s, card) {
  const sc = schema;
  const bound = card.bindings.filter(b => b.level !== 'E1');
  modal(t('新增斷言 · {name}', { name: s.name }), `<p class="notice">${t('你的提交：附客體證據最高 L1，無證據只能 L2。L0 只能通過 Action 校驗或負責人確認晉升。')}</p>
    ${field(t('類型'), select('type', Object.entries(sc.assertionTypes).map(([k, v]) => [k, `${tv(k)} — ${v}`]), '定義'))}
    ${field(t('內容（一條只說一件事）'), textarea('content', '', 'required'))}
    <div class="field-pair">${field(t('結構化鍵（選填）'), input('key', '', 'placeholder="reserve.ttl"'))}${field(t('結構化值（選填）'), input('value', '', 'placeholder="30m"'))}</div>
    ${field(t('證據客體（主體已綁定的客體，可多選）'), `<select name="objectIds" multiple size="${Math.min(6, Math.max(2, bound.length))}">${bound.map(b => `<option value="${esc(b.object.id)}">${esc(b.object.id)} ${esc(b.object.name)}</option>`).join('')}</select>`)}
    ${field(t('明確來源（選填）'), input('sourceRef', '', `placeholder="${esc(t('文檔鏈接、評審記錄等'))}"`))}`, {
    label: t('提交'),
    run: async () => {
      const d = formData($('#dialog-content'));
      const r = await post(`/api/v1/subjects/${s.id}/assertions`, { type: d.type, content: d.content, structured: d.key ? { key: d.key, value: d.value } : undefined, evidence: { objectIds: d.objectIds, sourceRef: d.sourceRef } });
      toast(t('已新增 {id}（{level}）', { id: r.data.id, level: r.data.validity.level }));
      render();
    }
  });
}

async function bindingDialog(s) {
  const objects = (await get('/api/v1/objects?status=在用'));
  modal(t('綁定客體 · {name}', { name: s.name }), `<p class="notice">${t('綁定提交後為 L1；通過校驗 Action 或負責人確認後成為 L0，主體綜合層級隨之更新。')}</p>${field(t('客體'), select('objectId', objects.map(o => [o.id, `${o.id} ${o.name}（${tv(o.category)}）`])))}${field(t('說明（選填）'), input('note'))}<p class="muted" style="margin-top:8px">${t('找不到客體？先到 <a href="#objects">客體</a> 頁登記。')}</p>`, {
    label: t('綁定'),
    run: async () => { const r = await post(`/api/v1/subjects/${s.id}/bindings`, formData($('#dialog-content'))); toast(t('已綁定 {id}', { id: r.data.id })); render(); }
  });
}

async function relationDialog(preset = {}) {
  const sc = schema;
  const opts = await subjectOptions(true);
  const objects = await get('/api/v1/objects?status=在用');
  modal(t('新增關係'), `${opts}<p class="notice">${t('關係類型是閉集，方向必須符合定義；新增類型須經負責人評審。')}</p>
    ${field(t('起點主體'), input('from', preset.from || '', 'list="subject-options" required'))}
    ${field(t('關係類型'), select('type', Object.entries(sc.relationTypes).map(([k, v]) => [k, `${tv(k, 'rel')}${t('：')}${v.direction}`]), preset.type || '依賴'))}
    ${field(t('終點主體'), input('to', preset.to || '', 'list="subject-options" required'))}
    ${field(t('證據客體（選填，可多選）'), `<select name="objectIds" multiple size="4">${objects.map(o => `<option value="${esc(o.id)}">${esc(o.id)} ${esc(o.name)}</option>`).join('')}</select>`)}
    ${field(t('明確來源（選填）'), input('sourceRef', '', `placeholder="${esc(t('調用鏈、表血緣、設計文檔…'))}"`))}`, {
    label: t('新增'),
    run: async () => {
      const d = formData($('#dialog-content'));
      const r = await post('/api/v1/relations', { from: parseId(d.from), type: d.type, to: parseId(d.to), evidence: { objectIds: d.objectIds, sourceRef: d.sourceRef } });
      toast(t('已新增 {id}（{level}）', { id: r.data.id, level: r.data.validity.level }));
      render();
    }
  });
}

PAGES.item = async ({ param: id }) => {
  const it = await get(`/api/v1/items/${id}`);
  const v = it.validity;
  const kindName = mapText(ITEM_KIND, it.kind);
  const text = it.kind === 'assertion' ? it.content : it.kind === 'relation' ? `${it.fromSubject?.name} –${tv(it.type, 'rel')}→ ${it.toSubject?.name}` : t('綁定客體 {id}', { id: it.objectId });
  setHeading(`${kindName} ${id}`, text, `${t('知識庫')} › ${kindName} › ${id}`);
  setActions(it.subject ? `<a class="button" href="#subject/${esc(it.subject.id)}">${t('返回主體')}</a>` : '');
  const method = { auto: t('自動（Action 校驗）'), manual: t('人工（負責人確認）'), delegated: t('授權確認（API 金鑰 {by}）', { by: v.verifiedBy || '' }), pipeline: t('已註冊管道同步') }[v.method] || t('未驗證');
  content().innerHTML = `<div class="two-col"><div class="stack">
    ${panel(t('有效性'), `<div class="panel-body"><dl class="kv">
      <dt>${t('層級')}</dt><dd>${level(v.level)} ${pendingCell(v)}</dd>
      <dt>${t('所屬主體')}</dt><dd>${it.subject ? `${idLink(it.subject.id)} ${esc(it.subject.name)}` : '—'}</dd>
      ${it.kind === 'assertion' ? `<dt>${t('類型')}</dt><dd>${esc(tv(it.type))}</dd><dt>${t('內容')}</dt><dd>${longText(it.content)}</dd>${it.structured ? `<dt>${t('結構化值')}</dt><dd class="mono">${esc(it.structured.key)} = ${longText(structuredValueText(it.structured.value))}</dd>` : ''}` : ''}
      ${it.kind === 'relation' ? `<dt>${t('關係')}</dt><dd>${idLink(it.from)} ${esc(it.fromSubject?.name)} –${esc(tv(it.type, 'rel'))}→ ${idLink(it.to)} ${esc(it.toSubject?.name)}</dd>` : ''}
      ${it.kind === 'binding' ? `<dt>${t('客體')}</dt><dd>${idLink(it.objectId)}</dd>` : ''}
      <dt>${t('證據')}</dt><dd>${evidenceCell(v)}</dd>
      <dt>${t('驗證方式')}</dt><dd>${esc(method)}</dd>
      <dt>${t('驗證人與時間')}</dt><dd>${esc(v.verifiedBy || '—')} · ${fmtTime(v.verifiedAt)}</dd>
      <dt>${t('有效期至')}</dt><dd>${fmtTime(v.expiresAt)}</dd>
      <dt>${t('來源')}</dt><dd>${esc(v.source ? `${v.source.name || v.source.id}（${mapText(SOURCE_KIND, v.source.kind)}）` : '—')}</dd>
      ${v.lastCheck ? `<dt>${t('最近校驗')}</dt><dd>${esc(v.lastCheck.actionId)} · ${esc(mapText(OUTCOME_TEXT, v.lastCheck.outcome))} · ${fmtTime(v.lastCheck.at)}<span class="cell-sub">${esc(td(v.lastCheck.detail) || '')}</span></dd>` : ''}
      ${v.lastCheck?.rpa ? `<dt>${t('RPA 證據')}</dt><dd>${runLink(v.lastCheck.rpa)} · ${esc(v.lastCheck.rpa.sceneId)} v${esc(v.lastCheck.rpa.revision)}${v.lastCheck.rpa.workerId ? ` · Worker ${esc(v.lastCheck.rpa.workerId)}` : ''}<span class="cell-sub">${evidenceSummary(v.lastCheck.rpa)}</span><span class="cell-sub">${esc(t('執行 {id}', { id: v.lastCheck.executionId || '' }))}</span></dd>` : ''}
      ${v.level === 'E1' ? `<dt>${t('失效原因')}</dt><dd>${esc(td(v.invalidReason) || '—')}</dd><dt>${t('替代者')}</dt><dd>${v.replacedBy ? idLink(v.replacedBy) : '—'}</dd>` : ''}
    </dl></div>`)}
    ${panel(t('操作'), `<div class="panel-body">${rowOps(id, v.level, { full: true })}<p class="muted" style="margin-top:8px;font-size:12px">${t('上行只有兩條路：補充證據（L2 → L1），以及校驗或確認（L1 → L0）。智能體不能晉升知識。')}</p></div>`)}
  </div><div class="stack">${panel(t('層級歷史'), `<div class="panel-body"><ul class="timeline">${[...(v.history || [])].reverse().map(h => `<li><strong>${esc(h.from || t('新建'))} → ${esc(h.to)}</strong> ${esc(td(h.reason) || '')}<span class="cell-sub">${esc(h.by || '')} · ${fmtTime(h.at)}${h.scope ? ` · ${esc(h.scope)}` : ''}${h.version ? ` · <span class="mono" title="${esc(h.version)}">${esc(t('審閱版本 {v}', { v: h.version.slice(0, 12) }))}</span>` : ''}${h.note ? ' · ' + docNoteHtml(h.note) : ''}</span></li>`).join('') || `<li>${t('無')}</li>`}</ul></div>`)}<div id="item-execs"></div></div></div>`;
  get(`/api/v1/action-executions?${qs({ itemId: id, limit: 10 })}`).then(list => {
    if (list.length) $('#item-execs').innerHTML = panel(t('RPA 執行記錄'), executionTable(list, { item: false }));
  }).catch(() => {});
};

/** 登記客體（客體工作台的「登記客體」與 n）。 */
async function objectDialog() {
  const sc = schema;
  const actions = await get('/api/v1/actions');
  modal(t('登記客體'), `${field(t('名稱'), input('name', '', `required placeholder="${esc(t('表字段 inventory.sku_stock.available_qty'))}"`))}<div class="field-pair">${field(t('類別'), select('category', Object.entries(sc.objectCategories).map(([k, v]) => [k, `${tv(k)} — ${v.desc}`]), '數字', 'id="obj-cat"'))}${field(t('種類'), input('kind', '', `list="kind-options" placeholder="${esc(t('表字段 / API / 配置項 / 口徑定義 / 倉庫'))}"`))}</div><datalist id="kind-options">${Object.values(sc.objectCategories).flatMap(c => c.kinds).map(k => `<option value="${esc(k)}">${esc(tv(k) === k ? '' : tv(k))}</option>`).join('')}</datalist>${field(t('定位'), input('locator', '', `placeholder="${esc(t('URI、庫表路徑、文檔鏈接等'))}"`))}${field(t('說明（選填）'), textarea('description'))}${field(t('可用 Action（可多選）'), `<select name="actionIds" multiple size="4">${actions.map(a => `<option value="${esc(a.id)}">${esc(a.id)} ${esc(a.name)}（${esc(tv(a.kind, 'act'))}）</option>`).join('')}</select>`, t('物理客體在 MVP 只登記，不接管道'))}`, {
    label: t('登記'),
    run: async () => { const r = await post('/api/v1/objects', formData($('#dialog-content'))); toast(t('已登記 {id}', { id: r.data.id })); render(); }
  });
}

PAGES.object = async ({ param: id }) => {
  const o = await get(`/api/v1/objects/${id}`);
  setHeading(o.name, `${tv(o.category)} · ${tv(o.kind) || ''}`, `${t('知識庫')} › ${t('客體')} › ${o.id}`);
  setActions(`${o.status !== '下線' && !o.managedBy ? `<button class="button danger" data-op="offline" data-id="${esc(o.id)}">${t('標記下線')}</button>` : ''}${o.managedBy ? `<a class="button" href="#doc/${esc(o.managedBy.id)}">${t('打開文檔')}</a>` : ''}<button class="button" id="edit-actions">${t('設定可用 Action')}</button>`);
  const od = objectDocsHtml(o);
  content().innerHTML = `${od.managed}<div class="two-col"><div class="stack">${panel(t('客體資訊'), `<div class="panel-body"><dl class="kv"><dt>ID</dt><dd>${tag(o.id)}</dd><dt>${t('類別 / 種類')}</dt><dd>${esc(tv(o.category))} · ${esc(tv(o.kind) || '—')}</dd><dt>${t('定位')}</dt><dd class="mono">${esc(o.locator || '—')}</dd><dt>${t('狀態')}</dt><dd>${o.status === '下線' ? `${statusPill('下線')} ${esc(td(o.offlineReason) || '')} ${fmtTime(o.offlineAt)}` : statusPill('在用')}</dd><dt>${t('說明')}</dt><dd>${longText(o.description || '—')}</dd><dt>${t('登記者')}</dt><dd>${esc(o.createdBy?.name || '—')} · ${fmtTime(o.createdAt)}</dd></dl></div>`)}
    ${panel(t('綁定的主體'), table([t('主體'), t('綁定'), t('層級')], o.boundSubjects.map(s => `<tr><td>${idLink(s.id)} ${esc(s.name)}</td><td>${idLink(s.bindingId)}</td><td>${level(s.bindingLevel)}</td></tr>`), t('尚未綁定')))}${od.docs}</div>
    <div>${realtimePanel(o.actions)}${panel(t('可用 Action'), `<div class="panel-body stack-sm">${actionLibrary(o.actions) || `<p class="muted">${t('未配置')}</p>`}</div>`)}</div></div>`;
  $('#edit-actions').onclick = async () => {
    const actions = await get('/api/v1/actions');
    modal(t('可用 Action · {id}', { id: o.id }), field(t('Action（可多選）'), `<select name="actionIds" multiple size="8">${actions.map(a => `<option value="${esc(a.id)}" ${o.actionIds.includes(a.id) ? 'selected' : ''}>${esc(a.id)} ${esc(a.name)}（${esc(tv(a.kind, 'act'))}）</option>`).join('')}</select>`), { label: t('保存'), run: async () => { await patch(`/api/v1/objects/${o.id}`, formData($('#dialog-content'))); render(); } });
  };
};

registerGraphPage(PAGES, { schema: () => schema });

PAGES.levels = async () => {
  const [h, fc] = await Promise.all([get('/api/v1/metrics'), get('/api/v1/subjects/facets?view=all&pivot=domain')]);
  const domains = schema.domains;
  const byDomain = domains.map(d => {
    const r = fc.matrix.rows.find(x => x.key === d.code) || { L0: 0, L1: 0, L2: 0, total: 0 };
    return { d, c: { L0: r.L0, L1: r.L1, L2: r.L2 }, total: r.total };
  });
  const note = (x, y, key, anchor = 'middle') => `<text x="${x}" y="${y}"${anchor ? ` text-anchor="${anchor}"` : ''} class="note">${esc(t(key))}</text>`;
  const box = (x, y, stroke, fill, title, sub, width = 1) => `<rect x="${x}" y="${y}" width="130" height="64" rx="8" fill="${fill}" stroke="${stroke}"${width !== 1 ? ` stroke-width="${width}"` : ''}/><text x="${x + 65}" y="${y + 28}" text-anchor="middle" font-weight="650">${esc(title)}</text><text x="${x + 65}" y="${y + 48}" text-anchor="middle" class="note">${esc(t(sub))}</text>`;
  const diagram = `<svg class="migration" viewBox="0 0 760 320" role="img" aria-label="${esc(t('層級遷移：三個入口、五條遷移'))}">
    <defs><marker id="mg" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#7a8aa0"/></marker></defs>
    <g fill="none" stroke="#7a8aa0" stroke-width="1.3" marker-end="url(#mg)"><path d="M85 42v56"/><path d="M315 42v56"/><path d="M655 42v56"/><path d="M150 132h98"/><path d="M380 120h208"/><path d="M590 146h-208"/><path d="M315 164v108h103"/><path d="M655 164v108h-103"/></g>
    <g class="note">${note(85, 32, tk('人或智能體提交，無證據'))}${note(315, 32, tk('人或智能體提交，附證據'))}${note(655, 32, tk('註冊管道自動同步'))}${note(199, 124, tk('補充客體證據'))}${note(484, 112, tk('Action 校驗或負責人確認'))}${note(484, 162, tk('到期、校驗不符、衝突、反饋錯誤'))}${note(323, 222, tk('確認不成立或過時'), '')}${note(647, 222, tk('客體下線或被證偽'), 'end')}</g>
    <g>${box(20, 100, '#d9a441', '#fff', LEVEL_TEXT.L2, tk('無客體證據'))}
    ${box(250, 100, '#147fe6', '#fff', LEVEL_TEXT.L1, tk('有證據，未驗證'))}
    ${box(590, 100, '#248569', '#edf9f3', LEVEL_TEXT.L0, tk('已驗證，在有效期內'), 1.6)}
    ${box(420, 240, '#c9605d', '#fff0ef', LEVEL_TEXT.E1, tk('保留並指向替代者'))}</g></svg>`;
  const lv = h.levels;
  content().innerHTML = `<div class="two-col"><div class="stack">${panel(t('層級遷移 · 三個入口、五條遷移'), `<div class="panel-body">${diagram}<p class="notice" style="margin-top:10px">${t('人或智能體都不能直接寫入 L0；智能體不能晉升自己或其他智能體提交的知識。衝突不設獨立狀態：雙方降為 L1，裁決後一方回到 L0、另一方轉為 E1。')}</p></div>`)}
    ${panel(t('按領域的主體綜合層級'), table([t('領域'), '#' + t('主體'), t('分佈'), 'L0', 'L1', 'L2'], byDomain.map(({ d, c, total }) => `<tr><td>${esc(domainName(d))}</td><td class="numeric">${total}</td><td style="min-width:160px">${levelBar(c, ['L0', 'L1', 'L2']).bar}</td><td class="numeric">${c.L0}</td><td class="numeric">${c.L1}</td><td class="numeric">${c.L2}</td></tr>`)))}</div>
    <div class="stack">${panel(t('按條目類型'), `<div class="panel-body">${[[t('nav|客體綁定'), lv.binding], [t('nav|斷言'), lv.assertion], [t('nav|關係'), lv.relation]].map(([n, c]) => { const b = levelBar(c); return `<div class="bar-row"><span>${n}</span>${b.bar}<small class="muted">${b.text}</small></div>`; }).join('')}</div>`)}
    ${panel(t('層級用法'), table([t('層級'), t('條件'), t('智能體用法')], Object.entries(schema.levels).map(([k, v]) => `<tr><td>${level(k)}</td><td class="wrap-sm">${esc(v.condition)}</td><td class="wrap-sm">${esc(v.usage)}</td></tr>`)))}
    ${panel(t('有效期初值（天）'), table([t('條目'), t('類型'), '#' + t('天數')], [...Object.entries(schema.expiryDays.assertion).map(([k, v]) => `<tr><td>${t('斷言')}</td><td>${esc(tv(k))}</td><td class="numeric">${v}</td></tr>`), ...Object.entries(schema.expiryDays.relation).map(([k, v]) => `<tr><td>${t('關係')}</td><td>${esc(tv(k, 'rel'))}</td><td class="numeric">${v}</td></tr>`), ...Object.entries(schema.expiryDays.binding).map(([k, v]) => `<tr><td>${t('綁定')}</td><td>${esc(t('{category}客體', { category: tv(k) }))}</td><td class="numeric">${v}</td></tr>`)]))}</div></div>`;
};

PAGES.conflicts = async () => {
  const list = await get('/api/v1/conflicts');
  setActions(`<button class="button primary" id="add-conflict">${t('登記衝突')}</button>`);
  content().innerHTML = panel(t('衝突（{n}）', { n: list.length }), table(['ID', t('知識 A'), t('知識 B'), t('說明'), t('狀態'), t('col|登記'), t('操作')], list.map(c => `<tr><td>${tag(c.id)}</td><td>${idLink(c.a)}${c.winner === c.a ? ' ' + pill(t('勝出'), 'green') : ''}</td><td>${idLink(c.b)}${c.winner === c.b ? ' ' + pill(t('勝出'), 'green') : ''}</td><td class="wrap">${longText(c.note || '—')}${c.reason ? `<span class="cell-sub">${longText(t('裁決：{reason}', { reason: td(c.reason) }))}</span>` : ''}</td><td>${c.status === 'open' ? pill(t('待裁決'), 'amber') : pill(t('已裁決'), 'green')}</td><td>${esc(c.reportedBy?.name || '')}<span class="cell-sub">${fmtTime(c.createdAt)}</span></td><td>${c.status === 'open' && isOwner() ? `<button class="text-btn" data-op="resolveConflict" data-id="${esc(c.id)}">${t('裁決')}</button>` : ''}</td></tr>`), t('沒有衝突')));
  $('#add-conflict').onclick = () => modal(t('登記衝突'), `<p class="notice warn">${t('兩條知識互相矛盾時，雙方都降為 L1，並通知負責人裁決。')}</p><div class="field-pair">${field(t('知識 A（ID）'), input('a', '', 'required placeholder="A-0001"'))}${field(t('知識 B（ID）'), input('b', '', 'required placeholder="A-0007"'))}</div>${field(t('說明'), textarea('note'))}`, { label: t('登記'), run: async () => { await post('/api/v1/conflicts', formData($('#dialog-content'))); render(); } });
};

PAGES.feedback = async () => {
  const list = await get('/api/v1/feedback');
  content().innerHTML = panel(t('反饋（{n}）', { n: list.length }), table(['ID', t('目標'), t('原層級'), t('反饋'), t('來源'), t('狀態'), t('操作')], list.map(f => `<tr><td>${tag(f.id)}</td><td>${idLink(f.targetId)}</td><td>${level(f.wasLevel)}</td><td class="wrap">${longText(f.comment)}${f.question ? `<span class="cell-sub">${esc(t('問題：{text}', { text: f.question }))}</span>` : ''}${f.resolution ? `<span class="cell-sub">${esc(t('處理：{text}', { text: td(f.resolution) }))}</span>` : ''}</td><td>${esc(f.source?.name || '')}<span class="cell-sub">${fmtTime(f.createdAt)}</span></td><td>${f.status === 'open' ? pill(t('待處理'), 'amber') : pill(t('已處理'), 'green')}</td><td>${f.status === 'open' && isOwner() ? `<button class="text-btn" data-op="closeFeedback" data-id="${esc(f.id)}">${t('關閉')}</button>` : ''}</td></tr>`), t('沒有反饋')));
};

PAGES.gaps = async () => {
  const hp = new URLSearchParams(location.hash.split('?')[1] || '');
  // 來源：對外問答（外部的人問的）或內部（智能體、問答測試）；設計 public-qa.md §9.4
  const source = ['對外', '內部'].includes(hp.get('source')) ? hp.get('source') : '';
  const all = await get(`/api/v1/gaps${source ? `?source=${encodeURIComponent(source)}` : ''}`);
  const only = hp.get('reason') === 'missing_fetch';
  const list = only ? all.filter(g => g.reason === '缺取值 Action') : all;
  const fetchGaps = all.filter(g => g.reason === '缺取值 Action' && g.status === 'open').length;
  const srcLink = (v, label) => `<a href="#gaps${v ? `?source=${encodeURIComponent(v)}` : ''}" class="${source === v ? 'active' : ''}" role="tab" aria-selected="${source === v}">${esc(label)}</a>`;
  setActions(`<nav class="segmented seg-links" aria-label="${esc(t('來源'))}">${srcLink('', t('全部來源'))}${srcLink('對外', t('對外問答'))}${srcLink('內部', t('內部'))}</nav><a class="button ${only ? 'primary' : ''}" href="${only ? '#gaps' : '#gaps?reason=missing_fetch'}">${esc(only ? t('看全部缺口') : t('只看缺取值 Action（{n}）', { n: fetchGaps }))}</a>`);
  const gapSource = g => ((g.sources || []).includes('對外') ? ` ${pill(t('對外問答'), 'blue')}${(g.services || []).map(id => ` <a class="mono" href="#public-qa/${esc(id)}/records">${esc(id)}</a>`).join('')}` : '');
  content().innerHTML = `<p class="notice" style="margin-bottom:12px">${t('「未收錄就說未收錄」：智能體不會用行業通用知識補全，而是把問題記為知識缺口。按次數決定下一批要建設的內容。')}${only ? ` ${esc(t('「缺取值 Action」是問現在的數據、知識庫卻沒有能用的取值 Action：到場景目錄新建取值 Action，或把現有的校驗 Action 轉成取值。'))}` : ''}</p>${panel(only ? t('缺取值 Action（{n}）', { n: list.length }) : t('知識缺口（{n}）', { n: list.length }), table(['ID', t('問題'), '#' + t('次數'), t('相關主體'), t('最近'), t('狀態'), t('操作')], list.map(g => `<tr><td>${tag(g.id)}</td><td class="wrap">${esc(g.question)}<span class="cell-sub">${esc(td(g.reason) || '')}${gapSource(g)}</span></td><td class="numeric">${g.count}</td><td>${(g.subjectIds || []).map(id => idLink(id)).join(' ') || '—'}</td><td>${ago(g.lastAt)}</td><td>${g.status === 'open' ? pill(t('待補充'), 'amber') : pill(t('已處理'), 'green')}</td><td>${g.status === 'open' && isOwner() ? `<button class="text-btn" data-op="closeGap" data-id="${esc(g.id)}">${t('標記已處理')}</button>` : ''}</td></tr>`), t('暫無知識缺口')))}`;
};

// ------------------------------------------------------------------ RPA：預覽、試運行與執行記錄（Action、管道、場景目錄與審閱在 power.js）
const runLink = r => (r?.runId ? (r.portalUrl ? `<a href="${esc(r.portalUrl)}" target="_blank" rel="noopener" class="mono">${esc(r.runId)}</a>` : `<span class="mono">${esc(r.runId)}</span>`) : '—');
const evidenceSummary = r => [...Object.entries(r.outputs || {}).map(([k, v]) => `${esc(k)} = ${esc(typeof v === 'string' ? v : JSON.stringify(v))}`), ...Object.entries(r.digests || {}).map(([k, d]) => esc(t('{name}：{n} 字元，sha256 {hash}…', { name: k, n: d.length, hash: String(d.sha256).slice(0, 12) })))].join(t('；'));
const EXEC_STATE = { accepted: [tk('已受理'), 'blue'], submitted: [tk('排隊中'), 'blue'], running: [tk('執行中'), 'blue'], needs_login: [tk('需要登入'), 'amber'], rejected: [tk('已拒絕'), 'red'], expired: [tk('已逾時'), 'amber'], done: [tk('已完成'), 'green'], unconfirmed: [tk('提交結果不明'), 'amber'] };
const VERDICT = { pass: [tk('通過'), 'green'], inconclusive: [tk('無法判定'), 'amber'], mismatch: [tk('不符'), 'red'], absent: [tk('疑似不存在'), 'red'], ok: [tk('已取到'), 'green'], empty: [tk('查無資料'), 'amber'], failed: [tk('取值失敗'), 'red'] };
const EFFECT = { promoted_L0: tk('L1 → L0'), renewed_L0: tk('L0 續期'), stale: tk('目標已變，未寫回'), dry_run: tk('試運行，不寫回'), skipped_e1: tk('E1 不晉升'), none: tk('未寫回') };
const statePill = (map, k) => (map[k] ? pill(t(map[k][0]), map[k][1]) : pill(k));
const execState = e => `${statePill(EXEC_STATE, e.state)}${e.kind === 'write' ? ` ${writeVerdictPill(e)}` : e.verdict ? ` ${statePill(VERDICT, e.verdict)}` : ''}`;
const effectText = e => (e.kind === 'write' ? e.result?.instanceId || '—' : e.kind === 'fetch' ? (e.result ? t('{n} 行', { n: e.result.rowCount ?? 0 }) : '—') : e.effect ? mapText(EFFECT, e.effect) : '—');
const callerParams = e => Object.entries(e.callerInputs || {}).map(([k, v]) => `${k}=${inputText(v)}`).join(' ');
const execTarget = e => (e.withheld ? tag(e.actionId) : e.kind === 'write'
  ? `${pill(t('寫入'), 'red')}${e.trial ? ` ${pill(t('試跑草稿'), 'amber')}` : ''} ${tag(e.actionId)}<span class="cell-sub mono">${esc(e.target.locator)}</span>`
  : e.kind === 'fetch'
  ? `${pill(t('取值'), 'green')}${e.dryRun ? ` ${pill(t('試取值'))}` : ''} ${tag(e.actionId)}<span class="cell-sub mono">${esc(callerParams(e) || e.target.locator || '')}${e.askId ? ` · ${esc(e.askId)}` : ''}</span>`
  : `${e.target.itemId ? idLink(e.target.itemId) : pill(t('試運行'))} ${tag(e.actionId)}<span class="cell-sub mono">${esc(e.target.locator || '')}</span>`);
// 執行說明：有原因碼時用介面語言的原因說明，細節（RPA 原文、實際值）保持原樣
// detailText 是服務端按請求語言給出的說明（舊記錄只有繁體原文 detail）
const detailOf = e => e.detailText ?? e.detail ?? null;
const execDetail = e => (e.withheld ? t('權限已收回，不再顯示內容') : [e.reasonText, e.verdict === 'pass' || !e.reasonText ? detailOf(e) : null].filter(Boolean).join(t('；')));

function executionTable(list, { item = true } = {}) {
  const short = s => (s && s.length > 90 ? `${s.slice(0, 90)}…` : s || '');
  if (!item) return table([t('執行'), t('狀態'), t('寫回')], list.map(e => `<tr><td><button class="text-btn mono" data-op="showExecution" data-id="${esc(e.id)}">${esc(e.id)}</button><span class="cell-sub">${ago(e.createdAt)} · ${esc(e.actionId)}</span></td><td>${execState(e)}</td><td>${esc(effectText(e))}</td></tr>`), t('沒有執行記錄'));
  return table([t('執行'), t('條目 / Action'), t('狀態'), t('RPA 運行'), t('寫回 / 結果'), t('操作')], list.map(e => `<tr><td><button class="text-btn mono" data-op="showExecution" data-id="${esc(e.id)}">${esc(e.id)}</button><span class="cell-sub">${ago(e.createdAt)} · ${esc(e.requestedBy?.name || e.requestedBy?.id || '')}</span></td><td>${execTarget(e)}</td><td class="wrap">${execState(e)}<span class="cell-sub">${esc(short(execDetail(e)))}</span></td><td>${runLink(e.rpa)}${e.rpa?.revision ? `<span class="cell-sub">v${esc(e.rpa.revision)}</span>` : ''}</td><td>${esc(effectText(e))}</td><td><div class="cell-actions">${execOps(e)}</div></td></tr>`), t('沒有執行記錄'));
}

function execOps(e) {
  if (e.kind === 'write') return writeExecutionOps(e, me);
  const ops = [];
  if (e.state === 'expired' && e.rpa?.runId) ops.push(`<button class="text-btn" data-op="refreshExecution" data-id="${esc(e.id)}">${t('重新讀取原運行')}</button>`);
  if ((e.state === 'needs_login' || e.state === 'expired' || e.state === 'rejected' || e.verdict === 'inconclusive') && e.target.itemId) ops.push(`<button class="text-btn" data-op="validate" data-id="${esc(e.target.itemId)}" data-action="${esc(e.actionId)}">${e.state === 'needs_login' ? t('登入後重試') : t('重新校驗')}</button>`);
  return ops.join('');
}

// 期望值和實際值按 JSON 寫（分得出文字和數字）；長文字和代碼保留換行
const failureRows = list => list.map(f => `<tr><td class="mono">${esc(f.output)}</td><td>${esc(f.rule)}</td>${[f.expected, f.actual].map(v => valueCell(v, esc(JSON.stringify(v)), 'mono')).join('')}</tr>`);

function fetchExecutionHtml(e) {
  const rows = [
    [t('狀態'), `${execState(e)}${e.terminal ? '' : ` <span class="muted">${t('（後台執行中，關閉此窗口不影響）')}</span>`}`],
    [t('說明'), esc(execDetail(e) || (e.terminal ? '—' : t('等待 RPA…')))],
    ['Action', `${tag(e.actionId)} ${esc(e.actionName || '')}${e.dryRun ? ` ${pill(t('試取值'))}` : ''}`],
    [t('調用者'), `${esc(e.requestedBy?.name || e.requestedBy?.id || '—')}${e.askId ? ` · ${t('問答')} <span class="mono">${esc(e.askId)}</span>` : ''}${callersHtml(e)}`],
    [t('參數'), `<span class="mono">${esc(callerParams(e) || '—')}</span>`]
  ];
  if (e.target?.objectId) rows.push([t('客體'), `${idLink(e.target.objectId)} <span class="mono muted">${esc(e.target.locator || '')}</span>`]);
  if (e.rpa) rows.push([t('RPA 運行'), `${runLink(e.rpa)}${e.rpa.status ? ` · ${esc(e.rpa.status)}` : ''}${e.rpa.expectedRevision ? ` · ${esc(t('{scene} 審閱 v{expected}', { scene: e.rpa.sceneId, expected: e.rpa.expectedRevision }))}` : ''}`]);
  if (e.sql) rows.push(['SQL', `<pre class="mono-block">${esc(e.sql)}</pre>`]);
  else if (e.inputs && e.rpa) rows.push([t('入參'), `<pre class="mono-block">${esc(JSON.stringify(readable(e.inputs), null, 2))}</pre>`]);
  if (e.failures?.length) rows.push([t('守衛不符'), table([t('出參'), t('規則'), t('期望'), t('實際')], failureRows(e.failures))]);
  if (e.realtime && e.terminal) rows.push([t('結果'), `${realtimeCard(e.realtime)}<p class="muted small">${esc(t('數值只保留 24 小時；什麼都不寫進 Git。'))}</p>`]);
  rows.push([t('時間'), [`${t('受理')} ${fmtTime(e.createdAt)}`, e.finishedAt ? `${t('結束')} ${fmtTime(e.finishedAt)}` : ''].filter(Boolean).join(' · ')]);
  return `<dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
}

function executionHtml(e) {
  if (e.kind === 'write') return writeExecutionHtml(e, { stateHtml: execState(e), runLink: runLink(e.rpa), me });
  if (e.kind === 'fetch') return fetchExecutionHtml(e);
  const rows = [
    [t('狀態'), `${execState(e)}${e.terminal ? '' : ` <span class="muted">${t('（後台執行中，關閉此窗口不影響）')}</span>`}`],
    [t('說明'), esc(execDetail(e) || (e.terminal ? '—' : t('等待 RPA…')))],
    [t('條目'), e.target.itemId ? t('{item}（客體 {object}）', { item: idLink(e.target.itemId), object: idLink(e.target.objectId) }) : t('試運行：客體 {object}', { object: idLink(e.target.objectId) })],
    [t('定位'), `<span class="mono">${esc(e.target.locator || '—')}</span>`],
    ['Action', `${tag(e.actionId)} ${esc(e.actionName || '')}`],
    [t('RPA 運行'), `${runLink(e.rpa)}${e.rpa.status ? ` · ${esc(e.rpa.status)}` : ''}${e.rpa.stage ? ` · ${esc(e.rpa.stage)}` : ''}${e.rpa.workerId ? ` · Worker ${esc(e.rpa.workerId)}` : ''}`],
    [t('場景版本'), esc(e.rpa.revision ? t('{scene} 審閱 v{expected}，實際 v{actual}', { scene: e.rpa.sceneId, expected: e.rpa.expectedRevision, actual: e.rpa.revision }) : t('{scene} 審閱 v{expected}', { scene: e.rpa.sceneId, expected: e.rpa.expectedRevision }))],
    [t('入參'), `<pre class="mono-block">${esc(JSON.stringify(e.inputs, null, 2))}</pre>`]
  ];
  if (e.reasonText && detailOf(e) && detailOf(e) !== e.reasonText && e.verdict !== 'pass') rows.push([t('細節'), esc(detailOf(e))]);
  if (e.problems?.length) rows.push([t('入參問題'), e.problems.map(p => `${esc(p.name || p.field)}：${esc(p.message)}`).join('<br>')]);
  if (e.failures?.length) rows.push([t('守衛不符'), table([t('出參'), t('規則'), t('期望'), t('實際')], failureRows(e.failures))]);
  if (e.evidence) rows.push([t('證據'), evidenceSummary(e.evidence) || '—']);
  if (e.effect) rows.push([t('寫回'), `${esc(effectText(e))}${e.commit ? ` · ${t('commit|提交')} <span class="mono">${esc(String(e.commit).slice(0, 8))}</span>` : ''}`]);
  if (e.lastError && !e.terminal) rows.push([t('最近錯誤'), esc(e.lastError)]);
  rows.push([t('時間'), [`${t('受理')} ${fmtTime(e.createdAt)}`, e.submittedAt ? `${t('time|提交')} ${fmtTime(e.submittedAt)}` : '', e.finishedAt ? `${t('結束')} ${fmtTime(e.finishedAt)}` : ''].filter(Boolean).join(' · ')]);
  return `<dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl><div class="cell-actions" style="margin-top:12px">${execOps(e)}</div>`;
}

/** 打開執行詳情並輪詢到終態；關閉窗口不影響後台執行。 */
async function watchExecution(id, title = t('執行 {id}', { id })) {
  let e = await get(`/api/v1/action-executions/${id}`);
  modal(title, `<div id="exec-box">${executionHtml(e)}</div>`);
  while (!e.terminal) {
    await new Promise(r => setTimeout(r, 1500));
    if (!$('#dialog').open || !$('#exec-box')) return;
    e = await get(`/api/v1/action-executions/${id}`);
    $('#exec-box').innerHTML = executionHtml(e);
  }
  render();
}

Object.assign(OPS, {
  showExecution: id => watchExecution(id),
  async refreshExecution(id) {
    await post(`/api/v1/action-executions/${id}/refresh`);
    return watchExecution(id, t('重新讀取 {id}', { id }));
  },
  async previewAction(id) {
    const objects = (await get('/api/v1/objects?status=在用')).filter(o => (o.actionIds || []).includes(id));
    modal(t('預覽 {id}', { id }), `<p class="notice">${t('選一個掛了這個 Action 的客體，看解析出的定位分組、提交給 RPA 的入參與守衛期望值。預覽不派發運行；「試運行」走完整流程，但不寫回有效性。')}</p>${field(t('客體'), select('objectId', objects.length ? objects.map(o => [o.id, `${o.id} ${o.name}（${o.locator || t('無定位')}）`]) : [['', t('還沒有客體掛上這個 Action')]]))}${field(t('或直接輸入定位'), input('locator', '', `placeholder="${esc(t('例如 {example}', { example: 'adb_wdk_scm_dpartner.replenish_order' }))}"`))}<div id="preview-box"></div><div class="cell-actions" style="margin-top:8px"><button class="text-btn" id="trial-run" type="button">${t('試運行（不寫回）')}</button></div>`, {
      label: t('預覽'),
      run: async () => {
        const d = formData($('#dialog-content'));
        const r = (await post(`/api/v1/actions/${id}/preview`, d.locator ? { locator: d.locator } : { objectId: d.objectId })).data;
        $('#preview-box').innerHTML = `${r.warnings.map(w => `<p class="notice warn">${esc(w)}</p>`).join('')}${r.problems.map(p => `<p class="notice warn">${esc(p.path || p.name)}：${esc(p.message)}</p>`).join('')}<dl class="kv"><dt>${t('定位分組')}</dt><dd class="mono">${esc(JSON.stringify(r.groups))}</dd><dt>${t('RPA 入參')}</dt><dd><pre class="mono-block">${esc(JSON.stringify(r.inputs, null, 2))}</pre></dd><dt>${t('守衛')}</dt><dd>${(r.expect || []).map(e => `${esc(e.output)} ${e.nonEmpty ? t('非空') : `= ${esc(JSON.stringify(e.equals))}`}`).join('<br>') || '—'}</dd></dl>`;
        return true;
      }
    });
    $('#trial-run').onclick = async () => {
      const d = formData($('#dialog-content'));
      if (!d.objectId) return showError(new Error(t('試運行需要選一個客體')), $('#dialog-content'));
      try {
        const r = await post(`/api/v1/actions/${id}/trial`, { objectId: d.objectId });
        await watchExecution(r.data.executionId, t('試運行 {id}', { id }));
      } catch (err) { showError(err, $('#dialog-content')); }
    };
  },
});

PAGES.executions = async ({ param }) => {
  setActions('');
  content().innerHTML = panel(t('執行記錄'), `<div class="toolbar"><label>${t('種類')} ${select('kind', [['', t('全部')], ['validate', tv('校驗', 'act')], ['fetch', tv('取值', 'act')], ['write', tv('寫入', 'act')]], '', 'id="f-kind"')}</label><label>${t('狀態')} ${select('state', [['', t('全部')], ['accepted,submitted,running', t('進行中')], ['done', t('已完成')], ['needs_login', t('需要登入')], ['rejected', t('已拒絕')], ['expired', t('已逾時')], ['unconfirmed', t('提交結果不明')]], '', 'id="f-state"')}</label><label class="grow">${t('條目或 Action')} ${input('q', param || '', `id="f-q" placeholder="${esc(t('例如 {example}', { example: 'B-0001 / ACT-0007' }))}"`)}</label><small id="f-count" class="muted"></small></div><div id="e-table"></div>`);
  const load = async () => {
    const q = $('#f-q').value.trim();
    const list = await get('/api/v1/action-executions?' + qs({ state: $('#f-state').value, kind: $('#f-kind').value, limit: 200, ...(q.startsWith('ACT-') ? { actionId: q } : q.startsWith('ASK-') ? { askId: q } : q ? { itemId: q } : {}) }));
    $('#f-count').textContent = t('{n} 條', { n: list.length });
    $('#e-table').innerHTML = executionTable(list);
  };
  $('#f-state').onchange = load;
  $('#f-kind').onchange = load;
  let timer;
  $('#f-q').oninput = () => { clearTimeout(timer); timer = setTimeout(load, 300); };
  await load();
};

PAGES.playground = async () => {
  // 示例問題針對庫存域示例資料（知識內容為繁體中文），各語言介面都保持原文。
  const examples = ['可售庫存怎麼算？', '可售庫存以前是不是不扣安全庫存？', 'SKU-123 在上海一號倉還有多少可售？', 'SKU-123 現在還有多少可售？', '可售庫存會出現負數嗎？', '「可用庫存」指什麼？', '可售庫存多久同步到搜索系統？'];
  const rules = [tk('解析術語：別名解析為規範主體；多義別名先消歧。'), tk('動態值調用取值 Action，不使用存儲值。'), tk('按層級作答：L0 直接依據；L1 標註未驗證；L2 只作思路；E1 不得作依據並給出替代者。'), tk('引用主體 ID、斷言 ID 和層級；實時值照抄〔ACT·實時·時間〕。'), tk('未收錄就說未收錄，記為知識缺口。'), tk('用戶指出有誤時提交反饋，觸發降級和重驗。')];
  content().innerHTML = `<div class="two-col"><div class="stack">${panel(t('提問'), `<div class="panel-body"><form id="ask-form">${field(t('問題'), textarea('question', examples[0], 'required style="min-height:80px;font-family:inherit"'))}<div class="field-pair">${field(t('限定主體 ID（選填，用於消歧）'), input('subjectIds', '', 'placeholder="S-INV-0012"'))}${field(t('自然語言組織'), select('compose', [['auto', t('自動（已配置 OpenRouter 則使用）')], ['llm', t('強制 OpenRouter')], ['template', t('規則模板')]], 'auto'))}</div><div class="actions" style="margin-top:12px"><button class="button primary" type="submit">${t('提問')}</button><span class="muted" style="font-size:11px">${t('以目前登入身份調用 POST /api/v1/ask')}</span></div></form><div class="chip-row" style="margin-top:12px">${examples.map(q => `<button class="button example" type="button">${esc(q)}</button>`).join('')}</div></div>`)}<div id="ask-result" class="stack"></div></div>
    <div class="stack"><div id="plan-box"></div>${panel(t('智能體使用規約'), `<div class="panel-body prose"><ol>${rules.map(r => `<li>${t(r)}</li>`).join('')}</ol></div>`)}</div></div>`;
  const st = { inputs: {}, seq: 0, started: 0, question: '' };
  const askStatus = s => ({ answered: pill(t('已回答'), 'green'), ambiguous: pill(t('需要消歧'), 'amber'), uncovered: pill(t('知識庫未收錄'), 'red'), need_inputs: pill(t('需要參數'), 'amber'), fetching: pill(t('取值中'), 'blue') }[s] || '');
  const levelCell = c => (c.kind === 'action' ? `<span class="badge rt">${esc(t('實時'))}</span>` : level(c.level));
  const show = r => {
    const composer = r.composer.type === 'openrouter' ? `OpenRouter · ${r.composer.model}` : r.composer.type === 'template' ? t('規則模板') : t('規則');
    const lead = r.status === 'fetching' ? fetchingHtml(r.realtime, st.started) : r.status === 'need_inputs' || r.needInputs?.length ? needInputsHtml(r.needInputs || []) : '';
    // 取值中、缺參數時，服務端在答案最後一段寫了進度或要補的參數；上面的框已經顯示，這裡只留不需要實時數據的部分
    const pending = r.status === 'fetching' || r.status === 'need_inputs';
    const shownAnswer = pending ? String(r.answer || '').split('\n\n').slice(0, -1).join('\n\n') : r.answer;
    const staticTag = pending && shownAnswer ? `<span class="static-tag">${esc(t('不需要實時數據的部分'))}</span>` : '';
    $('#ask-result').innerHTML = `${panel(`${t('答案')} ${askStatus(r.status)}`, `<div class="panel-body">${lead}${staticTag}${shownAnswer ? `<div class="answer">${answerHtml(shownAnswer)}</div>` : ''}<p class="muted" style="font-size:11px;margin-top:10px">${esc(t('組織方式：{composer}', { composer }))}${r.composer.fallbackReason ? esc(t('（OpenRouter 失敗，已回退：{reason}）', { reason: r.composer.fallbackReason })) : ''}${r.composer.realtimeBlocked ? esc(t('（實時數據沒有交給模型，用規則模板組織）')) : ''}${r.gap ? esc(t(' · 已記為知識缺口 {id}', { id: r.gap.id })) : ''}${r.askId ? ` · <span class="mono">${esc(r.askId)}</span>` : ''}</p>${r.next?.candidates ? `<div class="chip-row" style="margin-top:8px">${r.next.candidates.map(c => `<button class="button disambig" data-id="${esc(c.id)}">${esc(t('指 {name}', { name: c.name }))}</button>`).join('')}</div>` : ''}</div>`)}
      ${r.realtime?.length ? panel(t('實時取值'), `<div class="panel-body">${realtimeCards(r.realtime)}</div>`) : ''}
      ${r.documents?.length ? panel(t('文檔原文（補充）'), `<div class="panel-body"><p class="muted small" style="margin-bottom:8px">${esc(t('與知識的引用分開標註：文檔原文沒有層級，只作補充，不能覆蓋 L0 知識；文檔裡的數字不是實時值。'))}</p>${r.documents.map(x => `<div class="search-doc"><div><a href="#doc/${esc(x.docId)}${x.anchor ? `/${encodeURIComponent(x.anchor)}` : ''}"><strong>${esc(x.title)}</strong>${x.heading ? ` <span class="muted">§${esc(x.heading)}</span>` : ''}</a> <span class="cite-doc">${esc(x.cite)}</span>${x.linked ? ` ${pill(t('關聯了命中的主體'), 'blue')}` : ''}${x.cited ? ` ${pill(t('答案引用了'), 'green')}` : ''}</div><p class="search-snippet">${esc(x.snippet)}</p></div>`).join('')}</div>`) : ''}
      ${r.citations?.length ? panel(t('引用'), table(['ID', t('層級'), t('內容'), ''], r.citations.map(c => `<tr><td>${idLink(c.id)}</td><td>${levelCell(c)}</td><td class="wrap">${esc(c.content || '')}${c.cite ? ` <span class="cite-rt">${esc(c.cite)}</span>` : ''}</td><td>${c.kind !== 'action' ? `<button class="text-btn" data-op="feedback" data-id="${esc(c.id)}">${t('反饋有誤')}</button>` : ''}</td></tr>`))) : ''}
      ${panel(t('完整回應（結構化知識）'), `<details style="padding:0 12px"><summary>${t('展開 JSON')}</summary><pre class="mono-block">${esc(JSON.stringify(r, null, 2))}</pre></details>`)}`;
    $('#plan-box').innerHTML = r.plan ? panel(t('取值規劃'), `<div class="panel-body">${planHtml(r.plan)}</div>`) : '';
    $$('.disambig').forEach(b => (b.onclick = () => { $('#ask-form [name=subjectIds]').value = b.dataset.id; $('#ask-form').requestSubmit(); }));
    $('#need-ask')?.addEventListener('click', () => {
      const values = {};
      $$('#ask-result .need-box [name]').forEach(el => { values[el.name] = el.type === 'checkbox' ? el.checked : el.value; });
      let more;
      try { more = needInputsPayload(values, r.needInputs); } catch (err) { return showError(err, $('#ask-result .need-box')); }
      for (const [id, v] of Object.entries(more)) st.inputs[id] = { ...(st.inputs[id] || {}), ...v };
      ask(true);
    });
  };
  // 取值進行中：按 retryAfterMs 讀 GET /asks/{askId}，取到值後換成完整答案；換了問題就停
  const poll = async (r, seq) => {
    while (r.status === 'fetching' && seq === st.seq && document.body.contains($('#ask-result'))) {
      await new Promise(res => setTimeout(res, r.retryAfterMs || 2000));
      if (seq !== st.seq) return;
      r = await get(`/api/v1/asks/${encodeURIComponent(r.askId)}`);
      if (seq === st.seq && document.body.contains($('#ask-result'))) show(r);
    }
  };
  const ask = async (keepInputs = false) => {
    const d = formData($('#ask-form'));
    if (!keepInputs || d.question !== st.question) st.inputs = keepInputs ? st.inputs : {};
    st.question = d.question;
    const seq = ++st.seq;
    st.started = Date.now();
    $('#ask-result').innerHTML = `<div class="panel panel-body muted">${t('查詢中…')}</div>`;
    try {
      const r = (await post('/api/v1/ask', { question: d.question, compose: d.compose, subjectIds: d.subjectIds ? d.subjectIds.split(/[,，\s]+/).filter(Boolean) : [], inputs: st.inputs, wait: 8 })).data;
      if (seq !== st.seq) return;
      show(r);
      if (r.status === 'fetching') await poll(r, seq);
    } catch (err) {
      if (seq === st.seq) $('#ask-result').innerHTML = `<div class="notice warn">${esc(err.message)}</div>`;
    }
  };
  $$('.example').forEach(b => (b.onclick = () => { $('#ask-form textarea').value = b.textContent; $('#ask-form').requestSubmit(); }));
  $('#ask-form').onsubmit = e => { e.preventDefault(); ask(false); };
};

PAGES.prompt = async () => {
  const asked = new URLSearchParams(location.hash.split('?')[1] || '').get('role');
  const role = ['consumer', 'tracer', 'qa'].includes(asked) ? asked : 'producer';
  const query = new URLSearchParams({ ...(role !== 'producer' ? { role } : {}), lang: locale() }).toString();
  const res = await fetch(`/api/v1/prompt?${query}`);
  const md = await res.text();
  const url = `${location.origin}/api/v1/prompt?${query}`;
  setActions(`<div class="segmented" role="tablist"><button class="${role === 'producer' ? 'active' : ''}" id="r-prod">${t('生產教程')}</button><button class="${role === 'consumer' ? 'active' : ''}" id="r-cons">${t('消費教程')}</button><button class="${role === 'tracer' ? 'active' : ''}" id="r-trace" title="${esc(t('給有代碼的編碼智能體：按用例追蹤代碼、經 API 交草稿'))}">${t('代碼追蹤教程')}</button><button class="${role === 'qa' ? 'active' : ''}" id="r-qa" title="${esc(t('給管理對外問答的智能體：建服務、批准公開、試問、上線'))}">${t('對外問答教程')}</button></div><button class="button" id="dl-md">${t('下載 Markdown')}</button>`);
  content().innerHTML = `<div class="stack">${panel(t('拉取地址（無需金鑰）'), `<div class="panel-body stack-sm"><div class="copy-row"><code>${esc(url)}</code><button class="button" id="copy-url">${t('複製')}</button></div><div class="copy-row"><code>curl -s '${esc(url)}'</code><button class="button" id="copy-curl">${t('複製')}</button></div><p class="muted" style="font-size:12px">${t('把這個地址交給三方智能體：先讀教程，再用你在「API 金鑰」頁發放的金鑰調用 API。教程內容會隨知識庫規模、領域代碼和有效期參數即時生成。')} ${t('網址中的 lang 參數決定教程語言（zh-TW / zh-CN / en）。')}</p></div>`)}
    ${panel(t('教程內容'), `<div class="panel-body prose">${markdown(md)}</div>`)}</div>`;
  $('#r-prod').onclick = () => (location.hash = 'prompt');
  $('#r-cons').onclick = () => (location.hash = 'prompt?role=consumer');
  $('#r-trace').onclick = () => (location.hash = 'prompt?role=tracer');
  $('#r-qa').onclick = () => (location.hash = 'prompt?role=qa');
  $('#copy-url').onclick = () => copy(url);
  $('#copy-curl').onclick = () => copy(`curl -s '${url}'`);
  $('#dl-md').onclick = () => download(`knowledge-${role}-prompt${locale() === 'zh-TW' ? '' : `.${locale()}`}.md`, md, 'text/markdown');
};

PAGES.keys = async () => {
  const list = await get('/admin/api/keys');
  setActions(`<button class="button primary" id="add-key">${t('發放金鑰')}</button>`);
  const kindName = k => mapText(SOURCE_KIND, k);
  // 確認權限按種類分開授予（值是 API 的值，不翻譯）；規則相同：必須附審閱版本、受指定負責人限制
  const CONFIRM_SCOPES = [['assertions:confirm', t('斷言')], ['relations:confirm', t('關係')], ['bindings:confirm', t('客體綁定')]];
  const isConfirmScope = s => CONFIRM_SCOPES.some(([c]) => c === s);
  const confirmScopes = k => CONFIRM_SCOPES.map(([s]) => s).filter(s => (k.scopes || []).includes(s));
  const confirmHelp = t('確認權限疊加在「智能體 + 貢獻者」金鑰上，按種類分開授予：assertions:confirm 確認斷言、relations:confirm 確認關係、bindings:confirm 確認客體綁定。持有的金鑰可以在用戶明確同意後把已審閱的 L1、L2 條目確認為 L0（必須附審閱版本，沒有證據時一併提供來源；沒有權限的種類仍需負責人；有指定負責人的主體仍只限負責人）。審計記為這把金鑰，不會記成負責人。');
  // 發布權限與確認權限規則相同：必須附審閱過的草稿版本（etag）、受指定審閱人與四眼限制
  const DOC_SCOPES = [['docs:publish', t('發布文檔')], ['docs:manage', t('整理文檔庫')]];
  const isDocScope = s => DOC_SCOPES.some(([d]) => d === s);
  const docScopes = k => DOC_SCOPES.map(([s]) => s).filter(s => (k.scopes || []).includes(s));
  const publishHelp = t('發布權限 docs:publish 同樣疊加在「智能體 + 貢獻者」金鑰上：持有的金鑰可以在用戶審閱並明確同意後經 API 發布文檔（任何模板都可以；必須附審閱過的草稿版本 etag；文檔指定了審閱人時只限名單；四眼模板不能發布自己參與編寫的版本）。審計記為這把金鑰，歷史標「授權發布」。');
  // 整理權限：文檔庫裡原本只有負責人（人）能做的其他操作；和發布分開授予
  const manageHelp = t('整理權限 docs:manage 讓智能體在文檔庫裡做負責人能做的其他事：退回、廢止、確認複審、改審閱人、移動文檔、建立和修改文件夾、標籤、模板、登記檔案和代碼倉庫；同時持有發布權限時還能生成手冊。不包含發布，也不能刪除已發布的文檔（只有管理員可以）；指定了審閱人的文檔仍只限名單。每次操作都記為這把金鑰。');
  // 註冊權限與確認權限規則相同：必須附審閱版本（dryRun 或審閱計劃返回的 reviewVersion）；管道本身仍只限負責人
  const REGISTER_SCOPE = 'actions:register';
  const REGISTER_SCOPES = [[REGISTER_SCOPE, t('註冊和綁定 Action')]];
  const hasRegister = k => (k.scopes || []).includes(REGISTER_SCOPE);
  const registerHelp = t('註冊權限 actions:register 同樣疊加在「智能體 + 貢獻者」金鑰上：持有的金鑰可以在用戶審閱並明確同意後經 API 在已登記的管道上註冊 Action（RPA Action 鎖定場景目前的發布版本並確認只讀）、修改 Action、採用場景的新發布版本（必須附 dryRun 或審閱計劃返回的審閱版本；啟用時向 RPA 核對版本和內容雜湊）。管道本身的新建、修改、測試和 Action 試運行仍由負責人執行；把 Action 掛到客體只需貢獻者。審計記為這把金鑰，標「授權註冊」。');
  // 受控寫入：註冊、發布、執行是三項分開的權限，各自授予、各自收回；負責人（人）也要另外授予
  const WRITE_SCOPE_LIST = [['actions:publish-write', t('發布寫入 Action：預檢和正式發布')], ['actions:execute-write', t('執行寫入 Action：真的建表')]];
  const isWriteScope = s => WRITE_SCOPE_LIST.some(([w]) => w === s);
  const writeScopes = k => (k.scopes || []).filter(isWriteScope);
  const writeHelp = t('寫入權限和註冊分開授予：actions:publish-write 可以預檢和正式發布寫入 Action（同時要有註冊權限）；actions:execute-write 可以執行已發布的寫入，每次都要重新輸入表名確認。試跑草稿也會真的建表，兩項都要有。已有的金鑰不會自動得到這兩項，人類負責人也要另外授予；收回後立即生效，還在排隊的執行也不會派發。');
  const canGrant = k => k.kind === 'agent' && k.role === 'contributor';
  // 對外問答權限（public-qa.md §10.1）：可以疊加在「智能體 + 貢獻者」或「人 + 負責人」金鑰上；人類負責人自帶 qa:read、qa:confirm
  const QA_SCOPES = [['qa:read', t('看服務、記錄和統計，試問')], ['qa:manage', t('新建、修改、上線暫停服務，改訪問方式')], ['qa:confirm', t('批准公開待確認的內容')]];
  const isQaScope = s => QA_SCOPES.some(([q]) => q === s);
  const qaScopes = k => (k.scopes || []).filter(isQaScope);
  const canGrantQa = k => canGrant(k) || (k.kind === 'human' && k.role === 'owner');
  const qaHelp = t('對外問答權限可以疊加在「智能體 + 貢獻者」或「人 + 負責人」金鑰上：qa:read 看服務、對話記錄和統計，可以試問；qa:manage 新建、修改、上線、暫停服務，改開放規則和訪問方式；qa:confirm 批准公開待確認的內容（必須附審閱版本，受指定負責人和四眼限制；服務設了「只接受人確認」時智能體金鑰不能批准）。人類負責人自帶 qa:read 和 qa:confirm。審計記為這把金鑰。');
  const scopeChecks = (held = [], scopes = CONFIRM_SCOPES, legend = t('附加權限：允許確認為 L0')) => `<fieldset class="field-set" style="margin-top:12px"><legend>${esc(legend)}</legend>${scopes.map(([s, label]) => `<label class="check"><input type="checkbox" data-scope="${esc(s)}" ${held.includes(s) ? 'checked' : ''}> ${esc(t('{kind}（{scope}）', { kind: label, scope: s }))}</label>`).join('')}</fieldset>`;
  const checkedScopes = box => $$('input[data-scope]', box).filter(el => el.checked).map(el => el.dataset.scope);
  const heldScopes = k => [...confirmScopes(k), ...docScopes(k), ...(hasRegister(k) ? [REGISTER_SCOPE] : []), ...writeScopes(k), ...qaScopes(k)];
  const scopeCell = k => (heldScopes(k).length ? `${heldScopes(k).map(s => pill(s, 'amber')).join(' ')}${k.scopesUpdatedAt ? `<span class="cell-sub">${esc(t('授予於 {time}', { time: fmtTime(k.scopesUpdatedAt) }))}</span>` : ''}` : grantCountHtml(k) || '—');
  const grantHelp = t('取值授權加在「智能體 + 消費者」金鑰上：逐個增加門檻為貢獻者的取值 Action 的調用權，角色和 Action 的門檻都不變，隨時可以收回。');
  content().innerHTML = `<p class="notice" style="margin-bottom:12px">${t('角色：消費者只能讀取與問答；貢獻者可提交知識（最高 L1）；負責人（只能是人）可確認晉升、裁決衝突、判定失效。管道金鑰提交的知識按管道校驗結果直接定級。')} ${esc(confirmHelp)} ${esc(publishHelp)} ${esc(manageHelp)} ${esc(registerHelp)} ${esc(writeHelp)} ${esc(qaHelp)} ${esc(grantHelp)} ${esc(t('人員金鑰（類型「人」）可以登入後台，也可以直接調用 API，權限與後台相同，例如經 API 發布文檔（歷史標「經 API」）。'))}</p>${panel(t('API 金鑰（{n}）', { n: list.length }), table([t('名稱'), 'ID', t('類型'), t('角色'), t('附加權限'), t('前綴'), t('建立'), t('最近使用'), t('狀態'), t('操作')], list.map(k => `<tr><td>${esc(k.name)}</td><td class="mono">${esc(k.id)}</td><td>${esc(kindName(k.kind))}</td><td>${esc(mapText(ROLE_TEXT, k.role))}</td><td>${scopeCell(k)}</td><td class="mono">${esc(k.prefix)}…</td><td>${fmtTime(k.createdAt)}</td><td>${ago(k.lastUsedAt)}</td><td>${k.disabled ? pill(t('已停用'), 'red') : pill(t('啟用'), 'green')}</td><td><div class="cell-actions">${canHoldGrants(k) ? `<button class="text-btn fetch-key" data-id="${esc(k.id)}">${t('取值授權')}</button>` : ''}${!canGrant(k) && !confirmScopes(k).length ? '' : `<button class="text-btn scope-key" data-id="${esc(k.id)}">${t('確認權限')}</button>`}${!canGrant(k) && !docScopes(k).length ? '' : `<button class="text-btn publish-key" data-id="${esc(k.id)}">${t('文檔權限')}</button>`}${!canGrant(k) && !hasRegister(k) ? '' : `<button class="text-btn register-key" data-id="${esc(k.id)}">${t('Action 權限')}</button>`}${!canGrantQa(k) && !writeScopes(k).length ? '' : `<button class="text-btn write-key" data-id="${esc(k.id)}">${t('寫入權限')}</button>`}${!canGrantQa(k) && !qaScopes(k).length ? '' : `<button class="text-btn qa-key" data-id="${esc(k.id)}">${t('對外問答權限')}</button>`}<button class="text-btn toggle-key" data-id="${esc(k.id)}" data-disabled="${k.disabled ? '0' : '1'}">${k.disabled ? t('啟用') : t('停用')}</button><button class="text-btn del-key" data-id="${esc(k.id)}" style="color:var(--danger)">${t('刪除')}</button></div></td></tr>`), t('尚未發放金鑰')))}`;
  $('#add-key').onclick = () => { let picker = null; modal(t('發放 API 金鑰'), `${field(t('名稱'), input('name', '', `required placeholder="${esc(t('例如：庫存域冷啟動智能體'))}"`))}<div class="field-pair">${field(t('類型'), select('kind', [['agent', t('智能體')], ['human', t('人')], ['pipeline', t('管道（自動同步）')]], 'agent'))}${field(t('角色'), select('role', [['contributor', t('貢獻者：生產 + 消費')], ['consumer', t('消費者：只讀與問答')], ['owner', t('負責人（僅限人）')]], 'contributor'))}</div><div id="confirm-scope-row">${scopeChecks()}<p class="muted" style="font-size:12px;margin-top:4px">${esc(confirmHelp)}</p>${scopeChecks([], DOC_SCOPES, t('附加權限：文檔庫'))}<p class="muted" style="font-size:12px;margin-top:4px">${esc(publishHelp)}</p><p class="muted" style="font-size:12px;margin-top:4px">${esc(manageHelp)}</p>${scopeChecks([], REGISTER_SCOPES, t('附加權限：允許註冊和綁定 Action'))}<p class="muted" style="font-size:12px;margin-top:4px">${esc(registerHelp)}</p></div><div id="qa-scope-row">${scopeChecks([], WRITE_SCOPE_LIST, t('附加權限：受控寫入'))}<p class="muted" style="font-size:12px;margin-top:4px">${esc(writeHelp)}</p>${scopeChecks([], QA_SCOPES, t('附加權限：對外問答'))}<p class="muted" style="font-size:12px;margin-top:4px">${esc(qaHelp)}</p></div><details id="fetch-grant-row" class="fg-new"><summary>${esc(t('附加權限：取值授權（選填，預設沒有）'))}</summary><p class="muted" style="font-size:12px;margin-top:4px">${esc(grantHelp)}</p><div id="fg-root"></div></details>`, {
    label: t('發放'),
    run: async () => {
      const box = $('#dialog-content');
      const form = formData(box);
      const chosen = checkedScopes(box);
      const fetchActionGrants = canHoldGrants(form) ? picker?.change() : null;
      const r = await post('/admin/api/keys', { name: form.name, kind: form.kind, role: form.role, ...(fetchActionGrants ? { fetchActionGrants } : {}), scopes: canGrant(form) ? chosen : canGrantQa(form) ? chosen.filter(s => isQaScope(s) || isWriteScope(s)) : [] });
      modal(t('金鑰已發放'), `<p class="notice warn">${t('金鑰只顯示這一次，請立即保存。')}</p><div class="copy-row" style="margin-top:10px"><code id="new-secret">${esc(r.data.secret)}</code><button class="button" id="copy-secret">${t('複製')}</button></div><p class="muted" style="font-size:12px;margin-top:10px">${t('使用方式：{usage}；教程地址：{url}', { usage: `<code>Authorization: Bearer ${esc(r.data.prefix)}…</code>`, url: `<code>${esc(location.origin)}/api/v1/prompt</code>` })}</p>`);
      $('#copy-secret').onclick = () => copy(r.data.secret);
      PAGES.keys();
      return true;
    }
  });
    // 附加權限只疊加在「智能體 + 貢獻者」上：其他組合不顯示勾選框
    const box = $('#dialog-content');
    const sync = () => { const f = formData(box); $('#confirm-scope-row', box).hidden = !canGrant(f); $('#qa-scope-row', box).hidden = !canGrantQa(f); $('#fetch-grant-row', box).hidden = !canHoldGrants(f); };
    $$('select', box).forEach(el => el.addEventListener('change', sync));
    sync();
    // 取值授權的清單展開時才讀
    $('#fetch-grant-row', box).addEventListener('toggle', async () => {
      if (picker) return;
      picker = grantPicker($('#fg-root', box));
      try { picker.load((await get('/admin/api/fetch-grants')).items); } catch (err) { picker = null; showError(err, box); }
    });
  };
  $$('.fetch-key').forEach(b => (b.onclick = () => openFetchGrants(list.find(x => x.id === b.dataset.id), { render }).catch(err => showError(err))));
  $$('.toggle-key').forEach(b => (b.onclick = async () => { await patch(`/admin/api/keys/${b.dataset.id}`, { disabled: b.dataset.disabled === '1' }); render(); }));
  // 授予、收回確認權限：勾選要保留的種類，保存時 PATCH 完整列表（其他附加權限保留），立即生效
  $$('.scope-key').forEach(b => (b.onclick = () => {
    const k = list.find(x => x.id === b.dataset.id);
    const held = confirmScopes(k);
    const intro = t('「{name}」（{id}）可以把哪些種類的條目確認為 L0？取消勾選即收回，之後確認該種類會返回 403。', { name: k.name, id: k.id });
    modal(t('確認權限'), `<p>${esc(intro)}</p>${canGrant(k) ? '' : `<p class="notice warn" style="margin-top:10px">${esc(t('這把金鑰不是「智能體 + 貢獻者」，附加權限不生效，只能收回。'))}</p>`}${scopeChecks(held)}<p class="notice warn" style="margin-top:10px">${esc(confirmHelp)}</p>`, {
      label: t('保存'),
      run: async () => {
        const chosen = checkedScopes($('#dialog-content'));
        if (!canGrant(k) && chosen.some(s => !held.includes(s))) throw new Error(t('這把金鑰不是「智能體 + 貢獻者」，附加權限不生效，只能收回。'));
        await patch(`/admin/api/keys/${k.id}`, { scopes: [...(k.scopes || []).filter(s => !isConfirmScope(s)), ...chosen] });
        render();
      }
    });
  }));
  // 授予、收回文檔庫的權限：只改 docs:*，其他附加權限保留，立即生效
  $$('.publish-key').forEach(b => (b.onclick = () => {
    const k = list.find(x => x.id === b.dataset.id);
    const intro = t('「{name}」（{id}）在文檔庫裡可以做什麼？取消勾選即收回，之後相應操作會返回 403。', { name: k.name, id: k.id });
    modal(t('文檔權限'), `<p>${esc(intro)}</p>${canGrant(k) ? '' : `<p class="notice warn" style="margin-top:10px">${esc(t('這把金鑰不是「智能體 + 貢獻者」，附加權限不生效，只能收回。'))}</p>`}${scopeChecks(docScopes(k), DOC_SCOPES, t('附加權限：文檔庫'))}<p class="notice warn" style="margin-top:10px">${esc(publishHelp)}</p><p class="notice warn" style="margin-top:8px">${esc(manageHelp)}</p>`, {
      label: t('保存'),
      run: async () => {
        const chosen = checkedScopes($('#dialog-content'));
        if (!canGrant(k) && chosen.some(s => !docScopes(k).includes(s))) throw new Error(t('這把金鑰不是「智能體 + 貢獻者」，附加權限不生效，只能收回。'));
        await patch(`/admin/api/keys/${k.id}`, { scopes: [...(k.scopes || []).filter(s => !isDocScope(s)), ...chosen] });
        render();
      }
    });
  }));
  // 授予、收回註冊權限：只改 actions:register，其他附加權限保留，立即生效
  $$('.register-key').forEach(b => (b.onclick = () => {
    const k = list.find(x => x.id === b.dataset.id);
    const intro = t('「{name}」（{id}）可以經 API 註冊和綁定 Action 嗎？取消勾選即收回，之後註冊、修改、採用新版本會返回 403。', { name: k.name, id: k.id });
    modal(t('Action 權限'), `<p>${esc(intro)}</p>${canGrant(k) ? '' : `<p class="notice warn" style="margin-top:10px">${esc(t('這把金鑰不是「智能體 + 貢獻者」，附加權限不生效，只能收回。'))}</p>`}${scopeChecks(hasRegister(k) ? [REGISTER_SCOPE] : [], REGISTER_SCOPES, t('附加權限：允許註冊和綁定 Action'))}<p class="notice warn" style="margin-top:10px">${esc(registerHelp)}</p>`, {
      label: t('保存'),
      run: async () => {
        const grant = checkedScopes($('#dialog-content')).includes(REGISTER_SCOPE);
        if (!canGrant(k) && grant && !hasRegister(k)) throw new Error(t('這把金鑰不是「智能體 + 貢獻者」，附加權限不生效，只能收回。'));
        await patch(`/admin/api/keys/${k.id}`, { scopes: [...(k.scopes || []).filter(s => s !== REGISTER_SCOPE), ...(grant ? [REGISTER_SCOPE] : [])] });
        render();
      }
    });
  }));
  // 授予、收回寫入權限：發布和執行分開勾選；只傳有變的兩項（grant / revoke），其他附加權限不動
  $$('.write-key').forEach(b => (b.onclick = () => {
    const k = list.find(x => x.id === b.dataset.id);
    const held = writeScopes(k);
    const refuse = t('這把金鑰不是「智能體 + 貢獻者」或「人 + 負責人」，寫入權限不生效，只能收回。');
    modal(t('寫入權限'), `<p>${esc(t('「{name}」（{id}）可以發布或執行寫入 Action 嗎？取消勾選即收回，之後相應操作會返回 403。', { name: k.name, id: k.id }))}</p>${canGrantQa(k) ? '' : `<p class="notice warn" style="margin-top:10px">${esc(refuse)}</p>`}${scopeChecks(held, WRITE_SCOPE_LIST, t('附加權限：受控寫入'))}<p class="notice warn" style="margin-top:10px">${esc(writeHelp)}</p>`, {
      label: t('保存'),
      run: async () => {
        const chosen = checkedScopes($('#dialog-content'));
        const grant = chosen.filter(s => !held.includes(s));
        const revoke = held.filter(s => !chosen.includes(s));
        if (!canGrantQa(k) && grant.length) throw new Error(refuse);
        if (grant.length || revoke.length) await patch(`/admin/api/keys/${k.id}`, { ...(grant.length ? { grant } : {}), ...(revoke.length ? { revoke } : {}) });
        render();
      }
    });
  }));
  // 授予、收回對外問答權限：只改 qa:*，其他附加權限保留，立即生效
  $$('.qa-key').forEach(b => (b.onclick = () => {
    const k = list.find(x => x.id === b.dataset.id);
    const held = qaScopes(k);
    const intro = t('「{name}」（{id}）在對外問答上可以做什麼？取消勾選即收回，之後相應操作會返回 403。', { name: k.name, id: k.id });
    modal(t('對外問答權限'), `<p>${esc(intro)}</p>${canGrantQa(k) ? '' : `<p class="notice warn" style="margin-top:10px">${esc(t('這把金鑰不是「智能體 + 貢獻者」或「人 + 負責人」，對外問答權限不生效，只能收回。'))}</p>`}${scopeChecks(held, QA_SCOPES, t('附加權限：對外問答'))}<p class="notice warn" style="margin-top:10px">${esc(qaHelp)}</p>`, {
      label: t('保存'),
      run: async () => {
        const chosen = checkedScopes($('#dialog-content'));
        if (!canGrantQa(k) && chosen.some(s => !held.includes(s))) throw new Error(t('這把金鑰不是「智能體 + 貢獻者」或「人 + 負責人」，對外問答權限不生效，只能收回。'));
        await patch(`/admin/api/keys/${k.id}`, { scopes: [...(k.scopes || []).filter(s => !isQaScope(s)), ...chosen] });
        render();
      }
    });
  }));
  $$('.del-key').forEach(b => (b.onclick = () => modal(t('刪除金鑰'), `<p>${esc(t('確定刪除 {id}？使用此金鑰的智能體將無法訪問。', { id: b.dataset.id }))}</p>`, { label: t('刪除'), run: async () => { await del(`/admin/api/keys/${b.dataset.id}`); render(); } })));
};

PAGES.apidoc = async () => {
  const spec = await (await fetch('/api/v1/openapi.json', { headers: { 'accept-language': locale() } })).json();
  const rows = [];
  for (const [p, methods] of Object.entries(spec.paths)) for (const [m, op] of Object.entries(methods)) rows.push({ tag: op.tags[0], m: m.toUpperCase(), p, op });
  const tags = [...new Set(rows.map(r => r.tag))];
  setActions('<a class="button" href="/api/v1/openapi.json" target="_blank" rel="noopener">openapi.json</a>');
  content().innerHTML = `<div class="stack">${panel(t('基本資訊'), `<div class="panel-body"><dl class="kv"><dt>${t('根地址')}</dt><dd class="mono">${esc(spec.servers[0].url)}</dd><dt>${t('認證')}</dt><dd>${t('<code>Authorization: Bearer &lt;API 金鑰&gt;</code>（教程、Schema、OpenAPI 公開）')}</dd><dt>${t('回應')}</dt><dd>${t('<code>{ data, commit?, warnings? }</code>；錯誤 <code>{ error: { code, message } }</code>')}</dd><dt>${t('語言')}</dt><dd>${t('錯誤訊息、提示與教程按 <code>Accept-Language</code> 或 <code>?lang=</code> 返回（zh-TW / zh-CN / en）；枚舉值（主體類型、關係類型等）在所有語言中保持原文。')}</dd></dl></div>`)}${tags.map(tg => panel(esc(tg), table([t('方法'), t('路徑'), t('說明'), t('角色')], rows.filter(r => r.tag === tg).map(r => `<tr><td>${pill(r.m, r.m === 'GET' ? '' : 'blue')}</td><td class="mono">${esc(r.p)}</td><td class="wrap">${esc(r.op.summary)}</td><td>${esc(r.op['x-role'] || r.op.description)}</td></tr>`)))).join('')}</div>`;
};

const AUTH_TEXT = { local: tk('本地倉庫（無遠端）'), https: tk('HTTPS（無權杖，僅公開倉庫可讀）'), 'https-token': tk('HTTPS 存取權杖'), 'ssh-deploy-key': tk('SSH 部署金鑰'), 'ssh-system': tk('SSH（未產生部署金鑰，使用本機 ssh 設定）') };
const authText = k => (AUTH_TEXT[k] ? t(AUTH_TEXT[k]) : k);
const isSshUrl = u => /^(?:git\+)?ssh:\/\//i.test(u) || (!u.includes('://') && /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:\S/.test(u));
const githubDeployKeyUrl = u => {
  const m = u.match(/^(?:git@github\.com:|(?:git\+)?ssh:\/\/git@(?:ssh\.)?github\.com(?::\d+)?\/|https:\/\/github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return m ? `https://github.com/${m[1]}/${m[2]}/settings/keys/new` : null;
};
const urlAuth = (u, token, hasKey) => (!u ? 'local' : isSshUrl(u) ? (hasKey ? 'ssh-deploy-key' : 'ssh-system') : token ? 'https-token' : 'https');

function sshPanel(ssh) {
  if (!ssh.available) return panel(t('SSH 部署金鑰'), `<div class="panel-body"><p class="notice warn">${t('這台伺服器沒有安裝 OpenSSH 客戶端（ssh、ssh-keygen），無法使用 SSH 部署金鑰。容器映像已內置；本機運行請先安裝 OpenSSH。')}</p></div>`);
  const source = { generated: t('後台產生（ed25519）'), imported: t('後台貼上的私鑰'), env: t('環境變數 KNOWLEDGE_GIT_SSH_KEY_FILE（{file}）', { file: ssh.keyFile }) }[ssh.source] || '—';
  const key = ssh.hasKey
    ? `<div class="copy-row"><code id="ssh-pub">${esc(ssh.publicKey)}</code><button class="button" type="button" id="copy-pub">${t('複製公鑰')}</button></div>
      <dl class="kv" style="margin-top:8px"><dt>${t('指紋')}</dt><dd class="mono">${esc(ssh.fingerprint || '—')}</dd><dt>${t('來源')}</dt><dd>${esc(source)}</dd>${ssh.createdAt ? `<dt>${t('建立時間')}</dt><dd>${fmtTime(ssh.createdAt)}</dd>` : ''}</dl>`
    : `<p class="notice">${t('尚未產生部署金鑰。倉庫地址使用 SSH 形式時，需要先產生（或貼上）部署金鑰，並把公鑰添加到倉庫。')}</p>`;
  const buttons = ssh.source === 'env' ? '' : ssh.hasKey
    ? `<button class="button" type="button" id="ssh-generate">${t('重新產生')}</button><button class="button" type="button" id="ssh-import">${t('貼上私鑰替換')}</button><button class="button danger" type="button" id="ssh-remove">${t('刪除金鑰')}</button>`
    : `<button class="button primary" type="button" id="ssh-generate">${t('產生部署金鑰')}</button><button class="button" type="button" id="ssh-import">${t('貼上已有私鑰')}</button>`;
  const hosts = ssh.hostKeys.length
    ? `<details style="margin-top:10px"><summary>${t('已記下的主機指紋（{n}）', { n: ssh.hostKeys.length })}</summary><ul class="mono" style="font-size:11px;margin:8px 0;padding-left:18px">${ssh.hostKeys.map(h => `<li>${esc(h)}</li>`).join('')}</ul><p class="muted" style="font-size:12px">${t('首次連接時記下，之後主機指紋不符會拒絕連接。GitHub 的官方指紋見 <a href="https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints" target="_blank" rel="noopener">GitHub 文檔</a>。')}</p><button class="button" type="button" id="ssh-clear-hosts">${t('清除主機指紋')}</button></details>`
    : `<p class="muted" style="font-size:12px;margin-top:10px">${t('首次連接時會記下遠端主機指紋，之後指紋不符會拒絕連接。')}</p>`;
  return panel(t('SSH 部署金鑰'), `<div class="panel-body">${key}
    <div class="actions" style="margin-top:10px">${buttons}</div>
    <div class="prose" style="font-size:12px;margin-top:12px"><ol>
      <li>${t('倉庫地址填 SSH 形式，例如 <code>git@github.com:your-org/knowledge.git</code>。')}</li>
      <li>${t('產生部署金鑰，點「複製公鑰」。')}</li>
      <li>${t('到倉庫 <strong>Settings › Deploy keys › Add deploy key</strong> 貼上公鑰，勾選 <strong>Allow write access</strong>（知識寫入需要推送）。')}<a id="deploy-link" target="_blank" rel="noopener" hidden>${t('打開這個倉庫的 Deploy keys 頁面')}</a></li>
      <li>${t('點「測試連接」，通過後「保存並切換」。')}</li>
    </ol></div>${hosts}</div>`);
}

let repoDraft = null; // 金鑰操作後重繪頁面時保留表單中尚未保存的輸入

PAGES.repo = async () => {
  const s = await get('/admin/api/settings');
  const g = s.git;
  const ssh = s.ssh;
  const src = k => (g[`${k}Source`] ? `<small>${esc(t('由環境變數 {name} 提供', { name: g[`${k}Source`].replace('env:', '') }))}</small>` : '');
  const st = s.gitStatus;
  content().innerHTML = `<div class="two-col"><div class="stack">${panel(t('Git 倉庫'), `<div class="panel-body"><form id="git-form">
    ${field(t('倉庫地址'), input('url', g.url, `placeholder="${esc(t('git@github.com:your-org/knowledge.git 或 https://…（留空為純本地倉庫）'))}"`), t('支持 SSH（部署金鑰）與 HTTPS（存取權杖）；知識以 YAML 檔案存放，每次寫入一個提交'))}${src('url')}
    <p class="muted" style="font-size:12px;margin:6px 0 0">${t('認證方式：')}<strong id="auth-mode"></strong></p>
    <div class="field-pair" style="margin-top:12px">${field(t('分支'), input('branch', g.branch))}${field(t('知識目錄'), input('subdir', g.subdir), t('倉庫內存放知識的子目錄'))}</div>
    <div class="field-pair">${field(t('存取權杖（僅 HTTPS）'), input('token', g.token, `type="password" autocomplete="off" placeholder="${esc(t('GitHub PAT 等；只存本地，不入庫'))}"`))}${field(t('權杖用戶名'), input('username', g.username))}</div>
    <div class="field-pair">${field(t('提交者名稱'), input('authorName', g.authorName))}${field(t('提交者郵箱'), input('authorEmail', g.authorEmail))}</div>
    <div class="field-pair">${field(t('自動拉取間隔（秒）'), input('pullIntervalSec', g.pullIntervalSec, 'type="number" min="15"'), t('定期拉取他人在 Git 中直接做的修改；重啟後生效'))}<label class="check" style="margin-top:22px"><input type="checkbox" name="autoPush" ${g.autoPush ? 'checked' : ''}> ${t('寫入後自動推送')}</label></div>
    <div class="actions" style="margin-top:14px"><button class="button" type="button" id="git-test">${t('測試連接')}</button><button class="button primary" type="submit">${t('保存並切換')}</button></div></form></div>`)}
    ${sshPanel(ssh)}</div>
    <div class="stack">${panel(t('同步狀態'), `<div class="panel-body"><dl class="kv"><dt>${t('遠端')}</dt><dd>${esc(st.remote || t('未配置'))}</dd><dt>${t('分支')}</dt><dd>${esc(st.branch)}</dd><dt>${t('認證')}</dt><dd>${esc(authText(st.auth) || '—')}</dd><dt>${t('本地目錄')}</dt><dd class="mono">${esc(s.repoDir)}</dd><dt>${t('最近拉取')}</dt><dd>${fmtTime(st.lastPullAt)}</dd><dt>${t('最近推送')}</dt><dd>${fmtTime(st.lastPushAt)}</dd><dt>${t('錯誤')}</dt><dd style="white-space:pre-wrap">${esc(st.lastError || t('無'))}</dd></dl><div class="actions" style="margin-top:12px"><button class="button" id="git-sync">${t('立即同步')}</button></div></div>`)}
    ${panel(t('示例資料'), `<div class="panel-body"><p style="font-size:12px">${t('載入設計文件中的「可售庫存」示例及庫存域試點主體（約 26 個主體、示意管道與 Action）。走真實流程：先提交為 L1/L2，再經 Action 校驗和負責人確認晉升。系統名、表名、接口名均為示意。')}${locale() === 'zh-TW' ? '' : ` ${t('示例資料的知識內容為繁體中文。')}`}</p><div class="actions" style="margin-top:10px"><button class="button" id="seed">${t('載入示例資料')}</button><button class="button" id="seed-uc" title="${esc(t('一篇已發布的用例（顧客提交訂單）和 3 個示意的代碼倉庫；要先載入示例資料'))}">${t('載入用例示例')}</button><button class="button" id="seed-uc-nest" title="${esc(t('子用例《為訂單選倉並預佔庫存》和包含它的《客服代客下單》；沒有用例示例時先載入它'))}">${t('載入用例嵌套示例')}</button><button class="button" id="seed-uc-scn" title="${esc(t('一筆訂單好幾次請求才走完的用例《等待支付：付款或逾時取消》，帶兩個場景；沒有用例示例時先載入它'))}">${t('載入用例場景示例')}</button></div></div>`)}</div></div>`;
  const form = $('#git-form');
  if (repoDraft) {
    for (const [k, v] of Object.entries(repoDraft)) if (form[k]) form[k].type === 'checkbox' ? (form[k].checked = v) : (form[k].value = v);
    repoDraft = null;
  }
  const rerender = () => { repoDraft = formData(form); render(); };
  const updateAuth = () => {
    const url = form.url.value.trim();
    $('#auth-mode').textContent = authText(urlAuth(url, form.token.value, ssh.hasKey));
    const link = $('#deploy-link');
    if (link) {
      const href = isSshUrl(url) ? githubDeployKeyUrl(url) : null;
      link.hidden = !href;
      if (href) link.href = href;
    }
  };
  form.url.oninput = updateAuth;
  form.token.oninput = updateAuth;
  updateAuth();
  $('#git-test').onclick = async () => { try { const r = await post('/admin/api/settings/git/test', formData(form)); const detail = r.data.empty ? t('倉庫為空，首次寫入會建立分支') : `${t('分支 {list}', { list: r.data.branches.join(t('、')) })}${r.data.branchExists ? '' : t('（目標分支尚不存在，將自動建立）')}`; toast(t('可連接（{auth}）：{detail}', { auth: authText(r.data.auth), detail }), 6000); } catch (e) { showError(e); } };
  form.onsubmit = async e => { e.preventDefault(); try { await put('/admin/api/settings/git', formData(form)); toast(t('已切換知識倉庫')); render(); } catch (err) { showError(err); } };
  $('#git-sync').onclick = async () => { try { const r = await post('/admin/api/sync'); toast(r.data.changed ? t('已拉取遠端更新並重新載入') : t('已是最新')); render(); } catch (e) { showError(e); } };
  $('#seed').onclick = async () => {
    const button = $('#seed');
    button.disabled = true;
    try {
      const { data } = await post('/admin/api/seed');
      toast(data.subjects ? t('已載入示例資料（{n} 個主體）', { n: data.subjects }) : data.docsAdded ? t('已補齊示例資料（新增 {n} 篇文檔，保留現有知識）', { n: data.docsAdded }) : t('示例資料已齊全，保留現有內容'));
      location.hash = data.subjects ? `subject/${data.focus}` : 'docs';
    } catch (e) { showError(e); }
    finally { button.disabled = false; }
  };
  $('#seed-uc').onclick = async () => {
    const button = $('#seed-uc');
    button.disabled = true;
    try {
      const { data } = await post('/admin/api/seed/usecases');
      toast(data.created ? t('已載入用例示例 {id}', { id: data.id }) : t('用例示例已存在（{id}）', { id: data.id }));
      location.hash = `doc/${data.id}`;
    } catch (e) { showError(e); }
    finally { button.disabled = false; }
  };
  $('#seed-uc-nest').onclick = async () => {
    const button = $('#seed-uc-nest');
    button.disabled = true;
    try {
      const { data } = await post('/admin/api/seed/usecases/nesting');
      toast(data.created ? t('已載入用例嵌套示例：{parent} 包含子用例 {child}', { parent: data.parent, child: data.child }) : t('用例嵌套示例已存在（{parent}）', { parent: data.parent }), 6000);
      location.hash = `doc/${data.parent}`;
    } catch (e) { showError(e); }
    finally { button.disabled = false; }
  };
  $('#seed-uc-scn').onclick = async () => {
    const button = $('#seed-uc-scn');
    button.disabled = true;
    try {
      const { data } = await post('/admin/api/seed/usecases/scenarios');
      toast(data.created ? t('已載入用例場景示例 {id}', { id: data.id }) : t('用例場景示例已存在（{id}）', { id: data.id }));
      location.hash = `doc/${data.id}`;
    } catch (e) { showError(e); }
    finally { button.disabled = false; }
  };
  if ($('#copy-pub')) $('#copy-pub').onclick = () => copy(ssh.publicKey);
  const generate = async () => { await post('/admin/api/settings/git/ssh-key'); toast(t('已產生部署金鑰：複製公鑰並添加到倉庫的 Deploy keys（勾選 Allow write access）'), 6000); rerender(); };
  if ($('#ssh-generate')) $('#ssh-generate').onclick = () => (ssh.hasKey
    ? modal(t('重新產生部署金鑰'), `<p class="notice warn">${t('舊的部署金鑰會立即被替換。需要把新公鑰添加到倉庫的 Deploy keys（並刪除舊的），否則同步會失敗。')}</p>`, { label: t('重新產生'), run: generate })
    : generate().catch(showError));
  if ($('#ssh-import')) $('#ssh-import').onclick = () => modal(t('貼上 SSH 私鑰'), `<p class="notice">${t('私鑰只存在服務本地的 DATA_DIR/ssh/（權限 0600），不進入知識倉庫，接口也不會返回私鑰。不支持有密碼保護的私鑰。')}</p>${field(t('私鑰'), textarea('privateKey', '', 'placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" spellcheck="false" autocomplete="off"'))}`, {
    label: t('保存'),
    run: async () => { await post('/admin/api/settings/git/ssh-key', formData($('#dialog-content'))); toast(t('已保存私鑰；請確認對應公鑰已添加到倉庫的 Deploy keys')); rerender(); }
  });
  if ($('#ssh-remove')) $('#ssh-remove').onclick = () => modal(t('刪除部署金鑰'), `<p>${t('刪除後，SSH 倉庫地址將無法用部署金鑰認證；記得也到倉庫的 Deploy keys 刪除對應公鑰。')}</p>`, { label: t('刪除'), run: async () => { await del('/admin/api/settings/git/ssh-key'); rerender(); } });
  if ($('#ssh-clear-hosts')) $('#ssh-clear-hosts').onclick = () => modal(t('清除主機指紋'), `<p>${t('只在遠端主機確實更換了金鑰時使用。清除後，下次連接會重新記下主機指紋。')}</p>`, { label: t('清除'), run: async () => { await del('/admin/api/settings/git/known-hosts'); rerender(); } });
};

PAGES.llm = async () => {
  const s = await get('/admin/api/settings');
  const l = s.llm;
  content().innerHTML = `<div class="two-col"><div>${panel('OpenRouter', `<div class="panel-body"><form id="llm-form">${field('API Key', input('apiKey', l.apiKey, 'type="password" autocomplete="off" placeholder="sk-or-…"'), l.apiKeySource ? t('由環境變數 {name} 提供', { name: l.apiKeySource.replace('env:', '') }) : t('只存本地 settings.json，不入知識倉庫'))}${field(t('模型'), input('model', l.model, 'placeholder="anthropic/claude-sonnet-4.5"'), t('OpenRouter 模型 ID，可隨時更換'))}${field(t('API 地址'), input('baseUrl', l.baseUrl))}<div class="field-pair">${field('Temperature', input('temperature', l.temperature, 'type="number" step="0.1" min="0" max="1"'))}${field(t('超時（毫秒）'), input('timeoutMs', l.timeoutMs, 'type="number" min="1000"'))}</div>${field(t('應用名稱（X-Title）'), input('appTitle', l.appTitle))}${field(t('實時數據交給模型組織答案'), select('shareRealtime', [['true', t('交給模型（不含標成「不交給模型」的欄位）')], ['false', t('不交：有實時值的問答用規則模板組織')]], String(l.shareRealtime !== false)), t('取值 Action 返回的業務數據會發送到 OpenRouter；不允許時關掉'))}<div class="actions" style="margin-top:14px"><button class="button" type="button" id="llm-test">${t('測試')}</button><button class="button primary" type="submit">${t('保存')}</button></div></form></div>`)}</div>
    <div>${panel(t('說明'), `<div class="panel-body prose"><p>${t('消費型 API 的 <code>/ask</code> 先按規約完成術語解析、動態取值和知識檢索，再把結構化知識交給模型組織成自然語言。')}</p><ul><li>${t('模型只能依據提供的知識作答，每個結論標註〔ID·層級〕。')}</li><li>${t('模型返回的引用會被校驗，不在知識範圍內的 ID 會被丟棄。')}</li><li>${t('未配置或調用失敗時，自動回退為規則模板組織的答案。')}</li><li>${t('答案使用與問題相同的語言；無法判斷時使用提問者的介面語言。')}</li><li>${t('動態問題先調用取值 Action：實時值照抄〔ACT·實時·時間〕，取值失敗時不給數字。')}</li></ul></div>`)}</div></div>`;
  $('#llm-form').onsubmit = async e => { e.preventDefault(); try { await put('/admin/api/settings/llm', formData($('#llm-form'))); toast(t('已保存')); render(); } catch (err) { showError(err); } };
  $('#llm-test').onclick = async () => { try { const r = await post('/admin/api/settings/llm/test'); toast(t('可用：{model}', { model: r.data.model })); } catch (e) { showError(e); } };
};

PAGES.rules = async () => {
  const s = await get('/admin/api/settings');
  const r = s.rules;
  const exp = r.expiryDays;
  const num = (name, v) => input(name, v, 'type="number" min="1" style="width:90px"');
  content().innerHTML = `<form id="rules-form" class="stack"><div class="two-col"><div class="stack">${panel(t('領域代碼'), `<div class="panel-body">${field(t('每行一個：代碼 名稱'), textarea('domains', r.domains.map(d => `${d.code} ${d.name}`).join('\n'), 'style="min-height:140px"'), t('代碼 2–6 個大寫字母，決定主體 ID 前綴，如 S-INV-0012'))}</div>`)}
    ${panel(t('其他參數'), `<div class="panel-body">${field(t('高頻主體比例'), input('highFrequencyRatio', r.highFrequencyRatio, 'type="number" step="0.01" min="0.01" max="1"'), t('L0 覆蓋率按被問得最多的前 N% 主體計算'))}${field(t('定期校驗間隔（小時，0 為關閉）'), input('validationIntervalHours', r.validationIntervalHours, 'type="number" min="0"'))}${field(t('對外訪問地址（教程中的 API 根地址）'), input('publicBaseUrl', s.server.publicBaseUrl, 'placeholder="https://knowledge.example.com"'), t('留空時按請求的 Host 推斷'))}</div>`)}${codeReposPanel(r)}</div>
    <div>${panel(t('有效期初值（天）'), table([t('條目'), t('類型'), t('天數')], [...Object.entries(exp.assertion).map(([k, v]) => `<tr><td>${t('斷言')}</td><td>${esc(tv(k))}</td><td>${num(`assertion.${k}`, v)}</td></tr>`), ...Object.entries(exp.relation).map(([k, v]) => `<tr><td>${t('關係')}</td><td>${esc(tv(k, 'rel'))}</td><td>${num(`relation.${k}`, v)}</td></tr>`), ...Object.entries(exp.binding).map(([k, v]) => `<tr><td>${t('綁定')}</td><td>${esc(t('{category}客體', { category: tv(k) }))}</td><td>${num(`binding.${k}`, v)}</td></tr>`)]))}</div></div><div class="actions"><button class="button primary" type="submit">${t('保存規則參數')}</button></div></form>`;
  $('#rules-form').onsubmit = async e => {
    e.preventDefault();
    const d = formData($('#rules-form'));
    const domains = d.domains.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const [code, ...name] = l.split(/\s+/); return { code: code.toUpperCase(), name: name.join(' ') }; });
    const expiryDays = { assertion: {}, relation: {}, binding: {} };
    for (const [k, v] of Object.entries(d)) { const m = /^(assertion|relation|binding)\.(.+)$/.exec(k); if (m) expiryDays[m[1]][m[2]] = Number(v); }
    try {
      await put('/api/v1/config', { domains, expiryDays, highFrequencyRatio: Number(d.highFrequencyRatio), validationIntervalHours: Number(d.validationIntervalHours), codeRepos: parseCodeRepos(d.codeRepos), codeWeb: (d.codeWeb || '').trim() });
      await put('/admin/api/settings/server', { publicBaseUrl: d.publicBaseUrl });
      schema = await get('/api/v1/schema');
      toast(t('已保存（規則參數已提交到知識倉庫）'));
      render();
    } catch (err) { showError(err); }
  };
};

const displayName = () => (me?.isAdmin ? t('管理員') : me?.name);
const roleText = () => (me?.isAdmin ? t('管理員（負責人權限）') : mapText(ROLE_TEXT, me?.role));

PAGES.account = async () => {
  const s = me.isAdmin ? await get('/admin/api/settings') : null;
  const pf = await loadPrefs(true);
  const prefsPanel = panel(t('個人偏好'), `<form class="panel-body" id="prefs-form">${field(t('我作為負責人的名字'), input('ownerName', pf.prefs?.ownerName || '', `maxlength="40" placeholder="${esc(displayName() || '')}"`), t('「我負責的」視圖和批量改負責人的預設值都用它；留空時用帳號名稱'))}
    <label class="check" style="margin-top:12px"><input type="checkbox" name="singleKeys" ${pf.prefs?.singleKeys === false ? '' : 'checked'}> ${t('啟用單鍵快捷鍵（j、k、x、a、t…）')}</label><p class="muted small">${t('關閉後只保留帶 {mod} 的快捷鍵，以免誤觸或與讀屏軟件衝突。按 ? 查看全部快捷鍵。', { mod: kbd('mod').replace(/<\/?kbd>/g, '') })}</p>
    <div class="actions" style="margin-top:12px"><button class="button primary" type="submit">${t('保存')}</button></div></form>`);
  content().innerHTML = `<div class="two-col"><div class="stack">${panel(t('目前身份'), `<div class="panel-body"><dl class="kv"><dt>${t('名稱')}</dt><dd>${esc(displayName())}</dd><dt>ID</dt><dd class="mono">${esc(me.id)}</dd><dt>${t('角色')}</dt><dd>${esc(roleText())}</dd><dt>${t('語言')}</dt><dd>${localeSelect('account-lang')}</dd></dl><div class="actions" style="margin-top:12px"><button class="button" id="logout">${t('登出')}</button></div></div>`)}${prefsPanel}</div>
    <div>${s ? panel(t('修改管理員密碼'), `<div class="panel-body">${s.adminPasswordFromEnv ? `<p class="notice">${t('密碼由環境變數 ADMIN_PASSWORD 提供，請在部署環境中修改。')}</p>` : `<form id="pw-form">${field(t('新密碼（至少 8 位）'), input('password', '', 'type="password" autocomplete="new-password" required minlength="8"'))}<div class="actions" style="margin-top:12px"><button class="button primary" type="submit">${t('修改')}</button></div></form>`}</div>`) : ''}</div></div>`;
  $('#account-lang').onchange = e => setLocale(e.target.value);
  $('#logout').onclick = logout;
  $('#prefs-form').onsubmit = async e => {
    e.preventDefault();
    try {
      const d = formData(e.target);
      await savePrefs({ ownerName: (d.ownerName || '').trim() || null, singleKeys: !!e.target.singleKeys.checked });
      setSingleKeys(e.target.singleKeys.checked);
      toast(t('已保存'));
    } catch (err) { showError(err, e.target); }
  };
  $('#pw-form')?.addEventListener('submit', async e => { e.preventDefault(); try { await put('/admin/api/password', formData($('#pw-form'))); toast(t('密碼已修改')); e.target.reset(); } catch (err) { showError(err); } });
};

// ------------------------------------------------------------------ 啟動
async function render() {
  if (!me) return;
  const r = route();
  r.page = r.page.split('?')[0];
  const entry = shell(navFor(), r);
  const page = PAGES[r.page] && (r.page === entry.id || (entry.aliases || []).includes(r.page)) ? r.page : entry.id;
  setPageKeys([]);
  $('#page-actions').onclick = null;
  document.body.classList.toggle('ws-page', WORKSPACE_PAGES.has(page));
  const fresh = content().cloneNode(false);
  content().replaceWith(fresh);
  content().innerHTML = `<div class="panel panel-body muted">${t('載入中…')}</div>`;
  try {
    await PAGES[page]({ ...r, page });
  } catch (err) {
    if (err.status === 401) return;
    content().innerHTML = `<div class="notice warn">${esc(err.message)}</div>`;
  }
}

async function logout() {
  await post('/admin/api/logout').catch(() => {});
  me = null;
  setFormatUser(null);
  showLogin();
}

function showLogin() {
  $('#login').hidden = false;
  $('#login-mark').innerHTML = icon('node');
  $('#login-form input').focus();
}

async function boot() {
  try {
    me = await get('/admin/api/me');
    setFormatUser(me?.id);
  } catch {
    me = null;
  }
  if (!me) return showLogin();
  $('#login').hidden = true;
  $('#avatar').textContent = (displayName() || t('管')).slice(0, 1).toUpperCase();
  const [sc, pf] = await Promise.all([get('/api/v1/schema'), loadPrefs(true)]);
  schema = sc;
  setSingleKeys(pf.prefs?.singleKeys !== false);
  applyRail();
  get('/api/v1/status').then(s => ($('#foot-git').textContent = t('知識倉庫：{remote} · {branch}', { remote: s.git.remote || t('本地'), branch: s.git.branch }))).catch(() => {});
  render();
}

// 語言切換：頂欄與登入頁各一個下拉選單，選擇後重新載入頁面。
$('#lang-slot').innerHTML = localeSelect('lang-select');
// 頂欄全局搜索：Enter 打開搜索頁；按 / 聚焦
$('#top-search').onsubmit = e => { e.preventDefault(); const q = $('#top-q').value.trim(); if (q) location.hash = `search?q=${encodeURIComponent(q)}`; };
// 快捷鍵（設計 §9.1）：全後台的鍵在這裡註冊；列表與主體頁的鍵由各頁面設定。
installKeys();
bindGlobalKeys([
  { keys: '/', desc: t('搜索（列表頁聚焦列表搜索，其他頁聚焦頂欄）'), run: () => { $('#top-q').focus(); $('#top-q').select(); } },
  { keys: '?', desc: t('快捷鍵說明'), run: () => showKeyHelp() },
  { keys: 'mod+k', desc: t('命令面板'), always: true, inInput: true, run: () => openPalette() },
  { keys: '\\', desc: t('左側選單：展開或縮成圖標欄'), run: () => toggleRail() },
  { keys: 'Escape', run: () => { const open = $$('details.menu[open]'); if (!open.length) return false; open.forEach(d => { d.open = false; }); } }
]);
bindGoKeys([['s', '#subjects', t('nav|主體')], ['a', '#assertions', t('nav|斷言')], ['o', '#objects', t('nav|客體')], ['r', '#relations', t('nav|關係')], ['q', '#queue', t('重驗隊列')], ['d', '#docs', t('文檔')], ['h', '#dashboard', t('健康指標')], ['g', '#graph', t('知識圖譜')]]);
setupPalette({
  pages: () => navFor().groups.filter(g => !g.hidden).flatMap(g => g.pages.map(p => ({ id: p.id, name: p.name, icon: p.icon || g.icon, group: g.name }))),
  scopeName: scope => ({ subjects: t('nav|主體'), assertions: t('nav|斷言'), objects: t('nav|客體'), relations: t('nav|關係'), queue: t('重驗隊列'), docs: t('文檔') }[scope] || scope),
  builtinViews: () => [{ key: 'mine', label: t('我負責的主體'), icon: 'user' }, { key: 'hot', label: t('高頻未達 L0'), icon: 'fire' }, { key: 'recent', label: t('最近更新的主體'), icon: 'clock' }],
  actions: () => [
    ...(me && (me.isAdmin || me.role !== 'consumer') ? [
      { key: 'new-subject', label: t('新增主體'), icon: 'node', keywords: 'new subject', run: () => subjectDialog() },
      { key: 'import-subjects', label: t('批量導入主體'), icon: 'list', keywords: 'import csv', run: async () => { const { importDialog } = await import('./subjects.js'); importDialog(() => render()); } },
      { key: 'new-doc', label: t('新建文檔'), icon: 'doc', keywords: 'new doc', run: () => openNewDoc({}) }
    ] : []),
    ...(me?.isAdmin ? [{ key: 'expiry', label: t('執行到期檢查'), icon: 'clock', keywords: 'expiry', run: async () => { const r = await post('/admin/api/maintenance/expiry'); toast(t('到期檢查完成：{n} 條降為 L1', { n: r.data.expired.length })); render(); } }] : []),
    { key: 'keys', label: t('快捷鍵說明'), icon: 'list', keywords: 'shortcuts keyboard ?', run: () => showKeyHelp() },
    { key: 'rail', label: t('左側選單：展開或縮成圖標欄'), icon: 'rail', keywords: 'sidebar rail', run: () => toggleRail() },
    ...['zh-TW', 'zh-CN', 'en'].filter(c => c !== locale()).map(c => ({ key: `lang-${c}`, label: t('切換語言：{name}', { name: { 'zh-TW': '繁體中文', 'zh-CN': '简体中文', en: 'English' }[c] }), icon: 'gear', keywords: 'language', run: () => setLocale(c) }))
  ],
  subjectActions: s => [
    { label: t('打開'), icon: 'node', href: `#subject/${s.id}` },
    ...(me && (me.isAdmin || me.role !== 'consumer') ? [
      { label: t('新增斷言'), icon: 'list', href: `#subject/${s.id}?new=assertion` },
      { label: t('校驗'), icon: 'shield', run: async () => { const d = (await post('/api/v1/validate-batch', { subjectIds: [s.id] })).data; toast(t('校驗 {subjects} 個主體的 {total} 條：通過 {passed}，不符 {mismatched}，客體缺失 {missing}，失敗 {errors}', d), 6000); } }
    ] : []),
    { label: t('在圖譜中查看'), icon: 'node', href: `#graph/${s.id}` },
    { label: t('複製主體 ID'), icon: 'list', run: () => copy(s.id) }
  ]
});

// 左側選單縮成圖標欄：手動切換記在瀏覽器裡；1280–1599 px 的工作台頁面自動縮（手動展開後不再自動）。
function applyRail() {
  const pref = local.get('ui.rail', null);
  document.body.classList.toggle('rail', pref === true);
  document.body.classList.toggle('rail-auto', pref === null);
  const b = $('#rail-toggle');
  if (b) { b.setAttribute('aria-pressed', String(pref === true)); b.title = pref === true ? t('展開左側選單') : t('左側選單縮成圖標欄'); }
}
function toggleRail() {
  const auto = document.body.classList.contains('rail-auto') && document.body.classList.contains('ws-page') && window.innerWidth >= 1280 && window.innerWidth < 1600;
  const now = document.body.classList.contains('rail') || auto;
  local.set('ui.rail', !now);
  applyRail();
}
$('#login-lang-slot').innerHTML = localeSelect('login-lang');
for (const id of ['#lang-select', '#login-lang']) $(id).onchange = e => setLocale(e.target.value);

setUnauthorizedHandler(() => { if (me) { me = null; showLogin(); } });
$('#login-form').onsubmit = async e => {
  e.preventDefault();
  const secret = $('#login-form input[name=secret]').value;
  $('#login-error').hidden = true;
  try {
    await post('/admin/api/login', secret.startsWith('kk_') ? { apiKey: secret } : { password: secret });
    $('#login-form').reset();
    await boot();
  } catch (err) {
    $('#login-error').textContent = err.message;
    $('#login-error').hidden = false;
  }
};
$('#rail-toggle').innerHTML = `<span class="nav-icon">${icon('rail')}</span>`;
$('#rail-toggle').onclick = toggleRail;
$('#menu-toggle').onclick = () => { const open = $('#sidebar').classList.toggle('open'); $('#menu-toggle').setAttribute('aria-expanded', String(open)); };
$('#dialog-close').onclick = () => closeModal();
$('.skip').onclick = e => { e.preventDefault(); $('#main').setAttribute('tabindex', '-1'); $('#main').focus(); };
$('#sidenav').onclick = e => { if (e.target.closest('a')) { $('#sidebar').classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded', 'false'); } };
$('#avatar').onclick = () => {
  if (me?.isAdmin) { location.hash = 'account'; return; }
  modal(t('目前身份'), `<dl class="kv"><dt>${t('名稱')}</dt><dd>${esc(displayName())}</dd><dt>ID</dt><dd class="mono">${esc(me?.id)}</dd><dt>${t('角色')}</dt><dd>${esc(roleText())}</dd></dl>`, { label: t('登出'), run: logout });
};
window.addEventListener('hashchange', render);
boot();

export { LEVEL_TEXT };
