// 取值 Action 的單獨授權（docs/api/fetch-grants.md）：需求驗收場景 01–09，加上授權鎖定、客體範圍、只讀依據和審計。
// 甲、乙是兩把「智能體 + 消費者」金鑰；A、B 是門檻為貢獻者的 RPA 取值，C 是消費者原本就能用的 HTTP 取值。全部是虛構資料和本地模擬 RPA。
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer } from './helpers.js';
import { DEMO_SCENES, mockRpaApp } from '../scripts/mock-rpa.js';
import { seedRpaDemo } from '../scripts/rpa-demo-seed.js';

const C = 'ACT-0004';
const ORDER = 'RO2026121800012';
let t;
let rpa;
let rpaServer;
let A;
let B;
let ids;
let n = 0;

const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, timeout = 5000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('等待逾時');
    await wait(10);
  }
}
/** 前面的運行都結束：扣住（hold）之前先等，不然它們也被扣住，一直佔著管道的名額。 */
const idle = () => until(() => !t.srv.ctx.executions.activeOf(A).length && !t.srv.ctx.executions.activeOf(B).length);
const nextOrder = () => `RO20261218${String(10000 + ++n).padStart(5, '0')}`.slice(0, 15);
const data = r => { assert.ok(r.status < 300, JSON.stringify(r.body)); return r.body.data; };
const actionOf = id => t.srv.ctx.store.actions.get(id);
const edit = async (id, patch) => data(await t.admin('PUT', `/api/v1/actions/${id}`, { ...structuredClone(actionOf(id)), ...patch }));

async function key(name, kind = 'agent', role = 'consumer', extra = {}) {
  const k = data(await t.admin('POST', '/admin/api/keys', { name, kind, role, ...extra }));
  const call = (method, p, body) => t.call(method, p, body, { authorization: `Bearer ${k.secret}` });
  return Object.assign(call, {
    id: k.id, secret: k.secret, created: k,
    patch: change => t.admin('PATCH', `/admin/api/keys/${k.id}`, { fetchActionGrants: change }),
    grant: async (...list) => data(await t.admin('PATCH', `/admin/api/keys/${k.id}`, { fetchActionGrants: { grant: list, confirmReadOnly: true } })),
    revoke: async (...list) => data(await t.admin('PATCH', `/admin/api/keys/${k.id}`, { fetchActionGrants: { revoke: list } })),
    overview: async () => data(await t.admin('GET', `/admin/api/keys/${k.id}/fetch-grants`)),
    history: async () => data(await t.admin('GET', `/admin/api/keys/${k.id}/fetch-grants/history`)),
    catalog: async () => data(await call('GET', '/api/v1/actions/catalog')).map(a => a.id),
    invoke: (id, inputs = { orderNo: ORDER }, more = {}) => call('POST', `/api/v1/actions/${id}/invoke`, { inputs, wait: 5, ...more }),
    ask: async (question, more = {}) => data(await call('POST', '/api/v1/ask', { question, compose: 'template', wait: 5, ...more }))
  });
}

before(async () => {
  rpa = mockRpaApp(DEMO_SCENES, { token: 'demo-key', runMs: 20 });
  rpaServer = await new Promise(resolve => { const s = rpa.app.listen(0, '127.0.0.1', () => resolve(s)); });
  t = await startServer({ env: { RPA_DEMO_TOKEN: 'demo-key' }, executions: { tickMs: 10, minPollMs: 0, backoffMs: 5 } });
  assert.equal((await t.admin('POST', '/admin/api/seed')).status, 201);
  ids = await seedRpaDemo(t.srv.ctx, { baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, poll: { pollIntervalMs: 10, maxPollIntervalMs: 20 } });
  A = ids.head;
  B = ids.lines;
  for (const id of [A, B]) await edit(id, { permission: 'contributor', limits: { perMinute: 500 } });
});
after(async () => {
  await t.close();
  await new Promise(r => rpaServer.close(r));
});
beforeEach(async () => { Object.assign(rpa.state, { hold: false, patch: null, runMs: 20 }); await idle(); });

