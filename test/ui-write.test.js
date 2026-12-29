// 受控寫入的後台介面（web/assets/write.js）：場景目錄登記、預檢與發布、執行時重新輸入表名、執行記錄、授予寫入權限。
// 全部用虛構資料和本地的模擬 RPA，不連任何真實服務。
import { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpDir } from './helpers.js';
import { uiSuite } from './ui.js';
import { mockWriteRpa, demoPolicy, WRITE_SCENE, READ_SCENE, TEMPLATE_SQL } from '../scripts/mock-write.js';

const rpa = mockWriteRpa({ token: 'mock-secret-token' });
const { m } = rpa;
const rpaServer = await new Promise(resolve => { const x = rpa.app.listen(0, '127.0.0.1', () => resolve(x)); });
const policyFile = path.join(await tmpDir(), 'write-policy.json');
let pipelineId;

const suite = await uiSuite({
  start: { env: { RPA_TOKEN: 'mock-secret-token', KNOWLEDGE_WRITE_POLICY_FILE: policyFile }, executions: { tickMs: 20, minPollMs: 10, backoffMs: 20 } },
  async setup(s) {
    const p = await s.admin('POST', '/api/v1/pipelines', { name: '虛構 RPA', type: 'rpa', baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, headers: { authorization: 'Bearer ${env:RPA_TOKEN}' }, rpa: { pollIntervalMs: 10, maxPollIntervalMs: 20 } });
    pipelineId = p.body.data.id;
    await fs.writeFile(policyFile, JSON.stringify(demoPolicy(pipelineId)));
  }
});
const { ui, open, server } = suite;
after(() => { rpaServer.close(); rpaServer.closeAllConnections(); });

const dialog = page => page.locator('#dialog-content');
const fill = (page, name, value) => dialog(page).locator(`[name="${name}"]`).fill(value);
const primary = (page, name) => page.locator('#dialog').getByRole('button', { name, exact: true });

/** 用 API 建一個已發布的寫入 Action。 */
async function publish(name) {
  const body = {
    name, kind: '寫入', pipelineId, rpa: { sceneId: WRITE_SCENE, revision: 1, contentHash: `hash-${WRITE_SCENE}-v1` },
    inputs: [{ name: 'ds', label: '分區日期', pattern: '^20[0-9]{6}$', example: '20260101' }], write: { sql: TEMPLATE_SQL },
    enabled: true, review: { controlledWrite: true, readOnly: false }
  };
  const plan = await server().admin('POST', '/api/v1/actions', { ...body, dryRun: true });
  const r = await server().admin('POST', '/api/v1/actions', { ...body, version: plan.body.data.reviewVersion });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data.id;
}

ui('場景目錄：寫入場景有標記，只給「新建寫入 Action」；沒有獲批准的不能登記；只讀場景照舊', async t => {
  const p = await open(t, `scenes/${pipelineId}`);
  const { page } = p;
  const row = id => page.locator(`tr[data-scene="${id}"]`);
  await row(WRITE_SCENE).getByRole('button', { name: '新建寫入 Action' }).waitFor();
  assert.match(await row(WRITE_SCENE).innerText(), /寫入場景/);
  assert.match(await row('demo-drop-table').innerText(), /寫入場景[\s\S]*沒有獲批准，不能登記/);
  assert.equal(await row('demo-drop-table').getByRole('button', { name: /新建/ }).count(), 0);
  assert.equal(await row(READ_SCENE).getByRole('button', { name: '新建 Action', exact: true }).count(), 1);
  await row(WRITE_SCENE).getByRole('button', { name: '詳情' }).click();
  await primary(page, '新建寫入 Action').waitFor();
  assert.equal(await primary(page, '新建取值 Action').count(), 0, '不能從詳情登記成只讀');
  assert.match(await dialog(page).innerText(), /只能登記成寫入 Action/);
});

