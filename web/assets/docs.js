// 文檔庫後台（設計文件 §10、§13）：文檔庫三欄頁、文檔頁、編輯器、歷史與差異、發布與廢止、模板頁、標籤頁，
// 以及主體頁、客體頁、健康指標、重驗隊列用到的小部件。由 app.js 調用 registerDocPages(PAGES, ctx) 註冊。
// 介面文字經 t()；狀態等枚舉值經 tv()；文檔內容按原文顯示，不翻譯。
import { $, $$, esc, longText, icon, setHeading, toast, modal, closeModal, showError, download, copy, api, get, post, put, patch, del, level, pill, vpill, idLink, fmtTime, ago, panel, table, formData, field, input, select, textarea, LEVEL_TEXT, ApiError } from './core.js';
import { t, tk, tv, td, locale } from './i18n.js';
import { qaMembershipHtml } from './public-qa.js';
import { renderMarkdown, parseSections, extractRefs } from './markdown.js';
import { savedViews, saveViews, prefsNow, savePrefs } from './workspace.js';
import { setPageKeys, kbd } from './keys.js';
import { parseSort, sortDocs, groupDocs, GROUP_KEYS, statusGroupOf, waitingDays, clip, queuePosition, uniqueIds } from './docs-list-core.js';
import { mountUcReviews, reviewCache, reviewLinksHtml } from './uc-review.js';
import { mountCharts, chartCache, chartBlockOf, printableCharts, CHART_PRINT_CSS } from './chart.js';
import { chartDialog } from './chart-editor.js';
import { findChartBlocks } from './chart-core.js';
import { usecaseArticleHtml, usecasePrintHtml, mountUsecaseView, usecaseTrailHtml, usecaseResume } from './usecase-view.js';
import { classicArticleHtml, mountClassicView } from './usecase-classic.js';
import { defaultStyle, styleOf } from './usecase-style.js';
import { isUsecaseTpl, trustPanel, pathSubjectsPanel, hierarchyPanel, usecaseNotes, bindUsecaseActions, traceCardDialog, settleHtml, settleKeys, loadSettle, nestingPublishHtml, withUsecasesPicked, usecaseListBrief, USECASE_TOOLS, usecaseTool, parsePanelHtml, previewUsecase } from './usecases.js';
import { initFiles, registerFilePages, fileRefResolve, bindFileCards, uploadCsv, isCsvFile, docFilesPanel, fileUpdatesHtml, attachmentPlanHtml, editorFilesHtml, versionPicker, fileListRow, renderFilePreview, registerCsvDialog, fileLinkRow, fileBadge, uploadToast } from './files.js';

let ctx = null;
const me = () => ctx?.me() || null;
const canWrite = () => { const m = me(); return !!m && (m.isAdmin || m.role === 'contributor' || m.role === 'owner'); };
const isOwner = () => { const m = me(); return !!m && (m.isAdmin || m.role === 'owner'); };
const isReviewer = d => isOwner() && (me().isAdmin || !d.reviewers?.length || d.reviewers.includes(me().id));
const canPublish = d => canWrite() && (d.templateInfo?.approval === 'owner' ? isReviewer(d) : true);
const content = () => $('#content');
const setActions = html => ($('#page-actions').innerHTML = html);
const enc = encodeURIComponent;
const qs = obj => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false)).toString();
const hashParams = () => new URLSearchParams(location.hash.split('?')[1] || '');
const go = hash => { if (location.hash === `#${hash}`) ctx.render(); else location.hash = hash; };
const local = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 瀏覽器不允許本地存儲時略過 */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 同上 */ } }
};
const ID_RE = /[A-Z]{1,4}-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/;
const parseId = v => (ID_RE.exec(String(v || '')) || [''])[0];
const splitList = v => String(v || '').split(/[,，、\n]/).map(x => x.trim()).filter(Boolean);
const isEmpty = v => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
const day = iso => (iso ? String(iso).slice(0, 10) : '—');

// ------------------------------------------------------------------ 代碼 → 文字（取用時經 t()）
const VIEWS = [['mine', tk('我的草稿')], ['review', tk('待我審閱')], ['recent', tk('最近更新')], ['review-soon', tk('即將複審')], ['review-overdue', tk('逾期複審')], ['broken-refs', tk('引用了失效知識')], ['unlinked', tk('未關聯')], ['unregistered', tk('待登記')], ['obsolete', tk('已廢止')], ['files-pending', tk('附件待發布')], ['files-unreferenced', tk('未被引用的附件')], ['usecases', tk('用例')], ['untraced', tk('未追蹤的用例')], ['includes-changed', tk('子用例已變更')], ['orphan-subflows', tk('沒有被包含的子流程')]];
const DRAFT_VIEWS = ['mine', 'review', 'unregistered', 'files-pending', 'files-unreferenced'];
const FILE_VIEWS = ['files-pending', 'files-unreferenced'];
const HOT_VIEWS = ['review', 'review-overdue', 'broken-refs'];
// 列表的排序、分組（docs-list-core.js）：每個排序鍵兩個方向的說法，人看得懂「正序、倒序」指什麼
const SORT_OPTIONS = [['updated', tk('更新時間'), [tk('最新在前'), tk('最早在前')]], ['title', tk('名稱'), [tk('正序'), tk('倒序')]], ['id', tk('編號'), [tk('正序'), tk('倒序')]], ['status', tk('狀態'), [tk('待審在前'), tk('待審在後')]], ['submitted', tk('提交審閱時間'), [tk('最久在前'), tk('最近在前')]], ['owner', tk('負責人'), [tk('正序'), tk('倒序')]], ['review', tk('下次複審'), [tk('最近到期'), tk('最晚到期')]]];
const SORT_HINT = { title: [tk('名稱 A→Z、0→9；UC-2 排在 UC-10 前面'), tk('名稱 Z→A、9→0')], submitted: [tk('等得最久的待審文檔在前'), tk('最近提交的待審文檔在前')] };
const GROUP_OPTIONS = [['', tk('不分組')], ['subject', tk('關聯主體')], ['status', tk('狀態')], ['folder', tk('文件夾')], ['template', tk('模板')], ['owner', tk('負責人')], ['tag', tk('標籤')]];
const NONE_GROUP = { subject: tk('未關聯主體'), owner: tk('未指定負責人'), tag: tk('沒有標籤'), folder: tk('（無）'), template: tk('（無）') };
// 主體、標籤是多值的：一篇文檔在每個值下都出現，組多、重複多，預設收起只看組名和篇數
const MULTI_GROUPS = ['subject', 'tag'];
const session = {
  get(k, d = null) { try { const v = sessionStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* 瀏覽器不允許時略過 */ } }
};
const APPROVAL_TEXT = { owner: tk('負責人審閱後發布'), contributor: tk('貢獻者可直接發布') };
const FIELD_TYPE_TEXT = { text: tk('文字'), longtext: tk('長文字'), number: tk('數字'), date: tk('日期'), enum: tk('單選'), enums: tk('多選'), subject: tk('主體'), subjects: tk('主體（多個）'), object: tk('客體'), objects: tk('客體（多個）'), doc: tk('文檔'), url: tk('網址'), person: tk('人員') };
const EVENT_TEXT = { publish: tk('發布'), obsolete: tk('廢止'), move: tk('移動'), rename: tk('改標題'), tags: tk('改標籤'), review: tk('確認複審'), git_edit: tk('在 Git 中直接修改'), organize: tk('整理') };
const LINT_LEVEL = { error: ['red', tk('錯誤')], warning: ['amber', tk('提醒')], info: ['blue', tk('建議')] };
const KIND_TEXT = { assertion: tk('斷言'), binding: tk('綁定'), relation: tk('關係') };
const CHANGE_TEXT = { added: tk('新增'), modified: tk('修改'), removed: tk('刪除') };
const META_TEXT = { title: tk('標題'), summary: tk('摘要'), tags: tk('標籤'), owner: tk('負責人'), subjects: tk('關聯主體'), objects: tk('涉及的客體'), related: tk('相關文檔') };
const TOOLS = [['h2', 'H2', tk('二級標題')], ['h3', 'H3', tk('三級標題')], ['bold', 'B', tk('粗體')], ['italic', 'I', tk('斜體')], ['ul', '•', tk('列表')], ['ol', '1.', tk('編號列表')], ['table', '⊞', tk('表格')], ['code', '</>', tk('代碼')], ['quote', '❝', tk('引用段落')], ['link', '↗', tk('鏈接')], ['ref', '[[ ]]', tk('插入引用')], ['image', '▣', tk('插入圖片')], ['file', '▤', tk('插入附件（CSV）')], ['chart', '▥', tk('插入交互圖表')]];
const TIPS = [tk('用 ## 和 ### 分章節：檢索和智能體按章節切分、引用。'), tk('對照表、導入模板放成 CSV 附件：拖到正文裡即上傳並插入 [[FILE-…]]，單獨一行顯示成卡片。'), tk('按天統計的 CSV 可以用工具列的「插入交互圖表」畫成能逐級下鑽的每日佔比圖。'), tk('講到已登記的主體、知識或文檔時寫 [[ID]]，例如 [[S-INV-0012]]、[[DOC-0001#計算公式]]。'), tk('動態值（庫存數量、當前狀態）不寫數字，寫明以哪個系統為準、怎麼取。'), tk('「最近」「目前」寫成具體日期，日後才讀得懂。'), tk('不要放金鑰、密碼、權杖：疑似機密會被拒絕保存。'), tk('Ctrl/⌘ + S 保存草稿；瀏覽器每 5 秒自動暫存一次。')];

// ------------------------------------------------------------------ 快取
const cache = { templates: null, tags: null, subjects: null, objects: null, folders: null, docList: null };
async function loadTemplates(force) { if (!cache.templates || force) cache.templates = await get('/api/v1/doc-templates'); return cache.templates; }
async function loadTags(force) { if (!cache.tags || force) cache.tags = await get('/api/v1/doc-tags'); return cache.tags; }
async function loadFolders(force) { if (!cache.folders || force) cache.folders = await get('/api/v1/doc-folders'); return cache.folders; }
async function loadLookups(force) {
  if (cache.subjects && !force) return;
  const [s, o] = await Promise.all([get('/api/v1/subjects'), get('/api/v1/objects')]);
  cache.subjects = new Map(s.map(x => [x.id, x]));
  cache.objects = new Map(o.map(x => [x.id, x]));
}
async function loadDocList(force) {
  if (cache.docList && !force) return cache.docList;
  const list = await get(`/api/v1/docs?${qs({ limit: 500, drafts: canWrite() ? '1' : '' })}`);
  cache.docList = new Map(list.map(d => [d.id, d]));
  return cache.docList;
}
const tplOf = id => cache.templates?.find(x => x.id === id) || null;
const tplLabel = (id, fallback) => tplOf(id)?.label || fallback || id;
const nameOf = id => (!id ? null : cache.subjects?.get(id)?.name || cache.objects?.get(id)?.name || (cache.docList?.get(id) ? `《${cache.docList.get(id).title}》` : null));
const subjectInputValue = id => (!id ? '' : cache.subjects?.get(id)?.name ? `${cache.subjects.get(id).name}（${id}）` : id);
const tplOptions = () => (cache.templates || []).map(x => [x.id, `${x.label}（${tv(x.purpose)}）`]);
/** 文件夾的設定，未設定的項沿用上層（與服務端 folderDefaults 相同）。 */
function folderSetting(path, key) {
  const parts = String(path || '').split('/').filter(Boolean);
  let out = null;
  for (let i = 1; i <= parts.length; i++) {
    const f = cache.folders?.find(x => x.path === parts.slice(0, i).join('/'));
    if (f && !isEmpty(f[key])) out = f[key];
  }
  return out;
}

// ------------------------------------------------------------------ 格式化
const who = s => (s ? `${td(s.name) || s.id}${s.kind === 'agent' ? t('（智能體）') : s.kind === 'pipeline' ? t('（管道）') : ''}` : '—');

function statusBadges(d, { review = true } = {}) {
  const out = [];
  if (d.status === '已發布' || d.status === '已廢止') out.push(`<span class="badge ${d.status === '已發布' ? 'green' : 'red'}" title="${esc(d.status)}">${esc(tv(d.status))}${d.version ? ` v${esc(d.version)}` : ''}</span>`);
  else out.push(vpill(d.status, d.status === '待審' ? 'amber' : ''));
  if (d.revision) out.push(vpill(d.revision, 'amber'));
  if (review && d.status === '已發布' && d.review?.overdue) out.push(pill(t('逾期複審'), 'red'));
  else if (review && d.status === '已發布' && d.review?.dueSoon) out.push(pill(t('即將複審'), 'amber'));
  return out.join(' ');
}

function docTag(name) {
  const info = cache.tags?.tags.find(x => x.name.toLowerCase() === String(name).toLowerCase());
  return `<a class="doc-tag${info?.color ? ` c-${esc(info.color)}` : ''}" href="#docs?tag=${enc(name)}" title="${esc(info?.description || name)}">${esc(name)}</a>`;
}
const tagsHtml = tags => (tags || []).map(docTag).join(' ');

/** 引用標籤（與正文中的 [[ID]] 同一外觀）。 */
function refChip(id, { label, lvl, state = 'ok' } = {}) {
  const name = label ?? nameOf(id);
  const href = id.startsWith('S-') ? `#subject/${id}` : id.startsWith('O-') ? `#object/${id}` : id.startsWith('DOC-') ? `#doc/${id}` : id.startsWith('FILE-') ? `#file/${id}` : `#item/${id}`;
  return `<a class="ref ref-${esc(state)}" href="${href}" title="${esc(id)}">${name ? `<span class="ref-id">${esc(id)}</span>${esc(name)}` : esc(id)}${lvl ? `<span class="ref-level lvl-${esc(lvl)}">${esc(lvl)}</span>` : ''}</a>`;
}

