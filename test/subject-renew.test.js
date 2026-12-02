// 主體續期（POST /api/v1/subjects/renew）與確認時的內容檢查。
// 全部使用虛構資料（臨時目錄裡的新知識庫），不讀寫任何真實部署的知識。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

const SCOPE = 'assertions:confirm';
const DAY = 86400000;
let t;
let producer;
let confirmer;
let confirmerId;
let owner;

async function issueKey(body) {
  const r = await t.admin('POST', '/admin/api/keys', body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const { secret, ...key } = r.body.data;
  return { key, call: (method, p, b) => t.call(method, p, b, { authorization: `Bearer ${secret}` }) };
}

const read = async id => (await producer('GET', `/api/v1/items/${id}`)).body.data;
const store = () => t.srv.ctx.store;

/** 一個虛構主體：兩條斷言、一個綁定、一條關係，全部由管理員確認為 L0。 */
async function fixture(name, { ownerIds } = {}) {
  const s = await producer('POST', '/api/v1/subjects', { name, type: '規則', domain: 'INV', definition: '僅供測試的虛構規則', ...(ownerIds ? { ownerIds } : {}) });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const subjectId = s.body.data.id;
  const assertions = [];
  for (const content of [`${name}：示例斷言甲`, `${name}：示例斷言乙`]) {
    const a = await producer('POST', `/api/v1/subjects/${subjectId}/assertions`, { type: '規則', content, evidence: { sourceRef: 'fictional://spec/example-002' } });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assertions.push(a.body.data.id);
  }
  const obj = await producer('POST', '/api/v1/objects', { name: `${name}口徑文檔`, category: '制度', kind: 'SOP', locator: `fictional://docs/${encodeURIComponent(name)}` });
  const binding = (await producer('POST', `/api/v1/subjects/${subjectId}/bindings`, { objectId: obj.body.data.id })).body.data.id;
  const parent = await producer('POST', '/api/v1/subjects', { name: `${name}上位規則`, type: '規則', domain: 'INV' });
  const relation = (await producer('POST', '/api/v1/relations', { from: subjectId, type: '是一種', to: parent.body.data.id, evidence: { sourceRef: 'fictional://arch/example' } })).body.data.id;
  for (const id of [...assertions, binding, relation]) {
    const r = await t.admin('POST', `/api/v1/items/${id}/confirm`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  return { subjectId, assertions, binding, relation, all: [...assertions, binding, relation] };
}

/** 模擬時間過去：把條目的有效期改到 days 天後（只改記憶體，等同別人直接在 Git 中改過）。 */
function expireIn(id, days) {
  const ref = store().getItem(id);
  ref.item.validity.expiresAt = new Date(Date.now() + days * DAY).toISOString();
}

before(async () => {
  t = await startServer();
  producer = (await issueKey({ name: '虛構生產智能體', kind: 'agent', role: 'contributor' })).call;
  const c = await issueKey({ name: '虛構續期智能體', kind: 'agent', role: 'contributor', scopes: [SCOPE] });
  confirmer = c.call;
  confirmerId = c.key.id;
  owner = (await issueKey({ name: '虛構負責人', kind: 'human', role: 'owner' })).call;
});
after(() => t.close());

test('負責人續期主體：dryRun 只看計畫不寫入；續期全部 L0 條目，一次提交，層級歷史記下說明', async () => {
  const f = await fixture('續期主體甲');
  for (const id of f.all) expireIn(id, 3);

  const plan = await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], dryRun: true });
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  assert.deepEqual(plan.body.data.items.map(x => x.id).sort(), [...f.all].sort());
  assert.deepEqual(plan.body.data.items.map(x => x.kind).sort(), ['assertion', 'assertion', 'binding', 'relation']);
  assert.equal(plan.body.data.renewable, 4);
  for (const x of plan.body.data.items) {
    assert.equal(x.canRenew, true, x.reason);
    assert.match(x.version, /^[0-9a-f]{64}$/);
    assert.ok(Date.parse(x.renewedExpiresAt) > Date.parse(x.expiresAt), '續期後的有效期更晚');
  }
  assert.equal(plan.body.commit, undefined, 'dryRun 不提交');
  assert.ok(Date.parse((await read(f.assertions[0])).validity.expiresAt) < Date.now() + 4 * DAY, 'dryRun 不寫入');

  const r = await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], note: '已對照口徑文檔 v4 複核' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.commit, /^[0-9a-f]{7,}$/);
  assert.equal(r.body.data.renewed.length, 4);
  assert.deepEqual(r.body.data.skipped, []);
  for (const x of r.body.data.renewed) {
    assert.equal(x.level, 'L0');
    assert.equal(x.method, 'manual');
    assert.ok(Date.parse(x.expiresAt) > Date.now() + 20 * DAY, `${x.id} 有效期重新起算`);
    assert.ok(Date.parse(x.previousExpiresAt) < Date.now() + 4 * DAY);
    const v = (await read(x.id)).validity;
    assert.equal(v.expiresAt, x.expiresAt);
    const h = v.history.at(-1);
    assert.deepEqual([h.from, h.to, h.reason, h.note], ['L0', 'L0', '重新驗證，延長有效期', '已對照口徑文檔 v4 複核']);
    assert.match(h.version, /^[0-9a-f]{64}$/);
  }
  const log = (await t.admin('GET', '/admin/api/log?limit=1')).body.data[0];
  assert.equal(log.subject, '[續期] L0 4 條（斷言 2、綁定 1、關係 1，涉及 1 個主體）（負責人 虛構負責人）');
});

