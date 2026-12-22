// 後台「接入 › 對外問答」（docs/design/public-qa.md §8）：服務列表與服務頁的七個分頁。
// 全部操作走 /api/v1/qa-services，和經 API 操作的規則、檢查、審計完全一樣；這裡只是把它擺成頁面。
// 服務狀態、範圍狀態、對話結果是 API 的值（繁體原文），顯示時經 t() 翻譯。
import { $, $$, esc, toast, modal, showError, copy, get, post, put, patch, del, pill, idLink, fmtTime, ago, pct, panel, table, field, input, select, textarea } from './core.js';
import { t, tk, locale } from './i18n.js';

const API = '/api/v1/qa-services';
const STATUS = { 草稿: [tk('草稿'), ''], 上線: [tk('上線'), 'green'], 暫停: [tk('暫停'), 'amber'] };
const STATE = { 使用中: [tk('使用中'), 'green'], 待確認: [tk('待確認'), 'amber'], 暫停使用: [tk('暫停使用'), 'red'], 不會用到: [tk('不會用到'), ''] };
const RESULT = { 已回答: [tk('已回答'), 'green'], 答不了: [tk('答不了'), 'amber'], 被攔截: [tk('被攔截'), 'red'], 問實時數據: [tk('問實時數據'), 'blue'], 多義: [tk('多義'), 'blue'], 超限: [tk('超限'), ''] };
const KIND = { doc: tk('文檔'), subject: tk('主體') };
const TABS = [['overview', tk('概覽')], ['scope', tk('開放範圍')], ['page', tk('頁面與回答')], ['prompt', tk('提示詞')], ['access', tk('訪問與限流')], ['trial', tk('試問')], ['records', tk('對話記錄')]];
const LANGS = [['zh-TW', '繁體中文'], ['zh-CN', '简体中文'], ['en', 'English']];
// 缺口原因是服務端寫入的固定措辭：登記在這裡，td() 才找得到譯文
export const GAP_REASONS = [tk('對外問答答不了'), tk('對外問答：後台記為缺口')];
const FEEDBACK_REASON = { not_answered: tk('沒回答我的問題'), unclear: tk('看不懂'), wrong: tk('內容不對'), other: tk('其他') };
const ASSERTION_TYPES = ['定義', '規則', '約束', '事實'];
const PROMPT_FIELDS = [['role', tk('角色'), 3], ['style', tk('風格'), 4], ['extra', tk('補充要求'), 4], ['unanswerable', tk('答不了時說'), 2], ['realtime', tk('問實時數據時說'), 2], ['pending', tk('未驗證內容的標註'), 1]];

// 提示詞變數三種寫法都認（public-prompt.js）；按介面語言顯示
const PROMPT_VARS = { 'zh-TW': '{頁面標題}、{受眾}、{答案長度}、{聯繫方式}', 'zh-CN': '{页面标题}、{受众}、{答案长度}、{联系方式}', en: '{title}, {audience}, {length}, {contact}' };

let C = null;
let ME = null;
const can = s => !!ME?.scopes?.includes(s);
const sp = (map, k) => (map[k] ? pill(t(map[k][0]), map[k][1]) : pill(k));
const splitList = v => String(v || '').split(/[\n,，、]+/).map(s => s.trim()).filter(Boolean);
const splitLines = v => String(v || '').split('\n').map(s => s.trim()).filter(Boolean);
const who = b => (b ? `${esc(b.name || b.id)}${b.at ? ` <span class="cell-sub">${esc(fmtTime(b.at))}</span>` : ''}` : '—');
const viaText = via => (via || []).map(v => (v.startsWith('tag:') ? t('標籤 {tag}', { tag: v.slice(4) }) : v.startsWith('folder:') ? t('文件夾 {folder}', { folder: v.slice(7) }) : v === 'include' ? t('單獨加入') : v)).join(t('、'));

/** 誰能看到這一頁：管理員，或持有 qa:read 的人（人類負責人自帶）。 */
export const canSeePublicQa = me => !!me && (me.isAdmin || (me.scopes || []).includes('qa:read'));

