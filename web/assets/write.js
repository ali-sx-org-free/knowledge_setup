// 受控寫入的後台介面（docs/api/action-write.md）：登記、預檢與發布、執行與試跑、執行記錄。
//  - 目標專案、表名規則、生命週期、來源表都來自伺服器的策略，這裡只顯示，不能改；
//  - 發布分兩步：先預檢，看過結果再按「確認受控寫入並發布」；
//  - 每次執行都要重新輸入表名，對話框每次打開都是空的；試跑草稿也會真的建表，說明寫在最上面。
import { $, esc, toast, modal, showError, get, post, put, pill, vpill, tag, table, field, input, select, textarea, fmtTime } from './core.js';
import { t, tk } from './i18n.js';

export const WRITE_SCOPES = { publish: 'actions:publish-write', execute: 'actions:execute-write' };
/** 目前登入的人有沒有這一項寫入權限：管理員都有，負責人要另外授予。 */
export const canWrite = (me, what) => !!me && (me.isAdmin === true || (me.scopes || []).includes(WRITE_SCOPES[what]));

/** 查詢模板裡的參數名（{input.x}），按出現順序。 */
export const sqlParams = sql => [...new Set([...String(sql || '').matchAll(/\{input\.([A-Za-z_]\w*)\}/g)].map(m => m[1]))];