test('01 升級後不做任何授權：消費者只能調用 C，貢獻者和負責人不變', async () => {
  const k = await key('甲');
  assert.deepEqual(await k.catalog(), [C]);
  assert.equal((await k.invoke(C, { sku: 'SKU-123', warehouse: 'SH01' })).status, 200);
  assert.equal((await k.invoke(A)).status, 403);
  assert.deepEqual((await k.overview()).items.filter(x => x.held), []);
  for (const other of [await key('貢獻者', 'agent', 'contributor'), await key('負責人', 'human', 'owner')]) {
    assert.deepEqual((await other.catalog()).sort(), [C, A, B].sort());
    assert.equal((await other.invoke(A)).status, 200);
  }
});

test('02 只給甲增加 A：原金鑰直接調用和問答都能取值，乙 403 且問答不派發；角色和 Action 的門檻不變', async () => {
  const [k1, k2] = [await key('甲'), await key('乙')];
  const before = structuredClone(actionOf(A));
  const saved = await k1.grant(A);
  assert.deepEqual(saved.fetchGrantChanges, { added: [A], reconfirmed: [], revoked: [], unchanged: [] });
  assert.deepEqual([saved.kind, saved.role, saved.scopes], ['agent', 'consumer', []]);
  assert.deepEqual((await k1.catalog()).sort(), [C, A].sort());
  const got = data(await k1.invoke(A));
  assert.equal(got.record.status, '30');
  const asked = await k1.ask(`補貨單 ${ORDER} 到哪一步了？`);
  assert.equal(asked.status, 'answered', JSON.stringify(asked));
  assert.match(asked.answer, /揀貨中（30）/);

  const runs = rpa.state.runs.size;
  const order = nextOrder();
  const direct = await k2.invoke(A, { orderNo: order });
  assert.deepEqual([direct.status, direct.body.error.code], [403, 'forbidden']);
  assert.equal((await k2.invoke(A)).status, 403, '甲的快取也不給乙');
  const denied = await k2.ask(`補貨單 ${order} 現在到哪一步了？`);
  assert.deepEqual(denied.realtime, []);
  assert.match(denied.answer, /沒有調用權限/);
  assert.doesNotMatch(denied.answer, /還沒有能讀取它的取值 Action|未收錄/, '不能把沒有權限說成沒有資料');
  assert.ok(!denied.answer.includes(A) && !denied.gap, '不透露是哪個 Action，也不記成知識缺口');
  // 問題對不上任何主體，只有單號格式對得上沒有權限的 Action
  const onlyFormat = await k2.ask(`${order} 呢？`);
  assert.match(onlyFormat.answer, /沒有調用權限/);
  assert.equal(onlyFormat.gap, null);
  assert.equal(rpa.state.runs.size, runs, '乙沒有派發任何運行');
  assert.deepEqual(actionOf(A), before);
});

test('03 追加 B，再重複添加 B：沒有重複項，角色和其他權限不變', async () => {
  const k = await key('甲');
  await k.grant(A);
  await k.grant(B);
  const again = await k.grant(B, B);
  assert.deepEqual(again.fetchGrantChanges, { added: [], reconfirmed: [], revoked: [], unchanged: [B] });
  assert.deepEqual(again.fetchGrants.map(g => g.actionId), [A, B]);
  assert.deepEqual((await k.catalog()).sort(), [C, A, B].sort());
  assert.equal((await k.history()).length, 2, '沒有變更就不記');
});

test('04 只撤銷 A：下一次請求就生效；全部撤銷後仍可調用 C', async () => {
  const k = await key('甲');
  await k.grant(A, B);
  assert.equal((await k.invoke(A)).status, 200);
  await k.revoke(A);
  assert.equal((await k.invoke(A)).status, 403, '快取裡有結果也不給');
  assert.equal((await k.invoke(B)).status, 200);
  assert.deepEqual((await k.revoke(A)).fetchGrantChanges.unchanged, [A], '重複撤銷不出錯');
  await k.revoke(B);
  assert.deepEqual(await k.catalog(), [C]);
  assert.equal((await k.invoke(C, { sku: 'SKU-123', warehouse: 'SH01' })).status, 200);
});

