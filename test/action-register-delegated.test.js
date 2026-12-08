// 授權註冊 Action：疊加了註冊權限 actions:register 的「智能體 + 貢獻者」金鑰，在用戶審閱並同意後
// 代為在已登記的管道上註冊 Action、修改 Action、採用場景的新發布版本。規則與授權確認 L0 相同：
// 附加權限只疊加在「智能體 + 貢獻者」上；必須附審閱版本（dryRun 或審閱計劃返回的 reviewVersion），內容變了就拒絕；
// 審計記為這把金鑰（method = delegated、權限、審閱版本）；管道本身的新建、修改、測試和試運行仍只限負責人。
// 全部用虛構資料和模擬的 RPA Agent API。
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { SCENE, LOCATOR, mockRpa } from './rpa-mock.js';

const SCOPE = 'actions:register';
let s;
let rpa;
let rpaServer;
let pipelineId;

before(async () => {
  rpa = mockRpa();
  rpaServer = await new Promise(resolve => { const x = rpa.app.listen(0, '127.0.0.1', () => resolve(x)); });
  s = await startServer({ env: { RPA_TOKEN: 'test-key' } });
  const p = await s.admin('POST', '/api/v1/pipelines', { name: '虛構 RPA（測試）', type: 'rpa', baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, headers: { authorization: 'Bearer ${env:RPA_TOKEN}' } });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  pipelineId = p.body.data.id;
});
after(async () => {
  await s.close();
  await new Promise(r => rpaServer.close(r));
});
beforeEach(() => rpa.m.reset());

