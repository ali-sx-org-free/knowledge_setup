// 後台「接入 › 對外問答」（docs/design/public-qa.md §8）：服務列表與服務頁的七個分頁。
// 全部操作走 /api/v1/qa-services，和經 API 操作的規則、檢查、審計完全一樣；這裡只是把它擺成頁面。
// 開放範圍在 public-qa-scope.js，頁面文字、回答與模型在 public-qa-text.js，共用的說法和模型狀態在 public-qa-common.js。
import { $, $$, esc, toast, modal, showError, copy, api, get, post, put, del, pill, idLink, fmtTime, ago, pct, panel, table, field, input, select, textarea } from './core.js';
import { t, tk, tv, td } from './i18n.js';
import { API, Q, can, STATUS, STATE, RESULT, KIND, LANGS, langName, FEEDBACK_REASON, sp, splitLines, joinList, lead, docRef, renderPublicAnswer, save, engineHtml, composerText } from './public-qa-common.js';
import { scopeTab } from './public-qa-scope.js';
import { pageTab, answerTab } from './public-qa-text.js';

export { renderPublicAnswer };
const TABS = [['overview', tk('概覽')], ['scope', tk('開放範圍')], ['page', tk('頁面文字')], ['answer', tk('回答與模型')], ['access', tk('訪問與限流')], ['trial', tk('試問')], ['records', tk('對話記錄')]];
// 舊的分頁地址（書籤、文檔裡的鏈接）
const OLD_TABS = { prompt: 'answer' };
// 缺口原因是服務端寫入的固定措辭：登記在這裡，td() 才找得到譯文
export const GAP_REASONS = [tk('對外問答答不了'), tk('對外問答：後台記為缺口')];
// 上線前檢查的每一項到哪個分頁處理
const CHECK_TAB = { empty_scope: 'scope', lint_error: 'scope', pending: 'scope', contact_missing: 'page', default_language_text: 'page', language_not_ready: 'page', code_missing: 'access', not_tried: 'trial', suggestion_unanswerable: 'page', prompt_lint: 'answer', llm_missing: 'answer', llm_failing: 'answer' };

let C = null;
let ME = null;

/** 誰能看到這一頁：管理員，或持有 qa:read 的人（人類負責人自帶）。 */
export const canSeePublicQa = me => !!me && (me.isAdmin || (me.scopes || []).includes('qa:read'));

// ------------------------------------------------------------------ 其他頁面上的標記
/** 主體頁、文檔頁：這些內容在哪些對外問答服務裡（作者要知道內容會公開）。沒有權限或沒有服務時返回空字串。 */
export async function qaMembershipHtml(id) {
  let m;
  try { m = (await get(`${API}/membership?ids=${encodeURIComponent(id)}`))[id] || []; } catch { return ''; }
  if (!m.length) return '';
  return `<div class="notice qa-membership">${esc(t('這份內容在對外問答裡，外部的人會看到：'))} ${m.map(x => `<a href="#public-qa/${esc(x.id)}/scope">${esc(x.name)}</a> ${sp(STATE, x.state)}${x.excludedSections?.length ? ` <span class="muted">${esc(t('不公開的章節：{list}', { list: joinList(x.excludedSections) }))}</span>` : ''}`).join(t('；'))}</div>`;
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
  Q.C = ctx;
  PAGES['public-qa'] = async r => {
    ME = await get(`${API}/me`).catch(err => { if (err.status === 403) return null; throw err; });
    Q.ME = ME;
    if (!ME) {
      C.content().innerHTML = `<p class="notice warn">${esc(t('需要對外問答權限（qa:read）：請管理員在「API 金鑰」頁授予。'))}</p>`;
      return;
    }
    const [id, tab] = String(r.param || '').split('?')[0].split('/');
    if (!id) return listPage();
    return servicePage(id, TABS.some(([k]) => k === tab) ? tab : OLD_TABS[tab] || 'overview');
  };
}

const hashQuery = () => new URLSearchParams(location.hash.split('?')[1] || '');
const portNotice = pq => (pq?.enabled ? '' : `<p class="notice warn" style="margin-bottom:12px">${esc(t('對外端口沒有啟用：伺服器要設定環境變數 PUBLIC_QA_PORT（建議，獨立端口）或 PUBLIC_QA_MODE=path（與後台同一端口，掛在 /qa 下）。沒有啟用時可以建服務、配置和試問，但不能上線。'))}</p>`);
// 「全庫」服務（scope.all）：給管理員自己用，沒有「開放範圍」這一步
const allPill = () => pill(t('全庫 · 只給管理員'), 'amber');
const accessText = mode => (mode === 'code' ? t('要訪問碼') : t('任何人都能問'));

async function listPage() {
  const res = await api('GET', API);
  const rows = res.data || [];
  C.setActions(can('qa:manage') ? `<button class="button primary" id="qa-new">${t('新建服務')}</button>` : '');
  const linkCell = r => (r.url ? `<a class="mono" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.url)}</a>` : `<span class="mono muted">/${esc(r.slug)}</span>`);
  C.content().innerHTML = `${portNotice(res.publicQa)}<p class="notice" style="margin-bottom:12px">${esc(t('給公司外面的人用的問答頁面。每個服務有自己的鏈接，只會用你挑選並批准過的內容回答，答案裡不會出現內部鏈接、編號或系統名稱。'))}</p>${panel(t('對外問答服務（{n}）', { n: rows.length }), table([t('名稱'), t('鏈接'), t('狀態'), t('誰能問'), '#' + t('今天'), '#' + t('7 天'), t('回答率'), t('有用率'), t('內容'), t('最近提問')], rows.map(r => `<tr><td><a href="#public-qa/${esc(r.id)}">${esc(r.name)}</a>${r.all ? ` ${allPill()}` : ''}<span class="cell-sub mono">${esc(r.id)}</span></td><td>${linkCell(r)}</td><td>${sp(STATUS, r.status)}</td><td>${esc(accessText(r.accessMode))}</td><td class="numeric">${r.today}</td><td class="numeric">${r.week}</td><td>${r.week ? pct(r.answerRate) : '—'}</td><td>${r.week ? pct(r.helpfulRate) : '—'}</td><td>${esc(t('{n} 項可以回答', { n: r.inUse }))}${r.pending ? ` ${pill(t('{n} 項待批准', { n: r.pending }), 'amber')}` : ''}${r.errors ? ` ${pill(t('{n} 項有問題', { n: r.errors }), 'red')}` : ''}</td><td>${r.lastAt ? ago(r.lastAt) : '—'}</td></tr>`), t('還沒有對外問答服務')))}`;
  $('#qa-new')?.addEventListener('click', newServiceDialog);
}

