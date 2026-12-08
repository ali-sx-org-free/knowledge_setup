// 授權發布：疊加了發布權限 docs:publish 的「智能體 + 貢獻者」金鑰，在用戶審閱並同意後代為發布文檔。
// 規則與授權確認 L0 相同：附加權限只疊加在「智能體 + 貢獻者」上；必須附審閱過的版本（草稿的 etag），內容變了就拒絕；
// 受指定審閱人與四眼限制；審計記為這把金鑰（method = delegated、權限、審閱版本）。退回、廢止仍只限負責人。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

const SCOPE = 'docs:publish';
const KB_BODY = `## 概述

可售庫存是可以下單佔用的庫存。

## 詳細說明

見 [[S-INV-0012]]，按 SKU + 倉庫計算。
`;

async function seeded() {
  const s = await startServer();
  const r = await s.admin('POST', '/admin/api/seed');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return s;
}

/** 發放金鑰並返回 { id, scopes, call }。 */
async function issue(s, body) {
  const r = await s.admin('POST', '/admin/api/keys', body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const secret = r.body.data.secret;
  return { id: r.body.data.id, scopes: r.body.data.scopes, call: (method, p, b) => s.call(method, p, b, { authorization: `Bearer ${secret}` }) };
}

const lastCommit = async s => (await s.admin('GET', '/admin/api/log?limit=1')).body.data[0].hash;

test('授權發布：只疊加在「智能體 + 貢獻者」上；必須附審閱過的 etag；審計記授權金鑰、權限與審閱版本；收回後 403', async t => {
  const s = await seeded();
  t.after(() => s.close());

  // 附加權限只能疊加在「智能體 + 貢獻者」上（不新增類型或角色）
  for (const [kind, role] of [['human', 'owner'], ['human', 'contributor'], ['agent', 'consumer'], ['pipeline', 'contributor']]) {
    const bad = await s.admin('POST', '/admin/api/keys', { name: `虛構 ${kind}-${role}`, kind, role, scopes: [SCOPE] });
    assert.equal(bad.status, 400, `${kind}-${role}`);
    assert.equal(bad.body.error.code, 'invalid_scope');
  }
  const writer = await issue(s, { name: '冷啟動智能體', kind: 'agent', role: 'contributor' });
  const confirmOnly = await issue(s, { name: '審核助手', kind: 'agent', role: 'contributor', scopes: ['assertions:confirm', 'relations:confirm', 'bindings:confirm'] });
  const publisher = await issue(s, { name: '發布助手', kind: 'agent', role: 'contributor', scopes: [SCOPE] });
  assert.deepEqual(publisher.scopes, [SCOPE]);
  const reader = await issue(s, { name: '只讀的人', kind: 'human', role: 'consumer' });

  const created = await writer.call('POST', '/api/v1/docs', { template: 'TPL-0001', title: '授權發布的條目', folder: '庫存', summary: '可售庫存的定義與計算口徑。', body: KB_BODY, fields: { topic: ['S-INV-0012'] } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  assert.equal((await writer.call('POST', `/api/v1/docs/${id}/submit`)).status, 200);

  // 沒有發布權限的智能體（包括只有確認權限的）：403 agent_cannot_publish，訊息指出可以授予 docs:publish
  for (const k of [writer, confirmOnly]) {
    const r = await k.call('POST', `/api/v1/docs/${id}/publish`, { dryRun: true });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.error.code, 'agent_cannot_publish');
    assert.match(r.body.error.message, /docs:publish/);
  }

  // 用戶審閱的版本：讀草稿時的 etag
  const draft = (await publisher.call('GET', `/api/v1/docs/${id}?draft=1`)).body.data;
  assert.ok(draft.etag);

  // dryRun 可以不附 etag：返回要附的 etag 和授權方式，不寫入
  const before = await lastCommit(s);
  const dry = await publisher.call('POST', `/api/v1/docs/${id}/publish`, { note: '第一版', dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.data.dryRun, true);
  assert.equal(dry.body.data.etag, draft.etag);
  assert.equal(dry.body.data.method, 'delegated');
  assert.equal(dry.body.data.scope, SCOPE);
  assert.deepEqual(dry.body.data.publishedBy, { kind: 'agent', id: publisher.id, name: '發布助手' });
  assert.equal(await lastCommit(s), before, 'dryRun 不產生提交');

  // 真正發布必須附 etag
  const noEtag = await publisher.call('POST', `/api/v1/docs/${id}/publish`, { note: '第一版' });
  assert.equal(noEtag.status, 400);
  assert.equal(noEtag.body.error.code, 'etag_required');

  // 審閱後草稿又被改了：舊 etag 409 stale_draft（dryRun 附了 etag 也核對），返回目前的 etag
  const edited = await writer.call('PUT', `/api/v1/docs/${id}/draft`, { etag: draft.etag, summary: '可售庫存的定義、計算口徑與數據來源。' });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  for (const body of [{ etag: draft.etag }, { etag: draft.etag, dryRun: true }]) {
    const stale = await publisher.call('POST', `/api/v1/docs/${id}/publish`, body);
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.error.code, 'stale_draft');
    assert.equal(stale.body.error.current.etag, edited.body.data.etag);
  }
  assert.equal(await lastCommit(s), edited.body.commit, '被拒的發布不產生提交');

  // 附上重新審閱的 etag 發布
  const pub = await publisher.call('POST', `/api/v1/docs/${id}/publish`, { etag: edited.body.data.etag, note: '第一版' });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.data.version, 1);
  assert.equal(pub.body.data.method, 'delegated');
  assert.equal(pub.body.data.scope, SCOPE);
  assert.equal(pub.body.data.reviewedEtag, edited.body.data.etag);
  assert.equal(pub.body.data.via, 'api');
  assert.equal(pub.body.data.path, dry.body.data.path);

  const doc = (await reader.call('GET', `/api/v1/docs/${id}`)).body.data;
  assert.equal(doc.status, '已發布');
  assert.equal(doc.change.method, 'delegated');
  assert.equal(doc.change.scope, SCOPE);
  assert.equal(doc.change.reviewedEtag, edited.body.data.etag);
  assert.deepEqual(doc.change.publishedBy, { kind: 'agent', id: publisher.id, name: '發布助手' });
  assert.equal(doc.change.approvedBy.id, publisher.id, '審計記為授權金鑰，不記成負責人');
  assert.deepEqual(doc.change.authors.map(a => a.id), [writer.id], '作者仍是寫草稿的智能體');

  const ev = (await reader.call('GET', `/api/v1/docs/${id}/history`)).body.data.events.find(e => e.type === 'publish');
  assert.equal(ev.method, 'delegated');
  assert.equal(ev.scope, SCOPE);
  assert.equal(ev.email, `${publisher.id}@agent.knowledge`, 'Git 提交的作者是授權金鑰');
  assert.equal(ev.subject, `[文檔] 發布 ${id} v1（首次發布，登記客體 ${pub.body.data.objectId}，授權金鑰 發布助手（${publisher.id}，docs:publish））：第一版`);

  // 退回、廢止仍只限負責人
  const obsolete = await publisher.call('POST', `/api/v1/docs/${id}/obsolete`, { reason: '試試' });
  assert.equal(obsolete.status, 403);
  assert.equal(obsolete.body.error.code, 'agent_cannot_publish');

  // 收回權限後：同一把金鑰立即 403
  const rev = await publisher.call('PUT', `/api/v1/docs/${id}/draft`, { etag: doc.etag, body: `${KB_BODY}\n補一句說明。\n` });
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  const revoked = await s.admin('PATCH', `/admin/api/keys/${publisher.id}`, { scopes: [] });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  const after = await publisher.call('POST', `/api/v1/docs/${id}/publish`, { etag: rev.body.data.etag });
  assert.equal(after.status, 403);
  assert.equal(after.body.error.code, 'agent_cannot_publish');
});

test('授權發布負責人模板：受指定審閱人限制、可以選受影響的知識；四眼模板不能發布自己參與編寫的版本；OpenAPI 列出權限', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const editor = await issue(s, { name: '文檔編輯', kind: 'human', role: 'contributor' });
  const owner = await issue(s, { name: '負責人甲', kind: 'human', role: 'owner' });
  const publisher = await issue(s, { name: '發布助手', kind: 'agent', role: 'contributor', scopes: [SCOPE, 'assertions:confirm'] });

  // DOC-0001 是口徑定義（approval: owner）：編輯修訂並提交
  const pub = (await editor.call('GET', '/api/v1/docs/DOC-0001')).body.data;
  const saved = await editor.call('PUT', '/api/v1/docs/DOC-0001/draft', { etag: pub.etag, body: pub.body.replace('安全庫存', '安全庫存（含在途保留）') });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const submitted = await editor.call('POST', '/api/v1/docs/DOC-0001/submit');
  assert.equal(submitted.status, 200);
  const etag = submitted.body.data.etag;

  // 指定審閱人不含這把金鑰：403 forbidden；名單包含它時可以
  assert.equal((await s.admin('PATCH', '/api/v1/docs/DOC-0001', { ownerIds: [owner.id] })).status, 200);
  const notListed = await publisher.call('POST', '/api/v1/docs/DOC-0001/publish', { etag, dryRun: true });
  assert.equal(notListed.status, 403, JSON.stringify(notListed.body));
  assert.equal(notListed.body.error.code, 'forbidden');
  assert.equal((await s.admin('PATCH', '/api/v1/docs/DOC-0001', { ownerIds: [owner.id, publisher.id] })).status, 200);
  const current = (await publisher.call('GET', '/api/v1/docs/DOC-0001?draft=1')).body.data.etag;

  // 改指定審閱人仍只限負責人
  const changeReviewers = await publisher.call('PATCH', '/api/v1/docs/DOC-0001', { ownerIds: [publisher.id] });
  assert.equal(changeReviewers.status, 403);

  const impact = (await publisher.call('GET', '/api/v1/docs/DOC-0001/impact')).body.data;
  const target = impact.items.find(x => x.level === 'L0');
  assert.ok(target, '示例中有以 DOC-0001 為依據的 L0 知識');
  const dry = await publisher.call('POST', '/api/v1/docs/DOC-0001/publish', { etag: current, major: true, note: '用戶已審閱並同意：口徑調整', affect: [target.id], dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.data.approval, 'owner');
  assert.equal(dry.body.data.method, 'delegated');
  assert.equal(dry.body.data.demoted, 1);

  const done = await publisher.call('POST', '/api/v1/docs/DOC-0001/publish', { etag: current, major: true, note: '用戶已審閱並同意：口徑調整', affect: [target.id] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  for (const k of ['version', 'objectId', 'affected', 'demoted', 'queued']) assert.equal(done.body.data[k], dry.body.data[k], k);
  assert.equal((await owner.call('GET', `/api/v1/items/${target.id}`)).body.data.validity.level, 'L1');
  const v = (await owner.call('GET', '/api/v1/docs/DOC-0001')).body.data;
  assert.equal(v.version, 5);
  assert.equal(v.change.method, 'delegated');
  assert.equal(v.change.publishedBy.id, publisher.id);

  // 四眼：開啟後，這把金鑰參與編寫的版本不能由它發布
  const src = (await owner.call('GET', '/api/v1/doc-templates/TPL-0004?source=1')).body.data.source;
  assert.equal((await owner.call('PUT', '/api/v1/doc-templates/TPL-0004', { ...src, requireOtherApprover: true })).status, 200);
  const own = await publisher.call('PUT', '/api/v1/docs/DOC-0001/draft', { etag: v.etag, body: v.body.replace('## 示例', '## 示例\n\n補一個例子。') });
  assert.equal(own.status, 200, JSON.stringify(own.body));
  const self = await publisher.call('POST', '/api/v1/docs/DOC-0001/publish', { etag: own.body.data.etag });
  assert.equal(self.status, 403);
  assert.equal(self.body.error.code, 'four_eyes_required');

  // OpenAPI：發布端點列出附加權限
  const oa = (await s.call('GET', '/api/v1/openapi.json')).body;
  assert.deepEqual(oa.paths['/docs/{id}/publish'].post['x-scopes'], [SCOPE]);
  assert.ok(oa.paths['/docs/{id}/publish'].post.requestBody.content['application/json'].schema.properties.etag);
});