const facts = list => `<dl class="facts">${list.filter(Boolean).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
const code = v => `<code class="wrap-code">${esc(v)}</code>`;
const policyFacts = p => facts([
  [t('目標專案'), code(p.target.project)],
  [t('表名規則'), code(p.target.tablePattern)],
  [t('生命週期'), esc(t('{n} 天', { n: p.target.lifecycleDays }))],
  [t('來源表'), p.query.sources.map(s => `${code(s.table)}<span class="cell-sub">${esc(t('必須限定分區 {name}', { name: s.partition }))}</span>`).join('')],
  [t('查詢上限'), esc(t('{rows} 行，{chars} 字', { rows: p.query.maxRows, chars: p.query.maxLength }))],
  p.query.sqlPattern && [t('整條 SQL 要符合'), code(p.query.sqlPattern)],
  [t('逾時'), esc(t('{n} 秒', { n: p.timeoutSec }))]
]);

async function policyFor(sceneId, pipelineId) {
  const p = await get('/api/v1/write-policy');
  if (!p.configured) throw new Error(t('伺服器還沒有設定寫入策略：請運維設定 KNOWLEDGE_WRITE_POLICY_FILE 之後再登記寫入 Action'));
  if (p.error) throw new Error(t('伺服器的寫入策略不能用：{error}', { error: p.error }));
  const e = p.policies.find(x => x.sceneId === sceneId && x.pipelineId === pipelineId);
  if (!e) throw new Error(t('場景 {id} 沒有在伺服器的寫入策略裡獲得批准', { id: sceneId }));
  return e;
}

/** 登記或修改寫入 Action。base 是已登記的 Action，新建時沒有。draft 是預檢後返回修改時保留的表單內容。 */
export async function writeEditor(ctx, { base = null, pipelineId, sceneId, sceneName = null, draft = null }) {
  const policy = await policyFor(sceneId, pipelineId);
  const publisher = canWrite(ctx.me(), 'publish');
  const from = draft || base || {};
  const params = new Map((from.inputs || []).map(d => [d.name, d]));
  const title = base ? t('修改 {id}', { id: base.id }) : t('新建寫入 Action · {scene}', { scene: sceneName || sceneId });
  const html = `<div class="ed-root write-ed">
    <p class="notice warn">${esc(t('這個 Action 執行時會真的建一張新表。寫到哪個專案、表名怎麼取、保留多久都由伺服器的策略決定，這裡改不了。'))}</p>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('1. 基本'))}</h4>
      <div class="field-pair">${field(t('名稱'), input('name', from.name || '', `placeholder="${esc(t('例如：建補貨結果表'))}"`))}${field(t('誰可以執行（另外還要寫入執行權限）'), select('permission', ['contributor', 'owner'].map(r => [r, ctx.mapText(ctx.ROLE_TEXT, r)]), from.permission || 'contributor'))}</div>
      ${field(t('說明（選填）'), input('description', from.description || ''))}</div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('2. 伺服器批准的範圍'))}</h4><p class="muted ed-hint">${esc(policy.name)} · <span class="mono">${esc(sceneId)}</span> v${esc(policy.revision)}</p>${policyFacts(policy)}</div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('3. 查詢'))}</h4>${policy.query.callerSql ? `<p class="muted ed-hint">${esc(t('這個策略由調用者在執行時提交查詢，每次都按上面的範圍檢查。'))}</p>` : `<p class="muted ed-hint">${esc(t('只接受一條 SELECT：查一張批准的來源表，WHERE 用「分區 = 常量」限定分區，最後寫 LIMIT。每次不同的值寫成 {input.名稱}。'))}</p>${textarea('sql', from.write?.sql || '', `class="code" style="min-height:110px" spellcheck="false" aria-label="SQL" placeholder="SELECT … FROM ${esc(policy.query.sources[0].table)} WHERE ${esc(policy.query.sources[0].partition)} = {input.${esc(policy.query.sources[0].partition)}} LIMIT 100"`)}<div id="we-params"></div>`}</div></div>`;
  const val = n => $('#dialog-content').querySelector(`[name="${CSS.escape(n)}"]`)?.value ?? '';
  const collect = () => {
    const sql = val('sql').trim();
    return {
      ...(base ? { id: base.id } : {}),
      name: val('name').trim(), kind: '寫入', pipelineId, description: val('description').trim() || null, permission: val('permission'),
      rpa: { sceneId, revision: policy.revision, contentHash: policy.contentHash },
      inputs: policy.query.callerSql ? [] : sqlParams(sql).map(name => ({ name, label: val(`label:${name}`).trim() || null, pattern: val(`pattern:${name}`).trim() || null, example: val(`example:${name}`).trim() || null })),
      write: policy.query.callerSql ? {} : { sql }
    };
  };
  const send = body => (base ? put(`/api/v1/actions/${base.id}`, body) : post('/api/v1/actions', body));
  const saveDraft = async () => {
    const body = { ...collect(), enabled: false };
    const plan = (await send({ ...body, dryRun: true })).data;
    const r = await send({ ...body, version: plan.reviewVersion });
    toast(t('已存為草稿 {id}：正式執行前要先預檢並發布', { id: r.data.id }), 6000);
    ctx.render();
  };
  const preflight = async () => {
    const body = { ...collect(), enabled: true, review: { controlledWrite: true, readOnly: false } };
    const plan = (await send({ ...body, dryRun: true })).data;
    confirmPublish(ctx, { plan, body, policy, send, back: () => writeEditor(ctx, { base, pipelineId, sceneId, sceneName, draft: body }) });
    return true;
  };
  modal(title, html, publisher ? { label: t('預檢'), run: preflight } : { label: t('存為草稿'), run: saveDraft }, {
    wide: true,
    note: publisher ? t('預檢只做檢查：不保存，也不執行') : t('你沒有寫入發布權限，只能存為草稿，由有權限的人預檢並發布'),
    secondary: publisher ? { label: t('存為草稿'), run: saveDraft } : null
  });
  const sqlBox = $('#dialog-content [name=sql]');
  const drawParams = () => {
    // 改查詢時保留已經填好的參數
    for (const name of params.keys()) if ($(`#we-params [name="label:${CSS.escape(name)}"]`)) params.set(name, { name, label: val(`label:${name}`), pattern: val(`pattern:${name}`), example: val(`example:${name}`) });
    const names = sqlParams(sqlBox.value);
    const shown = [...document.querySelectorAll('#we-params tr[data-param]')].map(r => r.dataset.param);
    if (names.length && names.join() === shown.join()) return;
    for (const n of names) if (!params.has(n)) params.set(n, { name: n });
    $('#we-params').innerHTML = names.length ? `<div class="table-scroll"><table class="ed-table"><thead><tr><th>${esc(t('參數'))}</th><th>${esc(t('標籤'))}</th><th>${esc(t('格式（正則，必填）'))}</th><th>${esc(t('示例'))}</th></tr></thead><tbody>${names.map(n => { const d = params.get(n); return `<tr data-param="${esc(n)}"><td class="mono">${esc(n)}</td>${['label', 'pattern', 'example'].map(k => `<td>${input(`${k}:${n}`, d[k] || '', `spellcheck="false" aria-label="${esc(`${n} ${k}`)}"`)}</td>`).join('')}</tr>`; }).join('')}</tbody></table></div>` : '';
  };
  if (sqlBox) { sqlBox.addEventListener('input', drawParams); drawParams(); }
}