function newServiceDialog() {
  modal(t('新建對外問答服務'), `<p class="notice">${esc(t('建好是草稿，外部的人看不到。接著按頁面上的步驟挑內容、批准、試問，再上線。'))}</p><div class="field-pair">${field(t('名稱'), input('name', '', `required maxlength="40" placeholder="${esc(t('例如：庫存口徑問答'))}"`), t('也會用作頁面標題，之後可以改成別的'))}${field(t('鏈接名'), input('slug', '', 'required placeholder="inventory" pattern="[a-z0-9-]{3,32}"'), t('網址的最後一段：小寫字母、數字和 -，3～32 字'))}</div>${field(t('對方是誰'), input('audience', '', `placeholder="${esc(t('例如：門店店員、供應商'))}"`), t('讓模型用對方聽得懂的話回答'))}${field(t('聯繫方式'), input('contact', '', `placeholder="${esc(t('答不了時告訴對方找誰，例如客服電話'))}"`), t('可以之後再填，上線前必須填'))}${ME.isAdmin ? `<label class="check"><input type="checkbox" name="all"> ${esc(t('全庫：只給管理員自己用'))}</label><p class="muted" style="font-size:12px">${esc(t('不用挑內容，也不用批准，整個知識庫都能查：草稿、用例、設計文檔、SQL、代碼位置和 CSV，答案裡會出現編號和表名。必須用訪問碼；設定和對話記錄只有管理員看得到；聯繫方式可以不填。建好後不能改。'))}</p>` : ''}`, {
    label: t('建立'),
    run: async () => {
      const box = $('#dialog-content');
      const val = n => $(`[name=${n}]`, box).value.trim();
      const res = await post(API, { name: val('name'), slug: val('slug'), audience: val('audience'), page: { contact: val('contact') }, ...($('[name=all]', box)?.checked ? { scope: { all: true } } : {}) });
      location.hash = `public-qa/${res.data.id}`;
    }
  });
}

// ------------------------------------------------------------------ 服務頁
async function servicePage(id, tab) {
  const svc = await get(`${API}/${encodeURIComponent(id)}`);
  const st = { svc };
  const status = svc.status;
  const tabs = TABS.filter(([k]) => k !== 'scope' || !svc.scope.all);
  if (!tabs.some(([k]) => k === tab)) tab = 'overview';
  const actions = [];
  if (can('qa:manage')) {
    if (status !== '上線') actions.push(`<button class="button primary" id="qa-launch">${status === '暫停' ? t('恢復上線') : t('act|上線')}</button>`);
    else actions.push(`<button class="button" id="qa-pause">${t('act|暫停')}</button>`);
    if (!svc.everLive) actions.push(`<button class="button danger" id="qa-delete">${t('刪除草稿')}</button>`);
  }
  C.setActions(actions.join(''));
  const link = !svc.url ? `<span class="muted">${esc(t('對外端口沒有啟用，還沒有鏈接'))}</span>`
    : `<span class="copy-row qa-link"><code>${esc(svc.url)}</code><button class="button" id="qa-copy">${t('複製')}</button><a class="button" href="${esc(svc.url)}" target="_blank" rel="noopener noreferrer">${t('打開')}</a></span>`;
  const note = status === '上線' ? '' : `<small class="muted">${esc(status === '暫停' ? t('現在外部的人打開鏈接會看到「服務暫停」') : t('還沒上線，外部的人打不開這個鏈接'))}</small>`;
  C.content().innerHTML = `<section class="panel qa-head"><div class="panel-body"><div class="qa-title"><strong>${esc(svc.name)}</strong> ${sp(STATUS, status)} ${pill(accessText(svc.access.mode), 'blue')}${svc.scope.all ? ` ${allPill()}` : ''} <span class="mono muted">${esc(svc.id)}</span></div>${link}${note}</div><nav class="qa-tabs" role="tablist">${tabs.map(([k, label]) => `<a role="tab" href="#public-qa/${esc(svc.id)}/${k}" class="${k === tab ? 'on' : ''}" aria-selected="${k === tab}">${t(label)}</a>`).join('')}</nav></section><div id="qa-tab" style="margin-top:12px"></div>`;
  $('#qa-copy')?.addEventListener('click', () => copy(svc.url));
  $('#qa-launch')?.addEventListener('click', () => launchDialog(svc).catch(err => showError(err)));
  $('#qa-pause')?.addEventListener('click', () => modal(t('暫停服務'), `<p class="notice warn">${esc(t('暫停後對外頁面顯示「服務暫停」，不再回答；設定和記錄都保留，可以隨時恢復。'))}</p>`, { label: t('act|暫停'), run: async () => { await post(`${API}/${svc.id}/status`, { status: '暫停' }); C.render(); } }));
  $('#qa-delete')?.addEventListener('click', () => modal(t('刪除草稿'), `<p class="notice warn">${esc(t('刪除這個從未上線的服務：設定、訪問碼和試問記錄都會刪除（設定的歷史仍在知識倉庫的提交裡）。'))}</p>`, { label: t('刪除'), run: async () => { await del(`${API}/${svc.id}`); location.hash = 'public-qa'; } }));
  await TAB_RENDER[tab]($('#qa-tab'), st);
}