/** 發放金鑰並返回 { id, scopes, call }。 */
async function issue(body) {
  const r = await s.admin('POST', '/admin/api/keys', body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const secret = r.body.data.secret;
  return { id: r.body.data.id, scopes: r.body.data.scopes, call: (method, p, b) => s.call(method, p, b, { authorization: `Bearer ${secret}` }) };
}
const lastLog = async () => (await s.admin('GET', '/admin/api/log?limit=1')).body.data[0];

/** 從場景目錄讀 Action 草稿，補上定位示例和只讀確認（用戶審閱的就是這份）。 */
async function draftFor(key, extra = {}) {
  const r = await key.call('GET', `/api/v1/pipelines/${pipelineId}/scenes/${SCENE}?objectKind=數據表`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = r.body.data.draft;
  return { ...d, locator: { ...d.locator, example: LOCATOR }, review: { readOnly: true }, ...extra };
}

test('授權註冊：只疊加在「智能體 + 貢獻者」上；沒有權限的金鑰（含只有確認、發布權限的）403', async () => {
  for (const [kind, role] of [['human', 'owner'], ['human', 'contributor'], ['agent', 'consumer'], ['pipeline', 'contributor']]) {
    const bad = await s.admin('POST', '/admin/api/keys', { name: `虛構 ${kind}-${role}`, kind, role, scopes: [SCOPE] });
    assert.equal(bad.status, 400, `${kind}-${role}`);
    assert.equal(bad.body.error.code, 'invalid_scope');
  }
  const registrar = await issue({ name: '註冊助手', kind: 'agent', role: 'contributor', scopes: [SCOPE] });
  assert.deepEqual(registrar.scopes, [SCOPE]);
  const writer = await issue({ name: '冷啟動智能體', kind: 'agent', role: 'contributor' });
  const others = await issue({ name: '審核與發布助手', kind: 'agent', role: 'contributor', scopes: ['assertions:confirm', 'relations:confirm', 'bindings:confirm', 'docs:publish'] });
  const draft = await draftFor(registrar);
  for (const k of [writer, others]) {
    for (const [method, p, body] of [['GET', `/api/v1/pipelines/${pipelineId}/scenes`], ['GET', '/api/v1/actions/status'], ['POST', '/api/v1/actions', { ...draft, dryRun: true }], ['POST', '/api/v1/actions/review-plan', { ids: ['ACT-0001'] }]]) {
      const r = await k.call(method, p, body);
      assert.equal(r.status, 403, `${method} ${p}：${JSON.stringify(r.body)}`);
      assert.match(r.body.error.message, /actions:register/);
    }
  }
});

test('授權註冊：dryRun 返回計劃和 reviewVersion，不寫入；必須附 version；請求在審閱後變了 409；寫入後審計記授權金鑰', async () => {
  const key = await issue({ name: '註冊助手', kind: 'agent', role: 'contributor', scopes: [SCOPE] });
  const draft = await draftFor(key, { name: '虛構 DMS 建表查詢' });
  assert.equal(draft.rpa.revision, 2);
  assert.equal(draft.rpa.contentHash, 'hash-v2');

  // dryRun：做全部檢查（含向 RPA 核對版本），返回寫入後的 Action 和審閱版本，不產生提交
  const before = (await lastLog()).hash;
  const dry = await key.call('POST', '/api/v1/actions', { ...draft, dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  const plan = dry.body.data;
  assert.equal(plan.dryRun, true);
  assert.equal(plan.created, true);
  assert.equal(plan.before, null);
  assert.equal(plan.method, 'delegated');
  assert.equal(plan.scope, SCOPE);
  assert.match(plan.reviewVersion, /^[0-9a-f]{64}$/);
  assert.equal(plan.action.rpa.revision, 2);
  assert.equal(plan.action.review.method, 'delegated');
  assert.ok(rpa.m.calls.includes(`GET /agent-api/v1/scenes/${SCENE}`), '啟用前向 RPA 核對場景版本');
  assert.equal((await lastLog()).hash, before, 'dryRun 不產生提交');
  assert.equal((await s.admin('GET', '/api/v1/actions')).body.data.length, 0);

  // 不附 version：400
  const noVersion = await key.call('POST', '/api/v1/actions', draft);
  assert.equal(noVersion.status, 400, JSON.stringify(noVersion.body));
  assert.equal(noVersion.body.error.code, 'version_required');

  // 請求和審閱的不同（例如改了判定規則）：409 stale_action，返回目前的審閱版本
  const changed = { ...draft, check: { mode: 'exists', expect: draft.check.expect.slice(0, 1) } };
  const stale = await key.call('POST', '/api/v1/actions', { ...changed, version: plan.reviewVersion });
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.error.code, 'stale_action');
  assert.ok(stale.body.error.current.reviewVersion && stale.body.error.current.reviewVersion !== plan.reviewVersion);

  // 要鎖定的不是目前的發布版本、或內容雜湊對不上：409（dryRun 也一樣）
  const wrongRev = await key.call('POST', '/api/v1/actions', { ...draft, rpa: { ...draft.rpa, revision: 3, contentHash: 'hash-v3' }, dryRun: true });
  assert.equal(wrongRev.status, 409, JSON.stringify(wrongRev.body));
  assert.equal(wrongRev.body.error.code, 'revision_not_published');
  assert.equal(wrongRev.body.error.current.revision, 2);
  const wrongHash = await key.call('POST', '/api/v1/actions', { ...draft, rpa: { ...draft.rpa, contentHash: 'made-up' }, dryRun: true });
  assert.equal(wrongHash.status, 409, JSON.stringify(wrongHash.body));
  assert.equal(wrongHash.body.error.code, 'content_hash_mismatch');
  // 映射按鎖定版本的契約檢查（與審閱計劃相同）：場景沒有的入參、沒映射又沒預設值的入參不能啟用
  const blocked = await key.call('POST', '/api/v1/actions', { ...draft, rpa: { ...draft.rpa, inputs: { environment: '生產', nope: 'x' } }, dryRun: true });
  assert.equal(blocked.status, 422, JSON.stringify(blocked.body));
  assert.equal(blocked.body.error.code, 'review_blocked');
  assert.deepEqual(blocked.body.error.problems.map(x => x.code).sort(), ['input_removed', 'input_unmapped', 'input_unmapped']);
  assert.equal((await lastLog()).hash, before, '被拒的請求不產生提交');

  // 附上審閱版本寫入
  const created = await key.call('POST', '/api/v1/actions', { ...draft, version: plan.reviewVersion });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const a = created.body.data;
  assert.equal(a.id, plan.id, 'dryRun 預告的 ID');
  assert.equal(a.pipelineId, pipelineId);
  assert.equal(a.enabled, true);
  assert.deepEqual({ ...a.review, at: undefined }, { readOnly: true, by: key.id, at: undefined, method: 'delegated', scope: SCOPE, reviewedVersion: plan.reviewVersion });
  assert.deepEqual(a.change, { by: { kind: 'agent', id: key.id, name: '註冊助手' }, method: 'delegated', scope: SCOPE, reviewedVersion: plan.reviewVersion });
  const log = await lastLog();
  assert.equal(log.subject, `[動力層] Action ${a.id} 虛構 DMS 建表查詢（校驗）（授權金鑰 註冊助手（${key.id}，${SCOPE}））`);
  assert.equal(log.email, `${key.id}@agent.knowledge`, 'Git 提交的作者是授權金鑰，不是負責人');
  assert.equal(rpa.m.runs.size, 0, '註冊不派發運行');

  // 綁定到客體：貢獻者即可（不需要這項權限），之後就能發起校驗
  const o = await key.call('POST', '/api/v1/objects', { name: '虛構數據表 replenish_order', category: '數字', kind: '數據表', locator: LOCATOR });
  assert.equal(o.status, 201, JSON.stringify(o.body));
  const bound = await key.call('PATCH', `/api/v1/objects/${o.body.data.id}`, { actionIds: [a.id] });
  assert.equal(bound.status, 200, JSON.stringify(bound.body));
  assert.deepEqual(bound.body.data.actionIds, [a.id]);
  const preview = await key.call('POST', `/api/v1/actions/${a.id}/preview`, { objectId: o.body.data.id });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.deepEqual(preview.body.data.problems, []);

  // 管道本身、試運行仍只限負責人
  assert.equal((await key.call('POST', '/api/v1/pipelines', { name: 'x', type: 'mock' })).status, 403);
  assert.equal((await key.call('POST', `/api/v1/pipelines/${pipelineId}/test`)).status, 403);
  assert.equal((await key.call('POST', `/api/v1/actions/${a.id}/trial`, { objectId: o.body.data.id })).status, 403);
});

test('授權修改：dryRun 返回修改前後；別人在審閱後改過 409；存為草稿不向 RPA 核對；沿用已確認的版本不重記只讀確認', async () => {
  const key = await issue({ name: '註冊助手', kind: 'agent', role: 'contributor', scopes: [SCOPE] });
  const draft = await draftFor(key, { name: '虛構修改用 Action' });

  // 存為草稿（不啟用、不確認只讀）：不需要 RPA，RPA 掛了也能存
  rpa.m.down = true;
  const dryDraft = await key.call('POST', '/api/v1/actions', { ...draft, enabled: false, review: { readOnly: false }, dryRun: true });
  assert.equal(dryDraft.status, 200, JSON.stringify(dryDraft.body));
  const saved = await key.call('POST', '/api/v1/actions', { ...draft, enabled: false, review: { readOnly: false }, version: dryDraft.body.data.reviewVersion });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const id = saved.body.data.id;
  assert.deepEqual(saved.body.data.review, { readOnly: false });
  // 啟用要向 RPA 核對：RPA 掛了時 502，不寫入
  const down = await key.call('PUT', `/api/v1/actions/${id}`, { ...draft, dryRun: true });
  assert.equal(down.status, 502, JSON.stringify(down.body));
  rpa.m.down = false;

  // 啟用：dryRun 給出修改前後
  const dry = await key.call('PUT', `/api/v1/actions/${id}`, { ...draft, dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.data.created, false);
  assert.equal(dry.body.data.before.enabled, false);
  assert.equal(dry.body.data.action.enabled, true);

  // 負責人在用戶審閱後改了這個 Action：舊的審閱版本 409
  const ownerEdit = await s.admin('PUT', `/api/v1/actions/${id}`, { ...draft, enabled: false, review: { readOnly: false }, description: '負責人補了說明' });
  assert.equal(ownerEdit.status, 200, JSON.stringify(ownerEdit.body));
  assert.deepEqual(ownerEdit.body.data.change, { by: { kind: 'human', id: 'admin', name: '管理員' } }, '負責人修改照舊，只記修改人');
  const stale = await key.call('PUT', `/api/v1/actions/${id}`, { ...draft, version: dry.body.data.reviewVersion });
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.error.code, 'stale_action');

  // 重新 dryRun、請用戶再審後寫入
  const again = await key.call('PUT', `/api/v1/actions/${id}`, { ...draft, dryRun: true });
  const enabled = await key.call('PUT', `/api/v1/actions/${id}`, { ...draft, version: again.body.data.reviewVersion });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
  assert.equal(enabled.body.data.enabled, true);
  assert.equal(enabled.body.data.review.method, 'delegated');
  assert.equal(enabled.body.data.review.reviewedVersion, again.body.data.reviewVersion);
  const reviewedAt = enabled.body.data.review.at;
  assert.match((await lastLog()).subject, new RegExp(`^\\[動力層\\] 更新 Action ${id}（授權金鑰 註冊助手（${key.id}，actions:register））$`));

  // 只改名稱：沿用已確認的版本，不重記只讀確認，也不向 RPA 核對
  rpa.m.calls.length = 0;
  const renameDry = await key.call('PUT', `/api/v1/actions/${id}`, { ...draft, name: '虛構修改用 Action（改名）', dryRun: true });
  const renamed = await key.call('PUT', `/api/v1/actions/${id}`, { ...draft, name: '虛構修改用 Action（改名）', version: renameDry.body.data.reviewVersion });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.data.review.at, reviewedAt);
  assert.equal(renamed.body.data.change.reviewedVersion, renameDry.body.data.reviewVersion);
  assert.equal(rpa.m.calls.length, 0);

  // 非 RPA 管道（示意管道）上同樣可以授權註冊，同樣要附審閱版本
  const http = await s.admin('POST', '/api/v1/pipelines', { name: '虛構示意管道', type: 'mock' });
  assert.equal(http.status, 201, JSON.stringify(http.body));
  const mockAction = { name: '虛構示意校驗', kind: '校驗', pipelineId: http.body.data.id, request: { method: 'GET', path: '/x' }, check: { mode: 'exists' } };
  const mockDry = await key.call('POST', '/api/v1/actions', { ...mockAction, dryRun: true });
  assert.equal(mockDry.status, 200, JSON.stringify(mockDry.body));
  const mockSaved = await key.call('POST', '/api/v1/actions', { ...mockAction, version: mockDry.body.data.reviewVersion });
  assert.equal(mockSaved.status, 201, JSON.stringify(mockSaved.body));
  assert.equal(mockSaved.body.data.change.method, 'delegated');
});

test('授權採用新版本：審閱計劃帶每個 Action 的 reviewVersion；必須逐個附上；場景又發布了新版本時整批 409；收回權限後 403', async () => {
  const key = await issue({ name: '審閱助手', kind: 'agent', role: 'contributor', scopes: [SCOPE] });
  const ids = [];
  for (const name of ['虛構表 A', '虛構表 B']) {
    const r = await s.admin('POST', '/api/v1/actions', await draftFor(key, { name }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids.push(r.body.data.id);
  }
  rpa.m.scene.publishedRevision = 3;
  const status = await key.call('GET', '/api/v1/actions/status');
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.deepEqual(status.body.data.filter(x => ids.includes(x.id)).map(x => x.state), ['outdated', 'outdated']);

  const plan = await key.call('POST', '/api/v1/actions/review-plan', { ids });
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  const entries = plan.body.data.groups[0].actions;
  assert.equal(plan.body.data.groups[0].to, 3);
  assert.ok(entries.every(e => /^[0-9a-f]{64}$/.test(e.reviewVersion)), JSON.stringify(entries));

  // 只給 ids、或少了一個的版本：400
  for (const body of [{ ids, readOnly: true }, { items: [{ id: ids[0], version: entries[0].reviewVersion }, { id: ids[1] }], readOnly: true }]) {
    const r = await key.call('POST', '/api/v1/actions/review', body);
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error.code, 'version_required');
  }
  // 審閱後場景又發布了 v4：整批 409，不會部分採用
  rpa.m.revisions[4] = { ...rpa.m.revisions[3], number: 4, contentHash: 'hash-v4' };
  rpa.m.scene.publishedRevision = 4;
  const items = entries.map(e => ({ id: e.id, version: e.reviewVersion }));
  const stale = await key.call('POST', '/api/v1/actions/review', { items, readOnly: true });
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.equal(stale.body.error.code, 'stale_action');
  assert.equal(stale.body.error.current.to, 4);
  assert.deepEqual((await s.admin('GET', '/api/v1/actions')).body.data.filter(a => ids.includes(a.id)).map(a => a.rpa.revision), [2, 2]);

  // 場景回到審閱時的 v3：原來的審閱版本仍然有效，採用
  delete rpa.m.revisions[4];
  rpa.m.scene.publishedRevision = 3;
  const adopted = await key.call('POST', '/api/v1/actions/review', { items, readOnly: true });
  assert.equal(adopted.status, 200, JSON.stringify(adopted.body));
  assert.deepEqual(adopted.body.data.updated.map(x => [x.id, x.to]), ids.map(id => [id, 3]));
  const after1 = (await s.admin('GET', '/api/v1/actions')).body.data.find(a => a.id === ids[0]);
  assert.equal(after1.rpa.contentHash, 'hash-v3');
  assert.deepEqual([after1.review.by, after1.review.method, after1.review.scope, after1.review.reviewedVersion], [key.id, 'delegated', SCOPE, entries[0].reviewVersion]);
  assert.match((await lastLog()).subject, new RegExp(`（授權金鑰 審閱助手（${key.id}，actions:register））$`));

  // 單個採用同樣要附 version（先在 v2 註冊，再發布 v3）
  rpa.m.scene.publishedRevision = 2;
  const r3 = await s.admin('POST', '/api/v1/actions', await draftFor(key, { name: '虛構表 C' }));
  const r4 = await s.admin('POST', '/api/v1/actions', await draftFor(key, { name: '虛構表 D' }));
  assert.equal(r3.status, 201, JSON.stringify(r3.body));
  rpa.m.scene.publishedRevision = 3;
  const one = (await key.call('POST', '/api/v1/actions/review-plan', { ids: [r3.body.data.id] })).body.data.groups[0].actions[0];
  const noVersion = await key.call('POST', `/api/v1/actions/${one.id}/review`, { readOnly: true });
  assert.equal(noVersion.status, 400, JSON.stringify(noVersion.body));
  assert.equal(noVersion.body.error.code, 'version_required');
  const single = await key.call('POST', `/api/v1/actions/${one.id}/review`, { readOnly: true, version: one.reviewVersion });
  assert.equal(single.status, 200, JSON.stringify(single.body));
  assert.equal(single.body.data.rpa.revision, 3);
  assert.equal(single.body.data.review.method, 'delegated');

  // 負責人照舊：不附版本也能採用，只讀確認記負責人
  const own = await s.admin('POST', `/api/v1/actions/${r4.body.data.id}/review`, { readOnly: true });
  assert.equal(own.status, 200, JSON.stringify(own.body));
  assert.deepEqual([own.body.data.rpa.revision, own.body.data.review.by, own.body.data.review.method], [3, 'admin', undefined]);

  // 收回權限：立即 403
  const revoked = await s.admin('PATCH', `/admin/api/keys/${key.id}`, { scopes: [] });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  const denied = await key.call('POST', '/api/v1/actions/review-plan', { ids });
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
});

test('OpenAPI：註冊相關端點標 x-scopes actions:register；管道和試運行不標', async () => {
  const spec = (await s.call('GET', '/api/v1/openapi.json')).body;
  for (const [p, m] of [['/actions', 'post'], ['/actions/{id}', 'put'], ['/actions/review', 'post'], ['/actions/{id}/review', 'post'], ['/actions/review-plan', 'post'], ['/pipelines/{id}/scenes/{sceneId}', 'get']]) {
    assert.deepEqual(spec.paths[p][m]['x-scopes'], [SCOPE], `${m} ${p}`);
  }
  for (const [p, m] of [['/pipelines', 'post'], ['/pipelines/{id}/test', 'post'], ['/actions/{id}/trial', 'post']]) assert.equal(spec.paths[p][m]['x-scopes'], undefined, `${m} ${p}`);
  const prompt = (await s.call('GET', '/api/v1/prompt')).body;
  assert.match(prompt, /actions:register/);
});
