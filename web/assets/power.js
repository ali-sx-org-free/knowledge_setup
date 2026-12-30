// 動力層頁面：Action、管道、RPA 場景目錄，以及批量審閱、場景詳情與結構化的 Action 編輯器。
// 交互設計見 docs/design/rpa-integration.md §13.1：
//  - 版本狀態一眼可見：每個 RPA Action 標出鎖定的版本和場景目前的發布版本（最新 / 待審閱 / 草稿）；
//  - 審閱按場景分組：同一個場景只看一次版本差異，一次採用整組 Action（一次 Git 提交）；
//  - 只讀確認就是按鈕本身（「確認只讀並採用」「確認只讀並啟用」），不再另外勾選「我已審閱」；
//  - 新建 Action 用表單填入參與判定規則，JSON 收在「進階」裡。
import { $, $$, esc, longText, toast, modal, showError, get, post, put, api, pill, vpill, tag, panel, table, field, input, select, textarea, setHeading, fmtTime } from './core.js';
import { t, tk, tv } from './i18n.js';
import { fetchEditor, editFetchAction, openConvert } from './fetch.js';
import { showValue, contractNotes } from './structured.js';
import { valueText } from './value-view.js';
import { writeEditor, editWriteAction, writeDetailHtml, writeDetailOps, registerWriteOps } from './write.js';

// ------------------------------------------------------------------ 純函數（test/power.test.js）
/** RPA Action 的版本狀態（與服務端 src/services/rpa-review.js 的 reviewState 對應）。checking：還在讀 RPA。 */
export const STATE_INFO = {
  current: [tk('最新'), 'green'],
  outdated: [tk('待審閱'), 'amber'],
  draft: [tk('草稿'), 'amber'],
  unpublished: [tk('場景未發布'), 'red'],
  archived: [tk('場景已歸檔'), 'red'],
  scene_missing: [tk('場景不存在'), 'red'],
  unknown: [tk('讀不到 RPA'), ''],
  // 受控寫入（kind 寫入）：不能批量審閱，只能逐個預檢並發布（write.js）
  write_draft: [tk('寫入草稿'), 'amber'],
  write_outdated: [tk('寫入待重新發布'), 'amber'],
  write_unapproved: [tk('寫入未獲批准'), 'red'],
  checking: [tk('檢查中…'), '']
};
export const REVIEWABLE = new Set(['outdated', 'draft']);
const PROBLEM = new Set(['unpublished', 'archived', 'scene_missing', 'unknown']);
const WRITE_STATES = new Set(['write_draft', 'write_outdated', 'write_unapproved']);

/** 還沒讀到 RPA 時的狀態：沒確認只讀的是草稿，其餘先標「檢查中」。 */
export const localState = a => (!a.rpa ? 'none' : a.kind === '寫入' ? (a.enabled === false ? 'write_draft' : 'checking') : a.review?.readOnly !== true ? 'draft' : 'checking');

/** 合併 Action 與版本狀態（GET /actions/status）。 */
export function mergeStatus(actions, status) {
  const byId = new Map((status || []).map(s => [s.id, s]));
  return actions.map(a => {
    const s = byId.get(a.id);
    return { ...a, state: s ? s.state : status ? (a.rpa ? 'unknown' : 'none') : localState(a), publishedRevision: s?.publishedRevision ?? null, sceneName: s?.sceneName || null };
  });
}

/** 篩選分組：待審閱、最新、寫入待發布、不可用、其他管道（非 RPA）。 */
export function bucketOf(row) {
  if (!row.rpa) return 'other';
  if (REVIEWABLE.has(row.state)) return 'review';
  if (WRITE_STATES.has(row.state)) return 'write';
  if (row.state === 'current') return 'current';
  return PROBLEM.has(row.state) ? 'problem' : 'checking';
}

export function countBuckets(rows) {
  const n = { all: rows.length, review: 0, current: 0, write: 0, problem: 0, other: 0, checking: 0, outdated: 0, draft: 0 };
  for (const r of rows) {
    n[bucketOf(r)] += 1;
    if (r.state === 'outdated' || r.state === 'draft') n[r.state] += 1;
  }
  return n;
}

export function filterRows(rows, { bucket = 'all', q = '', pipeline = '', scene = '', kind = '' } = {}) {
  const needle = q.trim().toLowerCase();
  return rows.filter(r => (bucket === 'all' || bucketOf(r) === bucket)
    && (!kind || r.kind === kind)
    && (!pipeline || r.pipelineId === pipeline)
    && (!scene || r.rpa?.sceneId === scene)
    && (!needle || [r.id, r.name, r.description, r.rpa?.sceneId, r.sceneName].some(v => String(v || '').toLowerCase().includes(needle))));
}

/** 能直接改種類成取值的：RPA 校驗 Action（設計 fetch-actions.md §9）。 */
export const canConvert = r => !!r.rpa && r.kind === '校驗' && !r.builtin;

const secText = ms => (ms ? t('{n} 秒', { n: Math.round(ms / 1000) }) : t('未宣告'));
const valText = (v, field) => (v === null || v === undefined ? '—' : field === 'enum' && Array.isArray(v) ? v.join(' / ') : showValue(v));
const FIELD_TEXT = { type: tk('型別'), enum: tk('可選值'), default: tk('預設值'), pattern: tk('格式') };
/** 一個入參或出參的宣告：型別、可選值、預設值。 */
export const specText = s => [s.type, s.enum ? t('可選 {values}', { values: s.enum.join(' / ') }) : '', s.default !== undefined && s.default !== null ? t('預設 {value}', { value: showValue(s.default) }) : '', s.pattern ? t('格式 {pattern}', { pattern: s.pattern }) : ''].filter(Boolean).join(t('，'));

/**
 * 兩個版本的契約差異 → 給人看的條目 [{ kind: add|remove|change, label, name, detail }]。
 * diff 來自 POST /actions/review-plan 的 groups[].changes[].diff。
 */
export function diffLines(diff) {
  if (!diff) return [];
  const out = [];
  const part = (m, [added, removed, changed]) => {
    for (const x of m.added) out.push({ kind: 'add', label: t(added), name: x.name, detail: specText(x) });
    for (const x of m.removed) out.push({ kind: 'remove', label: t(removed), name: x.name, detail: '' });
    for (const x of m.changed) out.push({ kind: 'change', label: t(changed), name: x.name, detail: x.changes.map(c => `${t(FIELD_TEXT[c.field] || c.field)} ${valText(c.before, c.field)} → ${valText(c.after, c.field)}`).join(t('；')) });
  };
  part(diff.inputs, [tk('新增入參'), tk('刪除入參'), tk('入參有變')]);
  part(diff.outputs, [tk('新增出參'), tk('刪除出參'), tk('出參有變')]);
  if (diff.loginRole) out.push({ kind: 'change', label: t('登入角色'), name: '', detail: `${diff.loginRole.before || t('不需要')} → ${diff.loginRole.after || t('不需要')}` });
  if (diff.deadlineMs) out.push({ kind: 'change', label: t('期限'), name: '', detail: `${secText(diff.deadlineMs.before)} → ${secText(diff.deadlineMs.after)}` });
  if (diff.verifyCount) out.push({ kind: 'change', label: t('獨立斷言'), name: '', detail: t('{before} → {after} 條', { before: diff.verifyCount.before ?? 0, after: diff.verifyCount.after ?? 0 }) });
  if (diff.script) out.push({ kind: 'change', label: t('腳本場景'), name: '', detail: diff.script.after ? t('改為 Python 腳本：請特別留意腳本內容') : t('不再是腳本場景') });
  if (diff.secrets) {
    for (const s of diff.secrets.added) out.push({ kind: 'add', label: t('新增 Secret'), name: s, detail: '' });
    for (const s of diff.secrets.removed) out.push({ kind: 'remove', label: t('刪除 Secret'), name: s, detail: '' });
  }
  return out;
}

/** 從客體定位格式（正則）和示例拆出分組；格式或示例不對時返回 error。 */
export function locatorGroups(pattern, example) {
  if (!pattern) return { groups: {}, error: null };
  let re;
  try { re = new RegExp(pattern, 'u'); } catch (err) { return { groups: null, error: t('格式不是合法的正則：{message}', { message: err.message }) }; }
  if (!example) return { groups: null, error: null };
  const m = re.exec(example);
  return m ? { groups: { ...(m.groups || {}) }, error: null } : { groups: null, error: t('示例不符合格式') };
}

/** 用示例客體的分組代入入參值，給人看提交給 RPA 的會是什麼。 */
export function renderExample(value, groups, example) {
  if (typeof value !== 'string') return value;
  return value.replace(/\{([a-zA-Z_][\w.]*)\}/g, (all, ref) => {
    const [root, name] = ref.split('.');
    if (root === 'locator') return groups && name in groups ? groups[name] : all;
    if (ref === 'object.locator') return example || all;
    return all;
  });
}

/** 表單值 → 入參值：數字與布林型別的入參把字面值轉成對應型別。 */
export function typedValue(raw, spec) {
  const v = String(raw ?? '').trim();
  if (/\{[a-zA-Z_][\w.]*\}/.test(v)) return v;
  if ((spec?.type === 'integer' || spec?.type === 'number') && v !== '' && Number.isFinite(Number(v))) return Number(v);
  if (spec?.type === 'boolean' && (v === 'true' || v === 'false')) return v === 'true';
  return v;
}

/** 判定規則 → 證據欄位：等於的存原值，非空的只存雜湊與長度；保留原有設定中仍存在的出參。 */
export function evidenceFor(expect, outputs, base = null) {
  const root = n => String(n).split('.')[0];
  const exists = n => root(n) in outputs;
  const keep = new Set((base?.keep || []).filter(exists));
  const digest = new Set((base?.digest || []).filter(exists));
  for (const e of expect) {
    if (keep.has(e.output) || digest.has(e.output)) continue;
    (e.nonEmpty ? digest : keep).add(e.output);
  }
  return { keep: [...keep], digest: [...digest] };
}

/** 守衛表要列的出參：契約裡的，加上已有守衛寫到下一層的（例如 rows.length），不列出來保存時就丟了。 */
export const guardOutputs = (outputs, guardBy) => [...Object.keys(outputs), ...[...guardBy.keys()].filter(n => !(n in outputs) && String(n).split('.')[0] in outputs)];
/** 適用的客體種類：表單只選一種；已登記的 Action 沒改這一項時原樣保留（可能有幾種，或沒有限定）。 */
export const keptKinds = (base, shown, picked) => (base.id && picked === shown ? base.objectKinds || [] : [picked, ...(base.objectKinds || []).slice(1).filter(k => k !== picked)]);