test('按種類、到期天數篩選；負責人可自訂有效期；L1 不在範圍內', async () => {
  const f = await fixture('續期主體乙');
  expireIn(f.assertions[0], 5);
  expireIn(f.binding, 5);
  const l1 = (await producer('POST', `/api/v1/subjects/${f.subjectId}/assertions`, { type: '規則', content: '續期主體乙：尚未確認的斷言', evidence: { sourceRef: 'fictional://spec/x' } })).body.data.id;

  const soon = (await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], withinDays: 7, dryRun: true })).body.data.items.map(x => x.id).sort();
  assert.deepEqual(soon, [f.assertions[0], f.binding].sort(), '只列 7 天內到期的');
  const onlyBindings = await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], kinds: ['binding'], withinDays: 7, expiryDays: 10 });
  assert.equal(onlyBindings.status, 200, JSON.stringify(onlyBindings.body));
  assert.deepEqual(onlyBindings.body.data.renewed.map(x => x.id), [f.binding]);
  const days = (Date.parse(onlyBindings.body.data.renewed[0].expiresAt) - Date.now()) / DAY;
  assert.ok(days > 9.9 && days <= 10, `expiryDays 生效：${days}`);
  assert.ok(Date.parse((await read(f.assertions[0])).validity.expiresAt) < Date.now() + 6 * DAY, '沒選的種類不動');
  assert.equal((await read(l1)).validity.level, 'L1');

  const all = (await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], dryRun: true })).body.data.items.map(x => x.id);
  assert.ok(!all.includes(l1), 'L1 要先確認，不在續期範圍');
  const notL0 = await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], items: [{ id: l1, version: (await read(l1)).reviewVersion }] });
  assert.equal(notL0.status, 409);
  assert.equal(notL0.body.error.code, 'not_l0');
});

test('指定 items 時逐條核對版本，任何一條不符整批回滾；不在所選主體下的條目被拒絕', async () => {
  const f = await fixture('續期主體丙');
  const g = await fixture('續期主體丁');
  const before = await Promise.all(f.all.map(async id => (await read(id)).validity.expiresAt));
  const plan = (await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], dryRun: true })).body.data.items;
  const items = plan.map(x => ({ id: x.id, version: x.version }));
  items[1] = { ...items[1], version: 'f'.repeat(64) };
  const stale = await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], items });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'stale_item');
  assert.deepEqual(await Promise.all(f.all.map(async id => (await read(id)).validity.expiresAt)), before, '整批沒有生效');

  const outside = await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], items: [{ id: g.assertions[0], version: (await read(g.assertions[0])).reviewVersion }] });
  assert.equal(outside.status, 400);
  assert.equal(outside.body.error.code, 'not_in_subjects');

  const missing = await owner('POST', '/api/v1/subjects/renew', { subjectIds: ['S-INV-9999'], dryRun: true });
  assert.equal(missing.status, 404);
  for (const body of [{}, { subjectIds: [] }, { subjectIds: [f.subjectId], kinds: ['subject'] }, { subjectIds: [f.subjectId], withinDays: -1 }, { subjectIds: [f.subjectId], expiryDays: 0 }, { subjectIds: [f.subjectId], items: [{ id: f.binding }] }]) {
    const r = await owner('POST', '/api/v1/subjects/renew', body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
});