test('05 混入不能授權的項目：整批拒絕並逐項寫原因；消費者不能自己授權', async () => {
  const k = await key('甲');
  const validate = [...t.srv.ctx.store.actions.values()].find(a => a.kind === '校驗').id;
  await edit(B, { permission: 'owner' });
  const mixed = await k.patch({ grant: [A, validate, B, C, 'ACT-9999'], confirmReadOnly: true });
  assert.deepEqual([mixed.status, mixed.body.error.code], [422, 'invalid_grant']);
  assert.deepEqual(mixed.body.error.problems.map(p => [p.id, p.code]), [[validate, 'not_fetch_action'], [B, 'owner_only'], [C, 'already_by_role'], ['ACT-9999', 'not_found']]);
  await edit(B, { permission: 'contributor' });
  assert.deepEqual((await k.overview()).items.filter(x => x.held), [], '沒有部分授權');
  for (const [change, status, code] of [
    [{ grant: [A], revoke: [A], confirmReadOnly: true }, 400, 'invalid_input'],
    [{ grant: [A] }, 400, 'review_required'],
    [{ revoke: ['ACT-9999'] }, 422, 'invalid_grant'],
    [{}, 400, 'invalid_input'], [[A], 400, 'invalid_input'], [{ grant: A, confirmReadOnly: true }, 400, 'invalid_input'], [{ grants: [A] }, 400, 'invalid_input']
  ]) {
    const r = await k.patch(change);
    assert.deepEqual([r.status, r.body.error.code], [status, code], JSON.stringify(change));
  }
  const both = await t.admin('PATCH', `/admin/api/keys/${k.id}`, { disabled: true, fetchActionGrants: { grant: [A], confirmReadOnly: true } });
  assert.equal(both.status, 400);
  for (const [kind, role] of [['agent', 'contributor'], ['human', 'consumer'], ['pipeline', 'consumer']]) {
    const r = await (await key('別種', kind, role)).patch({ grant: [A], confirmReadOnly: true });
    assert.deepEqual([r.status, r.body.error.code], [400, 'invalid_key'], `${kind}-${role}`);
  }
  await k.grant(A);
  assert.equal((await k('PATCH', `/admin/api/keys/${k.id}`, { fetchActionGrants: { grant: [B], confirmReadOnly: true } })).status, 403, '不能給自己授權');
  assert.equal((await k('GET', `/admin/api/keys/${k.id}/fetch-grants`)).status, 403);
  const ownerKey = await key('負責人', 'human', 'owner');
  assert.equal((await ownerKey('PATCH', `/admin/api/keys/${k.id}`, { fetchActionGrants: { grant: [B], confirmReadOnly: true } })).status, 403, '負責人也不行，只有管理員');
  assert.equal((await k('POST', '/api/v1/subjects', { name: 'x', type: '指標', domain: 'INV' })).status, 403);
  assert.equal((await k('PUT', `/api/v1/actions/${A}`, { name: 'x' })).status, 403);
  assert.equal((await k('POST', `/api/v1/actions/${A}/trial-fetch`, {})).status, 403);
  assert.equal((await k('POST', `/api/v1/validate/B-0001`, {})).status, 403);
});

test('06 缺參數、非法參數、不在授權內的客體：照原規則拒絕或追問，不派發', async () => {
  const k = await key('甲');
  await k.grant(A);
  const runs = rpa.state.runs.size;
  const missing = await k.invoke(A, {});
  assert.deepEqual([missing.status, missing.body.error.code], [400, 'missing_inputs']);
  assert.equal((await k.invoke(A, { orderNo: "RO2026121800012' OR '1'='1" })).status, 400);
  assert.equal((await k.invoke(A, { orderNo: ORDER }, { objectId: ids.roLines })).status, 403);
  const need = await k.ask('補貨單現在是什麼狀態？');
  assert.equal(need.status, 'need_inputs', JSON.stringify(need));
  assert.equal(rpa.state.runs.size, runs);
});