// ------------------------------------------------------------------ 共用的小元件
const ROLE_STATUS = { logged_in: tk('已登入'), needs_login: tk('需要登入'), none: tk('從未登入'), unknown: tk('狀態未知') };
const CHECK_COLOR = { ok: 'green', warn: 'amber', error: 'red' };
const CHECK_TEXT = { ok: tk('通過'), warn: tk('注意'), error: tk('不符') };
export const checkList = checks => `<ul class="timeline">${checks.map(c => `<li>${pill(c.rule ? `${c.rule} ${t(CHECK_TEXT[c.level])}` : t(CHECK_TEXT[c.level]), CHECK_COLOR[c.level])} ${esc(c.text)}</li>`).join('')}</ul>`;
const hashParams = () => new URLSearchParams(location.hash.split('?')[1] || '');
const statePill = state => (STATE_INFO[state] ? pill(t(STATE_INFO[state][0]), STATE_INFO[state][1]) : '');
const verHtml = (from, to) => (from && to && from !== to ? `<span class="ver old">v${esc(from)}</span><span class="ver-arrow" aria-label="${esc(t('升到'))}">→</span><span class="ver new">v${esc(to)}</span>` : from ? `<span class="ver">v${esc(from)}</span>` : '—');
const notOkChecks = checks => (checks || []).filter(c => c.level !== 'ok');

/** 場景的入參、出參兩張表。 */
function contractTables(c) {
  if (!c) return '';
  const ins = Object.entries(c.inputs || {}).map(([k, v]) => `<tr><td class="mono">${esc(k)}</td><td>${esc(v.type)}</td><td class="wrap">${esc(v.description || '')}${v.enum ? `<span class="cell-sub">${esc(t('可選 {values}', { values: v.enum.join(' / ') }))}</span>` : ''}${v.pattern ? `<span class="cell-sub mono">${esc(v.pattern)}</span>` : ''}${v.default !== undefined && v.default !== null ? `<span class="cell-sub">${esc(t('預設 {value}', { value: v.default }))}</span>` : ''}</td></tr>`);
  const outs = Object.entries(c.outputs || {}).map(([k, v]) => `<tr><td class="mono">${esc(k)}</td><td>${esc(v.type)}</td><td class="wrap">${esc(v.description || '')}</td></tr>`);
  return `<div class="contract-cols"><div><h4 class="dialog-h">${esc(t('入參（{n}）', { n: ins.length }))}</h4>${table([t('名稱'), t('型別'), t('說明')], ins, t('沒有入參'))}</div><div><h4 class="dialog-h">${esc(t('出參（{n}）', { n: outs.length }))}</h4>${table([t('名稱'), t('型別'), t('說明')], outs, t('沒有出參'))}</div></div>`;
}

/** 事實格：一行一組「標籤 + 值」，代替整段文字。 */
const facts = list => `<dl class="facts">${list.filter(Boolean).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>`;

const READ_ONLY_NOTE = tk('按下按鈕表示：你看過這個場景的版本，它只查詢資料，不下單、不審批、不修改數據。知識庫沒法自動判斷，確認人和時間會記在 Action 上。');

// ------------------------------------------------------------------ 批量審閱
/**
 * 審閱對話框：按場景分組列出版本差異和每個 Action 的檢查結果，一次採用勾選的 Action。
 * 需要先修改的 Action（例如守衛用到的出參在新版本裡沒有了）不能勾選，點「修改後採用」打開編輯器。
 */
export async function openReview(ids, ctx, { title = t('審閱 Action') } = {}) {
  modal(title, `<p class="muted">${esc(t('正在讀取場景的版本差異…'))}</p>`, null, { wide: true });
  let plan;
  try {
    plan = (await post('/api/v1/actions/review-plan', { ids })).data;
  } catch (err) {
    showError(err, $('#dialog-content'));
    return;
  }
  const adoptableIn = g => (g.error ? 0 : g.actions.filter(a => REVIEWABLE.has(a.state) && !a.blocked).length);
  plan.groups.sort((a, b) => adoptableIn(b) - adoptableIn(a));
  const pickable = plan.groups.flatMap(g => (g.error ? [] : g.actions.filter(a => REVIEWABLE.has(a.state) && !a.blocked).map(a => a.id)));
  const picked = new Set(pickable);
  const label = () => (picked.size ? t('確認只讀並採用（{n}）', { n: picked.size }) : t('確認只讀並採用'));
  const html = `<div class="review-root"><p class="review-lead">${esc(t('RPA 場景每發布一個新版本，都要有人確認它仍然只讀，Action 才會改用新版本；在那之前，這些 Action 發起的校驗會被拒絕。下面按場景列出版本變化，同一個場景的 Action 一起採用。'))}</p>
    ${plan.groups.map((g, i) => reviewGroupHtml(g, i, picked)).join('')}
    ${plan.skipped.length ? `<div class="notice warn">${esc(t('沒有列入審閱：'))}${plan.skipped.map(s => `${esc(s.id)}（${esc(s.reason)}）`).join(t('、'))}</div>` : ''}</div>`;
  modal(title, html, pickable.length ? {
    label: label(),
    run: async () => {
      if (!picked.size) throw new Error(t('請至少勾選一個 Action'));
      const r = await post('/api/v1/actions/review', { ids: [...picked], readOnly: true });
      const d = r.data;
      toast(d.skipped.length ? t('已採用 {n} 個 Action 的新版本；{m} 個沒有採用：{list}', { n: d.updated.length, m: d.skipped.length, list: d.skipped.map(s => s.id).join(t('、')) }) : t('已採用 {n} 個 Action 的新版本，現在可以發起校驗了', { n: d.updated.length }), 6000);
      ctx.render();
    }
  } : null, { wide: true, note: pickable.length ? t(READ_ONLY_NOTE) : '' });
  const btn = $('#dialog-action');
  const sync = () => {
    btn.textContent = label();
    btn.disabled = !picked.size;
    $$('#dialog-content .rg-all').forEach(all => {
      const boxes = $$(`#dialog-content .rg-pick[data-group="${all.dataset.group}"]:not(:disabled)`);
      all.checked = boxes.length > 0 && boxes.every(b => b.checked);
      all.indeterminate = !all.checked && boxes.some(b => b.checked);
    });
  };
  const rroot = $('#dialog-content .review-root');
  rroot.addEventListener('change', e => {
    const box = e.target;
    if (box.classList.contains('rg-pick')) {
      box.checked ? picked.add(box.dataset.id) : picked.delete(box.dataset.id);
      box.closest('tr')?.classList.toggle('picked', box.checked);
    }
    if (box.classList.contains('rg-all')) {
      $$(`#dialog-content .rg-pick[data-group="${box.dataset.group}"]:not(:disabled)`).forEach(b => {
        b.checked = box.checked;
        box.checked ? picked.add(b.dataset.id) : picked.delete(b.dataset.id);
        b.closest('tr')?.classList.toggle('picked', box.checked);
      });
    }
    sync();
  });
  rroot.addEventListener('click', async e => {
    const b = e.target.closest('[data-adopt]');
    if (!b) return;
    const g = plan.groups[Number(b.dataset.group)];
    try {
      const action = (await get('/api/v1/actions')).find(a => a.id === b.dataset.adopt);
      const entry = g.actions.find(a => a.id === action.id);
      const opts = { mode: 'adopt', base: action, pipelineId: g.pipelineId, sceneId: g.sceneId, sceneName: g.sceneName, revision: { number: g.to, contentHash: g.contentHash }, contract: g.contract, problems: entry.problems };
      await (action.kind === '取值' ? fetchEditor(ctx, opts) : actionEditor(ctx, opts));
    } catch (err) { showError(err, $('#dialog-content')); }
  });
  sync();
}

function reviewGroupHtml(g, i, picked) {
  const reviewable = g.actions.filter(a => REVIEWABLE.has(a.state));
  const head = `<header class="rg-head"><div class="rg-title"><strong>${esc(g.sceneName || g.sceneId)}</strong><span class="mono muted">${esc(g.sceneId)}</span><span class="muted">· ${esc(g.pipelineName || g.pipelineId)}</span></div>${g.to ? `<div class="rg-ver">${t('採用')} <span class="ver new">v${esc(g.to)}</span></div>` : ''}<span class="rg-count">${esc(t('{n} 個 Action', { n: g.actions.length }))}</span></header>`;
  if (g.error) return `<section class="review-group">${head}<div class="rg-body"><p class="notice warn">${esc(g.error)}</p>${rgActions(g, i, picked)}</div></section>`;
  const changes = g.changes.map(c => {
    if (c.error) return `<p class="notice warn">${esc(c.error)}</p>`;
    const lines = diffLines(c.diff);
    const n = g.actions.filter(a => a.from === c.from && REVIEWABLE.has(a.state)).length;
    return `<div class="rg-change"><h4 class="dialog-h">${verHtml(c.from, g.to)} <span class="muted">${esc(t('{n} 個 Action 停在 v{from}', { n, from: c.from }))}</span></h4>${lines.length ? `<ul class="diff-list">${lines.map(l => `<li class="${l.kind}"><span class="diff-mark" aria-hidden="true">${l.kind === 'add' ? '+' : l.kind === 'remove' ? '−' : '~'}</span><span class="diff-label">${esc(l.label)}</span>${l.name ? ` <code>${esc(l.name)}</code>` : ''}${l.detail ? ` <span class="muted">${esc(l.detail)}</span>` : ''}</li>`).join('')}</ul>` : `<p class="muted rg-same">${esc(t('入參、出參、登入角色、期限和獨立斷言都沒變。版本號變了表示步驟有改動，建議到 RPA 看一眼步驟。'))}</p>`}</div>`;
  }).join('');
  const drafts = reviewable.filter(a => a.state === 'draft').length;
  const draftNote = drafts ? `<p class="muted rg-same">${esc(t('{n} 個是還沒確認只讀的草稿：採用後同時啟用。', { n: drafts }))}</p>` : '';
  const warns = notOkChecks(g.conformance);
  return `<section class="review-group">${head}<div class="rg-body">${changes}${draftNote}${warns.length ? `<div class="rg-checks">${checkList(warns)}</div>` : ''}<details class="rg-contract"><summary>${esc(t('查看 v{n} 的入參和出參', { n: g.to }))}</summary>${contractTables(g.contract)}</details>${rgActions(g, i, picked)}</div></section>`;
}