test('權限：只有負責人和授權金鑰能續期；授權金鑰只能續期斷言、必須附版本，審計記為金鑰', async () => {
  const f = await fixture('續期主體戊');
  assert.equal((await t.call('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId] })).status, 401);
  const denied = await producer('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId] });
  assert.equal(denied.status, 403);

  const noItems = await confirmer('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId] });
  assert.equal(noItems.status, 400);
  assert.equal(noItems.body.error.code, 'version_required');

  const plan = (await confirmer('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], dryRun: true })).body.data.items;
  assert.equal(plan.find(x => x.id === f.binding).canRenew, false);
  assert.match(plan.find(x => x.id === f.binding).reason, /只能確認斷言/);
  assert.equal(plan.find(x => x.id === f.assertions[0]).canRenew, true);

  const pick = id => ({ id, version: plan.find(x => x.id === id).version });
  const mixed = await confirmer('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], items: [pick(f.assertions[0]), pick(f.binding)] });
  assert.equal(mixed.status, 403);
  assert.equal(mixed.body.error.code, 'scope_mismatch');

  const r = await confirmer('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], items: f.assertions.map(pick), note: '用戶在對話中確認續期', expiryDays: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.warnings.some(w => /expiryDays/.test(w)), '授權金鑰的 expiryDays 被忽略並提示');
  for (const x of r.body.data.renewed) {
    assert.equal(x.method, 'delegated');
    assert.equal(x.verifiedBy, confirmerId);
    const h = (await read(x.id)).validity.history.at(-1);
    assert.deepEqual([h.from, h.to, h.by, h.scope, h.note], ['L0', 'L0', confirmerId, SCOPE, '用戶在對話中確認續期']);
    assert.ok(Date.parse(x.expiresAt) > Date.now() + 20 * DAY, '有效期按規則參數');
  }

  const guarded = await fixture('續期指定負責人主體', { ownerIds: ['user-fictional-owner'] });
  const gp = (await confirmer('POST', '/api/v1/subjects/renew', { subjectIds: [guarded.subjectId], dryRun: true })).body.data.items;
  assert.ok(gp.every(x => !x.canRenew), '有指定負責人的主體只限負責人');
  const skipped = await owner('POST', '/api/v1/subjects/renew', { subjectIds: [guarded.subjectId] });
  assert.equal(skipped.status, 200);
  assert.deepEqual(skipped.body.data.renewed, []);
  assert.equal(skipped.body.data.skipped.length, 4, '不在名單中的負責人：全部跳過並寫明原因');
  assert.match(skipped.body.data.skipped[0].reason, /指定負責人/);
  assert.equal(skipped.body.commit, null);
});

test('內容為空的斷言：不能確認為 L0、不能續期；修改斷言不能把內容清空', async () => {
  const f = await fixture('空內容主體');
  const l1 = (await producer('POST', `/api/v1/subjects/${f.subjectId}/assertions`, { type: '規則', content: '空內容主體：待確認', evidence: { sourceRef: 'fictional://spec/y' } })).body.data.id;
  for (const content of ['', '   ', null]) {
    const r = await producer('PATCH', `/api/v1/assertions/${l1}`, { content });
    assert.equal(r.status, 400, JSON.stringify(content));
    assert.equal(r.body.error.code, 'invalid_input');
  }
  assert.equal((await read(l1)).content, '空內容主體：待確認');

  // 模擬有人直接在 Git 中把內容刪掉
  store().getItem(l1).item.content = '';
  store().getItem(f.assertions[0]).item.content = null;
  const listed = (await owner('POST', '/api/v1/items/confirmable', { subjectIds: [f.subjectId] })).body.data.find(x => x.id === l1);
  assert.equal(listed.canConfirm, false);
  assert.match(listed.reason, /內容為空/);
  assert.equal(listed.summary, '');

  const plan = (await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], dryRun: true })).body.data.items.find(x => x.id === f.assertions[0]);
  assert.equal(plan.canRenew, false);
  assert.match(plan.reason, /內容為空/);
  const r = await owner('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.skipped.map(x => x.id), [f.assertions[0]]);
  assert.equal(r.body.data.renewed.length, 3);

  const confirm = await owner('POST', `/api/v1/items/${l1}/confirm`, {});
  assert.equal(confirm.status, 409);
  assert.equal(confirm.body.error.code, 'empty_content');
});

test('OpenAPI 與智能體教程列出續期端點', async () => {
  const oa = await t.call('GET', '/api/v1/openapi.json');
  assert.ok(oa.body.paths['/subjects/renew'].post);
  const prompt = (await t.call('GET', '/api/v1/prompt')).body;
  assert.ok(prompt.includes('/subjects/renew'));
});