/** 對外答案的簡單排版：和對外頁面一樣只認段落、列表和粗體，不出鏈接。 */
export function renderPublicAnswer(text) {
  const out = [];
  const inline = s => esc(s).replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  for (const block of String(text || '').replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    let list = null;
    let para = [];
    const flushPara = () => { if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; };
    const flushList = () => { if (list) out.push(`<${list.tag}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; };
    for (const l of lines) {
      const ol = /^\d+[.、)]\s*(.+)$/.exec(l);
      const ul = /^[-*·•]\s+(.+)$/.exec(l);
      if (ol || ul) {
        flushPara();
        const tg = ol ? 'ol' : 'ul';
        if (list && list.tag !== tg) flushList();
        list ||= { tag: tg, items: [] };
        list.items.push((ol || ul)[1]);
      } else { flushList(); para.push(l); }
    }
    flushPara();
    flushList();
  }
  return out.join('');
}

// ------------------------------------------------------------------ 其他頁面上的標記
/** 主體頁、文檔頁：這些內容在哪些對外問答服務裡（作者要知道內容會公開）。沒有權限或沒有服務時返回空字串。 */
export async function qaMembershipHtml(id) {
  let m;
  try { m = (await get(`${API}/membership?ids=${encodeURIComponent(id)}`))[id] || []; } catch { return ''; }
  if (!m.length) return '';
  return `<div class="notice qa-membership">${esc(t('這份內容在對外問答裡，外部的人會看到：'))} ${m.map(x => `<a href="#public-qa/${esc(x.id)}/scope">${esc(x.name)}</a> ${sp(STATE, x.state)}${x.excludedSections?.length ? ` <span class="muted">${esc(t('不對外的章節：{list}', { list: x.excludedSections.join(t('、')) }))}</span>` : ''}`).join('；')}</div>`;
}

/** 健康指標頁的小卡片：上線的服務、今天的提問、待確認。 */
export async function publicQaDashboardPanel(me) {
  if (!canSeePublicQa(me)) return '';
  let rows;
  try { rows = await get(API); } catch { return ''; }
  if (!rows.length) return '';
  const live = rows.filter(r => r.status === '上線');
  const today = rows.reduce((n, r) => n + r.today, 0);
  const pending = rows.reduce((n, r) => n + r.pending, 0);
  return panel(t('對外問答'), table([t('服務'), t('狀態'), '#' + t('今天'), t('7 天回答率'), '#' + t('待確認')], rows.map(r => `<tr><td><a href="#public-qa/${esc(r.id)}">${esc(r.name)}</a></td><td>${sp(STATUS, r.status)}</td><td class="numeric">${r.today}</td><td>${pct(r.answerRate)}</td><td class="numeric">${r.pending ? `<a class="badge amber" href="#public-qa/${esc(r.id)}/scope?state=待確認">${r.pending}</a>` : 0}</td></tr>`)), `<small class="muted">${esc(t('上線 {live} 個 · 今天 {today} 問 · 待確認 {pending} 項', { live: live.length, today, pending }))}</small>`);
}

// ------------------------------------------------------------------ 頁面
export function registerPublicQaPages(PAGES, ctx) {
  C = ctx;
  PAGES['public-qa'] = async r => {
    ME = await get(`${API}/me`).catch(err => { if (err.status === 403) return null; throw err; });
    if (!ME) {
      C.content().innerHTML = `<p class="notice warn">${esc(t('需要對外問答權限（qa:read）：請管理員在「API 金鑰」頁授予。'))}</p>`;
      return;
    }
    const [id, tab] = String(r.param || '').split('?')[0].split('/');
    if (!id) return listPage();
    return servicePage(id, TABS.some(([k]) => k === tab) ? tab : 'overview');
  };
}

const hashQuery = () => new URLSearchParams(location.hash.split('?')[1] || '');
const portNotice = pq => (pq?.enabled ? '' : `<p class="notice warn" style="margin-bottom:12px">${esc(t('對外端口沒有啟用：伺服器要設定環境變數 PUBLIC_QA_PORT（建議，獨立端口）或 PUBLIC_QA_MODE=path（與後台同一端口，掛在 /qa 下）。沒有啟用時可以建服務、配置和試問，但不能上線。'))}</p>`);

async function listPage() {
  const res = await fetch(API, { credentials: 'same-origin' }).then(x => x.json());
  const rows = res.data || [];
  C.setActions(can('qa:manage') ? `<button class="button primary" id="qa-new">${t('新建服務')}</button>` : '');
  const linkCell = r => (r.url ? `<a class="mono" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.url)}</a>` : `<span class="mono muted">/${esc(r.slug)}</span>`);
  C.content().innerHTML = `${portNotice(res.publicQa)}<p class="notice" style="margin-bottom:12px">${esc(t('對外問答是給外部非專業人員用的獨立頁面：只用你明確開放的內容回答，答案不帶任何內部鏈接、ID 或系統名稱。和知識庫沒有互相鏈接；設定、範圍和記錄都在這裡管理，也可以經 API 管理（權限 qa:read、qa:manage、qa:confirm）。'))}</p>${panel(t('對外問答服務（{n}）', { n: rows.length }), table([t('名稱'), t('鏈接'), t('狀態'), t('訪問'), '#' + t('今天'), '#' + t('7 天'), t('回答率'), t('有用率'), t('範圍'), t('最近提問')], rows.map(r => `<tr><td><a href="#public-qa/${esc(r.id)}">${esc(r.name)}</a><span class="cell-sub mono">${esc(r.id)}</span></td><td>${linkCell(r)}</td><td>${sp(STATUS, r.status)}</td><td>${r.accessMode === 'code' ? esc(t('訪問碼')) : esc(t('公開'))}</td><td class="numeric">${r.today}</td><td class="numeric">${r.week}</td><td>${pct(r.answerRate)}</td><td>${pct(r.helpfulRate)}</td><td>${esc(t('使用中 {n}', { n: r.inUse }))}${r.pending ? ` ${pill(t('待確認 {n}', { n: r.pending }), 'amber')}` : ''}${r.errors ? ` ${pill(t('錯誤 {n}', { n: r.errors }), 'red')}` : ''}</td><td>${r.lastAt ? ago(r.lastAt) : '—'}</td></tr>`), t('還沒有對外問答服務')))}`;
  $('#qa-new')?.addEventListener('click', newServiceDialog);
}

function newServiceDialog() {
  modal(t('新建對外問答服務'), `<p class="notice">${esc(t('新服務是草稿：預設開放貼了「公開問答」標籤的文檔和主體，新內容要確認後才會用；訪問方式預設是訪問碼。'))}</p><div class="field-pair">${field(t('名稱（後台看）'), input('name', '', `required placeholder="${esc(t('例如：庫存口徑問答'))}"`))}${field(t('鏈接名'), input('slug', '', 'required placeholder="inventory" pattern="[a-z0-9-]{3,32}"'), t('小寫字母、數字和 -，3～32 字'))}</div>${field(t('頁面標題（外部的人看）'), input('title', '', `placeholder="${esc(t('留空用名稱'))}"`))}${field(t('受眾'), input('audience', '', `placeholder="${esc(t('例如：門店店員、供應商'))}"`))}${field(t('聯繫方式'), input('contact', '', `placeholder="${esc(t('答不了時告訴對方找誰，例如客服電話'))}"`))}`, {
    label: t('建立'),
    run: async () => {
      const box = $('#dialog-content');
      const val = n => $(`[name=${n}]`, box).value.trim();
      const res = await post(API, { name: val('name'), slug: val('slug'), audience: val('audience'), page: { ...(val('title') ? { title: val('title') } : {}), contact: val('contact') } });
      location.hash = `public-qa/${res.data.id}/scope`;
    }
  });
}

// ------------------------------------------------------------------ 服務頁
async function servicePage(id, tab) {
  const svc = await get(`${API}/${encodeURIComponent(id)}`);
  const st = { svc };
  const status = svc.status;
  const actions = [];
  if (can('qa:manage')) {
    if (status !== '上線') actions.push(`<button class="button primary" id="qa-launch">${status === '暫停' ? t('恢復上線') : t('act|上線')}</button>`);
    else actions.push(`<button class="button" id="qa-pause">${t('act|暫停')}</button>`);
    if (!svc.everLive) actions.push(`<button class="button danger" id="qa-delete">${t('刪除草稿')}</button>`);
  }
  C.setActions(actions.join(''));
  const link = svc.url ? `<span class="copy-row qa-link"><code>${esc(svc.url)}</code><button class="button" id="qa-copy">${t('複製')}</button><a class="button" href="${esc(svc.url)}" target="_blank" rel="noopener noreferrer">${t('打開')}</a></span>` : `<span class="muted">${esc(t('對外端口沒有啟用，還沒有鏈接'))}</span>`;
  C.content().innerHTML = `<section class="panel qa-head"><div class="panel-body"><div class="qa-title"><strong>${esc(svc.name)}</strong> ${sp(STATUS, status)} <span class="mono muted">${esc(svc.id)}</span>${svc.access.mode === 'code' ? ` ${pill(t('訪問碼'), 'blue')}` : ` ${pill(t('公開'), 'blue')}`}</div>${link}</div><nav class="qa-tabs" role="tablist">${TABS.map(([k, label]) => `<a role="tab" href="#public-qa/${esc(svc.id)}/${k}" class="${k === tab ? 'on' : ''}" aria-selected="${k === tab}">${t(label)}</a>`).join('')}</nav></section><div id="qa-tab" style="margin-top:12px"></div>`;
  $('#qa-copy')?.addEventListener('click', () => copy(svc.url));
  $('#qa-launch')?.addEventListener('click', () => launchDialog(svc));
  $('#qa-pause')?.addEventListener('click', () => modal(t('暫停服務'), `<p class="notice warn">${esc(t('暫停後對外頁面顯示「服務暫停」，不再回答；設定和記錄都保留，可以隨時恢復。'))}</p>`, { label: t('act|暫停'), run: async () => { await post(`${API}/${svc.id}/status`, { status: '暫停' }); C.render(); } }));
  $('#qa-delete')?.addEventListener('click', () => modal(t('刪除草稿'), `<p class="notice warn">${esc(t('刪除這個從未上線的服務：設定、訪問碼和試問記錄都會刪除（設定的歷史仍在知識倉庫的提交裡）。'))}</p>`, { label: t('刪除'), run: async () => { await del(`${API}/${svc.id}`); location.hash = 'public-qa'; } }));
  const box = $('#qa-tab');
  await TAB_RENDER[tab](box, st);
}

async function launchDialog(svc) {
  const check = (await post(`${API}/${svc.id}/status`, { status: '上線', dryRun: true })).data;
  const li = (list, cls) => list.map(p => `<li class="${cls}">${esc(p.message)}</li>`).join('');
  modal(t('上線前檢查'), `${check.ok ? `<p class="notice success">${esc(t('必須項都通過了。上線後外部的人打開鏈接就能提問。'))}</p>` : `<p class="notice warn">${esc(t('還有必須項沒通過，先處理再上線：'))}</p>`}${check.problems.length ? `<ul class="qa-check">${li(check.problems, 'err')}</ul>` : ''}${check.hints.length ? `<h3 style="margin-top:10px">${t('建議')}</h3><ul class="qa-check">${li(check.hints, 'warn')}</ul>` : ''}`, check.ok ? { label: t('act|上線'), run: async () => { const r = await post(`${API}/${svc.id}/status`, { status: '上線' }); toast(t('已上線')); for (const h of r.data.hints || []) toast(h.message, 6000); C.render(); } } : null);
}

/** PATCH 服務設定：附讀到的 etag；別人先改了（409 stale_service）時提示重新載入。 */
async function save(st, body, extra = {}) {
  try {
    const r = await patch(`${API}/${st.svc.id}`, { ...body, etag: st.svc.etag, ...extra });
    st.svc = r.data;
    toast(r.changed?.length ? t('已保存') : t('沒有變化'));
    return r;
  } catch (err) {
    if (err.code === 'stale_service') { toast(t('這個服務剛被別人改過：已重新載入，請再改一次'), 6000); C.render(); return null; }
    if (err.code === 'slug_change_needs_confirm') {
      return new Promise(resolve => modal(t('修改鏈接名'), `<p class="notice warn">${esc(t('這個服務上線過：改鏈接名後，舊鏈接會失效，已分享出去的地址打不開。確定要改嗎？'))}</p>`, { label: t('確定修改'), run: async () => resolve(await save(st, body, { confirmSlug: true })) }));
    }
    throw err;
  }
}

const TAB_RENDER = { overview: overviewTab, scope: scopeTab, page: pageTab, prompt: promptTab, access: accessTab, trial: trialTab, records: recordsTab };

// ---- 概覽
async function overviewTab(box, st) {
  const svc = st.svc;
  const [stats, check, scope] = await Promise.all([get(`${API}/${svc.id}/stats?days=14`), svc.status === '上線' ? null : get(`${API}/${svc.id}/launch-check`), get(`${API}/${svc.id}/scope`)]);
  const s = stats.totals;
  const stat = (label, value, sub) => `<section class="panel stat"><small>${esc(label)}</small><div class="value">${value}</div><p>${esc(sub)}</p></section>`;
  const max = Math.max(1, ...stats.days.map(d => d.asks));
  const bars = stats.days.map(d => `<div class="qa-day" title="${esc(`${d.date}：${t('{n} 問，回答 {a}', { n: d.asks, a: d.answered })}`)}"><i style="height:${(d.asks / max) * 100}%"></i><b style="height:${(d.answered / max) * 100}%"></b><small>${esc(d.date.slice(5))}</small></div>`).join('');
  const checkPanel = check ? panel(t('上線前檢查'), `<div class="panel-body"><ul class="qa-check">${check.problems.map(p => `<li class="err">${esc(p.message)}</li>`).join('')}${check.hints.map(p => `<li class="warn">${esc(p.message)}</li>`).join('')}${check.ok ? `<li class="ok">${esc(t('必須項都通過了，可以上線'))}</li>` : ''}</ul></div>`) : '';
  box.innerHTML = `<div class="four-col" style="margin-bottom:12px">${stat(t('今天提問'), stats.today.asks, t('回答率 {rate}', { rate: pct(stats.today.answerRate) }))}${stat(t('14 天提問'), s.asks, t('回答 {a} · 答不了 {u} · 超限 {l}', { a: s.answered, u: s.unanswered, l: s.limited }))}${stat(t('有用率'), pct(s.helpfulRate), t('有用 {h} · 沒用 {u}', { h: s.helpful, u: s.unhelpful }))}${stat(t('開放範圍'), scope.counts.inUse, t('待確認 {p} · 錯誤 {e}', { p: scope.counts.pending, e: scope.counts.errors }))}</div>
  <div class="two-col"><div class="stack">${panel(t('每天提問（深色為已回答）'), `<div class="panel-body"><div class="qa-days">${bars}</div><p class="muted" style="font-size:12px;margin-top:8px">${esc(t('14 天裡：問實時數據 {r} 次 · 被攔截 {b} 次 · 多義 {a} 次 · 模型用量 {k} tokens', { r: s.realtime, b: s.blocked, a: s.ambiguous, k: s.tokens }))}</p></div>`)}${panel(t('答不了最多的問題'), table([t('問題'), '#' + t('次數'), t('最近'), ''], stats.topUnanswered.map(u => `<tr><td class="wrap">${esc(u.question)}</td><td class="numeric">${u.count}</td><td>${ago(u.lastAt)}</td><td><a class="text-btn" href="#public-qa/${esc(svc.id)}/records?open=${esc(u.recordId)}">${t('看記錄')}</a></td></tr>`), t('最近沒有答不了的問題')))}</div>
  <div class="stack">${checkPanel}${panel(t('用得最多的內容'), table([t('內容'), '#' + t('次數')], stats.topSources.map(x => `<tr><td>${idLink(x.id, x.label)}<span class="cell-sub">${esc(t(KIND[x.kind] || x.kind))}</span></td><td class="numeric">${x.count}</td></tr>`), t('還沒有被用到的內容')))}${panel(t('設定摘要'), `<div class="panel-body"><dl class="kv"><dt>${t('頁面標題')}</dt><dd>${esc(svc.page.title)}</dd><dt>${t('受眾')}</dt><dd>${esc(svc.audience || '—')}</dd><dt>${t('聯繫方式')}</dt><dd>${esc(svc.page.contact || '—')}</dd><dt>${t('語言')}</dt><dd>${esc(svc.page.languages.join(' / '))}</dd><dt>${t('訪問')}</dt><dd>${svc.access.mode === 'code' ? esc(t('訪問碼')) : esc(t('公開'))} · ${esc(t('每個 IP 每分鐘 {m} 次、每天 {d} 次；全服務每天 {c} 次', { m: svc.access.perIpPerMinute, d: svc.access.perIpPerDay, c: svc.access.dailyCap }))}</dd><dt>${t('更新')}</dt><dd>${esc(fmtTime(svc.updatedAt))}</dd></dl></div>`)}</div></div>`;
}

// ---- 開放範圍
async function scopeTab(box, st) {
  const svc = st.svc;
  const want = hashQuery().get('state');
  const data = await get(`${API}/${svc.id}/scope`);
  const sc = svc.scope;
  const filter = { state: want && STATE[want] ? want : '' };
  const manage = can('qa:manage');
  const ro = manage ? '' : 'disabled';
  const exSections = Object.entries(sc.docs.excludeSections || {}).map(([k, v]) => `${k}: ${v.join('、')}`).join('\n');
  const rules = `<form id="qa-rules" class="panel-body qa-rules">
    <h3>${t('文檔')}</h3>
    <div class="field-pair">${field(t('標籤（貼了任一個就進範圍）'), input('docTags', sc.docs.tags.join('、'), ro))}${field(t('文件夾'), input('docFolders', sc.docs.folders.join('、'), `${ro} placeholder="${esc(t('例如：口徑/庫存'))}"`))}</div>
    <div class="field-pair">${field(t('單獨加入（文檔 ID）'), input('docInclude', sc.docs.include.join('、'), `${ro} placeholder="DOC-0001"`))}${field(t('單獨排除（文檔 ID）'), input('docExclude', sc.docs.exclude.join('、'), ro))}</div>
    <div class="field-pair">${field(t('整類排除的模板'), input('excludeTemplates', sc.docs.excludeTemplates.join('、'), ro), t('預設排除設計文檔、主體手冊、用例'))}${field(t('排除的章節（每行：模板: 章節、章節）'), textarea('excludeSections', exSections, `${ro} rows="2" style="min-height:56px"`))}</div>
    <h3>${t('主體')}</h3>
    <div class="field-pair">${field(t('標籤'), input('subjTags', sc.subjects.tags.join('、'), ro))}${field(t('單獨加入（主體 ID）'), input('subjInclude', sc.subjects.include.join('、'), `${ro} placeholder="S-INV-0012"`))}</div>
    <div class="field-pair">${field(t('單獨排除（主體 ID）'), input('subjExclude', sc.subjects.exclude.join('、'), ro))}<fieldset class="field-set"><legend>${t('開放的斷言種類')}</legend>${ASSERTION_TYPES.map(x => `<label class="check"><input type="checkbox" name="atype" value="${esc(x)}" ${sc.subjects.assertionTypes.includes(x) ? 'checked' : ''} ${ro}> ${esc(x)}</label>`).join(' ')}</fieldset></div>
    <label class="check"><input type="checkbox" name="allowL1" ${sc.subjects.allowL1 ? 'checked' : ''} ${ro}> ${esc(t('也用未驗證（L1）的知識：答案會標註「僅供參考」'))}</label>
    <h3>${t('把關')}</h3>
    <label class="check"><input type="checkbox" name="confirmNew" ${sc.confirmNew ? 'checked' : ''} ${ro}> ${esc(t('新進範圍的內容，確認後才用（建議）'))}</label>
    <label class="check"><input type="checkbox" name="humanConfirmOnly" ${sc.humanConfirmOnly ? 'checked' : ''} ${ro}> ${esc(t('只接受人確認（智能體金鑰的 qa:confirm 不能批准）'))}</label>
    ${field(t('屏蔽詞（出現就不用、答案裡出現就攔下）'), input('blockedTerms', sc.blockedTerms.join('、'), `${ro} placeholder="${esc(t('例如：內部系統名、供應商代號'))}"`))}
    ${manage ? `<div class="actions" style="margin-top:10px"><button class="button primary">${t('保存規則')}</button><small class="muted">${esc(t('關掉「確認後才用」或「只接受人確認」只限管理員'))}</small></div>` : ''}
  </form>`;
  const counts = data.counts;
  box.innerHTML = `<div class="qa-scope"><div>${panel(t('範圍規則'), rules)}</div><div>${panel(t('範圍內容'), `<div class="toolbar"><div class="segmented" id="qa-state">${['', '待確認', '使用中', '暫停使用', '不會用到'].map(s => `<button type="button" data-state="${esc(s)}" class="${filter.state === s ? 'active' : ''}">${s ? esc(t(STATE[s][0])) : esc(t('全部'))} <small>${s ? data.items.filter(i => i.state === s).length : data.items.length}</small></button>`).join('')}</div><span class="muted" style="font-size:12px">${esc(t('使用中：文檔 {d} · 主體 {s} · 斷言 {a}', { d: counts.docs['使用中'], s: counts.subjects['使用中'], a: counts.assertions }))}${counts.errors ? ` · ${esc(t('錯誤 {n}', { n: counts.errors }))}` : ''}</span></div><div id="qa-sel" class="qa-selbar" hidden></div><div id="qa-items"></div>`)}</div></div>`;
  const draw = () => {
    const rows = data.items.filter(i => !filter.state || i.state === filter.state);
    $('#qa-items').innerHTML = table(['', t('內容'), t('狀態'), t('對外體檢'), t('確認')], rows.map(i => {
      const pick = (i.state === '待確認' && !i.errors && can('qa:confirm')) || (i.state === '使用中' && (can('qa:manage') || can('qa:confirm')));
      const lint = i.lint.length ? i.lint.slice(0, 3).map(l => `<span class="${l.level === 'error' ? 'err' : 'warn'}">${esc(l.code)} ${esc(l.message)}</span>`).join('<br>') + (i.lint.length > 3 ? `<br><span class="muted">${esc(t('還有 {n} 項', { n: i.lint.length - 3 }))}</span>` : '') : `<span class="ok">${esc(t('沒有問題'))}</span>`;
      const sub = i.kind === 'doc' ? `${esc(i.templateName || i.template || '')}${i.version ? ` · v${esc(i.version)}` : ''}${i.excludedSections?.length ? ` · ${esc(t('不對外：{list}', { list: i.excludedSections.join(t('、')) }))}` : ''}` : `${esc(i.type || '')} · ${esc(t('斷言 {a}、關係 {r}', { a: i.assertions, r: i.relations }))}`;
      const entered = i.enteredBy ? t('{via}，{who}', { via: viaText(i.via), who: i.enteredBy.name || i.enteredBy.id || '' }) : viaText(i.via);
      return `<tr><td class="check-cell">${pick ? `<input type="checkbox" data-pick="${esc(i.id)}" aria-label="${esc(i.id)}">` : ''}</td><td class="wrap qa-item"><span class="badge">${esc(t(KIND[i.kind]))}</span> ${idLink(i.id, i.label)}<span class="cell-sub">${sub}</span><span class="cell-sub">${esc(entered)}</span><button class="text-btn" data-peek="${esc(i.id)}">${t('對外看到的樣子')}</button></td><td>${sp(STATE, i.state)}${i.reason ? `<span class="cell-sub">${esc(i.reason)}</span>` : ''}${i.held ? `<span class="cell-sub">${esc(t('已撤下：{who}', { who: i.held.name || i.held.id }))}</span>` : ''}</td><td class="wrap qa-lint">${lint}</td><td>${i.confirmed ? who({ name: i.confirmed.by?.name || i.confirmed.by?.id, at: i.confirmed.at }) + (i.confirmed.method === 'delegated' ? ` ${pill(t('授權確認'), 'amber')}` : '') : '—'}</td></tr>`;
    }), t('沒有相符的內容'));
    syncSel();
  };
  const picked = () => $$('#qa-items input[data-pick]:checked').map(b => data.items.find(i => i.id === b.dataset.pick));
  const syncSel = () => {
    const list = picked();
    const bar = $('#qa-sel');
    bar.hidden = !list.length;
    if (!list.length) return;
    const toConfirm = list.filter(i => i.state === '待確認');
    const toRevoke = list.filter(i => i.state === '使用中');
    bar.innerHTML = `<span>${esc(t('已選 {n} 項', { n: list.length }))}</span><span class="grow"></span>${toConfirm.length && can('qa:confirm') ? `<button class="button primary" id="qa-confirm">${esc(t('批准公開（{n}）', { n: toConfirm.length }))}</button>` : ''}${toRevoke.length ? `<button class="button danger" id="qa-revoke">${esc(t('撤下（{n}）', { n: toRevoke.length }))}</button>` : ''}`;
    $('#qa-confirm')?.addEventListener('click', () => confirmDialog(svc, toConfirm));
    $('#qa-revoke')?.addEventListener('click', () => revokeDialog(svc, toRevoke));
  };
  $('#qa-state').onclick = e => { const b = e.target.closest('button[data-state]'); if (!b) return; filter.state = b.dataset.state; $$('#qa-state button').forEach(x => x.classList.toggle('active', x === b)); draw(); };
  $('#qa-items').onchange = e => { if (e.target.matches('[data-pick]')) syncSel(); };
  $('#qa-items').onclick = e => { const b = e.target.closest('[data-peek]'); if (b) peekDialog(svc, b.dataset.peek); };
  $('#qa-rules').onsubmit = async e => {
    e.preventDefault();
    const f = e.target;
    const v = n => f.elements[n].value;
    const exMap = {};
    for (const line of splitLines(v('excludeSections'))) {
      const m = /^(TPL-\d+)\s*[:：]\s*(.+)$/.exec(line);
      if (!m) return showError(new Error(t('排除的章節每行寫成「模板: 章節、章節」，例如 TPL-0004: 數據來源')), f);
      exMap[m[1]] = splitList(m[2]);
    }
    try {
      await save(st, { scope: {
        docs: { tags: splitList(v('docTags')), folders: splitList(v('docFolders')), include: splitList(v('docInclude')), exclude: splitList(v('docExclude')), excludeTemplates: splitList(v('excludeTemplates')), excludeSections: exMap },
        subjects: { tags: splitList(v('subjTags')), include: splitList(v('subjInclude')), exclude: splitList(v('subjExclude')), assertionTypes: $$('input[name=atype]:checked', f).map(x => x.value), allowL1: f.elements.allowL1.checked },
        confirmNew: f.elements.confirmNew.checked, humanConfirmOnly: f.elements.humanConfirmOnly.checked, blockedTerms: splitList(v('blockedTerms'))
      } });
      C.render();
    } catch (err) { showError(err, f); }
  };
  draw();
}

/** 對外看到的樣子：哪些章節、斷言會用，改寫和刪去了什麼。批准公開時要附這裡讀到的 reviewVersion。 */
async function peekDialog(svc, itemId) {
  const v = await get(`${API}/${svc.id}/scope/${encodeURIComponent(itemId)}`);
  const lint = v.lint.length ? `<ul class="qa-check">${v.lint.map(l => `<li class="${l.level === 'error' ? 'err' : 'warn'}">${esc(l.code)}${l.where ? ` · ${esc(l.where)}` : ''} ${esc(l.message)}</li>`).join('')}</ul>` : '';
  let body;
  if (v.kind === 'doc') {
    body = v.sections.map(s => (s.used ? `<h4>${esc(s.heading || t('（開頭）'))}${s.example ? ` ${pill(t('示例'))}` : ''}</h4><div class="qa-peek-text">${renderPublicAnswer(s.text)}</div>` : `<h4 class="off">${esc(s.heading || t('（開頭）'))}</h4><div class="qa-off">${esc(t('不對外：{reason}', { reason: s.reason }))}</div>`)).join('');
    if (v.rewrites?.length) body += `<h4>${t('改寫')}</h4><ul>${v.rewrites.map(r => `<li><span class="qa-del">${esc(r.from)}</span> → <span class="qa-rw">${esc(r.to)}</span></li>`).join('')}</ul>`;
    if (v.removed?.length) body += `<h4>${t('刪去')}</h4><ul>${v.removed.map(r => `<li><span class="qa-del">${esc(r.text)}</span> <span class="muted">${esc(r.reason)}</span></li>`).join('')}</ul>`;
  } else {
    body = `${v.definition ? `<h4${v.definition.used ? '' : ' class="off"'}>${t('定義')}</h4>${v.definition.used ? `<p>${esc(v.definition.text)}</p>` : `<div class="qa-off">${esc(v.definition.reason || t('不對外'))}</div>`}` : ''}<h4>${t('斷言')}</h4><ul>${v.assertions.map(a => `<li${a.used ? '' : ' class="muted"'}><span class="mono">${esc(a.id)}</span> ${esc(a.type)} ${esc(a.level)}${t('：')}${a.used ? esc(a.text) : `<span class="qa-off">${esc(a.reason)}</span>`}${a.pending ? ` ${pill(t('待確認'), 'amber')}` : ''}</li>`).join('') || `<li class="muted">${t('沒有斷言')}</li>`}</ul>${v.relations?.length ? `<h4>${t('關係')}</h4><ul>${v.relations.map(r => `<li>${esc(r.text)}</li>`).join('')}</ul>` : ''}`;
  }
  const canConfirm = v.state === '待確認' && !v.lint.some(l => l.level === 'error') && can('qa:confirm');
  modal(t('{name} 對外看到的樣子', { name: v.title || v.name }), `<p class="muted" style="font-size:12px">${sp(STATE, v.state)} ${esc(viaText(v.via))}${v.reason ? ` · ${esc(v.reason)}` : ''} · ${esc(t('審閱版本 {v}', { v: v.reviewVersion }))}</p>${lint}<div class="qa-peek">${body}</div>${v.confirmed ? `<p class="muted" style="font-size:12px;margin-top:8px">${esc(t('批准：{who}，{time}', { who: v.confirmed.by?.name || v.confirmed.by?.id || '', time: fmtTime(v.confirmed.at) }))}</p>` : ''}`, canConfirm ? { label: t('批准公開'), run: async () => { await post(`${API}/${svc.id}/scope/confirm`, { items: [{ id: v.id, reviewVersion: v.reviewVersion }] }); toast(t('已批准公開 {id}', { id: v.id })); C.render(); } } : null, { wide: true });
}

function confirmDialog(svc, items) {
  modal(t('批准公開（{n} 項）', { n: items.length }), `<p class="notice warn">${esc(t('批准後這些內容會出現在對外答案裡。請先看過「對外看到的樣子」。'))}</p><ul>${items.map(i => `<li>${esc(t(KIND[i.kind]))} ${esc(i.label)} <span class="mono muted">${esc(i.id)}</span></li>`).join('')}</ul>${field(t('說明（選填）'), input('note'))}`, {
    label: t('批准公開'),
    run: async () => {
      await post(`${API}/${svc.id}/scope/confirm`, { items: items.map(i => ({ id: i.id, reviewVersion: i.reviewVersion })), note: $('#dialog-content [name=note]').value });
      toast(t('已批准公開 {n} 項', { n: items.length }));
      C.render();
    }
  });
}

function revokeDialog(svc, items) {
  modal(t('撤下（{n} 項）', { n: items.length }), `<p class="notice warn">${esc(t('撤下後立即不再用於回答，回到待確認；要再用需要重新批准。'))}</p><ul>${items.map(i => `<li>${esc(i.label)} <span class="mono muted">${esc(i.id)}</span></li>`).join('')}</ul>${field(t('原因（選填）'), input('note'))}`, {
    label: t('撤下'),
    run: async () => {
      await post(`${API}/${svc.id}/scope/revoke`, { ids: items.map(i => i.id), note: $('#dialog-content [name=note]').value });
      toast(t('已撤下 {n} 項', { n: items.length }));
      C.render();
    }
  });
}

// ---- 頁面與回答
async function pageTab(box, st) {
  const svc = st.svc;
  const p = svc.page;
  const a = svc.answer;
  const ro = can('qa:manage') ? '' : 'disabled';
  box.innerHTML = `<form id="qa-page" class="two-col"><div class="stack">${panel(t('頁面'), `<div class="panel-body">
    <div class="field-pair">${field(t('名稱（後台看）'), input('name', svc.name, `required ${ro}`))}${field(t('鏈接名'), input('slug', svc.slug, `required ${ro}`), svc.everLive ? t('上線過：改了舊鏈接會失效') : t('小寫字母、數字和 -，3～32 字'))}</div>
    ${field(t('頁面標題'), input('title', p.title, ro))}
    ${field(t('受眾'), input('audience', svc.audience, `${ro} placeholder="${esc(t('例如：門店店員、供應商'))}"`), t('會寫進提示詞，讓答案說對方聽得懂的話'))}
    ${field(t('歡迎語'), textarea('welcome', p.welcome, `${ro} rows="2" style="min-height:56px;font-family:inherit"`))}
    ${field(t('建議問題（每行一個，最多 6 個）'), textarea('suggestions', p.suggestions.join('\n'), `${ro} rows="4" style="min-height:90px;font-family:inherit"`))}
    ${field(t('聯繫方式'), input('contact', p.contact, ro), t('答不了時告訴對方找誰'))}
    ${field(t('免責聲明'), input('disclaimer', p.disclaimer, ro))}
    <div class="field-pair">${field(t('主色'), input('color', p.color, `type="color" ${ro}`))}${field(t('預設語言'), select('defaultLanguage', LANGS, p.defaultLanguage, ro))}</div>
    <fieldset class="field-set"><legend>${t('頁面語言')}</legend>${LANGS.map(([k, n]) => `<label class="check"><input type="checkbox" name="lang" value="${k}" ${p.languages.includes(k) ? 'checked' : ''} ${ro}> ${esc(n)}</label>`).join(' ')}</fieldset>
  </div>`)}</div><div class="stack">${panel(t('回答'), `<div class="panel-body">
    ${field(t('答案長度（字，大約）'), input('length', a.length, `type="number" min="50" max="600" ${ro}`))}
    ${field(t('來源'), select('citations', [['names', t('列出內容名稱（不帶鏈接）')], ['none', t('不列來源')]], a.citations, ro))}
    ${field(t('追問時記住前幾輪'), input('followUps', a.followUps, `type="number" min="0" max="5" ${ro}`), t('0 表示每個問題獨立回答'))}
    <label class="check"><input type="checkbox" name="recordGaps" ${a.recordGaps ? 'checked' : ''} ${ro}> ${esc(t('答不了的問題記為知識缺口（來源標「對外」）'))}</label>
  </div>`)}${can('qa:manage') ? `<div class="actions"><button class="button primary">${t('保存')}</button></div>` : ''}${panel(t('手機預覽'), `<div class="panel-body"><div class="qa-phone" id="qa-phone"></div><p class="muted" style="font-size:11px;margin-top:6px">${esc(t('示意：邊改邊看；實際頁面以對外鏈接為準。'))}</p></div>`)}</div></form>`;
  const preview = () => {
    const f = $('#qa-page');
    const v = n => f.elements[n].value.trim();
    const phone = $('#qa-phone');
    phone.style.setProperty('--qa-color', /^#[0-9a-f]{6}$/i.test(f.elements.color.value) ? f.elements.color.value : '#1F6FEB');
    phone.innerHTML = `<div class="qa-ph-top">${esc(v('title') || v('name'))}</div><div class="qa-ph-body"><div class="qa-ph-bubble">${esc(v('welcome') || t('你好！有什麼可以幫你？'))}</div>${splitLines(f.elements.suggestions.value).slice(0, 6).map(q => `<span class="qa-ph-chip">${esc(q)}</span>`).join('')}</div><div class="qa-ph-input">${esc(t('輸入問題…'))}</div><div class="qa-ph-foot">${esc(v('disclaimer'))}${v('contact') ? ` · ${esc(v('contact'))}` : ''}</div>`;
  };
  $('#qa-page').addEventListener('input', preview);
  preview();
  $('#qa-page').onsubmit = async e => {
    e.preventDefault();
    const f = e.target;
    const v = n => f.elements[n].value;
    try {
      await save(st, {
        name: v('name').trim(), slug: v('slug').trim(), audience: v('audience').trim(),
        page: { title: v('title').trim(), welcome: v('welcome').trim(), suggestions: splitLines(v('suggestions')), contact: v('contact').trim(), disclaimer: v('disclaimer').trim(), color: v('color'), languages: $$('input[name=lang]:checked', f).map(x => x.value), defaultLanguage: v('defaultLanguage') },
        answer: { length: Number(v('length')), citations: v('citations'), followUps: Number(v('followUps')), recordGaps: f.elements.recordGaps.checked }
      });
      C.render();
    } catch (err) { showError(err, f); }
  };
}

// ---- 提示詞
async function promptTab(box, st) {
  const svc = st.svc;
  let view = await get(`${API}/${svc.id}/prompt`);
  const ro = can('qa:manage') ? '' : 'disabled';
  const c = view.custom;
  const termsText = Object.entries(c.terms || {}).map(([k, v]) => `${k} = ${v}`).join('\n');
  box.innerHTML = `<div class="two-col"><form id="qa-prompt" class="stack">${panel(t('定制'), `<div class="panel-body"><p class="muted" style="font-size:12px;margin-bottom:10px">${esc(t('留空用預設（灰字）。可用變數：{vars}。固定規則（只用材料、不給鏈接和 ID、不說內部系統）不能改，總是放在最後。', { vars: PROMPT_VARS[locale()] || PROMPT_VARS['zh-TW'] }))}</p>
    ${PROMPT_FIELDS.map(([k, label, rows]) => field(t(label), `<textarea name="${k}" rows="${rows}" style="min-height:${rows * 22 + 12}px;font-family:inherit" placeholder="${esc(view.defaults[k] || '')}" ${ro}>${esc(c[k] || '')}</textarea>`, view.limits[k] ? t('最長約 {n} 字', { n: view.limits[k] }) : '')).join('')}
    ${field(t('用詞對照（每行：內部說法 = 對外說法）'), textarea('terms', termsText, `rows="3" style="min-height:70px;font-family:inherit" placeholder="${esc(t('例如：ATP = 可承諾量'))}" ${ro}`))}
    ${field(t('模型（留空用「自然語言」設定的模型）'), input('model', c.model || '', `placeholder="${esc(view.effective.model || '')}" ${ro}`))}
    ${field(t('測試問題（每行一個，改提示詞前後各答一次對比）'), textarea('testQuestions', (c.testQuestions || []).join('\n'), `rows="3" style="min-height:70px;font-family:inherit" ${ro}`))}
  </div>`)}<div id="qa-plint"></div><div class="actions"><button type="button" class="button" id="qa-preview">${t('預覽完整提示詞')}</button><button type="button" class="button" id="qa-compare">${t('用草稿試問對比')}</button>${can('qa:manage') ? `<button class="button primary">${t('保存')}</button>` : ''}</div></form>
    <div class="stack" id="qa-peff"></div></div><div id="qa-pcompare" style="margin-top:12px"></div>`;
  const form = $('#qa-prompt');
  const draft = () => {
    const v = n => form.elements[n].value.trim() || null;
    const terms = {};
    for (const line of splitLines(form.elements.terms.value)) {
      const m = /^(.+?)\s*[=＝→]\s*(.+)$/.exec(line);
      if (m) terms[m[1].trim()] = m[2].trim();
    }
    return { ...Object.fromEntries(PROMPT_FIELDS.map(([k]) => [k, v(k)])), terms, model: v('model'), testQuestions: splitLines(form.elements.testQuestions.value) };
  };
  const drawEffective = () => {
    const e = view.effective;
    $('#qa-plint').innerHTML = view.lint.length ? `<ul class="qa-check">${view.lint.map(l => `<li class="${l.level === 'error' ? 'err' : 'warn'}">${esc(l.code)} ${esc(l.message)}</li>`).join('')}</ul>` : '';
    $('#qa-peff').innerHTML = panel(t('實際發給模型的提示詞'), `<div class="panel-body"><p class="muted" style="font-size:12px">${esc(t('語言 {lang} · 版本 {v} · 模型 {model}', { lang: view.language, v: e.version, model: e.model || t('未配置（用規則模板）') }))}</p>${e.sections.map(s => `<h4 class="qa-sec">${esc(s.title)}${s.locked ? ` ${pill(t('固定'), 'blue')}` : s.custom ? ` ${pill(t('已定制'), 'amber')}` : ''}</h4><pre class="source">${esc(s.text)}</pre>`).join('')}<details><summary>${t('追問改寫與重答提示詞')}</summary><pre class="source">${esc(e.rewrite)}</pre><pre class="source">${esc(e.retry)}</pre></details></div>`);
  };
  drawEffective();
  $('#qa-preview').onclick = async () => {
    try { view = (await post(`${API}/${svc.id}/prompt/preview`, { prompt: draft() })).data; drawEffective(); } catch (err) { showError(err, form); }
  };
  // 編輯時即時更新右邊的全文和體檢（停手 0.6 秒後）
  let timer = null;
  form.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => $('#qa-preview')?.click(), 600); });
  $('#qa-compare').onclick = async () => {
    const d = draft();
    const qs = d.testQuestions.length ? d.testQuestions : svc.page.suggestions.slice(0, 3);
    if (!qs.length) return toast(t('先填幾個測試問題（或在「頁面與回答」填建議問題）'), 5000);
    const out = $('#qa-pcompare');
    out.innerHTML = `<div class="panel panel-body muted">${esc(t('試問中…'))}</div>`;
    try {
      const r = (await post(`${API}/${svc.id}/trial`, { questions: qs.slice(0, 10), prompt: d, compare: true })).data;
      out.innerHTML = panel(t('草稿對比（不計入統計）'), `<div class="table-scroll"><table class="qa-compare"><thead><tr><th>${t('問題')}</th><th>${t('現在的提示詞')}</th><th>${t('草稿')}</th></tr></thead><tbody>${r.results.map(x => `<tr><td class="wrap">${esc(x.question)}</td><td class="wrap">${answerCell(x.current)}</td><td class="wrap">${answerCell(x.draft || x.current)}</td></tr>`).join('')}</tbody></table></div>`);
    } catch (err) { out.innerHTML = ''; showError(err, form); }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    try { await save(st, { prompt: draft() }); view = await get(`${API}/${svc.id}/prompt`); drawEffective(); } catch (err) { showError(err, form); if (err.body?.error?.problems) { view.lint = err.body.error.problems; drawEffective(); } }
  };
}

const answerCell = x => `${sp(RESULT, x.internal.result)} <span class="muted" style="font-size:11px">${esc(x.internal.composer?.type === 'openrouter' ? x.internal.composer.model : t('規則模板'))}</span><div class="qa-answer">${renderPublicAnswer(x.public.answer || '')}</div>${x.public.sources?.length ? `<small class="muted">${esc(t('來源：{list}', { list: x.public.sources.join(t('、')) }))}</small>` : ''}`;

// ---- 訪問與限流
async function accessTab(box, st) {
  const svc = st.svc;
  const a = svc.access;
  const ro = can('qa:manage') ? '' : 'disabled';
  box.innerHTML = `<form id="qa-access" class="two-col"><div class="stack">${panel(t('訪問方式'), `<div class="panel-body">
    <label class="check"><input type="radio" name="mode" value="code" ${a.mode === 'code' ? 'checked' : ''} ${ro}> ${esc(t('訪問碼：拿到碼的人才能問（建議先用這個試點）'))}</label>
    <label class="check"><input type="radio" name="mode" value="public" ${a.mode === 'public' ? 'checked' : ''} ${ro}> ${esc(t('公開：任何人打開鏈接就能問'))}</label>
    <p class="muted" style="font-size:12px;margin:8px 0">${a.codeSet ? esc(t('訪問碼設定於 {time}；只存雜湊，忘了只能重設。', { time: fmtTime(a.codeUpdatedAt) })) : esc(t('還沒有設定訪問碼'))}</p>
    ${can('qa:manage') ? `<div class="actions"><button type="button" class="button" id="qa-regen">${t('生成新訪問碼')}</button><button type="button" class="button" id="qa-setcode">${t('自訂訪問碼')}</button></div>` : ''}
  </div>`)}</div><div class="stack">${panel(t('限流與記錄'), `<div class="panel-body">
    <div class="field-pair">${field(t('每個 IP 每分鐘'), input('perIpPerMinute', a.perIpPerMinute, `type="number" min="1" max="60" ${ro}`))}${field(t('每個 IP 每天'), input('perIpPerDay', a.perIpPerDay, `type="number" min="1" max="1000" ${ro}`))}</div>
    <div class="field-pair">${field(t('全服務每天'), input('dailyCap', a.dailyCap, `type="number" min="1" max="100000" ${ro}`), t('到了上限當天不再回答，防止費用失控'))}${field(t('對話記錄保留（天）'), input('retentionDays', a.retentionDays, `type="number" min="7" max="365" ${ro}`))}</div>
    <label class="check"><input type="checkbox" name="indexable" ${a.indexable ? 'checked' : ''} ${ro}> ${esc(t('允許搜索引擎收錄（只在上線且公開時生效）'))}</label>
    <p class="muted" style="font-size:12px;margin-top:8px">${esc(t('記錄裡不存 IP，只存當天的雜湊；手機號、郵箱、身份證號在存之前遮掉。'))}</p>
  </div>`)}${can('qa:manage') ? `<div class="actions"><button class="button primary">${t('保存')}</button></div>` : ''}</div></form>`;
  const showCode = code => {
    modal(t('訪問碼'), `<p class="notice warn">${esc(t('訪問碼只顯示這一次，請現在交給要用的人。'))}</p><div class="copy-row" style="margin-top:10px"><code>${esc(code)}</code><button class="button" id="qa-copycode">${t('複製')}</button></div>`, null);
    $('#qa-copycode').addEventListener('click', () => copy(code));
  };
  const putAccess = async body => {
    const r = await put(`${API}/${svc.id}/access`, body);
    st.svc = r.data;
    if (r.data.code && !body.code) showCode(r.data.code); else toast(t('已保存'));
    return r;
  };
  $('#qa-regen')?.addEventListener('click', () => modal(t('生成新訪問碼'), `<p class="notice warn">${esc(t('舊訪問碼立即失效；已經輸入過的人要重新輸入。'))}</p>`, { label: t('生成'), run: async () => { await putAccess({ mode: 'code', regenerate: true }); return true; } }));
  $('#qa-setcode')?.addEventListener('click', () => modal(t('自訂訪問碼'), field(t('訪問碼（4～32 個字元，不能有空白）'), input('code', '', 'required minlength="4" maxlength="32" autocomplete="off"')), { label: t('保存'), run: async () => { await putAccess({ mode: 'code', code: $('#dialog-content [name=code]').value }); toast(t('訪問碼已更新')); } }));
  $('#qa-access').onsubmit = async e => {
    e.preventDefault();
    const f = e.target;
    const n = k => Number(f.elements[k].value);
    try {
      await putAccess({ mode: $$('input[name=mode]', f).find(x => x.checked)?.value, perIpPerMinute: n('perIpPerMinute'), perIpPerDay: n('perIpPerDay'), dailyCap: n('dailyCap'), retentionDays: n('retentionDays'), indexable: f.elements.indexable.checked });
      C.render();
    } catch (err) { showError(err, f); }
  };
}

// ---- 試問
async function trialTab(box, st) {
  const svc = st.svc;
  const session = { id: null };
  box.innerHTML = `<div class="two-col"><div class="stack">${panel(t('試問'), `<form id="qa-trial" class="panel-body"><p class="muted" style="font-size:12px;margin-bottom:8px">${esc(t('和對外頁面走同一條流程，但不計入統計、不記缺口；右邊多顯示內部資訊：用了哪些材料、出口檢查有沒有攔下。'))}</p>${field(t('問題（每行一個，可以一次試多個）'), textarea('q', svc.page.suggestions[0] || '', 'rows="3" style="min-height:70px;font-family:inherit" required'))}<div class="field-pair">${field(t('語言'), select('lang', LANGS.filter(([k]) => svc.page.languages.includes(k)), svc.page.defaultLanguage))}<label class="check" style="align-self:end"><input type="checkbox" name="follow"> ${esc(t('當作追問（接著上一個問題）'))}</label></div><div class="actions"><button class="button primary">${t('試問')}</button>${svc.page.suggestions.map(q => `<button type="button" class="button qa-sugg">${esc(q)}</button>`).join('')}</div></form>`)}<div id="qa-tout" class="stack"></div></div><div id="qa-tin" class="stack"></div></div>`;
  const form = $('#qa-trial');
  const showOne = (x, i) => {
    const pub = x.current.public;
    const inn = x.current.internal;
    const opts = pub.options?.length ? `<div class="actions" style="margin-top:8px">${pub.options.map(o => `<button type="button" class="button qa-choice" data-q="${esc(x.question)}" data-key="${esc(o.key)}">${esc(o.name)}${o.hint ? ` · ${esc(o.hint)}` : ''}</button>`).join('')}</div>` : '';
    const outer = panel(`${esc(x.question)} ${sp(RESULT, inn.result)}`, `<div class="panel-body"><div class="qa-answer">${renderPublicAnswer(pub.answer || '')}</div>${opts}${pub.sources?.length ? `<small class="muted">${esc(t('來源：{list}', { list: pub.sources.join(t('、')) }))}</small>` : ''}</div>`);
    const mats = inn.materials.map(m => `<li><span class="badge">${esc(m.n)}</span> ${m.ref ? idLink(m.ref.kind === 'doc' ? m.ref.id : m.ref.subjectId || m.ref.id, m.title ? `《${m.title}》${m.section ? ` ${m.section}` : ''}` : `${m.name} · ${m.kind || m.type}`) : esc(m.title || m.name)}${m.pending ? ` ${pill(t('未驗證'), 'amber')}` : ''}${m.ref && inn.used.some(u => u.id === m.ref.id && (u.section || null) === (m.ref.section || null)) ? ` ${pill(t('引用'), 'green')}` : ''}</li>`).join('');
    const inner = panel(t('內部資訊 #{n}', { n: i + 1 }), `<div class="panel-body"><dl class="kv"><dt>${t('結果')}</dt><dd>${sp(RESULT, inn.result)}${inn.realtime ? ` ${pill(t('問實時數據'), 'blue')}` : ''}</dd>${inn.rewritten ? `<dt>${t('追問改寫為')}</dt><dd>${esc(inn.rewritten)}</dd>` : ''}<dt>${t('識別的術語')}</dt><dd>${inn.resolution.subjects.map(id => idLink(id)).join(' ') || '—'}${inn.resolution.ambiguous.map(a => ` ${pill(t('多義：{term}', { term: a.term }), 'blue')}`).join('')}</dd><dt>${t('出口檢查')}</dt><dd>${inn.check ? (inn.check.passed ? pill(t('通過'), 'green') : pill(t('攔下'), 'red')) + (inn.check.retried ? ` ${esc(t('（重答過一次）'))}` : '') + (inn.check.hits?.length ? `<span class="cell-sub">${esc(inn.check.hits.join(t('、')))}</span>` : '') : '—'}</dd><dt>${t('組織方式')}</dt><dd>${esc(inn.composer?.type === 'openrouter' ? `OpenRouter · ${inn.composer.model}` : inn.composer?.fallback ? t('規則模板（模型失敗）') : t('規則模板'))}${inn.composer?.usage?.total_tokens ? ` · ${esc(t('{n} tokens', { n: inn.composer.usage.total_tokens }))}` : ''} · ${esc(inn.ms)} ms</dd><dt>${t('提示詞版本')}</dt><dd class="mono">${esc(inn.promptVersion)}</dd></dl>${mats ? `<h4 style="margin-top:10px">${t('材料')}</h4><ol class="qa-mats">${mats}</ol>` : ''}</div>`);
    return [outer, inner];
  };
  const run = async (questions, extra = {}) => {
    $('#qa-tout').innerHTML = `<div class="panel panel-body muted">${esc(t('試問中…'))}</div>`;
    $('#qa-tin').innerHTML = '';
    try {
      const lang = form.elements.lang.value;
      const body = { questions, lang, ...(form.elements.follow.checked && session.id ? { session: session.id } : {}), ...extra };
      const r = (await post(`${API}/${svc.id}/trial`, body)).data;
      const parts = r.results.map(showOne);
      session.id = r.results.at(-1)?.current.public.session || session.id;
      $('#qa-tout').innerHTML = parts.map(p => p[0]).join('');
      $('#qa-tin').innerHTML = parts.map(p => p[1]).join('');
    } catch (err) { $('#qa-tout').innerHTML = ''; showError(err, form); }
  };
  form.onsubmit = e => { e.preventDefault(); run(splitLines(form.elements.q.value).slice(0, 20)); };
  $$('.qa-sugg', form).forEach(b => (b.onclick = () => { form.elements.q.value = b.textContent; run([b.textContent]); }));
  $('#qa-tout').onclick = e => { const b = e.target.closest('.qa-choice'); if (b) run([b.dataset.q], { choice: b.dataset.key, session: session.id }); };
}

// ---- 對話記錄
async function recordsTab(box, st) {
  const svc = st.svc;
  const q = hashQuery();
  const f = { result: q.get('result') || '', feedback: q.get('feedback') || '', q: q.get('q') || '', from: q.get('from') || '', to: q.get('to') || '', offset: 0, limit: 50 };
  box.innerHTML = `<div class="qa-records"><div>${panel(t('對話記錄'), `<form id="qa-rf" class="toolbar"><label>${t('結果')} ${select('result', [['', t('全部')], ...Object.keys(RESULT).map(k => [k, t(RESULT[k][0])])], f.result)}</label><label>${t('反饋')} ${select('feedback', [['', t('全部')], ['unhelpful', t('沒用')], ['helpful', t('有用')], ['none', t('沒有反饋')]], f.feedback)}</label><label>${t('從')} ${input('from', f.from, 'type="date"')}</label><label>${t('到')} ${input('to', f.to, 'type="date"')}</label><label class="grow">${input('q', f.q, `placeholder="${esc(t('搜索問題'))}"`)}</label><button class="button">${t('篩選')}</button></form><div id="qa-rlist"></div><div id="qa-rpage" class="pagination"></div>`)}</div><div id="qa-rdetail"></div></div>`;
  const load = async () => {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '' && v !== null).map(([k, v]) => [k, String(v)])).toString();
    const res = await fetch(`${API}/${svc.id}/records?${qs}`, { credentials: 'same-origin' }).then(x => x.json());
    const rows = res.data || [];
    const page = res.page || { total: 0, offset: 0, limit: 50 };
    $('#qa-rlist').innerHTML = table([t('時間'), t('問題'), t('結果'), t('反饋'), t('來源')], rows.map(r => `<tr class="qa-rrow" data-rid="${esc(r.id)}" tabindex="0"><td>${esc(fmtTime(r.at))}<span class="cell-sub">${esc(r.lang || '')}${r.ms ? ` · ${esc(r.ms)} ms` : ''}${r.session ? ` · ${esc(t('會話'))}` : ''}</span></td><td class="wrap">${esc(r.question)}</td><td>${sp(RESULT, r.result)}${r.gapId ? `<span class="cell-sub">${esc(t('已記缺口 {id}', { id: r.gapId }))}</span>` : ''}</td><td>${r.feedback ? (r.feedback.helpful ? pill(t('有用'), 'green') : pill(t('沒用'), 'red')) + (r.feedback.reason ? `<span class="cell-sub">${esc(t(FEEDBACK_REASON[r.feedback.reason] || r.feedback.reason))}</span>` : '') : '—'}</td><td class="wrap">${esc((r.sources || []).join(t('、')) || '—')}</td></tr>`), t('還沒有對話記錄'));
    $('#qa-rpage').innerHTML = `<span>${esc(t('共 {n} 條', { n: page.total }))}</span><div class="actions"><button type="button" class="button" data-off="${page.offset - page.limit}" ${page.offset ? '' : 'disabled'}>‹</button><button type="button" class="button" data-off="${page.offset + page.limit}" ${page.offset + page.limit < page.total ? '' : 'disabled'}>›</button></div>`;
  };
  const detail = async rid => {
    const r = await get(`${API}/${svc.id}/records/${encodeURIComponent(rid)}`);
    $$('.qa-rrow').forEach(x => x.classList.toggle('sel', x.dataset.rid === rid));
    const knowledge = (r.used || []).filter(u => u.kind !== 'doc');
    const turns = r.turns.map(x => `<div class="qa-q${x.id === r.id ? ' cur' : ''}"><span>${esc(x.question)}</span></div><div class="qa-a">${renderPublicAnswer(x.answer || '')}${x.sources?.length ? `<small class="muted">${esc(t('來源：{list}', { list: x.sources.join(t('、')) }))}</small>` : ''}</div>`).join('');
    $('#qa-rdetail').innerHTML = panel(t('記錄 {id}', { id: r.id }), `<div class="panel-body"><div class="qa-chat">${turns}</div>
      <dl class="kv" style="margin-top:10px"><dt>${t('結果')}</dt><dd>${sp(RESULT, r.result)}</dd>${r.rewritten ? `<dt>${t('追問改寫為')}</dt><dd>${esc(r.rewritten)}</dd>` : ''}<dt>${t('用到的內容')}</dt><dd>${(r.used || []).map(u => idLink(u.kind === 'doc' ? u.id : u.subjectId || u.id, u.kind === 'doc' ? `《${u.label}》${u.section ? ` ${u.section}` : ''}` : `${u.label} · ${u.id}`)).join('<br>') || '—'}</dd><dt>${t('出口檢查')}</dt><dd>${r.check ? (r.check.passed ? pill(t('通過'), 'green') : pill(t('攔下'), 'red')) + (r.check.hits?.length ? `<span class="cell-sub">${esc(r.check.hits.join(t('、')))}</span>` : '') : '—'}</dd><dt>${t('組織方式')}</dt><dd>${esc(r.composer?.type === 'openrouter' ? `OpenRouter · ${r.composer.model}` : t('規則模板'))}${r.ms ? ` · ${esc(r.ms)} ms` : ''}</dd><dt>${t('提示詞版本')}</dt><dd class="mono">${esc(r.promptVersion || '—')}</dd>${r.feedback ? `<dt>${t('反饋')}</dt><dd>${r.feedback.helpful ? pill(t('有用'), 'green') : pill(t('沒用'), 'red')} ${esc(r.feedback.reason ? t(FEEDBACK_REASON[r.feedback.reason] || r.feedback.reason) : '')}${r.feedback.comment ? `<span class="cell-sub">${esc(r.feedback.comment)}</span>` : ''}</dd>` : ''}${r.gapId ? `<dt>${t('知識缺口')}</dt><dd><a href="#gaps">${esc(r.gapId)}</a></dd>` : ''}</dl>
      <div class="actions" style="margin-top:12px">${can('qa:manage') && !r.gapId ? `<button class="button" id="qa-gap">${t('記為缺口')}</button>` : ''}${knowledge.length ? `<button class="button" id="qa-fb">${t('轉為使用反饋')}</button>` : ''}${can('qa:manage') ? `<button class="button" id="qa-sugg">${t('加入建議問題')}</button><button class="button" id="qa-block">${t('加入屏蔽詞')}</button>` : ''}</div></div>`);
    $('#qa-gap')?.addEventListener('click', async () => { try { const g = (await post(`${API}/${svc.id}/records/${r.id}/gap`)).data; toast(t('已記為知識缺口 {id}', { id: g.gapId })); detail(rid); load(); } catch (err) { showError(err); } });
    $('#qa-fb')?.addEventListener('click', () => modal(t('轉為使用反饋'), `<p class="notice warn">${esc(t('提交後，若該知識為 L0 將降為 L1 並排入重驗。'))}</p>${field(t('哪條知識有誤'), select('targetId', knowledge.map(u => [u.id, `${u.id} · ${u.label}`]), knowledge[0].id))}${field(t('哪裡有誤'), textarea('comment', r.feedback?.comment || '', 'required'))}`, { label: t('提交反饋'), run: async () => { const b = $('#dialog-content'); await post('/api/v1/feedback', { targetId: $('[name=targetId]', b).value, comment: $('[name=comment]', b).value, question: r.question }); toast(t('反饋已提交')); } }));
    $('#qa-sugg')?.addEventListener('click', async () => {
      const list = st.svc.page.suggestions;
      if (list.includes(r.question)) return toast(t('已經是建議問題'));
      if (list.length >= 6) return toast(t('建議問題最多 6 個：先到「頁面與回答」刪掉一個'), 5000);
      try { await save(st, { page: { suggestions: [...list, r.question] } }); } catch (err) { showError(err); }
    });
    $('#qa-block')?.addEventListener('click', () => modal(t('加入屏蔽詞'), `${field(t('屏蔽詞'), input('term', '', 'required'))}<p class="muted" style="font-size:12px">${esc(t('含屏蔽詞的內容不再對外使用；答案裡出現會被攔下。'))}</p>`, { label: t('加入'), run: async () => { const term = $('#dialog-content [name=term]').value.trim(); if (!term) throw new Error(t('請填寫屏蔽詞')); await save(st, { scope: { blockedTerms: [...new Set([...st.svc.scope.blockedTerms, term])] } }); } }));
  };
  $('#qa-rf').onsubmit = e => { e.preventDefault(); const el = e.target.elements; Object.assign(f, { result: el.result.value, feedback: el.feedback.value, from: el.from.value, to: el.to.value, q: el.q.value.trim(), offset: 0 }); load().catch(err => showError(err)); };
  $('#qa-rpage').onclick = e => { const b = e.target.closest('[data-off]'); if (!b || b.disabled) return; f.offset = Math.max(0, Number(b.dataset.off)); load().catch(err => showError(err)); };
  $('#qa-rlist').onclick = e => { const tr = e.target.closest('.qa-rrow'); if (tr) detail(tr.dataset.rid).catch(err => showError(err)); };
  $('#qa-rlist').onkeydown = e => { if (e.key === 'Enter') { const tr = e.target.closest('.qa-rrow'); if (tr) detail(tr.dataset.rid).catch(err => showError(err)); } };
  await load();
  const open = q.get('open');
  if (open) await detail(open).catch(() => {});
}
