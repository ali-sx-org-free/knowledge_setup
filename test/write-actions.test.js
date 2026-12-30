// 受控寫入端到端（docs/api/action-write.md）：權限分離、預檢與發布、執行、防重複提交、重啟恢復，以及只讀流程繞不過去。
// 全部用虛構資料、臨時資料目錄和本地的模擬 RPA（scripts/mock-write.js），不連任何真實服務。
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { startServer, tmpDir } from './helpers.js';
import { mockWriteRpa, demoPolicy, WRITE_SCENE, RENAMED_SCENE, READ_SCENE, STATUS_SCENE, TEMPLATE_SQL } from '../scripts/mock-write.js';

const REGISTER = 'actions:register';
const PUBLISH = 'actions:publish-write';
const EXECUTE = 'actions:execute-write';
const TOKEN = 'mock-secret-token';
const rpa = mockWriteRpa({ token: TOKEN });
const { m } = rpa;
let rpaServer;
let policyFile;
let s;
let pipelineId;
const logs = [];
const logger = { log: x => logs.push(String(x)), warn: x => logs.push(String(x)), error: x => logs.push(String(x)) };
const setPolicy = patch => fs.writeFile(policyFile, JSON.stringify(demoPolicy(pipelineId, patch)));
const boot = async (dataDir, extra = {}) => {
  const srv = await startServer({ dataDir, env: { RPA_TOKEN: TOKEN, KNOWLEDGE_WRITE_POLICY_FILE: policyFile, ...extra }, executions: { tickMs: 20, minPollMs: 10, backoffMs: 20 } });
  srv.srv.ctx.logger = logger;
  srv.srv.ctx.writes.logger = logger;
  return srv;
};

before(async () => {
  rpaServer = await new Promise(resolve => { const x = rpa.app.listen(0, '127.0.0.1', () => resolve(x)); });
  policyFile = path.join(await tmpDir(), 'write-policy.json');
  s = await boot();
  const p = await s.admin('POST', '/api/v1/pipelines', { name: '虛構 RPA（寫入測試）', type: 'rpa', baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, headers: { authorization: 'Bearer ${env:RPA_TOKEN}' }, rpa: { pollIntervalMs: 10, maxPollIntervalMs: 20, maxConcurrent: 10 } });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  pipelineId = p.body.data.id;
});
after(async () => {
  await s.close();
  await new Promise(r => { rpaServer.close(r); rpaServer.closeAllConnections(); });
});
beforeEach(async () => { m.reset(); m.runMs = 0; await setPolicy(); });

async function issue(scopes, { kind = 'agent', role = 'contributor' } = {}, srv = s) {
  const r = await srv.admin('POST', '/admin/api/keys', { name: `虛構 ${kind} ${scopes.join(' ') || '無附加權限'}`, kind, role, scopes });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const { id, secret } = r.body.data;
  return { id, secret, call: (method, p, b) => srv.call(method, p, b, { authorization: `Bearer ${secret}` }) };
}
const spec = (patch = {}) => ({
  name: '虛構：建結果表', kind: '寫入', pipelineId,
  rpa: { sceneId: WRITE_SCENE, revision: 1, contentHash: `hash-${WRITE_SCENE}-v1` },
  inputs: [{ name: 'ds', label: '分區日期', pattern: '^20[0-9]{6}$', example: '20260101' }],
  write: { sql: TEMPLATE_SQL }, ...patch
});
const published = { enabled: true, review: { controlledWrite: true, readOnly: false } };
const draftOnly = { enabled: false };
const expectErr = (r, status, code) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.error.code, code, r.body.error.message); return r.body.error; };
const okData = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body.data; };

async function saveDraft(key, patch = {}) {
  const body = spec({ ...draftOnly, ...patch });
  const plan = okData(await key.call('POST', '/api/v1/actions', { ...body, dryRun: true }));
  return okData(await key.call('POST', '/api/v1/actions', { ...body, version: plan.reviewVersion }), 201);
}
async function publish(key, patch = {}, id = null) {
  const body = spec({ ...published, ...patch });
  const [method, p] = id ? ['PUT', `/api/v1/actions/${id}`] : ['POST', '/api/v1/actions'];
  const plan = okData(await key.call(method, p, { ...body, dryRun: true }));
  return okData(await key.call(method, p, { ...body, version: plan.reviewVersion }), id ? 200 : 201);
}
let seq = 100;
const nextTable = () => `demo_result_${++seq}`;
const req = (tableName, patch = {}) => ({ inputs: { tableName, ds: '20260101' }, confirmWrite: tableName, ...patch });
const settle = async (id, srv = s) => {
  const e = await srv.srv.ctx.writes.waitFor(id, 5000);
  assert.ok(e && ['done', 'rejected', 'expired', 'unconfirmed'].includes(e.state), `執行沒有結束：${JSON.stringify(e?.state)}`);
  return okData(await srv.admin('GET', `/api/v1/action-executions/${id}`));
};