/** 檢查結果的清單：每一項後面給「去處理」，直接到能改它的分頁。 */
const checkList = (svc, check) => {
  const li = (p, cls) => {
    const tab = CHECK_TAB[p.code];
    return `<li class="${cls}"><span>${esc(p.message)}</span>${tab ? ` <a href="#public-qa/${esc(svc.id)}/${tab}" data-go>${esc(t('去處理'))}</a>` : ''}</li>`;
  };
  return `<ul class="qa-check">${check.problems.map(p => li(p, 'err')).join('')}${check.hints.map(p => li(p, 'warn')).join('')}</ul>`;
};

async function launchDialog(svc) {
  const check = (await post(`${API}/${svc.id}/status`, { status: '上線', dryRun: true })).data;
  const part = (title, list) => (list.length ? `<h3 style="margin-top:10px">${esc(title)}</h3>${checkList(svc, { problems: [], hints: [], ...{ [title === t('必須先處理') ? 'problems' : 'hints']: list } })}` : '');
  modal(t('上線前檢查'), `${check.ok ? `<p class="notice success">${esc(t('可以上線。上線後，外部的人打開鏈接就能提問。'))}</p>` : `<p class="notice warn">${esc(t('還不能上線，先處理下面標紅的項目。'))}</p>`}${part(t('必須先處理'), check.problems)}${part(t('建議看一下（不影響上線）'), check.hints)}`, check.ok ? { label: t('act|上線'), run: async () => { await post(`${API}/${svc.id}/status`, { status: '上線' }); toast(t('已上線')); C.render(); } } : null);
  $('#dialog-content').onclick = e => { if (e.target.closest('[data-go]')) $('#dialog').close(); };
}

const TAB_RENDER = { overview: overviewTab, scope: scopeTab, page: pageTab, answer: answerTab, access: accessTab, trial: trialTab, records: recordsTab };

// ---- 概覽
/** 還沒上線的服務：把要做的事按順序列出來，做完一步勾一步。 */
function setupSteps(svc, scope, check) {
  const c = scope.counts;
  // 有問題的內容批准不了，不算在「等你批准」裡
  const rows = scope.items.filter(i => i.state !== '不會用到');
  const pending = rows.filter(i => i.state === '待確認' && !i.errors).length;
  const broken = rows.filter(i => i.errors).length;
  const bad = code => check.problems.some(p => p.code === code);
  const picked = rows.length;
  // 「全庫」不用挑內容和批准，換成先準備好模型
  const first = svc.scope.all ? [
    ['answer', !bad('llm_missing'), t('準備好模型'), bad('llm_missing') ? t('還沒有填 API Key') : t('按「測試模型」確認它真的能用')]
  ] : [
    ['scope', picked > 0, t('挑選要公開的內容'), picked ? t('已經挑了 {n} 項', { n: picked }) : t('從知識庫裡挑出可以給外部看的文檔和主體')],
    ['scope', c.inUse > 0 && !pending, t('看一遍，批准'), [pending ? t('還有 {n} 項等你批准', { n: pending }) : c.inUse ? t('{n} 項可以回答', { n: c.inUse }) : t('批准過的內容才會用來回答'), broken ? t('{n} 項有問題，不會用來回答', { n: broken }) : ''].filter(Boolean).join(t('；'))]
  ];
  const steps = [
    ...first,
    ['page', !bad('contact_missing') && !bad('default_language_text'), t('填頁面上的文字'), svc.page.contact || svc.scope.all ? t('標題、歡迎語、建議問題、聯繫方式') : t('還沒有填聯繫方式')],
    ['access', !bad('code_missing'), t('決定誰能問'), bad('code_missing') ? t('還沒有生成訪問碼') : accessText(svc.access.mode)],
    ['trial', !bad('not_tried'), t('自己先問幾個問題'), bad('not_tried') ? (svc.scope.all ? t('看看答得對不對') : t('看看答得對不對，再給外部用')) : t('已經試問過 {n} 次', { n: check.trial.count })]
  ];
  const next = steps.findIndex(x => !x[1]);
  return panel(esc(t('上線前要做的事')), `<ol class="qa-setup">${steps.map(([tab, done, title, text], i) => `<li class="${done ? 'done' : i === next ? 'next' : ''}"><i>${done ? '✓' : i + 1}</i><a href="#public-qa/${esc(svc.id)}/${tab}"><strong>${esc(title)}</strong><small>${esc(text)}</small></a></li>`).join('')}</ol>${next < 0 && can('qa:manage') ? `<div class="panel-body"><button class="button primary" id="qa-golive">${esc(t('act|上線'))}</button></div>` : ''}`);
}

