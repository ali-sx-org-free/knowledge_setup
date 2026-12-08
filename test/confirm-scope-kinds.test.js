// 金鑰附加權限 relations:confirm、bindings:confirm：與 assertions:confirm 同一套規則，按種類分開授予。
// 持有的「智能體 + 貢獻者」金鑰可以在用戶授權後把已審閱的關係、客體綁定確認為 L0（必須附審閱版本、受指定負責人限制）。
// 全部使用虛構資料（臨時目錄裡的新知識庫），不讀寫任何真實部署的知識。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeStore, AGENT, PIPE } from './helpers.js';

const A_SCOPE = 'assertions:confirm';
const R_SCOPE = 'relations:confirm';
const B_SCOPE = 'bindings:confirm';
const ALL = [A_SCOPE, R_SCOPE, B_SCOPE];
let t;
let producer;
let relKey;
let bindKey;
let allKey;

async function issueKey(body) {
  const r = await t.admin('POST', '/admin/api/keys', body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const { secret, ...key } = r.body.data;
  return { key, secret, call: (method, p, b) => t.call(method, p, b, { authorization: `Bearer ${secret}` }) };
}

const read = async id => (await producer('GET', `/api/v1/items/${id}`)).body.data;
const selection = async ids => Promise.all(ids.map(async id => ({ id, version: (await read(id)).reviewVersion })));
const store = () => t.srv.ctx.store;
const lastCommit = async () => (await t.admin('GET', '/admin/api/log?limit=1')).body.data[0];

/** 虛構主體：一條附來源的 L1 斷言、一個 L1 綁定（綁定的客體就是證據）、一條附來源的 L1 關係。 */
async function fixture(name, { ownerIds, parentOwnerIds } = {}) {
  const s = await producer('POST', '/api/v1/subjects', { name, type: '規則', domain: 'INV', definition: '僅供測試的虛構規則', ...(ownerIds ? { ownerIds } : {}) });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const subjectId = s.body.data.id;
  const a = await producer('POST', `/api/v1/subjects/${subjectId}/assertions`, { type: '規則', content: `${name}：示例斷言`, evidence: { sourceRef: 'fictional://spec/kinds-001' } });
  const obj = await producer('POST', '/api/v1/objects', { name: `${name}口徑文檔`, category: '制度', kind: 'SOP', locator: `fictional://docs/${encodeURIComponent(name)}` });
  const b = await producer('POST', `/api/v1/subjects/${subjectId}/bindings`, { objectId: obj.body.data.id });
  const parent = await producer('POST', '/api/v1/subjects', { name: `${name}上位規則`, type: '規則', domain: 'INV', ...(parentOwnerIds ? { ownerIds: parentOwnerIds } : {}) });
  const r = await producer('POST', '/api/v1/relations', { from: subjectId, type: '是一種', to: parent.body.data.id, evidence: { sourceRef: 'fictional://arch/kinds-001' } });
  for (const x of [a, b, r]) {
    assert.equal(x.status, 201, JSON.stringify(x.body));
    assert.equal(x.body.data.validity.level, 'L1');
  }
  return { subjectId, parentId: parent.body.data.id, objectId: obj.body.data.id, assertion: a.body.data.id, binding: b.body.data.id, relation: r.body.data.id };
}

before(async () => {
  t = await startServer();
  producer = (await issueKey({ name: '虛構生產智能體', kind: 'agent', role: 'contributor' })).call;
  relKey = await issueKey({ name: '虛構關係確認智能體', kind: 'agent', role: 'contributor', scopes: [R_SCOPE] });
  bindKey = await issueKey({ name: '虛構綁定確認智能體', kind: 'agent', role: 'contributor', scopes: [B_SCOPE] });
  allKey = await issueKey({ name: '虛構全權確認智能體', kind: 'agent', role: 'contributor', scopes: ALL });
  assert.deepEqual(relKey.key.scopes, [R_SCOPE]);
  assert.deepEqual(bindKey.key.scopes, [B_SCOPE]);
  assert.deepEqual(allKey.key.scopes, ALL);
});
after(() => t.close());

test('沒有確認權限的金鑰 403，訊息列出三項權限；只讀智能體不能疊加', async () => {
  const f = await fixture('關係權限主體');
  const [r] = await selection([f.relation]);
  for (const [p, body] of [['/api/v1/items/confirm-batch', { items: [r] }], [`/api/v1/items/${f.relation}/confirm`, { version: r.version }]]) {
    const denied = await producer('POST', p, body);
    assert.equal(denied.status, 403, p);
    assert.equal(denied.body.error.code, 'forbidden');
    for (const s of ALL) assert.ok(denied.body.error.message.includes(s), `${p} 提到 ${s}`);
  }
  for (const scopes of [[R_SCOPE], [B_SCOPE]]) {
    const bad = await t.admin('POST', '/admin/api/keys', { name: '虛構只讀智能體', kind: 'agent', role: 'consumer', scopes });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'invalid_scope');
  }
  assert.equal((await read(f.relation)).validity.level, 'L1');
});