function rgActions(g, i, picked) {
  const rows = g.actions.map(a => {
    const can = !g.error && REVIEWABLE.has(a.state) && !a.blocked;
    const warn = a.problems.filter(p => p.level === 'warn');
    let check;
    if (g.error || !REVIEWABLE.has(a.state)) check = a.state === 'current' ? `<span class="muted">${esc(t('已是最新'))}</span>` : statePill(a.state);
    else if (a.blocked) check = `<span class="bad-text">${esc(t('要先修改'))}</span><ul class="problem-list">${a.problems.map(p => `<li class="${p.level}">${esc(p.text)}</li>`).join('')}</ul><button type="button" class="text-btn" data-adopt="${esc(a.id)}" data-group="${i}">${esc(t('修改後採用'))}</button>`;
    else check = `<span class="ok-text">${esc(t('入參和判定規則都對得上'))}</span>${warn.length ? `<ul class="problem-list">${warn.map(p => `<li class="warn">${esc(p.text)}</li>`).join('')}</ul>` : ''}`;
    return `<tr class="${can && picked.has(a.id) ? 'picked' : ''}"><td class="sel"><input type="checkbox" class="rg-pick" data-id="${esc(a.id)}" data-group="${i}" ${can ? (picked.has(a.id) ? 'checked' : '') : 'disabled'} aria-label="${esc(t('選擇 {id}', { id: a.id }))}"></td><td class="rg-name"><span>${esc(a.name)}</span><span class="cell-sub mono">${esc(a.id)}${a.enabled ? '' : ` · ${esc(t('未啟用'))}`}</span></td><td>${verHtml(a.from, g.to && REVIEWABLE.has(a.state) ? g.to : null)}</td><td class="wrap">${check}</td></tr>`;
  });
  return `<div class="table-scroll rg-table"><table><thead><tr><th class="sel"><input type="checkbox" class="rg-all" data-group="${i}" ${g.error || !g.actions.some(a => REVIEWABLE.has(a.state) && !a.blocked) ? 'disabled' : ''} aria-label="${esc(t('全選這個場景'))}"></th><th>Action</th><th>${esc(t('版本'))}</th><th>${esc(t('檢查'))}</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

// ------------------------------------------------------------------ 結構化 Action 編輯器
const ROLE_OPTIONS = ctx => ['contributor', 'owner', 'consumer'].map(r => [r, ctx.mapText(ctx.ROLE_TEXT, r)]);
const RULES = [['equals', tk('等於')], ['nonEmpty', tk('非空')], ['', tk('不檢查')]];

/**
 * 新建、修改 RPA Action，或在採用新版本前修改映射。
 *   mode: create（從場景草稿）| edit（修改已登記的）| adopt（改到 revision 並採用）
 *   base: 草稿或已登記的 Action；revision: { number, contentHash }；contract: 這個版本的場景契約
 */
export async function actionEditor(ctx, { mode, base, pipelineId, sceneId, sceneName, revision, contract, problems = [] }) {
  const kinds = ctx.schema()?.objectCategories?.數字?.kinds || ['數據表'];
  const kind = base.objectKinds?.[0] || (kinds.includes('數據表') ? '數據表' : kinds[0]);
  const outputs = contract.outputs || {};
  const guardBy = new Map((base.check?.expect || []).map(e => [e.output, e]));
  const guardNames = guardOutputs(outputs, guardBy);
  const reviewedSame = mode === 'edit' && base.review?.readOnly === true && base.rpa?.revision === revision.number;
  const title = mode === 'create' ? t('新建 Action · {scene} v{n}', { scene: sceneName || sceneId, n: revision.number }) : mode === 'adopt' ? t('修改 {id} 並採用 v{n}', { id: base.id, n: revision.number }) : t('修改 {id}', { id: base.id });
  const inputRows = Object.entries(contract.inputs || {}).map(([name, spec]) => {
    const value = base.rpa?.inputs?.[name];
    const list = spec.enum ? `<datalist id="ed-enum-${esc(name)}">${spec.enum.map(v => `<option value="${esc(v)}">`).join('')}</datalist>` : '';
    return `<tr><td class="mono">${esc(name)}<span class="cell-sub">${esc(specText(spec))}</span></td><td class="wrap muted">${esc(spec.description || '')}</td><td class="ed-val"><input name="in:${esc(name)}" value="${esc(value ?? '')}" ${spec.enum ? `list="ed-enum-${esc(name)}"` : ''} placeholder="${esc(spec.default !== undefined && spec.default !== null ? t('留空用預設 {value}', { value: showValue(spec.default) }) : t('必填'))}" spellcheck="false">${list}<span class="cell-sub ed-example" data-for="${esc(name)}"></span></td></tr>`;
  });
  const guardRows = guardNames.map(name => {
    const g = guardBy.get(name);
    const rule = g ? (g.nonEmpty ? 'nonEmpty' : 'equals') : '';
    return `<tr><td class="mono">${esc(name)}<span class="cell-sub">${esc(outputs[name]?.type || '')}</span></td><td class="wrap muted">${esc(outputs[name]?.description || '')}</td><td>${select(`rule:${name}`, RULES.map(([v, l]) => [v, t(l)]), rule, 'class="ed-rule"')}</td><td class="ed-val"><input name="eq:${esc(name)}" value="${esc(g && !g.nonEmpty ? g.equals : '')}" ${rule === 'equals' ? '' : 'hidden'} spellcheck="false" placeholder="${esc(t('例如 {example}', { example: '{locator.databasePrefix}' }))}"><span class="cell-sub ed-example" data-eq="${esc(name)}"></span></td></tr>`;
  });
  const html = `<div class="ed-root">${mode === 'adopt' && problems.length ? `<div class="notice warn"><strong>${esc(t('照原樣採用 v{n} 會出錯，請先改好：', { n: revision.number }))}</strong><ul class="problem-list">${problems.map(p => `<li class="${p.level}">${esc(p.text)}</li>`).join('')}</ul></div>` : ''}
    <div class="ed-section"><h4 class="dialog-h">${esc(t('1. 基本'))}</h4>
      <div class="field-pair">${field(t('名稱'), input('name', base.name || '', `placeholder="${esc(t('例如：補貨詳情表 order_sku 生產取樣'))}"`))}${field(t('適用的客體種類'), select('objectKind', [...new Set([...kinds, kind])].map(k => [k, tv(k)]), kind))}</div>
      <div class="field-pair">${field(t('說明（選填）'), input('description', base.description || ''))}${field(t('誰可以發起'), select('permission', ROLE_OPTIONS(ctx), base.permission || 'contributor'))}</div></div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('2. 客體定位怎麼拆'))}</h4>
      <p class="muted ed-hint">${esc(t('客體的「定位」用正則拆成命名分組，入參和判定規則用 {locator.分組名} 引用。'))}</p>
      <div class="field-pair">${field(t('定位格式（正則）'), input('pattern', base.locator?.pattern || '', 'class="mono" spellcheck="false"'))}${field(t('定位示例'), input('example', base.locator?.example || '', `placeholder="${esc(t('例如 {example}', { example: 'adb_wdk_scm_dpartner.replenish_order' }))}" spellcheck="false"`))}</div>
      <div class="ed-groups" id="ed-groups"></div></div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('3. 每次提交給 RPA 的入參'))}</h4>
      <p class="muted ed-hint">${esc(t('寫 {locator.分組名} 表示從客體定位取值；其他內容是固定值，每次都一樣。下方灰字是用定位示例代入後的結果。'))}</p>
      ${inputRows.length ? `<div class="table-scroll"><table class="ed-table"><thead><tr><th>${esc(t('入參'))}</th><th>${esc(t('說明'))}</th><th>${esc(t('值'))}</th></tr></thead><tbody>${inputRows.join('')}</tbody></table></div>` : `<p class="muted">${esc(t('這個場景沒有入參'))}</p>`}</div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('4. 怎樣算通過'))}</h4>
      <p class="muted ed-hint">${esc(t('RPA 跑完後逐項核對出參，全部滿足才算通過。至少用一個「等於」核對回顯的欄位，確認場景查的就是這個客體。'))}</p>
      <div class="table-scroll"><table class="ed-table"><thead><tr><th>${esc(t('出參'))}</th><th>${esc(t('說明'))}</th><th>${esc(t('規則'))}</th><th>${esc(t('期望值'))}</th></tr></thead><tbody>${guardRows.join('')}</tbody></table></div></div>
    <details class="ed-adv" id="ed-adv"><summary>${esc(t('進階：直接編輯 JSON'))}</summary><p class="muted ed-hint">${esc(t('展開後保存時以這裡的 JSON 為準；收起則以上面的表單為準。'))}</p>${textarea('json', '', 'class="code" spellcheck="false" rows="14"')}</details></div>`;

  const root = () => $('#dialog-content .ed-root');
  const val = n => root().querySelector(`[name="${CSS.escape(n)}"]`)?.value ?? '';
  const collect = () => {
    const inputs = {};
    for (const [name, spec] of Object.entries(contract.inputs || {})) {
      const raw = val(`in:${name}`).trim();
      if (raw !== '') inputs[name] = typedValue(raw, spec);
    }
    const expect = [];
    for (const name of guardNames) {
      const rule = val(`rule:${name}`);
      if (rule === 'nonEmpty') expect.push({ output: name, nonEmpty: true });
      else if (rule === 'equals') expect.push({ output: name, equals: typedValue(val(`eq:${name}`), outputs[name]) });
    }
    const pattern = val('pattern').trim();
    return {
      ...(base.id ? { id: base.id } : {}),
      name: val('name').trim(), kind: '校驗', pipelineId, description: val('description').trim() || null,
      objectKinds: keptKinds(base, kind, val('objectKind')), permission: val('permission'),
      rpa: { sceneId, revision: revision.number, contentHash: revision.contentHash, loginRole: contract.loginRole || null, inputs },
      locator: pattern ? { pattern, example: val('example').trim() || null } : null,
      check: { mode: 'exists', expect },
      evidence: evidenceFor(expect, outputs, base.evidence),
      schedule: 'manual'
    };
  };
  const bodyOf = () => {
    if (!$('#ed-adv').open) return collect();
    try { return JSON.parse(val('json')); } catch (e) { throw new Error(t('JSON 格式錯誤：{message}', { message: e.message })); }
  };
  const save = async ({ enable }) => {
    const body = bodyOf();
    body.review = { readOnly: enable };
    body.enabled = enable ? (reviewedSame ? base.enabled !== false : true) : false;
    const r = base.id ? await put(`/api/v1/actions/${base.id}`, body) : await post('/api/v1/actions', body);
    const id = r.data.id;
    if (!enable) toast(t('已存為草稿 {id}：確認只讀後才能發起校驗', { id }), 6000);
    else if (mode === 'create') toast(t('已建立並啟用 {id}。下一步：到客體頁把它掛到「可用 Action」，就能在綁定上發起校驗', { id }), 8000, { label: t('去客體'), run: () => { location.hash = '#objects'; } });
    else if (mode === 'adopt') toast(t('{id} 已改好並採用 v{n}', { id, n: revision.number }), 6000);
    else toast(t('已保存 {id}', { id }));
    (r.warnings || []).forEach(w => toast(w, 6000));
    ctx.render();
  };
  const primary = reviewedSame ? t('保存') : mode === 'adopt' ? t('確認只讀並採用 v{n}', { n: revision.number }) : t('確認只讀並啟用');
  modal(title, html, { label: primary, run: () => save({ enable: true }) }, {
    wide: true,
    note: reviewedSame ? '' : t(READ_ONLY_NOTE),
    secondary: reviewedSame ? null : { label: t('存為草稿（不啟用）'), run: () => save({ enable: false }) }
  });

  const refresh = () => {
    const { groups, error } = locatorGroups(val('pattern').trim(), val('example').trim());
    const box = $('#ed-groups');
    if (error) box.innerHTML = `<span class="bad-text">${esc(error)}</span>`;
    else if (groups && Object.keys(groups).length) box.innerHTML = `${esc(t('示例拆出：'))}${Object.entries(groups).map(([k, v]) => `<span class="kv-chip"><code>${esc(k)}</code> = ${esc(v)}</span>`).join(' ')}`;
    else box.innerHTML = `<span class="muted">${esc(val('pattern').trim() ? t('填一個定位示例，看看會拆出什麼') : t('沒有定位格式：入參只能用固定值或 {object.locator}'))}</span>`;
    const ex = val('example').trim();
    $$('#dialog-content .ed-example[data-for]').forEach(el => {
      const v = val(`in:${el.dataset.for}`);
      const shown = groups && /\{/.test(v) ? renderExample(v, groups, ex) : '';
      el.textContent = shown && shown !== v ? t('示例：{value}', { value: shown }) : '';
    });
    $$('#dialog-content .ed-example[data-eq]').forEach(el => {
      const v = val(`eq:${el.dataset.eq}`);
      const on = val(`rule:${el.dataset.eq}`) === 'equals';
      const shown = on && groups && /\{/.test(v) ? renderExample(v, groups, ex) : '';
      el.textContent = shown && shown !== v ? t('示例：{value}', { value: shown }) : '';
    });
  };
  root().addEventListener('input', refresh);
  root().addEventListener('change', e => {
    if (e.target.classList.contains('ed-rule')) {
      const eq = root().querySelector(`[name="${CSS.escape(`eq:${e.target.name.slice(5)}`)}"]`);
      eq.hidden = e.target.value !== 'equals';
      if (!eq.hidden && !eq.value) eq.focus();
    }
    refresh();
  });
  $('#ed-adv').addEventListener('toggle', () => {
    if ($('#ed-adv').open) root().querySelector('[name=json]').value = JSON.stringify(collect(), null, 2);
  });
  refresh();
}

/** 編輯已登記的 RPA Action：讀它鎖定版本的契約。 */
async function editRpaAction(ctx, a) {
  if (a.kind === '取值') return editFetchAction(ctx, a);
  if (a.kind === '寫入') return editWriteAction(ctx, a);
  const sc = await get(`/api/v1/pipelines/${encodeURIComponent(a.pipelineId)}/scenes/${encodeURIComponent(a.rpa.sceneId)}?revision=${a.rpa.revision}`);
  if (!sc.contract) throw new Error(t('讀不到場景 {id} v{n} 的契約', { id: a.rpa.sceneId, n: a.rpa.revision }));
  return actionEditor(ctx, { mode: 'edit', base: a, pipelineId: a.pipelineId, sceneId: a.rpa.sceneId, sceneName: sc.scene?.name, revision: { number: a.rpa.revision, contentHash: a.rpa.contentHash }, contract: sc.contract });
}

// ------------------------------------------------------------------ Action 詳情
/** 授權註冊（actions:register 金鑰代為註冊、修改、採用）的標記；值是 API 的值，不翻譯。 */
export const delegatedNote = x => (x?.method === 'delegated' ? ` · ${t('授權註冊（{scope}）', { scope: x.scope || 'actions:register' })}` : '');
/** 最近一次修改：誰、何時；授權金鑰另標權限。 */
const changeRow = a => (a.change?.by ? `<dt>${esc(t('最近修改'))}</dt><dd>${esc(`${a.change.by.name || a.change.by.id}${a.change.by.name && a.change.by.id ? `（${a.change.by.id}）` : ''}${a.updatedAt ? ` · ${fmtTime(a.updatedAt)}` : ''}${delegatedNote(a.change)}`)}</dd>` : '');
/** 一個映射值的來源：調用者、客體，或固定值；陣列和對象裡可能不止一種。 */
function sourceOf(value) {
  const text = JSON.stringify(value);
  return [/\{input\./.test(text) && t('調用者給的參數'), /\{locator\./.test(text) && t('從客體定位取'), /\{object\./.test(text) && t('取客體欄位')].filter(Boolean).join(t('、')) || t('固定值');
}

/** 允許的組合（rpa.combinations）：一行一組。 */
function combinationsHtml(list) {
  if (!list?.length) return '';
  const keys = Object.keys(list[0]);
  return `<h4 class="dialog-h">${esc(t('允許的組合（{n}）', { n: list.length }))}</h4>${table(keys.map(esc), list.map(c => `<tr>${keys.map(k => `<td class="mono wrap">${esc(showValue(c[k]))}</td>`).join('')}</tr>`))}<p class="muted ed-hint">${esc(t('代入後的入參要整組等於其中一行，否則不派發。'))}</p>`;
}

function rpaDetailHtml(a, row, ctx, pipeName) {
  const ins = Object.entries(a.rpa.inputs || {}).map(([k, v]) => `<tr><td class="mono">${esc(k)}</td><td class="mono wrap json-val">${esc(typeof v === 'string' ? v : valueText(v))}</td><td class="muted nowrap">${esc(sourceOf(v))}</td></tr>`);
  const guards = (a.check?.expect || []).map(e => `<tr><td class="mono">${esc(e.output)}</td><td>${e.nonEmpty ? esc(t('非空')) : `${esc(t('等於'))} <code>${esc(String(e.equals))}</code>`}</td></tr>`);
  const ev = a.evidence || {};
  const reviewed = a.review?.readOnly ? `${t('{by} 於 {at} 確認只讀', { by: a.review.by || '—', at: a.review.at ? fmtTime(a.review.at) : '—' })}${delegatedNote(a.review)}` : t('還沒確認只讀');
  return `${facts([
    [t('狀態'), `${statePill(row.state)}${a.enabled === false && row.state !== 'draft' ? ` ${pill(t('已停用'))}` : ''}`],
    [t('場景'), `${esc(row.sceneName || a.rpa.sceneId)}<span class="cell-sub mono">${esc(a.rpa.sceneId)}</span>`],
    [t('版本'), `${verHtml(a.rpa.revision, row.state === 'outdated' ? row.publishedRevision : null)}${row.state === 'outdated' ? `<span class="cell-sub">${esc(t('場景已發布 v{n}，審閱前不能發起校驗', { n: row.publishedRevision }))}</span>` : ''}`],
    [t('管道'), esc(pipeName(a.pipelineId))],
    [t('客體種類'), esc((a.objectKinds || []).map(k => tv(k)).join(t('、')) || t('不限'))],
    [t('誰可以發起'), esc(ctx.mapText(ctx.ROLE_TEXT, a.permission) || '—')]
  ])}
  <dl class="kv detail-kv"><dt>${esc(t('種類'))}</dt><dd>${vpill(a.kind, a.kind === '校驗' ? 'blue' : 'green', 'act')}${a.convertedFrom ? ` <span class="muted">${esc(t('由{kind}轉來（{at}）', { kind: tv(a.convertedFrom.kind, 'act'), at: a.convertedFrom.at ? fmtTime(a.convertedFrom.at) : '—' }))}</span>` : ''}</dd><dt>${esc(t('只讀確認'))}</dt><dd>${esc(reviewed)}</dd>${changeRow(a)}${a.locator ? `<dt>${esc(t('定位格式'))}</dt><dd><code class="wrap-code">${esc(a.locator.pattern)}</code>${a.locator.example ? `<span class="cell-sub">${esc(t('例如 {example}', { example: a.locator.example }))}</span>` : ''}</dd>` : ''}${a.description ? `<dt>${esc(t('說明'))}</dt><dd>${esc(a.description)}</dd>` : ''}</dl>
  ${a.kind === '取值' ? fetchDetailHtml(a, ins, guards) : `<div class="contract-cols"><div><h4 class="dialog-h">${esc(t('入參'))}</h4>${table([t('入參'), t('值'), t('來源')], ins, t('沒有入參'))}</div><div><h4 class="dialog-h">${esc(t('怎樣算通過'))}</h4>${table([t('出參'), t('規則')], guards, '—')}<p class="muted ed-hint">${esc(t('證據保留原值：{keep}；只存雜湊：{digest}', { keep: (ev.keep || []).join(t('、')) || '—', digest: (ev.digest || []).join(t('、')) || '—' }))}</p></div></div>`}`;
}

/** 取值 Action 的詳情：場景入參、調用者入參、返回欄位、守衛、能回答的問題。 */
function fetchDetailHtml(a, ins, guards) {
  const defs = (a.inputs || []).map(d => `<tr><td class="mono">${esc(d.name)}</td><td>${esc(d.label || '')}</td><td>${esc(d.type || 'string')}</td><td class="wrap">${esc([...contractNotes(d), d.pattern ? t('格式 {pattern}', { pattern: d.pattern }) : '', d.enum ? t('可選 {values}', { values: d.enum.join(' / ') }) : '', d.from?.objects ? t('來自{category}客體', { category: tv(d.from.objects) }) : '', d.from?.file ? t('來自附件 {id}', { id: d.from.file }) : ''].filter(Boolean).join(t('；')))}${d.schema ? `<details class="fe-schema"><summary>schema</summary><pre class="mono-block">${esc(JSON.stringify(d.schema, null, 2))}</pre></details>` : ''}</td></tr>`);
  const fields = (a.result?.fields || []).map(f => `<tr><td class="mono">${esc(f.name)}${a.result.primary === f.name ? ` ${pill(t('主值'), 'blue')}` : ''}</td><td>${esc(f.label || '')}</td><td>${esc(f.type)}${f.unit ? ` · ${esc(f.unit)}` : ''}</td><td class="wrap">${esc([f.codes ? t('代碼翻譯 {n} 個', { n: Object.keys(f.codes).length }) : '', f.private ? t('不交給模型') : ''].filter(Boolean).join(t('；')))}</td></tr>`);
  const q = a.answers?.questions || [];
  return `<div class="contract-cols"><div><h4 class="dialog-h">${esc(t('場景入參'))}</h4>${table([t('入參'), t('值'), t('來源')], ins, t('沒有入參'))}${combinationsHtml(a.rpa.combinations)}</div><div><h4 class="dialog-h">${esc(t('調用者入參'))}</h4>${table([t('名稱'), t('標籤'), t('類型'), t('約束')], defs, t('沒有調用者入參'))}</div></div>
  <div class="contract-cols"><div><h4 class="dialog-h">${esc(t('返回欄位（{shape}，最多 {n} 行）', { shape: a.result?.shape || '—', n: a.result?.maxRows ?? '—' }))}</h4>${table([t('欄位'), t('標籤'), t('類型'), t('說明')], fields, t('還沒有列出返回欄位'))}</div><div><h4 class="dialog-h">${esc(t('守衛'))}</h4>${table([t('出參'), t('規則')], guards, '—')}<h4 class="dialog-h">${esc(t('能回答的問題'))}</h4>${q.length ? `<ul class="plain-list">${q.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : `<p class="muted">${esc(t('還沒有寫'))}</p>`}${(a.answers?.keywords || []).length ? `<p class="muted ed-hint">${esc(t('關鍵詞：{list}', { list: a.answers.keywords.join(t('、')) }))}</p>` : ''}</div></div>`;
}