async function overviewTab(box, st) {
  const svc = st.svc;
  const live = svc.status === '上線';
  const [stats, check, scope, engine] = await Promise.all([get(`${API}/${svc.id}/stats?days=14`), get(`${API}/${svc.id}/launch-check`), get(`${API}/${svc.id}/scope`), get(`${API}/${svc.id}/engine`)]);
  const s = stats.totals;
  const c = scope.counts;
  const stat = (label, value, sub, href) => `<section class="panel stat"><small>${esc(label)}</small><div class="value">${value}</div><p>${href ? `<a href="${href}">${esc(sub)}</a>` : esc(sub)}</p></section>`;
  const max = Math.max(1, ...stats.days.map(d => d.asks));
  const bars = stats.days.map(d => `<div class="qa-day" title="${esc(`${d.date}：${t('{n} 問，回答 {a}', { n: d.asks, a: d.answered })}`)}"><i style="height:calc((100% - 18px) * ${d.asks / max})"></i><b style="height:calc((100% - 18px) * ${d.answered / max})"></b><small>${esc(d.date.slice(5))}</small></div>`).join('');
  const scopeSub = [c.pending ? t('{n} 項待批准', { n: c.pending }) : '', c.errors ? t('{n} 項有問題', { n: c.errors }) : ''].filter(Boolean).join(' · ') || t('都批准過了');
  const extra = [[s.realtime, t('問實時數據 {n} 次')], [s.blocked, t('被攔截 {n} 次')], [s.ambiguous, t('反問意思 {n} 次')], [s.limited, t('超過次數 {n} 次')], [s.tokens, t('模型用量 {n} tokens')]].filter(([n]) => n).map(([n, text]) => text.replace('{n}', n)).join(' · ');
  const used = s.asks > 0;
  const langs = joinList(svc.page.languages.map(l => (svc.languageStatus[l]?.offered || l === svc.page.defaultLanguage ? langName(l) : t('{lang}（還缺文字，外部選不到）', { lang: langName(l) }))));
  const hints = live && (check.hints.length || check.problems.length) ? panel(esc(t('要留意的事')), `<div class="panel-body">${checkList(svc, check)}</div>`) : '';
  const statsHtml = used ? `<div class="four-col">${stat(t('今天提問'), stats.today.asks, stats.today.asks ? t('回答率 {rate}', { rate: pct(stats.today.answerRate) }) : t('今天還沒有人問'))}${stat(t('14 天提問'), s.asks, t('回答 {a} · 答不了 {u}', { a: s.answered, u: s.unanswered }))}${stat(t('有用率'), s.helpful + s.unhelpful ? pct(s.helpfulRate) : '—', s.helpful + s.unhelpful ? t('有用 {h} · 沒用 {u}', { h: s.helpful, u: s.unhelpful }) : t('還沒有人點過有用或沒用'))}${stat(t('可以回答的內容'), c.inUse, svc.scope.all ? t('整個知識庫') : scopeSub, svc.scope.all ? '' : `#public-qa/${esc(svc.id)}/scope`)}</div>` : '';
  const usage = used ? `${panel(t('每天提問（深色為已回答）'), `<div class="panel-body"><div class="qa-days">${bars}</div>${extra ? `<p class="muted" style="font-size:12px;margin-top:8px">${esc(t('14 天裡：{list}', { list: extra }))}</p>` : ''}</div>`)}${panel(t('答不了最多的問題'), table([t('問題'), '#' + t('次數'), t('最近'), ''], stats.topUnanswered.map(u => `<tr><td class="wrap">${esc(u.question)}</td><td class="numeric">${u.count}</td><td>${ago(u.lastAt)}</td><td><a class="text-btn" href="#public-qa/${esc(svc.id)}/records?open=${esc(u.recordId)}">${t('看記錄')}</a></td></tr>`), t('最近沒有答不了的問題')))}` : live ? panel(t('提問'), `<div class="panel-body">${lead(t('還沒有人問過。把上面的鏈接發給對方，就能在這裡看到提問的情況。'))}</div>`) : '';
  const top = used ? panel(t('用得最多的內容'), table([t('內容'), '#' + t('次數')], stats.topSources.map(x => `<tr><td>${idLink(x.id, x.label)}<span class="cell-sub">${esc(t(KIND[x.kind] || x.kind))}</span></td><td class="numeric">${x.count}</td></tr>`), t('還沒有被用到的內容'))) : '';
  const a = svc.access;
  const summary = panel(t('現在的設定'), `<div class="panel-body"><dl class="kv"><dt>${t('頁面標題')}</dt><dd>${esc(svc.page.title || svc.name)}</dd><dt>${t('對方是誰')}</dt><dd>${esc(svc.audience || '—')}</dd><dt>${t('聯繫方式')}</dt><dd>${esc(svc.page.contact || '—')}</dd><dt>${t('語言')}</dt><dd>${esc(langs)}</dd><dt>${t('誰能問')}</dt><dd>${esc(accessText(a.mode))}</dd><dt>${t('次數上限')}</dt><dd>${esc(t('同一個人每分鐘 {m} 次、每天 {d} 次；所有人加起來每天 {c} 次', { m: a.perIpPerMinute, d: a.perIpPerDay, c: a.dailyCap }))}</dd><dt>${t('更新')}</dt><dd>${esc(fmtTime(svc.updatedAt))}</dd></dl></div>`);
  box.innerHTML = `<div class="stack">${engineHtml(engine, { action: can('qa:manage') && engine.state !== 'ok' ? `<a class="button" href="#public-qa/${esc(svc.id)}/answer">${esc(t('測試或換模型'))}</a>` : '' })}${statsHtml}<div class="two-col"><div class="stack">${live ? '' : setupSteps(svc, scope, check)}${hints}${usage}</div><div class="stack">${top}${summary}</div></div></div>`;
  $('#qa-golive')?.addEventListener('click', () => launchDialog(svc).catch(err => showError(err)));
}