test('07 異步取值：乙讀不到甲的結果；撤權後輪詢、執行記錄、問答記錄和列表都不再返回數據，管理員照樣能查', async () => {
  const [k1, k2] = [await key('甲'), await key('乙')];
  await k1.grant(A);
  rpa.state.hold = true;
  const order = ORDER.replace(/12$/, '13');
  const accepted = data(await k1.invoke(A, { orderNo: order }, { wait: 0 }));
  const asked = await k1.ask(`補貨單 ${order} 到哪一步了？`, { wait: 0 });
  assert.equal(asked.status, 'fetching');
  for (const url of [accepted.statusUrl, asked.statusUrl]) assert.equal((await k2('GET', url)).status, 404);
  rpa.state.hold = false;
  const done = await until(async () => { const r = data(await k1('GET', accepted.statusUrl)); return r.terminal && r; });
  assert.equal(done.realtime.record.warehouse_code, 'BJ01');
  const final = await until(async () => { const r = data(await k1('GET', asked.statusUrl)); return r.status === 'answered' && r; });
  assert.match(final.answer, /已下發/);
  assert.ok(data(await k1('GET', '/api/v1/action-executions')).some(e => e.id === accepted.executionId && e.realtime.record));

  await k1.revoke(A);
  const poll = await k1('GET', accepted.statusUrl);
  assert.equal(poll.status, 403);
  assert.doesNotMatch(JSON.stringify(poll.body), /BJ01/);
  const later = data(await k1('GET', asked.statusUrl));
  assert.doesNotMatch(JSON.stringify({ ...later, knowledge: null }), /BJ01|已下發|北京/);
  assert.equal(later.realtime[0].reason, 'access_revoked');
  const list = data(await k1('GET', '/api/v1/action-executions'));
  assert.doesNotMatch(JSON.stringify(list), /BJ01/);
  assert.equal(list.find(e => e.id === accepted.executionId).withheld, true);
  assert.equal(data(await t.admin('GET', accepted.statusUrl)).realtime.record.warehouse_code, 'BJ01');
  assert.match(data(await t.admin('GET', asked.statusUrl)).answer, /已下發/);
});

test('07 已派發、還沒完成時撤權：結果出來也不返回；正在等的調用同樣是 403', async () => {
  const k = await key('甲');
  await k.grant(A);
  rpa.state.hold = true;
  const asked = await k.ask(`補貨單 ${nextOrder()} 到哪一步了？`, { wait: 0 });
  const waiting = k.invoke(A, { orderNo: nextOrder() }, { wait: 5 });
  await until(() => [...rpa.state.runs.values()].filter(r => !r.finished).length >= 1);
  await k.revoke(A);
  assert.equal(data(await k('GET', asked.statusUrl)).realtime[0].reason, 'access_revoked');
  rpa.state.hold = false;
  const r = await waiting;
  assert.equal(r.status, 403, JSON.stringify(r.body));
});

test('07 還在排隊、沒派發時撤權或停用：不再派發', async () => {
  for (const act of [k => k.revoke(A), k => t.admin('PATCH', `/admin/api/keys/${k.id}`, { disabled: true }), k => t.admin('DELETE', `/admin/api/keys/${k.id}`)]) {
    await idle();
    const k = await key('甲');
    await k.grant(A);
    rpa.state.hold = true;
    // 管道同時最多 2 個運行：先佔滿，第三個就在排隊
    const busy = await key('佔位', 'agent', 'contributor');
    const held = [];
    for (let i = 0; i < 2; i++) held.push(data(await busy.invoke(A, { orderNo: nextOrder() }, { wait: 0 })).statusUrl);
    await until(async () => (await Promise.all(held.map(u => t.admin('GET', u)))).every(r => r.body.data.rpa.runId));
    const order = nextOrder();
    const { statusUrl } = data(await k.invoke(A, { orderNo: order }, { wait: 0 }));
    await act(k);
    rpa.state.hold = false;
    const e = await until(async () => { const r = data(await t.admin('GET', statusUrl)); return r.terminal && r; });
    assert.deepEqual([e.state, e.reason, e.rpa.runId], ['rejected', 'access_revoked', null]);
    assert.ok(![...rpa.state.runs.values()].some(r => JSON.stringify(r).includes(order)), 'RPA 沒有收到這次查詢');
  }
});