test('relations:confirm 確認關係 L1 → L0：記錄金鑰身份、審閱版本、所用權限；提交說明寫明權限', async () => {
  const f = await fixture('關係確認主體');
  const before = (await producer('GET', '/api/v1/metrics')).body.data.levels.relation;
  const [r] = await selection([f.relation]);
  const note = '用戶已審閱這條關係並明確確認晉升為 L0';
  const res = await relKey.call('POST', `/api/v1/items/${f.relation}/confirm`, { version: r.version, note, expiryDays: 36500 });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual([res.body.data.level, res.body.data.method, res.body.data.verifiedBy], ['L0', 'delegated', relKey.key.id]);
  assert.ok(res.body.warnings.some(w => w.includes('已忽略 expiryDays')), '授權確認不能自訂有效期');
  assert.ok(Date.parse(res.body.data.expiresAt) < Date.now() + 400 * 86400000);

  const it = await read(f.relation);
  const v = it.validity;
  assert.deepEqual([v.level, v.method, v.verifiedBy], ['L0', 'delegated', relKey.key.id]);
  const h = v.history.at(-1);
  assert.deepEqual({ from: h.from, to: h.to, by: h.by, note: h.note, version: h.version, scope: h.scope, reason: h.reason },
    { from: 'L1', to: 'L0', by: relKey.key.id, note, version: r.version, scope: R_SCOPE, reason: '授權確認（API 金鑰 relations:confirm）' });
  assert.ok(!JSON.stringify(it).includes(relKey.secret), '不記錄金鑰原文');
  const after = (await producer('GET', '/api/v1/metrics')).body.data.levels.relation;
  assert.equal(after.L0, before.L0 + 1);

  const log = await lastCommit();
  assert.equal(log.author, '虛構關係確認智能體', 'Git 提交作者是金鑰本身');
  assert.match(log.subject, /授權金鑰 虛構關係確認智能體（agent-[0-9a-f]+，relations:confirm）/);

  const again = await relKey.call('POST', `/api/v1/items/${f.relation}/confirm`, { version: (await read(f.relation)).reviewVersion });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'already_confirmed');
});

test('只有關係權限時，不能確認斷言、綁定；混合批量整批回滾', async () => {
  const f = await fixture('關係越權主體');
  for (const [id, scope] of [[f.assertion, A_SCOPE], [f.binding, B_SCOPE]]) {
    const one = await relKey.call('POST', `/api/v1/items/${id}/confirm`, { version: (await read(id)).reviewVersion });
    assert.equal(one.status, 403, id);
    assert.equal(one.body.error.code, 'scope_mismatch');
    assert.match(one.body.error.message, /只能確認關係/);
    assert.ok(one.body.error.message.includes(scope), `提示要授予 ${scope}`);
  }
  const mixed = await relKey.call('POST', '/api/v1/items/confirm-batch', { items: await selection([f.relation, f.binding]) });
  assert.equal(mixed.status, 403);
  assert.equal(mixed.body.error.code, 'scope_mismatch');
  const viaAssertions = await relKey.call('POST', '/api/v1/assertions/confirm-batch', { items: await selection([f.relation]) });
  assert.equal(viaAssertions.status, 400, '斷言批量端點不收關係');
  assert.equal(viaAssertions.body.error.code, 'not_assertion');
  for (const id of [f.assertion, f.binding, f.relation]) assert.equal((await read(id)).validity.level, 'L1', `${id} 沒有被晉升`);

  // 其他負責人操作不受確認權限影響
  assert.equal((await relKey.call('POST', `/api/v1/items/${f.relation}/invalidate`, { reason: '虛構' })).status, 403);
  assert.equal((await allKey.call('POST', '/api/v1/validate-all', {})).status, 403);
});

