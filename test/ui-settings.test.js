// 後台「設定」和 API 金鑰頁的表單，用真實瀏覽器連真實服務走一遍：修改 → 保存 → 重新載入核對。共用部分在 test/ui.js。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { uiSuite, PASSWORD } from './ui.js';
import { tmpDir } from './helpers.js';

const dataDir = await tmpDir();
const chats = [];
const llm = async (url, init) => {
  const body = JSON.parse(init.body);
  chats.push({ url, body, key: init.headers.authorization || init.headers.Authorization });
  return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: '{"ok": true}' }, finish_reason: 'stop' }], usage: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const { ui, open, login, ...u } = await uiSuite({ start: { dataDir, fetchImpl: (url, init) => (String(url).startsWith('https://llm.example.com/') ? llm(String(url), init) : fetch(url, init)) }, setup: async s => { await s.admin('POST', '/admin/api/seed'); } });
const settings = async () => (await u.server().admin('GET', '/admin/api/settings')).body.data;
const keys = async () => (await u.server().admin('GET', '/admin/api/keys')).body.data;

ui('自然語言：每個欄位都存下來，Temperature 設為 0、不交給模型也不變；再保存一次不會蓋掉 Key；測試用的是剛存的', async t => {
  const p = await open(t, 'llm');
  const F = '#llm-form';
  const values = { apiKey: 'sk-or-測試-1234567890', model: 'openai/gpt-test', baseUrl: 'https://llm.example.com/api/v1', temperature: '0', timeoutMs: '45000', appTitle: '測試應用' };
  await p.fill(values, F);
  await p.page.selectOption(`${F} [name=shareRealtime]`, 'false');
  await p.submit(`${F} [type=submit]`, 'PUT', '/admin/api/settings/llm');
  await p.goto();
  for (const [k, v] of Object.entries(values)) if (k !== 'apiKey') assert.equal(await p.value(k, F), v, k);
  assert.equal(await p.value('shareRealtime', F), 'false');
  const masked = await p.value('apiKey', F);
  assert.ok(masked && !masked.includes('測試'), 'Key 不回顯原文');
  await p.fill({ appTitle: '改過的應用' }, F);
  await p.submit(`${F} [type=submit]`, 'PUT', '/admin/api/settings/llm');
  await p.settle();
  await p.submit('#llm-test', 'POST', '/admin/api/settings/llm/test');
  const last = chats.at(-1);
  assert.equal(last.body.model, 'openai/gpt-test');
  assert.equal(last.key, `Bearer ${values.apiKey}`);
  assert.equal(last.body.temperature, 0);
  const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
  assert.equal(saved.llm.shareRealtime, false, '以真假值保存，不是文字「false」');
});

ui('規則參數：領域、比例、間隔 0、對外地址、代碼倉庫、有效期都存下來；寫錯時說明原因、已填的還在', async t => {
  const p = await open(t, 'rules');
  const F = '#rules-form';
  const domains = await p.value('domains', F);
  const values = { domains: `${domains}\nTST 測試領域`, highFrequencyRatio: '0.15', validationIntervalHours: '0', publicBaseUrl: 'https://kb.example.com', codeRepos: 'order-service system=S-ORD-0001 branch=main web=https://git.example.com/order/{branch}/{path}', codeWeb: 'https://git.example.com/{repo}/{branch}/{path}', 'assertion.定義': '111', 'binding.數字': '22' };
  await p.fill({ ...values, codeRepos: 'order-service 沒有等號' }, F);
  await p.page.click(`${F} [type=submit]`);
  await p.page.waitForFunction(() => /鍵=值/.test(document.querySelector('#toast').textContent));
  assert.equal(await p.value('highFrequencyRatio', F), '0.15');
  await p.fill(values, F);
  await p.submit(`${F} [type=submit]`, 'PUT', '/admin/api/settings/server');
  await p.goto();
  for (const [k, v] of Object.entries(values)) assert.equal(await p.value(k, F), v, k);
  await p.goto('subjects');
  await p.page.click('#add-subject');
  await p.opened();
  assert.ok((await p.page.locator('#dialog-content [name=domain] option').evaluateAll(l => l.map(o => o.value))).includes('TST'));
});