test('兩把金鑰同時問同一個：合併成一次運行，各自都能輪詢；先問的那把被撤權，不影響另一把', async () => {
  const [k1, k2, k3] = [await key('甲'), await key('丙'), await key('乙')];
  await k1.grant(A);
  await k2.grant(A);
  rpa.state.hold = true;
  const order = ORDER.replace(/12$/, '14');
  const first = data(await k1.invoke(A, { orderNo: order }, { wait: 0 }));
  const second = data(await k2.invoke(A, { orderNo: order }, { wait: 0 }));
  assert.deepEqual([second.executionId, second.deduped], [first.executionId, true]);
  await k1.revoke(A);
  rpa.state.hold = false;
  const done = await until(async () => { const r = data(await k2('GET', second.statusUrl)); return r.terminal && r; });
  assert.deepEqual([done.verdict, done.realtime.stateName], ['empty', '查無資料'], '這個單號沒有資料，但它拿到的是自己問的結果');
  assert.equal(done.requestedBy.id, k2.id);
  assert.ok(!JSON.stringify(done).includes(k1.id), '不透露別的金鑰');
  assert.equal((await k1('GET', first.statusUrl)).status, 403);
  assert.equal((await k3('GET', first.statusUrl)).status, 404);
  const full = data(await t.admin('GET', first.statusUrl));
  assert.deepEqual([full.requestedBy.id, full.access.by, full.sharedWith.map(x => [x.id, x.access, x.via])], [k1.id, 'grant', [[k2.id, 'grant', 'joined']]]);
});

test('08 停用金鑰、停用 Action、改成負責人專屬或校驗：舊授權不能再用；恢復後按當時的規則重新判斷', async () => {
  const k = await key('甲');
  await k.grant(A);
  await t.admin('PATCH', `/admin/api/keys/${k.id}`, { disabled: true });
  assert.equal((await k.invoke(A)).status, 401);
  await t.admin('PATCH', `/admin/api/keys/${k.id}`, { disabled: false });
  assert.equal((await k.invoke(A)).status, 200);

  const original = structuredClone(actionOf(A));
  await edit(A, { enabled: false });
  assert.ok((await k.invoke(A)).status >= 400);
  assert.deepEqual(await k.catalog(), [C]);
  const paused = (await k.overview()).items.find(x => x.id === A);
  assert.deepEqual([paused.status, paused.held, paused.reasonCode], ['blocked', true, 'action_disabled']);
  await edit(A, { enabled: true, review: { readOnly: true } });
  assert.equal((await k.invoke(A)).status, 200, '內容沒變，恢復後照樣有效');
  await edit(A, { permission: 'owner' });
  assert.equal((await k.invoke(A)).status, 403);
  await edit(A, { permission: 'contributor' });

  data(await t.admin('PUT', `/api/v1/actions/${A}`, { ...original, kind: '校驗', inputs: undefined, result: undefined, answers: undefined, rpa: { ...original.rpa, inputs: { ...original.rpa.inputs, sql: 'SELECT 1 LIMIT 1' } }, check: { expect: [{ output: 'environment', equals: '生产' }] }, review: { readOnly: true } }));
  assert.equal(actionOf(A).kind, '校驗');
  assert.ok((await k.invoke(A)).status >= 400);
  assert.deepEqual(await k.catalog(), [C]);
  await until(() => !t.srv.ctx.executions.activeOf(A).length);
  data(await t.admin('PUT', `/api/v1/actions/${A}`, original));
});