test('bindings:confirm 確認客體綁定：L1、L2 都能到 L0；版本過期、缺版本、客體下線都被拒', async () => {
  const f = await fixture('綁定確認主體');
  const noVersion = await bindKey.call('POST', `/api/v1/items/${f.binding}/confirm`, { note: '缺少版本' });
  assert.equal(noVersion.status, 400);
  assert.equal(noVersion.body.error.code, 'version_required');

  // 審閱後客體定位變了：綁定被標記待重驗，內容變了，舊版本整批拒絕
  const [old] = await selection([f.binding]);
  assert.equal((await producer('PATCH', `/api/v1/objects/${f.objectId}`, { locator: 'fictional://docs/moved' })).status, 200);
  const stale = await bindKey.call('POST', '/api/v1/items/confirm-batch', { items: [old] });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'stale_item');
  assert.equal((await read(f.binding)).validity.level, 'L1');

  const note = '用戶已核對客體新定位，確認綁定';
  const [fresh] = await selection([f.binding]);
  const ok = await bindKey.call('POST', '/api/v1/items/confirm-batch', { items: [fresh], note });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.data.map(x => [x.id, x.level, x.method, x.verifiedBy]), [[f.binding, 'L0', 'delegated', bindKey.key.id]]);
  const v = (await read(f.binding)).validity;
  assert.equal(v.pending, null, '確認同時清掉待重驗');
  const h = v.history.at(-1);
  assert.deepEqual([h.from, h.to, h.by, h.scope, h.version, h.note, h.reason], ['L1', 'L0', bindKey.key.id, B_SCOPE, fresh.version, note, '授權確認（API 金鑰 bindings:confirm）']);
  assert.match((await lastCommit()).subject, /授權金鑰 虛構綁定確認智能體（agent-[0-9a-f]+，bindings:confirm）/);

  // 提交時要求 L2 的綁定（客體本身就是證據）：直接 L2 → L0
  const obj2 = await producer('POST', '/api/v1/objects', { name: '綁定確認主體補充文檔', category: '制度', kind: 'SOP', locator: 'fictional://docs/extra' });
  const b2 = (await producer('POST', `/api/v1/subjects/${f.subjectId}/bindings`, { objectId: obj2.body.data.id, level: 'L2' })).body.data;
  assert.equal(b2.validity.level, 'L2');
  const l2 = await bindKey.call('POST', `/api/v1/items/${b2.id}/confirm`, { version: (await read(b2.id)).reviewVersion });
  assert.equal(l2.status, 200, JSON.stringify(l2.body));
  assert.deepEqual((await read(b2.id)).validity.history.at(-1).from, 'L2');

  // 客體已下線（例如有人直接在 Git 中改了狀態）：綁定不能晉升
  const obj3 = await producer('POST', '/api/v1/objects', { name: '綁定確認主體下線文檔', category: '制度', kind: 'SOP', locator: 'fictional://docs/offline' });
  const b3 = (await producer('POST', `/api/v1/subjects/${f.subjectId}/bindings`, { objectId: obj3.body.data.id })).body.data.id;
  store().objects.get(obj3.body.data.id).status = '下線';
  const offline = await bindKey.call('POST', `/api/v1/items/${b3}/confirm`, { version: (await read(b3)).reviewVersion });
  assert.equal(offline.status, 409);
  assert.equal(offline.body.error.code, 'object_offline');

  // 只有綁定權限時不能確認關係
  const rel = await bindKey.call('POST', `/api/v1/items/${f.relation}/confirm`, { version: (await read(f.relation)).reviewVersion });
  assert.equal(rel.status, 403);
  assert.equal(rel.body.error.code, 'scope_mismatch');
  assert.match(rel.body.error.message, /只能確認綁定/);
});