function fieldHtml(f, v) {
  if (isEmpty(v)) return '<span class="muted">—</span>';
  const list = Array.isArray(v) ? v : [v];
  if (['subject', 'subjects', 'object', 'objects', 'doc'].includes(f.type)) return list.map(id => refChip(id, { lvl: cache.subjects?.get(id)?.level })).join(' ');
  if (f.type === 'url') return list.map(u => (/^https?:\/\//i.test(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>` : esc(u))).join('<br>');
  if (f.type === 'enum' || f.type === 'enums') return list.map(x => esc(f.optionLabels?.[x] || x)).join(t('、'));
  if (f.type === 'longtext') return `<span class="pre-line">${esc(v)}</span>`;
  return esc(list.join(t('、')));
}
function fieldPlain(f, v) {
  if (isEmpty(v)) return '';
  const list = Array.isArray(v) ? v : [v];
  if (['subject', 'subjects', 'object', 'objects', 'doc'].includes(f.type)) return list.map(id => (nameOf(id) ? `${nameOf(id)} ${id}` : id)).join('; ');
  if (f.type === 'enum' || f.type === 'enums') return list.map(x => f.optionLabels?.[x] || x).join('; ');
  return list.join('; ');
}
function reviewCell(d) {
  if (!d.review?.nextAt) return '—';
  const cls = d.review.overdue ? 'red' : d.review.dueSoon ? 'amber' : '';
  const text = `${day(d.review.nextAt)}${d.review.everyDays ? t('（每 {n} 天）', { n: d.review.everyDays }) : ''}`;
  return cls ? `<span class="badge ${cls}">${esc(text)}</span>` : esc(text);
}
function impactBar(impact) {
  const lv = impact?.byLevel || {};
  const total = impact?.total || 0;
  const seg = ['L0', 'L1', 'L2'].map(k => (lv[k] ? `<i class="${k}" style="width:${(lv[k] / Math.max(1, total)) * 100}%"></i>` : '')).join('');
  return `<div class="impact-bar"><strong>${esc(t('{n} 條知識', { n: total }))}</strong><div class="bar">${seg}</div><small class="muted">${['L0', 'L1', 'L2'].filter(k => lv[k]).map(k => `${k} ${lv[k]}`).join(' · ') || '—'}</small></div>`;
}
function impactDesc(x) {
  const s = x.subject?.name || '';
  if (x.kind === 'binding') return `${s} · ${t('綁定')}`;
  if (x.kind === 'assertion') return `${s} · ${tv(x.type)}${t('：')}${x.content || ''}`;
  return `${x.from?.name || ''} –${tv(x.type, 'rel')}→ ${x.to?.name || ''}`;
}
function highlight(text, terms) {
  const list = [...new Set((terms || []).filter(Boolean))].sort((a, b) => b.length - a.length).map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!list.length) return esc(text);
  return String(text ?? '').split(new RegExp(`(${list.join('|')})`, 'gi')).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join('');
}
const hrefOfDoc = (id, anchor) => `#doc/${id}${anchor ? `/${enc(anchor)}` : ''}`;
const problemLi = (p, i, interactive = false) => `<li class="lint-${esc(p.level)}"${interactive ? ` data-lint="${i}"` : ''}><span class="badge ${LINT_LEVEL[p.level]?.[0] || ''}">${esc(p.rule)} ${esc(t(LINT_LEVEL[p.level]?.[1] || p.level))}</span> <span>${esc(p.message)}</span>${p.section ? `<small class="muted"> · § ${esc(p.section)}</small>` : ''}${interactive && p.subjectId ? ` <button type="button" class="text-btn" data-link-subject="${esc(p.subjectId)}">${t('關聯')}</button>` : ''}</li>`;

/** 正文中 [[ID]] 的解析：優先用服務端給的 refs（帶層級和狀態），否則用本地快取的名稱。 */
function refResolver(refs = {}) {
  return id => {
    const r = refs[id];
    if (r?.kind === 'file') return fileRefResolve(id, r);
    if (r) {
      const title = [id, r.title || r.label, r.level ? LEVEL_TEXT[r.level] : null, r.state === 'e1' ? t('已失效') : r.state === 'missing' ? t('不存在') : null, r.replacedBy ? t('替代者 {id}', { id: r.replacedBy }) : null].filter(Boolean).join(' · ');
      return { label: r.label ? (r.kind === 'doc' ? `《${r.label}》` : r.label) : id, level: r.level || null, state: r.state, title };
    }
    const n = nameOf(id);
    if (n) return { label: n, level: cache.subjects?.get(id)?.level || null, state: cache.objects?.get(id)?.status === '下線' ? 'e1' : 'ok', title: id };
    if (/^(S|O)-/.test(id) && cache.subjects) return { label: id, state: 'missing', title: t('不存在') };
    return { label: id, state: 'ok', title: id };
  };
}
const assetUrlOf = id => name => `/api/v1/docs/${enc(id)}/assets/${enc(name)}`;

// ------------------------------------------------------------------ 標籤式輸入（標籤、主體、客體、文檔）
const chip = (v, ids) => `<span class="chip" data-v="${esc(v)}">${ids ? `<span class="mono">${esc(v)}</span>${nameOf(v) ? ` ${esc(nameOf(v))}` : ''}` : esc(v)}<button type="button" class="chip-x" aria-label="${esc(t('移除 {name}', { name: v }))}">×</button></span>`;
function chipBox(name, values = [], listId = '', { ids = false, max = 0, placeholder } = {}) {
  return `<div class="chips" data-chips="${esc(name)}"${ids ? ' data-ids="1"' : ''}${max ? ` data-max="${max}"` : ''}>${(values || []).map(v => chip(v, ids)).join('')}<input${listId ? ` list="${listId}"` : ''} placeholder="${esc(placeholder || t('輸入後按 Enter'))}" autocomplete="off"></div>`;
}
const chipValues = (root, name) => $$(`[data-chips="${CSS.escape(name)}"] .chip`, root).map(c => c.dataset.v);
function addChip(box, raw) {
  const ids = box.dataset.ids === '1';
  const max = Number(box.dataset.max) || 0;
  const field = box.querySelector('input');
  const vals = ids ? [...String(raw).matchAll(new RegExp(ID_RE.source, 'g'))].map(m => m[0]) : splitList(raw);
  for (const v of vals) {
    if ($$('.chip', box).some(c => c.dataset.v.toLowerCase() === v.toLowerCase())) continue;
    if (max === 1) $$('.chip', box).forEach(c => c.remove());
    field.insertAdjacentHTML('beforebegin', chip(v, ids));
  }
  field.value = '';
  box.dispatchEvent(new Event('chips-change', { bubbles: true }));
}
/** 不用 <label> 包住的欄位：裡面有多個可聚焦元素（標籤式輸入）時，label 會把點擊轉給第一個按鈕。 */
const boxField = (label, inner, hint = '') => `<div class="field box-field"><span class="field-label">${esc(label)}</span>${inner}${hint ? `<small>${esc(hint)}</small>` : ''}</div>`;
const tagDatalist = () => `<datalist id="tag-options">${(cache.tags?.tags || []).map(x => `<option value="${esc(x.name)}">`).join('')}</datalist>`;
const folderDatalist = () => `<datalist id="folder-options">${(cache.folders || []).map(f => `<option value="${esc(f.path)}">`).join('')}</datalist>`;
const objectDatalist = () => `<datalist id="object-options">${[...(cache.objects?.values() || [])].map(o => `<option value="${esc(o.id)} ${esc(o.name)}">`).join('')}</datalist>`;
const docDatalist = () => `<datalist id="doc-options">${[...(cache.docList?.values() || [])].map(d => `<option value="${esc(d.id)} ${esc(d.title)}">`).join('')}</datalist>`;

function bindGlobalInputs() {
  document.addEventListener('click', e => {
    const x = e.target.closest('.chip-x');
    if (!x) return;
    e.preventDefault();
    const box = x.closest('.chips');
    x.closest('.chip').remove();
    box?.dispatchEvent(new Event('chips-change', { bubbles: true }));
  });
  document.addEventListener('keydown', e => {
    const box = e.target.closest?.('.chips');
    if (!box || e.target.tagName !== 'INPUT') return;
    if ((e.key === 'Enter' || e.key === ',' || e.key === '，') && e.target.value.trim()) { e.preventDefault(); addChip(box, e.target.value); }
    else if (e.key === 'Backspace' && !e.target.value) { const last = $$('.chip', box).pop(); if (last) { last.remove(); box.dispatchEvent(new Event('chips-change', { bubbles: true })); } }
  });
  document.addEventListener('input', e => {
    const box = e.target.closest?.('.chips');
    if (!box || e.target.tagName !== 'INPUT') return;
    // 從 datalist 選中一項時直接加入
    const list = e.target.list;
    if (e.inputType === 'insertReplacementText' || (list && [...list.options].some(o => o.value === e.target.value))) addChip(box, e.target.value);
  });
  document.addEventListener('focusout', e => {
    const box = e.target.closest?.('.chips');
    if (box && e.target.tagName === 'INPUT' && e.target.value.trim()) addChip(box, e.target.value);
  });
}

// ------------------------------------------------------------------ 新建、導入、文件夾
/** 新建文檔對話框。preset：{ template, folder, domain, title, subjects, tags, fields, body, summary }。也供主體頁「為這個主體寫文檔」使用。 */
export async function openNewDoc(preset = {}) {
  await Promise.all([loadTemplates(), loadFolders(), loadLookups()]);
  let folder = preset.folder || '';
  if (!folder && preset.domain) {
    const name = ctx.schema()?.domains?.find(d => d.code === preset.domain)?.name;
    folder = (cache.folders.find(f => f.domain === preset.domain) || cache.folders.find(f => f.path === name))?.path || '';
  }
  const tplId = preset.template || folderSetting(folder, 'defaultTemplate') || 'TPL-0001';
  const groups = ['知識', '管理'].map(g => [g, cache.templates.filter(x => x.purpose === g && !x.generator)]).filter(([, l]) => l.length);
  const cards = groups.map(([g, list]) => `<fieldset class="tpl-pick"><legend>${esc(t('{purpose}文檔', { purpose: tv(g) }))}</legend>${list.map(x => `<label class="tpl-card"><input type="radio" name="template" value="${esc(x.id)}" ${x.id === tplId ? 'checked' : ''}><span><strong>${esc(x.label)}</strong><small>${esc(x.descriptionText || '')}</small><small class="muted">${esc(t(APPROVAL_TEXT[x.approval] || ''))}${x.reviewEveryDays ? ` · ${esc(t('每 {n} 天複審', { n: x.reviewEveryDays }))}` : ''}${x.immutable ? ` · ${esc(t('發布後不可修訂'))}` : ''}</small></span></label>`).join('')}</fieldset>`).join('');
  const takeable = [...cache.objects.values()].filter(o => o.category === '制度' && o.status !== '下線' && !o.docId);
  modal(preset.body ? t('複製為新文檔') : t('新建文檔'), `${folderDatalist()}
    ${cards}
    ${field(t('標題'), input('title', preset.title || '', `required maxlength="40" placeholder="${esc(t('寫明講的是什麼，例如「缺貨率口徑定義」'))}"`))}
    ${field(t('文件夾'), input('folder', folder, `list="folder-options" placeholder="${esc(t('留空則放在模板的預設文件夾'))}"`))}
    ${field(t('摘要（選填，發布時必填）'), textarea('summary', preset.summary || '', 'rows="2"'))}
    ${takeable.length && !preset.body ? `<details class="takeover"><summary>${t('接管已有的制度客體（選填）')}</summary><p class="muted">${t('已登記為客體的制度文檔（例如外部的口徑文檔）可以由文檔庫接管：不改客體的定位、不觸發降級，版本從你填的數字起算。')}</p><div class="field-pair">${field(t('客體'), select('takeOverObjectId', [['', '—'], ...takeable.map(o => [o.id, `${o.id} ${o.name}`])]))}${field(t('起始版本'), input('startVersion', '', 'type="number" min="1" max="999" placeholder="1"'))}</div></details>` : ''}`, {
    label: t('建立草稿'),
    run: async () => {
      const c = $('#dialog-content');
      const d = formData(c);
      const template = $('input[name=template]:checked', c)?.value || tplId;
      const tpl = tplOf(template);
      const fields = { ...(preset.fields || {}) };
      // 從主體頁進來時，把主體填進模板第一個可關聯的主體欄位（類型相符時）
      const sf = tpl?.fields.find(f => (f.type === 'subject' || f.type === 'subjects') && f.link);
      const s0 = preset.subjects?.[0] && cache.subjects.get(preset.subjects[0]);
      if (sf && s0 && isEmpty(fields[sf.key]) && (!sf.subjectTypes?.length || sf.subjectTypes.includes(s0.type))) fields[sf.key] = sf.type === 'subject' ? s0.id : [s0.id];
      const body = { template, title: d.title.trim(), folder: d.folder.trim() || undefined, summary: d.summary, subjects: preset.subjects, tags: preset.tags, fields: Object.keys(fields).length ? fields : undefined, body: preset.body };
      if (d.takeOverObjectId) Object.assign(body, { takeOverObjectId: d.takeOverObjectId, startVersion: d.startVersion || undefined });
      const r = await post('/api/v1/docs', body);
      cache.docList = null;
      toast(t('已建立草稿 {id}', { id: r.data.id }));
      location.hash = `doc-edit/${r.data.id}`;
    }
  });
}

function stripFrontMatter(text) {
  let s = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  s = s.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const m = /^\s*#\s+(.+)\n?/.exec(s);
  return { body: m ? s.slice(m[0].length).replace(/^\n+/, '') : s, title: m ? m[1].trim() : '' };
}

const CONVERT_MAX = 20 * 1024 * 1024;
const isOffice = f => /\.(docx|pdf)$/i.test(f.name || '') || /pdf|officedocument/i.test(f.type || '');

/** Word、PDF 轉 Markdown（不寫入）：請求體是檔案本身。 */
async function convertFile(file) {
  const res = await fetch(`/api/v1/docs/convert?name=${enc(file.name || 'file')}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': file.type || 'application/octet-stream', 'accept-language': locale() }, body: file });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json);
  return json.data;
}

async function importDialog(folder) {
  await Promise.all([loadTemplates(), loadFolders()]);
  modal(t('導入文檔'), `${folderDatalist()}<p class="notice">${t('選擇 Markdown（.md、.txt）、Word（.docx）或 PDF 檔案，或直接貼上 Markdown。Word、PDF 先轉成 Markdown：標題、列表、表格、粗體和鏈接會保留，圖片和複雜排版不導入。導入後在編輯器中按體檢結果補齊章節。')}</p>
    ${field(t('檔案'), '<input type="file" id="imp-file" accept=".md,.markdown,.txt,.docx,.pdf,text/markdown,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document">')}
    <div id="imp-state" aria-live="polite"></div>
    ${field(t('內容'), textarea('body', '', 'id="imp-body" class="code" rows="10" required'))}
    ${field(t('標題'), input('title', '', 'id="imp-title" required maxlength="40"'))}
    <div class="field-pair">${field(t('模板'), select('template', tplOptions().filter(([id]) => !tplOf(id)?.generator), folderSetting(folder, 'defaultTemplate') || 'TPL-0001'))}${field(t('文件夾'), input('folder', folder || '', `list="folder-options" placeholder="${esc(t('留空則放在模板的預設文件夾'))}"`))}</div>`, {
    label: t('導入為草稿'),
    run: async () => {
      const d = formData($('#dialog-content'));
      const { body, title } = stripFrontMatter(d.body);
      const r = await post('/api/v1/docs', { template: d.template, title: d.title.trim() || title, folder: d.folder.trim() || undefined, body });
      cache.docList = null;
      toast(t('已導入為草稿 {id}', { id: r.data.id }));
      location.hash = `doc-edit/${r.data.id}`;
    }
  });
  // 標題從內容或檔名帶出；換一個檔案時跟著換，使用者自己改過的不動
  let auto = '';
  const setTitle = title => { if (title && (!$('#imp-title').value || $('#imp-title').value === auto)) $('#imp-title').value = auto = title.slice(0, 40); };
  const state = (html, cls = '') => ($('#imp-state').innerHTML = html ? `<p class="notice ${cls}">${html}</p>` : '');
  $('#imp-file').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    state('');
    if (isOffice(f)) {
      if (f.size > CONVERT_MAX) return state(esc(t('檔案超過 {n} MB', { n: 20 })), 'warn');
      state(esc(t('正在把 {name} 轉成 Markdown…', { name: f.name })));
      try {
        const r = await convertFile(f);
        $('#imp-body').value = r.body;
        setTitle(r.title || f.name.replace(/\.[^.]+$/, ''));
        state(`${esc(t('已從 {format} 轉換：{n} 個章節。請在編輯器中核對排版。', { format: r.format === 'pdf' ? 'PDF' : 'Word', n: (r.body.match(/^#{2,3}\s/gm) || []).length }))}${r.warnings?.length ? `<br>${r.warnings.map(esc).join('<br>')}` : ''}`, r.warnings?.length ? 'warn' : '');
      } catch (err) { state(esc(err.message), 'warn'); }
      return;
    }
    if (f.size > 1024 * 1024) return toast(t('檔案超過 1 MB，請拆分成多篇文檔'));
    const text = await f.text();
    $('#imp-body').value = text;
    setTitle(stripFrontMatter(text).title || f.name.replace(/\.[^.]+$/, ''));
  };
  $('#imp-body').addEventListener('change', e => setTitle(stripFrontMatter(e.target.value).title));
}

/** AI 起草：選模板、寫要求、選主體；內容只取這些主體 L0、L1 的知識並附引用，結果是草稿。preset：{ template, folder, subjects }。 */
export async function aiDraftDialog(preset = {}) {
  await Promise.all([loadTemplates(), loadFolders(), loadLookups()]);
  const opts = await ctx.subjectOptions();
  const tpls = cache.templates.filter(x => !x.generator);
  modal(t('AI 起草'), `${opts}${folderDatalist()}<p class="notice">${t('按模板起草一篇草稿：內容只取選中主體的 L0、L1 知識，每條後面附引用，L1 標註「未經驗證」。草稿標記為「AI 起草」，必須由人核對後發布。配置了 OpenRouter 時由模型組織文字，否則按章節把知識填進模板。')}</p>
    ${field(t('模板'), select('template', tpls.map(x => [x.id, `${x.label}（${tv(x.purpose)}）`]), preset.template || folderSetting(preset.folder || '', 'defaultTemplate') || 'TPL-0001'))}
    ${boxField(t('主體（1–10 個）'), chipBox('subjects', preset.subjects || [], 'subject-options', { ids: true, placeholder: t('輸入名稱或 ID') }))}
    ${field(t('起草要求（選填）'), textarea('instruction', '', `rows="3" maxlength="1000" placeholder="${esc(t('例如：寫給新入職的運營同學，先講結論，再講例外情況'))}"`))}
    <div class="field-pair">${field(t('標題（選填）'), input('title', '', `maxlength="40" placeholder="${esc(t('留空則用「主體名 + 模板名」'))}"`))}${field(t('文件夾'), input('folder', preset.folder || '', `list="folder-options" placeholder="${esc(t('留空則放在模板的預設文件夾'))}"`))}</div>
    <label class="check"><input type="checkbox" name="templateOnly"> ${t('不調用模型，只按模板填入知識')}</label>`, {
    label: t('起草'),
    run: async () => {
      const c = $('#dialog-content');
      const d = formData(c);
      const subjectIds = chipValues(c, 'subjects');
      if (!subjectIds.length) throw new Error(t('至少選一個主體'));
      const r = await post('/api/v1/docs/ai-draft', { template: d.template, subjectIds, instruction: d.instruction, title: d.title.trim() || undefined, folder: d.folder.trim() || undefined, compose: $('[name=templateOnly]', c).checked ? 'template' : 'auto' });
      cache.docList = null;
      toast(t('已起草 {id}（{how}）：請核對後再發布', { id: r.data.id, how: r.data.composer?.type === 'openrouter' ? `OpenRouter · ${r.data.composer.model}` : t('按模板填入') }), 6000);
      location.hash = `doc-edit/${r.data.id}`;
    }
  });
}

function folderDialog({ folder = null, parent = '', onDone } = {}) {
  const f = folder ? cache.folders.find(x => x.path === folder) : null;
  const domains = ctx.schema()?.domains || [];
  modal(f ? t('文件夾設定 · {path}', { path: f.path }) : t('新建文件夾'), `${folderDatalist()}${tagDatalist()}
    ${field(f ? t('路徑（改這裡即重命名或移動，裡面的文檔一起移動，一次提交）') : t('路徑（用 / 分隔，最多 5 層）'), input('path', f ? f.path : parent ? `${parent}/` : '', 'required list="folder-options"'))}
    ${field(t('說明'), input('description', f?.description || ''))}
    <div class="field-pair">${field(t('預設模板'), select('defaultTemplate', [['', t('（沿用上層）')], ...tplOptions()], f?.defaultTemplate || ''))}${field(t('領域'), select('domain', [['', '—'], ...domains.map(d => [d.code, `${d.code} ${tv(d.name)}`])], f?.domain || ''))}</div>
    ${field(t('預設標籤（逗號分隔）'), input('defaultTags', (f?.defaultTags || []).join(', ')), t('在這個文件夾新建文檔時自動加上'))}
    ${isOwner() ? field(t('審閱人（金鑰 ID，逗號分隔）'), input('ownerIds', (f?.ownerIds || []).join(', ')), t('留空表示所有負責人都可以審閱；子文件夾沿用')) : ''}`, {
    label: f ? t('保存') : t('新建'),
    run: async () => {
      const d = formData($('#dialog-content'));
      const path = d.path.trim().replace(/^\/+|\/+$/g, '');
      const body = { description: d.description, defaultTemplate: d.defaultTemplate, domain: d.domain, defaultTags: splitList(d.defaultTags) };
      if (isOwner()) body.ownerIds = splitList(d.ownerIds);
      if (f) {
        const r = await patch('/api/v1/doc-folders', { path: f.path, ...(path !== f.path ? { newPath: path } : {}), ...body });
        toast(r.data.moved ? t('已移動到 {path}，{n} 篇文檔一起移動', { path: r.data.path, n: r.data.moved.docs }) : t('已保存'));
        onDone?.(r.data.path);
      } else {
        const r = await post('/api/v1/doc-folders', { path, ...body });
        toast(t('已新建文件夾 {path}', { path: r.data.path }));
        onDone?.(r.data.path);
      }
    }
  });
}

// ------------------------------------------------------------------ 文檔庫（三欄）
// 預覽欄的審閱區：誰提交、等了幾天、體檢、退回意見；能發布的人直接在這裡發布或退回，不用打開文檔頁
const pendingOf = d => d.status === '待審' || d.draft?.status === '待審';
const reviewable = d => canWrite() && !!(d.draft || d.side === 'draft') && d.status !== '已廢止' && canPublish(d);
function reviewBoxHtml(d) {
  if (!canWrite() || !(d.draft || d.side === 'draft')) return '';
  const sub = d.draft?.submittedAt ? { at: d.draft.submittedAt, by: d.draft.submittedBy } : null;
  const days = waitingDays(sub);
  const problems = d.side === 'draft' || !d.version ? d.problems || [] : null;
  const errors = (problems || []).filter(x => x.level === 'error');
  const lines = [];
  if (pendingOf(d) && sub) lines.push(`<p class="${days >= 7 ? 'late' : ''}">${esc(t('{who} 於 {time} 提交審閱', { who: who(sub.by), time: fmtTime(sub.at) }))}${days ? ` · ${esc(t('等了 {n} 天', { n: days }))}` : ''}</p>`);
  else if (!pendingOf(d)) lines.push(`<p>${esc(d.version ? t('有一份修訂正在進行，還沒有提交審閱') : t('草稿，還沒有提交審閱'))}</p>`);
  if (d.version && d.draft) lines.push(`<p>${esc(t('修訂 v{v}：發布前在對話框裡選小修或重大修訂', { v: d.nextVersion }))}</p>`);
  if (problems) lines.push(`<div class="lint-line">${errors.length ? pill(t('體檢未通過'), 'red') : pill(t('體檢通過'), 'green')} <span class="muted">${esc(t('{e} 個錯誤 · {w} 個提醒', { e: errors.length, w: problems.length - errors.length }))}</span></div>${problems.length ? `<ul class="lint-list compact">${problems.slice(0, 3).map(x => problemLi(x)).join('')}</ul>` : ''}`);
  const note = d.draft?.reviewNote || d.reviewNote;
  if (note) lines.push(`<p class="warn-text">${esc(t('被 {who} 退回（{time}）：{note}', { who: who(note.by), time: fmtTime(note.at), note: note.note }))}</p>`);
  const acts = [];
  if (reviewable(d)) acts.push(`<button type="button" class="button primary" data-preview-act="publish">${pendingOf(d) ? t('審閱並發布…') : t('發布…')}</button>`);
  if (pendingOf(d) && isReviewer(d)) acts.push(`<button type="button" class="button" data-preview-act="reject">${t('退回…')}</button>`);
  return `<div class="preview-review${pendingOf(d) ? ' pending' : ''}">${lines.join('')}${acts.length ? `<div class="actions">${acts.join('')}</div>` : ''}</div>`;
}

async function pageLibrary() {
  const p = hashParams();
  const st = {
    q: p.get('q') || '', folder: p.get('folder') || '', view: p.get('view') || '', template: p.get('template') || '', status: p.get('status') || '', tag: p.get('tag') || '',
    mode: p.get('mode') || local.get('docs.mode', 'list'), sub: local.get('docs.sub', true), sel: p.get('sel') || '', lsort: null, ldir: 1, kind: p.get('kind') || '',
    // 列表排序和分組：網址優先，其次這個瀏覽器上次的選擇；有搜索詞而網址沒指定排序時按相關度
    sort: parseSort(p.get('sort')) ? p.get('sort') : parseSort(local.get('docs.sort')) ? local.get('docs.sort') : 'updated',
    relevance: !!p.get('q') && !p.get('sort'),
    group: GROUP_KEYS.includes(p.get('group') ?? local.get('docs.group', '')) ? p.get('group') ?? local.get('docs.group', '') : '',
    subject: p.get('subject') || '',
    density: local.get('docs.density', 'standard') === 'compact' ? 'compact' : 'standard',
    navOff: !!local.get('docs.navOff', false)
  };
  const drafts = canWrite();
  const [tree] = await Promise.all([api('GET', '/api/v1/doc-folders'), loadTemplates(), loadTags(true), loadLookups()]);
  cache.folders = tree.data;
  const views = tree.views || {};
  const collapsed = new Set(local.get('docs.collapsed', []));
  const selected = new Set();
  let items = [];
  let files = [];
  let unregistered = [];
  let terms = [];
  let seq = 0;

  setHeading(t('文檔'), t('知識倉庫中的 Markdown 文檔。文件夾就是 Git 目錄；內容走版本，整理即時生效。'), `${t('文檔庫')} › ${t('文檔')}${st.folder ? ` › ${st.folder.split('/').join(' › ')}` : ''}`);
  setActions(`<details class="menu"><summary class="button">${t('導出')}</summary><div class="menu-list"><a id="docs-export" href="#" download>${t('段級 JSONL（給 RAG）')}</a><a id="docs-export-zip" href="#" download>${t('Markdown 壓縮包')}</a></div></details>${canWrite() ? `<button class="button" id="docs-import">${t('導入')}</button><button class="button" id="docs-handbook">${t('生成手冊')}</button><button class="button" id="docs-ai">${t('AI 起草')}</button><button class="button" id="docs-upload" title="${esc(t('上傳 CSV 附件到當前文件夾；也可以直接把檔案拖到列表上'))}">${t('上傳附件')}</button><input type="file" id="docs-csv" accept=".csv,text/csv" multiple hidden><button class="button primary" id="docs-new">${t('+ 新建文檔')}</button>` : ''}`);
  const statusOptions = [['', t('不含已廢止')], ['all', t('全部（含已廢止）')], ...(drafts ? [['草稿', tv('草稿')], ['待審', tv('待審')]] : []), ['已發布', tv('已發布')], ['已廢止', tv('已廢止')]];
  content().innerHTML = `<div class="docs-layout${st.navOff ? ' nav-off' : ''}" id="docs-root">
    <aside class="panel docs-nav" id="docs-nav" aria-label="${esc(t('智能視圖與文件夾'))}"></aside>
    <section class="panel docs-main">
      <div class="toolbar">
        <label class="grow"><input id="d-q" type="search" value="${esc(st.q)}" placeholder="${esc(t('搜索標題、正文、標籤，支持別名（如 ATP）'))}" aria-label="${esc(t('搜索'))}"></label>
        ${select('template', [['', t('全部模板')], ...cache.templates.map(x => [x.id, x.label])], st.template, `id="d-tpl" class="docs-filter" aria-label="${esc(t('模板'))}"`)}
        ${select('status', statusOptions, st.status, `id="d-status" class="docs-filter" aria-label="${esc(t('狀態'))}"`)}
        ${select('tag', [['', t('全部標籤')], ...cache.tags.tags.map(x => [x.name, t('{name}（{n}）', { name: x.name, n: x.count })])], st.tag, `id="d-tag" class="docs-filter" aria-label="${esc(t('標籤'))}"`)}
        <input id="d-subject" class="docs-filter docs-subject-input" list="docs-subject-options" value="${esc(subjectInputValue(st.subject))}" placeholder="${esc(t('全部主體'))}" aria-label="${esc(t('只看關聯了這個主體的文檔'))}" title="${esc(t('只看關聯了這個主體的文檔'))}">
        <datalist id="docs-subject-options">${[...(cache.subjects?.values() || [])].filter(x => x.type !== '別名').map(x => `<option value="${esc(subjectInputValue(x.id))}">`).join('')}</datalist>
      </div>
      <div class="toolbar docs-tools">
        <div class="segmented" role="group" aria-label="${esc(t('類型'))}">${[['', t('全部')], ['docs', t('文檔')], ['files', t('附件')]].map(([k, l]) => `<button type="button" data-kind="${k}" class="${st.kind === k ? 'active' : ''}" aria-pressed="${st.kind === k}">${l}</button>`).join('')}</div>
        <span id="d-list-tools" class="docs-list-tools"></span>
      </div>
      <div id="docs-suggest"></div>
      <div class="docs-crumb" id="docs-crumb"></div>
      <div id="docs-resolved"></div>
      <div id="docs-list"></div>
      <div class="docs-bulk" id="docs-bulk" hidden></div>
    </section>
    <aside class="panel docs-preview" id="docs-preview" aria-live="polite"></aside>
  </div>`;

  // 排序：有搜索詞且沒有另選排序時按相關度（服務端返回的順序）
  const effSort = () => (st.q && st.relevance ? '' : st.sort);
  const queryOf = () => ({ q: st.q, folder: st.folder, view: st.view, template: st.template, status: st.status, tag: st.tag, subject: st.subject, mode: st.mode === 'list' ? '' : st.mode, kind: st.kind, sort: st.q && st.relevance ? '' : st.sort === 'updated' ? '' : st.sort, group: st.group });
  const currentQuery = () => qs(queryOf());
  const syncUrl = () => {
    const q = qs({ ...queryOf(), sel: st.sel });
    history.replaceState(null, '', `#docs${q ? `?${q}` : ''}`);
    $('#docs-export').href = `/api/v1/docs/export?${qs({ format: 'jsonl', folder: st.folder, tags: st.tag, template: st.template, subjectId: st.subject })}`;
    $('#docs-export-zip').href = `/api/v1/docs/export?${qs({ format: 'zip', folder: st.folder, tags: st.tag, template: st.template, subjectId: st.subject, obsolete: st.status === 'all' || st.status === '已廢止' ? '1' : '' })}`;
  };

  // ---- 左欄：智能視圖與文件夾樹
  function renderNav() {
    const viewRows = VIEWS.filter(([k]) => drafts || !DRAFT_VIEWS.includes(k)).map(([k, label]) => `<a href="#docs?view=${k}" class="docs-nav-row${st.view === k ? ' active' : ''}" data-view="${k}"${st.view === k ? ' aria-current="true"' : ''}><span class="nav-icon">${icon('list')}</span><span class="grow">${esc(t(label))}</span><small class="${views[k] && HOT_VIEWS.includes(k) ? 'hot' : ''}">${views[k] ?? 0}</small></a>`).join('');
    const kids = new Map();
    for (const f of cache.folders) {
      const k = f.parent || '';
      if (!kids.has(k)) kids.set(k, []);
      kids.get(k).push(f);
    }
    const rows = [];
    const walk = parent => {
      for (const f of kids.get(parent) || []) {
        const has = kids.has(f.path);
        const open = !collapsed.has(f.path);
        rows.push(`<div class="docs-folder${st.folder === f.path && !st.view ? ' active' : ''}" data-folder="${esc(f.path)}" draggable="${canWrite()}" style="--depth:${f.depth - 1}" title="${esc(f.description || f.path)}">${has ? `<button type="button" class="caret${open ? ' open' : ''}" data-toggle="${esc(f.path)}" aria-expanded="${open}" aria-label="${esc(open ? t('收起 {name}', { name: f.name }) : t('展開 {name}', { name: f.name }))}">▸</button>` : '<span class="caret"></span>'}<a href="#docs?folder=${enc(f.path)}" data-folder-link="${esc(f.path)}" draggable="false"><span class="nav-icon">${icon('folder')}</span><span class="grow">${esc(f.name)}</span></a><small>${f.counts.total}</small></div>`);
        if (has && open) walk(f.path);
      }
    };
    walk('');
    // 我的視圖：和主體工作台一樣存在服務端，按登入身份分開，換瀏覽器也在
    const curQ = currentQuery();
    const mine = savedViews('docs').map(v => `<div class="docs-nav-row${curQ === v.query ? ' active' : ''}"><a href="#docs${v.query ? `?${v.query}` : ''}" class="grow docs-saved"><span class="nav-icon">${icon('star')}</span> ${esc(v.name)}</a><button type="button" class="text-btn" data-del-view="${esc(v.id)}" aria-label="${esc(t('刪除視圖 {name}', { name: v.name }))}" title="${esc(t('刪除視圖 {name}', { name: v.name }))}">×</button></div>`).join('');
    $('#docs-nav').innerHTML = `<div class="docs-nav-section"><h3>${t('智能視圖')}</h3>${viewRows}</div>
      <div class="docs-nav-section"><h3>${t('我的視圖')}</h3>${mine}<button type="button" class="text-btn docs-save-view" id="docs-save-view">${t('+ 保存當前')}</button></div>
      <div class="docs-nav-section"><h3 data-drop-root="1"><a href="#docs" data-folder-link="">${t('文件夾')}</a></h3>${rows.join('') || `<p class="muted">${t('還沒有文件夾')}</p>`}</div>
      ${canWrite() ? `<div class="docs-nav-foot"><button type="button" class="button" id="new-folder">${t('+ 新建文件夾')}</button></div>` : ''}`;
  }
  async function refreshTree() {
    const r = await api('GET', '/api/v1/doc-folders');
    cache.folders = r.data;
    Object.assign(views, r.views || {});
    renderNav();
  }

  // ---- 建議的初始文件夾（第一次打開時）
  function renderSuggest() {
    const box = $('#docs-suggest');
    const domains = ctx.schema()?.domains || [];
    const missing = domains.filter(d => !cache.folders.some(f => f.path === d.name));
    if (!canWrite() || me().kind !== 'human' || cache.folders.length > 2 || !missing.length || local.get('docs.skipSuggest')) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="notice docs-suggest">${esc(t('按領域建議一套初始文件夾：{list}。可以之後再改名或移動。', { list: missing.map(d => d.name).join(t('、')) }))} <button type="button" class="button" id="suggest-go">${t('建立')}</button> <button type="button" class="text-btn" id="suggest-skip">${t('跳過')}</button></div>`;
    $('#suggest-skip').onclick = () => { local.set('docs.skipSuggest', true); renderSuggest(); };
    $('#suggest-go').onclick = async e => {
      e.target.disabled = true;
      try {
        for (const d of missing) await post('/api/v1/doc-folders', { path: d.name, domain: d.code });
        toast(t('已建立 {n} 個文件夾', { n: missing.length }));
        await refreshTree();
        renderSuggest();
      } catch (err) { showError(err); e.target.disabled = false; }
    };
  }

  // ---- 中欄
  function renderCrumb() {
    const f = cache.folders.find(x => x.path === st.folder);
    const parts = st.folder ? st.folder.split('/') : [];
    const trail = st.view
      ? `<span class="nav-icon">${icon('list')}</span><strong>${esc(t(VIEWS.find(v => v[0] === st.view)?.[1] || st.view))}</strong>`
      : `<span class="nav-icon">${icon('folder')}</span><a href="#docs" data-folder-link="">${t('全部文檔')}</a>${parts.map((x, i) => ` › <a href="#docs?folder=${enc(parts.slice(0, i + 1).join('/'))}" data-folder-link="${esc(parts.slice(0, i + 1).join('/'))}">${esc(x)}</a>`).join('')}`;
    const defTpl = st.folder ? folderSetting(st.folder, 'defaultTemplate') : null;
    const meta = [st.view === 'unregistered' ? t('{n} 個檔案', { n: unregistered.length }) : [st.kind === 'files' || FILE_VIEWS.includes(st.view) ? null : t('{n} 篇', { n: items.length }), files.length || st.kind === 'files' ? t('{n} 個附件', { n: files.length }) : null].filter(Boolean).join(t('、')), defTpl ? t('預設模板：{name}', { name: tplLabel(defTpl) }) : null, f?.description || null].filter(Boolean).map(esc).join(' · ');
    const ops = [];
    if (st.folder && !st.view) {
      ops.push(`<label class="check"><input type="checkbox" id="d-sub" ${st.sub ? 'checked' : ''}> ${t('含子文件夾')}</label>`);
      if (canWrite() && me().kind === 'human') ops.push(`<button type="button" class="text-btn" id="folder-sub">${t('新建子文件夾')}</button><button type="button" class="text-btn" id="folder-edit">${t('設定')}</button>`);
      if (isOwner()) ops.push(`<button type="button" class="text-btn danger-text" id="folder-del">${t('刪除')}</button>`);
    }
    if (st.mode === 'ledger' && st.view !== 'unregistered') ops.push(`<button type="button" class="button" id="ledger-csv">${t('導出 CSV')}</button>`);
    if (st.view !== 'unregistered') ops.push(`<div class="segmented" role="group" aria-label="${esc(t('顯示方式'))}">${[['list', t('列表')], ['ledger', t('台賬')]].map(([k, l]) => `<button type="button" data-mode="${k}" class="${st.mode === k ? 'active' : ''}" aria-pressed="${st.mode === k}">${l}</button>`).join('')}</div>`);
    const groups = shownGroups();
    if (groups?.length > 1) ops.push(`<button type="button" class="text-btn" data-groups="open">${t('全部展開')}</button><button type="button" class="text-btn" data-groups="close">${t('全部收起')}</button>`);
    const chips = [];
    if (st.subject) chips.push(`<span class="chip ws-chip">${esc(t('主體：{name}', { name: nameOf(st.subject) || st.subject }))}<button type="button" class="chip-x" data-clear-subject aria-label="${esc(t('移除 {name}', { name: t('主體') }))}">×</button></span>`);
    const gname = groups ? t(GROUP_OPTIONS.find(g => g[0] === st.group)[1]) : '';
    const note = groups ? `<span${MULTI_GROUPS.includes(st.group) ? ` class="docs-note" title="${esc(t('一篇文檔有幾個{name}，就在幾個組裡出現；勾選、批量操作按文檔算，不會重複', { name: gname }))}"` : ''}>${esc(t('{n} 組', { n: groups.length }))}${MULTI_GROUPS.includes(st.group) ? ' ⓘ' : ''}</span>` : '';
    const navBtn = `<button type="button" class="ws-dir docs-nav-toggle" id="d-nav" aria-pressed="${!st.navOff}" title="${esc(st.navOff ? t('顯示智能視圖與文件夾') : t('收起智能視圖與文件夾，列表更寬'))}" aria-label="${esc(t('智能視圖與文件夾'))}">${st.navOff ? '»' : '«'}</button>`;
    $('#docs-crumb').innerHTML = `<div class="docs-trail">${navBtn}${trail} <small class="muted">· ${meta}${note ? ` · ${note}` : ''}</small>${chips.join('')}</div><div class="actions">${ops.join('')}</div>`;
  }

  // ---- 列表：排序、分組、緊湊的行（標籤、主體只顯示前幾個，其餘收成 +N）
  const groupLabel = key => {
    if (key === '') return t(NONE_GROUP[st.group] || '（無）');
    if (st.group === 'subject') return nameOf(key) || key;
    if (st.group === 'template') return tplLabel(key);
    if (st.group === 'status') return tv(key);
    return key;
  };
  const groupState = () => session.get('docs.groups', {});
  const groupOpen = key => {
    const saved = groupState()[`${st.group}:${key}`];
    return saved === undefined ? !MULTI_GROUPS.includes(st.group) : saved;
  };
  const setGroupOpen = (keys, open) => {
    const all = groupState();
    for (const k of keys) all[`${st.group}:${k}`] = open;
    session.set('docs.groups', all);
  };
  const shownGroups = () => (st.group && st.mode === 'list' && st.view !== 'unregistered' ? groupDocs(sortDocs(items, effSort(), { locale: locale() }), st.group, { label: groupLabel, locale: locale() }) : null);
  // 標籤和主體排成一行：名字太長時截斷名字，+N 總是看得到
  const more = (rest, names) => (rest.length ? `<span class="more-chip" title="${esc(names.join(t('、')))}">+${rest.length}</span>` : '');
  function subjectCell(d, groupKey) {
    const ids = (d.subjects || []).filter(id => id !== groupKey);
    if (!ids.length) return groupKey ? '' : '<span class="muted">—</span>';
    const { shown, rest } = clip(ids, st.density === 'compact' ? 1 : 2);
    const name = id => nameOf(id) || id;
    return `<div class="chip-line">${shown.map(id => `<button type="button" class="subj-chip" data-subject-filter="${esc(id)}" title="${esc(t('只看關聯了「{name}」的文檔', { name: name(id) }))}">${esc(name(id))}</button>`).join('')}${more(rest, ids.map(name))}</div>`;
  }
  function tagCell(d) {
    const { shown, rest } = clip(d.tags, st.density === 'compact' ? 2 : 3);
    return shown.length ? `<div class="chip-line">${shown.map(docTag).join('')}${more(rest, d.tags)}</div>` : '<span class="muted">—</span>';
  }
  function statusCell(d) {
    const days = waitingDays(d.submitted);
    const wait = d.submitted ? `<span class="cell-sub${days >= 7 ? ' late' : ''}" title="${esc(t('{who} 於 {time} 提交審閱', { who: who(d.submitted.by), time: fmtTime(d.submitted.at) }))}">${esc(days ? t('等了 {n} 天', { n: days }) : t('今天提交'))} · ${esc(who(d.submitted.by))}</span>` : '';
    return `${statusBadges(d)}${st.density === 'compact' ? '' : wait}`;
  }
  function docRow(d, groupKey = null, first = true) {
    const pick = canWrite();
    const match = d.match ? `<a class="doc-match" href="${hrefOfDoc(d.id, d.match.anchor)}"><b>§ ${esc(d.match.heading || t('前言'))}</b> ${highlight(d.match.snippet, terms)}</a>` : '';
    const sub = `${esc(d.id)} · ${esc(d.templateInfo?.label || tplLabel(d.template))}${!d.version && d.createdBy ? ` · ${esc(who(d.createdBy))}` : ''}${st.folder !== d.folder && st.group !== 'folder' ? ` · ${esc(d.folder)}` : ''}${usecaseListBrief(d.usecase)}`;
    const title = `<a href="#doc/${esc(d.id)}" class="doc-title" draggable="false" title="${esc(d.title)}"><span class="file-badge md">MD</span> ${esc(d.title)}</a>`;
    return `<tr data-id="${esc(d.id)}"${groupKey !== null ? ` data-group-key="${esc(groupKey)}"` : ''} class="${st.sel === d.id && first ? 'selected' : ''}" draggable="${pick && me().kind === 'human'}">${pick ? `<td class="check-cell"><input type="checkbox" data-pick="${esc(d.id)}" ${selected.has(d.id) ? 'checked' : ''} aria-label="${esc(t('選擇 {id}', { id: d.id }))}"></td>` : ''}<td class="doc-cell">${st.density === 'compact' ? `<div class="doc-line">${title}<span class="cell-sub doc-id-inline">${esc(d.id)}</span></div>` : `${title}<span class="cell-sub doc-sub" title="${esc(sub.replace(/<[^>]+>/g, ''))}">${sub}</span>${match}`}</td><td class="doc-status">${statusCell(d)}</td><td class="doc-subjects"${st.group === 'subject' && groupKey ? ` title="${esc(t('除了「{name}」以外關聯的主體', { name: groupLabel(groupKey) }))}"` : ''}>${subjectCell(d, st.group === 'subject' ? groupKey : null)}</td>${showTags ? `<td class="doc-tags">${tagCell(d)}</td>` : ''}<td class="doc-updated" title="${esc(fmtTime(d.updatedAt))}">${ago(d.updatedAt)}${st.density === 'compact' ? '' : `<span class="cell-sub">${esc(d.owner || t('未指定負責人'))}</span>`}</td></tr>`;
  }
  function sortTh(key, label, cls = '') {
    const p = parseSort(effSort());
    const on = p?.key === key;
    // 箭頭表示實際方向：名稱、編號正序是 ↑；更新時間預設最新在前是 ↓
    const asc = on && (['updated'].includes(key) ? p.reverse : !p.reverse);
    return `<th class="${cls}"${on ? ` aria-sort="${asc ? 'ascending' : 'descending'}"` : ''}><button type="button" class="ws-th" data-sort-col="${esc(key)}" title="${esc(t('按{name}排序；再點一次反轉', { name: t(label) }))}">${esc(t(label))}${on ? (asc ? ' ↑' : ' ↓') : ''}</button></th>`;
  }
  // 列表窄的時候（三欄並排、小螢幕）不顯示標籤列，標名稱留出位置；標籤在右欄預覽裡看
  const tagsCol = () => ($('#docs-list')?.clientWidth || 1000) >= 860;
  let showTags = true;
  function listTable() {
    const pick = canWrite();
    showTags = tagsCol();
    const cols = (pick ? 5 : 4) + (showTags ? 1 : 0);
    const head = `<tr>${pick ? `<th class="check-cell"><input type="checkbox" id="pick-all" aria-label="${esc(t('全選'))}" ${items.length && items.every(d => selected.has(d.id)) ? 'checked' : ''}></th>` : ''}${sortTh('title', '文檔')}${sortTh('status', '狀態')}<th>${t('關聯主體')}</th>${showTags ? `<th>${t('標籤')}</th>` : ''}${sortTh('updated', '更新')}</tr>`;
    const groups = shownGroups();
    const rows = [];
    if (groups) {
      const seen = new Set();
      for (const g of groups) {
        const open = groupOpen(g.key);
        const pending = g.items.filter(d => statusGroupOf(d) === '待審').length;
        const all = pick && g.items.every(d => selected.has(d.id));
        const s0 = st.group === 'subject' && g.key ? cache.subjects?.get(g.key) : null;
        const extra = s0 ? ` <span class="mono muted small">${esc(g.key)}</span>${s0.type ? ` <span class="badge">${esc(tv(s0.type))}</span>` : ''} <button type="button" class="text-btn" data-subject-filter="${esc(g.key)}">${t('只看這個主體')}</button> <a class="text-btn" href="#subject/${esc(g.key)}">${t('主體頁')}</a>` : '';
        rows.push(`<tr class="docs-group-row" data-group-row="${esc(g.key)}"><td colspan="${cols}"><div class="docs-group-head">${pick ? `<input type="checkbox" data-pick-group="${esc(g.key)}" ${all ? 'checked' : ''} aria-label="${esc(t('選擇「{name}」這一組', { name: groupLabel(g.key) }))}">` : ''}<button type="button" class="ws-caret${open ? ' open' : ''}" data-collapse="${esc(g.key)}" aria-expanded="${open}">${esc(groupLabel(g.key))}</button><small class="muted">${pending === g.items.length ? `<b class="docs-pending">${esc(t('{n} 篇待審', { n: pending }))}</b>` : `${esc(t('{n} 篇', { n: g.items.length }))}${pending ? ` · <b class="docs-pending">${esc(t('{n} 篇待審', { n: pending }))}</b>` : ''}`}</small>${extra}</div></td></tr>`);
        if (open) for (const d of g.items) { rows.push(docRow(d, g.key, !seen.has(d.id))); seen.add(d.id); }
      }
      if (files.length) rows.push(`<tr class="docs-group-row"><td colspan="${cols}"><div class="docs-group-head"><span class="ws-caret open">${esc(t('附件'))}</span><small class="muted">${esc(t('{n} 個附件', { n: files.length }))}</small></div></td></tr>`);
    } else rows.push(...sortDocs(items, effSort(), { locale: locale() }).map(d => docRow(d)));
    for (const f of files) rows.push(fileListRow(f, { sel: st.sel, folder: st.folder, tags: showTags, compact: st.density === 'compact' }));
    const empty = st.q ? t('沒有找到相符的文檔。試試更短的詞，或勾選「全部（含已廢止）」。') : st.view ? t('這個視圖目前沒有文檔') : st.kind === 'files' ? t('這裡還沒有附件：點「上傳附件」，或把 CSV 拖到這裡') : st.subject ? t('沒有關聯這個主體的文檔') : t('這裡還沒有文檔');
    return `<div class="table-scroll docs-scroll"><table class="docs-table ${st.density}"><colgroup>${pick ? '<col class="c-check">' : ''}<col class="c-doc"><col class="c-status"><col class="c-subj">${showTags ? '<col class="c-tags">' : ''}<col class="c-upd"></colgroup><thead>${head}</thead><tbody>${rows.join('') || `<tr><td colspan="${cols}" class="empty-cell">${esc(empty)}</td></tr>`}</tbody></table></div>`;
  }

  // 排序、分組、密度：台賬有自己的列排序，不顯示這幾項
  function renderListTools() {
    const box = $('#d-list-tools');
    if (!box) return;
    if (st.mode !== 'list' || st.view === 'unregistered') { box.innerHTML = ''; return; }
    const p = parseSort(st.sort);
    const def = SORT_OPTIONS.find(o => o[0] === p.key);
    const rel = st.q && st.relevance;
    box.innerHTML = `<label class="ws-tool"><select id="d-sort" aria-label="${esc(t('排序'))}">${st.q ? `<option value=""${rel ? ' selected' : ''}>${esc(t('排序：{name}', { name: t('相關度') }))}</option>` : ''}${SORT_OPTIONS.map(([k, l]) => `<option value="${k}"${!rel && p.key === k ? ' selected' : ''}>${esc(t('排序：{name}', { name: t(l) }))}</option>`).join('')}</select>${rel ? '' : `<button type="button" class="ws-dir docs-dir" id="d-dir" title="${esc(`${SORT_HINT[p.key] ? t(SORT_HINT[p.key][p.reverse ? 1 : 0]) : t(def[2][p.reverse ? 1 : 0])} · ${t('點一下反轉')}`)}">${p.reverse === (p.key === 'updated') ? '↑' : '↓'} ${esc(t(def[2][p.reverse ? 1 : 0]))}</button>`}</label>
      <label class="ws-tool"><select id="d-group" aria-label="${esc(t('分組'))}">${GROUP_OPTIONS.map(([k, l]) => `<option value="${k}"${st.group === k ? ' selected' : ''}>${esc(k ? t('分組：{name}', { name: t(l) }) : t(l))}</option>`).join('')}</select></label>
      <button type="button" class="button docs-density${st.density === 'compact' ? ' on' : ''}" data-density="${st.density === 'compact' ? 'standard' : 'compact'}" aria-pressed="${st.density === 'compact'}" title="${esc(t('緊湊：每篇一行，不顯示編號以外的副行'))}">${t('緊湊')}</button>`;
  }

  function ledgerColumns(tpl) {
    return [
      { key: 'id', label: 'ID', get: d => d.id, html: d => idLink(d.id) },
      { key: 'title', label: t('標題'), get: d => d.title, html: d => `<a href="#doc/${esc(d.id)}">${esc(d.title)}</a>`, wrap: true },
      { key: 'status', label: t('狀態'), get: d => `${tv(d.status)}${d.version ? ` v${d.version}` : ''}${d.revision ? ` ${tv(d.revision)}` : ''}`, html: d => statusBadges(d, { review: false }) },
      ...tpl.fields.map(f => ({ key: `f:${f.key}`, label: f.labelText, get: d => fieldPlain(f, d.fields?.[f.key]), html: d => fieldHtml(f, d.fields?.[f.key]), wrap: f.type === 'longtext' })),
      { key: 'review', label: t('下次複審'), get: d => d.review?.nextAt || '', html: reviewCell },
      { key: 'owner', label: t('負責人'), get: d => d.owner || '', html: d => esc(d.owner || '—') },
      { key: 'updated', label: t('更新'), get: d => d.updatedAt || '', html: d => esc(fmtTime(d.updatedAt)) }
    ];
  }
  function ledgerTemplate() {
    if (st.template) return st.template;
    const def = st.folder ? folderSetting(st.folder, 'defaultTemplate') : null;
    if (def) return def;
    const used = [...new Set(items.map(d => d.template))];
    return used.length === 1 ? used[0] : null;
  }
  function ledgerTable() {
    const tplId = ledgerTemplate();
    const tpl = tplOf(tplId);
    if (!tpl) {
      const counts = {};
      for (const d of items) counts[d.template] = (counts[d.template] || 0) + 1;
      return `<div class="panel-body"><p class="notice">${t('台賬按模板顯示：每篇文檔一行，模板欄位就是列。請選一個模板：')}</p><div class="chip-row" style="margin-top:10px">${Object.entries(counts).map(([id, n]) => `<button type="button" class="button" data-ledger-tpl="${esc(id)}">${esc(tplLabel(id))}（${n}）</button>`).join('') || `<span class="muted">${t('這裡還沒有文檔')}</span>`}</div></div>`;
    }
    const cols = ledgerColumns(tpl);
    const rows = items.filter(d => d.template === tpl.id);
    if (st.lsort) {
      const col = cols.find(c => c.key === st.lsort);
      if (col) rows.sort((a, b) => String(col.get(a)).localeCompare(String(col.get(b)), undefined, { numeric: true }) * st.ldir);
    }
    return `<div class="ledger-note muted">${esc(t('{name} 台賬 · {n} 篇', { name: tpl.label, n: rows.length }))}</div><div class="table-scroll"><table class="ledger"><thead><tr>${cols.map(c => `<th><button type="button" class="sort-btn" data-sort="${esc(c.key)}">${esc(c.label)}${st.lsort === c.key ? (st.ldir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`).join('')}</tr></thead><tbody>${rows.map(d => `<tr data-id="${esc(d.id)}" class="${st.sel === d.id ? 'selected' : ''}">${cols.map(c => `<td${c.wrap ? ' class="wrap"' : ''}>${c.html(d)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="empty-cell">${t('沒有相符項目')}</td></tr>`}</tbody></table></div>`;
  }
  function exportLedger() {
    const tpl = tplOf(ledgerTemplate());
    if (!tpl) return toast(t('請先選擇模板'));
    const cols = ledgerColumns(tpl);
    const rows = items.filter(d => d.template === tpl.id);
    const cell = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [cols.map(c => cell(c.label)).join(','), ...rows.map(d => cols.map(c => cell(c.get(d))).join(','))];
    download(`${tpl.id}-${day(new Date().toISOString())}.csv`, `﻿${lines.join('\r\n')}\r\n`, 'text/csv;charset=utf-8');
  }

  function unregisteredTable() {
    return table([t('檔案'), t('文件夾'), t('推測標題'), '#' + t('大小'), t('操作')], unregistered.map(u => `<tr><td class="mono wrap">${u.type === 'csv' ? `${fileBadge()} ` : ''}${esc(u.path)}</td><td>${esc(u.folder || '—')}</td><td>${esc(u.title)}</td><td class="numeric">${Math.ceil(u.size / 1024)} KB</td><td>${me().kind === 'human' ? `<button type="button" class="text-btn" data-register="${esc(u.path)}">${u.type === 'csv' ? t('登記為附件') : t('登記')}</button>` : ''}</td></tr>`), t('沒有待登記的檔案：在 Git 中直接新增的 .md 如果沒有 front matter、.csv 沒有附件編號，會出現在這裡'));
  }

  function renderList() {
    renderListTools();
    renderCrumb();
    $('#docs-list').innerHTML = st.view === 'unregistered' ? unregisteredTable() : st.mode === 'ledger' ? ledgerTable() : listTable();
    renderBulk();
  }

  function renderBulk() {
    const el = $('#docs-bulk');
    for (const id of [...selected]) if (!items.some(d => d.id === id)) selected.delete(id);
    el.hidden = !selected.size || st.mode === 'ledger';
    if (el.hidden) return;
    const picked = items.filter(d => selected.has(d.id));
    const review = picked.some(d => d.draftStatus) && me().kind === 'human';
    const rejectable = isOwner() && picked.some(d => d.draftStatus === '待審');
    el.innerHTML = `<span>${esc(t('已選 {n} 篇：', { n: selected.size }))}</span>${review ? `<button type="button" class="text-btn" data-bulk="publish"><b>${t('發布…')}</b></button>` : ''}${rejectable ? `<button type="button" class="text-btn" data-bulk="reject">${t('退回…')}</button>` : ''}${me().kind === 'human' ? `<button type="button" class="text-btn" data-bulk="folder">${t('移動到…')}</button>` : ''}<button type="button" class="text-btn" data-bulk="addTags">${t('加標籤')}</button><button type="button" class="text-btn" data-bulk="removeTags">${t('去標籤')}</button><button type="button" class="text-btn" data-bulk="addSubjects">${t('關聯主體')}</button>${isOwner() ? `<button type="button" class="text-btn" data-bulk="owner">${t('改負責人')}</button>` : ''}<button type="button" class="text-btn muted" data-bulk="clear">${t('取消選擇')}</button>`;
  }

  async function bulkDialog(kind) {
    const ids = [...selected];
    const titles = { folder: t('移動到文件夾'), addTags: t('加標籤'), removeTags: t('去標籤'), addSubjects: t('關聯主體'), owner: t('改負責人') };
    let inner;
    if (kind === 'folder') inner = folderDatalist() + field(t('目標文件夾'), input('value', st.folder, 'list="folder-options" required'));
    else if (kind === 'addTags' || kind === 'removeTags') inner = tagDatalist() + boxField(t('標籤'), chipBox('value', [], 'tag-options'));
    else if (kind === 'addSubjects') inner = (await ctx.subjectOptions()) + boxField(t('主體'), chipBox('value', [], 'subject-options', { ids: true }));
    else inner = field(t('負責人'), input('value', '', 'required'));
    modal(`${titles[kind]} · ${t('{n} 篇', { n: ids.length })}`, `<p class="notice">${t('一次操作一次 Git 提交；不改文檔版本。')}</p>${inner}`, {
      label: t('確定'),
      run: async () => {
        const c = $('#dialog-content');
        const value = ['addTags', 'removeTags', 'addSubjects'].includes(kind) ? chipValues(c, 'value') : $('[name=value]', c).value.trim();
        if (isEmpty(value)) throw new Error(t('請填寫內容'));
        const r = await post('/api/v1/docs/bulk', { ids, [kind]: value });
        toast(t('已更新 {n} 篇', { n: r.data.changed }));
        selected.clear();
        if (kind === 'folder') await refreshTree();
        await loadList();
      }
    });
  }

  // 批量發布：逐篇預演（權限、四眼、體檢），只發布從未發布過、預演通過的；修訂要逐篇選小修或重大修訂，跳過
  // 列表上看得到的順序（排序、分組之後；收起的組不算），審閱隊列和預覽欄的「下一篇」用它
  const listOrder = () => uniqueIds($$('#docs-list tr[data-id]').map(r => r.dataset.id));
  // 勾選的文檔按列表的順序（收起的組裡勾選的也算），不是按勾選的先後
  const pickedInOrder = (keep = () => true) => {
    const gs = shownGroups();
    const ordered = gs ? uniqueIds(gs.flatMap(g => g.items)) : sortDocs(items, effSort(), { locale: locale() });
    return ordered.filter(d => selected.has(d.id) && keep(d));
  };
  async function bulkPublishDialog() {
    const list = pickedInOrder();
    modal(t('批量發布 · {n} 篇', { n: list.length }), `<div id="bp-root"><p class="muted">${t('正在逐篇預演發布：檢查權限、四眼審閱和體檢…')}</p></div>`, {
      label: t('發布'),
      run: async () => {
        const ready = plan.filter(x => x.ok);
        if (!ready.length) throw new Error(t('沒有可以發布的文檔'));
        const note = $('#bp-root [name=note]')?.value || '';
        const done = [];
        const failed = [];
        for (const [i, x] of ready.entries()) {
          $('#bp-progress').textContent = t('正在發布 {i} / {n}：{id}', { i: i + 1, n: ready.length, id: x.d.id });
          try { await post(`/api/v1/docs/${enc(x.d.id)}/publish`, { note, ...(x.settle.length ? { settle: x.settle } : {}) }); done.push(x.d.id); } catch (err) { failed.push({ id: x.d.id, title: x.d.title, error: err.message }); }
        }
        cache.docList = null;
        for (const id of done) selected.delete(id);
        toast(failed.length ? t('已發布 {n} 篇，{m} 篇失敗', { n: done.length, m: failed.length }) : t('已發布 {n} 篇', { n: done.length }), 6000);
        await refreshTree();
        await loadList();
        if (!failed.length) return;
        $('#bp-root').innerHTML = `<p class="notice warn">${esc(t('{n} 篇發布失敗，其餘已發布：', { n: failed.length }))}</p><ul class="lint-list compact">${failed.map(f => `<li><span class="mono">${esc(f.id)}</span> ${esc(f.title)}：${esc(f.error)}</li>`).join('')}</ul>`;
        $('#dialog-action').hidden = true;
        return true;
      }
    }, { wide: true });
    const action = $('#dialog-action');
    action.disabled = true;
    const plan = [];
    const check = async d => {
      if (!d.draftStatus) return { d, ok: false, why: t('沒有待發布的草稿或修訂') };
      if (d.version) return { d, ok: false, why: t('修訂要逐篇選小修或重大修訂：請在預覽欄或文檔頁發布') };
      try {
        const r = (await post(`/api/v1/docs/${enc(d.id)}/publish`, { dryRun: true })).data;
        const settle = (r.settleCandidates || []).filter(c => c.checked).map(c => c.key);
        return { d, ok: true, settle, warnings: (r.problems || []).filter(x => x.level !== 'error').length, version: r.version };
      } catch (err) { return { d, ok: false, blocked: true, why: err.message }; }
    };
    // 四篇一批並行預演
    for (let i = 0; i < list.length; i += 4) plan.push(...await Promise.all(list.slice(i, i + 4).map(check)));
    if (!$('#bp-root')) return;
    const ok = plan.filter(x => x.ok);
    const settled = ok.filter(x => x.settle.length).length;
    $('#bp-root').innerHTML = `<p class="notice">${esc(t('可以發布 {a} 篇，跳過 {b} 篇。每篇一次 Git 提交；首次發布登記制度客體。', { a: ok.length, b: plan.length - ok.length }))}${settled ? ` ${esc(t('其中 {n} 篇用例按預設勾選沉澱知識，和單篇發布時一樣。', { n: settled }))}` : ''}</p>
      <div class="table-scroll batch-table"><table><thead><tr><th>ID</th><th>${t('標題')}</th><th>${t('結果')}</th></tr></thead><tbody>${plan.map(x => `<tr><td class="mono">${esc(x.d.id)}</td><td class="wrap">${esc(x.d.title)}</td><td class="wrap">${x.ok ? `${pill(t('可以發布 v{v}', { v: x.version }), 'green')}${x.warnings ? ` <small class="muted">${esc(t('{n} 個提醒', { n: x.warnings }))}</small>` : ''}` : `${pill(x.blocked ? t('不能發布') : t('跳過'), x.blocked ? 'red' : 'amber')} <small class="muted">${esc(x.why)}</small>`}</td></tr>`).join('')}</tbody></table></div>
      ${ok.length ? field(t('版本說明（每篇相同，選填）'), input('note', '', `maxlength="200" placeholder="${esc(t('例如：第一版，已審閱'))}"`)) : ''}
      <p class="muted small" id="bp-progress"></p>`;
    action.textContent = t('發布 {n} 篇', { n: ok.length });
    action.disabled = !ok.length;
  }

  function bulkRejectDialog() {
    const list = pickedInOrder(d => d.draftStatus === '待審');
    modal(t('退回修改 · {n} 篇', { n: list.length }), `<p class="notice">${esc(t('這 {n} 篇待審文檔回到「草稿」，作者在文檔頁和編輯器裡看到同一條意見。', { n: list.length }))}</p><p class="muted small">${list.map(d => `${esc(d.id)} ${esc(d.title)}`).join('<br>')}</p>${field(t('意見'), textarea('note', '', 'required'))}<p class="muted small" id="bp-progress"></p>`, {
      label: t('退回'),
      run: async () => {
        const note = $('#dialog-content [name=note]').value.trim();
        if (!note) throw new Error(t('退回需要填寫意見'));
        let n = 0;
        const failed = [];
        for (const d of list) {
          $('#bp-progress').textContent = t('正在退回 {i} / {n}：{id}', { i: n + failed.length + 1, n: list.length, id: d.id });
          try { await post(`/api/v1/docs/${enc(d.id)}/reject`, { note }); n++; selected.delete(d.id); } catch (err) { failed.push(`${d.id}：${err.message}`); }
        }
        toast(failed.length ? t('已退回 {n} 篇，{m} 篇失敗', { n, m: failed.length }) : t('已退回 {n} 篇', { n }), 6000);
        await refreshTree();
        await loadList();
        if (failed.length) throw new Error(failed.join('\n'));
      }
    });
  }

  // 預覽欄的發布、退回：完成後留在列表，選中下一篇
  async function previewAct(kind) {
    const id = st.sel;
    const d = await get(`/api/v1/docs/${enc(id)}`);
    const order = listOrder();
    const onDone = async () => {
      const pos = queuePosition(order, id);
      cache.docList = null;
      await refreshTree();
      st.sel = pos?.next || pos?.prev || '';
      await loadList();
      syncUrl();
      $('#docs-list tr.selected')?.scrollIntoView({ block: 'nearest' });
    };
    if (kind === 'publish') return publishDialog(d, { onDone });
    if (kind === 'reject') return rejectDialog(d, { onDone });
  }

  // 從列表打開文檔時記下列表順序：文檔頁顯示「第 i / n 篇」、上一篇和下一篇，審完一篇直接看下一篇
  function rememberQueue() {
    const ids = listOrder();
    const label = st.view ? t(VIEWS.find(v => v[0] === st.view)?.[1] || st.view) : st.folder ? st.folder : t('全部文檔');
    const extra = [st.subject ? nameOf(st.subject) || st.subject : '', st.q ? `“${st.q}”` : ''].filter(Boolean).join(' · ');
    session.set('docs.queue', { from: location.hash, label: extra ? `${label} · ${extra}` : label, ids, at: Date.now() });
  }

  async function renderPreview() {
    const box = $('#docs-preview');
    const id = st.sel;
    if (id && files.some(f => f.id === id)) {
      box.innerHTML = `<div class="panel-body muted">${t('載入中…')}</div>`;
      try { await renderFilePreview(box, id, () => st.sel === id); } catch (err) { box.innerHTML = `<div class="panel-body"><p class="notice warn">${esc(err.message)}</p></div>`; }
      return;
    }
    if (!id || !items.some(d => d.id === id)) { box.innerHTML = `<div class="panel-body docs-preview-empty"><span class="nav-icon">${icon('doc')}</span><p class="muted">${t('點選一篇文檔或一個附件，在這裡看摘要、欄位、依據它的知識和目錄；附件看前幾行和引用它的文檔。')}</p></div>`; return; }
    box.innerHTML = `<div class="panel-body muted">${t('載入中…')}</div>`;
    try {
      const d = await get(`/api/v1/docs/${enc(id)}`);
      if (st.sel !== id) return;
      const tpl = tplOf(d.template);
      const toc = parseSections(d.body).filter(s => s.level && s.level <= 3);
      const bodyOpen = local.get('docs.previewBody', true);
      box.innerHTML = `<div class="panel-body docs-preview-body">
        <div class="chip-row">${idLink(d.id)} ${statusBadges(d)}</div>
        <h2 class="preview-title">${esc(d.title)}</h2>
        ${d.summary ? `<p class="muted preview-summary pre-line">${esc(d.summary)}</p>` : ''}
        ${reviewBoxHtml(d)}
        ${d.usecase ? `<div data-ucv></div>` : ''}
        ${d.subjectInfo?.length ? `<div><h3>${t('關聯主體（{n}）', { n: d.subjectInfo.length })}</h3><div class="preview-subjects">${d.subjectInfo.map(x => (x.missing ? `<span class="muted mono">${esc(x.id)}</span>` : `<button type="button" class="subj-chip" data-subject-filter="${esc(x.id)}" title="${esc(t('只看關聯了「{name}」的文檔', { name: x.name }))}">${esc(x.name)}</button>`)).join('')}</div></div>` : ''}
        ${d.tags?.length ? `<div><h3>${t('標籤')}</h3><div class="chip-row">${tagsHtml(d.tags)}</div></div>` : ''}
        <dl class="kv">
          <dt>${t('模板')}</dt><dd>${esc(tpl?.label || d.template)}${tpl ? `（${esc(tv(tpl.purpose))}）` : ''}</dd>
          ${(tpl?.fields || []).filter(f => !isEmpty(d.fields?.[f.key]) && !(d.usecase && f.key === 'systems')).map(f => `<dt>${esc(f.labelText)}</dt><dd>${fieldHtml(f, d.fields[f.key])}</dd>`).join('')}
          ${d.review?.nextAt ? `<dt>${t('下次複審')}</dt><dd>${reviewCell(d)}</dd>` : ''}
          <dt>${t('負責人')}</dt><dd>${esc(d.owner || '—')}</dd>
          <dt>${t('文件夾')}</dt><dd>${esc(d.folder)}</dd>
        </dl>
        ${d.object ? `<h3>${t('以本文檔為依據')}</h3><a class="impact-box" href="#doc/${esc(d.id)}">${impactBar(d.impact)}</a>` : ''}
        ${toc.length && !d.body?.trim() ? `<h3>${t('目錄')}</h3><ol class="toc">${toc.map(s => `<li class="toc-${s.level}"><a href="${hrefOfDoc(d.id, s.anchor)}" data-open-doc>${esc(s.heading)}</a></li>`).join('')}</ol>` : ''}
        ${d.body?.trim() && !d.usecase ? `<details class="preview-text"${bodyOpen ? ' open' : ''}><summary>${t('正文')}${d.revision ? ` <small class="muted">${esc(t('（已發布版本；修訂看差異）'))}</small>` : ''}</summary><div class="prose preview-prose">${renderMarkdown(d.body, { resolveRef: refResolver(d.refs), assetUrl: assetUrlOf(d.id) }).html}</div></details>` : ''}
        <div class="actions"><a class="button${reviewable(d) ? '' : ' primary'}" href="#doc/${esc(d.id)}" data-open-doc>${t('打開')}</a>${d.revision ? `<a class="button" href="#doc/${esc(d.id)}?diff=draft" data-open-doc>${t('查看修訂差異')}</a>` : ''}</div>
      </div>`;
      $('.preview-text', box)?.addEventListener('toggle', e => local.set('docs.previewBody', e.target.open));
      bindFileCards($('.preview-prose', box), () => d.refs);
      mountCharts($('.preview-prose', box), { docId: d.id, refs: d.refs, files: d.files, draft: !d.version });
      if (d.usecase) mountUsecaseView($('[data-ucv]', box), { view: d.usecase, fields: d.fields, id: d.id, title: d.title, compact: true });
    } catch (err) { box.innerHTML = `<div class="panel-body"><p class="notice warn">${esc(err.message)}</p></div>`; }
  }

  async function loadList() {
    const mine = ++seq;
    const status = st.status === 'all' ? '' : st.status;
    // 附件與文檔混排：附件只在「全部」「附件」和附件的智能視圖裡出現；按模板篩選、台賬、待審時只看文檔
    const fileView = FILE_VIEWS.includes(st.view);
    const wantDocs = !fileView && (st.kind !== 'files' || st.view === 'unregistered');
    const wantFiles = st.view !== 'unregistered' && (fileView || (!st.view && st.kind !== 'docs' && !st.template && st.mode !== 'ledger' && status !== '待審'));
    const fileStatus = status === '草稿' ? '草稿' : status === '已發布' ? '已發布' : status === '已廢止' ? '已廢止' : '';
    // 文檔一次取完（每頁 500，按服務端的順序接起來）：排序、分組在瀏覽器裡做，換排序不用重新載入
    const allDocs = async () => {
      const query = { q: st.q, folder: st.folder, view: st.view, template: st.template, status, tags: st.tag, subjectId: st.subject, drafts: drafts ? '1' : '', obsolete: st.status === 'all' || st.status === '已廢止' ? '1' : '', limit: 500 };
      const first = await api('GET', `/api/v1/docs?${qs(query)}`);
      let next = first.next;
      while (next && mine === seq) {
        const r2 = await api('GET', `/api/v1/docs?${qs({ ...query, cursor: next })}`);
        first.data.push(...r2.data);
        next = r2.next;
      }
      return first;
    };
    const [r, fr] = await Promise.all([
      wantDocs ? allDocs() : { data: [] },
      wantFiles ? api('GET', `/api/v1/files?${qs({ q: st.q, folder: fileView ? '' : st.folder, sub: st.sub ? '' : '0', view: fileView ? st.view.slice(6) : '', status: fileStatus, tags: st.tag, subjectId: st.subject, obsolete: st.status === 'all' ? '1' : '', limit: 500 })}`).catch(() => ({ data: [] })) : { data: [] }
    ]);
    if (mine !== seq) return;
    items = r.data;
    files = fr.data || [];
    terms = r.terms || [];
    unregistered = r.unregistered || [];
    if (st.folder && !st.sub && !st.view) items = items.filter(d => d.folder === st.folder);
    const res = r.resolved;
    $('#docs-resolved').innerHTML = res && (res.canonical?.length || res.ambiguous?.length) ? `<p class="notice docs-resolved">${res.canonical?.length ? esc(t('已把查詢中的術語解析為：{list}；關聯了這些主體的文檔排在前面。', { list: res.canonical.map(id => `${nameOf(id) || id}（${id}）`).join(t('、')) })) : ''}${res.ambiguous?.length ? ` ${esc(t('多義：{list}', { list: res.ambiguous.map(a => `${a.term} → ${a.candidates.map(c => nameOf(c) || c).join(' / ')}`).join(t('；')) }))}` : ''}</p>` : '';
    renderList();
    // 預覽跟著第一篇走（寬螢幕），打開待審閱視圖就能直接讀；選中的文檔不在新列表裡時也換成第一篇
    if (window.innerWidth >= 1000 && !items.some(d => d.id === st.sel) && !files.some(f => f.id === st.sel)) {
      const first = $('#docs-list tr[data-id]');
      st.sel = first?.dataset.id || '';
      first?.classList.add('selected');
    }
    renderPreview();
  }
  // 視窗寬度跨過門檻時重排列（標籤列）；離開頁面後自動解除
  const onResize = () => {
    if (!root.isConnected) return window.removeEventListener('resize', onResize);
    if (st.mode === 'list' && tagsCol() !== showTags) renderList();
  };

  // ---- 事件
  const root = $('#docs-root');
  window.addEventListener('resize', onResize);
  root.addEventListener('click', async e => {
    const open = e.target.closest('#docs-list a[href^="#doc/"], #docs-preview a[href^="#doc/"]');
    if (open) rememberQueue();
    if (e.target.closest('#docs-save-view')) {
      return modal(t('保存為視圖'), field(t('名稱'), input('name', '', 'required maxlength="40"')) + `<p class="muted small">${esc(t('記下目前的文件夾、智能視圖、搜索和篩選；只有你看得到，換瀏覽器也在。'))}</p>`, {
        label: t('保存'),
        run: async () => {
          const name = $('#dialog-content [name=name]').value.trim();
          if (!name) throw new Error(t('請填寫名稱'));
          await saveViews('docs', [...savedViews('docs'), { name, query: currentQuery() }]);
          toast(t('已保存視圖「{name}」', { name }));
          renderNav();
        }
      });
    }
    const dv = e.target.closest('[data-del-view]');
    if (dv) { await saveViews('docs', savedViews('docs').filter(v => v.id !== dv.dataset.delView)).catch(showError); return renderNav(); }
    const viewLink = e.target.closest('[data-view]');
    const folderLink = e.target.closest('[data-folder-link]');
    const toggle = e.target.closest('[data-toggle]');
    if (toggle) {
      e.preventDefault();
      const f = toggle.dataset.toggle;
      if (collapsed.has(f)) collapsed.delete(f); else collapsed.add(f);
      local.set('docs.collapsed', [...collapsed]);
      return renderNav();
    }
    if (viewLink) {
      e.preventDefault();
      st.view = st.view === viewLink.dataset.view ? '' : viewLink.dataset.view;
      st.folder = '';
      selected.clear();
      syncUrl(); renderNav(); return loadList().catch(showError);
    }
    if (folderLink) {
      e.preventDefault();
      st.folder = folderLink.dataset.folderLink;
      st.view = '';
      selected.clear();
      setHeading(t('文檔'), t('知識倉庫中的 Markdown 文檔。文件夾就是 Git 目錄；內容走版本，整理即時生效。'), `${t('文檔庫')} › ${t('文檔')}${st.folder ? ` › ${st.folder.split('/').join(' › ')}` : ''}`);
      syncUrl(); renderNav(); return loadList().catch(showError);
    }
    const b = e.target.closest('button');
    if (b?.dataset.sortCol) {
      const p = parseSort(st.sort);
      st.sort = st.q && st.relevance ? b.dataset.sortCol : p.key === b.dataset.sortCol ? (p.reverse ? p.key : `-${p.key}`) : b.dataset.sortCol;
      st.relevance = false;
      local.set('docs.sort', st.sort);
      syncUrl(); return renderList();
    }
    if (b?.id === 'd-dir') {
      const p = parseSort(st.sort);
      st.sort = p.reverse ? p.key : `-${p.key}`;
      local.set('docs.sort', st.sort);
      syncUrl(); return renderList();
    }
    if (b?.dataset.density) { st.density = b.dataset.density; local.set('docs.density', st.density); return renderList(); }
    if (b?.dataset.collapse !== undefined && b.closest('.docs-group-row')) { setGroupOpen([b.dataset.collapse], !groupOpen(b.dataset.collapse)); return renderList(); }
    if (b?.dataset.groups) { setGroupOpen((shownGroups() || []).map(g => g.key), b.dataset.groups === 'open'); return renderList(); }
    if (b?.dataset.subjectFilter) return setSubject(b.dataset.subjectFilter);
    if (b?.dataset.clearSubject !== undefined) return setSubject('');
    if (b?.id === 'd-nav') {
      st.navOff = !st.navOff;
      local.set('docs.navOff', st.navOff);
      root.classList.toggle('nav-off', st.navOff);
      b.textContent = st.navOff ? '»' : '«';
      b.setAttribute('aria-pressed', String(!st.navOff));
      b.title = st.navOff ? t('顯示智能視圖與文件夾') : t('收起智能視圖與文件夾，列表更寬');
      return renderList();
    }
    if (b?.dataset.kind !== undefined && b.closest('.segmented')) {
      st.kind = b.dataset.kind;
      $$('[data-kind]', root).forEach(x => { x.classList.toggle('active', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      selected.clear();
      syncUrl(); return loadList().catch(showError);
    }
    if (b?.dataset.mode) {
      st.mode = b.dataset.mode;
      local.set('docs.mode', st.mode);
      $$('[data-mode]', root).forEach(x => { x.classList.toggle('active', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      syncUrl(); return renderList();
    }
    if (b?.dataset.sort) { st.ldir = st.lsort === b.dataset.sort ? -st.ldir : 1; st.lsort = b.dataset.sort; return renderList(); }
    if (b?.dataset.ledgerTpl) { st.template = b.dataset.ledgerTpl; $('#d-tpl').value = st.template; syncUrl(); return loadList().catch(showError); }
    if (b?.dataset.bulk) {
      if (b.dataset.bulk === 'clear') { selected.clear(); return renderList(); }
      if (b.dataset.bulk === 'publish') return bulkPublishDialog().catch(showError);
      if (b.dataset.bulk === 'reject') return bulkRejectDialog();
      return bulkDialog(b.dataset.bulk).catch(showError);
    }
    if (b?.dataset.previewAct) return previewAct(b.dataset.previewAct).catch(showError);
    if (b?.dataset.register) { const u = unregistered.find(x => x.path === b.dataset.register); return u?.type === 'csv' ? registerCsvDialog(u, { folderOptions: folderDatalist() }) : registerDialog(u); }
    if (b?.id === 'new-folder') return folderDialog({ parent: st.folder, onDone: async path => { await refreshTree(); st.folder = path; st.view = ''; syncUrl(); renderNav(); loadList(); } });
    if (b?.id === 'folder-sub') return folderDialog({ parent: st.folder, onDone: async path => { await refreshTree(); st.folder = path; syncUrl(); renderNav(); loadList(); } });
    if (b?.id === 'folder-edit') return folderDialog({ folder: st.folder, onDone: async path => { await refreshTree(); st.folder = path; syncUrl(); renderNav(); loadList(); } });
    if (b?.id === 'folder-del') return modal(t('刪除文件夾 {path}', { path: st.folder }), `<p class="notice warn">${t('只能刪除空文件夾。文件夾裡有文檔時，請先移走或廢止。')}</p>`, { label: t('確認刪除'), run: async () => { await del(`/api/v1/doc-folders?path=${enc(st.folder)}`); toast(t('已刪除')); st.folder = st.folder.includes('/') ? st.folder.slice(0, st.folder.lastIndexOf('/')) : ''; await refreshTree(); syncUrl(); loadList(); } });
    if (b?.id === 'ledger-csv') return exportLedger();
    if (b?.id === 'pick-all' || e.target.id === 'pick-all') return;
    const row = e.target.closest('tr[data-id], tr[data-file-id]');
    if (row && !e.target.closest('a, input, button')) {
      st.sel = row.dataset.id || row.dataset.fileId;
      $$('tr[data-id], tr[data-file-id]', root).forEach(r => r.classList.toggle('selected', r === row));
      syncUrl(); renderPreview();
    }
  });
  const syncPicks = () => {
    $$('[data-pick]', root).forEach(x => (x.checked = selected.has(x.dataset.pick)));
    const gs = shownGroups() || [];
    $$('[data-pick-group]', root).forEach(x => { const g = gs.find(y => y.key === x.dataset.pickGroup); x.checked = !!g && g.items.every(d => selected.has(d.id)); });
    const all = $('#pick-all');
    if (all) all.checked = items.length > 0 && items.every(d => selected.has(d.id));
    renderBulk();
  };
  root.addEventListener('change', e => {
    if (e.target.dataset.pick) { if (e.target.checked) selected.add(e.target.dataset.pick); else selected.delete(e.target.dataset.pick); return syncPicks(); }
    if (e.target.dataset.pickGroup !== undefined) {
      const g = (shownGroups() || []).find(x => x.key === e.target.dataset.pickGroup);
      for (const d of g?.items || []) if (e.target.checked) selected.add(d.id); else selected.delete(d.id);
      return syncPicks();
    }
    if (e.target.id === 'd-sort') {
      if (!e.target.value) st.relevance = true;
      else { st.relevance = false; st.sort = e.target.value; local.set('docs.sort', st.sort); }
      syncUrl(); return renderList();
    }
    if (e.target.id === 'd-group') { st.group = e.target.value; local.set('docs.group', st.group); syncUrl(); return renderList(); }
    if (e.target.id === 'd-subject') {
      const v = e.target.value.trim();
      const id = parseId(v);
      if (v && !cache.subjects?.has(id)) { toast(t('找不到主體「{name}」：請從清單裡選', { name: v })); e.target.value = subjectInputValue(st.subject); return; }
      return setSubject(v ? id : '');
    }
    if (e.target.id === 'pick-all') { for (const d of items) if (e.target.checked) selected.add(d.id); else selected.delete(d.id); $$('[data-pick]', root).forEach(x => (x.checked = e.target.checked)); return renderBulk(); }
    if (e.target.id === 'd-sub') { st.sub = e.target.checked; local.set('docs.sub', st.sub); return loadList().catch(showError); }
    const map = { 'd-tpl': 'template', 'd-status': 'status', 'd-tag': 'tag' };
    if (map[e.target.id]) { st[map[e.target.id]] = e.target.value; syncUrl(); loadList().catch(showError); }
  });
  let timer;
  // 開始搜索時按相關度排；搜索中可以在「排序」裡另選
  $('#d-q').oninput = () => { clearTimeout(timer); timer = setTimeout(() => { const q = $('#d-q').value.trim(); if (q && !st.q) st.relevance = true; st.q = q; syncUrl(); loadList().catch(showError); }, 250); };
  function setSubject(id) {
    st.subject = id;
    const box = $('#d-subject');
    if (box) { box.value = subjectInputValue(id); box.scrollLeft = 0; }
    selected.clear();
    syncUrl();
    loadList().catch(showError);
  }

  // 拖曳：文檔拖到文件夾即移動；文件夾拖到另一個文件夾即移入（拖到「文件夾」標題移到最上層）
  root.addEventListener('dragstart', e => {
    const row = e.target.closest?.('tr[data-id]');
    const fileRow = e.target.closest?.('tr[data-file-id]');
    const folder = e.target.closest?.('[data-folder]');
    if (fileRow) {
      e.dataTransfer.setData('application/x-file-id', fileRow.dataset.fileId);
      e.dataTransfer.setData('text/plain', fileRow.dataset.fileId);
      e.dataTransfer.effectAllowed = 'move';
    } else if (row) {
      const ids = selected.has(row.dataset.id) ? [...selected] : [row.dataset.id];
      e.dataTransfer.setData('application/x-doc-ids', JSON.stringify(ids));
      e.dataTransfer.setData('text/plain', ids.join(' '));
      e.dataTransfer.effectAllowed = 'move';
    } else if (folder) {
      e.dataTransfer.setData('application/x-doc-folder', folder.dataset.folder);
      e.dataTransfer.setData('text/plain', folder.dataset.folder);
      e.dataTransfer.effectAllowed = 'move';
    }
  });
  const dropTarget = e => e.target.closest?.('[data-folder], [data-drop-root]');
  root.addEventListener('dragover', e => {
    const types = [...e.dataTransfer.types];
    // 從電腦拖進來的 CSV：放到列表上傳到當前文件夾，放到左欄的文件夾上傳到那個文件夾
    if (types.includes('Files') && canWrite()) {
      const zone = e.target.closest?.('[data-folder], .docs-main');
      if (!zone) return;
      e.preventDefault();
      zone.classList.add('drop');
      return;
    }
    const target = dropTarget(e);
    if (!target) return;
    if (!types.includes('application/x-doc-ids') && !types.includes('application/x-doc-folder') && !types.includes('application/x-file-id')) return;
    if (target.dataset.dropRoot && !types.includes('application/x-doc-folder')) return;
    e.preventDefault();
    target.classList.add('drop');
  });
  root.addEventListener('dragleave', e => { dropTarget(e)?.classList.remove('drop'); e.target.closest?.('.docs-main')?.classList.remove('drop'); });
  root.addEventListener('drop', async e => {
    const osFiles = [...(e.dataTransfer?.files || [])];
    if (osFiles.length && canWrite()) {
      const zone = e.target.closest?.('[data-folder], .docs-main');
      if (!zone) return;
      e.preventDefault();
      $$('.drop', root).forEach(x => x.classList.remove('drop'));
      return uploadToLibrary(osFiles, zone.dataset.folder || st.folder);
    }
    const target = dropTarget(e);
    if (!target) return;
    e.preventDefault();
    target.classList.remove('drop');
    const to = target.dataset.folder || '';
    const ids = e.dataTransfer.getData('application/x-doc-ids');
    const fileId = e.dataTransfer.getData('application/x-file-id');
    const folder = e.dataTransfer.getData('application/x-doc-folder');
    try {
      if (fileId && to) {
        await patch(`/api/v1/files/${enc(fileId)}`, { folder: to });
        toast(t('已把 {id} 移到「{folder}」', { id: fileId, folder: to }));
      } else if (ids && to) {
        const list = JSON.parse(ids);
        if (list.length === 1) await patch(`/api/v1/docs/${enc(list[0])}`, { folder: to });
        else await post('/api/v1/docs/bulk', { ids: list, folder: to });
        toast(t('已移動 {n} 篇到「{folder}」', { n: list.length, folder: to }));
        selected.clear();
      } else if (folder) {
        const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';
        if (to === folder || to.startsWith(`${folder}/`) || to === parent) return;
        const newPath = to ? `${to}/${folder.split('/').pop()}` : folder.split('/').pop();
        const r = await patch('/api/v1/doc-folders', { path: folder, newPath });
        toast(t('已移動到 {path}，{n} 篇文檔一起移動', { path: r.data.path, n: r.data.moved?.docs ?? 0 }));
        if (st.folder === folder || st.folder.startsWith(`${folder}/`)) st.folder = newPath + st.folder.slice(folder.length);
        syncUrl();
      } else return;
      await refreshTree();
      await loadList();
    } catch (err) { showError(err); }
  });

  const registerDialog = u => {
    if (!u) return;
    modal(t('登記文檔 · {path}', { path: u.path }), `${folderDatalist()}<p class="notice">${t('補上 front matter、分配文檔 ID，作為草稿進入流程；原檔案移到草稿區。一次提交。')}</p>
      ${field(t('標題'), input('title', u.title.slice(0, 40), 'required maxlength="40"'))}
      <div class="field-pair">${field(t('模板'), select('template', tplOptions(), folderSetting(u.folder, 'defaultTemplate') || 'TPL-0001'))}${field(t('文件夾'), input('folder', u.folder || '通用', 'list="folder-options"'))}</div>`, {
      label: t('登記'),
      run: async () => { const r = await post('/api/v1/docs/register', { path: u.path, ...formData($('#dialog-content')) }); toast(t('已登記為 {id}', { id: r.data.id })); location.hash = `doc-edit/${r.data.id}`; }
    });
  };

  const uploadToLibrary = async (list, folder) => {
    const done = [];
    for (const file of list) {
      if (!isCsvFile(file)) { toast(t('{name} 不是 CSV：這一版附件只收 CSV，Excel 請先另存為「CSV UTF-8（逗號分隔）」', { name: file.name }), 6000); continue; }
      try {
        const out = await uploadCsv(file, { folder });
        if (out) done.push(out);
      } catch (err) { showError(err); }
    }
    if (!done.length) return;
    const last = done[done.length - 1];
    const one = x => (x.duplicate ? t('{name} 已經在文檔庫裡（{id}），內容相同，沒有重複上傳', { name: x.name, id: x.id }) : x.version ? t('已上傳 {name} v{v}，待發布', { name: x.name, v: x.pendingVersion }) : t('已上傳 {name}（{id}），還沒有發布：在文檔裡引用它，隨文檔一起發布；或在附件頁單獨發布', { name: x.name, id: x.id }));
    uploadToast(done.length === 1 ? one(last) : t('已上傳 {n} 個附件，還沒有發布', { n: done.filter(x => !x.duplicate).length }), done.flatMap(x => x.warnings || []), 7000);
    if (st.kind === 'docs') { st.kind = ''; $$('[data-kind]', root).forEach(x => x.classList.toggle('active', x.dataset.kind === '')); }
    st.sel = last.id;
    await refreshTree();
    await loadList();
  };
  $('#docs-upload')?.addEventListener('click', () => $('#docs-csv').click());
  $('#docs-csv')?.addEventListener('change', e => { const list = [...e.target.files]; e.target.value = ''; uploadToLibrary(list, st.folder).catch(showError); });
  $('#docs-new')?.addEventListener('click', () => openNewDoc({ folder: st.folder }).catch(showError));
  $('#docs-import')?.addEventListener('click', () => importDialog(st.folder).catch(showError));
  $('#docs-ai')?.addEventListener('click', () => aiDraftDialog({ folder: st.folder }).catch(showError));
  $('#docs-handbook')?.addEventListener('click', () => handbookDialog({ domain: folderSetting(st.folder, 'domain') || '' }).catch(showError));
  // 快捷鍵與主體工作台一致：/ 搜索、j / k 上一篇下一篇（預覽跟著換）、Enter 打開、n 新建
  const moveDoc = delta => {
    const rows = $$('#docs-list tr[data-id]');
    if (!rows.length) return;
    const cur = $('#docs-list tr[data-id].selected');
    const i = cur ? rows.indexOf(cur) : rows.findIndex(r => r.dataset.id === st.sel);
    const next = rows[Math.max(0, Math.min(rows.length - 1, i < 0 ? 0 : i + delta))];
    next.click();
    next.scrollIntoView({ block: 'nearest' });
  };
  setPageKeys([
    { keys: '/', desc: t('聚焦文檔搜索'), run: () => { $('#d-q').focus(); $('#d-q').select(); } },
    { keys: 'j,ArrowDown', desc: t('下一篇（預覽跟著換）'), run: () => moveDoc(1) },
    { keys: 'k,ArrowUp', desc: t('上一篇'), run: () => moveDoc(-1) },
    { keys: 'Enter', desc: t('打開'), when: () => !!st.sel, run: () => { rememberQueue(); location.hash = `doc/${st.sel}`; } },
    ...(canWrite() ? [{ keys: 'n', desc: t('新建文檔'), run: () => openNewDoc({ folder: st.folder }).catch(showError) }] : [])
  ]);
  syncUrl();
  renderNav();
  renderSuggest();
  await loadList();
}

// ------------------------------------------------------------------ 文檔頁
function timelineHtml(d, history, { compact = false } = {}) {
  const items = [];
  if (d.draft) items.push(`<li class="tl-draft"><strong>${esc(t('v{v} 草稿', { v: d.nextVersion }))} · ${esc(tv(d.revision || d.draft.status))}</strong><span class="cell-sub">${esc(who(d.draft.updatedBy))} · ${ago(d.draft.updatedAt)}</span>${compact ? '' : ` <a class="text-btn" href="#doc/${esc(d.id)}?draft=1">${t('查看')}</a>`}</li>`);
  const firstVersion = Math.min(...history.versions.map(v => Number(v.version)));
  if (!d.historical?.hash) items.push(fileUpdatesHtml(d.fileUpdates));
  for (const ev of history.events) {
    if (ev.type === 'publish') {
      const kind = Number(ev.version) === firstVersion ? t('首次發布') : ev.major ? t('重大修訂') : t('小修');
      items.push(`<li class="tl-publish"><strong>v${esc(ev.version)} · ${esc(kind)}</strong>${ev.note ? ` ${esc(ev.note)}` : ''}<span class="cell-sub">${esc(t('{who} 發布', { who: ev.publishedBy ? who(ev.publishedBy) : td(ev.author) }))} · ${esc(fmtTime(ev.date))}${ev.fromGit ? ` · ${esc(t('確認 Git 中的修改'))}` : ''}${ev.method === 'delegated' ? ` · ${esc(t('授權發布（{scope}）', { scope: ev.scope || 'docs:publish' }))}` : ev.via === 'api' ? ` · ${esc(t('經 API'))}` : ''}</span>${compact ? '' : `<span class="tl-ops"><a class="text-btn" href="#doc/${esc(d.id)}?version=${esc(ev.version)}">${t('查看此版本')}</a>${Number(ev.version) !== firstVersion ? `<button type="button" class="text-btn" data-diff-to="${esc(ev.version)}">${t('與上一版比較')}</button>` : ''}</span>`}</li>`);
      continue;
    }
    const detail = ev.type === 'move' ? `${ev.from} → ${ev.to}` : ev.type === 'rename' ? `${ev.from} → ${ev.to}` : ev.type === 'tags' ? [...(ev.added || []).map(x => `+${x}`), ...(ev.removed || []).map(x => `−${x}`)].join(' ') : ev.type === 'review' ? t('下次複審 {date}', { date: day(ev.nextAt) }) : ev.type === 'obsolete' ? td(ev.reason) || '' : '';
    items.push(`<li class="tl-${esc(ev.type)}"><strong>${esc(t(EVENT_TEXT[ev.type] || ev.type))}</strong>${detail ? ` ${esc(detail)}` : ''}<span class="cell-sub">${esc(td(ev.author))} · ${esc(fmtTime(ev.date))}</span></li>`);
  }
  return `<ul class="timeline doc-timeline">${items.join('') || `<li>${t('還沒有發布過')}</li>`}</ul>`;
}

const metaVal = v => (isEmpty(v) ? '—' : Array.isArray(v) ? v.join(t('、')) : String(v));
function diffHtml(x, tpl) {
  const fieldLabel = k => tpl?.fields.find(f => f.key === k)?.labelText || k;
  const meta = [...x.meta.map(m => [t(META_TEXT[m.key] || m.key), m.from, m.to]), ...x.fields.map(f => [fieldLabel(f.key), f.from, f.to])];
  const sec = x.sections.filter(s => s.change !== 'unchanged');
  return `<div class="diff-head"><strong>${esc(x.from.label)} → ${esc(x.to.label)}</strong> <span class="diff-add">+${x.stats.added}</span> <span class="diff-del">−${x.stats.removed}</span></div>
    ${meta.length ? `<div class="table-scroll"><table class="diff-meta"><thead><tr><th>${t('項目')}</th><th>${esc(x.from.label)}</th><th>${esc(x.to.label)}</th></tr></thead><tbody>${meta.map(([k, a, b]) => `<tr><td>${esc(k)}</td><td class="wrap"><del>${esc(metaVal(a))}</del></td><td class="wrap"><ins>${esc(metaVal(b))}</ins></td></tr>`).join('')}</tbody></table></div>` : ''}
    ${sec.length ? `<div class="chip-row diff-sections">${sec.map(s => `<span class="badge ${s.change === 'added' ? 'green' : s.change === 'removed' ? 'red' : 'amber'}">${esc(t(CHANGE_TEXT[s.change]))} ${esc(s.heading || t('前言'))}</span>`).join(' ')}</div>` : ''}
    ${x.hunks.length ? x.hunks.map(h => `<div class="diff"><div class="dl hunk">${esc(h.header)}</div>${h.lines.map(l => `<div class="dl${l.op === '+' ? ' add' : l.op === '-' ? ' del' : ''}"><span class="ln">${l.a ?? ''}</span><span class="ln">${l.b ?? ''}</span><span class="op">${esc(l.op)}</span>${esc(l.text) || ' '}</div>`).join('')}</div>`).join('') : `<p class="muted">${t('正文沒有變化')}</p>`}`;
}

function historyDialog(d, history, { diff, from = null } = {}) {
  const tpl = tplOf(d.template);
  const opts = [...(d.draft && canWrite() ? [['draft', t('修訂草稿')]] : []), ...history.versions.map(v => [String(v.version), `v${v.version}`])];
  const canDiff = canWrite() && opts.length > 1;
  const cur = history.versions[0] ? String(history.versions[0].version) : null;
  const to0 = diff ? String(diff) : d.draft && canWrite() ? 'draft' : cur;
  // 版本號不一定連續（接管時從 v3 起算），上一版按歷史列表找
  const prevOf = v => { const i = history.versions.findIndex(x => String(x.version) === String(v)); return i >= 0 && history.versions[i + 1] ? String(history.versions[i + 1].version) : null; };
  const from0 = from ? String(from) : to0 === 'draft' ? cur : prevOf(to0);
  modal(t('歷史與差異 · {id}', { id: d.id }), `<div id="hist-root">${canDiff ? `<div class="inline-form diff-pick">${field(t('從'), select('from', opts, from0 && opts.some(o => o[0] === from0) ? from0 : to0))}${field(t('到'), select('to', opts, to0))}<button type="button" class="button" id="diff-go">${t('比較')}</button></div><div id="diff-out" class="diff-out"></div>` : ''}<h3 class="dialog-h">${t('時間線')}</h3>${timelineHtml(d, history)}${history.events.length >= 100 ? `<p class="muted">${t('只顯示最近 100 個提交；更早的請在 Git 中查看。')}</p>` : ''}</div>`);
  const show = async () => {
    const out = $('#diff-out');
    if (!out) return;
    const from = $('#dialog-content [name=from]').value;
    const to = $('#dialog-content [name=to]').value;
    if (from === to) { out.innerHTML = `<p class="notice">${esc(to !== 'draft' && !prevOf(to) ? t('v{v} 是第一個發布的版本，沒有更早的版本可比較。', { v: to }) : t('請選擇兩個不同的版本。'))}</p>`; return; }
    out.innerHTML = `<p class="muted">${t('載入中…')}</p>`;
    try { out.innerHTML = diffHtml(await get(`/api/v1/docs/${enc(d.id)}/diff?${qs({ from, to })}`), tpl); } catch (err) { out.innerHTML = `<p class="notice warn">${esc(err.message)}</p>`; }
  };
  $('#diff-go')?.addEventListener('click', show);
  $('#hist-root').addEventListener('click', e => {
    const b = e.target.closest('[data-diff-to]');
    if (!b || !$('#diff-out')) return;
    $('#dialog-content [name=to]').value = b.dataset.diffTo;
    $('#dialog-content [name=from]').value = prevOf(b.dataset.diffTo) || b.dataset.diffTo;
    show();
    $('#diff-out').scrollIntoView({ block: 'start' });
  });
  if (canDiff && (diff || to0)) show();
}

async function publishDialog(d, { confirmGitEdit = false, onDone = null } = {}) {
  const usecase = isUsecaseTpl(tplOf(d.template)) && !confirmGitEdit;
  // 用例：預演一次發布，拿到「包含本用例的用例」發布後會怎樣；體檢不通過時預演失敗，不顯示這一段
  const dryOf = major => post(`/api/v1/docs/${enc(d.id)}/publish`, { dryRun: true, major }).then(r => r.data).catch(() => null);
  const [draft, impact, settle, dry0] = await Promise.all([confirmGitEdit || !d.draft ? null : get(`/api/v1/docs/${enc(d.id)}?draft=1`), get(`/api/v1/docs/${enc(d.id)}/impact`), usecase ? loadSettle(d.id) : [], usecase ? dryOf(false) : null]);
  const ucDoc = draft || d;
  const problems = draft?.problems || (d.side === 'draft' ? d.problems || [] : []);
  const errors = problems.filter(x => x.level === 'error');
  const first = !d.version;
  const next = confirmGitEdit ? Number(d.version) + 1 : d.nextVersion;
  const groups = new Map();
  for (const x of impact.items) {
    const k = x.subject ? `${x.subject.name} ${x.subject.id}` : '—';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  const SECTION_CHANGE = { modified: tk('已修改'), removed: tk('已刪除'), added: tk('新增'), unchanged: tk('未改動'), missing: tk('章節已不存在') };
  const secChip = x => (x.section ? ` <span class="badge ${x.sectionChange === 'unchanged' ? '' : 'amber'}" title="${esc(x.sourceRef || '')}">${esc(`§${x.section}`)} · ${esc(t(SECTION_CHANGE[x.sectionChange] || SECTION_CHANGE.missing))}</span>` : '');
  const preselect = impact.sectionAware && impact.items.some(x => x.section);
  const impactHtml = impact.items.length ? `<div class="impact-head"><span>${esc(t('以本文檔為依據的知識（{n}）', { n: impact.items.length }))} · ${esc(t('已勾選'))} <b id="pub-count">0</b></span> <button type="button" class="text-btn" data-all="1">${t('全選')}</button>${preselect ? ` <button type="button" class="text-btn" data-all="s">${t('只選受影響的')}</button>` : ''} <button type="button" class="text-btn" data-all="0">${t('全不選')}</button></div>${preselect ? `<p class="muted small">${esc(t('改動的章節：{list}。知識的 sourceRef 指向沒改的章節時不預選；沒有 sourceRef 的一律預選。', { list: impact.changedSections.map(x => `§${x.heading}（${t(SECTION_CHANGE[x.change])}）`).join(t('、')) || t('無') }))}</p>` : ''}${[...groups].map(([k, list]) => `<div class="impact-group"><h4>${esc(k)}</h4>${list.map(x => `<label class="impact-pick"><input type="checkbox" name="affect" value="${esc(x.id)}" data-suggested="${x.suggested === false ? '0' : '1'}"><span class="mono">${esc(x.id)}</span><span class="grow">${esc(impactDesc(x))}${secChip(x)}</span>${level(x.level)}</label>`).join('')}</div>`).join('')}` : '';
  const editors = new Set([...(draft?.draft?.editors || d.draft?.editors || []).map(x => x?.id), d.draft?.updatedBy?.id, d.draft?.submittedBy?.id, first ? draft?.createdBy?.id || d.createdBy?.id : null].filter(Boolean));
  const fourEyes = d.templateInfo?.requireOtherApprover && !confirmGitEdit ? `<p class="notice ${editors.has(me()?.id) ? 'warn' : ''}">${esc(editors.has(me()?.id) ? t('模板「{name}」要求四眼審閱：這一版有你參與編寫，需要另一位負責人發布。', { name: d.templateInfo.label || d.templateInfo.name }) : t('模板「{name}」要求四眼審閱：發布人不能是這一版的作者。', { name: d.templateInfo.label || d.templateInfo.name }))}</p>` : '';
  const bindHtml = impact.bindable.length ? `<h3 class="dialog-h">${t('關聯了、但還沒有以本文檔為依據的主體')}</h3>${impact.bindable.map(s => `<label class="check"><input type="checkbox" name="bind" value="${esc(s.id)}"> ${esc(t('為「{name} {id}」建立綁定（L1，之後由負責人確認或校驗到 L0）', { name: s.name, id: s.id }))}</label>`).join('')}` : '';
  modal(t('審閱並發布 {id} v{v}', { id: d.id, v: next }), `<div id="pub-root">
    <div id="pub-qa"></div>
    ${fourEyes}
    <div class="lint-line">${errors.length ? pill(t('體檢未通過'), 'red') : pill(t('體檢通過'), 'green')} <span class="muted">${esc(t('{e} 個錯誤 · {w} 個提醒', { e: errors.length, w: problems.length - errors.length }))}</span></div>
    ${problems.length ? `<ul class="lint-list compact">${problems.slice(0, 8).map(p => problemLi(p)).join('')}</ul>` : ''}
    ${confirmGitEdit ? '' : attachmentPlanHtml(draft?.attachments || (d.side === 'draft' ? d.attachments : null) || [])}
    ${!first && !confirmGitEdit ? `<details class="pub-diff" id="pub-diff"><summary>${t('查看本次差異')}</summary><div id="pub-diff-body"><p class="muted">${t('載入中…')}</p></div></details>` : ''}
    ${first ? `<p class="notice">${t('首次發布：登記或寫回制度客體，文檔從此可以作為主體的依據和斷言的證據。')}</p>` : `<h3 class="dialog-h">${t('這次修訂屬於')}</h3><div class="radio-cards"><label class="radio-card"><input type="radio" name="major" value="0" checked><span><strong>${t('小修')}</strong><small>${t('錯字、措辭、補示例，不影響含義。依賴它的知識保持不變。')}</small></span></label><label class="radio-card"><input type="radio" name="major" value="1"><span><strong>${t('重大修訂')}</strong><small>${t('改了口徑、規則或步驟。勾選的知識降為 L1 並排入重驗。')}</small></span></label></div>`}
    ${field(t('版本說明'), input('note', '', `maxlength="200" placeholder="${esc(t('這一版改了什麼'))}"`))}
    ${impactHtml}
    ${bindHtml}
    ${settleHtml(settle)}
    ${usecase ? nestingPublishHtml(ucDoc, dry0) : ''}
    <p class="notice warn" id="pub-summary"></p>
    ${d.draft?.status === '待審' && isReviewer(d) && !confirmGitEdit ? `<div class="dialog-inline-actions"><button type="button" class="button" id="pub-reject">${t('退回修改')}</button></div>` : ''}</div>`, {
    label: t('發布 v{v}', { v: next }),
    run: async () => {
      const c = $('#pub-root');
      const body = { major: $('[name=major]:checked', c)?.value === '1', note: $('[name=note]', c).value, affect: $$('[name=affect]:checked', c).map(x => x.value), bindSubjects: $$('[name=bind]:checked', c).map(x => x.value) };
      if (confirmGitEdit) body.confirmGitEdit = true;
      if (usecase) body.settle = settleKeys(c);
      if (usecase && withUsecasesPicked(c).length) body.withUsecases = withUsecasesPicked(c);
      const r = await post(`/api/v1/docs/${enc(d.id)}/publish`, body);
      const x = r.data;
      cache.docList = null;
      const att = (x.attachments || []).filter(a => a.action !== 'link');
      toast([x.first ? t('已發布 {id} v{v}；客體 {obj}', { id: x.id, v: x.version, obj: x.objectId }) : t('已發布 {id} v{v}：{l0} 條 L0 降為 L1，{n} 條排入重驗', { id: x.id, v: x.version, l0: x.demoted, n: x.queued }), att.length ? t('一併發布 {n} 個附件', { n: att.length }) : '', x.withUsecases?.length ? t('一併發布子用例 {list}', { list: x.withUsecases.map(u => `${u.id} v${u.version}`).join(t('、')) }) : '', x.includedBy?.some(u => u.after === 'changed') ? t('{n} 個包含本用例的用例待複核', { n: x.includedBy.filter(u => u.after === 'changed').length }) : '', x.settled?.length ? t('沉澱 {n} 條知識', { n: x.settled.length }) : ''].filter(Boolean).join(t('；')), 6000);
      if (onDone) return onDone(x);
      go(`doc/${x.id}`);
    }
  });
  const c = $('#pub-root');
  // 這份文檔在對外問答裡：已批准的發布後直接用新版本，但重新體檢，有錯誤自動暫停使用（設計 public-qa.md §5）
  qaMembershipHtml(d.id).then(html => { const el = $('#pub-qa'); if (el && html) el.innerHTML = `${html}<p class="muted" style="font-size:12px;margin:4px 0 8px">${esc(t('已批准公開的，發布後直接用新版本，但會重新做對外體檢：出現數字客體、知識 ID、內部網址或屏蔽詞時自動暫停使用，修好再發布後恢復。'))}</p>`; });
  const update = () => {
    const major = $('[name=major]:checked', c)?.value === '1';
    const picked = $$('[name=affect]:checked', c).map(x => x.value);
    const l0 = picked.filter(id => impact.items.find(x => x.id === id)?.level === 'L0').length;
    const binds = $$('[name=bind]:checked', c).length;
    if ($('#pub-count')) $('#pub-count').textContent = picked.length;
    $('#pub-summary').textContent = [
      first ? t('發布後：v{v} 成為第一個已發布版本。', { v: next }) : t('發布後：v{v} 成為當前版本（{kind}）。', { v: next, kind: major ? t('重大修訂') : t('小修') }),
      picked.length ? t('{l0} 條 L0 降為 L1，{n} 條排入重驗（原因：客體已變化）。', { l0, n: picked.length }) : t('依賴它的知識不變。'),
      binds ? t('新建 {n} 個綁定。', { n: binds }) : '',
      usecase && withUsecasesPicked(c).length ? t('一併發布 {n} 個子用例。', { n: withUsecasesPicked(c).length }) : '',
      settleKeys(c).length ? t('沉澱 {n} 條知識（L1）。', { n: settleKeys(c).length }) : '',
      t('一次 Git 提交。')
    ].filter(Boolean).join(' ');
  };
  c.addEventListener('change', e => {
    if (e.target.name === 'major') $$('[name=affect]', c).forEach(x => (x.checked = e.target.value === '1' && x.dataset.suggested !== '0'));
    // 重大修訂和小修對「包含本用例的用例」的影響不同：重新預演，保留已勾選的一併發布
    if (e.target.name === 'major' && usecase && $('#pub-nesting', c)) {
      const keep = withUsecasesPicked(c);
      dryOf(e.target.value === '1').then(dry => {
        const box = $('#pub-nesting', c);
        if (!dry || !box) return;
        box.outerHTML = nestingPublishHtml(ucDoc, dry);
        $$('[name=with-uc]', c).forEach(x => (x.checked = keep.includes(x.value)));
        update();
      });
    }
    update();
  });
  c.addEventListener('click', e => {
    const all = e.target.closest('[data-all]');
    if (all) { $$('[name=affect]', c).forEach(x => (x.checked = all.dataset.all === '1' || (all.dataset.all === 's' && x.dataset.suggested !== '0'))); update(); }
    if (e.target.id === 'pub-reject') rejectDialog(d, { onDone });
  });
  $('#pub-diff')?.addEventListener('toggle', async e => {
    if (!e.target.open || e.target.dataset.loaded) return;
    e.target.dataset.loaded = '1';
    try { $('#pub-diff-body').innerHTML = diffHtml(await get(`/api/v1/docs/${enc(d.id)}/diff`), tplOf(d.template)); } catch (err) { $('#pub-diff-body').innerHTML = `<p class="notice warn">${esc(err.message)}</p>`; }
  });
  update();
}

// ------------------------------------------------------------------ 從文檔提取斷言
const ASSERTION_KEYS = ['定義', '規則', '約束', '屬性'];

/** 提取斷言對話框：items 是建議（可改主體、類型、內容）；勾選的寫入為 L1 斷言，證據是文檔客體，一次提交。 */
async function extractDialog(d, items, { title, note } = {}) {
  await loadLookups();
  const opts = await ctx.subjectOptions();
  const row = (x, i) => `<div class="extract-row" data-i="${i}">
    <label class="check"><input type="checkbox" name="pick" ${x.exists ? '' : 'checked'}> <span class="muted small">${x.heading ? esc(`§${x.heading}`) : esc(t('（文首）'))}${x.exists ? ` · ${esc(t('已有相同內容的斷言'))}` : ''}</span></label>
    <div class="extract-grid">
      <input name="subject" list="subject-options" value="${esc(x.subjectId ? `${x.subjectId} ${x.subjectName || nameOf(x.subjectId) || ''}`.trim() : '')}" placeholder="${esc(t('主體（名稱或 ID）'))}" aria-label="${esc(t('主體'))}">
      ${select('type', ASSERTION_KEYS.map(k => [k, tv(k)]), x.type || '屬性', `aria-label="${esc(t('類型'))}"`)}
    </div>
    <textarea name="content" rows="2" maxlength="500" aria-label="${esc(t('內容'))}">${esc(x.content)}</textarea>
  </div>`;
  modal(title || t('提取為斷言 · {id}', { id: d.id }), `${opts}<p class="notice">${esc(note || t('勾選的內容寫入為斷言：證據是本文檔的客體 {obj}，sourceRef 寫「{id}§章節 v{v}」。寫入後是 L1（未經驗證），要到 L0 仍需校驗或負責人確認。', { obj: d.objectId || '—', id: d.id, v: d.version }))}</p>
    ${items.length ? `<div class="extract-list" id="extract-list">${items.map(row).join('')}</div>` : `<p class="muted">${t('沒有找到可提取的陳述。可以在正文中選中一段文字，點「提取為斷言」。')}</p>`}`, items.length ? {
    label: t('寫入斷言'),
    run: async () => {
      const picked = $$('#extract-list .extract-row').filter(r => $('[name=pick]', r).checked).map(r => {
        const x = items[Number(r.dataset.i)];
        return { subjectId: parseId($('[name=subject]', r).value), type: $('[name=type]', r).value, content: $('[name=content]', r).value.trim(), anchor: x.anchor || undefined };
      });
      if (!picked.length) throw new Error(t('沒有勾選要寫入的內容'));
      const bad = picked.findIndex(x => !x.subjectId || !x.content);
      if (bad >= 0) throw new Error(t('第 {n} 條缺少主體或內容', { n: bad + 1 }));
      const r = await post(`/api/v1/docs/${enc(d.id)}/extract`, { items: picked });
      toast(t('已寫入 {n} 條斷言（L1）{skip}', { n: r.data.created.length, skip: r.data.skipped.length ? t('，跳過 {n} 條重複', { n: r.data.skipped.length }) : '' }), 6000);
      go(`doc/${d.id}`);
    }
  } : null);
}

/** 按章節建議斷言：規則或模型從已發布的正文中找出陳述，猜主體和類型；在對話框中改好再寫入。 */
async function suggestDialog(d, { anchor } = {}) {
  toast(t('正在分析正文…'));
  const r = (await post(`/api/v1/docs/${enc(d.id)}/extract-suggestions`, { anchor, compose: 'auto' })).data;
  const how = r.composer?.type === 'openrouter' ? `OpenRouter · ${r.composer.model}` : t('按句式規則');
  return extractDialog(d, r.items, { title: t('建議斷言 · {id}（{n} 條）', { id: d.id, n: r.items.length }), note: t('以下是從 v{v} 正文中找出的陳述（{how}），請逐條核對主體、類型和內容；默認不勾選已經有的。寫入後是 L1，證據是文檔客體 {obj}。', { v: r.version, how, obj: r.objectId || '—' }) });
}

/** 正文中選中一段文字：浮出「提取為斷言」。 */
function bindSelectionExtract(d) {
  const prose = $('#doc-prose');
  if (!prose) return;
  let pop = null;
  const hide = () => { pop?.remove(); pop = null; };
  const sectionOf = node => {
    let anchor = '';
    for (const h of $$('[data-anchor]', prose)) if (h.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) anchor = h.dataset.anchor;
    return anchor;
  };
  prose.addEventListener('mouseup', () => setTimeout(() => {
    const sel = window.getSelection();
    const text = sel && !sel.isCollapsed ? sel.toString().replace(/\s+/g, ' ').trim() : '';
    hide();
    if (!text || text.length < 4 || !prose.contains(sel.anchorNode)) return;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    const anchor = sectionOf(sel.anchorNode);
    pop = document.createElement('button');
    pop.type = 'button';
    pop.className = 'button primary extract-pop';
    pop.textContent = t('提取為斷言');
    pop.style.top = `${window.scrollY + rect.bottom + 6}px`;
    pop.style.left = `${Math.max(8, window.scrollX + rect.left)}px`;
    pop.onmousedown = e => e.preventDefault();
    pop.onclick = async () => {
      hide();
      try {
        const r = (await post(`/api/v1/docs/${enc(d.id)}/extract-suggestions`, { text: text.slice(0, 1000), anchor: anchor || undefined, compose: 'template' })).data;
        await extractDialog(d, r.items.length ? r.items : [{ anchor, heading: '', subjectId: d.subjects?.[0] || null, type: '屬性', content: text.slice(0, 500) }]);
      } catch (err) { showError(err); }
    };
    document.body.appendChild(pop);
  }, 0));
  document.addEventListener('mousedown', e => { if (pop && e.target !== pop) hide(); }, { once: false });
  window.addEventListener('hashchange', hide, { once: true });
}

function rejectDialog(d, { onDone = null } = {}) {
  modal(t('退回修改 · {id}', { id: d.id }), `<p class="notice">${t('退回後草稿回到「草稿」狀態，作者在文檔頁和編輯器裡看到你的意見。')}</p>${field(t('意見'), textarea('note', '', 'required'))}`, {
    label: t('退回'),
    run: async () => { await post(`/api/v1/docs/${enc(d.id)}/reject`, formData($('#dialog-content'))); toast(t('已退回')); if (onDone) return onDone({ id: d.id, rejected: true }); go(`doc/${d.id}`); }
  });
}

async function obsoleteDialog(d) {
  const [impact] = await Promise.all([get(`/api/v1/docs/${enc(d.id)}/impact`), loadDocList(true)]);
  const bindings = impact.items.filter(x => x.kind === 'binding').length;
  const others = impact.items.length - bindings;
  const candidates = [...cache.docList.values()].filter(x => x.id !== d.id && x.status === '已發布');
  modal(t('廢止 {id}', { id: d.id }), `<p class="notice warn">${esc(t('廢止後文檔仍可閱讀，但不能再修訂。它的客體 {obj} 下線：{b} 個綁定轉為 E1，{n} 條以它為證據的知識降為 L1 並排入重驗。', { obj: d.objectId || '—', b: bindings, n: others }))}</p>
    ${d.usecase?.includedBy?.length ? `<p class="notice warn">${esc(t('有 {n} 個用例包含本用例：{list}。廢止後它們的包含步驟失效（體檢報錯），要逐個修訂；填了替代文檔時，體檢會提示換成替代者。', { n: d.usecase.includedBy.length, list: d.usecase.includedBy.map(x => `${x.id}《${x.title || ''}》`).join(t('、')) }))}</p>` : ''}
    ${field(t('廢止原因'), textarea('reason', '', 'required'))}
    ${field(t('替代文檔（選填）'), select('replacedBy', [['', '—'], ...candidates.map(x => [x.id, `${x.id} ${x.title}`])], '', 'id="obs-replace"'))}
    <label class="check" id="obs-migrate-row" hidden><input type="checkbox" name="migrate" checked> ${esc(t('把依據遷移到替代文檔：為 {b} 個綁定了本文檔的主體綁定替代文檔的客體（L1，等待確認或校驗）', { b: bindings }))}</label>`, {
    label: t('確認廢止'),
    run: async () => {
      const f = formData($('#dialog-content'));
      const r = await post(`/api/v1/docs/${enc(d.id)}/obsolete`, { reason: f.reason, replacedBy: f.replacedBy || undefined, migrate: !!f.replacedBy && f.migrate });
      toast(t('{id} 已廢止；{b} 個綁定轉為 E1，{n} 條知識降為 L1', { id: d.id, b: r.data.affected?.bindings?.length || 0, n: r.data.affected?.demoted?.length || 0 }) + (r.data.migrated?.length ? t('；{n} 個主體改為以 {id} 為依據', { n: r.data.migrated.length, id: r.data.replacedBy }) : ''), 6000);
      cache.docList = null;
      go(`doc/${d.id}`);
    }
  });
  $('#obs-replace').onchange = e => ($('#obs-migrate-row').hidden = !e.target.value || !bindings);
}

async function organizeDialog(d) {
  await Promise.all([loadFolders(), loadDocList(), loadTags()]);
  const opts = await ctx.subjectOptions();
  const reviewer = isReviewer(d);
  modal(t('標籤與關聯 · {id}', { id: d.id }), `${opts}${tagDatalist()}${objectDatalist()}${docDatalist()}${folderDatalist()}
    <p class="notice">${t('整理即時生效，不改版本號；已發布版本和修訂草稿一起改。')}</p>
    ${boxField(t('標籤'), chipBox('tags', d.tags, 'tag-options'))}
    ${boxField(t('關聯主體'), chipBox('subjects', d.subjects, 'subject-options', { ids: true }))}
    ${boxField(t('涉及的客體'), chipBox('objects', d.objects, 'object-options', { ids: true }))}
    ${boxField(t('相關文檔'), chipBox('related', d.related, 'doc-options', { ids: true }))}
    ${me().kind === 'human' ? field(t('文件夾（改這裡即移動）'), input('folder', d.folder, 'list="folder-options"')) : ''}
    ${reviewer ? `<div class="field-pair">${field(t('負責人'), input('owner', d.owner || ''))}${field(t('審閱人（金鑰 ID，逗號分隔）'), input('ownerIds', (d.ownerIds || []).join(', ')))}</div>` : ''}`, {
    label: t('保存'),
    run: async () => {
      const c = $('#dialog-content');
      const body = {};
      for (const k of ['tags', 'subjects', 'objects', 'related']) { const v = chipValues(c, k); if (JSON.stringify(v) !== JSON.stringify(d[k] || [])) body[k] = v; }
      const folder = $('[name=folder]', c)?.value.trim();
      if (folder && folder !== d.folder) body.folder = folder;
      if (reviewer) {
        const owner = $('[name=owner]', c).value.trim();
        if (owner !== (d.owner || '')) body.owner = owner;
        const ids = splitList($('[name=ownerIds]', c).value);
        if (JSON.stringify(ids) !== JSON.stringify(d.ownerIds || [])) body.ownerIds = ids;
      }
      if (!Object.keys(body).length) return;
      await patch(`/api/v1/docs/${enc(d.id)}`, body);
      toast(t('已保存'));
      go(`doc/${d.id}`);
    }
  });
}

async function printDoc(d, source, charts) {
  const w = window.open('', '_blank');
  if (!w) return toast(t('瀏覽器攔截了新視窗，請允許彈出視窗後重試'));
  const html = await printableCharts(source, charts); // 先開視窗再等數據：不在點擊當下開會被瀏覽器攔截
  const meta = [d.id, tplLabel(d.template), d.version ? `v${d.version}` : tv(d.status), d.change?.publishedAt ? day(d.change.publishedAt) : null, d.owner].filter(Boolean).join(' · ');
  const css = 'body{font:14px/1.75 system-ui,sans-serif;color:#24334a;max-width:760px;margin:32px auto;padding:0 16px;overflow-wrap:break-word}h1{font-size:22px;margin:0 0 4px}header p{margin:0;color:#64758b}.summary{margin-top:8px;color:#24334a;white-space:pre-line}h2{font-size:17px;margin:22px 0 8px}h3{font-size:15px}table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #d7dee8;padding:5px 8px;text-align:left}pre{background:#f6f8fb;padding:10px;white-space:pre-wrap}.ref{color:inherit;text-decoration:none;border-bottom:1px dotted #8aa}.ref-id{font:11px ui-monospace,monospace;color:#64758b;margin-right:3px}.ref-level{font-size:10px;margin-left:3px;color:#248569}.ref-e1{text-decoration:line-through}.file-dl,.file-card-actions,.file-card-preview{display:none}.file-ref-name,.file-card a{color:inherit;text-decoration:none}.file-badge{font:700 9px ui-monospace,monospace;border:1px solid #8aa;border-radius:3px;padding:0 3px;margin-right:4px}.file-ver{font-size:11px;color:#64758b;margin-left:4px}.file-card{border:1px solid #d7dee8;border-radius:6px;padding:8px 10px;margin:8px 0}.file-card-meta{font-size:12px;color:#64758b}img{max-width:100%}footer{margin-top:32px;font-size:11px;color:#8896a8;border-top:1px solid #e3e8ef;padding-top:8px}.anchor-link{display:none}'
    // 用例：時序圖和全部步驟的詳情
    + '.uc-flow{border:1px solid #d7dee8;border-radius:6px;padding:8px 12px;margin:10px 0}.uc-flow i{display:none}.uc-flow small{color:#64758b;margin-right:8px}.uc-brief>div{margin:4px 0}figure{margin:12px 0;break-inside:auto}figure svg{max-width:100%;height:auto}.ucv ol{list-style:none;margin:0;padding:0}.ucv ol.in,.ucv .br{margin-left:22px;border-left:1px dashed #b9c5d4;padding-left:10px}.ucv .row{padding:4px 0;border-top:1px solid #eef1f5}.ucv .line{display:flex;gap:8px}.ucv .no{font-weight:700}.ucv .sy{font-weight:600;min-width:90px}.ucv .sy small{display:block;font:10px ui-monospace,monospace;color:#64758b}.ucv .chev,.ucv .rq>header{display:none}.ucv .then{margin-left:8px;color:#64758b}.ucv .det{margin-left:22px;font-size:12px}.uc-row{display:flex;gap:8px}.uc-k{color:#64758b;min-width:36px}.ucv-mark{border:1px dashed #8aa;border-radius:3px;padding:0 4px;font-size:11px;margin-left:4px}.uc-code-icon,.uc-code-find{display:none}.uc-code-repo:after{content:" · "}.uc-code-obj:before{content:" "}.uc-v>*+*{margin-left:6px}'
    + CHART_PRINT_CSS;
  w.document.open();
  w.document.write(`<!doctype html><html lang="${esc(document.documentElement.lang || 'zh-Hant')}"><head><meta charset="utf-8"><title>${esc(d.title)}</title><style>${css}</style></head><body><header><h1>${esc(d.title)}</h1><p>${esc(meta)}</p>${d.summary && !d.usecase ? `<p class="summary">${esc(d.summary)}</p>` : ''}</header>${html}<footer>${esc(t('打印於 {time} · 以知識倉庫中的版本為準', { time: fmtTime(new Date().toISOString()) }))}</footer></body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

async function downloadMd(d, { version, draft } = {}) {
  const res = await fetch(`/api/v1/docs/${enc(d.id)}?${qs({ format: 'md', version, draft: draft ? '1' : '' })}`, { credentials: 'same-origin', headers: { 'accept-language': locale() } });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
  download(`${d.id}-${d.title.replace(/[\\/:*?"<>|]+/g, '-')}${version ? `-v${version}` : ''}.md`, await res.text(), 'text/markdown;charset=utf-8');
}

// 用例頁的風格：舊用例預設原版，其他預設新版；讀者自己選的記在個人偏好裡，只影響自己（usecase-style.js）
const usecaseStyle = (d, way = null) => styleOf(d, { chosen: prefsNow().prefs?.usecaseStyle, way });
const styleSwitch = cur => `<div class="segmented" id="uc-style" role="group" aria-label="${esc(t('顯示風格'))}" title="${esc(t('只改你自己看到的，每篇用例各自記住；不影響其他人，也不改文檔'))}">${[['classic', t('原版')], ['new', t('新版')]].map(([k, l]) => `<button type="button" data-uc-style="${k}" class="${k === cur ? 'active' : ''}" aria-pressed="${k === cur}">${esc(l)}</button>`).join('')}</div>`;
/** 選了一種風格：記住，重新打開這一頁。選的就是預設時不記，以後預設變了跟著變。地址只留版本、草稿和顯示方式：走法只屬於新版。 */
async function chooseStyle(d, style) {
  await savePrefs({ usecaseStyle: { [d.id]: style === defaultStyle(d) ? null : style } });
  const q = new URLSearchParams([...hashParams()].filter(([k]) => ['version', 'draft', 'view'].includes(k)));
  go(`doc/${d.id}${String(q) ? `?${q}` : ''}`);
}

async function pageDoc({ param }) {
  const [id, ...rest] = String(param || '').split('?')[0].split('/');
  const anchor = rest.length ? rest.join('/') : null;
  const p = hashParams();
  const version = p.get('version') || '';
  const draftMode = p.get('draft') === '1';
  const [d] = await Promise.all([get(`/api/v1/docs/${enc(id)}?${qs({ version, draft: draftMode ? '1' : '' })}`), loadTemplates(), loadTags(), loadLookups()]);
  const history = await get(`/api/v1/docs/${enc(id)}/history`).catch(() => ({ events: [], versions: [] }));
  const tpl = tplOf(d.template);
  const historical = !!d.historical?.hash;
  const published = !!d.version && !draftMode;
  const firstVersion = history.versions.length ? Math.min(...history.versions.map(v => Number(v.version))) : null;
  const kind = d.change ? (Number(d.version) === firstVersion ? t('首次發布') : d.change.major ? t('重大修訂') : t('小修')) : null;
  const metaLine = [d.id, tpl?.label || d.template, draftMode ? t('修訂草稿') : d.version ? `v${d.version}` : tv(d.status), d.change?.publishedAt && !draftMode ? t('{who} 於 {date} 發布（{kind}）', { who: who(d.change.publishedBy), date: day(d.change.publishedAt), kind }) : null, !draftMode && d.change?.method === 'delegated' ? t('授權發布（{scope}）', { scope: d.change.scope || 'docs:publish' }) : !draftMode && d.change?.via === 'api' ? t('經 API') : null].filter(Boolean).join(' · ');
  setHeading(d.title, metaLine, [t('文檔庫'), t('文檔'), ...d.folder.split('/')].join(' › '));
  document.title = `${d.title} · ${ctx.title}`;
  const obsolete = d.status === '已廢止';
  const immutableNow = tpl?.immutable && d.version;
  const generated = !!d.generated;
  const editable = canWrite() && !obsolete && !historical && !generated && !(immutableNow && !d.draft);
  const extractable = canWrite() && published && !historical && !obsolete && !generated && d.object && d.object.status !== '下線';
  const editLabel = !d.version ? t('編輯草稿') : d.draft ? t('繼續修訂') : t('修訂');
  const more = [];
  if (generated && canWrite() && !obsolete && !historical) more.push(`<button type="button" data-act="regenerate">${t('重新生成')}</button>`);
  if (extractable) more.push(`<button type="button" data-act="suggest">${t('建議斷言')}</button>`);
  if (canWrite() && !obsolete && !generated) more.push(`<button type="button" data-act="copy">${t('複製為新文檔')}</button>`);
  if (d.draft && canWrite()) more.push(`<button type="button" data-act="discard">${d.version ? t('丟棄修訂') : t('刪除草稿')}</button>`);
  if (d.version && !obsolete && isReviewer(d)) more.push(`<button type="button" data-act="obsolete" class="danger-text">${t('廢止')}</button>`);
  if (me()?.isAdmin) more.push(`<button type="button" data-act="remove" class="danger-text">${t('刪除（管理員）')}</button>`);
  const usecase = !!d.usecase;
  const style = usecase ? usecaseStyle(d, p.get('way')) : null;
  const classic = style === 'classic';
  const modern = style === 'new';
  setActions(`<div class="actions" id="doc-actions">${usecase ? styleSwitch(style) : ''}${modern ? `${d.usecase.stats.guess ? `<span class="uc-mark guess">${esc(t('〈推測 {n}〉', { n: d.usecase.stats.guess }))}</span>` : ''}${d.usecase.stats.untraced ? `<span class="uc-mark untraced">${esc(t('〈未追蹤 {n}〉', { n: d.usecase.stats.untraced }))}</span>` : ''}<button class="button" id="doc-side-toggle" aria-expanded="${String(local.get('usecase.side') ?? window.innerWidth >= 1680)}" title="${esc(t('可信度、用例層級、經過的主體、附件、版本和文檔資訊'))}">${t('資訊欄')}</button>` : ''}<button class="button" id="doc-history">${t('歷史與差異')}</button>${usecase ? `<button class="button" data-act="uc-card">${t('用例卡（智能體）')}</button>` : ''}${d.git?.url ? `<a class="button" href="${esc(d.git.url)}" target="_blank" rel="noopener noreferrer">${t('在 Git 中查看')}</a>` : `<button class="button" id="doc-git">${t('在 Git 中查看')}</button>`}<details class="menu"><summary class="button">${t('導出')}</summary><div class="menu-list"><button type="button" data-act="md">${t('下載 Markdown')}</button><button type="button" data-act="print">${t('打印 / 存為 PDF')}</button></div></details>${more.length ? `<details class="menu"><summary class="button">${t('更多')}</summary><div class="menu-list">${more.join('')}</div></details>` : ''}${editable ? `<a class="button primary" href="#doc-edit/${esc(d.id)}">${esc(editLabel)}</a>` : ''}</div>`);

  // ---- 審閱隊列（從文檔庫列表打開時）：第 i / n 篇、上一篇、下一篇；發布或退回後接著看下一篇
  const queue = session.get('docs.queue');
  const qpos = queue ? queuePosition(queue.ids, d.id) : null;
  const backHref = () => { const [h, q0 = ''] = String(queue.from || '#docs').split('?'); const q = new URLSearchParams(q0); q.set('sel', d.id); return `${h}?${q}`; };
  const queueBar = qpos ? `<div class="doc-queue" id="doc-queue"><a href="${esc(backHref())}">← ${esc(queue.label)}</a><span class="muted">${esc(t('第 {i} / {n} 篇', { i: qpos.index + 1, n: qpos.total }))}</span>${qpos.prev ? `<a href="#doc/${esc(qpos.prev)}" title="${esc(nameOf(qpos.prev) || qpos.prev)}">‹ ${t('上一篇')}</a>` : `<span class="muted">‹ ${t('上一篇')}</span>`}${qpos.next ? `<a href="#doc/${esc(qpos.next)}" title="${esc(nameOf(qpos.next) || qpos.next)}">${t('下一篇')} ›</a>` : `<span class="muted">${t('已是最後一篇')}</span>`}<small class="muted">${kbd('[')} ${kbd(']')}</small><button type="button" class="text-btn muted" id="doc-queue-off" aria-label="${esc(t('關閉'))}" title="${esc(t('不再顯示這個隊列'))}">×</button></div>` : '';
  const moveOn = x => (qpos?.next ? go(`doc/${qpos.next}`) : go(`doc/${x.id}`));
  if (qpos) {
    setPageKeys([
      { keys: '[', desc: t('隊列裡的上一篇'), when: () => !!qpos.prev, run: () => go(`doc/${qpos.prev}`) },
      { keys: ']', desc: t('隊列裡的下一篇'), when: () => !!qpos.next, run: () => go(`doc/${qpos.next}`) }
    ]);
  }

  // ---- 提示條
  const notes = [];
  if (historical) notes.push(`<div class="notice">${esc(t('你在看歷史版本 v{v}；當前版本是 v{cur}。', { v: d.version, cur: d.nextVersion - 1 }))}${usecase ? ` ${esc(t('步驟、分支和規則按 v{v} 的正文；子用例展開的內容和「用例層級」是當前狀態。', { v: d.version }))}` : ''} <a href="#doc/${esc(d.id)}">${t('回到當前版本')}</a> · <a href="#doc/${esc(d.id)}?diff=${esc(d.nextVersion - 1)}">${t('看之後的改動')}</a></div>`);
  if (obsolete) notes.push(`<div class="notice warn">${esc(t('已廢止（{date}）：{reason}', { date: day(d.obsoleteAt), reason: d.obsoleteReason || '—' }))}${d.replacedBy ? ` ${t('替代文檔：')}${refChip(d.replacedBy)}` : ''}${d.replacedBy && isReviewer(d) && !historical ? ` · <button type="button" class="text-btn" data-act="migrate">${t('把依據遷移到替代文檔')}</button>` : ''}</div>`);
  if (generated && !historical) {
    const g = d.generated;
    const target = g.kind === 'domain' ? esc(t('領域 {code}', { code: g.target })) : refChip(g.target);
    const state = g.missing ? t('生成來源已不存在。') : g.stale ? t('知識在 {date} 之後有變化，手冊已落後。', { date: day(g.at) }) : t('與當前知識一致（{date} 生成）。', { date: day(g.at) });
    notes.push(`<div class="notice${g.stale || g.missing ? ' warn' : ''}">${esc(t('由知識生成的手冊，正文只讀，不作為知識的證據。'))} ${target} · ${esc(state)}${canWrite() && !obsolete && !g.missing ? ` <button type="button" class="text-btn" data-act="regenerate">${t('重新生成')}</button>` : ''}</div>`);
  }
  const aiDraft = d.side === 'draft' ? d.aiDraft || d.draft?.aiDraft : d.draft?.aiDraft;
  if (aiDraft && canWrite() && (draftMode || !d.version)) notes.push(`<div class="notice">${esc(t('AI 起草（{how}，{date}）：內容取自 {subjects} 的 L0、L1 知識。發布前請逐條核對引用，刪掉不需要的內容。', { how: aiDraft.composer === 'openrouter' ? `OpenRouter · ${aiDraft.model || ''}` : t('按模板填入'), date: day(aiDraft.at), subjects: (aiDraft.subjects || []).map(id => nameOf(id) || id).join(t('、')) }))}${aiDraft.instruction ? `<br><span class="muted">${esc(t('起草要求：{text}', { text: aiDraft.instruction }))}</span>` : ''}</div>`);
  if (draftMode) notes.push(`<div class="notice">${t('你在看修訂草稿，尚未發布；讀者看到的仍是已發布版本。')} <a href="#doc/${esc(d.id)}">${t('看已發布版本')}</a></div>`);
  if (d.draft && d.version && !draftMode && !historical && canWrite()) {
    const text = d.draft.status === '待審' ? t('有一份修訂待審閱：v{v} 草稿由 {who} 於 {time} 提交。', { v: d.nextVersion, who: who(d.draft.submittedBy || d.draft.updatedBy), time: fmtTime(d.draft.submittedAt || d.draft.updatedAt) }) : t('有一份修訂正在進行：v{v} 草稿由 {who} 最後修改於 {time}。', { v: d.nextVersion, who: who(d.draft.updatedBy), time: fmtTime(d.draft.updatedAt) });
    notes.push(`<div class="notice warn">${esc(text)} <a href="#doc/${esc(d.id)}?draft=1">${t('查看修訂')}</a> · <button type="button" class="text-btn" data-act="diff-draft">${t('查看差異')}</button>${canPublish(d) ? ` · <button type="button" class="text-btn" data-act="publish">${d.draft.status === '待審' ? t('審閱並發布') : t('發布')}</button>` : ''}</div>`);
  }
  if (d.draft?.reviewNote && canWrite()) notes.push(`<div class="notice warn">${esc(t('被 {who} 退回（{time}）：{note}', { who: who(d.draft.reviewNote.by), time: fmtTime(d.draft.reviewNote.at), note: d.draft.reviewNote.note }))}</div>`);
  if (!d.version && canWrite()) {
    const problems = d.problems || [];
    const errors = problems.filter(x => x.level === 'error').length;
    const can = canPublish(d);
    notes.push(`<div class="notice${errors ? ' warn' : ''}">${esc(d.status === '待審' ? t('草稿待審閱，從未發布。') : t('草稿，從未發布。'))} ${esc(t('體檢：{e} 個錯誤、{w} 個提醒。', { e: errors, w: problems.length - errors }))}${d.status === '草稿' && !can ? ` <button type="button" class="text-btn" data-act="submit">${t('提交審閱')}</button>` : ''}${can ? ` <button type="button" class="text-btn" data-act="publish">${t('發布')}</button>` : ''}${problems.length ? `<ul class="lint-list compact">${problems.slice(0, 6).map(x => problemLi(x)).join('')}</ul>` : ''}</div>`);
  }
  if (usecase && !historical && !obsolete && !draftMode) notes.push(usecaseNotes(d, { canEdit: canWrite() }));
  if (history.editedInGit && published && !historical && isReviewer(d) && !obsolete) notes.push(`<div class="notice warn">${t('已發布的檔案在 Git 中被直接修改過，還沒有確認為新版本。')} <button type="button" class="text-btn" data-act="confirm-git">${t('確認為新版本')}</button></div>`);

  // ---- 正文
  const renderMd = md => renderMarkdown(md, { resolveRef: refResolver(d.refs), assetUrl: assetUrlOf(d.id) }).html;
  const html = classic ? classicArticleHtml(d, renderMd) : usecase ? usecaseArticleHtml(d, renderMd) : renderMd(d.body);
  const fieldRows = (tpl?.fields || []).map(f => `<dt>${esc(f.labelText)}</dt><dd>${fieldHtml(f, d.fields?.[f.key])}</dd>`).join('');
  const canReview = published && !obsolete && !historical && d.review && isReviewer(d);
  const chips = list => list.map(x => (x.missing ? refChip(x.id, { state: 'missing' }) : refChip(x.id, { label: x.name || (x.title ? `《${x.title}》` : null), lvl: x.level, state: x.status === '下線' || x.status === '已廢止' ? 'e1' : 'ok' }))).join('') || '<span class="muted">—</span>';
  const canOrganize = canWrite() && !obsolete && !historical;
  // 已經在「父子聯審」裡的聯審文檔，「相關文檔」不重複列
  const reviewIds = new Set((d.ucReviewLinks || []).map(x => x.id));
  const relatedShown = d.relatedInfo.filter(x => !reviewIds.has(x.id));
  const reviewHtml = d.review ? `${reviewCell(d)}${canReview ? ` <button type="button" class="text-btn" data-act="review">${t('確認複審')}</button>` : ''}` : '';
  const ownerRows = `<dt>${t('負責人')}</dt><dd>${esc(d.owner || '—')}</dd>${d.reviewers?.length ? `<dt>${t('審閱人')}</dt><dd>${d.reviewers.map(esc).join(t('、'))}</dd>` : ''}`;
  const placeRows = `<dt>${t('文件夾')}</dt><dd><a href="#docs?folder=${enc(d.folder)}">${esc(d.folder)}</a></dd><dt>${t('檔案')}</dt><dd class="mono small">${esc(d.git?.file || d.path)}</dd>`;
  const organizeBtn = canOrganize ? `<button type="button" class="text-btn" data-act="organize">${t('編輯')}</button>` : '';
  const linksHtml = (subjects, { all = true } = {}) => `<h3>${t('標籤')}</h3><div class="chip-row">${tagsHtml(d.tags) || '<span class="muted">—</span>'}</div>${all || subjects.length ? `<h3>${all ? t('關聯主體') : t('另外關聯的主體')}</h3><div class="chip-col">${chips(subjects)}</div>` : ''}${all || d.objectInfo.length ? `<h3>${t('涉及的客體')}</h3><div class="chip-col">${chips(d.objectInfo)}</div>` : ''}${d.ucReviewLinks?.length ? `<h3>${t('父子聯審')}</h3>${reviewLinksHtml(d.ucReviewLinks)}` : ''}${relatedShown.length ? `<h3>${t('相關文檔')}</h3><div class="chip-col">${chips(relatedShown)}</div>` : ''}${d.object ? `<h3>${t('本文檔的客體')}</h3><div>${idLink(d.object.id)} <small class="muted">${esc(tv('制度'))} · ${esc(tv(d.object.kind) || '')}${d.object.managed ? ` · ${esc(t('由文檔庫管理'))}` : ''}${d.object.status === '下線' ? ` · ${esc(tv('下線'))}` : ''}</small></div>` : ''}`;
  const fieldsPanel = panel(t('欄位'), `<div class="panel-body"><dl class="kv">${fieldRows}${ownerRows}${reviewHtml ? `<dt>${t('下次複審')}</dt><dd>${reviewHtml}</dd>` : ''}${placeRows}</dl></div>`, `<small class="muted">${esc(t('模板：{name}', { name: tpl?.label || d.template }))}</small>`);
  const linksPanel = panel(t('標籤與關聯'), `<div class="panel-body doc-links">${linksHtml(d.subjectInfo)}</div>`, organizeBtn);
  // 用例：參與者、入口、結果已在正文開頭，經過的主體已在上面一欄；這裡只放管理用的資訊，預設收起
  const onPath = usecase ? new Set(d.usecase.paths.flatMap(x => x.steps).flatMap(x => [x.system?.id, x.via?.from?.id, ...[...(x.reads || []), ...(x.writes || []), ...(x.rules || [])].map(y => y.id), ...(x.usecase?.systems || []).map(y => y.id)]).concat(d.fields?.process || []).filter(Boolean)) : null;
  const shownFields = ['actor', 'entry', 'trigger', 'goal', 'result', 'systems', 'process'];
  const infoRows = usecase ? (tpl?.fields || []).filter(f => !shownFields.includes(f.key)).map(f => `<dt>${esc(f.labelText)}</dt><dd>${fieldHtml(f, d.fields?.[f.key])}</dd>`).join('') : '';
  const infoPanel = usecase ? `<section class="panel doc-info"><details><summary>${esc(t('文檔資訊（編號、標籤、文件夾、檔案）'))}</summary><div class="panel-body doc-links"><dl class="kv"><dt>${t('編號')}</dt><dd class="mono">${esc(d.id)}</dd>${infoRows}${ownerRows}${placeRows}<dt>${t('模板')}</dt><dd>${esc(tpl?.label || d.template)}</dd></dl>${linksHtml(d.subjectInfo.filter(x => !onPath.has(x.id)), { all: false })}${organizeBtn}</div></details></section>` : '';
  // 新版用例的正文要寬度：窄於 1680 時右欄預設收起，按「資訊欄」打開；選過的記住。原版的右欄一直都在
  const sideOn = !modern || (local.get('usecase.side') ?? window.innerWidth >= 1680);
  content().innerHTML = `<div id="doc-root"${modern ? ' class="uc-doc"' : ''}>${queueBar}${usecase ? usecaseTrailHtml(d.id) : ''}<div class="doc-notes">${notes.join('')}<div id="qa-membership"></div></div><div class="doc-page${sideOn ? '' : ' side-off'}">
    <article class="panel doc-article"><div class="panel-body prose doc-prose" id="doc-prose">${d.summary && !usecase ? `<p class="doc-summary pre-line">${esc(d.summary)}</p>` : ''}${html || `<p class="muted">${t('正文為空')}</p>`}</div></article>
    <aside class="stack doc-side">
      ${usecase ? trustPanel(d, { reviewHtml: classic && d.review ? reviewCell(d) : reviewHtml }) + hierarchyPanel(d) + pathSubjectsPanel(d) : ''}${modern ? '' : fieldsPanel}
      ${docFilesPanel(d, { historical })}
      ${modern ? '' : linksPanel}
      ${d.object ? panel(t('以本文檔為依據（{n}）', { n: d.impact.total }), `<div class="panel-body" id="impact-body"><p class="muted">${t('載入中…')}</p></div>`, d.impact.total ? `<button type="button" class="text-btn" data-act="impact-all">${t('全部')}</button>` : '') : ''}
      ${panel(t('版本'), `<div class="panel-body">${timelineHtml(d, history, { compact: true })}</div>`, `<button type="button" class="text-btn" data-act="history">${t('比較')}</button>`)}
      ${modern ? infoPanel : ''}
    </aside></div></div>`;

  if (extractable) bindSelectionExtract(d);
  if (canWrite()) qaMembershipHtml(d.id).then(html => { const el = $('#qa-membership'); if (el) el.innerHTML = html; });
  bindFileCards($('#doc-prose'), () => d.refs);
  // 交互圖表（docs/design/interactive-charts.md）：已發布的版本固定讀發布時記下的附件版本，草稿讀發布時會用的版本
  const chartOpts = { docId: d.id, refs: d.refs, files: d.files, draft: !historical && (draftMode || !d.version), historical, cache: chartCache() };
  mountCharts($('#doc-prose'), chartOpts);
  // 父子用例聯審（docs/design/usecase-review.md）：能看草稿的人打開草稿或從未發布的聯審文檔時預設草稿模式
  mountUcReviews($('#doc-prose'), { docId: d.id, canDrafts: canWrite(), draft: canWrite() && !historical && (draftMode || !d.version), scene: p.get('scene') });
  if (usecase) {
    bindUsecaseActions($('#doc-root'), d, { reload: () => go(`doc/${d.id}`) });
    $$('[data-uc-style]').forEach(b => (b.onclick = () => { if (b.dataset.ucStyle !== style) chooseStyle(d, b.dataset.ucStyle).catch(showError); }));
  }
  const viewMode = ['steps', 'sequence'].includes(p.get('view')) ? p.get('view') : undefined;
  if (classic) mountClassicView($('#doc-prose [data-ucc]'), { view: d.usecase, fields: d.fields, id: d.id, mode: viewMode });
  else if (modern) {
    // 走法記在地址裡（?way=s2），可以把這一種走法的鏈接發給別人
    const onWay = key => { const q = hashParams(); q.set('way', key); window.history.replaceState(window.history.state, '', `#doc/${id}?${q}`); };
    // 從子用例返回、重新整理時接著上次讀到的地方；帶章節的鏈接照章節打開
    const side = `${d.version || 0}${draftMode ? 'd' : ''}`;
    mountUsecaseView($('#doc-prose [data-ucv]'), { view: d.usecase, fields: d.fields, id: d.id, title: d.title, way: p.get('way'), mode: viewMode, onWay, note: $('#doc-prose [data-ucv-note]'), keep: true, version: side, resume: anchor ? null : usecaseResume(d.id, side) });
    $('#doc-side-toggle')?.addEventListener('click', e => { const on = $('.doc-page').classList.toggle('side-off') === false; local.set('usecase.side', on); e.currentTarget.setAttribute('aria-expanded', String(on)); });
  }

  // 章節錨點：複製鏈接
  for (const h of $$('#doc-prose [data-anchor]')) h.insertAdjacentHTML('beforeend', ` <button type="button" class="anchor-link" data-anchor-copy="${esc(h.dataset.anchor)}" title="${esc(t('複製本節鏈接'))}" aria-label="${esc(t('複製本節鏈接'))}">#</button>`);
  if (anchor) document.getElementById(`sec-${anchor}`)?.scrollIntoView({ block: 'start' });

  let impactItems = [];
  if (d.object) {
    get(`/api/v1/docs/${enc(d.id)}/impact`).then(r => {
      impactItems = r.items;
      const box = $('#impact-body');
      if (!box) return;
      const lv = d.impact.byLevel;
      box.innerHTML = r.items.length ? `${r.items.slice(0, 6).map(x => `<div class="impact-row"><span class="mono">${idLink(x.id)}</span><span class="grow">${esc(impactDesc(x))}</span>${level(x.level)}</div>`).join('')}<p class="muted small">${esc(r.items.length > 6 ? t('另 {n} 條 · {levels}', { n: r.items.length - 6, levels: Object.entries(lv).map(([k, v]) => `${k} ${v}`).join(' · ') }) : Object.entries(lv).map(([k, v]) => `${k} ${v}`).join(' · '))}</p>` : `<p class="muted">${t('還沒有知識以本文檔為依據。綁定主體或在斷言的證據中選這份文檔的客體後，修訂時就能選擇哪些知識要重驗。')}</p>`;
    }).catch(() => {});
  }

  const act = async name => {
    switch (name) {
      case 'md': return downloadMd(d, { version: historical ? d.version : undefined, draft: draftMode });
      case 'print': return printDoc(d, usecase ? usecasePrintHtml(d, renderMd) : $('#doc-prose').innerHTML, chartOpts);
      case 'copy': return openNewDoc({ template: d.template, folder: d.folder, title: t('{title}（副本）', { title: d.title }).slice(0, 40), tags: d.tags, subjects: d.subjects, fields: d.fields, body: d.body, summary: d.summary });
      case 'discard': return modal(d.version ? t('丟棄修訂 {id}', { id: d.id }) : t('刪除草稿 {id}', { id: d.id }), `<p class="notice warn">${d.version ? t('丟棄後修訂草稿刪除，已發布版本不變。') : t('這份文檔從未發布，刪除後只在 Git 歷史中保留。')}</p>`, { label: t('確認'), run: async () => { const r = await del(`/api/v1/docs/${enc(d.id)}/draft`); local.del(`docs.autosave:${d.id}`); toast(t('已丟棄')); cache.docList = null; if (r.data.deleted) location.hash = 'docs'; else go(`doc/${d.id}`); } });
      case 'obsolete': return obsoleteDialog(d);
      case 'remove': return modal(t('刪除 {id}', { id: d.id }), `<p class="notice warn">${t('刪除會移除檔案（Git 歷史仍保留），客體不再由文檔庫管理。正常情況請用「廢止」。')}</p>`, { label: t('確認刪除'), run: async () => { await del(`/api/v1/docs/${enc(d.id)}`); toast(t('已刪除')); cache.docList = null; location.hash = 'docs'; } });
      case 'publish': return publishDialog(d, qpos ? { onDone: moveOn } : {});
      case 'uc-card': return traceCardDialog(d.id, { draft: draftMode || !d.version });
      case 'regenerate': {
        const r = await post(`/api/v1/docs/${enc(d.id)}/regenerate`);
        toast(r.data.changed ? t('已重新生成 {id} v{v}', { id: d.id, v: r.data.version }) : t('知識沒有變化，手冊不變'));
        return go(`doc/${d.id}`);
      }
      case 'suggest': return suggestDialog(d);
      case 'migrate': {
        const r = await post(`/api/v1/docs/${enc(d.id)}/migrate-basis`);
        toast(t('已為 {n} 個主體綁定替代文檔 {id}（L1，等待確認或校驗）', { n: r.data.migrated.length, id: r.data.replacedBy }), 6000);
        return go(`doc/${d.id}`);
      }
      case 'confirm-git': return publishDialog(d, { confirmGitEdit: true });
      case 'submit': await post(`/api/v1/docs/${enc(d.id)}/submit`); toast(t('已提交審閱')); return go(`doc/${d.id}`);
      case 'diff-draft': return historyDialog(d, history, { diff: 'draft' });
      case 'history': return historyDialog(d, history);
      case 'organize': return organizeDialog(d);
      case 'review': return modal(t('確認複審 · {id}', { id: d.id }), `<p class="notice">${esc(t('確認內容仍然有效；下次複審日期順延 {n} 天。不改版本號。', { n: d.review.everyDays || '' }))}</p>${field(t('說明（選填）'), input('note'))}`, { label: t('確認複審'), run: async () => { await post(`/api/v1/docs/${enc(d.id)}/review`, formData($('#dialog-content'))); toast(t('已確認複審')); go(`doc/${d.id}`); } });
      case 'impact-all': {
        const list = impactItems.length ? impactItems : (await get(`/api/v1/docs/${enc(d.id)}/impact`)).items;
        return modal(t('以本文檔為依據（{n}）', { n: list.length }), table(['ID', t('類型'), t('主體'), t('內容'), t('層級')], list.map(x => `<tr><td>${idLink(x.id)}</td><td>${esc(t(KIND_TEXT[x.kind]))}</td><td>${x.subject ? `${idLink(x.subject.id)} ${esc(x.subject.name)}` : '—'}</td><td class="wrap">${esc(impactDesc(x))}</td><td>${level(x.level)}${x.pending ? ` ${pill(t('待重驗'), 'amber')}` : ''}</td></tr>`)));
      }
      default: return null;
    }
  };
  $('#doc-root').addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    const a = e.target.closest('[data-anchor-copy]');
    if (a) { const url = `${location.origin}${location.pathname}${hrefOfDoc(d.id, a.dataset.anchorCopy)}`; window.history.replaceState(null, '', hrefOfDoc(d.id, a.dataset.anchorCopy)); return copy(url); }
    if (b) act(b.dataset.act).catch(showError);
  });
  $('#doc-actions').addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    b.closest('details')?.removeAttribute('open');
    act(b.dataset.act).catch(showError);
  });
  $('#doc-history').onclick = () => historyDialog(d, history);
  $('#doc-queue-off')?.addEventListener('click', () => { session.set('docs.queue', null); $('#doc-queue')?.remove(); setPageKeys([]); });
  $('#doc-git')?.addEventListener('click', () => {
    modal(t('在 Git 中查看'), `<p class="notice">${t('知識倉庫的遠端不是 GitHub 或 GitLab，或還沒有配置遠端。檔案在倉庫中的路徑：')}</p><div class="copy-row" style="margin-top:10px"><code>${esc(d.git?.file || d.path)}</code><button type="button" class="button" id="copy-path">${t('複製')}</button></div>`);
    $('#copy-path').onclick = () => copy(d.git?.file || d.path);
  });
  if (p.get('diff')) historyDialog(d, history, { diff: p.get('diff'), from: p.get('from') });
  else if (p.get('publish') === '1' && canPublish(d) && d.draft) publishDialog(d).catch(showError);
}

// ------------------------------------------------------------------ 編輯器
let editor = null;

function fieldInput(f, v) {
  const name = `f:${f.key}`;
  const label = `${f.labelText}${f.required ? ' *' : ''}`;
  const arr = isEmpty(v) ? [] : Array.isArray(v) ? v : [v];
  switch (f.type) {
    case 'longtext': return field(label, textarea(name, v ?? '', 'rows="3"'));
    case 'number': return field(label, input(name, v ?? '', 'type="number" step="any"'));
    case 'date': return field(label, input(name, v ?? '', 'type="date"'));
    case 'url': return field(label, input(name, v ?? '', 'type="url" placeholder="https://"'));
    case 'enum': return field(label, select(name, [['', '—'], ...(f.options || []).map(o => [o, f.optionLabels?.[o] || o])], v ?? ''));
    case 'enums': return `<fieldset class="field-set"><legend>${esc(label)}</legend>${(f.options || []).map(o => `<label class="check"><input type="checkbox" name="${esc(name)}" value="${esc(o)}" ${arr.includes(o) ? 'checked' : ''}> ${esc(f.optionLabels?.[o] || o)}</label>`).join('')}</fieldset>`;
    case 'subject': case 'subjects': return boxField(label, chipBox(name, arr, 'subject-options', { ids: true, max: f.type === 'subject' ? 1 : 0 }), f.subjectTypes?.length ? t('主體類型：{types}', { types: f.subjectTypes.map(x => tv(x)).join(t('、')) }) : '');
    case 'object': case 'objects': return boxField(label, chipBox(name, arr, 'object-options', { ids: true, max: f.type === 'object' ? 1 : 0 }));
    case 'doc': return boxField(label, chipBox(name, arr, 'doc-options', { ids: true, max: 1 }));
    default: return field(label, input(name, v ?? ''));
  }
}
function collectFields(root, tpl) {
  const out = {};
  for (const f of tpl?.fields || []) {
    const name = `f:${f.key}`;
    if (['subject', 'object', 'doc'].includes(f.type)) out[f.key] = chipValues(root, name)[0] || null;
    else if (['subjects', 'objects'].includes(f.type)) out[f.key] = chipValues(root, name);
    else if (f.type === 'enums') out[f.key] = $$(`input[name="${CSS.escape(name)}"]:checked`, root).map(x => x.value);
    else {
      const el = $(`[name="${CSS.escape(name)}"]`, root);
      const v = el ? el.value.trim() : '';
      out[f.key] = v === '' ? null : f.type === 'number' ? Number(v) : v;
    }
  }
  return out;
}

async function uploadImage(id, file) {
  const res = await fetch(`/api/v1/docs/${enc(id)}/assets?name=${enc(file.name || 'image')}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': file.type || 'application/octet-stream', 'accept-language': locale() }, body: file });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json);
  return json.data;
}

function insertText(ta, text, { s = ta.selectionStart, e = ta.selectionEnd, select: range } = {}) {
  ta.focus();
  ta.setSelectionRange(s, e);
  let ok = false;
  try { ok = document.execCommand('insertText', false, text); } catch { ok = false; }
  if (!ok) { ta.setRangeText(text, s, e, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
  if (range) ta.setSelectionRange(s + range[0], s + range[1]);
}
function applyTool(ta, kind) {
  const { selectionStart: s, selectionEnd: e, value } = ta;
  const sel = value.slice(s, e);
  const lineStart = value.lastIndexOf('\n', s - 1) + 1;
  const wrap = (a, b, ph) => insertText(ta, a + (sel || ph) + b, { select: sel ? null : [a.length, a.length + ph.length] });
  const prefix = p => {
    const block = value.slice(lineStart, e);
    insertText(ta, block.split('\n').map((l, i) => (typeof p === 'function' ? p(i) : p) + l.replace(/^(#{1,6}\s+|[-*]\s+|\d+\.\s+|>\s?)/, '')).join('\n'), { s: lineStart, e });
  };
  switch (kind) {
    case 'h2': return prefix('## ');
    case 'h3': return prefix('### ');
    case 'bold': return wrap('**', '**', t('粗體文字'));
    case 'italic': return wrap('*', '*', t('斜體文字'));
    case 'ul': return prefix('- ');
    case 'ol': return prefix(i => `${i + 1}. `);
    case 'quote': return prefix('> ');
    case 'code': return !sel || sel.includes('\n') ? wrap('\n```\n', '\n```\n', 'code') : wrap('`', '`', 'code');
    case 'link': return wrap('[', '](https://)', t('鏈接文字'));
    case 'table': return insertText(ta, `${s > 0 && value[s - 1] !== '\n' ? '\n' : ''}\n| ${t('項目')} | ${t('說明')} |\n| --- | --- |\n|  |  |\n`);
    default: return null;
  }
}

function refDialog(onPick) {
  modal(t('插入引用'), `<p class="notice">${t('引用渲染為帶當前層級的標籤；被引用的知識失效時，體檢會提醒。')}</p>${field(t('搜索主體、斷言、客體、文檔、附件'), input('q', '', `id="ref-q" autocomplete="off" placeholder="${esc(t('名稱、ID 或內容'))}"`))}<div id="ref-results" class="ref-results"></div>`);
  let timer;
  const box = $('#ref-results');
  const row = (id, label, extra = '') => `<div class="ref-row"><button type="button" class="ref-pick" data-ref="${esc(id)}"><span class="mono">${esc(id)}</span> ${esc(label)}</button>${extra}</div>`;
  const run = async () => {
    const q = $('#ref-q').value.trim();
    if (!q) { box.innerHTML = ''; return; }
    const [s, a, o, d, f] = await Promise.all([get(`/api/v1/subjects?${qs({ q, limit: 8 })}`), get(`/api/v1/assertions?${qs({ q })}`), get(`/api/v1/objects?${qs({ q })}`), get(`/api/v1/docs?${qs({ q, limit: 8 })}`), get(`/api/v1/files?${qs({ q, limit: 8 })}`)].map(x => x.catch(() => [])));
    if ($('#ref-q')?.value.trim() !== q) return;
    const group = (title, rows) => (rows.length ? `<h4>${esc(title)}</h4>${rows.join('')}` : '');
    box.innerHTML = [
      group(t('主體'), s.slice(0, 8).map(x => row(x.id, `${x.name}${x.level ? ` · ${x.level}` : ''}`))),
      group(t('斷言'), a.slice(0, 8).map(x => row(x.id, `${x.subject?.name || ''}：${x.content}`))),
      group(t('客體'), o.slice(0, 8).map(x => row(x.id, x.name))),
      group(t('文檔'), d.slice(0, 8).map(x => row(x.id, x.title, `<button type="button" class="text-btn" data-sections="${esc(x.id)}">${t('選章節')}</button><div class="ref-sections" data-for="${esc(x.id)}"></div>`))),
      group(t('附件'), f.slice(0, 8).map(x => row(x.id, `${x.name}${x.version ? ` · v${x.version}` : ` · ${t('未發布')}`}`)))
    ].join('') || `<p class="muted">${t('沒有相符項目')}</p>`;
  };
  $('#ref-q').oninput = () => { clearTimeout(timer); timer = setTimeout(() => run().catch(() => {}), 250); };
  box.addEventListener('click', async e => {
    const pick = e.target.closest('[data-ref]');
    if (pick) { closeModal(); return onPick(pick.dataset.ref); }
    const sb = e.target.closest('[data-sections]');
    if (sb) {
      const id = sb.dataset.sections;
      const r = await get(`/api/v1/docs/${enc(id)}/sections`).catch(() => null);
      const target = $(`.ref-sections[data-for="${CSS.escape(id)}"]`, box);
      if (target && r) target.innerHTML = r.sections.filter(x => x.anchor).map(x => `<button type="button" class="chip-btn" data-ref="${esc(id)}#${esc(x.heading)}">§ ${esc(x.heading)}</button>`).join('') || `<span class="muted">${t('沒有章節')}</span>`;
    }
  });
}

async function pageEdit({ param }) {
  const id = String(param || '').split('?')[0].split('/')[0];
  if (!canWrite()) throw new Error(t('編輯文檔需要 contributor 權限'));
  await Promise.all([loadTemplates(), loadTags(), loadLookups(), loadFolders(), loadDocList()]);
  let base = await get(`/api/v1/docs/${enc(id)}`);
  if (base.draft && base.side !== 'draft') base = await get(`/api/v1/docs/${enc(id)}?draft=1`);
  if (base.status === '已廢止') throw new Error(t('{id} 已廢止，不能修改', { id }));
  const hasDraft = base.side === 'draft';
  const published = !!base.version;
  const tpl0 = tplOf(base.template);
  if (published && !hasDraft && tpl0?.immutable) throw new Error(t('模板「{name}」的文檔發布後不能修訂；有誤時請廢止並另發一份', { name: tpl0.label }));
  const key = `docs.autosave:${id}`;
  const state = { id, etag: hasDraft ? base.etag : base.publishedEtag, dirty: false, tpl: tpl0, bodyTouched: false, refs: base.refs || {}, lintTimer: null, previewTimer: null, autosave: null, save: null, stash: null };
  editor = state;
  const mode = local.get('docs.editMode', 'split');
  const subjOpts = await ctx.subjectOptions();
  const canPub = canPublish(base);

  setHeading(published ? t('修訂 {title}', { title: base.title }) : t('編輯草稿 {title}', { title: base.title }), `${base.id} · ${tplLabel(base.template)}${published ? ` · ${t('將發布為 v{v}', { v: base.nextVersion })}` : ''}`, [t('文檔庫'), t('文檔'), ...base.folder.split('/'), t('編輯')].join(' › '));
  document.title = `${t('編輯')} ${base.title} · ${ctx.title}`;
  setActions(`<span id="save-state" class="muted save-state">${hasDraft ? esc(t('草稿保存於 {time}', { time: fmtTime(base.draft?.updatedAt || base.updatedAt) })) : esc(t('尚未保存修訂'))}</span><a class="button" href="#doc/${esc(id)}">${t('返回')}</a>${hasDraft ? `<button class="button" id="ed-discard">${published ? t('丟棄修訂') : t('刪除草稿')}</button>` : ''}<button class="button" id="ed-save" title="Ctrl/⌘ + S">${t('保存草稿')}</button>${canPub ? `<button class="button primary" id="ed-publish">${t('保存並發布…')}</button>` : `<button class="button primary" id="ed-submit">${t('保存並提交審閱')}</button>`}`);

  const form = d => `
    ${panel(t('基本資訊'), `<div class="panel-body editor-meta">
      <div class="field-pair">${field(t('標題'), input('title', d.title, 'required maxlength="40"'))}${field(t('模板'), published ? `<input value="${esc(tplLabel(d.template))}" disabled>` : select('template', tplOptions(), d.template, 'id="ed-template"'))}</div>
      ${field(t('摘要'), textarea('summary', d.summary || '', 'rows="2" maxlength="400"'), t('一兩句話說明這篇文檔講什麼；發布時必填，不超過 200 字'))}
      <div class="field-pair">${field(t('文件夾'), published ? `<input value="${esc(base.folder)}" disabled>` : input('folder', d.folder || base.folder, 'list="folder-options"'))}${field(t('負責人'), input('owner', d.owner || ''))}</div>
      ${boxField(t('標籤'), chipBox('tags', d.tags, 'tag-options'))}
      <div id="ed-fields" class="field-grid">${(state.tpl?.fields || []).map(f => fieldInput(f, d.fields?.[f.key])).join('')}</div>
      <details class="ed-links"><summary>${esc(t('關聯：{s} 個主體、{o} 個客體、{r} 篇相關文檔', { s: d.subjects?.length || 0, o: d.objects?.length || 0, r: d.related?.length || 0 }))}</summary>
        ${boxField(t('關聯主體'), chipBox('subjects', d.subjects, 'subject-options', { ids: true }), t('模板中「關聯」類欄位填的主體會自動加入'))}
        ${boxField(t('涉及的客體'), chipBox('objects', d.objects, 'object-options', { ids: true }))}
        ${boxField(t('相關文檔'), chipBox('related', d.related, 'doc-options', { ids: true }))}
      </details>
    </div>`)}
    ${panel(t('正文'), `<div class="md-toolbar" role="toolbar" aria-label="${esc(t('格式'))}">${TOOLS.map(([k, label, title]) => `<button type="button" class="tool" data-tool="${k}" title="${esc(t(title))}" aria-label="${esc(t(title))}">${esc(label)}</button>`).join('')}${isUsecaseTpl(state.tpl) ? `<span class="tool-sep" aria-hidden="true"></span>${USECASE_TOOLS.map(([k, label, title]) => `<button type="button" class="tool uc-tool" data-tool="${k}" title="${esc(t(title))}">${esc(t(label))}</button>`).join('')}` : ''}<input type="file" id="ed-image" accept="image/png,image/jpeg,image/gif,image/webp" hidden><input type="file" id="ed-csv" accept=".csv,text/csv" multiple hidden></div><div class="md-split mode-${esc(mode)}" id="md-split"><textarea id="md-src" class="md-src" spellcheck="false" aria-label="${esc(t('Markdown 原文'))}">${esc(d.body)}</textarea><div class="md-preview prose doc-prose" id="md-preview" aria-live="off"></div></div>`, `<div class="segmented" role="group" aria-label="${esc(t('顯示方式'))}">${[['edit', t('只看原文')], ['split', t('分欄')], ['preview', t('只看預覽')]].map(([k, l]) => `<button type="button" data-view-mode="${k}" class="${mode === k ? 'active' : ''}">${l}</button>`).join('')}</div>`)}`;

  content().innerHTML = `${subjOpts}${tagDatalist()}${folderDatalist()}${objectDatalist()}${docDatalist()}
    <div id="editor-notes" class="doc-notes"></div>
    <div class="doc-editor" id="doc-editor"><div class="stack" id="ed-main"></div>
    <aside class="stack editor-side">
      ${isUsecaseTpl(state.tpl) ? panel(t('路徑解析'), `<div class="panel-body" id="uc-parse">${parsePanelHtml(null)}</div>`, `<small class="muted">${t('步驟按這裡的解析保存')}</small>`) : ''}
      ${panel(t('體檢'), `<div class="panel-body" id="lint-out"><p class="muted">${t('載入中…')}</p></div>`, '<small id="lint-state" class="muted"></small>')}
      ${panel(t('附件'), `<div class="panel-body" id="file-list"></div><p class="att-foot">${t('CSV，5 MB 以內。拖到正文裡即上傳並插入引用；發布文檔時，未發布的附件和在這裡上傳的新版本一起發布。')}</p>`, `<button type="button" class="text-btn" data-tool="file">${t('上傳')}</button>`)}
      ${panel(t('圖片'), `<div class="panel-body" id="asset-list"><p class="muted">${t('載入中…')}</p></div>`, `<button type="button" class="text-btn" data-tool="image">${t('上傳')}</button>`)}
      ${panel(t('寫作提示'), `<div class="panel-body"><ul class="tips">${TIPS.map(x => `<li>${esc(t(x))}</li>`).join('')}</ul></div>`)}
    </aside></div>`;

  const root = $('#doc-editor');
  const collect = () => {
    const out = { title: $('[name=title]', root).value.trim(), summary: $('[name=summary]', root).value, owner: $('[name=owner]', root).value.trim(), tags: chipValues(root, 'tags'), subjects: chipValues(root, 'subjects'), objects: chipValues(root, 'objects'), related: chipValues(root, 'related'), fields: collectFields(root, state.tpl), body: $('#md-src').value };
    if (!published) { out.template = state.tpl?.id || base.template; out.folder = $('[name=folder]', root).value.trim() || base.folder; }
    return out;
  };
  const renderForm = d => {
    $('#ed-main').innerHTML = form(d);
    bindFileCards($('#md-preview'), () => state.refs);
    renderPreview();
    loadAssets();
  };
  const setSaveState = text => { const el = $('#save-state'); if (el) el.textContent = text; };
  // 附件：正文引用的 [[FILE-…]] 沒有資訊時向服務端取（新插入的、從引用對話框選的）；右欄按資訊推算發布時會怎樣
  const bodyFileIds = () => [...new Set(extractRefs($('#md-src')?.value || '').map(x => x.id).filter(x => x.startsWith('FILE-')))];
  const fetchingFiles = new Set();
  const refOfFile = v => ({ id: v.id, kind: 'file', label: v.name, name: v.name, version: v.version ?? null, size: v.size ?? null, rows: v.rows ?? null, columns: v.columns ?? null, summary: v.summary || null, download: v.download || `/api/v1/files/${v.id}/download`, pendingVersion: v.pendingVersion ?? null, forDoc: v.forDoc || null, pendingEtag: v.pendingEtag ?? v.pending?.etag ?? null, replacedBy: v.replacedBy || null, state: v.status === '已廢止' ? 'e1' : v.version ? 'ok' : 'draft' });
  const ensureFileRefs = () => {
    for (const fid of bodyFileIds()) {
      if (state.refs[fid] || fetchingFiles.has(fid)) continue;
      fetchingFiles.add(fid);
      get(`/api/v1/files/${enc(fid)}`).then(v => { state.refs[fid] = refOfFile(v); }).catch(() => { state.refs[fid] = { id: fid, kind: 'file', state: 'missing' }; }).finally(() => { fetchingFiles.delete(fid); if (editor === state) renderPreview(); });
    }
  };
  const filePlan = () => bodyFileIds().map(fid => {
    const r = state.refs[fid];
    if (!r || r.state === 'missing') return { id: fid, name: fid, action: 'missing' };
    if (r.state === 'e1') return { id: fid, name: r.name, action: 'link', version: r.version, obsolete: true };
    if (!r.version) return { id: fid, name: r.name, action: 'publish_first', to: r.pendingVersion };
    if (r.pendingVersion && r.forDoc === id) return { id: fid, name: r.name, action: 'publish_version', from: r.version, to: r.pendingVersion };
    return { id: fid, name: r.name, action: 'link', version: r.version, pendingVersion: r.pendingVersion };
  });
  const renderFiles = () => { const box = $('#file-list'); if (box) box.innerHTML = editorFilesHtml(filePlan(), state.refs); };
  // 圖表：預覽讀的附件版本和發布時會用的一樣；下載、匯總的結果和目前的選擇在編輯會話內共用
  const chartPreview = el => mountCharts(el, { docId: id, refs: state.refs, draft: true, cache: (state.chartCache ||= chartCache()), onEdit: at => openChart(chartBlockOf($('#md-src').value, at)) });
  const openChart = block => {
    const ta = $('#md-src');
    const { selectionStart: s, selectionEnd: e } = ta;
    return chartDialog({ docId: id, block, refs: state.refs, bodyFiles: bodyFileIds(), cache: (state.chartCache ||= chartCache()), refOf: refOfFile, onDone: (text, ref) => {
      if (ref) state.refs[ref.id] = ref;
      if (!block) { ta.setSelectionRange(s, e); return blockInsert(ta, text); }
      // 對話框開著時正文沒有變：按行換掉原來的圍欄
      const lines = ta.value.split('\n');
      const from = lines.slice(0, block.line - 1).join('\n').length + (block.line > 1 ? 1 : 0);
      const to = lines.slice(0, block.end).join('\n').length;
      return insertText(ta, text, { s: from, e: to });
    } });
  };
  const renderPreview = () => {
    const el = $('#md-preview');
    ensureFileRefs();
    // 用例：預覽和發布後的頁面同一個樣子，等服務端解析完再換（renderParse），不先閃一下原文
    if (isUsecaseTpl(state.tpl)) { renderFiles(); return renderParse(); }
    if (el) el.innerHTML = renderMarkdown($('#md-src').value, { resolveRef: refResolver(state.refs), assetUrl: assetUrlOf(id) }).html || `<p class="muted">${t('預覽會顯示在這裡')}</p>`;
    if (el) chartPreview(el);
    // 聯審組件：預覽按草稿模式讀；請求在編輯會話內共用（最長 30 秒），重畫時保留選中的場景
    if (el) mountUcReviews(el, { docId: id, canDrafts: true, draft: true, cache: (state.ucrCache ||= reviewCache({ ttl: 30000 })), preview: true });
    renderFiles();
    renderParse();
  };
  // 用例：右欄的路徑解析（服務端解析，停止輸入後更新）
  const renderParse = () => {
    const box = $('#uc-parse');
    if (!box || !isUsecaseTpl(state.tpl)) return;
    clearTimeout(state.parseTimer);
    state.parseTimer = setTimeout(async () => {
      const body = $('#md-src')?.value ?? '';
      try {
        const r = await previewUsecase(id, body);
        if (editor !== state || !$('#uc-parse')) return;
        $('#uc-parse').innerHTML = parsePanelHtml(r);
        renderUsecasePreview(body, r);
      } catch { /* 解析失敗不打斷編輯 */ }
    }, state.ucvView ? 400 : 0);
  };
  const renderUsecasePreview = (body, r) => {
    const el = $('#md-preview');
    if (!el) return;
    const fields = collectFields(root, state.tpl);
    const top = el.scrollTop;
    const d = { id, createdAt: base.createdAt, usecase: r, fields, body, summary: $('[name=summary]', root)?.value };
    const md = x => renderMarkdown(x, { resolveRef: refResolver(state.refs), assetUrl: assetUrlOf(id) }).html;
    // 和發布後的頁面同一種風格；舊用例寫上場景後就換成新版
    const classic = usecaseStyle(d) === 'classic';
    el.innerHTML = classic ? classicArticleHtml(d, md) : usecaseArticleHtml(d, md);
    state.ucvView?.destroy();
    state.ucvView = classic
      ? mountClassicView($('[data-ucc]', el), { view: r, fields, id, state: (state.uccState ||= {}) })
      : mountUsecaseView($('[data-ucv]', el), { view: r, fields, id, title: $('[name=title]', root)?.value, note: $('[data-ucv-note]', el), state: (state.ucvState ||= {}) });
    chartPreview(el);
    el.scrollTop = top;
    mountUcReviews(el, { docId: id, canDrafts: true, draft: true, cache: (state.ucrCache ||= reviewCache({ ttl: 30000 })), preview: true });
  };
  // 上傳附件後，服務端只因為 withFiles 變了而改寫草稿時，接著用新的 etag 保存
  const adoptDraftEtag = out => { if (out?.draft && out.draft.from === state.etag) state.etag = out.draft.etag; };
  const blockInsert = (ta, text) => {
    const s0 = ta.selectionStart;
    const e0 = ta.selectionEnd;
    const before = ta.value.slice(0, s0);
    const after = ta.value.slice(e0);
    const pre = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const post = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
    insertText(ta, `${pre}${text}${post}`, { s: s0, e: e0 });
  };
  const uploadFiles = async files => {
    const list = [...(files || [])];
    for (const file of list) {
      if (!isCsvFile(file)) { toast(t('{name} 不是 CSV：這一版附件只收 CSV，Excel 請先另存為「CSV UTF-8（逗號分隔）」', { name: file.name }), 6000); continue; }
      setSaveState(t('正在上傳 {name}…', { name: file.name }));
      try {
        const out = await uploadCsv(file, { folder: base.folder, docId: id });
        if (!out) continue;
        adoptDraftEtag(out);
        state.refs[out.id] = refOfFile(out);
        if (!bodyFileIds().includes(out.id)) blockInsert($('#md-src'), `[[${out.id}]]`);
        else renderPreview();
        uploadToast(out.duplicate ? t('{name} 已經在文檔庫裡（{id}），內容相同，直接引用它', { name: out.name, id: out.id }) : out.pendingVersion && out.version ? t('已上傳 {name} v{v}（待發布，隨本文檔發布）', { name: out.name, v: out.pendingVersion }) : t('已上傳 {name}（{id}），發布本文檔時一起發布', { name: out.name, id: out.id }), out.warnings);
      } catch (err) { showError(err); }
    }
    setSaveState(state.dirty ? t('有未保存的修改') : '');
  };
  let problems = [];
  const showProblems = list => {
    problems = list || [];
    const out = $('#lint-out');
    if (!out) return;
    const n = { error: 0, warning: 0, info: 0 };
    for (const p of problems) n[p.level] = (n[p.level] || 0) + 1;
    $('#lint-state').textContent = t('{e} 錯誤 · {w} 提醒 · {i} 建議', { e: n.error, w: n.warning, i: n.info });
    out.innerHTML = problems.length ? `<ul class="lint-list">${problems.map((p, i) => problemLi(p, i, true)).join('')}</ul>` : `<p class="notice success">${t('體檢通過，可以提交或發布。')}</p>`;
  };
  const lint = async () => {
    try { const r = await post('/api/v1/docs/lint', { id, ...collect(), phase: 'publish' }); if (editor === state) showProblems(r.data); } catch { /* 體檢失敗不打斷編輯 */ }
  };
  const loadAssets = async () => {
    const box = $('#asset-list');
    if (!box) return;
    try {
      const list = await get(`/api/v1/docs/${enc(id)}/assets`);
      box.innerHTML = list.length ? list.map(a => `<div class="asset-row"><img src="${esc(a.url)}" alt="" loading="lazy"><span class="grow mono small">${esc(a.name)}<small class="muted"> · ${Math.ceil(a.size / 1024)} KB</small></span><button type="button" class="text-btn" data-insert="${esc(a.markdown)}">${t('插入')}</button></div>`).join('') : `<p class="muted">${t('還沒有圖片。可以直接把截圖貼到正文裡。')}</p>`;
    } catch { box.innerHTML = ''; }
  };
  const goLine = line => {
    const ta = $('#md-src');
    const lines = ta.value.split('\n');
    const at = lines.slice(0, Math.max(0, line - 1)).reduce((n, l) => n + l.length + 1, 0);
    ta.focus();
    ta.setSelectionRange(at, at + (lines[line - 1]?.length || 0));
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
    ta.scrollTop = Math.max(0, (line - 3) * lh);
  };
  const markDirty = ({ body = false } = {}) => {
    state.dirty = true;
    if (body) state.bodyTouched = true;
    setSaveState(t('有未保存的修改'));
    clearTimeout(state.lintTimer);
    state.lintTimer = setTimeout(lint, 900);
  };
  const save = async ({ quiet = false } = {}) => {
    const data = collect();
    try {
      const r = await put(`/api/v1/docs/${enc(id)}/draft`, { ...data, etag: state.etag });
      state.etag = r.data.etag;
      // 等保存返回的途中又改了：這部分還沒有存，仍算未保存；已經離開編輯器時看瀏覽器裡的暫存
      const later = root.isConnected ? collect() : local.get(key)?.data;
      state.dirty = !!later && JSON.stringify(later) !== JSON.stringify(data);
      if (!state.dirty) local.del(key);
      else if (!root.isConnected) local.set(key, { at: new Date().toISOString(), etag: state.etag, data: later });
      if (root.isConnected) setSaveState(state.dirty ? t('有未保存的修改') : t('已保存 · {time}', { time: fmtTime(new Date().toISOString()) }));
      lint();
      if (!quiet) toast(t('草稿已保存'));
      cache.docList = null;
      return true;
    } catch (err) {
      if (err.code === 'draft_conflict' && err.body?.error?.current) { conflictDialog(err.body.error.current); return false; }
      if (err.body?.error?.problems) showProblems(err.body.error.problems);
      showError(err);
      return false;
    }
  };
  state.save = save;
  const conflictDialog = current => {
    modal(t('草稿已被別人修改'), `<p class="notice warn">${esc(t('{who} 於 {time} 保存了這份草稿。你可以以你的版本為準覆蓋，或載入對方的版本，對照著合併後再保存。', { who: who(current.updatedBy), time: fmtTime(current.updatedAt) }))}</p><div class="conflict-cols"><div><h3>${t('對方的正文')}</h3><textarea readonly class="code">${esc(current.body)}</textarea></div><div><h3>${t('你的正文')}</h3><textarea readonly class="code">${esc($('#md-src').value)}</textarea></div></div><div class="dialog-inline-actions"><button type="button" class="button" id="cf-merge">${t('合併後再保存')}</button></div>`, {
      label: t('以我的為準'),
      run: async () => { state.etag = current.etag; await save(); }
    });
    $('#cf-merge').onclick = () => {
      state.etag = current.etag;
      closeModal();
      $('#editor-notes').innerHTML = `<div class="notice warn merge-box"><div class="merge-head"><strong>${t('對方的版本（只讀）')}</strong> <span class="muted">${esc(t('把需要的內容合併到下方正文，然後保存。'))}</span> <button type="button" class="text-btn" id="merge-use">${t('改用對方的正文')}</button> <button type="button" class="text-btn" id="merge-close">${t('關閉')}</button></div><textarea readonly class="code">${esc(current.body)}</textarea></div>`;
      $('#merge-close').onclick = () => ($('#editor-notes').innerHTML = '');
      $('#merge-use').onclick = () => { const ta = $('#md-src'); ta.value = current.body; renderPreview(); markDirty({ body: true }); $('#editor-notes').innerHTML = ''; };
    };
  };

  renderForm(base);
  showProblems(base.problems || []);
  lint();

  // 瀏覽器暫存：有比伺服器新的未保存內容時提示恢復
  const saved = local.get(key);
  if (saved?.data && JSON.stringify(saved.data) !== JSON.stringify(collect())) {
    $('#editor-notes').innerHTML = `<div class="notice warn">${esc(t('瀏覽器裡有一份 {time} 暫存、尚未保存的內容。', { time: fmtTime(saved.at) }))}${saved.etag !== state.etag ? ` ${esc(t('伺服器上的草稿在那之後被修改過，恢復後保存時會提示衝突。'))}` : ''} <button type="button" class="text-btn" id="restore-local">${t('恢復')}</button> <button type="button" class="text-btn" id="drop-local">${t('丟棄')}</button></div>`;
    $('#restore-local').onclick = () => {
      if (saved.data.template && !published) state.tpl = tplOf(saved.data.template) || state.tpl;
      if (saved.etag && saved.etag !== state.etag) state.etag = saved.etag;
      renderForm({ ...base, ...saved.data });
      $('#editor-notes').innerHTML = '';
      markDirty({ body: true });
    };
    $('#drop-local').onclick = () => { local.del(key); $('#editor-notes').innerHTML = ''; };
  }

  // ---- 事件
  root.addEventListener('input', e => {
    if (e.target.id === 'md-src') { clearTimeout(state.previewTimer); state.previewTimer = setTimeout(renderPreview, 150); return markDirty({ body: true }); }
    if (e.target.closest('.chips') && e.target.tagName === 'INPUT') return;
    markDirty();
  });
  root.addEventListener('change', async e => {
    if (e.target.id === 'ed-template') {
      const next = tplOf(e.target.value);
      if (!next) return;
      const cur = collect();
      state.tpl = next;
      $('#ed-fields').innerHTML = next.fields.map(f => fieldInput(f, cur.fields?.[f.key])).join('');
      markDirty();
      const r = await post(`/api/v1/doc-templates/${enc(next.id)}/render`, {});
      if (!state.bodyTouched) { $('#md-src').value = r.data.body; renderPreview(); }
      else $('#editor-notes').innerHTML = `<div class="notice">${esc(t('已切換為「{name}」模板。', { name: next.label }))} <button type="button" class="text-btn" id="use-skeleton">${t('用新模板的章節骨架替換正文')}</button></div>`;
      $('#use-skeleton')?.addEventListener('click', () => { $('#md-src').value = r.data.body; renderPreview(); markDirty({ body: true }); $('#editor-notes').innerHTML = ''; });
      return;
    }
    if (!e.target.closest('.chips')) markDirty();
  });
  root.addEventListener('chips-change', () => markDirty());
  root.addEventListener('click', e => {
    const tool = e.target.closest('[data-tool]');
    const ta = $('#md-src');
    if (tool) {
      const kind = tool.dataset.tool;
      if (kind === 'ref') { const s = ta.selectionStart; const en = ta.selectionEnd; return refDialog(ref => insertText(ta, `[[${ref}]]`, { s, e: en })); }
      if (kind === 'image') return $('#ed-image').click();
      if (kind === 'file') return $('#ed-csv').click();
      if (kind === 'chart') {
        // 游標在一個圖表圍欄裡：改這個圖表；否則在游標處插入新的
        const line = ta.value.slice(0, ta.selectionStart).split('\n').length;
        return openChart(findChartBlocks(ta.value).find(b => !b.nested && line >= b.line && line <= b.end) || null);
      }
      if (kind.startsWith('uc-')) return usecaseTool(ta, kind, (text, at) => insertText(ta, text, at), { id, save: o => state.save?.(o), state });
      return applyTool(ta, kind);
    }
    const vm = e.target.closest('[data-view-mode]');
    if (vm) {
      local.set('docs.editMode', vm.dataset.viewMode);
      $('#md-split').className = `md-split mode-${vm.dataset.viewMode}`;
      $$('[data-view-mode]', root).forEach(x => x.classList.toggle('active', x === vm));
      return renderPreview();
    }
    const ins = e.target.closest('[data-insert]');
    if (ins) return insertText(ta, `\n${ins.dataset.insert}\n`);
    const fv = e.target.closest('[data-file-version]');
    if (fv) return versionPicker(fv.dataset.fileVersion, id, out => { adoptDraftEtag(out); state.refs[out.id] = refOfFile(out); renderPreview(); });
    const link = e.target.closest('[data-link-subject]');
    if (link) { const box = $('[data-chips="subjects"]', root); if (box) { addChip(box, link.dataset.linkSubject); $('.ed-links', root)?.setAttribute('open', ''); } return; }
    const li = e.target.closest('[data-lint]');
    if (li) {
      const p = problems[Number(li.dataset.lint)];
      if (p?.line) return goLine(p.line);
      if (p?.section) { const n = ta.value.split('\n').findIndex(l => /^#{2,3}\s/.test(l) && l.replace(/^#+\s+/, '').trim() === p.section); if (n >= 0) return goLine(n + 1); }
    }
  });
  const upload = async file => {
    if (!file) return;
    setSaveState(t('正在上傳圖片…'));
    try {
      const a = await uploadImage(id, file);
      insertText($('#md-src'), `\n${a.markdown}\n`);
      toast(t('圖片已上傳：{name}', { name: a.name }));
      loadAssets();
    } catch (err) { showError(err); }
    setSaveState(state.dirty ? t('有未保存的修改') : '');
  };
  root.addEventListener('change', e => {
    if (e.target.id === 'ed-image') { upload(e.target.files[0]); e.target.value = ''; }
    if (e.target.id === 'ed-csv') { uploadFiles(e.target.files); e.target.value = ''; }
  });
  // 拖進正文：CSV 作為附件上傳並插入引用；圖片作為本文檔的圖片
  root.addEventListener('dragover', e => { if (e.target.closest('#md-src, #md-preview') && [...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); $('#md-split')?.classList.add('drop'); } });
  root.addEventListener('dragleave', e => { if (e.target.closest('#md-src, #md-preview')) $('#md-split')?.classList.remove('drop'); });
  root.addEventListener('drop', e => {
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length || !e.target.closest('#md-src, #md-preview')) return;
    e.preventDefault();
    $('#md-split')?.classList.remove('drop');
    const images = files.filter(f => f.type.startsWith('image/'));
    for (const f of images) upload(f);
    const rest = files.filter(f => !f.type.startsWith('image/'));
    if (rest.length) uploadFiles(rest);
  });
  root.addEventListener('paste', e => {
    if (e.target.id !== 'md-src') return;
    const file = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
    if (file) { e.preventDefault(); upload(file); }
  });
  $('#ed-save').onclick = () => save();
  $('#ed-submit')?.addEventListener('click', async () => {
    if (!(await save({ quiet: true }))) return;
    try { await post(`/api/v1/docs/${enc(id)}/submit`); toast(t('已提交審閱')); location.hash = `doc/${id}`; } catch (err) { if (err.body?.error?.problems) showProblems(err.body.error.problems); showError(err); }
  });
  $('#ed-publish')?.addEventListener('click', async () => {
    if (!(await save({ quiet: true }))) return;
    location.hash = `doc/${id}?publish=1`;
  });
  $('#ed-discard')?.addEventListener('click', () => modal(published ? t('丟棄修訂 {id}', { id }) : t('刪除草稿 {id}', { id }), `<p class="notice warn">${published ? t('丟棄後修訂草稿刪除，已發布版本不變。') : t('這份文檔從未發布，刪除後只在 Git 歷史中保留。')}</p>`, {
    label: t('確認'),
    run: async () => { const r = await del(`/api/v1/docs/${enc(id)}/draft`); state.dirty = false; local.del(key); toast(t('已丟棄')); cache.docList = null; location.hash = r.data.deleted ? 'docs' : `doc/${id}`; }
  }));
  state.stash = () => local.set(key, { at: new Date().toISOString(), etag: state.etag, data: collect() });
  state.autosave = setInterval(() => {
    if (editor !== state || !$('#doc-editor')) { clearInterval(state.autosave); return; }
    if (state.dirty) state.stash();
  }, 5000);
}

// ------------------------------------------------------------------ 模板頁
async function pageTemplates() {
  const list = await loadTemplates(true);
  const purposes = ctx.schema()?.docs?.purposes || {};
  setActions(isOwner() ? `<button class="button" id="tpl-new">${t('新增模板')}</button>` : '');
  content().innerHTML = `<div class="stack" id="tpl-root">${['知識', '管理'].map(g => panel(esc(t('{purpose}文檔（{n}）', { purpose: tv(g), n: list.filter(x => x.purpose === g).length })), `${purposes[g]?.desc ? `<p class="panel-note muted">${esc(purposes[g].desc)}</p>` : ''}${table(['ID', t('名稱'), t('發布'), t('複審'), t('欄位'), t('章節（必填）'), t('預設文件夾'), '#' + t('使用'), t('操作')], list.filter(x => x.purpose === g).map(x => `<tr><td>${esc(x.id)}</td><td class="wrap"><strong>${esc(x.label)}</strong><span class="cell-sub">${esc(x.descriptionText || '')}</span></td><td>${x.generator ? pill(t('由知識生成'), 'blue') : x.approval === 'owner' ? pill(t('負責人審閱'), 'amber') : pill(t('貢獻者直接發布'), 'green')}${x.requireOtherApprover ? ` ${pill(t('四眼審閱'), 'amber')}` : ''}${x.immutable ? ` ${pill(t('不可修訂'))}` : ''}</td><td>${x.reviewEveryDays ? esc(t('每 {n} 天', { n: x.reviewEveryDays })) : '—'}</td><td class="wrap-sm">${x.fields.map(f => esc(f.labelText)).join(t('、')) || '—'}</td><td class="wrap-sm">${esc(t('{n} 節（{r}）', { n: x.sections.length, r: x.sections.filter(s => s.required).length }))}</td><td>${esc(x.defaultFolder || '—')}</td><td class="numeric">${x.usage}</td><td><div class="cell-actions"><button type="button" class="text-btn" data-tpl-view="${esc(x.id)}">${t('查看')}</button>${canWrite() && !x.generator ? `<button type="button" class="text-btn" data-tpl-new="${esc(x.id)}">${t('用它新建')}</button>` : ''}${isOwner() ? `<button type="button" class="text-btn" data-tpl-edit="${esc(x.id)}">${t('編輯')}</button>` : ''}</div></td></tr>`), t('沒有模板'))}`)).join('')}</div>`;
  $('#tpl-root').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tplView) templateDialog(b.dataset.tplView).catch(showError);
    if (b.dataset.tplNew) openNewDoc({ template: b.dataset.tplNew }).catch(showError);
    if (b.dataset.tplEdit) templateEditor(b.dataset.tplEdit).catch(showError);
  });
  $('#tpl-new')?.addEventListener('click', () => templateEditor(null).catch(showError));
}

async function templateDialog(id) {
  const r = await post(`/api/v1/doc-templates/${enc(id)}/render`, {});
  const x = r.data.template;
  modal(`${x.id} ${x.label}`, `<p class="notice">${esc(x.descriptionText || '')}</p>
    <dl class="kv" style="margin-top:10px"><dt>${t('類別')}</dt><dd>${esc(t('{purpose}文檔', { purpose: tv(x.purpose) }))}</dd><dt>${t('發布')}</dt><dd>${x.generator ? esc(t('由知識生成，直接發布；正文只讀')) : esc(t(APPROVAL_TEXT[x.approval] || ''))}${x.requireOtherApprover ? ` · ${esc(t('四眼審閱：發布人不能是這一版的作者'))}` : ''}${x.immutable ? ` · ${esc(t('發布後不可修訂'))}` : ''}</dd><dt>${t('複審')}</dt><dd>${x.reviewEveryDays ? esc(t('每 {n} 天', { n: x.reviewEveryDays })) : '—'}</dd><dt>${t('客體種類')}</dt><dd>${esc(tv(x.objectKind) || '—')}</dd><dt>${t('預設文件夾')}</dt><dd>${esc(x.defaultFolder || '—')}</dd></dl>
    <h3 class="dialog-h">${t('欄位')}</h3>${table(['key', t('名稱'), t('類型'), t('必填'), t('說明')], x.fields.map(f => `<tr><td class="mono">${esc(f.key)}</td><td>${esc(f.labelText)}</td><td>${esc(t(FIELD_TYPE_TEXT[f.type] || f.type))}</td><td>${f.required ? t('是') : ''}</td><td class="wrap-sm">${[f.options ? Object.values(f.optionLabels || {}).join(' / ') : '', f.subjectTypes?.length ? f.subjectTypes.map(s => tv(s)).join(' / ') : '', f.link ? t('自動關聯') : ''].filter(Boolean).map(esc).join(' · ')}</td></tr>`), t('沒有欄位'))}
    <h3 class="dialog-h">${t('章節')}</h3>${table([t('章節'), t('必填'), t('提示')], x.sections.map(s => `<tr><td>${esc(s.headingText)}</td><td>${s.required ? t('是') : ''}</td><td class="wrap">${esc(s.guidanceText || '')}</td></tr>`))}
    <h3 class="dialog-h">${t('生成的正文骨架')}</h3><pre class="mono-block">${esc(r.data.body)}</pre>`);
}

async function templateEditor(id) {
  const source = id ? (await get(`/api/v1/doc-templates/${enc(id)}?source=1`)).source : {
    name: '新模板', purpose: '管理', objectKind: '知識文檔', approval: 'owner', reviewEveryDays: 180, immutable: false, defaultFolder: '通用', description: '一句話說明什麼時候用這個模板',
    fields: [{ key: 'effectiveFrom', label: '生效日期', type: 'date', required: true }],
    sections: [{ heading: '目的', required: true, guidance: '為什麼需要這份文檔' }, { heading: '內容', required: true }]
  };
  const { id: _id, ...editable } = source || {};
  modal(id ? t('編輯模板 {id}', { id }) : t('新增模板'), `<p class="notice">${t('模板以 JSON 編輯，保存到知識倉庫的 doc-templates/。名稱、欄位名、章節名用繁體原文；i18n 可選填簡體與英文譯名。已有文檔的欄位不會被改寫。')}</p>${field('JSON', textarea('json', JSON.stringify(editable, null, 2), 'class="code" spellcheck="false" rows="18"'))}`, {
    label: t('保存'),
    run: async () => {
      let body;
      try { body = JSON.parse($('#dialog-content [name=json]').value); } catch (err) { throw new Error(t('JSON 格式不正確：{error}', { error: err.message })); }
      const r = id ? await put(`/api/v1/doc-templates/${enc(id)}`, body) : await post('/api/v1/doc-templates', body);
      toast(t('已保存模板 {id}', { id: r.data.id }));
      cache.templates = null;
      ctx.render();
    }
  });
}

// ------------------------------------------------------------------ 標籤頁
async function pageTags() {
  const d = await loadTags(true);
  const owner = isOwner();
  setActions(owner ? `<button class="button" id="tag-merge">${t('合併標籤')}</button>` : '');
  const groups = [...new Set(d.tags.map(x => x.group || ''))].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
  const row = x => `<tr><td>${docTag(x.name)}</td><td class="wrap-sm">${esc(x.description || '—')}</td><td class="numeric"><a href="#docs?tag=${enc(x.name)}">${x.count}</a></td><td class="numeric"><a href="#subjects?view=all&tag=${enc(x.name)}">${x.subjects || 0}</a></td><td>${x.lastUsedAt ? ago(x.lastUsedAt) : '—'}</td><td>${owner ? `<div class="cell-actions"><button type="button" class="text-btn" data-tag-edit="${esc(x.name)}">${t('編輯')}</button><button type="button" class="text-btn" data-tag-merge="${esc(x.name)}">${t('合併到…')}</button></div>` : ''}</td></tr>`;
  const head = [t('標籤'), t('說明'), '#' + t('文檔'), '#' + t('主體'), t('最近使用'), t('操作')];
  const used = x => x.count + (x.subjects || 0);
  const rare = d.tags.filter(x => used(x) <= 1);
  const merged = Object.entries(d.merged || {});
  content().innerHTML = `<div class="two-col" id="tags-root"><div class="stack">${groups.map(g => panel(esc(g || t('未分組')), table(head, d.tags.filter(x => (x.group || '') === g).map(row)))).join('') || panel(t('標籤'), `<div class="panel-body muted">${t('還沒有標籤：在文檔上加標籤後會自動出現在這裡。')}</div>`)}</div>
    <div class="stack">${panel(t('只用過一次或未使用（{n}）', { n: rare.length }), `<div class="panel-body"><p class="muted small">${t('用得很少的標籤通常是拼寫不一或重複，可以合併到常用的標籤。')}</p><div class="chip-row" style="margin-top:8px">${rare.map(x => `${docTag(x.name)}<small class="muted">${used(x)}</small>`).join(' ') || '—'}</div></div>`)}
    ${panel(t('合併與重命名記錄'), merged.length ? table([t('舊名'), t('現在')], merged.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${docTag(b)}</td></tr>`)) : `<div class="panel-body muted">${t('還沒有合併或重命名過。舊名在搜索和篩選中繼續可用。')}</div>`)}
    ${panel(t('說明'), `<div class="panel-body"><ul class="tips"><li>${t('貢獻者可以新增標籤，新標籤自動加入字典（未分組）。')}</li><li>${t('負責人可以設定分組、顏色和說明；重命名和合併會改寫所有用到它的文檔和主體，一次提交。')}</li><li>${t('比對時忽略大小寫和首尾空格。')}</li></ul></div>`)}</div></div>`;
  const groupList = `<datalist id="tag-groups">${[...new Set(d.tags.map(x => x.group).filter(Boolean))].map(g => `<option value="${esc(g)}">`).join('')}</datalist>`;
  const editDialog = name => {
    const x = d.tags.find(y => y.name === name);
    modal(t('編輯標籤 {name}', { name }), `${groupList}${field(t('名稱（改名會改寫 {n} 篇文檔、{m} 個主體）', { n: x.count, m: x.subjects || 0 }), input('newName', x.name, 'required maxlength="30"'))}<div class="field-pair">${field(t('分組'), input('group', x.group || '', 'list="tag-groups"'))}${field(t('顏色'), select('color', [['', t('預設')], ...d.colors.map(c => [c, c])], x.color || ''))}</div>${field(t('說明'), input('description', x.description || ''))}`, {
      label: t('保存'),
      run: async () => { const r = await put(`/api/v1/doc-tags/${enc(name)}`, formData($('#dialog-content'))); toast(r.data.renamed ? t('已重命名，改寫了 {n} 篇文檔、{m} 個主體', { n: r.data.renamed.docs, m: r.data.renamed.subjects || 0 }) : t('已保存')); cache.tags = null; ctx.render(); }
    });
  };
  const mergeDialog = from => {
    modal(t('合併標籤'), `${tagDatalist()}<p class="notice">${t('把選中的標籤合併到目標標籤：所有用到它們的文檔一起改寫，一次提交；舊名記入合併記錄，繼續可用。')}</p>${field(t('合併這些標籤'), `<select name="from" multiple size="${Math.min(8, Math.max(3, d.tags.length))}">${d.tags.map(x => `<option value="${esc(x.name)}" ${x.name === from ? 'selected' : ''}>${esc(x.name)}（${x.count}）</option>`).join('')}</select>`)}${field(t('合併到'), input('to', '', 'required list="tag-options"'))}`, {
      label: t('合併'),
      run: async () => { const f = formData($('#dialog-content')); const r = await post('/api/v1/doc-tags/merge', { from: f.from, to: f.to.trim() }); toast(t('已合併到「{to}」，改寫了 {n} 篇文檔、{m} 個主體', { to: r.data.to, n: r.data.docs, m: r.data.subjects || 0 })); cache.tags = null; ctx.render(); }
    });
  };
  $('#tags-root').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b?.dataset.tagEdit) editDialog(b.dataset.tagEdit);
    if (b?.dataset.tagMerge) mergeDialog(b.dataset.tagMerge);
  });
  $('#tag-merge')?.addEventListener('click', () => mergeDialog(null));
}

// ------------------------------------------------------------------ 其他頁面用到的部件
/** 主體頁「相關文檔」面板。 */
export function subjectDocsPanel(s, docs = []) {
  const rows = docs.map(d => `<tr><td>${idLink(d.id)}</td><td class="wrap"><a href="#doc/${esc(d.id)}">${esc(d.title)}</a><span class="cell-sub">${esc(tplLabel(d.template, d.templateName))} · ${esc(d.folder)}</span></td><td>${d.generated ? pill(t('生成的手冊'), 'blue') : d.relation === 'binding' ? `${pill(t('以它為依據'), 'blue')} ${level(d.level)}` : pill(t('提到它'))}</td><td>${statusBadges(d, { review: false })}</td></tr>`);
  const handbook = docs.find(d => d.generated);
  const acts = canWrite() ? `<button type="button" class="text-btn" id="gen-handbook" data-subject="${esc(s.id)}">${handbook ? t('重新生成手冊') : t('生成主體手冊')}</button><button type="button" class="text-btn" id="ai-doc" data-subject="${esc(s.id)}">${t('AI 起草')}</button><button type="button" class="text-btn" id="write-doc" data-subject="${esc(s.id)}" data-domain="${esc(s.domain || '')}">${t('為這個主體寫文檔')}</button>` : '';
  // 關聯了這個主體的附件：頁面渲染後再取
  setTimeout(() => {
    const box = document.querySelector(`[data-subject-files="${CSS.escape(s.id)}"]`);
    if (box) get(`/api/v1/files?${qs({ subjectId: s.id, limit: 20 })}`).then(list => { box.innerHTML = list.length ? `<div class="panel-body"><h3>${esc(t('相關附件（{n}）', { n: list.length }))}</h3>${list.map(fileLinkRow).join('')}</div>` : ''; }).catch(() => {});
  }, 0);
  return panel(t('相關文檔（{n}）', { n: docs.length }), `${table(['ID', t('標題'), t('關係'), t('狀態')], rows, t('還沒有文檔關聯這個主體'))}<div data-subject-files="${esc(s.id)}"></div>`, acts ? `<div class="cell-actions">${acts}</div>` : '');
}

/** 生成手冊對話框：一個主體的主體手冊，或一個領域的領域手冊。 */
async function handbookDialog(preset = {}) {
  const opts = await ctx.subjectOptions();
  const domains = ctx.schema()?.domains || [];
  modal(t('從知識生成手冊'), `${opts}<p class="notice">${t('把知識卡渲染成可讀的手冊：主體手冊列出一個主體的定義、斷言、關係、客體與依據、相關文檔和可用 Action；領域手冊列出一個領域所有主體的定義和關鍵知識。手冊直接發布、正文只讀，知識變化後可以重新生成；它不作為知識的證據。')}</p>
    <div class="radio-cards"><label class="radio-card"><input type="radio" name="kind" value="subject" ${preset.domain ? '' : 'checked'}><span><strong>${t('主體手冊')}</strong><small>${t('一個主體的完整知識')}</small></span></label><label class="radio-card"><input type="radio" name="kind" value="domain" ${preset.domain ? 'checked' : ''}><span><strong>${t('領域手冊')}</strong><small>${t('一個領域的主體一覽')}</small></span></label></div>
    <div class="field-pair">${field(t('主體'), input('subject', preset.subject || '', `list="subject-options" placeholder="${esc(t('名稱或 ID'))}"`))}${field(t('領域'), select('domain', domains.map(d => [d.code, `${d.code} ${tv(d.name)}`]), preset.domain || domains[0]?.code || ''))}</div>`, {
    label: t('生成'),
    run: async () => {
      const d = formData($('#dialog-content'));
      const kind = $('[name=kind]:checked', $('#dialog-content'))?.value;
      if (kind === 'subject' && !parseId(d.subject)) throw new Error(t('請選一個主體'));
      await generateHandbook(kind === 'domain' ? { domain: d.domain } : { subjectId: parseId(d.subject) });
    }
  });
}

/** 生成或重新生成手冊（主體或領域），完成後打開手冊。 */
async function generateHandbook(body) {
  const r = await post('/api/v1/docs/generate', body);
  cache.docList = null;
  toast(r.data.created ? t('已生成 {id}《{title}》', { id: r.data.id, title: r.data.title }) : r.data.changed ? t('已重新生成 {id} v{v}', { id: r.data.id, v: r.data.version }) : t('知識沒有變化，手冊不變'));
  location.hash = `doc/${r.data.id}`;
}

/** 客體頁：由文檔庫管理的提示與相關文檔。 */
export function objectDocsHtml(o) {
  const managed = o.managedBy ? `<div class="notice" style="margin-bottom:12px">${esc(t('這個客體由文檔庫管理：'))}${refChip(o.managedBy.id, { label: `《${o.managedBy.title}》`, state: o.managedBy.status === '已廢止' ? 'e1' : 'ok' })} ${o.managedBy.version ? `v${esc(o.managedBy.version)}` : esc(tv(o.managedBy.status))}${esc(t('。名稱和狀態隨文檔變化；要下線請廢止文檔。'))}</div>` : '';
  const docs = (o.documents || []).length ? panel(t('相關文檔（{n}）', { n: o.documents.length }), table(['ID', t('標題'), t('關係'), t('狀態')], o.documents.map(d => `<tr><td>${idLink(d.id)}</td><td class="wrap"><a href="#doc/${esc(d.id)}">${esc(d.title)}</a></td><td>${d.relation === 'own' ? pill(t('本文檔的客體'), 'blue') : pill(t('提到它'))}</td><td>${statusBadges(d, { review: false })}</td></tr>`))) : '';
  return { managed, docs };
}

/** 健康指標頁的「文檔」面板。 */
export function docsDashboardPanel(h) {
  if (!h) return '';
  const rows = [[t('已發布'), h.published, '#docs'], [t('待審'), h.inReview, '#docs?view=review'], [t('草稿'), h.drafts, '#docs?view=mine'], [t('逾期複審'), h.reviewOverdue, '#docs?view=review-overdue'], [t('即將複審'), h.reviewSoon, '#docs?view=review-soon'], [t('引用了失效知識'), h.brokenRefs, '#docs?view=broken-refs'], [t('未關聯'), h.unlinked, '#docs?view=unlinked'], [t('待登記'), h.unregistered, '#docs?view=unregistered'], [t('已廢止'), h.obsolete, '#docs?view=obsolete'], ...(h.files ? [[t('附件'), h.files.published, '#docs?kind=files'], [t('附件待發布'), h.files.pending, '#docs?view=files-pending'], [t('未被引用的附件'), h.files.unreferenced, '#docs?view=files-unreferenced']] : [])];
  const warn = new Set([t('逾期複審'), t('引用了失效知識'), t('待審'), t('附件待發布')]);
  return panel(t('文檔'), `<div class="panel-body"><dl class="kv">${rows.map(([k, v, href]) => `<dt>${esc(k)}</dt><dd><a href="${href}">${v && warn.has(k) ? `<span class="badge amber">${v}</span>` : v ?? 0}</a></dd>`).join('')}</dl></div>`, `<a class="text-btn" href="#docs">${t('文檔庫')}</a>`);
}

/** 重驗隊列、層級歷史的備註：「DOC-0001 v5 重大修訂：…」鏈接到該版本的差異。 */
export function docNoteHtml(note) {
  const text = longText(td(note) || '');
  return text.replace(/(DOC-\d+) v(\d+)/, (m, id, v) => `<a href="#doc/${id}?diff=${v}">${id} v${v}</a>`);
}

// ------------------------------------------------------------------ 全局搜索（主體和文檔一起搜）
const MATCH_TEXT = { name: tk('名稱'), alias: tk('別名'), tag: tk('標籤'), definition: tk('定義'), tokens: tk('相關詞') };
async function pageSearch() {
  const q = (hashParams().get('q') || '').trim();
  setActions('');
  $('#top-q') && ($('#top-q').value = q);
  if (!q) {
    content().innerHTML = `<div class="panel panel-body"><form id="search-form" class="toolbar"><label class="grow"><input id="search-q" type="search" placeholder="${esc(t('輸入名稱、別名、ID 或任意文字，例如 ATP、盤點'))}" aria-label="${esc(t('搜索'))}"></label><button class="button primary">${t('搜索')}</button></form></div>`;
    $('#search-form').onsubmit = e => { e.preventDefault(); const v = $('#search-q').value.trim(); if (v) location.hash = `search?q=${enc(v)}`; };
    $('#search-q').focus();
    return;
  }
  setHeading(t('搜索：{q}', { q }), t('主體、文檔和附件一起搜：名稱、別名、ID、定義，文檔的標題、摘要、標籤和正文，以及 CSV 附件的名稱和內容。'), `${t('總覽')} › ${t('全局搜索')}`);
  const r = await get(`/api/v1/search?${qs({ q, limit: 20 })}`);
  await loadTemplates();
  const terms = r.terms || [];
  const subjRows = r.subjects.map(s => `<tr><td>${idLink(s.id)}</td><td class="wrap"><a href="#subject/${esc(s.id)}"><strong>${highlight(s.name, [q.toLowerCase(), ...terms])}</strong></a>${s.definition ? `<span class="cell-sub">${highlight(s.definition, [q.toLowerCase(), ...terms])}</span>` : ''}${s.aliases?.length ? `<span class="cell-sub">${esc(t('別名：{list}', { list: s.aliases.join(t('、')) }))}</span>` : ''}</td><td>${vpill(s.type)}</td><td>${esc(s.domain || '')}</td><td>${level(s.level)}</td><td class="numeric">${s.assertions}</td><td class="numeric">${s.documents}</td><td>${pill(t(MATCH_TEXT[s.match?.field] || s.match?.field || ''))}${s.match?.text ? ` <small class="muted">${esc(s.match.text)}</small>` : ''}</td></tr>`);
  const docRows = r.documents.map(d => `<div class="search-doc"><div><a href="${hrefOfDoc(d.id, d.match?.anchor)}"><strong>${highlight(d.title, terms)}</strong></a> <span class="mono muted small">${esc(d.id)}</span> ${statusBadges(d, { review: false })}${d.generated ? ` ${pill(t('生成的手冊'), 'blue')}` : ''}</div><div class="muted small">${esc(tplLabel(d.template))} · ${esc(d.folder)}${d.match?.heading ? ` · §${esc(d.match.heading)}` : ''}</div>${d.match?.snippet ? `<p class="search-snippet">${highlight(d.match.snippet, terms)}</p>` : d.summary ? `<p class="search-snippet">${highlight(d.summary, terms)}</p>` : ''}${d.tags?.length ? `<div class="chip-row">${tagsHtml(d.tags)}</div>` : ''}</div>`);
  const amb = r.resolved?.ambiguous?.length ? `<p class="notice warn">${esc(r.resolved.ambiguous.map(a => t('「{term}」是多義別名：{list}', { term: a.term, list: a.candidates.join(t('、')) })).join(t('；')))}</p>` : '';
  content().innerHTML = `${amb}<div class="stack">
    ${panel(t('主體（{n}）', { n: r.subjectTotal }), table(['ID', t('名稱 / 定義'), t('類型'), t('領域'), t('綜合層級'), '#' + t('斷言'), '#' + t('文檔'), t('命中')], subjRows, t('沒有匹配的主體')), r.subjectTotal ? `<a class="text-btn" href="#subjects?q=${enc(q)}">${t('在主體工作台中查看全部 {n} 個', { n: r.subjectTotal })}</a>` : '')}
    ${panel(t('文檔（{n}）', { n: r.documentTotal }), docRows.length ? `<div class="panel-body search-docs">${docRows.join('')}</div>` : `<p class="panel-body muted">${t('沒有匹配的文檔')}</p>`, `<a class="text-btn" href="#docs?q=${enc(q)}">${t('在文檔庫中搜索')}</a>`)}
    ${r.files?.length ? panel(t('附件（{n}）', { n: r.fileTotal }), `<div class="panel-body">${r.files.map(fileLinkRow).join('')}</div>`, `<a class="text-btn" href="#docs?kind=files&q=${enc(q)}">${t('在文檔庫中搜索附件')}</a>`) : ''}
  </div>`;
}

// ------------------------------------------------------------------ 註冊
export function registerDocPages(PAGES, context) {
  ctx = context;
  initFiles({ ...context, folderOptions: () => folderDatalist() });
  registerFilePages(PAGES);
  PAGES.search = pageSearch;
  PAGES.docs = pageLibrary;
  PAGES.doc = pageDoc;
  PAGES['doc-edit'] = pageEdit;
  PAGES['doc-templates'] = pageTemplates;
  PAGES['doc-tags'] = pageTags;
  bindGlobalInputs();
  document.addEventListener('click', e => {
    const b = e.target.closest('#write-doc');
    if (b) openNewDoc({ subjects: [b.dataset.subject], domain: b.dataset.domain || undefined }).catch(showError);
    const g = e.target.closest('#gen-handbook');
    if (g) generateHandbook({ subjectId: g.dataset.subject }).catch(showError);
    const ai = e.target.closest('#ai-doc');
    if (ai) aiDraftDialog({ subjects: [ai.dataset.subject] }).catch(showError);
    // 點選選單外時收起下拉選單
    if (!e.target.closest('details.menu')) $$('details.menu[open]').forEach(x => x.removeAttribute('open'));
  });
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && editor && $('#doc-editor')) { e.preventDefault(); editor.save(); }
  });
  window.addEventListener('beforeunload', e => { if (editor?.dirty && $('#doc-editor')) { e.preventDefault(); e.returnValue = ''; } });
  // 編輯器有未保存的修改時，離開前確認（先於 app.js 的路由監聽執行）
  window.addEventListener('hashchange', e => {
    if (editor?.dirty && $('#doc-editor') && !location.hash.startsWith(`#doc-edit/${editor.id}`)) {
      if (!window.confirm(t('有未保存的修改，確定離開嗎？（內容已暫存在瀏覽器裡）'))) {
        e.stopImmediatePropagation();
        history.replaceState(null, '', e.oldURL);
        return;
      }
      editor.stash?.();
      editor = null;
    }
  });
}