test('08 場景被列為會寫入：已有的授權立刻失效，也不能再授權', async () => {
  const k = await key('甲');
  await k.grant(A);
  const policy = t.srv.ctx.writePolicy;
  const knows = policy.knows;
  policy.knows = ({ sceneId }) => sceneId === actionOf(A).rpa.sceneId;
  try {
    assert.equal((await k.invoke(A)).status, 403);
    const r = await k.patch({ grant: [B], confirmReadOnly: true });
    assert.deepEqual([r.status, r.body.error.problems[0].code], [422, 'write_scene']);
  } finally { policy.knows = knows; }
});

test('查詢、返回欄位或管道變了：授權暫停，重新確認後恢復；只改名稱、說明、示例和限流不受影響', async () => {
  const k = await key('甲');
  await k.grant(A);
  const original = structuredClone(actionOf(A));
  await edit(A, { name: '換個名字', description: '新的說明', answers: { questions: ['補貨單到哪了'], keywords: ['補貨單'] }, limits: { perMinute: 400 }, cacheSec: 30 });
  assert.equal((await k.invoke(A)).status, 200);

  const fields = [...original.result.fields, { name: 'extra', label: '多一欄' }];
  const r = await t.admin('PUT', `/api/v1/actions/${A}`, { ...original, result: { ...original.result, fields } });
  assert.match(r.body.warnings.join('|'), /取值授權已暫停/, '改的人看得到提醒');
  const held = await k.invoke(A);
  assert.deepEqual([held.status, held.body.error.code], [403, 'grant_review_required']);
  assert.deepEqual(await k.catalog(), [C]);
  const item = (await k.overview()).items.find(x => x.id === A);
  assert.equal(item.status, 'review');
  const row = data(await t.admin('GET', '/admin/api/keys')).find(x => x.id === k.id);
  assert.deepEqual(row.fetchGrantCounts, { total: 1, active: 0, review: 1, paused: 0 });
  assert.deepEqual((await k.grant({ id: A, version: item.version })).fetchGrantChanges.reconfirmed, [A]);
  assert.equal((await k.invoke(A)).status, 200);
  await edit(A, original);

  await k.grant(A);
  const pipe = t.srv.ctx.store.pipelines.get(ids.pipe);
  t.srv.ctx.store.pipelines.set(ids.pipe, { ...pipe, baseUrl: 'http://127.0.0.1:9/agent-api/v1' });
  assert.equal((await k.invoke(A)).status, 403, '管道換了地址');
  t.srv.ctx.store.pipelines.set(ids.pipe, pipe);
  assert.equal((await k.invoke(A)).status, 200);
});