// ---- 訪問與限流
async function accessTab(box, st) {
  const svc = st.svc;
  const a = svc.access;
  const manage = can('qa:manage');
  const ro = manage ? '' : 'disabled';
  const opt = (v, title, text) => `<label class="qa-opt"><input type="radio" name="mode" value="${v}" ${a.mode === v ? 'checked' : ''} ${ro}><span><b>${esc(title)}</b><small>${esc(text)}</small></span></label>`;
  box.innerHTML = `<form id="qa-access" class="two-col"><div class="stack">${panel(t('誰能問'), `<div class="panel-body">
    ${opt('code', t('要訪問碼'), t('對方打開鏈接後先輸入訪問碼。適合先給少數人試用。'))}
    ${svc.scope.all ? '' : opt('public', t('任何人都能問'), t('拿到鏈接就能問，不用輸入任何東西。'))}
    <div class="qa-code" ${a.mode === 'code' ? '' : 'hidden'}><p class="muted">${a.codeSet ? esc(t('訪問碼是 {time} 設定的。系統不保存原文，忘了只能換一個。', { time: fmtTime(a.codeUpdatedAt) })) : esc(t('還沒有訪問碼。保存時會自動生成一個，也可以自己定。'))}</p>
    ${manage ? `<div class="actions"><button type="button" class="button" id="qa-regen">${a.codeSet ? t('換一個新的') : t('生成訪問碼')}</button><button type="button" class="button" id="qa-setcode">${t('自己定一個')}</button></div>` : ''}</div>
    <label class="check qa-public-only" ${a.mode === 'public' ? '' : 'hidden'}><input type="checkbox" name="indexable" ${a.indexable ? 'checked' : ''} ${ro}> ${esc(t('讓 Google、百度這類搜索引擎能搜到這個頁面'))}</label>
  </div>`)}</div><div class="stack">${panel(t('次數上限'), `<div class="panel-body">${lead(t('防止有人不停地問，把模型費用用光。超過之後頁面會請對方稍後再問。「同一個人」按網絡地址（IP）算，同一個辦公室可能共用一個。'))}
    <div class="field-pair">${field(t('同一個人每分鐘最多問幾次'), input('perIpPerMinute', a.perIpPerMinute, `type="number" min="1" max="60" ${ro}`))}${field(t('同一個人每天最多問幾次'), input('perIpPerDay', a.perIpPerDay, `type="number" min="1" max="1000" ${ro}`))}</div>
    ${field(t('所有人加起來每天最多問幾次'), input('dailyCap', a.dailyCap, `type="number" min="1" max="100000" ${ro}`), t('到了就停到第二天'))}
  </div>`)}${panel(t('對話記錄'), `<div class="panel-body">${field(t('保留多少天'), input('retentionDays', a.retentionDays, `type="number" min="7" max="365" ${ro}`), t('7～365 天，過期自動刪除'))}<p class="muted" style="font-size:12px">${esc(svc.scope.all ? t('問題原樣保存，單號和電話都不遮；疑似密碼的內容不保存。不保存 IP。') : t('不保存對方的 IP；手機號、郵箱、身份證號在保存之前就會遮掉。'))}</p></div>`)}${manage ? `<div class="actions"><button class="button primary">${t('保存')}</button></div>` : ''}</div></form>`;
  const showCode = code => {
    modal(t('訪問碼'), `<p class="notice warn">${esc(t('訪問碼只顯示這一次，請現在記下來，交給要用的人。'))}</p><div class="copy-row" style="margin-top:10px"><code>${esc(code)}</code><button class="button" id="qa-copycode">${t('複製')}</button></div>`, null);
    $('#qa-copycode').addEventListener('click', () => copy(code));
  };
  const f = $('#qa-access');
  f.onchange = e => { if (e.target.name === 'mode') { $('.qa-code', f).hidden = e.target.value !== 'code'; $('.qa-public-only', f).hidden = e.target.value !== 'public'; } };
  const putAccess = async body => {
    const r = await put(`${API}/${svc.id}/access`, body);
    C.render();
    if (r.data.code && !body.code) setTimeout(() => showCode(r.data.code), 50); else toast(body.code ? t('訪問碼已更新') : t('已保存'));
  };
  $('#qa-regen')?.addEventListener('click', () => (a.codeSet ? modal(t('換一個新的訪問碼'), `<p class="notice warn">${esc(t('舊訪問碼立即失效；已經輸入過的人要重新輸入。'))}</p>`, { label: t('生成'), run: () => putAccess({ mode: 'code', regenerate: true }) }) : putAccess({ mode: 'code', regenerate: true }).catch(err => showError(err, f))));
  $('#qa-setcode')?.addEventListener('click', () => modal(t('自己定一個訪問碼'), `${a.codeSet ? `<p class="notice warn">${esc(t('舊訪問碼立即失效；已經輸入過的人要重新輸入。'))}</p>` : ''}${field(svc.scope.all ? t('訪問碼（8～32 個字元，不能有空白）') : t('訪問碼（4～32 個字元，不能有空白）'), input('code', '', `required minlength="${svc.scope.all ? 8 : 4}" maxlength="32" autocomplete="off"`))}`, { label: t('保存'), run: () => putAccess({ mode: 'code', code: $('#dialog-content [name=code]').value }) }));
  f.onsubmit = async e => {
    e.preventDefault();
    const n = k => Number(f.elements[k].value);
    try {
      await putAccess({ mode: $$('input[name=mode]', f).find(x => x.checked)?.value, perIpPerMinute: n('perIpPerMinute'), perIpPerDay: n('perIpPerDay'), dailyCap: n('dailyCap'), retentionDays: n('retentionDays'), indexable: f.elements.indexable.checked });
    } catch (err) { showError(err, f); }
  };
}

// ---- 試問與記錄共用：這個答案用了什麼、怎麼來的
const CHECK_HIT = { unknown: tk('答案裡有讀過的資料裡沒有的編號或表名'), url: tk('答案裡有鏈接'), id: tk('答案裡有內部編號'), object: tk('答案裡有內部系統或表的名稱'), blocked: tk('答案裡有屏蔽詞'), lang: tk('答案不是所選的語言') };
const hitText = h => (CHECK_HIT[h] ? t(CHECK_HIT[h]) : h);
const checkHtml = c => (!c ? '—' : (c.passed ? pill(t('通過'), 'green') : pill(t('攔下'), 'red')) + (c.retried ? ` ${esc(t('第一次的答案不合格，讓模型重答了一次'))}` : '') + (c.hits?.length ? `<span class="cell-sub">${esc(joinList(c.hits.map(hitText)))}</span>` : ''));