function actionDetail(a, row, ctx, pipeName) {
  const owner = ctx.isOwner();
  const ops = [
    a.rpa && owner && REVIEWABLE.has(row.state) ? `<button class="button primary" type="button" data-detail-review="${esc(a.id)}">${esc(t('審閱'))}</button>` : '',
    a.rpa && owner && a.kind === '校驗' ? `<button class="button" type="button" data-op="previewAction" data-id="${esc(a.id)}">${esc(t('預覽 / 試運行'))}</button>` : '',
    a.kind === '取值' && owner ? `<button class="button" type="button" data-op="trialFetch" data-id="${esc(a.id)}">${esc(t('試取值'))}</button>` : '',
    a.rpa || a.kind === '取值' ? `<a class="button" href="#executions/${esc(a.id)}">${esc(t('執行記錄'))}</a>` : '',
    a.kind === '取值' && a.enabled !== false ? `<button class="button" type="button" data-op="invoke" data-id="${esc(a.id)}">${esc(t('調用'))}</button>` : '',
    a.kind === '寫入' ? writeDetailOps(a, row, ctx) : '',
    owner && canConvert(a) ? `<button class="button" type="button" data-detail-convert="${esc(a.id)}">${esc(t('轉成取值'))}</button>` : '',
    owner && !a.builtin ? `<button class="button" type="button" data-detail-edit="${esc(a.id)}">${esc(a.rpa ? t('修改') : t('編輯 JSON'))}</button>` : ''
  ].join('');
  const body = a.kind === '寫入' ? writeDetailHtml(a, row, ctx, pipeName, statePill) : a.rpa ? rpaDetailHtml(a, row, ctx, pipeName) : `<dl class="kv">${[
    [t('名稱'), esc(a.name)],
    [t('說明'), `<div class="action-description">${esc(a.description || '—')}</div>`],
    [t('種類'), `${vpill(a.kind, a.kind === '校驗' ? 'blue' : 'green', 'act')}${a.check ? ` <span class="muted">${esc(a.check.mode)}</span>` : ''}`],
    [t('管道'), esc(pipeName(a.pipelineId))],
    [t('請求'), `<span class="mono">${esc(a.request?.method || '')} ${esc(a.request?.path || '')}</span>`],
    [t('輸入 / 輸出'), `${(a.inputs || []).map(i => tag(i.name)).join(' ') || '—'}${a.output?.path ? `<span class="cell-sub">${esc(t('輸出 {path}', { path: a.output.path }))}</span>` : ''}`],
    [t('調用權限'), esc(ctx.mapText(ctx.ROLE_TEXT, a.permission) || '—')]
  ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}${changeRow(a)}</dl>`;
  modal(`${a.id} · ${a.name}`, `${body}${ops ? `<div class="detail-ops">${ops}</div>` : ''}`, null, { wide: !!a.rpa });
}