test('只對授權當時的客體有效：後來多掛的、改了定位的客體要重新確認', async () => {
  const store = t.srv.ctx.store;
  const [t1, t2] = await Promise.all(['alpha', 'beta'].map(async name => data(await t.admin('POST', '/api/v1/objects', { name: `虛構表 ${name}`, category: '數字', kind: 'API', locator: `/tables/${name}` })).id));
  const pipe = data(await t.admin('POST', '/api/v1/pipelines', { name: '虛構網關', type: 'mock', routes: [{ method: 'GET', path: '/tables/:name', status: 200, body: { owner: '{params.name}' } }] })).id;
  const D = data(await t.admin('POST', '/api/v1/actions', { name: '查虛構表', kind: '取值', pipelineId: pipe, permission: 'contributor', request: { method: 'GET', path: '{object.locator}' }, result: { shape: 'value', fields: [{ name: 'owner', label: '負責人' }] }, cacheSec: 0 })).id;
  const k = await key('甲');
  const early = await k.patch({ grant: [D], confirmReadOnly: true });
  assert.equal(early.body.error.problems[0].code, 'no_object', '還沒掛客體：授權不知道能查什麼');
  await t.admin('PATCH', `/api/v1/objects/${t1}`, { actionIds: [D] });
  const seen = (await k.overview()).items.find(x => x.id === D);
  assert.deepEqual(seen.objects.map(o => o.id), [t1]);
  // 管理員看清單的時候，貢獻者又把 Action 掛到另一個客體上
  await t.admin('PATCH', `/api/v1/objects/${t2}`, { actionIds: [D] });
  const stale = await k.patch({ grant: [{ id: D, version: seen.version }], confirmReadOnly: true });
  assert.deepEqual([stale.status, stale.body.error.code], [409, 'stale_action']);
  await t.admin('PATCH', `/api/v1/objects/${t2}`, { actionIds: [] });
  await k.grant({ id: D, version: seen.version });
  await t.admin('PATCH', `/api/v1/objects/${t2}`, { actionIds: [D] });
  assert.equal(data(await k.invoke(D, {}, { objectId: t1 })).value, 'alpha');
  assert.equal(data(await k.invoke(D, {})).value, 'alpha', '只剩一個能用的客體，不用再選');
  const other = await k.invoke(D, {}, { objectId: t2 });
  assert.deepEqual([other.status, other.body.error.code], [403, 'object_not_granted']);
  assert.equal((await k.invoke(D, { _object: t2 })).status, 403);
  const cat = data(await k('GET', '/api/v1/actions/catalog')).find(a => a.id === D);
  assert.deepEqual(cat.objects.map(o => o.id), [t1]);
  assert.deepEqual((await k.grant(D)).fetchGrantChanges.reconfirmed, [D]);
  assert.equal(data(await k.invoke(D, {}, { objectId: t2 })).value, 'beta');
  await t.admin('PATCH', `/api/v1/objects/${t1}`, { locator: '/tables/secret' });
  assert.equal((await k.invoke(D, {}, { objectId: t1 })).status, 403, '定位改了就是另一張表');
  assert.equal(store.actions.get(D).permission, 'contributor');
});

test('可授權清單：四種狀態和原因；只讀的依據不足時提醒；沒有宣告返回欄位的不能授權', async () => {
  const pipe = data(await t.admin('POST', '/api/v1/pipelines', { name: '虛構網關 2', type: 'mock', routes: [{ method: 'POST', path: '/q', status: 200, body: { v: 1, secret: 'x' } }] })).id;
  const base = { kind: '取值', pipelineId: pipe, permission: 'contributor', request: { method: 'POST', path: '/q' } };
  const post = data(await t.admin('POST', '/api/v1/actions', { ...base, name: '虛構 POST 查詢', result: { shape: 'value', fields: [{ name: 'v' }] } })).id;
  const open = data(await t.admin('POST', '/api/v1/actions', { ...base, name: '沒有宣告欄位' })).id;
  const k = await key('甲');
  await k.grant(A);
  const { items, eligible } = await k.overview();
  const of = id => items.find(x => x.id === id);
  assert.equal(eligible, true);
  assert.deepEqual([of(C).status, of(A).status, of(B).status, of(open).status], ['role', 'granted', 'available', 'blocked']);
  assert.equal(of(open).reasonCode, 'fields_required');
  assert.match(of(post).attention.join('|'), /POST/);
  assert.match(of(B).attention.join('|'), /沒有寫入策略/, '伺服器沒有策略檔時，只讀只是登記的人自己說的');
  assert.ok(of(B).review.by && of(B).query.sql.includes('order_sku') && of(B).fields.length);
  assert.equal(data(await t.admin('GET', '/admin/api/fetch-grants')).items.find(x => x.id === A).status, 'available', '發放新金鑰時用的清單');
});

test('新建金鑰時可以選配；預設沒有；不合規時不會建出金鑰', async () => {
  const before = data(await t.admin('GET', '/admin/api/keys')).length;
  const bad = await t.admin('POST', '/admin/api/keys', { name: 'x', kind: 'agent', role: 'consumer', fetchActionGrants: { grant: ['ACT-9999'], confirmReadOnly: true } });
  assert.equal(bad.status, 422);
  assert.equal((await t.admin('POST', '/admin/api/keys', { name: 'x', kind: 'agent', role: 'contributor', fetchActionGrants: { grant: [A], confirmReadOnly: true } })).status, 400);
  assert.equal(data(await t.admin('GET', '/admin/api/keys')).length, before);
  const k = await key('新金鑰', 'agent', 'consumer', { fetchActionGrants: { grant: [A], confirmReadOnly: true } });
  assert.equal((await k.invoke(A)).status, 200);
  assert.equal((await k.history())[0].event, 'grant');
});

