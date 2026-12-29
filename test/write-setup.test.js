// 受控寫入的上線工具：scripts/write-policy.js（策略檔檢查、合併、片段）和 scripts/write-accept.js（止於預檢的聯合驗收）。
// 照 docs/api/action-write.md §10 的順序走一遍；全部用虛構資料、臨時目錄和本地的模擬 RPA。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, tmpDir } from './helpers.js';
import { mockWriteRpa, demoPolicy, WRITE_SCENE, READ_SCENE } from '../scripts/mock-write.js';
import { parsePolicy, sha256 } from '../src/store/write-policy.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const rpa = mockWriteRpa({ token: 'mock-token' });
const { m } = rpa;
const SCENE = { sceneId: WRITE_SCENE, revision: 1, contentHash: `hash-${WRITE_SCENE}-v1` };
let rpaServer, s, dir, live, pipelineId, key, keyId, draftId, posts0;

const run = (script, args, env = {}) => new Promise(resolve => execFile(process.execPath, [path.join(root, 'scripts', script), ...args], { env: { PATH: process.env.PATH, ...env } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout, err: stderr })));
const policyCli = (...args) => run('write-policy.js', args);
const accept = (...args) => run('write-accept.js', ['--base', s.base, '--policy', 'demo-temp-table', '--draft', draftId, ...args], { KB_KEY: key });
const asKey = (method, p, b) => s.call(method, p, b, { authorization: `Bearer ${key}` });
const code = r => r.body?.error?.code || r.status;
/** 需求書的用例：查詢由調用者在執行時提交。 */
const callerSql = () => ({ query: { ...demoPolicy(pipelineId).policies[0].query, callerSql: true } });
const writeBody = (patch = {}) => ({ name: '虛構：預檢', kind: '寫入', pipelineId, permission: 'contributor', rpa: SCENE, enabled: true, review: { controlledWrite: true, readOnly: false }, dryRun: true, ...patch });
const readonlyBody = (sceneId, patch = {}) => ({ name: '虛構：原取值草稿', kind: '取值', pipelineId, permission: 'consumer', rpa: { sceneId, revision: 1, contentHash: `hash-${sceneId}-v1`, inputs: sceneId === WRITE_SCENE ? { projectName: 'demo_project', targetTable: 'demo_result_900', lifecycle: 1, query: 'SELECT 1' } : { tableName: 'demo_source' } }, result: { shape: 'record', fields: [{ name: sceneId === WRITE_SCENE ? 'instanceId' : 'rows' }] }, ...patch });
const boot = extra => startServer({ dataDir: path.join(dir, 'data'), env: { RPA_TOKEN: 'mock-token', ...extra } });
const file = async (name, content) => { const f = path.join(dir, name); await fs.writeFile(f, typeof content === 'string' ? content : JSON.stringify(content), { mode: 0o640 }); return f; };

before(async () => {
  dir = await tmpDir();
  live = path.join(dir, 'write-policy.yaml');
  rpaServer = await new Promise(resolve => { const x = rpa.app.listen(0, '127.0.0.1', () => resolve(x)); });
  s = await boot();
  const p = await s.admin('POST', '/api/v1/pipelines', { name: '虛構 RPA', type: 'rpa', baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, headers: { authorization: 'Bearer ${env:RPA_TOKEN}' } });
  pipelineId = p.body.data.id;
  const k = await s.admin('POST', '/admin/api/keys', { name: '虛構項目金鑰', kind: 'agent', role: 'contributor', scopes: ['actions:register', 'docs:publish'] });
  ({ id: keyId, secret: key } = k.body.data);
  // 原取值草稿：策略還沒放時就建好的
  const body = readonlyBody(WRITE_SCENE, { enabled: false });
  const plan = await asKey('POST', '/api/v1/actions', { ...body, dryRun: true });
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  const saved = await asKey('POST', '/api/v1/actions', { ...body, version: plan.body.data.reviewVersion });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  draftId = saved.body.data.id;
  posts0 = m.posts;
});
after(async () => {
  await s.close();
  await new Promise(r => { rpaServer.close(r); rpaServer.closeAllConnections(); });
});