ui('登記、預檢、返回修改、發布：預檢不保存；發布帶上預檢返回的版本和獨立的寫入確認', async t => {
  const p = await open(t, `scenes/${pipelineId}`);
  const { page } = p;
  await page.locator(`tr[data-scene="${WRITE_SCENE}"]`).getByRole('button', { name: '新建寫入 Action' }).click();
  await dialog(page).locator('[name=sql]').waitFor();
  assert.match(await dialog(page).innerText(), /demo_project[\s\S]*\^demo_result_\[0-9\]\{3\}\$[\s\S]*7 天[\s\S]*demo_source/, '策略範圍顯示在表單裡');
  await fill(page, 'name', '虛構：建結果表');
  await fill(page, 'sql', 'DROP TABLE demo_source');
  await primary(page, '預檢').click();
  await dialog(page).locator('.dialog-error, .notice.warn, .error').filter({ hasText: /SELECT/ }).first().waitFor();
  assert.equal((await server().admin('GET', '/api/v1/actions')).body.data.filter(a => a.kind === '寫入').length, 0);
  await fill(page, 'sql', TEMPLATE_SQL);
  await fill(page, 'label:ds', '分區日期');
  await fill(page, 'pattern:ds', '^20[0-9]{6}$');
  await fill(page, 'example:ds', '20260101');
  await primary(page, '預檢').click();
  await primary(page, '確認受控寫入並發布').waitFor();
  assert.equal((await server().admin('GET', '/api/v1/actions')).body.data.filter(a => a.kind === '寫入').length, 0, '預檢不保存');
  await primary(page, '返回修改').click();
  await dialog(page).locator('[name=sql]').waitFor();
  assert.equal(await dialog(page).locator('[name=sql]').inputValue(), TEMPLATE_SQL, '返回後內容還在');
  assert.equal(await dialog(page).locator('[name="pattern:ds"]').inputValue(), '^20[0-9]{6}$');
  await primary(page, '預檢').click();
  await primary(page, '確認受控寫入並發布').click();
  await page.locator('#toast').filter({ hasText: '已發布' }).waitFor();
  const posts = p.sent('POST', '/api/v1/actions');
  const last = posts.at(-1).body;
  assert.deepEqual([last.review, last.enabled, typeof last.version], [{ controlledWrite: true, readOnly: false }, true, 'string']);
  assert.ok(posts.slice(0, -1).every(x => x.body.dryRun === true));
  const saved = (await server().admin('GET', '/api/v1/actions')).body.data.find(a => a.kind === '寫入');
  assert.equal(saved.review.controlledWrite, true);
  assert.equal(m.posts, 0, '登記和發布都不派發');
});

ui('執行：表名要重新輸入；完成後顯示任務實例 ID；同一張表不能再提交', async t => {
  const id = await publish('虛構：執行測試');
  const p = await open(t, 'actions');
  const { page } = p;
  const openRun = async () => {
    await page.locator(`[data-detail="${id}"]`).first().click();
    await dialog(page).getByRole('button', { name: '執行寫入' }).click();
    await dialog(page).locator('[name=confirmWrite]').waitFor();
  };
  await page.locator(`tr:has([data-detail="${id}"])`).filter({ hasText: '最新' }).waitFor();
  await openRun();
  assert.match(await dialog(page).innerText(), /真的建一張新表/);
  await fill(page, 'tableName', 'demo_result_001');
  await fill(page, 'p:ds', '20260101');
  await primary(page, '預覽（不執行）').click();
  await dialog(page).locator('#write-preview').filter({ hasText: 'demo_project.demo_result_001' }).waitFor();
  await fill(page, 'confirmWrite', 'demo_result_002');
  await primary(page, '執行寫入').click();
  await dialog(page).getByText(/confirmWrite/).first().waitFor();
  assert.equal(m.posts, 0, '表名對不上不派發');
  await fill(page, 'confirmWrite', 'demo_result_001');
  await primary(page, '執行寫入').click();
  await dialog(page).locator('#write-instance').filter({ hasText: 'demo-instance-' }).waitFor();
  assert.match(await dialog(page).innerText(), /demo_project\.demo_result_001[\s\S]*最終狀態/);
  assert.equal(m.posts, 1);
  await p.goto('actions');
  await openRun();
  assert.deepEqual([await dialog(page).locator('[name=tableName]').inputValue(), await dialog(page).locator('[name=confirmWrite]').inputValue()], ['', ''], '每次打開都要重新輸入');
  for (const n of ['tableName', 'confirmWrite']) await fill(page, n, 'demo_result_001');
  await fill(page, 'p:ds', '20260101');
  await primary(page, '執行寫入').click();
  await dialog(page).getByText(/不能重複提交/).first().waitFor();
  assert.equal(m.posts, 1);
});