// ------------------------------------------------------------------ JSON 對話框（HTTP / mock 管道與 Action）
const actionTemplate = () => ({ name: t('查詢可售庫存（SKU，倉庫）'), kind: '取值', pipelineId: 'P-0001', objectKinds: ['API'], request: { method: 'GET', path: '/inventory/v1/availability', query: { sku: '{input.sku}', warehouse: '{input.warehouse}' } }, inputs: [{ name: 'sku', label: 'SKU', required: true, pattern: 'SKU-\\d+', example: 'SKU-123' }, { name: 'warehouse', label: t('倉庫'), required: true, from: { objects: '物理' } }], result: { shape: 'value', fields: [{ name: 'available_qty', label: t('可售庫存'), type: 'integer', unit: t('件') }] }, answers: { questions: [t('SKU-123 在上海一號倉還有多少可售？')], keywords: [t('可售'), t('庫存')] }, permission: 'consumer', description: '' });
const pipelineTemplate = () => ({ name: t('API 網關'), type: 'http', baseUrl: 'https://gateway.internal.example', headers: { Authorization: 'Bearer ${env:GATEWAY_TOKEN}' }, timeoutMs: 8000, description: '' });
const rpaPipelineTemplate = () => ({ name: t('RPA（生產）'), type: 'rpa', baseUrl: 'http://rpa.internal:8081/agent-api/v1', headers: { Authorization: 'Bearer ${env:RPA_KB_TOKEN}' }, timeoutMs: 10000, rpa: { portalUrl: 'http://rpa.internal:8080', target: null, workerId: null, pollIntervalMs: 3000, maxPollIntervalMs: 15000, queueTimeoutSec: 300, deadlineSec: null, maxConcurrent: 2, sqlTableScenes: [], operationInputs: {} }, description: t('知識庫專用的 API 用戶端：scenes:read、runs:execute、runs:read') });

function jsonDialog(ctx, title, value, save) {
  modal(title, `${field(t('定義（JSON）'), textarea('json', JSON.stringify(value, null, 2), 'class="code" spellcheck="false"'))}<p class="muted" style="font-size:12px;margin-top:6px">${t('模板變量：{input.x}、{object.locator}、{item.structured.value}；管道憑證用 ${env:變數名}。這裡只登記只讀的請求；會寫入數據的場景從「場景目錄」登記成寫入 Action。')}</p>`, {
    label: t('保存'),
    run: async () => {
      let body;
      try { body = JSON.parse($('#dialog-content textarea').value); } catch (e) { throw new Error(t('JSON 格式錯誤：{message}', { message: e.message })); }
      const r = await save(body);
      if (r?.handled) return;
      toast(t('已保存'));
      ctx.render();
    }
  });
}

// ------------------------------------------------------------------ Action 頁
const BUCKETS = [['all', tk('全部')], ['review', tk('待審閱')], ['current', tk('最新')], ['write', tk('寫入待發布')], ['problem', tk('不可用')], ['other', tk('其他管道')]];