/** 發布的第二步：看過預檢結果再確認。確認按鈕就是獨立的受控寫入確認，帶上預檢返回的版本。 */
function confirmPublish(ctx, { plan, body, policy, send, back }) {
  const a = plan.action;
  modal(t('發布寫入 Action'), `<p class="notice">${esc(t('預檢通過：場景版本、內容雜湊、入參映射、輸出核對和查詢都符合伺服器的策略。還沒有保存。'))}</p>
    ${facts([[t('名稱'), esc(a.name)], [t('場景'), `<span class="mono">${esc(a.rpa.sceneId)}</span> v${esc(a.rpa.revision)}`], [t('誰可以執行'), esc(ctx.mapText(ctx.ROLE_TEXT, a.permission))], [t('變更'), esc(plan.created ? t('新建') : plan.before?.enabled ? t('取代目前已發布的定義') : t('發布草稿 {id}', { id: plan.id }))]])}
    ${policyFacts(policy)}
    ${a.write.sql ? `<h4 class="dialog-h">SQL</h4><pre class="mono-block">${esc(a.write.sql)}</pre>` : ''}
    <p class="muted ed-hint">${esc(t('審閱版本 {version}…；預檢之後定義、策略、管道或場景變了，發布會被拒絕。', { version: plan.reviewVersion.slice(0, 12) }))}</p>`, {
    label: t('確認受控寫入並發布'),
    run: async () => {
      const r = await send({ ...body, version: plan.reviewVersion });
      toast(t('已發布 {id}。執行它的人還要有寫入執行權限', { id: r.data.id }), 6000);
      ctx.render();
    }
  }, { wide: true, note: t('按下按鈕表示：你確認這個場景會寫入數據，並批准它按上面的範圍執行。確認人、時間、權限和版本會記在 Action 上。'), secondary: { label: t('返回修改'), run: async () => { await back(); return true; } } });
}

