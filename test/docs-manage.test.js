// 整理權限 docs:manage（docs/api/doc-publish.md §3.5）：疊加了它的「智能體 + 貢獻者」金鑰，在文檔庫裡能做負責人（人）能做的操作。
// 這裡把人在頁面上能做的每項操作都用真的金鑰走一遍：沒有權限的智能體 403，持權限的成功；發布仍要 docs:publish；
// 刪除已發布的文檔、改規則參數仍只限管理員；指定審閱人、四眼照常；審計記為這把金鑰。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer } from './helpers.js';

const BODY = '## 概述\n\n可售庫存是可以下單佔用的庫存。\n\n## 詳細說明\n\n按 SKU + 倉庫計算。\n';

async function setup(t) {
  const s = await startServer();
  t.after(() => s.close());
  assert.equal((await s.admin('POST', '/admin/api/seed')).status, 201);
  const issue = async body => {
    const r = await s.admin('POST', '/admin/api/keys', body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const auth = { authorization: `Bearer ${r.body.data.secret}` };
    return {
      id: r.body.data.id,
      call: (method, p, b) => s.call(method, `/api/v1${p}`, b, auth),
      send: async (p, text) => { const res = await fetch(`${s.base}/api/v1${p}`, { method: 'POST', headers: { ...auth, 'content-type': 'text/csv' }, body: Buffer.from(text) }); return { status: res.status, body: await res.json() }; }
    };
  };
  const agent = (name, scopes = []) => issue({ name, kind: 'agent', role: 'contributor', scopes });
  return { s, issue, plain: await agent('只寫草稿'), manager: await agent('整理助手', ['docs:manage', 'docs:publish']), manageOnly: await agent('只整理', ['docs:manage']) };
}
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body.data; };
const denied = (r, why) => { assert.equal(r.status, 403, `${why}：${JSON.stringify(r.body)}`); return r.body.error; };

test('只能疊加在「智能體 + 貢獻者」上；收回後立即失效', async t => {
  const { s, manager } = await setup(t);
  for (const [kind, role] of [['human', 'owner'], ['human', 'contributor'], ['agent', 'consumer'], ['pipeline', 'contributor']]) {
    const r = await s.admin('POST', '/admin/api/keys', { name: `${kind}-${role}`, kind, role, scopes: ['docs:manage'] });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'invalid_scope');
  }
  ok(await manager.call('POST', '/doc-folders', { path: '臨時' }), 201);
  assert.equal((await s.admin('PATCH', `/admin/api/keys/${manager.id}`, { scopes: [] })).status, 200);
  assert.match(denied(await manager.call('POST', '/doc-folders', { path: '臨時二' }), '收回後').message, /docs:manage/, '錯誤訊息指出缺哪項權限');
});