async function actionsPage(ctx) {
  const params = hashParams();
  const [list, pipelines] = await Promise.all([get('/api/v1/actions'), get('/api/v1/pipelines')]);
  const owner = ctx.isOwner();
  const pipeName = id => pipelines.find(p => p.id === id)?.name || id || '—';
  const rpaPipes = pipelines.filter(p => p.type === 'rpa');
  const st = { bucket: params.get('state') || 'all', q: params.get('q') || '', pipeline: params.get('pipeline') || '', scene: params.get('scene') || '', kind: params.get('kind') || '', picked: new Set(), status: null, statusPipes: [] };
  let rows = mergeStatus(list, null);
  ctx.setActions(owner ? `${rpaPipes.length ? `<a class="button" href="#${rpaPipes.length === 1 ? `scenes/${esc(rpaPipes[0].id)}` : 'pipelines'}">${t('從 RPA 場景新建')}</a>` : ''}<button class="button primary" id="add-action">${t('新增 Action（JSON）')}</button>` : '');
  ctx.content().innerHTML = `<div id="act-banner"></div><section class="panel act-panel"><div class="panel-header"><h2 id="act-title"></h2><div class="actions act-tools"><input type="search" id="act-q" placeholder="${esc(t('搜索名稱、ID、場景'))}" value="${esc(st.q)}" aria-label="${esc(t('搜索 Action'))}">${select('kind', [['', t('全部種類')], ['校驗', tv('校驗', 'act')], ['取值', tv('取值', 'act')], ['寫入', tv('寫入', 'act')]], st.kind, `id="act-kind" aria-label="${esc(t('種類'))}"`)}${pipelines.length > 1 ? select('pipeline', [['', t('全部管道')], ...pipelines.map(p => [p.id, `${p.id} ${p.name}`])], st.pipeline, `id="act-pipe" aria-label="${esc(t('nav|管道'))}"`) : ''}</div></div><div class="act-filters" id="act-filters" role="group" aria-label="${esc(t('按狀態篩選'))}"></div><div id="act-scene-chip"></div><div id="act-table"></div><div class="act-selbar" id="act-selbar" hidden></div></section>`;

  const draw = () => {
    const n = countBuckets(rows);
    $('#act-title').textContent = t('Action（{n}）', { n: list.length });
    // 沒有 RPA Action 時「其他管道」就等於「全部」，整排篩選都不顯示。
    const chips = BUCKETS.filter(([k]) => k === st.bucket || (k === 'all' ? true : k === 'other' ? n.other && n.other < n.all : n[k]));
    $('#act-filters').hidden = chips.length < 2 && !n.checking;
    $('#act-filters').innerHTML = chips.map(([k, label]) => `<button type="button" class="filter-chip ${k === st.bucket ? 'active' : ''} ${k === 'review' && n.review ? 'warn' : ''}" data-bucket="${k}" aria-pressed="${k === st.bucket}">${esc(t(label))}<b>${n[k]}</b></button>`).join('') + (n.checking ? `<span class="muted act-checking">${esc(t('正在讀取 RPA 場景的最新版本…'))}</span>` : '');
    $('#act-scene-chip').innerHTML = st.scene ? `<div class="act-scene-chip">${esc(t('只看場景 {id}', { id: st.scene }))} <button type="button" class="text-btn" id="act-clear-scene">${esc(t('清除'))}</button></div>` : '';
    const visible = filterRows(rows, st);
    const canPick = r => owner && (REVIEWABLE.has(r.state) || canConvert(r));
    const pickable = visible.filter(canPick);
    const head = `<thead><tr><th class="sel">${owner && pickable.length ? `<input type="checkbox" id="act-pick-all" ${pickable.every(r => st.picked.has(r.id)) ? 'checked' : ''} aria-label="${esc(t('選擇這一頁全部能審閱或轉換的 Action'))}">` : ''}</th><th>Action</th><th>${esc(t('場景 / 請求'))}</th><th>${esc(t('版本'))}</th><th>${esc(t('狀態'))}</th><th>${esc(t('操作'))}</th></tr></thead>`;
    const body = visible.map(r => {
      const src = r.rpa ? `${esc(r.sceneName || r.rpa.sceneId)}<span class="cell-sub mono">${esc(r.rpa.sceneId)}${pipelines.length > 1 ? ` · ${esc(pipeName(r.pipelineId))}` : ''}</span>` : `<span class="mono">${esc(r.request?.method || '')} ${esc(r.request?.path || '')}</span><span class="cell-sub">${esc(pipeName(r.pipelineId))}</span>`;
      const ver = r.rpa ? verHtml(r.rpa.revision, r.state === 'outdated' ? r.publishedRevision : null) : '<span class="muted">—</span>';
      const status = r.rpa ? `${statePill(r.state)}${r.enabled === false && !['draft', 'write_draft'].includes(r.state) ? ` ${pill(t('已停用'))}` : ''}` : `<span class="muted">${esc(t('不需審閱'))}</span>`;
      const ops = [
        owner && REVIEWABLE.has(r.state) ? `<button type="button" class="text-btn strong" data-review="${esc(r.id)}">${esc(t('審閱'))}</button>` : '',
        `<button type="button" class="text-btn" data-detail="${esc(r.id)}">${esc(t('詳情'))}</button>`,
        r.kind === '取值' && r.enabled !== false ? `<button type="button" class="text-btn" data-op="invoke" data-id="${esc(r.id)}">${esc(t('調用'))}</button>` : '',
        owner && canConvert(r) && !REVIEWABLE.has(r.state) ? `<button type="button" class="text-btn" data-convert="${esc(r.id)}">${esc(t('轉成取值'))}</button>` : ''
      ].join('');
      return `<tr class="${st.picked.has(r.id) ? 'picked' : ''}"><td class="sel">${canPick(r) ? `<input type="checkbox" class="act-pick" data-id="${esc(r.id)}" ${st.picked.has(r.id) ? 'checked' : ''} aria-label="${esc(t('選擇 {id}', { id: r.id }))}">` : ''}</td><td class="act-main"><button type="button" class="link-btn" data-detail="${esc(r.id)}" title="${esc(r.description || '')}">${esc(r.name)}</button><span class="cell-sub mono">${esc(r.id)} · ${esc(tv(r.kind, 'act'))}${r.convertedFrom ? ` · ${esc(r.convertedFrom.kind === '校驗' ? t('由校驗轉來') : t('由取值轉來'))}` : ''}</span></td><td class="act-src">${src}</td><td class="act-ver">${ver}</td><td class="act-state">${status}</td><td><div class="cell-actions">${ops}</div></td></tr>`;
    }).join('');
    $('#act-table').innerHTML = `<div class="table-scroll"><table class="act-table">${head}<tbody>${body || `<tr><td colspan="6" class="empty-cell">${esc(st.bucket === 'review' ? t('沒有待審閱的 Action，全部都是最新版本') : t('沒有相符的 Action'))}</td></tr>`}</tbody></table></div>`;
    // 頂部提示：有待審閱的就說清楚影響和怎麼做
    const pipeErr = st.statusPipes.filter(p => !p.ok);
    $('#act-banner').innerHTML = `${pipeErr.map(p => `<p class="notice warn act-note">${esc(t('讀不到 {name} 的場景清單，版本狀態暫時未知：{error}', { name: p.name, error: p.error || '' }))}</p>`).join('')}${owner && n.review ? `<div class="review-banner"><div><strong>${esc(t('{n} 個 Action 等你審閱', { n: n.review }))}</strong><span>${esc([n.outdated ? t('{n} 個落後於場景的最新版本，現在發起的校驗會被拒絕', { n: n.outdated }) : '', n.draft ? t('{n} 個是還沒確認只讀的草稿', { n: n.draft }) : ''].filter(Boolean).join(t('；')))}</span><span class="banner-hint">${esc(t('審閱按場景分組：同一個場景只看一次版本變化，整組一起採用。'))}</span></div><button type="button" class="button primary" id="review-all">${esc(t('審閱全部 {n} 個', { n: n.review }))}</button></div>` : ''}`;
    const selbar = $('#act-selbar');
    selbar.hidden = !st.picked.size;
    const allReview = rows.filter(r => owner && REVIEWABLE.has(r.state));
    const pickedRows = rows.filter(r => st.picked.has(r.id));
    const toReview = pickedRows.filter(r => REVIEWABLE.has(r.state));
    const toConvert = pickedRows.filter(canConvert);
    if (st.picked.size) selbar.innerHTML = `<span>${esc(t('已選 {n} 個', { n: st.picked.size }))}</span>${toReview.length < allReview.length ? `<button type="button" class="text-btn" id="act-pick-every">${esc(t('選擇全部 {n} 個待審閱', { n: allReview.length }))}</button>` : ''}<span class="grow"></span><button type="button" class="button" id="act-unpick">${esc(t('清除選擇'))}</button>${toConvert.length ? `<button type="button" class="button" id="act-convert-picked">${esc(t('轉成取值（{n}）', { n: toConvert.length }))}</button>` : ''}${toReview.length ? `<button type="button" class="button primary" id="act-review-picked">${esc(t('審閱所選（{n}）', { n: toReview.length }))}</button>` : ''}`;
  };

  const root = ctx.content();
  root.addEventListener('click', e => {
    const el = e.target.closest('button, a');
    if (!el) return;
    const bucket = el.dataset.bucket;
    if (bucket) { st.bucket = bucket; draw(); return; }
    if (el.dataset.detail) { const r = rows.find(x => x.id === el.dataset.detail); actionDetail(list.find(x => x.id === r.id), r, ctx, pipeName); return; }
    if (el.dataset.review) { openReview([el.dataset.review], ctx); return; }
    if (el.id === 'review-all') { openReview(rows.filter(r => REVIEWABLE.has(r.state)).map(r => r.id), ctx, { title: t('審閱全部待審閱的 Action') }); return; }
    if (el.id === 'act-review-picked') { openReview(rows.filter(r => st.picked.has(r.id) && REVIEWABLE.has(r.state)).map(r => r.id), ctx); return; }
    if (el.id === 'act-convert-picked') { openConvert(rows.filter(r => st.picked.has(r.id) && canConvert(r)).map(r => r.id), ctx); return; }
    if (el.dataset.convert) { openConvert([el.dataset.convert], ctx); return; }
    if (el.id === 'act-unpick') { st.picked.clear(); draw(); return; }
    if (el.id === 'act-pick-every') { rows.filter(r => owner && REVIEWABLE.has(r.state)).forEach(r => st.picked.add(r.id)); draw(); return; }
    if (el.id === 'act-clear-scene') { st.scene = ''; draw(); }
  });
  root.addEventListener('change', e => {
    if (e.target.classList.contains('act-pick')) { e.target.checked ? st.picked.add(e.target.dataset.id) : st.picked.delete(e.target.dataset.id); draw(); }
    if (e.target.id === 'act-pick-all') { filterRows(rows, st).filter(r => owner && (REVIEWABLE.has(r.state) || canConvert(r))).forEach(r => (e.target.checked ? st.picked.add(r.id) : st.picked.delete(r.id))); draw(); }
    if (e.target.id === 'act-pipe') { st.pipeline = e.target.value; draw(); }
    if (e.target.id === 'act-kind') { st.kind = e.target.value; draw(); }
  });
  $('#act-q').addEventListener('input', e => { st.q = e.target.value; draw(); });
  $('#add-action')?.addEventListener('click', () => jsonDialog(ctx, t('新增 Action'), { ...actionTemplate(), pipelineId: pipelines.find(p => p.type !== 'docs' && p.type !== 'rpa')?.id || 'P-0001' }, body => post('/api/v1/actions', body)));
  draw();
  if (owner && list.some(a => a.rpa)) {
    try {
      const r = await api('GET', '/api/v1/actions/status');
      st.status = r.data;
      st.statusPipes = r.pipelines || [];
      rows = mergeStatus(list, r.data);
    } catch (err) {
      st.statusPipes = [{ ok: false, name: 'RPA', error: err.message }];
      rows = mergeStatus(list, []);
    }
    if (document.body.contains($('#act-table'))) draw();
  }
}