test('指定負責人與「擁有」唯一：授權金鑰和負責人受同樣的限制', async () => {
  // 關係看起點主體的指定負責人（與負責人確認相同）
  const guarded = await fixture('關係指定負責人主體', { ownerIds: ['user-fictional-owner'] });
  const denied = await allKey.call('POST', '/api/v1/items/confirm-batch', { items: await selection([guarded.relation]) });
  assert.equal(denied.status, 403);
  assert.match(denied.body.error.message, /指定負責人/);
  const deniedBinding = await bindKey.call('POST', '/api/v1/items/confirm-batch', { items: await selection([guarded.binding]) });
  assert.equal(deniedBinding.status, 403);
  assert.match(deniedBinding.body.error.message, /指定負責人/);
  const named = await issueKey({ name: '虛構名單內智能體', kind: 'agent', role: 'contributor', scopes: [R_SCOPE] });
  const s = await t.admin('PATCH', `/api/v1/subjects/${guarded.subjectId}`, { ownerIds: ['user-fictional-owner', named.key.id] });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const allowed = await named.call('POST', '/api/v1/items/confirm-batch', { items: await selection([guarded.relation]) });
  assert.equal(allowed.status, 200, '金鑰 ID 在名單中就能確認');

  // 每個業務對象或指標只有一條 L0「擁有」
  const sys1 = (await producer('POST', '/api/v1/subjects', { name: '虛構甲系統', type: '系統', domain: 'INV' })).body.data.id;
  const sys2 = (await producer('POST', '/api/v1/subjects', { name: '虛構乙系統', type: '系統', domain: 'INV' })).body.data.id;
  const bo = (await producer('POST', '/api/v1/subjects', { name: '虛構庫存快照', type: '業務對象', domain: 'INV' })).body.data.id;
  const own1 = (await producer('POST', '/api/v1/relations', { from: sys1, type: '擁有', to: bo, evidence: { sourceRef: 'fictional://arch/own-1' } })).body.data.id;
  const own2 = (await producer('POST', '/api/v1/relations', { from: sys2, type: '擁有', to: bo, evidence: { sourceRef: 'fictional://arch/own-2' } })).body.data.id;
  assert.equal((await relKey.call('POST', '/api/v1/items/confirm-batch', { items: await selection([own1]) })).status, 200);
  const second = await relKey.call('POST', `/api/v1/items/${own2}/confirm`, { version: (await read(own2)).reviewVersion });
  assert.equal(second.status, 409);
  assert.equal(second.body.error.code, 'single_owner');
  assert.equal((await read(own2)).validity.level, 'L1');

  // 沒有證據的 L2 關係：在確認請求中附來源，先記 L2 → L1，再 L1 → L0
  const bare = (await producer('POST', '/api/v1/relations', { from: sys1, type: '依賴', to: sys2 })).body.data;
  assert.equal(bare.validity.level, 'L2');
  const [bv] = await selection([bare.id]);
  const noEvidence = await relKey.call('POST', '/api/v1/items/confirm-batch', { items: [bv] });
  assert.equal(noEvidence.status, 409);
  assert.equal(noEvidence.body.error.code, 'missing_evidence');
  const withEvidence = await relKey.call('POST', '/api/v1/items/confirm-batch', { items: [{ ...bv, evidence: { sourceRef: 'fictional://review/dep' } }] });
  assert.equal(withEvidence.status, 200, JSON.stringify(withEvidence.body));
  const hv = (await read(bare.id)).validity.history.slice(-2).map(h => [h.from, h.to, h.by]);
  assert.deepEqual(hv, [['L2', 'L1', relKey.key.id], ['L1', 'L0', relKey.key.id]]);
});

