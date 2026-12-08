// 人員身份經 API 發布文檔：權限與後台相同（模板 approval、指定審閱人、四眼），智能體和管道仍不能發布；
// dryRun 只檢查不寫入；經 API 發布的版本記下 change.via = 'api'，提交說明與歷史可追溯到發布的人員金鑰。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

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

/** 發放金鑰並返回 { id, call }。 */
async function issue(s, body) {
  const r = await s.admin('POST', '/admin/api/keys', body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const secret = r.body.data.secret;
  return { id: r.body.data.id, call: (method, p, b) => s.call(method, p, b, { authorization: `Bearer ${secret}` }) };
}

test('人員金鑰經 API 發布：知識條目由人類貢獻者發布，記下經 API；智能體、管道、只讀金鑰和未登入都不能發布', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const agent = await issue(s, { name: '冷啟動智能體', kind: 'agent', role: 'contributor' });
  const scoped = await issue(s, { name: '審核助手', kind: 'agent', role: 'contributor', scopes: ['assertions:confirm', 'relations:confirm', 'bindings:confirm'] });
  const pipe = await issue(s, { name: '同步管道', kind: 'pipeline', role: 'contributor' });
  const reader = await issue(s, { name: '只讀的人', kind: 'human', role: 'consumer' });
  const editor = await issue(s, { name: '文檔編輯', kind: 'human', role: 'contributor' });

  const created = await agent.call('POST', '/api/v1/docs', { template: 'TPL-0001', title: '經 API 發布的條目', folder: '庫存', summary: '可售庫存的定義與計算口徑。', body: KB_BODY, fields: { topic: ['S-INV-0012'] } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  assert.equal((await agent.call('POST', `/api/v1/docs/${id}/submit`)).status, 200);

  // 不能發布的身份：未登入 401；只讀 403；智能體（含疊加了確認權限的）和管道 403 agent_cannot_publish，dryRun 同樣
  assert.equal((await s.call('POST', `/api/v1/docs/${id}/publish`, {})).status, 401);
  assert.equal((await reader.call('POST', `/api/v1/docs/${id}/publish`, {})).status, 403);
  for (const k of [agent, scoped, pipe]) {
    for (const body of [{}, { dryRun: true }]) {
      const r = await k.call('POST', `/api/v1/docs/${id}/publish`, body);
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error.code, 'agent_cannot_publish');
    }
  }
  const denied = await agent.call('POST', `/api/v1/docs/${id}/publish`, {});
  assert.match(denied.body.error.message, /由具備發布權限的人發布.*docs:publish/, '錯誤訊息指出由誰發布、可以授予哪項權限');

  // dryRun：返回會發生什麼，不寫入
  const before = (await s.admin('GET', '/admin/api/log?limit=1')).body.data[0].hash;
  const dry = await editor.call('POST', `/api/v1/docs/${id}/publish`, { note: '第一版', dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.data.dryRun, true);
  assert.equal(dry.body.data.version, 1);
  assert.equal(dry.body.data.first, true);
  assert.equal(dry.body.data.registered, true);
  assert.equal(dry.body.data.objectId, null);
  assert.equal(dry.body.data.approval, 'contributor');
  assert.equal(dry.body.data.via, 'api');
  assert.deepEqual(dry.body.data.publishedBy, { kind: 'human', id: editor.id, name: '文檔編輯' });
  assert.match(dry.body.data.path, new RegExp(`^docs/庫存/${id}-`));
  assert.equal(dry.body.commit, undefined);
  assert.ok(Array.isArray(dry.body.problems));
  assert.equal((await s.admin('GET', '/admin/api/log?limit=1')).body.data[0].hash, before, 'dryRun 不產生提交');
  assert.equal((await editor.call('GET', `/api/v1/docs/${id}?draft=1`)).body.data.status, '待審');
  // query 參數 dryRun=1 也可以
  assert.equal((await editor.call('POST', `/api/v1/docs/${id}/publish?dryRun=1`, {})).body.data.dryRun, true);

  // 發布：版本記在人員金鑰名下並標「經 API」
  const pub = await editor.call('POST', `/api/v1/docs/${id}/publish`, { note: '第一版' });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.data.version, 1);
  assert.equal(pub.body.data.via, 'api');
  assert.ok(pub.body.commit);
  assert.equal(pub.body.data.path, dry.body.data.path, 'dryRun 預告的路徑與實際一致');
  const doc = (await reader.call('GET', `/api/v1/docs/${id}`)).body.data;
  assert.equal(doc.status, '已發布');
  assert.equal(doc.change.via, 'api');
  assert.deepEqual(doc.change.publishedBy, { kind: 'human', id: editor.id, name: '文檔編輯' });
  assert.deepEqual(doc.change.authors.map(a => a.id), [agent.id], '作者仍是寫草稿的智能體');

  const history = (await reader.call('GET', `/api/v1/docs/${id}/history`)).body.data;
  const ev = history.events.find(e => e.type === 'publish');
  assert.equal(ev.via, 'api');
  assert.equal(ev.publishedBy.id, editor.id);
  assert.equal(ev.email, `${editor.id}@human.knowledge`, 'Git 提交的作者是人員金鑰');
  assert.match(ev.subject, /^\[文檔\] 發布 DOC-\d+ v1（首次發布，登記客體 O-\d+，經 API）：第一版$/);
});

test('人員金鑰經 API 審閱並發布：負責人模板要負責人，指定審閱人時只限名單；dryRun 與發布的判斷和影響一致', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const editor = await issue(s, { name: '文檔編輯', kind: 'human', role: 'contributor' });
  const ownerA = await issue(s, { name: '負責人甲', kind: 'human', role: 'owner' });
  const ownerB = await issue(s, { name: '負責人乙', kind: 'human', role: 'owner' });

  // DOC-0001 是口徑定義（approval: owner），先由編輯開始修訂並提交
  const pub = (await editor.call('GET', '/api/v1/docs/DOC-0001')).body.data;
  const saved = await editor.call('PUT', '/api/v1/docs/DOC-0001/draft', { etag: pub.etag, body: pub.body.replace('安全庫存', '安全庫存（含在途保留）') });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await editor.call('POST', '/api/v1/docs/DOC-0001/submit')).status, 200);

  // 人類貢獻者：403 approval_required（dryRun 同樣）
  for (const body of [{}, { dryRun: true }]) {
    const r = await editor.call('POST', '/api/v1/docs/DOC-0001/publish', body);
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'approval_required');
  }

  // 指定審閱人只有乙：甲 403，乙可以
  assert.equal((await s.admin('PATCH', '/api/v1/docs/DOC-0001', { ownerIds: [ownerB.id] })).status, 200);
  const notListed = await ownerA.call('POST', '/api/v1/docs/DOC-0001/publish', { dryRun: true });
  assert.equal(notListed.status, 403);
  assert.equal(notListed.body.error.code, 'forbidden');

  // 影響範圍：不以本文檔為依據的條目在 dryRun 就被拒
  const bad = await ownerB.call('POST', '/api/v1/docs/DOC-0001/publish', { major: true, affect: ['A-0002'], dryRun: true });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'invalid_affect');

  const impact = (await ownerB.call('GET', '/api/v1/docs/DOC-0001/impact')).body.data;
  const target = impact.items.find(x => x.level === 'L0');
  assert.ok(target, '示例中有以 DOC-0001 為依據的 L0 知識');
  const dry = await ownerB.call('POST', '/api/v1/docs/DOC-0001/publish', { major: true, note: '口徑調整', affect: [target.id], dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.data.version, 5);
  assert.equal(dry.body.data.first, false);
  assert.equal(dry.body.data.objectId, 'O-0001');
  assert.equal(dry.body.data.registered, false);
  assert.equal(dry.body.data.approval, 'owner');
  assert.equal(dry.body.data.affected, 1);
  assert.equal(dry.body.data.demoted, 1);
  assert.equal((await ownerB.call('GET', `/api/v1/items/${target.id}`)).body.data.validity.level, 'L0', 'dryRun 不降級');

  const done = await ownerB.call('POST', '/api/v1/docs/DOC-0001/publish', { major: true, note: '口徑調整', affect: [target.id] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  for (const k of ['version', 'objectId', 'registered', 'affected', 'demoted', 'queued']) assert.equal(done.body.data[k], dry.body.data[k], k);
  assert.equal((await ownerB.call('GET', `/api/v1/items/${target.id}`)).body.data.validity.level, 'L1');
  const v = (await ownerB.call('GET', '/api/v1/docs/DOC-0001')).body.data;
  assert.equal(v.version, 5);
  assert.equal(v.change.via, 'api');
  assert.equal(v.change.approvedBy.id, ownerB.id);
  assert.equal(v.change.authors[0].id, editor.id);

  // 沒有草稿時 409；dryRun 一樣
  const none = await ownerB.call('POST', '/api/v1/docs/DOC-0001/publish', { dryRun: true });
  assert.equal(none.status, 409);
  assert.equal(none.body.error.code, 'no_draft');
});

test('後台發布不記 via；四眼模板的 dryRun 也拒絕作者自己發布', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const a = await issue(s, { name: '負責人甲', kind: 'human', role: 'owner' });

  // 管理員在後台（會話）發布：沒有 via，提交說明不帶「經 API」
  let d = (await s.admin('GET', '/api/v1/docs/DOC-0001')).body.data;
  await s.admin('PUT', '/api/v1/docs/DOC-0001/draft', { etag: d.etag, body: `${d.body.trimEnd()}\n\n補一句說明。\n` });
  const ui = await s.admin('POST', '/api/v1/docs/DOC-0001/publish', { note: '後台發布' });
  assert.equal(ui.status, 200, JSON.stringify(ui.body));
  assert.equal(ui.body.data.via, undefined);
  d = (await s.admin('GET', '/api/v1/docs/DOC-0001')).body.data;
  assert.equal(d.change.via, undefined);
  const ev = (await s.admin('GET', '/api/v1/docs/DOC-0001/history')).body.data.events.find(e => e.type === 'publish' && e.version === 5);
  assert.equal(ev.via, null);
  assert.doesNotMatch(ev.subject, /經 API/);

  // 四眼：開啟後，這一版的作者用自己的金鑰 dryRun 也是 403
  const src = (await a.call('GET', '/api/v1/doc-templates/TPL-0004?source=1')).body.data.source;
  assert.equal((await a.call('PUT', '/api/v1/doc-templates/TPL-0004', { ...src, requireOtherApprover: true })).status, 200);
  assert.equal((await a.call('PUT', '/api/v1/docs/DOC-0001/draft', { etag: d.etag, body: d.body.replace('## 示例', '## 示例\n\n補一個例子。') })).status, 200);
  const self = await a.call('POST', '/api/v1/docs/DOC-0001/publish', { dryRun: true });
  assert.equal(self.status, 403);
  assert.equal(self.body.error.code, 'four_eyes_required');
});