test('人在文檔庫頁面上能做的操作，持 docs:manage 的智能體逐項走一遍', async t => {
  const { s, plain, manager, manageOnly } = await setup(t);
  // 每一項：先用沒有權限的金鑰調用（403），再用持權限的金鑰調用（成功）
  const both = async (method, p, body, status = 200) => { denied(await plain.call(method, p, body), `${method} ${p}`); return ok(await manageOnly.call(method, p, body), status); };

  // 文件夾：新建（含審閱人設定）、改設定、改名、刪除
  await both('POST', '/doc-folders', { path: '演練/規程', ownerIds: [manageOnly.id] }, 201);
  await both('PATCH', '/doc-folders', { path: '演練/規程', ownerIds: [], defaultTags: ['演練'] });
  assert.equal((await both('PATCH', '/doc-folders', { path: '演練/規程', newPath: '演練/手冊' })).path, '演練/手冊');
  await both('POST', '/doc-folders', { path: '空文件夾' }, 201);
  await both('DELETE', '/doc-folders', { path: '空文件夾' });

  // 建立時指定審閱人、放進還不存在的文件夾
  assert.equal((await plain.call('POST', '/docs', { template: 'TPL-0001', title: '放錯', folder: '還沒有', body: BODY })).status, 400);
  const made = ok(await manageOnly.call('POST', '/docs', { template: 'TPL-0001', title: '演練條目', folder: '演練/新的', summary: '演練用的條目。', body: BODY, ownerIds: [manageOnly.id] }), 201);
  assert.deepEqual(ok(await manageOnly.call('GET', `/docs/${made.id}`)).ownerIds, [manageOnly.id]);

  // 改審閱人、移動文檔、批量移動
  await both('PATCH', `/docs/${made.id}`, { ownerIds: [] });
  await both('PATCH', `/docs/${made.id}`, { folder: '演練/手冊' });
  await both('POST', '/docs/bulk', { ids: [made.id], folder: '演練' });
  assert.equal(ok(await plain.call('GET', `/docs/${made.id}`)).folder, '演練');

  // 退回：待審的草稿
  ok(await plain.call('POST', `/docs/${made.id}/submit`));
  const back = await both('POST', `/docs/${made.id}/reject`, { note: '補上計算口徑' });
  assert.deepEqual([back.reviewNote?.by?.id ?? manageOnly.id, back.reviewNote?.by?.kind ?? 'agent'], [manageOnly.id, 'agent']);
  const commit = (await s.admin('GET', '/admin/api/log?limit=1')).body.data[0];
  assert.match(JSON.stringify(commit), /只整理/, '提交作者是這把金鑰');

  // 只有整理權限不能發布；加上發布權限可以
  denied(await manageOnly.call('POST', `/docs/${made.id}/publish`, { etag: 'x' }), '只有整理權限');
  const publish = async (id, extra = {}) => ok(await manager.call('POST', `/docs/${id}/publish`, { etag: ok(await manager.call('GET', `/docs/${id}`)).draft.etag, note: '首次發布', ...extra }));
  await publish(made.id);

  // 確認複審、廢止並指定替代、補做遷移依據
  await both('POST', `/docs/${made.id}/review`, { everyDays: 90 });
  const next = ok(await manageOnly.call('POST', '/docs', { template: 'TPL-0001', title: '演練條目二', folder: '演練', summary: '替代舊條目。', body: BODY }), 201);
  await publish(next.id);
  await both('POST', `/docs/${made.id}/obsolete`, { reason: '已由新條目替代', replacedBy: next.id });
  await both('POST', `/docs/${made.id}/migrate-basis`, {});

  // 刪除別人建的、從未發布的草稿
  const other = ok(await s.admin('POST', '/api/v1/docs', { template: 'TPL-0001', title: '別人的草稿', folder: '演練', body: BODY }), 201);
  await both('DELETE', `/docs/${other.id}/draft`);

  // 標籤：改名、合併；模板：新增、修改
  await both('PUT', `/doc-tags/${encodeURIComponent('演練')}`, { newName: '演習', color: 'amber' });
  ok(await plain.call('PATCH', `/docs/${next.id}`, { addTags: ['演習二'] }));
  await both('POST', '/doc-tags/merge', { from: ['演習二'], to: '演習' });
  const tpl = await both('POST', '/doc-templates', { name: '演練模板', purpose: '知識', approval: 'contributor', sections: [{ heading: '概述', required: true }] }, 201);
  await both('PUT', `/doc-templates/${tpl.id}`, { description: '改過說明' });

  // 登記 Git 裡的檔案（文檔、CSV）
  const dir = path.join(s.srv.ctx.store.root, 'docs', '演練');
  await fs.writeFile(path.join(dir, '直接放進來.md'), '# 直接放進來\n\n正文。\n');
  await fs.writeFile(path.join(dir, '名單.csv'), 'a,b\n1,2\n');
  await s.srv.ctx.store.load();
  await both('POST', '/docs/register', { path: 'docs/演練/直接放進來.md' }, 201);
  await both('POST', '/files/register', { path: 'docs/演練/名單.csv' }, 201);

  // 附件：改名、移動、廢止
  const f = (await manageOnly.send(`/files?name=${encodeURIComponent('倉庫.csv')}&folder=${encodeURIComponent('演練')}`, 'code,name\nSH01,上海\n')).body.data;
  await both('PATCH', `/files/${f.id}`, { name: '倉庫清單.csv', folder: '演練/手冊' });
  ok(await manager.call('POST', `/files/${f.id}/publish`, { etag: ok(await manager.call('GET', `/files/${f.id}`)).etag }));
  await both('POST', `/files/${f.id}/obsolete`, { reason: '不再使用' });

  // 生成手冊直接發布：要同時有兩項權限
  for (const who of [plain, manageOnly]) denied(await who.call('POST', '/docs/generate', { subjectId: 'S-INV-0012' }), '生成手冊');
  ok(await manager.call('POST', '/docs/generate', { subjectId: 'S-INV-0012' }), 201);

  // 登記代碼倉庫：沒登記的倉庫會讓用例發布不了
  const repo = await both('PUT', '/code/repos/drill-service', { branch: 'develop', web: 'https://git.example.com/{repo}/{branch}/{path}' }, 201);
  assert.deepEqual([repo.created, repo.repo.branch], [true, 'develop']);
  const again = ok(await manageOnly.call('PUT', '/code/repos/drill-service', { branch: 'main' }));
  assert.deepEqual([again.created, again.repo.branch, again.repo.web], [false, 'main', 'https://git.example.com/{repo}/{branch}/{path}'], '只改傳入的欄位');
  assert.equal((await manageOnly.call('PUT', '/code/repos/drill-service', { url: 'https://u:p@git.example.com/x' })).status, 400, '地址不能帶密碼');
  assert.equal(ok(await plain.call('GET', '/code/repos')).repos.find(r => r.name === 'drill-service').url, null);

  // 仍只限管理員：刪除已發布的文檔和附件、改其他規則參數
  denied(await manager.call('DELETE', `/docs/${next.id}`), '刪除已發布的文檔');
  denied(await manager.call('DELETE', `/files/${f.id}`), '刪除附件');
  denied(await manager.call('PUT', '/config', { highFrequencyRatio: 0.5 }), '改規則參數');
});

test('指定了審閱人的文檔：不在名單裡的授權金鑰不能退回、廢止或改名單', async t => {
  const { s, issue, manageOnly } = await setup(t);
  const boss = await issue({ name: '負責人', kind: 'human', role: 'owner' });
  const d = ok(await boss.call('POST', '/docs', { template: 'TPL-0001', title: '受限條目', folder: '庫存', summary: '只限名單。', body: BODY, ownerIds: [boss.id] }), 201);
  ok(await boss.call('POST', `/docs/${d.id}/submit`));
  denied(await manageOnly.call('POST', `/docs/${d.id}/reject`, { note: '不該成功' }), '不在名單');
  denied(await manageOnly.call('PATCH', `/docs/${d.id}`, { ownerIds: [manageOnly.id] }), '不能把自己加進名單');
  assert.equal(ok(await manageOnly.call('GET', '/docs?view=review')).some?.(x => x.id === d.id) ?? false, false, '不出現在它的待審列表');
  ok(await boss.call('PATCH', `/docs/${d.id}`, { ownerIds: [boss.id, manageOnly.id] }));
  ok(await manageOnly.call('POST', `/docs/${d.id}/reject`, { note: '在名單裡' }));
  assert.ok(s);
});