/** 執行已發布的寫入，或試跑已保存的草稿。每次都要重新輸入表名。 */
export async function openExecute(ctx, id, { trial = false } = {}) {
  const a = (await get('/api/v1/actions')).find(x => x.id === id);
  if (!a) throw new Error(t('找不到 Action {id}', { id }));
  const policy = await policyFor(a.rpa.sceneId, a.pipelineId);
  const warn = trial
    ? t('試跑不是模擬：會在 {project} 真的建一張新表，保留 {n} 天。這份草稿還沒有發布，請先確認查詢。', { project: policy.target.project, n: policy.target.lifecycleDays })
    : t('會在 {project} 真的建一張新表，保留 {n} 天。提交後不能在這裡撤回。', { project: policy.target.project, n: policy.target.lifecycleDays });
  const params = (a.inputs || []).map(d => field(d.label || d.name, input(`p:${d.name}`, '', `placeholder="${esc(d.example ? t('例如 {example}', { example: d.example }) : d.pattern || '')}" spellcheck="false" autocomplete="off"`), d.pattern ? t('格式 {pattern}', { pattern: d.pattern }) : '')).join('');
  modal(trial ? t('試跑草稿 {id}', { id }) : t('執行寫入 {id}', { id }), `<p class="notice warn">${esc(warn)}</p>
    ${field(t('新表名'), input('tableName', '', 'spellcheck="false" autocomplete="off"'), t('格式 {pattern}', { pattern: policy.target.tablePattern }))}
    ${params}${policy.query.callerSql ? field('SQL', textarea('sql', '', 'class="code" style="min-height:110px" spellcheck="false"')) : ''}
    ${field(t('再輸入一次表名，確認執行'), input('confirmWrite', '', 'spellcheck="false" autocomplete="off"'))}
    <div id="write-preview"></div>`, {
    label: trial ? t('試跑並建表') : t('執行寫入'),
    run: async () => {
      const r = await post(`/api/v1/actions/${id}/${trial ? 'trial-write' : 'execute'}`, { inputs: read(), confirmWrite: $('#dialog-content [name=confirmWrite]').value });
      ctx.OPS.showExecution(r.data.executionId);
      return true;
    }
  }, {
    note: t('同一張表只能提交一次；要重跑請換一個表名'),
    secondary: ctx.isOwner() ? {
      label: t('預覽（不執行）'),
      run: async () => {
        const v = (await post(`/api/v1/actions/${id}/preview`, { inputs: read() })).data;
        $('#write-preview').innerHTML = `<h4 class="dialog-h">${esc(t('會執行的內容'))}</h4>${v.usedBy ? `<p class="notice warn">${esc(t('這張表已經由執行 {id} 提交過，請換一個表名', { id: v.usedBy }))}</p>` : ''}<dl class="kv"><dt>${esc(t('目標表'))}</dt><dd class="mono">${esc(`${v.target.project}.${v.target.tableName}`)}</dd><dt>SQL</dt><dd><pre class="mono-block">${esc(v.sql)}</pre></dd></dl>`;
        return true;
      }
    } : null
  });
  function read() {
    const out = {};
    for (const el of $('#dialog-content').querySelectorAll('[name]')) {
      if (el.name === 'tableName') out.tableName = el.value;
      if (el.name === 'sql') out.sql = el.value;
      if (el.name.startsWith('p:') && el.value !== '') out[el.name.slice(2)] = el.value;
    }
    return out;
  }
}

/** 核對「提交結果不明」的執行。 */
export async function openRecover(ctx, id) {
  const e = await get(`/api/v1/action-executions/${id}`);
  modal(t('核對執行 {id}', { id }), `<p class="notice warn">${esc(t('不知道 RPA 有沒有收到這次提交，所以沒有自動重送。建議先到 RPA 或數據平台看看 {table} 建了沒有。', { table: e.target.locator }))}</p><p>${esc(t('「向 RPA 核對」用原來的編號再問一次：RPA 收到過就找回原來的運行；沒收到過才會真的開始執行。不會變成兩次。'))}</p>${field(t('輸入表名，確認核對'), input('confirmWrite', '', 'spellcheck="false" autocomplete="off"'))}`, {
    label: t('向 RPA 核對'),
    run: async () => {
      await post(`/api/v1/action-executions/${id}/recover`, { confirmWrite: $('#dialog-content [name=confirmWrite]').value });
      ctx.OPS.showExecution(id);
      return true;
    }
  });
}