test('09 並發修改不互相蓋掉；保存其他權限不清空授權；刪除後重建同名金鑰不繼承', async () => {
  const k = await key('甲');
  const etag = (await k.overview()).etag;
  await Promise.all([k.grant(A), k.grant(B)]);
  assert.deepEqual((await k.overview()).items.filter(x => x.status === 'granted').map(x => x.id).sort(), [A, B].sort());
  const late = await k.patch({ revoke: [A], etag });
  assert.deepEqual([late.status, late.body.error.code], [409, 'stale_grants'], '用舊清單保存時提示有人改過');
  data(await t.admin('PATCH', `/admin/api/keys/${k.id}`, { scopes: [] }));
  data(await t.admin('PATCH', `/admin/api/keys/${k.id}`, { grant: [], revoke: ['docs:publish'] }));
  data(await t.admin('PATCH', `/admin/api/keys/${k.id}`, { disabled: false }));
  assert.equal((await k.catalog()).length, 3);

  data(await t.admin('DELETE', `/admin/api/keys/${k.id}`));
  const again = await key('甲');
  assert.deepEqual(await again.catalog(), [C]);
  assert.deepEqual((await k.history()).map(h => h.event), ['key_deleted', 'key_deleted', 'grant', 'grant'], '刪掉以後記錄還查得到');
});

test('09 審計：授權變更寫明誰、哪把金鑰、哪個 Action；調用記錄區分角色和單獨授權；沒有金鑰明文、參數和結果', async () => {
  const k = await key('審計甲');
  await k.grant(A);
  const { executionId } = data(await k.invoke(A, { orderNo: ORDER.replace(/12$/, '15') }));
  data(await k.invoke(A, { orderNo: ORDER.replace(/12$/, '15') }));
  await k.revoke(A);
  const role = await key('貢獻者', 'agent', 'contributor');
  data(await role.invoke(A, { orderNo: ORDER.replace(/12$/, '15') }));
  const [revoked, granted] = await k.history();
  assert.deepEqual([granted.event, revoked.event, granted.by.id, granted.keyId, granted.actionId], ['grant', 'revoke', 'admin', k.id, A]);
  assert.ok(Date.parse(granted.at) <= Date.parse(revoked.at));
  const e = data(await t.admin('GET', `/api/v1/action-executions/${executionId}`));
  assert.equal(e.access.by, 'grant');
  assert.deepEqual(e.sharedWith.map(x => [x.id, x.access, x.via]), [[k.id, 'grant', 'cache'], [role.id, 'role', 'cache']], '命中快取的調用也有記錄');
  const text = await fs.readFile(path.join(t.dataDir, 'key-audit', 'fetch-grants.jsonl'), 'utf8');
  for (const secret of [k.secret, k.secret.slice(0, 9), ORDER.slice(0, 10), 'warehouse']) assert.ok(!text.includes(secret), secret);
  const settings = await fs.readFile(path.join(t.dataDir, 'settings.json'), 'utf8');
  assert.ok(!settings.includes(k.secret));
});

test('重啟後授權照舊；資料裡多出來的授權欄位不影響舊的讀法', async () => {
  const k = await key('甲');
  await k.grant(A, B);
  const stored = JSON.parse(await fs.readFile(path.join(t.dataDir, 'settings.json'), 'utf8')).apiKeys.find(x => x.id === k.id);
  assert.deepEqual([stored.role, stored.scopes, stored.fetchGrants.length], ['consumer', [], 2]);
  await t.srv.ctx.store.flushLazy();
  await t.srv.ctx.reconfigure();
  assert.deepEqual((await k.overview()).items.filter(x => x.status === 'granted').map(x => x.id).sort(), [A, B].sort(), '從知識倉庫重新載入後，鎖定的內容算出來一樣');
  assert.equal((await k.invoke(A)).status, 200);
});