ui('提交結果不明：執行記錄標出來，不自動重送；人工核對後找回原來的運行', async t => {
  const id = await publish('虛構：斷線測試');
  m.posts = 0;
  m.onPost = async () => 'drop';
  const r = await server().admin('POST', `/api/v1/actions/${id}/execute`, { inputs: { tableName: 'demo_result_010', ds: '20260101' }, confirmWrite: 'demo_result_010' });
  const exec = r.body.data.executionId;
  await server().srv.ctx.writes.waitFor(exec, 5000);
  m.onPost = null;
  const p = await open(t, 'executions');
  const { page } = p;
  await page.locator('#f-kind').selectOption('write');
  await page.locator('#f-state').selectOption('unconfirmed');
  const row = page.locator(`tr:has([data-id="${exec}"])`);
  await row.filter({ hasText: '提交結果不明' }).waitFor();
  assert.equal(m.posts, 1);
  await row.getByRole('button', { name: '核對' }).click();
  await fill(page, 'confirmWrite', 'demo_result_010');
  await primary(page, '向 RPA 核對').click();
  await dialog(page).locator('#write-instance').filter({ hasText: 'demo-instance-' }).waitFor();
  assert.equal(m.runs.size, [...m.runs.values()].filter(x => x.finished).length);
  assert.equal([...m.runs.values()].filter(x => x.inputs.targetTable === 'demo_result_010').length, 1, '只有一次運行');
});

ui('金鑰頁：寫入發布和寫入執行分開授予，只傳有變的一項，其他附加權限保留', async t => {
  const k = (await server().admin('POST', '/admin/api/keys', { name: '虛構寫入智能體', kind: 'agent', role: 'contributor', scopes: ['actions:register', 'docs:publish'] })).body.data;
  const p = await open(t, 'keys');
  const { page } = p;
  const btn = page.locator(`.write-key[data-id="${k.id}"]`);
  await btn.click();
  await dialog(page).locator('[data-scope="actions:execute-write"]').check();
  const body = await p.submit(primary(page, '保存'), 'PATCH', `/admin/api/keys/${k.id}`);
  assert.deepEqual(body, { grant: ['actions:execute-write'] });
  await page.locator(`tr:has(.write-key[data-id="${k.id}"])`).filter({ hasText: 'actions:execute-write' }).waitFor();
  const now = (await server().admin('GET', '/admin/api/keys')).body.data.find(x => x.id === k.id);
  assert.deepEqual([...now.scopes].sort(), ['actions:execute-write', 'actions:register', 'docs:publish']);
});

ui('負責人沒有寫入權限時：只能存草稿，看不到執行；試跑草稿的說明寫明會建表', async t => {
  const id = await publish('虛構：權限測試');
  const issue = async scopes => (await server().admin('POST', '/admin/api/keys', { name: '虛構負責人', kind: 'human', role: 'owner', scopes })).body.data.secret;
  const plain = await suite.login({ apiKey: await issue([]) });
  t.after(() => plain.close());
  const p = await open(t, 'actions', { context: plain });
  await p.page.locator(`tr:has([data-detail="${id}"])`).filter({ hasText: '最新' }).waitFor();
  await p.page.locator(`[data-detail="${id}"]`).first().click();
  await dialog(p.page).getByRole('button', { name: '修改' }).waitFor();
  assert.equal(await dialog(p.page).getByRole('button', { name: '執行寫入' }).count(), 0);
  await p.goto(`scenes/${pipelineId}`);
  await p.page.locator(`tr[data-scene="${WRITE_SCENE}"]`).getByRole('button', { name: '新建寫入 Action' }).click();
  await fill(p.page, 'name', '虛構：草稿');
  await fill(p.page, 'sql', TEMPLATE_SQL);
  await fill(p.page, 'pattern:ds', '^20[0-9]{6}$');
  assert.equal(await primary(p.page, '預檢').count(), 0);
  await primary(p.page, '存為草稿').click();
  await p.page.locator('#toast').filter({ hasText: '已存為草稿' }).waitFor();
  const draft = (await server().admin('GET', '/api/v1/actions')).body.data.find(a => a.name === '虛構：草稿');
  assert.equal(draft.enabled, false);

  const admin = await open(t, 'actions?state=write');
  await admin.page.locator(`[data-detail="${draft.id}"]`).first().click();
  await dialog(admin.page).getByRole('button', { name: '試跑（會建表）' }).click();
  await dialog(admin.page).getByText(/試跑不是模擬/).waitFor();
});