// ---- 試問
async function trialTab(box, st) {
  const svc = st.svc;
  const session = { id: null };
  const engine = await get(`${API}/${svc.id}/engine`);
  const sugg = lang => { const x = svc.languageStatus[lang]?.texts?.suggestions; return Array.isArray(x) ? x : []; };
  const lang0 = svc.page.defaultLanguage;
  box.innerHTML = `<div class="stack">${['off', 'failing'].includes(engine.state) ? engineHtml(engine) : ''}<div class="two-col"><div class="stack">${panel(t('試問'), `<form id="qa-trial" class="panel-body">${lead(t('和外部的人看到的答案一樣，但不算進統計。右邊告訴你這個答案是用哪些內容、由哪個模型寫出來的。'))}${field(t('語言'), select('lang', LANGS.filter(([k]) => svc.page.languages.includes(k)).map(([k, n]) => [k, svc.languageStatus[k].offered || k === lang0 ? n : t('{lang}（外部還選不到）', { lang: n })]), lang0))}${field(t('問題（每行一個，可以一次試多個）'), textarea('q', '', 'rows="3" required'))}<div class="qa-suggs"></div><label class="check" hidden><input type="checkbox" name="follow"> ${esc(t('接著上一個問題問'))}</label><div class="actions"><button class="button primary">${t('試問')}</button></div></form>`)}<div id="qa-tout" class="stack"></div></div><div id="qa-tin" class="stack"><div class="panel panel-body muted">${esc(t('問了以後，這裡會顯示：用了哪個模型、找到哪些內容、答案有沒有被攔下。'))}</div></div></div></div>`;
  const form = $('#qa-trial');
  const drawSugg = () => {
    const list = sugg(form.elements.lang.value);
    $('.qa-suggs', form).innerHTML = list.length ? `<small class="muted">${esc(t('建議問題，點一下就試'))}</small><div class="actions">${list.map(q => `<button type="button" class="button qa-sugg">${esc(q)}</button>`).join('')}</div>` : '';
  };
  drawSugg();
  const showOne = (x, i) => {
    const pub = x.current.public;
    const inn = x.current.internal;
    const opts = pub.options?.length ? `<div class="actions" style="margin-top:8px">${pub.options.map(o => `<button type="button" class="button qa-choice" data-q="${esc(x.question)}" data-key="${esc(o.key)}">${esc(o.name)}${o.hint ? ` · ${esc(o.hint)}` : ''}</button>`).join('')}</div>` : '';
    const outer = panel(`${esc(x.question)} ${sp(RESULT, inn.result)}`, `<div class="panel-body"><div class="qa-answer">${renderPublicAnswer(pub.answer || '')}</div>${opts}${pub.sources?.length ? `<small class="muted">${esc(t('來源：{list}', { list: joinList(pub.sources) }))}</small>` : ''}</div>`);
    const mats = inn.materials.map(m => `<li>${m.ref ? idLink(m.ref.kind === 'doc' ? m.ref.id : m.ref.subjectId || m.ref.id, m.ref.kind === 'doc' ? docRef(m.ref.label, m.ref.section) : `${m.ref.label} · ${m.ref.type ? tv(m.ref.type) : t('關係')}`) : esc(m.title || m.name)}${m.pending ? ` ${pill(t('未驗證'), 'amber')}` : ''}${m.ref && inn.used.some(u => u.id === m.ref.id && (u.section || null) === (m.ref.section || null)) ? ` ${pill(t('答案用到了'), 'green')}` : ''}</li>`).join('');
    const subj = inn.resolution.subjects.map(id => idLink(id, inn.names?.[id] || id)).join(' ') + inn.resolution.ambiguous.map(a => ` ${pill(t('「{term}」有幾個意思', { term: a.term }), 'blue')}`).join('');
    const inner = panel(i > 0 ? t('這個答案怎麼來的（{q}）', { q: x.question }) : t('這個答案怎麼來的'), `<div class="panel-body"><dl class="kv"><dt>${t('用什麼回答')}</dt><dd>${esc(composerText(inn.composer))}<span class="cell-sub">${esc(t('{s} 秒', { s: (inn.ms / 1000).toFixed(1) }))}${inn.composer?.usage?.total_tokens ? ` · ${esc(t('{n} tokens', { n: inn.composer.usage.total_tokens }))}` : ''}</span></dd>${inn.realtime ? `<dt>${t('問題類型')}</dt><dd>${pill(t('問實時數據'), 'blue')}</dd>` : ''}${inn.rewritten ? `<dt>${t('按這個意思去找')}</dt><dd>${esc(inn.rewritten)}</dd>` : ''}${subj ? `<dt>${t('認出的詞')}</dt><dd>${subj}</dd>` : ''}${inn.check ? `<dt>${t('發出前檢查')}</dt><dd>${checkHtml(inn.check)}</dd>` : ''}</dl>${inn.composer?.reason === 'realtime' || inn.composer?.reason === 'greeting' ? '' : `<h4 class="qa-sec">${t('找到的內容')}</h4>${mats ? `<ol class="qa-mats">${mats}</ol>` : `<p class="qa-lead">${esc(svc.scope.all ? t('沒有讀任何一份資料。') : t('沒有找到。可以到「開放範圍」看看相關的內容是不是已經批准。'))}</p>`}`}</div>`);
    return [outer, inner];
  };
  const run = async (questions, extra = {}) => {
    $('#qa-tout').innerHTML = `<div class="panel panel-body muted">${esc(t('正在回答…'))}</div>`;
    $('#qa-tin').innerHTML = '';
    try {
      const body = { questions, lang: form.elements.lang.value, ...(form.elements.follow.checked && session.id ? { session: session.id } : {}), ...extra };
      const r = (await post(`${API}/${svc.id}/trial`, body)).data;
      const parts = r.results.map(showOne);
      session.id = r.results.at(-1)?.current.public.session || session.id;
      form.elements.follow.closest('label').hidden = !session.id || !svc.answer.followUps;
      $('#qa-tout').innerHTML = parts.map(p => p[0]).join('');
      $('#qa-tin').innerHTML = parts.map(p => p[1]).join('');
    } catch (err) { $('#qa-tout').innerHTML = ''; showError(err, form); }
  };
  form.onsubmit = e => { e.preventDefault(); run(splitLines(form.elements.q.value).slice(0, 20)); };
  form.onclick = e => { const b = e.target.closest('.qa-sugg'); if (b) { form.elements.q.value = b.textContent; run([b.textContent]); } };
  form.onchange = e => { if (e.target.name === 'lang') { drawSugg(); session.id = null; form.elements.follow.checked = false; form.elements.follow.closest('label').hidden = true; } };
  $('#qa-tout').onclick = e => { const b = e.target.closest('.qa-choice'); if (b) run([b.dataset.q], { choice: b.dataset.key, session: session.id }); };
}