// ------------------------------------------------------------------ 詳情與執行記錄
const NEXT = { write_draft: tk('草稿：要先預檢並發布，才能正式執行'), write_outdated: tk('場景發布了新版本：要由運維更新策略，再重新預檢並發布'), write_unapproved: tk('定義、策略或管道在發布後變了，或不是在這裡發布的：不能執行，要重新預檢並發布') };
/** Action 詳情裡的內容。 */
export function writeDetailHtml(a, row, ctx, pipeName, statePill) {
  const inputs = (a.inputs || []).map(d => `<tr><td class="mono">${esc(d.name)}</td><td>${esc(d.label || '')}</td><td class="mono wrap">${esc(d.pattern || (d.enum || []).join(' / '))}</td></tr>`);
  const r = a.review || {};
  return `${facts([
    [t('狀態'), statePill(row.state)],
    [t('場景'), `${esc(row.sceneName || a.rpa.sceneId)}<span class="cell-sub mono">${esc(a.rpa.sceneId)} v${esc(a.rpa.revision)}</span>`],
    [t('管道'), esc(pipeName(a.pipelineId))],
    [t('誰可以執行'), `${esc(ctx.mapText(ctx.ROLE_TEXT, a.permission) || '—')}<span class="cell-sub mono">+ ${esc(WRITE_SCOPES.execute)}</span>`]
  ])}
  ${NEXT[row.state] ? `<p class="notice warn">${esc(t(NEXT[row.state]))}</p>` : ''}
  <dl class="kv detail-kv"><dt>${esc(t('種類'))}</dt><dd>${vpill(a.kind, 'red', 'act')}</dd><dt>${esc(t('寫入審核'))}</dt><dd>${esc(r.controlledWrite ? t('{by} 於 {at} 確認受控寫入並發布', { by: r.by || '—', at: r.at ? fmtTime(r.at) : '—' }) : t('還沒有發布'))}${r.controlledWrite ? `<span class="cell-sub mono">${esc((r.scopes || []).join(' + '))} · ${esc(String(r.reviewedVersion || '').slice(0, 12))}</span>` : ''}</dd><dt>${esc(t('寫入策略'))}</dt><dd class="mono">${esc(a.write?.policyId || '—')} · ${esc(String(a.write?.policyHash || '').slice(0, 12))}</dd>${a.change?.by ? `<dt>${esc(t('最近修改'))}</dt><dd>${esc(`${a.change.by.name || a.change.by.id} · ${a.updatedAt ? fmtTime(a.updatedAt) : ''}`)}</dd>` : ''}${a.description ? `<dt>${esc(t('說明'))}</dt><dd>${esc(a.description)}</dd>` : ''}</dl>
  ${a.write?.sql ? `<h4 class="dialog-h">SQL</h4><pre class="mono-block">${esc(a.write.sql)}</pre>` : `<p class="muted">${esc(t('查詢由調用者在執行時提交，每次都按策略檢查'))}</p>`}
  ${inputs.length ? table([t('參數'), t('標籤'), t('約束')], inputs) : ''}`;
}

/** 詳情裡的按鈕：執行、試跑按權限顯示。 */
export function writeDetailOps(a, row, ctx) {
  const me = ctx.me();
  const roleOk = me?.isAdmin || a.permission !== 'owner' || me?.role === 'owner';
  const run = canWrite(me, 'execute') && roleOk;
  return [
    run && a.enabled !== false && row.state === 'current' ? `<button class="button danger" type="button" data-op="executeWrite" data-id="${esc(a.id)}">${esc(t('執行寫入'))}</button>` : '',
    run && a.enabled === false && canWrite(me, 'publish') ? `<button class="button" type="button" data-op="trialWrite" data-id="${esc(a.id)}">${esc(t('試跑（會建表）'))}</button>` : ''
  ].join('');
}

const VERDICT = { submitted: ['green'], mismatch: ['red'], failed: ['red'] };
export const writeVerdictPill = e => (e.verdict ? pill(e.verdictText || e.verdict, VERDICT[e.verdict]?.[0]) : '');
const DISPATCH_COLOR = { queued: 'blue', sending: 'blue', sent: 'green', refused: 'red', unknown: 'amber', blocked: 'red' };