// ------------------------------------------------------------------ 管道頁
async function pipelinesPage(ctx) {
  const [list, actions] = await Promise.all([get('/api/v1/pipelines'), get('/api/v1/actions')]);
  const owner = ctx.isOwner();
  ctx.setActions(owner ? `<button class="button" id="add-rpa-pipeline">${t('新增 RPA 管道')}</button><button class="button primary" id="add-pipeline">${t('新增管道')}</button>` : '');
  const typeName = { mock: [t('示意'), 'amber'], http: ['HTTP', 'blue'], rpa: ['RPA', 'green'], docs: [t('內置'), 'gray'] };
  const countCell = (p, status) => {
    const mine = actions.filter(a => a.pipelineId === p.id);
    if (!mine.length) return `<span class="muted">${esc(t('還沒有 Action'))}</span>`;
    const review = status ? status.filter(s => s.pipelineId === p.id && REVIEWABLE.has(s.state)).length : 0;
    return `<a href="#actions?pipeline=${esc(p.id)}">${esc(t('{n} 個 Action', { n: mine.length }))}</a>${review ? ` <a href="#actions?pipeline=${esc(p.id)}&state=review">${pill(t('{n} 個待審閱', { n: review }), 'amber')}</a>` : ''}`;
  };
  const draw = status => {
    ctx.content().innerHTML = `<p class="notice" style="margin-bottom:12px">${t('管道屬於基礎設施，使用者通常只看到 Action。示意（mock）管道按路由返回模板結果；接入真實系統時改為 http 類型。')} ${t('RPA 管道對應瀏覽器 RPA 上的一個 API 用戶端：先在這裡新增並測試，再打開「場景目錄」為場景新建 Action。')}</p>${panel(t('管道（{n}）', { n: list.length }), table(['ID', t('名稱'), t('類型'), t('地址 / 路由'), 'Action', t('操作')], list.map(p => `<tr><td>${tag(p.id)}</td><td class="wrap">${esc(p.name)}${p.description ? `<span class="cell-sub">${longText(p.description)}</span>` : ''}</td><td>${pill(...(typeName[p.type] || [p.type]))}</td><td class="mono wrap">${esc(p.type === 'mock' ? (p.routes || []).map(r => `${r.method || 'GET'} ${r.path}`).join('\n') : p.type === 'docs' ? t('本系統文檔庫') : p.baseUrl)}${p.rpa ? `<span class="cell-sub">${esc(t('並發 {n} · 排隊上限 {sec} 秒', { n: p.rpa.maxConcurrent, sec: p.rpa.queueTimeoutSec }))}${p.rpa.target ? ` · ${esc(p.rpa.target)}` : ''}</span>` : ''}</td><td class="pipe-count">${countCell(p, status)}</td><td><div class="cell-actions">${owner ? `${p.type === 'rpa' ? `<a class="button small" href="#scenes/${esc(p.id)}">${t('場景目錄')}</a>` : ''}<button class="text-btn test-pipe" data-id="${esc(p.id)}">${t('測試')}</button>${p.builtin ? '' : `<button class="text-btn edit-pipe" data-id="${esc(p.id)}">${t('編輯')}</button>`}` : ''}</div></td></tr>`), t('尚無管道')))}`;
    $$('.edit-pipe').forEach(b => (b.onclick = () => { const p = list.find(x => x.id === b.dataset.id); const { id, updatedAt, ...rest } = p; if (rest.rpa) rest.rpa = { sqlTableScenes: [], operationInputs: {}, ...rest.rpa }; jsonDialog(ctx, t('編輯 {id}', { id }), rest, body => put(`/api/v1/pipelines/${id}`, body)); }));
    $$('.test-pipe').forEach(b => (b.onclick = async () => {
      const r = await post(`/api/v1/pipelines/${b.dataset.id}/test`);
      if (!r.data.checks) return toast(t('{id}：{state}（{detail}）', { id: b.dataset.id, state: r.data.ok ? t('可用') : t('不可用'), detail: r.data.detail }), 5000);
      const m = r.data.meta;
      modal(t('測試 {id}', { id: b.dataset.id }), `<p class="notice ${r.data.ok ? '' : 'warn'}">${esc(r.data.detail)}</p>${checkList(r.data.checks)}${m ? `<dl class="kv" style="margin-top:12px"><dt>${t('API 用戶端')}</dt><dd>${esc(m.client?.name || m.client?.id || '—')}</dd><dt>${t('可用領域')}</dt><dd>${esc(m.domains ? m.domains.join(t('、')) : t('全部'))}</dd><dt>${t('排隊上限')}</dt><dd>${esc(m.limits?.queuedRuns ?? '—')}</dd><dt>${t('執行位置')}</dt><dd>${esc(m.target || '—')}</dd><dt>Worker</dt><dd>${(r.data.workers || []).map(w => `${esc(w.name || w.id)}（${esc(w.status)}）`).join(t('、')) || '—'}</dd></dl>` : ''}`);
    }));
  };
  draw(null);
  $('#add-pipeline')?.addEventListener('click', () => jsonDialog(ctx, t('新增管道'), pipelineTemplate(), body => post('/api/v1/pipelines', body)));
  $('#add-rpa-pipeline')?.addEventListener('click', () => jsonDialog(ctx, t('新增 RPA 管道'), rpaPipelineTemplate(), async body => {
    const r = await post('/api/v1/pipelines', body);
    toast(t('已新增 {id}。下一步：在場景目錄裡選場景、新建 Action', { id: r.data.id }), 8000);
    location.hash = `#scenes/${r.data.id}`;
    return { handled: true };
  }));
  if (owner && actions.some(a => a.rpa)) {
    const status = await get('/api/v1/actions/status').catch(() => null);
    if (status && document.body.contains($('.pipe-count'))) draw(status);
  }
}

// ------------------------------------------------------------------ 場景目錄
async function scenesPage(ctx, { param }) {
  const pipe = (await get('/api/v1/pipelines')).find(p => p.id === param);
  if (!pipe) throw new Error(t('找不到管道 {id}', { id: param }));
  setHeading(t('場景目錄 · {name}', { name: pipe.name }), t('RPA 上已發布的場景。一個場景可以登記多個校驗 Action（例如每張表一個）；場景發布新版本後，在這裡或 Action 頁審閱。'), `${t('動力層')} › ${t('nav|管道')} › ${pipe.id} › ${t('場景目錄')}`);
  ctx.setActions(`<a class="button" href="#pipelines">${t('返回管道')}</a><a class="button" href="#actions?pipeline=${esc(pipe.id)}">${t('這條管道的 Action')}</a>`);
  const r = await api('GET', `/api/v1/pipelines/${encodeURIComponent(param)}/scenes`);
  const scenes = r.data;
  const roles = r.roles;
  const pendingOf = sc => sc.actions.filter(a => REVIEWABLE.has(a.state));
  const pendingAll = scenes.flatMap(pendingOf);
  const roleLine = roles ? `<div class="role-line"><span class="muted">${t('登入角色')}</span>${roles.map(x => `<span class="role-chip">${esc(x.name || x.id)} ${pill(ctx.mapText(ROLE_STATUS, x.status), x.status === 'logged_in' ? 'green' : 'amber')}</span>`).join('') || `<span class="muted">${t('這個 API 用戶端沒有綁定任何登入角色')}</span>`}</div>` : '';
  const sum = sc => {
    const by = {};
    for (const a of sc.actions) by[a.state] = (by[a.state] || 0) + 1;
    return Object.entries(by).map(([s, n]) => pill(`${t(STATE_INFO[s]?.[0] || s)} ${n}`, STATE_INFO[s]?.[1] || '')).join(' ');
  };
  const sub = sc => `<tr class="scene-sub" data-sub="${esc(sc.id)}" hidden><td colspan="5"><div class="scene-sub-box"><table><thead><tr><th>ID</th><th>${esc(t('名稱'))}</th><th>${esc(t('版本'))}</th><th>${esc(t('狀態'))}</th></tr></thead><tbody>${sc.actions.map(a => `<tr><td class="mono">${esc(a.id)}</td><td class="wrap">${esc(a.name)}</td><td>${verHtml(a.revision, a.state === 'outdated' ? sc.publishedRevision : null)}</td><td>${statePill(a.state)}${a.enabled ? '' : ` ${pill(t('未啟用'))}`}</td></tr>`).join('')}</tbody></table></div></td></tr>`;
  const rowsHtml = list => list.map(sc => {
    const pending = sc.writeScene ? [] : pendingOf(sc);
    return `<tr class="scene-row" data-scene="${esc(sc.id)}"><td class="scene-main"><strong>${esc(sc.name || sc.id)}</strong>${sc.writeScene ? ` ${pill(t('寫入場景'), 'red')}` : ''}<span class="cell-sub mono">${esc(sc.id)}</span>${sc.description ? `<p class="scene-desc" title="${esc(sc.description)}">${esc(sc.description)}</p>` : ''}</td><td>${esc(sc.domainId || '—')}</td><td>v${esc(sc.publishedRevision)}</td><td class="scene-acts">${sc.actions.length ? `<button type="button" class="text-btn scene-toggle" data-toggle="${esc(sc.id)}" aria-expanded="false">${esc(t('{n} 個 Action', { n: sc.actions.length }))} <span class="caret" aria-hidden="true">▾</span></button><div class="state-sum">${sum(sc)}</div>` : `<span class="muted">${esc(t('還沒有 Action'))}</span>`}</td><td><div class="cell-actions scene-ops">${pending.length ? `<button type="button" class="button small warn" data-review-scene="${esc(sc.id)}">${esc(t('審閱 {n} 個', { n: pending.length }))}</button>` : ''}${sc.writeScene === 'blocked' ? `<span class="muted">${esc(t('沒有獲批准，不能登記'))}</span>` : `<button type="button" class="button small" data-new="${esc(sc.id)}">${esc(sc.writeScene ? t('新建寫入 Action') : t('新建 Action'))}</button>`}<button type="button" class="text-btn" data-scene-detail="${esc(sc.id)}">${esc(t('詳情'))}</button></div></td></tr>${sc.actions.length ? sub(sc) : ''}`;
  }).join('');
  ctx.content().innerHTML = `${roleLine}${pendingAll.length ? `<div class="review-banner"><div><strong>${esc(t('{n} 個 Action 等你審閱', { n: pendingAll.length }))}</strong><span>${esc(t('涉及 {m} 個場景。審閱前，落後的 Action 發起的校驗會被拒絕。', { m: scenes.filter(sc => pendingOf(sc).length).length }))}</span></div><button type="button" class="button primary" id="review-all">${esc(t('審閱全部 {n} 個', { n: pendingAll.length }))}</button></div>` : ''}
    <section class="panel"><div class="panel-header"><h2>${esc(t('場景（{n}）', { n: scenes.length }))}</h2><div class="actions"><input type="search" id="scene-q" placeholder="${esc(t('搜索場景名稱、ID、說明'))}" aria-label="${esc(t('搜索場景'))}"></div></div>
    <div class="table-scroll"><table class="scene-table"><thead><tr><th>${esc(t('場景'))}</th><th>${esc(t('領域'))}</th><th>${esc(t('發布版本'))}</th><th>Action</th><th>${esc(t('操作'))}</th></tr></thead><tbody id="scene-body">${rowsHtml(scenes) || `<tr><td colspan="5" class="empty-cell">${esc(t('沒有可註冊的場景（需要已發布、未歸檔）'))}</td></tr>`}</tbody></table></div></section>`;
  const root = ctx.content();
  root.addEventListener('click', async e => {
    const el = e.target.closest('button');
    if (!el) return;
    try {
      if (el.dataset.toggle) {
        const open = el.getAttribute('aria-expanded') !== 'true';
        el.setAttribute('aria-expanded', String(open));
        $(`tr[data-sub="${CSS.escape(el.dataset.toggle)}"]`, root).hidden = !open;
      }
      if (el.dataset.reviewScene) await openReview(pendingOf(scenes.find(s => s.id === el.dataset.reviewScene)).map(a => a.id), ctx);
      if (el.id === 'review-all') await openReview(pendingAll.map(a => a.id), ctx, { title: t('審閱全部待審閱的 Action') });
      if (el.dataset.new) await newFromScene(ctx, pipe.id, el.dataset.new);
      if (el.dataset.sceneDetail) await sceneDialog(ctx, pipe.id, el.dataset.sceneDetail);
    } catch (err) { showError(err); }
  });
  $('#scene-q').addEventListener('input', e => {
    const q = e.target.value.trim().toLowerCase();
    $('#scene-body').innerHTML = rowsHtml(scenes.filter(sc => !q || [sc.id, sc.name, sc.description].some(v => String(v || '').toLowerCase().includes(q)))) || `<tr><td colspan="5" class="empty-cell">${esc(t('沒有相符的場景'))}</td></tr>`;
  });
}