test('三項權限都有的金鑰：一批確認斷言、關係、綁定，一次提交，每條記下對應的權限', async () => {
  const f = await fixture('混合確認主體');
  const items = await selection([f.assertion, f.relation, f.binding]);
  const r = await allKey.call('POST', '/api/v1/items/confirm-batch', { items, note: '用戶逐條確認' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.data.every(x => x.level === 'L0' && x.method === 'delegated' && x.verifiedBy === allKey.key.id));
  for (const [id, scope] of [[f.assertion, A_SCOPE], [f.relation, R_SCOPE], [f.binding, B_SCOPE]]) {
    const h = (await read(id)).validity.history.at(-1);
    assert.equal(h.scope, scope, id);
    assert.equal(h.reason, `授權確認（API 金鑰 ${scope}）`);
  }
  const log = await lastCommit();
  assert.match(log.subject, /^\[批量\] 確認為 L0：3 條（斷言 1、綁定 1、關係 1，涉及 1 個主體）/);
  assert.match(log.subject, /（agent-[0-9a-f]+，assertions:confirm、relations:confirm、bindings:confirm））$/);
});

test('可確認列表與續期按金鑰權限判斷；授權續期必須逐條附版本', async () => {
  const f = await fixture('權限列表主體');
  const listed = (await relKey.call('POST', '/api/v1/items/confirmable', { subjectIds: [f.subjectId] })).body.data;
  const can = id => listed.find(x => x.id === id);
  assert.equal(can(f.relation).canConfirm, true);
  assert.equal(can(f.binding).canConfirm, false);
  assert.match(can(f.binding).reason, /只能確認關係/);
  assert.equal(can(f.assertion).canConfirm, false);
  const listedB = (await bindKey.call('POST', '/api/v1/items/confirmable', { subjectIds: [f.subjectId] })).body.data;
  assert.deepEqual(listedB.filter(x => x.canConfirm).map(x => x.id), [f.binding]);

  for (const id of [f.assertion, f.binding, f.relation]) assert.equal((await t.admin('POST', `/api/v1/items/${id}/confirm`, {})).status, 200);
  const noItems = await relKey.call('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId] });
  assert.equal(noItems.status, 400);
  assert.equal(noItems.body.error.code, 'version_required');

  const plan = (await relKey.call('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], dryRun: true })).body.data.items;
  const p = id => plan.find(x => x.id === id);
  assert.equal(p(f.relation).canRenew, true);
  assert.equal(p(f.binding).canRenew, false);
  assert.match(p(f.binding).reason, /只能確認關係/);
  const renewed = await relKey.call('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], items: [{ id: f.relation, version: p(f.relation).version }], note: '用戶同意續期這條關係' });
  assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
  assert.equal(renewed.body.data.renewed[0].method, 'delegated');
  const h = (await read(f.relation)).validity.history.at(-1);
  assert.deepEqual([h.from, h.to, h.by, h.scope, h.reason], ['L0', 'L0', relKey.key.id, R_SCOPE, '重新驗證，延長有效期']);
  assert.match((await lastCommit()).subject, /^\[續期\] L0 1 條（關係 1，涉及 1 個主體）（授權金鑰 虛構關係確認智能體（agent-[0-9a-f]+，relations:confirm））$/);

  const bplan = (await bindKey.call('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], kinds: ['binding'], dryRun: true })).body.data.items;
  assert.deepEqual(bplan.map(x => [x.id, x.canRenew]), [[f.binding, true]]);
  const mixed = await bindKey.call('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], items: [{ id: f.binding, version: bplan[0].version }, { id: f.relation, version: (await read(f.relation)).reviewVersion }] });
  assert.equal(mixed.status, 403);
  assert.equal(mixed.body.error.code, 'scope_mismatch');
  assert.equal((await bindKey.call('POST', '/api/v1/subjects/renew', { subjectIds: [f.subjectId], items: [{ id: f.binding, version: bplan[0].version }] })).status, 200);
});

test('管理員按種類授予、收回：PATCH 完整列表，立即生效；管道、人類金鑰被拒', async () => {
  const f = await fixture('授予收回主體二');
  const k = await issueKey({ name: '虛構待授權智能體二', kind: 'agent', role: 'contributor', scopes: [A_SCOPE] });
  const relItems = async () => selection([f.relation]);
  const before = await k.call('POST', '/api/v1/items/confirm-batch', { items: await relItems() });
  assert.equal(before.status, 403);
  assert.equal(before.body.error.code, 'scope_mismatch', '已有斷言權限的金鑰不會自動得到關係權限');

  const granted = await t.admin('PATCH', `/admin/api/keys/${k.key.id}`, { scopes: [A_SCOPE, R_SCOPE] });
  assert.equal(granted.status, 200, JSON.stringify(granted.body));
  assert.deepEqual(granted.body.data.scopes, [A_SCOPE, R_SCOPE]);
  assert.equal((await k.call('POST', '/api/v1/items/confirm-batch', { items: await relItems() })).status, 200, '授予後立即生效');

  const revoked = await t.admin('PATCH', `/admin/api/keys/${k.key.id}`, { scopes: [A_SCOPE] });
  assert.deepEqual(revoked.body.data.scopes, [A_SCOPE]);
  const b = await k.call('POST', '/api/v1/items/confirm-batch', { items: await selection([f.binding]) });
  assert.equal(b.status, 403);
  assert.equal(b.body.error.code, 'scope_mismatch');
  assert.equal((await k.call('POST', '/api/v1/items/confirm-batch', { items: await selection([f.assertion]) })).status, 200, '斷言權限不受影響');

  const listed = (await t.admin('GET', '/admin/api/keys')).body.data.find(x => x.id === allKey.key.id);
  assert.deepEqual(listed.scopes, ALL);
  for (const [kind, role] of [['pipeline', 'contributor'], ['human', 'owner'], ['human', 'contributor']]) {
    const r = await t.admin('POST', '/admin/api/keys', { name: `虛構 ${kind}-${role}`, kind, role, scopes: [R_SCOPE, B_SCOPE] });
    assert.equal(r.status, 400, `${kind}-${role}`);
    assert.equal(r.body.error.code, 'invalid_scope');
  }
});

test('OpenAPI 與教程說明三項確認權限', async () => {
  const oa = (await t.call('GET', '/api/v1/openapi.json')).body;
  for (const p of ['/items/confirm-batch', '/items/{id}/confirm', '/subjects/renew']) {
    assert.deepEqual(oa.paths[p].post['x-scopes'], ALL, p);
    assert.match(oa.paths[p].post.description, /relations:confirm/);
  }
  assert.deepEqual(oa.paths['/assertions/confirm-batch'].post['x-scopes'], [A_SCOPE]);
  const prompt = (await t.call('GET', '/api/v1/prompt')).body;
  for (const s of [...ALL, '/items/confirm-batch', 'scope_mismatch', 'single_owner', 'object_offline']) assert.ok(prompt.includes(s), s);
  const en = (await t.call('GET', '/api/v1/prompt?lang=en')).body;
  assert.match(en, /granted separately per kind/);
  const cn = (await t.call('GET', '/api/v1/prompt?lang=zh-CN')).body;
  assert.ok(cn.includes('按种类分开授予'));
});

test('存儲層：管道、只讀智能體即使帶 scopes 也不能確認；沒有權限的種類 scope_mismatch', async () => {
  const { store: s } = await makeStore();
  const { result } = await s.tx(AGENT, '準備', t2 => {
    const a = s.createSubject(t2, { name: '存儲層虛構子類', type: '規則', domain: 'INV' }, AGENT);
    const b = s.createSubject(t2, { name: '存儲層虛構父類', type: '規則', domain: 'INV' }, AGENT);
    const r = s.createRelation(t2, { from: a.id, type: '是一種', to: b.id, evidence: { sourceRef: 'fictional://store/rel' } }, AGENT);
    return { r: r.id };
  });
  const version = s.reviewVersion(s.getItem(result.r).item);
  await assert.rejects(s.tx(PIPE, 'c', t2 => s.confirm(t2, result.r, { version }, { ...PIPE, scopes: [R_SCOPE] })), err => err.status === 403);
  await assert.rejects(s.tx(AGENT, 'c', t2 => s.confirm(t2, result.r, { version }, { ...AGENT, role: 'consumer', scopes: [R_SCOPE] })), err => err.code === 'agent_cannot_promote');
  const BIND_ONLY = { ...AGENT, id: 'agent-fictional-b', scopes: [B_SCOPE] };
  await assert.rejects(s.tx(BIND_ONLY, 'c', t2 => s.confirm(t2, result.r, { version }, BIND_ONLY)), err => err.code === 'scope_mismatch');
  const REL = { ...AGENT, id: 'agent-fictional-r', scopes: [R_SCOPE] };
  const { result: out } = await s.tx(REL, 'c', t2 => s.confirm(t2, result.r, { version }, REL));
  assert.deepEqual([out.level, out.method, out.verifiedBy], ['L0', 'delegated', 'agent-fictional-r']);
  assert.equal(s.getItem(result.r).item.validity.history.at(-1).scope, R_SCOPE);
});