test('權限分離：三項互不包含，已有的金鑰和負責人不會自動得到；授予、收回只動列出的，其他保留', async () => {
  const reg = await issue([REGISTER]);
  const pub = await issue([REGISTER, PUBLISH]);
  const exe = await issue([EXECUTE]);
  const owner = await issue([], { kind: 'human', role: 'owner' });
  // 只有註冊權：能存草稿，不能預檢發布，也不能發布
  const draft = await saveDraft(reg);
  assert.equal(draft.enabled, false);
  for (const extra of [{ dryRun: true }, { version: 'x' }]) expectErr(await reg.call('POST', '/api/v1/actions', { ...spec(published), ...extra }), 403, 'write_publish_required');
  expectErr(await reg.call('PUT', `/api/v1/actions/${draft.id}`, { ...spec(published), dryRun: true }), 403, 'write_publish_required');
  expectErr(await owner.call('POST', '/api/v1/actions', { ...spec(published), dryRun: true }), 403, 'write_publish_required');
  // 只有執行權：不能註冊、不能發布
  expectErr(await exe.call('POST', '/api/v1/actions', { ...spec(published), dryRun: true }), 403, 'forbidden');
  const a = await publish(pub);
  // 發布權不包含執行權；負責人也不自帶
  const t = nextTable();
  for (const k of [pub, reg, owner]) expectErr(await k.call('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 403, 'write_execute_required');
  assert.equal(m.posts, 0);
  // 單獨授予、收回：其他權限保留
  const both = await issue(['docs:publish', REGISTER]);
  assert.deepEqual(okData(await s.admin('PATCH', `/admin/api/keys/${both.id}`, { grant: [EXECUTE] })).scopes.sort(), ['docs:publish', REGISTER, EXECUTE].sort());
  assert.deepEqual(okData(await s.admin('PATCH', `/admin/api/keys/${both.id}`, { revoke: [EXECUTE] })).scopes.sort(), ['docs:publish', REGISTER].sort());
  assert.deepEqual(okData(await s.admin('PATCH', `/admin/api/keys/${owner.id}`, { grant: [PUBLISH, EXECUTE] })).scopes, [PUBLISH, EXECUTE]);
  for (const [kind, role] of [['agent', 'consumer'], ['human', 'contributor'], ['pipeline', 'contributor']]) expectErr(await s.admin('POST', '/admin/api/keys', { name: 'x', kind, role, scopes: [EXECUTE] }), 400, 'invalid_scope');
});

test('預檢：不保存、不派發；返回綁定原定義和新定義的 reviewVersion；發布必須帶版本，過期 409；記下審核人、時間、權限和版本', async () => {
  const pub = await issue([REGISTER, PUBLISH]);
  const count = s.srv.ctx.store.actions.size;
  const plan = okData(await pub.call('POST', '/api/v1/actions', { ...spec(published), dryRun: true }));
  assert.equal(plan.dryRun, true);
  assert.match(plan.reviewVersion, /^[0-9a-f]{64}$/);
  assert.equal(plan.policy.target.project, 'demo_project');
  assert.equal(s.srv.ctx.store.actions.size, count, '沒有保存');
  assert.equal(m.posts, 0, '沒有派發');
  for (const dryRun of ['true', 1, null]) expectErr(await pub.call('POST', '/api/v1/actions', { ...spec(published), dryRun }), 400, 'invalid_input');
  expectErr(await pub.call('POST', '/api/v1/actions', spec(published)), 400, 'version_required');
  expectErr(await s.admin('POST', '/api/v1/actions', spec(published)), 400, 'version_required');
  expectErr(await pub.call('POST', '/api/v1/actions', { ...spec({ ...published, name: '換了名字' }), version: plan.reviewVersion }), 409, 'stale_action');
  for (const review of [undefined, { readOnly: true }, { controlledWrite: true }, { controlledWrite: true, readOnly: true }, { controlledWrite: 'true', readOnly: false }]) expectErr(await pub.call('POST', '/api/v1/actions', { ...spec({ enabled: true, review }), dryRun: true }), 400, 'write_review_required');
  const a = okData(await pub.call('POST', '/api/v1/actions', { ...spec(published), version: plan.reviewVersion }), 201);
  assert.equal(a.review.controlledWrite, true);
  assert.equal(a.review.readOnly, false);
  assert.equal(a.review.by, pub.id);
  assert.equal(a.review.reviewedVersion, plan.reviewVersion);
  assert.deepEqual(a.review.scopes, [REGISTER, PUBLISH]);
  assert.ok(Date.parse(a.review.at));
  // 修改已發布的：預檢之後 Action 又被別人改了，舊版本不能發布
  const plan2 = okData(await pub.call('PUT', `/api/v1/actions/${a.id}`, { ...spec({ ...published, name: 'A' }), dryRun: true }));
  await publish(pub, { name: 'B' }, a.id);
  expectErr(await pub.call('PUT', `/api/v1/actions/${a.id}`, { ...spec({ ...published, name: 'A' }), version: plan2.reviewVersion }), 409, 'stale_action');
  // 預檢之後策略變了，也是過期
  const plan3 = okData(await pub.call('PUT', `/api/v1/actions/${a.id}`, { ...spec({ ...published, name: 'C' }), dryRun: true }));
  await setPolicy({ timeoutSec: 90 });
  expectErr(await pub.call('PUT', `/api/v1/actions/${a.id}`, { ...spec({ ...published, name: 'C' }), version: plan3.reviewVersion }), 409, 'stale_action');
});

test('發布前核對：策略缺失、場景沒獲批准、版本或內容雜湊變了、映射被改、調用者自帶策略、查詢越界，全部拒絕', async () => {
  const pub = await issue([REGISTER, PUBLISH]);
  const dry = (patch = {}) => pub.call('POST', '/api/v1/actions', { ...spec({ ...published, ...patch }), dryRun: true });
  const base = spec().rpa;
  expectErr(await dry({ rpa: { ...base, sceneId: 'demo-drop-table' } }), 403, 'write_scene_not_approved');
  expectErr(await dry({ rpa: { ...base, revision: 2 } }), 409, 'write_scene_changed');
  expectErr(await dry({ rpa: { ...base, contentHash: 'other' } }), 409, 'write_scene_changed');
  expectErr(await dry({ rpa: { ...base, inputs: { projectName: 'prod_project', targetTable: '{write.tableName}', lifecycle: '{write.lifecycleDays}', query: '{write.sql}' } } }), 409, 'write_mapping_changed');
  expectErr(await dry({ write: { sql: TEMPLATE_SQL, target: { project: 'prod' } } }), 400, 'write_policy_not_accepted');
  expectErr(await dry({ policy: { target: {} } }), 400, 'write_policy_not_accepted');
  expectErr(await dry({ write: { sql: 'DROP TABLE demo_source' }, inputs: [] }), 400, 'write_sql_rejected');
  expectErr(await dry({ write: { sql: 'SELECT a FROM other WHERE ds = {input.ds} LIMIT 1' } }), 400, 'write_sql_rejected');
  expectErr(await dry({ check: { mode: 'exists' } }), 400, 'invalid_input');
  expectErr(await dry({ inputs: [{ name: 'ds' }] }), 400, 'input_unchecked');
  expectErr(await dry({ permission: 'consumer' }), 400, 'invalid_input');
  // 場景在 RPA 上變了
  Object.assign(m.scenes[WRITE_SCENE], { published: 2 });
  expectErr(await dry(), 409, 'write_scene_changed');
  m.reset();
  m.scenes[WRITE_SCENE].hashes[1] = 'tampered';
  expectErr(await dry(), 409, 'write_scene_changed');
  m.reset();
  delete m.scenes[WRITE_SCENE].contracts[1].outputs.instanceId;
  expectErr(await dry(), 422, 'review_blocked');
  m.reset();
  // 策略檔壞了或不見了
  await fs.writeFile(policyFile, '{');
  expectErr(await dry(), 409, 'write_policy_unavailable');
  await fs.rm(policyFile);
  expectErr(await dry(), 409, 'write_policy_unavailable');
  assert.equal(m.posts, 0);
});

test('只讀流程繞不過去：勾只讀、改名、批量審閱、轉換、試取值、問答、直接推送 Git，都不能用寫入場景', async () => {
  const reg = await issue([REGISTER]);
  const consumer = await issue([], { role: 'consumer' });
  const fetchSpec = (sceneId, extra = {}) => ({
    name: '結果表概覽', kind: '取值', pipelineId, permission: 'consumer', review: { readOnly: true },
    rpa: { sceneId, revision: 1, contentHash: `hash-${sceneId}-v1`, inputs: { projectName: 'demo_project', targetTable: 'demo_result_001', lifecycle: 7, query: 'SELECT 1 FROM demo_source LIMIT 1' } },
    result: { shape: 'record', fields: [{ name: 'targetTable' }] }, answers: { questions: ['結果表現在怎樣'], keywords: ['結果表'] }, ...extra
  });
  // 策略批准的、策略列為寫入的、換了 ID 重新發布的（契約一樣）、固定入參是寫入語句的
  expectErr(await reg.call('POST', '/api/v1/actions', { ...fetchSpec(WRITE_SCENE), dryRun: true }), 409, 'write_scene');
  expectErr(await reg.call('POST', '/api/v1/actions', { ...fetchSpec(WRITE_SCENE, { kind: '校驗', check: { expect: [{ output: 'targetTable', nonEmpty: true }] } }), dryRun: true }), 409, 'write_scene');
  expectErr(await reg.call('POST', '/api/v1/actions', { ...fetchSpec('demo-drop-table'), dryRun: true }), 409, 'write_scene');
  expectErr(await reg.call('POST', '/api/v1/actions', { ...fetchSpec(RENAMED_SCENE), dryRun: true }), 409, 'write_scene');
  expectErr(await reg.call('POST', '/api/v1/actions', { ...fetchSpec(READ_SCENE, { rpa: { sceneId: READ_SCENE, revision: 1, contentHash: `hash-${READ_SCENE}-v1`, inputs: { tableName: 'DROP TABLE demo_source' } } }), dryRun: true }), 409, 'write_sql');
  expectErr(await s.admin('POST', '/api/v1/actions/ACT-9999/trial-fetch', { action: fetchSpec(WRITE_SCENE) }), 409, 'write_scene');
  expectErr(await s.admin('POST', '/api/v1/actions/ACT-9999/trial-ask', { action: fetchSpec(WRITE_SCENE), question: '結果表' }), 409, 'write_scene');
  // 管理員試取值一個改了 ID 的場景：受理時認不出，派發前讀到契約就攔下
  const trial = await s.admin('POST', '/api/v1/actions/ACT-9999/trial-fetch', { action: fetchSpec(RENAMED_SCENE), wait: 5 });
  assert.equal(m.posts, 0, JSON.stringify(trial.body));
  // 種類不能互改；寫入 Action 不能校驗、試運行、取值、試問，也不能掛到客體上
  const draft = await saveDraft(reg);
  expectErr(await reg.call('PUT', `/api/v1/actions/${draft.id}`, { ...fetchSpec(WRITE_SCENE), dryRun: true }), 409, 'write_kind_fixed');
  const o = okData(await s.admin('POST', '/api/v1/objects', { name: '虛構結果表', category: '數字', kind: '數據表', locator: 'demo.result', source: '虛構' }), 201);
  expectErr(await s.admin('PATCH', `/api/v1/objects/${o.id}`, { actionIds: [draft.id] }), 422, 'write_action');
  expectErr(await s.admin('POST', `/api/v1/actions/${draft.id}/trial`, { objectId: o.id }), 409, 'write_action');
  assert.equal((await consumer.call('POST', `/api/v1/actions/${draft.id}/invoke`, { inputs: {} })).status, 400);
  // 批量審閱、批量轉換：列為跳過
  for (const p of ['review-plan', 'convert-plan']) {
    const plan = okData(await reg.call('POST', `/api/v1/actions/${p}`, { ids: [draft.id] }));
    assert.deepEqual(plan.skipped.map(x => [x.id, x.code]), [[draft.id, 'write_action']], p);
  }
  // 直接推送知識倉庫：把一個只讀 Action 指向寫入場景，或把草稿改成已啟用
  const store = s.srv.ctx.store;
  store.actions.set('ACT-9001', { id: 'ACT-9001', ...fetchSpec(WRITE_SCENE), check: { mode: 'exists', expect: [] }, inputs: [], enabled: true });
  expectErr(await consumer.call('POST', '/api/v1/actions/ACT-9001/invoke', { inputs: {} }), 409, 'write_scene');
  const asked = await consumer.call('POST', '/api/v1/ask', { question: '結果表現在怎樣？', wait: 1 });
  assert.equal(asked.status, 200);
  store.actions.set(draft.id, { ...store.actions.get(draft.id), enabled: true, review: { controlledWrite: true, readOnly: false } });
  expectErr(await s.admin('POST', `/api/v1/actions/${draft.id}/execute`, req(nextTable())), 409, 'write_not_approved');
  const st = okData(await s.admin('GET', '/api/v1/actions/status')).find(x => x.id === draft.id);
  assert.equal(st.state, 'write_unapproved');
  store.actions.delete('ACT-9001');
  store.actions.delete(draft.id);
  assert.equal(m.posts, 0);
  assert.equal(m.tables.size, 0);
  // HTTP 管道直接打寫入場景的運行接口
  const http = okData(await s.admin('POST', '/api/v1/pipelines', { name: '虛構 HTTP', type: 'http', baseUrl: `http://127.0.0.1:${rpaServer.address().port}` }), 201);
  expectErr(await s.admin('POST', '/api/v1/actions', { name: 'x', kind: '取值', pipelineId: http.id, request: { method: 'POST', path: `/agent-api/v1/scenes/${WRITE_SCENE}/runs` } }), 409, 'write_scene');
});

test('只讀流程照常：看表的場景能登記、能取值；場景目錄標出寫入場景，不給只讀草稿', async () => {
  const reg = await issue([REGISTER]);
  const scenes = okData(await reg.call('GET', `/api/v1/pipelines/${pipelineId}/scenes`));
  assert.deepEqual(Object.fromEntries(scenes.map(x => [x.id, x.writeScene])), { [WRITE_SCENE]: 'approved', [RENAMED_SCENE]: null, 'demo-drop-table': 'blocked', [READ_SCENE]: null, [STATUS_SCENE]: null });
  for (const [id, want] of [[WRITE_SCENE, 'approved'], [RENAMED_SCENE, 'blocked'], [READ_SCENE, null]]) {
    const d = okData(await reg.call('GET', `/api/v1/pipelines/${pipelineId}/scenes/${id}`));
    assert.equal(d.writeScene, want, id);
    assert.equal(!!d.draft, want === null, id);
  }
  const body = { name: '示例看表', kind: '取值', pipelineId, permission: 'consumer', review: { readOnly: true }, rpa: { sceneId: READ_SCENE, revision: 1, contentHash: `hash-${READ_SCENE}-v1`, inputs: { tableName: '{input.t}' } }, inputs: [{ name: 't', pattern: '^[a-z_]+$' }], result: { shape: 'record', fields: [{ name: 'rows', type: 'integer' }] } };
  const plan = okData(await reg.call('POST', '/api/v1/actions', { ...body, dryRun: true }));
  const a = okData(await reg.call('POST', '/api/v1/actions', { ...body, version: plan.reviewVersion }), 201);
  const r = okData(await (await issue([], { role: 'consumer' })).call('POST', `/api/v1/actions/${a.id}/invoke`, { inputs: { t: 'demo_source' }, wait: 10 }));
  assert.equal(r.value ?? r.records?.[0]?.rows ?? r.primary?.value, 3, JSON.stringify(r));
});

test('正式執行：核對目標，任務實例 ID 是主要結果，記下調用者、目標、執行 ID 和派發狀態；日誌沒有憑據', async () => {
  const pub = await issue([REGISTER, PUBLISH]);
  const exe = await issue([EXECUTE]);
  const a = await publish(pub);
  const t = nextTable();
  logs.length = 0;
  const r = okData(await exe.call('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 202);
  assert.deepEqual(r.target, { project: 'demo_project', tableName: t, lifecycleDays: 7 });
  const e = await settle(r.executionId);
  assert.equal(e.state, 'done');
  assert.equal(e.verdict, 'submitted', JSON.stringify(e));
  assert.deepEqual(e.result, { instanceId: 'demo-instance-0001', project: 'demo_project', tableName: t, lifecycleDays: 7 });
  assert.equal(e.requestedBy.id, exe.id);
  assert.equal(e.dispatch.state, 'sent');
  assert.equal(e.kind, 'write');
  assert.equal(m.posts, 1);
  assert.deepEqual(m.tables.get(`demo_project.${t}`), { sql: "SELECT sku_id, SUM(qty) FROM demo_source WHERE ds = '20260101' GROUP BY sku_id LIMIT 100", lifecycle: 7, instanceId: 'demo-instance-0001' });
  const all = logs.join('\n');
  assert.match(all, new RegExp(`sent execution=${r.executionId} .*target=demo_project\\.${t} by=agent:${exe.id}`));
  for (const secret of [TOKEN, exe.secret, 'SELECT']) assert.ok(!all.includes(secret), `日誌裡不該有 ${secret}`);
  const files = JSON.stringify(e);
  assert.ok(!files.includes(TOKEN));
  // 執行記錄：和其他執行一起列出，消費者看不到
  assert.ok(okData(await s.admin('GET', '/api/v1/action-executions?kind=write')).some(x => x.id === r.executionId));
  assert.ok(okData(await s.admin('GET', '/api/v1/action-executions')).some(x => x.id === r.executionId));
  assert.ok(!okData(await s.admin('GET', '/api/v1/action-executions?kind=fetch')).some(x => x.kind === 'write'));
  assert.equal((await (await issue([], { role: 'consumer' })).call('GET', `/api/v1/action-executions/${r.executionId}`)).status, 404);
  // 知識倉庫裡沒有執行記錄
  assert.ok(await fs.stat(path.join(s.srv.ctx.writes.dir, `${r.executionId}.json`)));
});

test('執行請求：confirmWrite 缺少或不同 400；表名、專案、參數越界 400；草稿不能走正式接口；角色限制照常', async () => {
  const pub = await issue([REGISTER, PUBLISH]);
  const exe = await issue([EXECUTE]);
  const a = await publish(pub);
  const run = body => exe.call('POST', `/api/v1/actions/${a.id}/execute`, body);
  const t = nextTable();
  for (const c of [undefined, null, '']) expectErr(await run(req(t, { confirmWrite: c })), 400, 'confirm_write_required');
  for (const c of [`${t} `, t.toUpperCase(), true, [t], 'demo_result_999']) expectErr(await run(req(t, { confirmWrite: c })), 400, 'confirm_write_mismatch');
  expectErr(await run({ inputs: { tableName: t, ds: '20260101', confirmWrite: t } }), 400, 'invalid_input');
  expectErr(await run({ inputs: { ds: '20260101' }, confirmWrite: t }), 400, 'missing_inputs');
  for (const bad of ['prod_orders', 'demo_result_1', 'demo_result_0001', 'demo_result_001\n', 'demo_source', 'demo_result_001;drop', 'demo_project.demo_result_001']) expectErr(await run(req(bad)), 400, 'write_target_not_allowed');
  expectErr(await run({ inputs: { tableName: t, ds: '20260101', project: 'prod_project' }, confirmWrite: t }), 400, 'write_target_not_allowed');
  for (const extra of [{ sql: 'SELECT 1' }, { lifecycleDays: 3650 }, { overwrite: true }]) expectErr(await run({ inputs: { tableName: t, ds: '20260101', ...extra }, confirmWrite: t }), 400, 'invalid_input');
  for (const extra of [{ policy: {} }, { dryRun: true }, { force: true }]) expectErr(await run(req(t, extra)), 400, 'invalid_input');
  for (const ds of ["20260101' OR '1'='1", '2026', '']) assert.equal((await run({ inputs: { tableName: t, ds }, confirmWrite: t })).status, 400, ds);
  const draft = await saveDraft(pub);
  expectErr(await exe.call('POST', `/api/v1/actions/${draft.id}/execute`, req(t)), 409, 'write_draft');
  const ownerOnly = await publish(pub, { permission: 'owner' });
  expectErr(await exe.call('POST', `/api/v1/actions/${ownerOnly.id}/execute`, req(t)), 403, 'forbidden');
  assert.equal(m.posts, 0);
});

test('試跑草稿：只能跑已保存的，會真的寫入；要執行權限和發布權限，並重新輸入表名', async () => {
  const reg = await issue([REGISTER]);
  const regExe = await issue([REGISTER, EXECUTE]);
  const full = await issue([PUBLISH, EXECUTE]);
  const draft = await saveDraft(reg);
  const t = nextTable();
  // 註冊 + 執行：沒有人審核過的定義跑不起來
  expectErr(await regExe.call('POST', `/api/v1/actions/${draft.id}/trial-write`, req(t)), 403, 'write_publish_required');
  expectErr(await reg.call('POST', `/api/v1/actions/${draft.id}/trial-write`, req(t)), 403, 'write_execute_required');
  expectErr(await full.call('POST', `/api/v1/actions/${draft.id}/trial-write`, req(t, { confirmWrite: undefined })), 400, 'confirm_write_required');
  expectErr(await full.call('POST', `/api/v1/actions/${draft.id}/trial-write`, req(t, { action: spec() })), 400, 'invalid_input');
  expectErr(await full.call('POST', '/api/v1/actions/ACT-9999/trial-write', req(t)), 404, 'not_found');
  assert.equal(m.posts, 0);
  const r = okData(await full.call('POST', `/api/v1/actions/${draft.id}/trial-write`, req(t)), 202);
  const e = await settle(r.executionId);
  assert.equal(e.verdict, 'submitted', JSON.stringify(e));
  assert.equal(e.trial, true);
  assert.ok(m.tables.has(`demo_project.${t}`));
  // 已發布的不走試跑
  const a = await publish(await issue([REGISTER, PUBLISH]));
  expectErr(await full.call('POST', `/api/v1/actions/${a.id}/trial-write`, req(nextTable())), 409, 'write_published');
});

test('存回草稿、改定義、改策略、改管道之後，原來的發布不再有效，要重新發布', async () => {
  const pub = await issue([REGISTER, PUBLISH]);
  const reg = await issue([REGISTER]);
  const exe = await issue([EXECUTE]);
  const a = await publish(pub);
  const run = () => exe.call('POST', `/api/v1/actions/${a.id}/execute`, req(nextTable()));
  const plan = okData(await reg.call('PUT', `/api/v1/actions/${a.id}`, { ...spec(draftOnly), dryRun: true }));
  okData(await reg.call('PUT', `/api/v1/actions/${a.id}`, { ...spec(draftOnly), version: plan.reviewVersion }));
  expectErr(await run(), 409, 'write_draft');
  await publish(pub, {}, a.id);
  // 直接推送 Git 改查詢：摘要對不上
  const store = s.srv.ctx.store;
  const saved = store.actions.get(a.id);
  store.actions.set(a.id, { ...saved, write: { ...saved.write, sql: "SELECT * FROM demo_source WHERE ds = {input.ds} LIMIT 1000" } });
  expectErr(await run(), 409, 'write_not_approved');
  store.actions.set(a.id, saved);
  await setPolicy({ target: { project: 'demo_project', tablePattern: '^demo_result_[0-9]{3}$', lifecycleDays: 3 } });
  expectErr(await run(), 409, 'write_policy_changed');
  await setPolicy({ query: { sources: [{ table: 'demo_source', partition: 'ds', partitionPattern: '^20[0-9]{6}$' }], maxLength: 1000, maxRows: 50 } });
  expectErr(await pub.call('PUT', `/api/v1/actions/${a.id}`, { ...spec(published), dryRun: true }), 400, 'write_sql_rejected');
  await setPolicy();
  const p = store.pipelines.get(pipelineId);
  store.pipelines.set(pipelineId, { ...p, baseUrl: 'http://127.0.0.1:1/agent-api/v1' });
  expectErr(await run(), 409, 'write_pipeline_changed');
  store.pipelines.set(pipelineId, p);
  assert.equal(m.posts, 0);
  assert.equal((await settle(okData(await run(), 202).executionId)).verdict, 'submitted');
});

test('派發前重新核對：受理之後收回執行權限、停用金鑰、改場景版本或策略，都不派發；目標表可以再用', async () => {
  const pub = await issue([REGISTER, PUBLISH]);
  const cases = {
    收回權限: { act: k => s.admin('PATCH', `/admin/api/keys/${k.id}`, { revoke: [EXECUTE] }), reason: 'write_unauthorized' },
    停用金鑰: { act: k => s.admin('PATCH', `/admin/api/keys/${k.id}`, { disabled: true }), reason: 'write_unauthorized' },
    刪除金鑰: { act: k => s.admin('DELETE', `/admin/api/keys/${k.id}`), reason: 'write_unauthorized' },
    策略變了: { act: () => setPolicy({ timeoutSec: 61 }), reason: 'write_policy_changed' },
    策略不見了: { act: () => fs.rm(policyFile), reason: 'write_policy_changed' },
    場景發布新版本: { act: () => { m.scenes[WRITE_SCENE].published = 2; }, reason: 'revision_changed', at: 'scene' },
    內容變了: { act: () => { m.scenes[WRITE_SCENE].hashes[1] = 'x'; }, reason: 'revision_changed', at: 'scene' }
  };
  for (const [name, c] of Object.entries(cases)) {
    m.reset();
    await setPolicy();
    const a = await publish(pub);
    const exe = await issue([EXECUTE]);
    // 讀場景時（已受理、還沒送出）發生改變
    let done = false;
    m.onScene = async id => { if (id === WRITE_SCENE && !done) { done = true; await c.act(exe); } };
    const t = nextTable();
    const r = okData(await exe.call('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 202);
    const e = await settle(r.executionId);
    assert.equal(e.reason, c.reason, `${name}：${JSON.stringify([e.state, e.reason, e.detail])}`);
    assert.equal(e.dispatch.state, 'blocked', name);
    assert.equal(m.posts, 0, name);
    // 沒有派發過：同一張表還能提交
    m.reset();
    await setPolicy();
    const again = okData(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 202);
    assert.equal((await settle(again.executionId)).verdict, 'submitted', name);
  }
});

test('同一張表：並發只受理一個，做完之後再提交也是 409；RPA 明確拒收的才放開', async () => {
  const a = await publish(await issue([REGISTER, PUBLISH]));
  const exe = await issue([EXECUTE]);
  const t = nextTable();
  const all = await Promise.all(Array.from({ length: 8 }, () => exe.call('POST', `/api/v1/actions/${a.id}/execute`, req(t))));
  assert.deepEqual(all.map(r => r.status).sort(), [202, ...Array(7).fill(409)]);
  const err = expectErr(all.find(r => r.status === 409), 409, 'write_target_used');
  const id = all.find(r => r.status === 202).body.data.executionId;
  assert.equal(err.current.executionId, id);
  assert.equal((await settle(id)).verdict, 'submitted');
  expectErr(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 409, 'write_target_used');
  assert.equal(m.posts, 1);
  // 換一個 Action 寫同一張表也不行
  const b = await publish(await issue([REGISTER, PUBLISH]), { name: '另一個' });
  expectErr(await exe.call('POST', `/api/v1/actions/${b.id}/execute`, req(t)), 409, 'write_target_used');
  // RPA 明確拒收（429）：沒有派發，可以再來
  const t2 = nextTable();
  m.onPost = () => ({ status: 429, code: 'queue_full' });
  const refused = await settle(okData(await exe.call('POST', `/api/v1/actions/${a.id}/execute`, req(t2)), 202).executionId);
  assert.deepEqual([refused.state, refused.reason, refused.dispatch.state], ['rejected', 'queue_full', 'refused']);
  m.onPost = null;
  assert.equal((await settle(okData(await exe.call('POST', `/api/v1/actions/${a.id}/execute`, req(t2)), 202).executionId)).verdict, 'submitted');
});

test('提交結果不明：不自動重送，目標表鎖住；人工核對用原來的冪等鍵，找回原來的運行，不會寫兩次', async () => {
  const a = await publish(await issue([REGISTER, PUBLISH]));
  const exe = await issue([EXECUTE]);
  for (const [mode, posts] of [['drop', 1], ['lost', 0], ['500', 0]]) {
    const before = m.posts;
    const t = nextTable();
    m.onPost = () => (mode === '500' ? { status: 503, code: 'unavailable' } : mode);
    const { executionId } = okData(await exe.call('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 202);
    let e = await settle(executionId);
    assert.deepEqual([e.state, e.reason, e.dispatch.state], ['unconfirmed', 'submit_unknown', 'unknown'], mode);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(m.posts, before + 1, `${mode}：沒有自動重送`);
    assert.equal(m.tables.has(`demo_project.${t}`), posts === 1);
    expectErr(await exe.call('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 409, 'write_target_used');
    m.onPost = null;
    const recover = (k, body) => k.call('POST', `/api/v1/action-executions/${executionId}/recover`, body);
    expectErr(await recover(await issue([REGISTER, PUBLISH]), { confirmWrite: t }), 403, 'write_execute_required');
    expectErr(await recover(exe, {}), 400, 'confirm_write_required');
    expectErr(await recover(exe, { confirmWrite: 'demo_result_000' }), 400, 'confirm_write_mismatch');
    okData(await recover(exe, { confirmWrite: t }), 202);
    e = await settle(executionId);
    assert.equal(e.verdict, 'submitted', `${mode}：${JSON.stringify([e.state, e.reason, e.detail])}`);
    assert.equal([...m.runs.values()].filter(x => x.inputs.targetTable === t).length, 1, `${mode}：只有一個運行`);
    expectErr(await recover(exe, { confirmWrite: t }), 409, 'not_recoverable');
  }
});

test('核對途中被 RPA 拒收或權限不足：仍然是不明，目標表不放開', async () => {
  const a = await publish(await issue([REGISTER, PUBLISH]));
  const t = nextTable();
  m.onPost = () => 'drop';
  const { executionId } = okData(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 202);
  await settle(executionId);
  m.onPost = () => ({ status: 429, code: 'queue_full' });
  okData(await s.admin('POST', `/api/v1/action-executions/${executionId}/recover`, { confirmWrite: t }), 202);
  assert.deepEqual((({ state, dispatch }) => [state, dispatch.state])(await settle(executionId)), ['unconfirmed', 'unknown']);
  m.scenes[WRITE_SCENE].published = 2;
  okData(await s.admin('POST', `/api/v1/action-executions/${executionId}/recover`, { confirmWrite: t }), 202);
  assert.deepEqual((({ state, dispatch, reason }) => [state, dispatch.state, reason])(await settle(executionId)), ['unconfirmed', 'unknown', 'revision_changed']);
  expectErr(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 409, 'write_target_used');
});

test('返回的目標對不上、運行失敗：不算成功，不給實例 ID 當結果，目標表也不放開', async () => {
  const a = await publish(await issue([REGISTER, PUBLISH]));
  for (const [name, patch] of Object.entries({ 專案: { projectName: 'other_project' }, 表名: { targetTable: 'demo_result_998' }, 生命週期: { lifecycle: 365 }, 沒受理: { accepted: false }, 沒有實例: { instanceId: '' } })) {
    const t = nextTable();
    m.output = o => ({ ...o, ...patch });
    const e = await settle(okData(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 202).executionId);
    assert.deepEqual([e.state, e.verdict, e.reason, e.result, e.failures.length], ['done', 'mismatch', 'target_mismatch', null, 1], name);
    expectErr(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 409, 'write_target_used');
  }
  m.output = null;
  const t = nextTable();
  m.tables.set(`demo_project.${t}`, { sql: 'x' });
  const e = await settle(okData(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 202).executionId);
  assert.deepEqual([e.verdict, e.reason], ['failed', 'rpa_failed']);
  expectErr(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 409, 'write_target_used');
});

test('重啟：正在提交的記為不明、不重送；已提交的只讀地跟進；還沒送出的重新核對後才派發', async () => {
  const dataDir = await tmpDir();
  let x = await boot(dataDir);
  const p = okData(await x.admin('POST', '/api/v1/pipelines', { name: '虛構 RPA', type: 'rpa', baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, headers: { authorization: 'Bearer ${env:RPA_TOKEN}' }, rpa: { pollIntervalMs: 10, maxConcurrent: 10 } }), 201);
  assert.equal(p.id, pipelineId, '兩個知識庫的管道編號相同，策略才對得上');
  const body = spec(published);
  const plan = okData(await x.admin('POST', '/api/v1/actions', { ...body, dryRun: true }));
  const a = okData(await x.admin('POST', '/api/v1/actions', { ...body, version: plan.reviewVersion }), 201);
  const exe = await issue([EXECUTE], {}, x);
  const gone = await issue([EXECUTE], {}, x);
  m.runMs = 60000;
  const tables = Object.fromEntries(['sent', 'sending', 'queued', 'revoked'].map(k => [k, nextTable()]));
  const go = async (k, t) => okData(await k.call('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 202).executionId;
  const sent = await go(exe, tables.sent);
  for (let i = 0; i < 200 && x.srv.ctx.writes.get(sent).dispatch.state !== 'sent'; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(m.posts, 1);
  // 其餘三條停在不同的階段：停掉排程後直接受理，再把其中一條改成「正在提交」
  x.srv.ctx.writes.tick = () => {};
  const sending = await go(exe, tables.sending);
  const queued = await go(exe, tables.queued);
  const revoked = await go(gone, tables.revoked);
  const dir = x.srv.ctx.writes.dir;
  await x.admin('PATCH', `/admin/api/keys/${gone.id}`, { revoke: [EXECUTE] });
  await x.close();
  const file = path.join(dir, `${sending}.json`);
  const rec = JSON.parse(await fs.readFile(file, 'utf8'));
  rec.dispatch.state = 'sending';
  await fs.writeFile(file, JSON.stringify(rec));
  m.runMs = 0;
  x = await boot(dataDir);
  try {
    const states = {};
    for (const [k, id] of Object.entries({ sent, sending, queued, revoked })) { const e = await settle(id, x); states[k] = [e.state, e.verdict, e.reason]; }
    assert.deepEqual(states, { sent: ['done', 'submitted', null], sending: ['unconfirmed', null, 'restarted'], queued: ['done', 'submitted', null], revoked: ['rejected', null, 'write_unauthorized'] });
    assert.equal(m.posts, 2, '重啟後只派發了還沒送出的那一條');
    assert.ok(!m.tables.has(`demo_project.${tables.sending}`));
    // 重啟後同一張表照樣鎖著；發布審核也還在
    for (const k of ['sent', 'sending', 'queued']) expectErr(await x.admin('POST', `/api/v1/actions/${a.id}/execute`, req(tables[k])), 409, 'write_target_used');
    assert.equal(okData(await x.admin('GET', '/api/v1/actions/status')).find(y => y.id === a.id).state, 'current');
  } finally { await x.close(); }
});

test('記錄存不下來就不派發；逾時後可以只讀地重新讀取原運行', async () => {
  const a = await publish(await issue([REGISTER, PUBLISH]));
  const w = s.srv.ctx.writes;
  const dir = w.dir;
  const t = nextTable();
  w.dir = path.join(policyFile, 'not-a-dir');
  expectErr(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 503, 'write_record_failed');
  w.dir = dir;
  assert.equal(m.posts, 0);
  m.runMs = 60000;
  const { executionId } = okData(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 202);
  const exec = w.get(executionId);
  for (let i = 0; i < 200 && exec.dispatch.state !== 'sent'; i++) await new Promise(r => setTimeout(r, 10));
  exec.deadlineAt = new Date(0).toISOString();
  let e = await settle(executionId);
  assert.deepEqual([e.state, e.reason], ['expired', 'deadline']);
  expectErr(await s.admin('POST', `/api/v1/actions/${a.id}/execute`, req(t)), 409, 'write_target_used');
  m.runMs = 0;
  okData(await s.admin('POST', `/api/v1/action-executions/${executionId}/refresh`, {}), 202);
  e = await settle(executionId);
  assert.equal(e.verdict, 'submitted');
  assert.equal(m.posts, 1);
});

test('調用者在執行時提交查詢（策略允許時）：每次都按策略檢查；策略釘住摘要時只認清單裡的', async () => {
  const query = { ...demoPolicy('x').policies[0].query, callerSql: true };
  await setPolicy({ query });
  const pub = await issue([REGISTER, PUBLISH]);
  expectErr(await pub.call('POST', '/api/v1/actions', { ...spec(published), dryRun: true }), 400, 'invalid_input');
  const a = await publish(pub, { write: undefined, inputs: [] });
  const run = (t, sql) => s.admin('POST', `/api/v1/actions/${a.id}/execute`, { inputs: { tableName: t, sql }, confirmWrite: t });
  const t = nextTable();
  for (const sql of ['DROP TABLE demo_source', 'SELECT a FROM demo_source LIMIT 5', "SELECT a FROM demo_source WHERE ds = '20260101' LIMIT 5; SELECT 1"]) expectErr(await run(t, sql), 400, 'write_sql_rejected');
  const good = "SELECT a FROM demo_source WHERE ds = '20260101' LIMIT 5";
  assert.equal((await settle(okData(await run(t, good), 202).executionId)).verdict, 'submitted');
  await setPolicy({ query: { ...query, sha256: ['0'.repeat(64)] } });
  await publish(pub, { write: undefined, inputs: [] }, a.id);
  expectErr(await run(nextTable(), good), 400, 'write_sql_rejected');
});

test('預覽與策略摘要：不派發；沒有權限的看不到策略', async () => {
  const reg = await issue([REGISTER]);
  const a = await publish(await issue([REGISTER, PUBLISH]));
  const t = nextTable();
  const v = okData(await reg.call('POST', `/api/v1/actions/${a.id}/preview`, { inputs: { tableName: t, ds: '20260101' } }));
  assert.deepEqual(v.target, { project: 'demo_project', tableName: t, lifecycleDays: 7 });
  assert.equal(v.sceneInputs.targetTable, t);
  assert.equal(v.usedBy, null);
  assert.equal(m.posts, 0);
  const pol = okData(await reg.call('GET', '/api/v1/write-policy'));
  assert.equal(pol.policies[0].id, 'demo-temp-table');
  assert.deepEqual(pol.can, { publish: false, execute: false });
  assert.equal((await (await issue([])).call('GET', '/api/v1/write-policy')).status, 403);
});

test('後台會話按目前的金鑰核對：停用或收回權限後，已登入的會話立即失效或失去權限', async () => {
  const owner = await issue([EXECUTE], { kind: 'human', role: 'owner' });
  const login = await fetch(`${s.base}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: owner.secret }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const get = p => fetch(s.base + p, { headers: { cookie } });
  assert.ok((await (await get('/admin/api/me')).json()).data.scopes.includes(EXECUTE));
  await s.admin('PATCH', `/admin/api/keys/${owner.id}`, { revoke: [EXECUTE] });
  assert.ok(!(await (await get('/admin/api/me')).json()).data.scopes.includes(EXECUTE));
  await s.admin('PATCH', `/admin/api/keys/${owner.id}`, { disabled: true });
  assert.equal((await get('/api/v1/actions/status')).status, 401);
});

test('策略檔的欄位：sqlPattern 能用而且真的會擋；有不認識的欄位時寫入全停，只讀場景照常確認，寫入場景仍然不能當只讀', async () => {
  const query = { ...demoPolicy(pipelineId).policies[0].query, callerSql: true };
  const reg = await issue([REGISTER]);
  const all = await issue([REGISTER, PUBLISH, EXECUTE]);
  const readOnly = (sceneId, field, inputs) => ({ name: '示例：只讀預檢', kind: '取值', pipelineId, permission: 'consumer', enabled: true, review: { readOnly: true }, rpa: { sceneId, revision: 1, contentHash: `hash-${sceneId}-v1`, inputs }, result: { shape: 'record', fields: [{ name: field }] }, dryRun: true });
  const look = () => reg.call('POST', '/api/v1/actions', readOnly(READ_SCENE, 'rows', { tableName: 'demo_source' }));
  const sneak = id => reg.call('POST', '/api/v1/actions', readOnly(id, 'targetTable', { projectName: 'demo_project', targetTable: 'demo_result_001', lifecycle: 7, query: 'SELECT 1' }));

  await setPolicy({ query: { ...query, sqlPattern: "^SELECT sku_id FROM demo_source WHERE ds = '[0-9]{8}' LIMIT [0-9]+$" } });
  const w = okData(await reg.call('GET', '/api/v1/write-policy'));
  assert.equal(w.error, null);
  assert.match(w.policies[0].query.sqlPattern, /^\^SELECT/);
  assert.equal(okData(await look()).action.review.readOnly, true);
  const a = await publish(all, { inputs: undefined, write: undefined });
  const send = (table, sql) => all.call('POST', `/api/v1/actions/${a.id}/execute`, { inputs: { tableName: table, sql }, confirmWrite: table });
  const no = nextTable();
  assert.match(expectErr(await send(no, "SELECT qty FROM demo_source WHERE ds = '20260101' LIMIT 5"), 400, 'write_sql_rejected').message, /sqlPattern/);
  assert.equal(m.posts, 0);
  const yes = nextTable();
  const done = await settle(okData(await send(yes, "SELECT sku_id FROM demo_source WHERE ds = '20260101' LIMIT 5"), 202).executionId);
  assert.equal(done.verdict, 'submitted');

  await setPolicy({ query: { ...query, notSupported: 'x' } });
  const broken = okData(await reg.call('GET', '/api/v1/write-policy'));
  assert.match(broken.error, /notSupported/);
  assert.equal(broken.blind, false);
  assert.equal((await look()).status, 200, '無關的只讀場景不受影響');
  expectErr(await sneak(WRITE_SCENE), 409, 'write_scene');
  expectErr(await sneak(RENAMED_SCENE), 409, 'write_scene');
  expectErr(await all.call('POST', '/api/v1/actions', { ...spec({ ...published, inputs: undefined, write: undefined }), dryRun: true }), 409, 'write_policy_unavailable');
  expectErr(await send(nextTable(), "SELECT sku_id FROM demo_source WHERE ds = '20260101' LIMIT 5"), 409, 'write_policy_unavailable');

  await fs.writeFile(policyFile, '{');
  expectErr(await look(), 409, 'write_policy_unavailable');
});

test('啟動時就讀策略檔：有錯馬上記進日誌，正常時記下載入了幾條', async () => {
  const seen = [];
  const start = async content => {
    seen.length = 0;
    const f = path.join(await tmpDir(), 'policy.json');
    await fs.writeFile(f, JSON.stringify(content));
    const srv = await createServer({ dataDir: await tmpDir(), env: { ADMIN_PASSWORD: 'x', KNOWLEDGE_WRITE_POLICY_FILE: f }, schedulers: false, logger: { log: x => seen.push(String(x)), warn: x => seen.push(String(x)), error() {} } });
    await srv.close();
    return seen.join('\n');
  };
  const doc = demoPolicy('P-0001');
  assert.match(await start(doc), /寫入策略已載入：批准 1 個場景，另列 1 個不批准的/);
  assert.match(await start({ ...doc, policies: [{ ...doc.policies[0], query: { ...doc.policies[0].query, notSupported: 'x' } }] }), /寫入策略不能用.*notSupported/);
});