ui('帳號：負責人名字和快捷鍵設定存下來，新增主體時帶出；換介面語言', async t => {
  const p = await open(t, 'account');
  await p.fill({ ownerName: '王小明' }, '#prefs-form');
  await p.page.uncheck('#prefs-form [name=singleKeys]');
  await p.submit('#prefs-form [type=submit]', 'PUT', '/admin/api/prefs');
  await p.goto();
  assert.equal(await p.value('ownerName', '#prefs-form'), '王小明');
  assert.equal(await p.page.isChecked('#prefs-form [name=singleKeys]'), false);
  await p.goto('subjects');
  await p.page.keyboard.press('n');
  assert.equal(await p.page.isVisible('#dialog'), false, '關掉單鍵快捷鍵後按 n 不動');
  await p.page.click('#add-subject');
  await p.opened();
  assert.equal(await p.value('owner'), '王小明');
  await p.goto('account');
  await p.page.selectOption('#account-lang', 'en');
  await p.page.locator('#logout', { hasText: 'Log out' }).or(p.page.locator('#logout', { hasText: 'Sign out' })).waitFor();
});

ui('API 金鑰：發放時選的權限都在，四種附加權限分別修改互不影響，停用後不能用，刪除', async t => {
  const p = await open(t, 'keys');
  await p.page.click('#add-key');
  await p.opened();
  await p.page.click('#dialog-action');
  assert.ok(await p.dialogError());
  await p.fill({ name: '測試智能體' });
  await p.page.check('#dialog-content [data-scope="assertions:confirm"]');
  await p.page.check('#dialog-content [data-scope="docs:publish"]');
  await p.submit('#dialog-action', 'POST', '/admin/api/keys');
  const secret = await p.page.textContent('#new-secret');
  await p.page.click('#dialog-close');
  const mine = async () => (await keys()).find(k => k.name === '測試智能體');
  const id = (await mine()).id;
  const call = () => u.server().call('GET', '/api/v1/subjects?limit=1', undefined, { authorization: `Bearer ${secret}` });
  assert.equal((await call()).status, 200);
  assert.deepEqual((await mine()).scopes.sort(), ['assertions:confirm', 'docs:publish']);
  const change = async (button, on, off) => {
    await p.goto();
    await p.page.click(`${button}[data-id="${id}"]`);
    await p.opened();
    for (const s of on) await p.page.check(`#dialog-content [data-scope="${s}"]`);
    for (const s of off) await p.page.uncheck(`#dialog-content [data-scope="${s}"]`);
    await p.confirm('PATCH', `/admin/api/keys/${id}`);
  };
  await change('.scope-key', ['relations:confirm', 'bindings:confirm'], ['assertions:confirm']);
  await change('.publish-key', ['docs:manage'], []);
  await change('.register-key', ['actions:register'], []);
  await change('.qa-key', ['qa:read'], []);
  assert.deepEqual((await mine()).scopes.sort(), ['actions:register', 'bindings:confirm', 'docs:manage', 'docs:publish', 'qa:read', 'relations:confirm']);
  await p.goto();
  await p.submit(`.toggle-key[data-id="${id}"]`, 'PATCH', `/admin/api/keys/${id}`);
  assert.equal((await call()).status, 401);
  await p.goto();
  await p.submit(`.toggle-key[data-id="${id}"]`, 'PATCH', `/admin/api/keys/${id}`);
  assert.equal((await call()).status, 200);
  await p.goto();
  await p.page.click(`.del-key[data-id="${id}"]`);
  await p.opened();
  await p.confirm('DELETE', `/admin/api/keys/${id}`);
  assert.equal(await mine(), undefined);
});