// ---- 對話記錄
async function recordsTab(box, st) {
  const svc = st.svc;
  const q = hashQuery();
  const f = { result: q.get('result') || '', feedback: q.get('feedback') || '', q: q.get('q') || '', from: q.get('from') || '', to: q.get('to') || '', offset: 0, limit: 50 };
  box.innerHTML = `<div class="qa-records"><div>${panel(t('對話記錄'), `<form id="qa-rf" class="toolbar"><label>${t('結果')} ${select('result', [['', t('全部')], ...Object.keys(RESULT).map(k => [k, t(RESULT[k][0])])], f.result)}</label><label>${t('對方說')} ${select('feedback', [['', t('全部')], ['unhelpful', t('沒用')], ['helpful', t('有用')], ['none', t('沒有點過')]], f.feedback)}</label><label>${t('從')} ${input('from', f.from, 'type="date"')}</label><label>${t('到')} ${input('to', f.to, 'type="date"')}</label><label class="grow">${input('q', f.q, `placeholder="${esc(t('搜索問題'))}"`)}</label><button class="button">${t('篩選')}</button></form><div id="qa-rlist"></div><div id="qa-rpage" class="pagination"></div>`)}</div><div id="qa-rdetail"></div></div>`;
  const filtered = () => !!(f.result || f.feedback || f.q || f.from || f.to);
  const load = async () => {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '' && v !== null).map(([k, v]) => [k, String(v)])).toString();
    const res = await api('GET', `${API}/${svc.id}/records?${qs}`);
    const rows = res.data || [];
    const page = res.page || { total: 0, offset: 0, limit: 50 };
    $('#qa-rlist').innerHTML = table([t('時間'), t('問題'), t('結果'), t('對方說'), t('來源')], rows.map(r => `<tr class="qa-rrow" data-rid="${esc(r.id)}" tabindex="0"><td>${esc(fmtTime(r.at))}<span class="cell-sub">${esc(langName(r.lang))}</span></td><td class="wrap">${esc(r.question)}</td><td>${sp(RESULT, r.result)}${r.gapId ? `<span class="cell-sub">${esc(t('已記缺口 {id}', { id: r.gapId }))}</span>` : ''}</td><td>${r.feedback ? (r.feedback.helpful ? pill(t('有用'), 'green') : pill(t('沒用'), 'red')) + (r.feedback.reason ? `<span class="cell-sub">${esc(t(FEEDBACK_REASON[r.feedback.reason] || r.feedback.reason))}</span>` : '') : '—'}</td><td class="wrap">${esc(joinList(r.sources || []) || '—')}</td></tr>`), filtered() ? t('沒有符合條件的記錄') : t('還沒有人問過。試問不會出現在這裡。'));
    $('#qa-rpage').innerHTML = page.total ? `<span>${esc(t('共 {n} 條', { n: page.total }))}</span>${page.total > page.limit ? `<div class="actions"><button type="button" class="button" data-off="${page.offset - page.limit}" ${page.offset ? '' : 'disabled'} aria-label="${esc(t('上一頁'))}">‹</button><button type="button" class="button" data-off="${page.offset + page.limit}" ${page.offset + page.limit < page.total ? '' : 'disabled'} aria-label="${esc(t('下一頁'))}">›</button></div>` : ''}` : '';
    if (rows.length && !$('#qa-rdetail').innerHTML) $('#qa-rdetail').innerHTML = `<div class="panel panel-body muted">${esc(t('點一條記錄，看完整的對話和答案的來歷。'))}</div>`;
  };
  const detail = async rid => {
    const r = await get(`${API}/${svc.id}/records/${encodeURIComponent(rid)}`);
    $$('.qa-rrow').forEach(x => x.classList.toggle('sel', x.dataset.rid === rid));
    const knowledge = (r.used || []).filter(u => !['doc', 'object', 'file'].includes(u.kind));
    const turns = r.turns.map(x => `<div class="qa-q${x.id === r.id ? ' cur' : ''}"><span>${esc(x.question)}</span></div><div class="qa-a">${renderPublicAnswer(x.answer || '')}${x.sources?.length ? `<small class="muted">${esc(t('來源：{list}', { list: joinList(x.sources) }))}</small>` : ''}</div>`).join('');
    const listed = svc.page.suggestions.includes(r.question);
    $('#qa-rdetail').innerHTML = panel(esc(t('對話')), `<div class="panel-body"><div class="qa-chat">${turns}</div>
      <dl class="kv" style="margin-top:10px"><dt>${t('結果')}</dt><dd>${sp(RESULT, r.result)}</dd><dt>${t('用什麼回答')}</dt><dd>${esc(composerText(r.composer))}${r.ms ? `<span class="cell-sub">${esc(t('{s} 秒', { s: (r.ms / 1000).toFixed(1) }))}</span>` : ''}</dd>${r.rewritten ? `<dt>${t('按這個意思去找')}</dt><dd>${esc(r.rewritten)}</dd>` : ''}<dt>${t('用到的內容')}</dt><dd>${(r.used || []).map(u => idLink(u.kind === 'doc' ? u.id : u.subjectId || u.id, u.kind === 'doc' ? docRef(u.label, u.section) : u.label)).join('<br>') || '—'}</dd>${r.check ? `<dt>${t('發出前檢查')}</dt><dd>${checkHtml(r.check)}</dd>` : ''}${r.feedback ? `<dt>${t('對方說')}</dt><dd>${r.feedback.helpful ? pill(t('有用'), 'green') : pill(t('沒用'), 'red')} ${esc(r.feedback.reason ? t(FEEDBACK_REASON[r.feedback.reason] || r.feedback.reason) : '')}${r.feedback.comment ? `<span class="cell-sub">${esc(r.feedback.comment)}</span>` : ''}</dd>` : ''}${r.gapId ? `<dt>${t('知識缺口')}</dt><dd><a href="#gaps">${esc(r.gapId)}</a></dd>` : ''}<dt>${t('記錄編號')}</dt><dd class="mono">${esc(r.id)}</dd></dl>
      <div class="actions" style="margin-top:12px">${can('qa:manage') && !r.gapId ? `<button class="button" id="qa-gap" title="${esc(t('記到 治理 › 知識缺口，提醒有人補這方面的內容'))}">${t('記為知識缺口')}</button>` : ''}${knowledge.length ? `<button class="button" id="qa-fb" title="${esc(t('告訴維護的人這條知識寫錯了'))}">${t('反映知識有誤')}</button>` : ''}${can('qa:manage') && !listed && r.lang === svc.page.defaultLanguage ? `<button class="button" id="qa-sugg" title="${esc(t('顯示在外部頁面上，點一下就能問'))}">${t('設為建議問題')}</button>` : ''}${can('qa:manage') && !svc.scope.all ? `<button class="button" id="qa-block" title="${esc(t('含屏蔽詞的內容不對外使用；答案裡出現也會攔下'))}">${t('加入屏蔽詞')}</button>` : ''}</div></div>`);
    $('#qa-gap')?.addEventListener('click', async () => { try { const g = (await post(`${API}/${svc.id}/records/${r.id}/gap`)).data; toast(t('已記為知識缺口 {id}', { id: g.gapId })); await detail(rid); await load(); } catch (err) { showError(err); } });
    $('#qa-fb')?.addEventListener('click', () => modal(t('反映知識有誤'), `<p class="notice warn">${esc(t('提交後，若該知識為 L0 將降為 L1 並排入重驗。'))}</p>${field(t('哪條知識有誤'), select('targetId', knowledge.map(u => [u.id, `${u.label} · ${u.id}`]), knowledge[0].id))}${field(t('哪裡有誤'), textarea('comment', r.feedback?.comment || '', 'required'))}`, { label: t('提交反饋'), run: async () => { const b = $('#dialog-content'); await post('/api/v1/feedback', { targetId: $('[name=targetId]', b).value, comment: $('[name=comment]', b).value, question: r.question }); toast(t('反饋已提交')); } }));
    $('#qa-sugg')?.addEventListener('click', async () => {
      const list = st.svc.page.suggestions;
      if (list.includes(r.question)) return toast(t('已經是建議問題'));
      if (list.length >= 6) return toast(t('建議問題最多 6 個：先到「頁面文字」刪掉一個'), 5000);
      try { await save(st, { page: { suggestions: [...list, r.question] } }); $('#qa-sugg')?.remove(); } catch (err) { showError(err); }
    });
    $('#qa-block')?.addEventListener('click', () => modal(t('加入屏蔽詞'), `${field(t('屏蔽詞'), input('term', '', 'required'))}<p class="muted" style="font-size:12px">${esc(t('資料裡出現屏蔽詞，那份資料就不會用來回答；萬一答案裡出現，也會攔下不發。'))}</p>`, { label: t('加入'), run: async () => { const term = $('#dialog-content [name=term]').value.trim(); if (!term) throw new Error(t('請先填寫')); await save(st, { scope: { blockedTerms: [...new Set([...st.svc.scope.blockedTerms, term])] } }); } }));
  };
  $('#qa-rf').onsubmit = e => { e.preventDefault(); const el = e.target.elements; Object.assign(f, { result: el.result.value, feedback: el.feedback.value, from: el.from.value, to: el.to.value, q: el.q.value.trim(), offset: 0 }); $('#qa-rdetail').innerHTML = ''; load().catch(err => showError(err)); };
  $('#qa-rpage').onclick = e => { const b = e.target.closest('[data-off]'); if (!b || b.disabled) return; f.offset = Math.max(0, Number(b.dataset.off)); load().catch(err => showError(err)); };
  $('#qa-rlist').onclick = e => { const tr = e.target.closest('.qa-rrow'); if (tr) detail(tr.dataset.rid).catch(err => showError(err)); };
  $('#qa-rlist').onkeydown = e => { if (e.key === 'Enter') { const tr = e.target.closest('.qa-rrow'); if (tr) detail(tr.dataset.rid).catch(err => showError(err)); } };
  await load();
  const open = q.get('open');
  if (open) await detail(open).catch(() => {});
}