/** 執行詳情。任務實例 ID 是主要結果；「已提交」不等於任務成功。 */
export function writeExecutionHtml(e, { stateHtml, runLink, me }) {
  const rows = [
    [t('狀態'), `${stateHtml}${e.terminal ? '' : ` <span class="muted">${t('（後台執行中，關閉此窗口不影響）')}</span>`}`],
    [t('派發'), pill(e.dispatch.stateName, DISPATCH_COLOR[e.dispatch.state])],
    [t('目標表'), `<span class="mono">${esc(`${e.write.project}.${e.write.tableName}`)}</span> <span class="muted">${esc(t('保留 {n} 天', { n: e.write.lifecycleDays }))}</span>`],
    [t('任務實例 ID'), e.result?.instanceId ? `<strong class="mono" id="write-instance">${esc(e.result.instanceId)}</strong><span class="cell-sub">${esc(e.followUp ? t('最終狀態要另外查：用取值 Action {id}，參數 {input} 填這個 ID', { id: e.followUp.actionId, input: e.followUp.input }) : t('最終狀態要用這個 ID 另外查詢'))}</span>` : '—'],
    ...(e.verdict === 'submitted' ? [] : [[t('說明'), esc([e.reasonText, e.detailText && e.detailText !== e.reasonText ? e.detailText : null].filter(Boolean).join(t('；')) || (e.terminal ? '—' : t('等待 RPA…')))]]),
    ['Action', `${tag(e.actionId)} ${esc(e.actionName || '')}${e.trial ? ` ${pill(t('試跑草稿'), 'amber')}` : ''}`],
    [t('調用者'), `${esc(e.requestedBy?.name || e.requestedBy?.id || '—')}${e.recoveredBy ? ` · ${esc(t('核對：{name}', { name: e.recoveredBy.name || e.recoveredBy.id }))}` : ''}`],
    [t('RPA 運行'), `${runLink}${e.rpa.status ? ` · ${esc(e.rpa.status)}` : ''} · ${esc(e.rpa.sceneId)} v${esc(e.rpa.expectedRevision)}`],
    ['SQL', `<pre class="mono-block">${esc(e.sql)}</pre>`]
  ];
  if (e.failures?.length) rows.push([t('對不上的欄位'), table([t('出參'), t('期望'), t('實際')], e.failures.map(f => `<tr><td class="mono">${esc(f.output)}</td><td class="mono">${esc(JSON.stringify(f.expected))}</td><td class="mono">${esc(JSON.stringify(f.actual))}</td></tr>`))]);
  rows.push([t('時間'), [`${t('受理')} ${fmtTime(e.createdAt)}`, e.submittedAt ? `${t('time|提交')} ${fmtTime(e.submittedAt)}` : '', e.finishedAt ? `${t('結束')} ${fmtTime(e.finishedAt)}` : ''].filter(Boolean).join(' · ')]);
  return `<dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl><div class="cell-actions" style="margin-top:12px">${writeExecutionOps(e, me)}</div>`;
}

export function writeExecutionOps(e, me) {
  if (e.state === 'unconfirmed') return canWrite(me, 'execute') ? `<button class="text-btn" data-op="recoverWrite" data-id="${esc(e.id)}">${esc(t('核對'))}</button>` : '';
  return e.state === 'expired' && e.rpa?.runId ? `<button class="text-btn" data-op="refreshExecution" data-id="${esc(e.id)}">${esc(t('重新讀取原運行'))}</button>` : '';
}

/** 掛上操作：執行、試跑、核對、修改。 */
export function registerWriteOps(ctx) {
  const guard = fn => async id => { try { await fn(id); } catch (err) { showError(err, $('#dialog').open ? $('#dialog-content') : undefined); } };
  Object.assign(ctx.OPS, {
    executeWrite: guard(id => openExecute(ctx, id)),
    trialWrite: guard(id => openExecute(ctx, id, { trial: true })),
    recoverWrite: guard(id => openRecover(ctx, id))
  });
}
export const editWriteAction = (ctx, a) => writeEditor(ctx, { base: a, pipelineId: a.pipelineId, sceneId: a.rpa.sceneId });