ui('負責人用人員金鑰登入：沒有「設定」和「API 金鑰」，能編輯主體，新增時負責人預填自己；頭像裡登出', async t => {
  const owner = await u.server().keyFor('human', 'owner', '負責人乙');
  const context = await login(null);
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${u.server().base}/`);
  await page.fill('#login-form [name=secret]', owner.secret);
  await page.click('#login-form button[type=submit]');
  await page.waitForSelector('.stat');
  const p = await open(t, 'playground', { context });
  for (const h of ['repo', 'keys']) assert.equal(await p.page.locator(`#topnav a[href="#${h}"], #sidenav a[href="#${h}"]`).count(), 0, h);
  await p.goto('subject/S-WMS-0003');
  await p.page.click('#page-actions details.menu summary >> nth=0');
  await p.page.click('#edit-subject');
  await p.opened();
  await p.fill({ definition: '負責人改的定義' });
  await p.confirm('PATCH', '/api/v1/subjects/S-WMS-0003');
  await p.goto('subjects');
  await p.page.click('#add-subject');
  await p.opened();
  assert.equal(await p.value('owner'), '負責人乙');
  await p.page.click('#dialog-close');
  await p.page.click('#avatar');
  await p.opened();
  await p.page.click('#dialog-action');
  await p.page.locator('#login').waitFor();
});

ui('知識倉庫：連不上時說明原因、已填的還在；測試連接後切換，分支、提交者、間隔、自動推送都存下來；立即同步', async t => {
  const remote = path.join(await tmpDir('kb-remote-'), 'knowledge.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const p = await open(t, 'repo');
  const F = '#git-form';
  await p.fill({ url: '/不存在的/倉庫.git', branch: 'kb', authorName: '知識庫機器人' }, F);
  await p.page.click('#git-test');
  await p.page.waitForFunction(() => /無法連接/.test(document.querySelector('#toast').textContent));
  assert.equal(await p.value('authorName', F), '知識庫機器人');
  const values = { url: remote, branch: 'kb', subdir: 'kb-data', username: 'x-token', authorName: '知識庫機器人', authorEmail: 'bot@example.com', pullIntervalSec: '120' };
  await p.fill(values, F);
  await p.page.uncheck(`${F} [name=autoPush]`);
  await p.submit('#git-test', 'POST', '/admin/api/settings/git/test');
  await p.submit(`${F} [type=submit]`, 'PUT', '/admin/api/settings/git');
  await p.goto();
  for (const [k, v] of Object.entries(values)) assert.equal(await p.value(k, F), v, k);
  assert.equal(await p.page.isChecked(`${F} [name=autoPush]`), false);
  assert.equal((await settings()).git.branch, 'kb');
  await p.submit('#git-sync', 'POST', '/admin/api/sync');
  await p.goto();
  await p.submit('#seed', 'POST', '/admin/api/seed');
  await p.page.waitForURL(/#subject\/S-INV-0012$/);
});

// 沒有用環境變數給密碼時，後台可以改密碼
const own = await uiSuite({ start: { env: { ADMIN_PASSWORD: '' } }, setup: async () => {}, password: async s => (await fs.readFile(path.join(s.dataDir, 'initial-admin-password.txt'), 'utf8')).trim() });
own.ui('改管理員密碼：太短不送出，改好後舊密碼不能登入、新密碼可以', async t => {
  const p = await own.open(t, 'account');
  await p.page.fill('#pw-form [name=password]', 'short');
  await p.page.click('#pw-form [type=submit]');
  assert.equal(p.sent('PUT', '/admin/api/password').length, 0);
  await p.page.fill('#pw-form [name=password]', 'new-admin-pass');
  await p.submit('#pw-form [type=submit]', 'PUT', '/admin/api/password');
  await assert.rejects(own.login({ password: PASSWORD }));
  await (await own.login({ password: 'new-admin-pass' })).close();
});