test('起點：沒有策略、沒有寫入權限時的兩個錯誤碼，和這時的漏洞', async () => {
  assert.equal(code(await asKey('POST', '/api/v1/actions', writeBody())), 'write_publish_required');
  assert.equal(code(await asKey('POST', '/api/v1/actions', writeBody({ enabled: false, review: undefined }))), 'write_policy_unavailable');
  // 沒有策略檔時，知識庫認不出這個場景會寫入：有註冊權限的金鑰可以把草稿啟用成只讀
  const r = await asKey('PUT', `/api/v1/actions/${draftId}`, readonlyBody(WRITE_SCENE, { enabled: true, review: { readOnly: true }, dryRun: true }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const a = await accept();
  assert.equal(a.code, 1);
  assert.match(a.out, /沒有設定策略檔/);
  assert.match(a.out, /沒有 actions:publish-write/);
  assert.match(a.out, /聯合預檢 \| – 未執行/);
});

test('第一步：只列寫入場景的策略檔堵上漏洞，寫入仍然關閉，只讀場景不受影響', async () => {
  const add = await file('scenes.yaml', `# 只列出，不批准\nversion: 1\nwriteScenes: [${WRITE_SCENE}, demo-drop-table]\npolicies: []\n`);
  assert.equal((await policyCli('merge', live, '--add', add)).code, 1, '示例值預設不接受');
  const plan = await policyCli('merge', live, '--add', add, '--demo');
  assert.equal(plan.code, 0, plan.err);
  assert.match(plan.out, /沒有改任何檔案/);
  await assert.rejects(fs.access(live));
  assert.equal((await policyCli('merge', live, '--add', add, '--demo', '--apply')).code, 0);
  assert.equal((await fs.stat(live)).mode & 0o777, 0o640);
  await s.close();
  s = await boot({ KNOWLEDGE_WRITE_POLICY_FILE: live });
  assert.equal(code(await asKey('PUT', `/api/v1/actions/${draftId}`, readonlyBody(WRITE_SCENE, { enabled: true, review: { readOnly: true }, dryRun: true }))), 'write_scene');
  assert.equal(code(await asKey('POST', '/api/v1/actions', writeBody({ enabled: false, review: undefined }))), 'write_scene_not_approved');
  assert.equal((await asKey('POST', '/api/v1/actions', readonlyBody(READ_SCENE, { enabled: true, review: { readOnly: true }, dryRun: true }))).status, 200);
});

test('第二步：合併批准的策略；原有內容和註解不變，原檔有備份，熱載入', async () => {
  const add = await file('approve.json', { ...demoPolicy(pipelineId, callerSql()), writeScenes: [] });
  const old = await fs.readFile(live, 'utf8');
  const r = await policyCli('merge', live, '--add', add, '--demo', '--apply');
  assert.equal(r.code, 0, r.err);
  const text = await fs.readFile(live, 'utf8');
  assert.match(text, /# 只列出，不批准/);
  const now = parsePolicy(text);
  assert.deepEqual(now.writeScenes, [WRITE_SCENE, 'demo-drop-table']);
  assert.deepEqual(now.entries.map(e => e.id), ['demo-temp-table']);
  const [backup] = (await fs.readdir(dir)).filter(f => f.startsWith('write-policy.yaml.bak-'));
  assert.equal(await fs.readFile(path.join(dir, backup), 'utf8'), old);
  const w = (await asKey('GET', '/api/v1/write-policy')).body.data;
  assert.equal(w.error, null);
  assert.equal(w.digest, sha256(text), '不用重啟');
  // 再合併一次沒有變化；同一個 id 內容不同、第二條策略，都不會動到原有的
  assert.match((await policyCli('merge', live, '--add', add, '--demo', '--apply')).out, /保持原樣/);
  const other = await file('other.json', { ...demoPolicy(pipelineId, { ...callerSql(), timeoutSec: 90 }), writeScenes: [] });
  const clash = await policyCli('merge', live, '--add', other, '--demo', '--apply');
  assert.equal(clash.code, 1);
  assert.match(clash.err, /不改原有的策略/);
  assert.equal(await fs.readFile(live, 'utf8'), text);
});

test('check：位置、檔案權限、摘要、示例值、佔位都查得出來', async () => {
  const digest = sha256(await fs.readFile(live, 'utf8'));
  const good = await policyCli('check', live, '--demo', '--data-dir', path.join(dir, 'data'), '--pin', digest);
  assert.equal(good.code, 0, good.out + good.err);
  assert.match(good.out, /在資料目錄和知識倉庫之外/);
  assert.ok(!good.out.includes('demo_project') && !good.out.includes('demo_result'), '不輸出專案名和表名');
  assert.match((await policyCli('check', live)).err, /還有佔位或示例值/);
  assert.match((await policyCli('check', live, '--demo', '--pin', 'a'.repeat(64))).out, /✗ 和 KNOWLEDGE_WRITE_POLICY_SHA256 不一致/);
  assert.match((await policyCli('check', live, '--demo', '--data-dir', dir)).out, /✗ 策略檔在資料目錄/);
  const loose = await file('loose.json', demoPolicy(pipelineId));
  await fs.chmod(loose, 0o666);
  assert.match((await policyCli('check', loose, '--demo')).out, /✗ 同組或其他帳號可以改/);
});

test('scenes：列出場景，按發布版本產生片段；沒填完的片段不能合併', async () => {
  const env = { KB_KEY: key };
  const list = await run('write-policy.js', ['scenes', '--base', s.base, '--pipeline', pipelineId], env);
  assert.equal(list.code, 0, list.err);
  assert.match(list.out, new RegExp(`\\[已批准\\] ${WRITE_SCENE}.*已登記：${draftId} 草稿`));
  assert.match(list.out, new RegExp(`其餘[\\s\\S]*${READ_SCENE}`));
  const one = await run('write-policy.js', ['scenes', '--base', s.base, '--pipeline', pipelineId, '--scene', WRITE_SCENE], env);
  assert.match(one.out, new RegExp(`contentHash: "hash-${WRITE_SCENE}-v1"`));
  const r = await policyCli('merge', live, '--add', await file('todo.yaml', one.out), '--demo', '--apply');
  assert.equal(r.code, 1);
  assert.match(r.err, /policies\.0\.target\.project/);
});

test('授權與驗收：只加發布權，預檢通過，什麼都沒寫', async () => {
  assert.match((await accept()).out, /沒有 actions:publish-write[\s\S]*HTTP 403 write_publish_required/);
  const patched = (await s.admin('PATCH', `/admin/api/keys/${keyId}`, { grant: ['actions:publish-write'] })).body.data;
  assert.deepEqual([...patched.scopes].sort(), ['actions:publish-write', 'actions:register', 'docs:publish']);
  const digest = sha256(await fs.readFile(live, 'utf8'));
  const r = await accept('--digest', digest);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /聯合預檢 \| ✓ HTTP 200/);
  assert.match(r.out, /新增 Action \| ✓ 0 /);
  assert.match(r.out, /原草稿 \| ✓ 沒有變（取值，未啟用）/);
  for (const secret of [key, WRITE_SCENE, 'demo_project', 'demo_result']) assert.ok(!r.out.includes(secret), `回執不能有 ${secret}`);
  assert.equal((await accept('--need-execute')).code, 1);
  assert.match((await accept('--digest', 'b'.repeat(64))).out, /✗ 和指定的 SHA-256 不一致/);
  assert.equal(m.posts, posts0, 'RPA 沒有收到任何運行');
  assert.equal(m.tables.size, 0);
});

test('驗收腳本送出前自己核對 dryRun：缺了、是字串、帶了 version 都不送', async () => {
  const count = async () => (await asKey('GET', '/api/v1/actions')).body.data.length;
  const n = await count();
  for (const patch of [{ dryRun: undefined }, { dryRun: 'true' }, { dryRun: false }, { version: 'x' }, { id: draftId }]) {
    const r = await accept('--body', await file('body.json', writeBody(patch)));
    assert.equal(r.code, 1);
    assert.match(r.err, /沒有送出請求/, JSON.stringify(patch));
  }
  assert.equal(await count(), n);
});

test('撤銷只收回新加的權限；回退到只列場景的策略，漏洞不會重新打開', async () => {
  const after = (await s.admin('PATCH', `/admin/api/keys/${keyId}`, { revoke: ['actions:publish-write', 'actions:execute-write'] })).body.data;
  assert.deepEqual([...after.scopes].sort(), ['actions:register', 'docs:publish']);
  const [backup] = (await fs.readdir(dir)).filter(f => f.startsWith('write-policy.yaml.bak-'));
  await fs.copyFile(path.join(dir, backup), live);
  await s.close(); // 重啟之後也一樣：不靠記憶體裡見過的場景
  s = await boot({ KNOWLEDGE_WRITE_POLICY_FILE: live });
  assert.equal(code(await asKey('PUT', `/api/v1/actions/${draftId}`, readonlyBody(WRITE_SCENE, { enabled: true, review: { readOnly: true }, dryRun: true }))), 'write_scene');
  assert.equal(code(await asKey('POST', '/api/v1/actions', writeBody())), 'write_publish_required');
});