/** 場景草稿（校驗）→ 取值草稿：保留「等於」守衛，去掉證據和數據欄位上的「非空」守衛。 */
export const fetchDraft = draft => {
  const { evidence, schedule, ...rest } = draft;
  return { ...rest, kind: '取值', permission: 'consumer', enabled: false, check: { mode: 'exists', expect: (draft.check?.expect || []).filter(e => !e.nonEmpty) }, inputs: [], answers: { questions: [], keywords: [] } };
};

const sceneUrl = (pipelineId, sceneId, kind) => `/api/v1/pipelines/${encodeURIComponent(pipelineId)}/scenes/${encodeURIComponent(sceneId)}${kind ? `?objectKind=${encodeURIComponent(kind)}` : ''}`;
const defaultKind = ctx => { const kinds = ctx.schema()?.objectCategories?.數字?.kinds || ['數據表']; return kinds.includes('數據表') ? '數據表' : kinds[0]; };

async function newFromScene(ctx, pipelineId, sceneId) {
  const sc = await get(sceneUrl(pipelineId, sceneId, defaultKind(ctx)));
  if (sc.writeScene === 'approved') return writeEditor(ctx, { pipelineId, sceneId, sceneName: sc.scene?.name });
  const blocking = sc.conformance.filter(c => c.level === 'error');
  if (!sc.draft || blocking.length) return sceneDialog(ctx, pipelineId, sceneId, sc);
  return actionEditor(ctx, { mode: 'create', base: sc.draft, pipelineId, sceneId, sceneName: sc.scene?.name, revision: { number: sc.revision.number, contentHash: sc.revision.contentHash }, contract: sc.contract });
}

/** 場景詳情：一眼看到版本、登入角色、期限、規範檢查結果和已登記的 Action；契約與檢查明細收起。 */
async function sceneDialog(ctx, pipelineId, sceneId, loaded = null) {
  const sc = loaded || await get(sceneUrl(pipelineId, sceneId, defaultKind(ctx)));
  const name = sc.scene?.name || sceneId;
  if (!sc.revision) return modal(t('場景 {id}', { id: sceneId }), checkList(sc.conformance), null);
  const c = sc.contract;
  const bad = sc.conformance.filter(x => x.level === 'error');
  const warn = sc.conformance.filter(x => x.level === 'warn');
  const role = c.loginRole ? sc.conformance.find(x => x.rule === 'R5') : null;
  const pending = sc.writeScene ? [] : sc.actions.filter(a => REVIEWABLE.has(a.state));
  const confText = bad.length ? pill(t('{n} 項不符', { n: bad.length }), 'red') : warn.length ? pill(t('{n} 項注意', { n: warn.length }), 'amber') : pill(t('全部通過'), 'green');
  const actionsTable = sc.actions.length ? `<div class="table-scroll scene-acts-table"><table><thead><tr><th>ID</th><th>${esc(t('名稱'))}</th><th>${esc(t('版本'))}</th><th>${esc(t('狀態'))}</th></tr></thead><tbody>${sc.actions.map(a => `<tr><td class="mono">${esc(a.id)}</td><td class="wrap">${esc(a.name)}</td><td>${verHtml(a.rpa.revision, a.state === 'outdated' ? sc.revision.number : null)}</td><td>${statePill(a.state)}${a.enabled === false && a.state !== 'draft' ? ` ${pill(t('已停用'))}` : ''}</td></tr>`).join('')}</tbody></table></div>` : `<p class="muted">${esc(t('還沒有 Action。按「新建 Action」從這個場景生成一個。'))}</p>`;
  const html = `<p class="mono muted scene-id">${esc(sceneId)} · ${esc(pipelineId)}</p>${facts([
    [t('發布版本'), `v${esc(sc.revision.number)}`],
    [t('登入角色'), c.loginRole ? `${esc(c.loginRole)}${role ? ` ${pill(t(role.level === 'ok' ? '已登入' : '注意'), CHECK_COLOR[role.level])}` : ''}` : esc(t('不需要'))],
    [t('期限'), esc(secText(c.deadlineMs))],
    [t('獨立斷言'), esc(t('{n} 條', { n: c.verifyCount }))],
    [t('規範檢查'), confText]
  ])}
  ${sc.writeScene ? `<p class="notice warn">${esc(sc.writeScene === 'approved' ? t('這個場景會寫入數據：只能登記成寫入 Action，由有寫入發布權限的人預檢並發布，不能當成只讀。') : t('這個場景會寫入數據，但伺服器的寫入策略沒有批准它：不能登記成任何 Action。'))}</p>` : ''}
  ${c.description || sc.scene?.description ? `<p class="detail-desc">${esc(c.description || sc.scene.description)}</p>` : ''}
  ${bad.length || warn.length ? `<div class="rg-checks">${checkList([...bad, ...warn])}</div>` : ''}
  <div class="section-head"><h4 class="dialog-h">${esc(t('已登記的 Action（{n}）', { n: sc.actions.length }))}</h4>${pending.length ? `<button type="button" class="button small warn" id="scene-review">${esc(t('審閱 {n} 個', { n: pending.length }))}</button>` : ''}</div>
  ${actionsTable}
  <details class="rg-contract" ${sc.actions.length ? '' : 'open'}><summary>${esc(t('入參（{a}）和出參（{b}）', { a: Object.keys(c.inputs || {}).length, b: Object.keys(c.outputs || {}).length }))}</summary>${contractTables(c)}</details>
  <details class="rg-contract"><summary>${esc(t('規範檢查明細（{n} 項）', { n: sc.conformance.length }))}</summary>${checkList(sc.conformance)}</details>`;
  const editorOpts = { mode: 'create', pipelineId, sceneId, sceneName: name, revision: { number: sc.revision.number, contentHash: sc.revision.contentHash }, contract: c, operation: sc.operationInputs };
  modal(`${name} · v${sc.revision.number}`, html, sc.writeScene === 'approved' ? { label: t('新建寫入 Action'), run: async () => { await writeEditor(ctx, { pipelineId, sceneId, sceneName: name }); return true; } } : bad.length || !sc.draft ? null : {
    label: t('新建校驗 Action'),
    run: async () => { await actionEditor(ctx, { ...editorOpts, base: sc.draft }); return true; }
  }, {
    wide: true,
    note: sc.writeScene ? '' : bad.length ? t('有不符合規範的地方，不能從這個場景新建 Action') : t('校驗：確認知識對應的客體存在；取值：問答時實時讀數據'),
    secondary: bad.length || !sc.draft ? null : { label: t('新建取值 Action'), run: async () => { await fetchEditor(ctx, { ...editorOpts, base: fetchDraft(sc.draft) }); return true; } }
  });
  $('#scene-review')?.addEventListener('click', () => openReview(pending.map(a => a.id), ctx));
}

/** 掛上動力層頁面。ctx：isOwner、setActions、content、render、schema、mapText、ROLE_TEXT、OPS。 */
export function registerPowerPages(PAGES, ctx) {
  // 詳情對話框裡的「審閱」「修改」（對話框是全局共用的，用文檔級委派）
  document.addEventListener('click', async e => {
    const rv = e.target.closest('#dialog-content [data-detail-review]');
    const ed = e.target.closest('#dialog-content [data-detail-edit]');
    const cv = e.target.closest('#dialog-content [data-detail-convert]');
    if (!rv && !ed && !cv) return;
    try {
      if (rv) await openReview([rv.dataset.detailReview], ctx);
      if (cv) await openConvert([cv.dataset.detailConvert], ctx);
      if (ed) {
        const a = (await get('/api/v1/actions')).find(x => x.id === ed.dataset.detailEdit);
        if (a.rpa) await editRpaAction(ctx, a);
        else { const { id, updatedAt, ...rest } = a; jsonDialog(ctx, t('編輯 {id}', { id }), rest, body => put(`/api/v1/actions/${id}`, body)); }
      }
    } catch (err) { showError(err, $('#dialog-content')); }
  });
  PAGES.actions = () => actionsPage(ctx);
  PAGES.pipelines = () => pipelinesPage(ctx);
  PAGES.scenes = r => scenesPage(ctx, r);
  ctx.OPS.reviewAction = id => openReview([id], ctx);
  ctx.OPS.convertAction = id => openConvert([id], ctx);
  registerWriteOps(ctx);
}
