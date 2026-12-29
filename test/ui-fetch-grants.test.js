// 後台「API 金鑰」頁的取值授權（web/assets/fetch-grants.js）：清單、篩選、看差異、核對、保存、收回、重新確認、衝突提示。
import assert from 'node:assert/strict';
import { uiSuite } from './ui.js';

const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body.data; };
const f = {};
const suite = await uiSuite({
  async setup(s) {
    const add = async (p, body, method = 'POST') => ok(await s.admin(method, p, body));
    f.pipe = (await add('/api/v1/pipelines', { name: '虛構網關', type: 'mock', routes: [{ method: 'GET', path: '/v', status: 200, body: { status: '正常', owner: '示例小組' } }, { method: 'POST', path: '/q', status: 200, body: { n: 1 } }] })).id;
    const action = (name, extra) => add('/api/v1/actions', { name, kind: '取值', pipelineId: f.pipe, permission: 'contributor', request: { method: 'GET', path: '/v' }, result: { shape: 'record', primary: 'status', fields: [{ name: 'status', label: '狀態' }, { name: 'owner', label: '負責小組', private: true }] }, cacheSec: 0, ...extra });
    f.a = (await action('查場館狀態')).id;
    f.b = (await action('查展品數量', { request: { method: 'POST', path: '/q' }, result: { shape: 'value', fields: [{ name: 'n', label: '數量' }] } })).id;
    f.c = (await action('查公開狀態', { permission: 'consumer' })).id;
    f.d = (await action('查內部費用', { permission: 'owner' })).id;
  }
});
const { ui, open, server } = suite;
const newKey = async (name, extra = {}) => ok(await server().admin('POST', '/admin/api/keys', { name, kind: 'agent', role: 'consumer', ...extra }));
const catalog = async k => ok(await server().call('GET', '/api/v1/actions/catalog', undefined, { authorization: `Bearer ${k.secret}` })).map(a => a.id).sort();
const change = async (id, patch) => { const { data } = (await server().admin('GET', '/api/v1/actions')).body; return ok(await server().admin('PUT', `/api/v1/actions/${id}`, { ...data.find(a => a.id === id), ...patch })); };
const grant = (k, delta) => server().admin('PATCH', `/admin/api/keys/${k.id}`, { fetchActionGrants: { confirmReadOnly: true, ...delta } });
const row = (page, id) => page.locator(`.fg-row[data-id="${id}"]`);
const openGrants = async (page, name) => { await page.locator('tr', { hasText: name }).getByRole('button', { name: '取值授權' }).click(); await page.locator('.fg-row').first().waitFor(); };

ui('給消費者智能體單獨授權：看得到四種狀態和原因，核對後才能保存，保存後列出能用的範圍', async t => {
  const k = await newKey('甲智能體');
  await newKey('貢獻智能體', { role: 'contributor' });
  const p = await open(t, 'keys');
  const { page } = p;
  assert.equal(await page.locator('tr', { hasText: '貢獻智能體' }).getByRole('button', { name: '取值授權' }).count(), 0, '貢獻者用不到');
  await openGrants(page, '甲智能體');
  const states = Object.fromEntries(await page.locator('.fg-row').evaluateAll(l => l.map(x => [x.dataset.id, `${x.dataset.status}:${x.querySelector('[data-pick]').disabled}`])));
  assert.deepEqual(states, { [f.a]: 'available:false', [f.b]: 'available:false', [f.c]: 'role:true', [f.d]: 'blocked:true' });
  assert.match(await row(page, f.d).innerText(), /不可授權[\s\S]*只限負責人調用/);
  await page.fill('[name=fg-search]', '場館');
  assert.deepEqual(await page.locator('.fg-row').evaluateAll(l => l.map(x => x.dataset.id)), [f.a]);
  await page.fill('[name=fg-search]', f.b.toLowerCase());
  assert.deepEqual(await page.locator('.fg-row').evaluateAll(l => l.map(x => x.dataset.id)), [f.b]);
  await page.fill('[name=fg-search]', '');
  await row(page, f.a).locator('summary').click();
  assert.match(await row(page, f.a).innerText(), /GET \/v[\s\S]*負責小組（不交給語言模型）/);

  await page.click('#dialog-action');
  assert.equal(await p.dialogError(), '還沒有要保存的變更');
  await row(page, f.a).locator('[data-pick]').check();
  await row(page, f.b).locator('[data-pick]').check();
  assert.match(await page.locator('.fg-summary').innerText(), /增加\s*查場館狀態[\s\S]*查展品數量[\s\S]*用 POST 請求/);
  await page.click('#dialog-action');
  assert.match(await p.dialogError(), /請先核對這些查詢/);
  assert.deepEqual(p.sent('PATCH', `/admin/api/keys/${k.id}`), []);
  await page.check('[data-confirm]');
  const body = await p.submit('#dialog-action', 'PATCH', `/admin/api/keys/${k.id}`);
  assert.deepEqual([Object.keys(body), body.fetchActionGrants.grant.map(x => x.id), body.fetchActionGrants.confirmReadOnly, body.fetchActionGrants.revoke], [['fetchActionGrants'], [f.a, f.b], true, undefined]);
  await p.opened('取值授權已保存');
  assert.match(await p.dialog.innerText(), /現在能調用 3 個取值 Action[\s\S]*查公開狀態[\s\S]*角色已有/);
  assert.deepEqual(await catalog(k), [f.a, f.b, f.c].sort());
  assert.match(await page.locator('tr', { hasText: '甲智能體' }).first().innerText(), /取值授權 2/);
});

ui('只收回一個：不用核對，其他授權保留；變更記錄看得到', async t => {
  const k = await newKey('乙智能體');
  ok(await grant(k, { grant: [f.a, f.b] }));
  const p = await open(t, 'keys');
  await openGrants(p.page, '乙智能體');
  await row(p.page, f.a).locator('[data-pick]').uncheck();
  assert.equal(await p.page.locator('[data-confirm]').count(), 0);
  const body = await p.submit('#dialog-action', 'PATCH', `/admin/api/keys/${k.id}`);
  assert.deepEqual(body.fetchActionGrants.revoke, [f.a]);
  await p.opened('取值授權已保存');
  assert.deepEqual(await catalog(k), [f.b, f.c].sort());
  await p.goto('keys');
  await openGrants(p.page, '乙智能體');
  await p.page.click('#dialog-secondary');
  await p.opened('取值授權的變更記錄');
  assert.deepEqual(await p.dialog.locator('tbody tr td:nth-child(2)').allInnerTexts(), ['收回', '授權', '授權']);
});

ui('Action 改了以後：列表提示要重新確認，重新授權後恢復', async t => {
  const k = await newKey('丙智能體');
  const added = ok(await server().admin('POST', '/api/v1/actions', { name: '查臨展狀態', kind: '取值', pipelineId: f.pipe, permission: 'contributor', request: { method: 'GET', path: '/v' }, result: { shape: 'record', fields: [{ name: 'status' }] }, cacheSec: 0 }));
  ok(await grant(k, { grant: [added.id] }));
  await change(added.id, { result: { shape: 'record', fields: [{ name: 'status' }, { name: 'owner' }] } });
  const p = await open(t, 'keys');
  const { page } = p;
  assert.match(await page.locator('tr', { hasText: '丙智能體' }).innerText(), /1 個要重新確認/);
  await openGrants(page, '丙智能體');
  assert.match(await row(page, added.id).innerText(), /要重新確認[\s\S]*現在不能調用/);
  await page.check(`[data-redo="${added.id}"]`);
  await page.check('[data-confirm]');
  await p.submit('#dialog-action', 'PATCH', `/admin/api/keys/${k.id}`);
  await p.opened('取值授權已保存');
  assert.deepEqual(await catalog(k), [added.id, f.c].sort());
});

ui('保存前被別人改過：不蓋掉，換成目前的清單，保留還適用的勾選並要求重新核對', async t => {
  const k = await newKey('丁智能體');
  const p = await open(t, 'keys');
  const { page } = p;
  await openGrants(page, '丁智能體');
  await row(page, f.a).locator('[data-pick]').check();
  await page.check('[data-confirm]');
  ok(await grant(k, { grant: [f.b] }));
  await page.click('#dialog-action');
  assert.match(await p.dialogError(), /剛剛被改過/);
  assert.equal(await row(page, f.b).getAttribute('data-status'), 'granted');
  assert.equal(await row(page, f.a).locator('[data-pick]').isChecked(), true);
  assert.equal(await page.locator('[data-confirm]').isChecked(), false);
  await page.check('[data-confirm]');
  await p.submit('#dialog-action', 'PATCH', `/admin/api/keys/${k.id}`);
  await p.opened('取值授權已保存');
  assert.deepEqual(await catalog(k), [f.a, f.b, f.c].sort());
});

ui('發放新金鑰：預設沒有單獨授權；選了就一起授予；換成貢獻者時不送', async t => {
  const p = await open(t, 'keys');
  const { page } = p;
  const issue = async (name, role, pick) => {
    await page.click('#add-key');
    await page.fill('#dialog-content [name=name]', name);
    await page.selectOption('#dialog-content [name=role]', 'consumer');
    if (pick) {
      await page.locator('#fetch-grant-row > summary').click();
      await row(page, f.a).locator('[data-pick]').check();
      await page.check('[data-confirm]');
    }
    await page.selectOption('#dialog-content [name=role]', role);
    assert.equal(await page.locator('#fetch-grant-row').isVisible(), role === 'consumer');
    const body = await p.submit('#dialog-action', 'POST', '/admin/api/keys');
    await p.opened('金鑰已發放');
    const secret = await page.locator('#new-secret').innerText();
    await page.keyboard.press('Escape');
    return { body, secret };
  };
  const plain = await issue('戊', 'consumer', false);
  assert.equal('fetchActionGrants' in plain.body, false);
  assert.deepEqual(await catalog(plain), [f.c]);
  const chosen = await issue('己', 'consumer', true);
  assert.deepEqual(chosen.body.fetchActionGrants.grant.map(x => x.id), [f.a]);
  assert.deepEqual(await catalog(chosen), [f.a, f.c].sort());
  const contributor = await issue('庚', 'contributor', true);
  assert.equal('fetchActionGrants' in contributor.body, false);
});

ui('執行記錄標出靠單獨授權的調用；權限收回後，人員消費者的列表和詳情不出錯', async t => {
  const k = await newKey('辛智能體');
  ok(await grant(k, { grant: [f.a] }));
  const r = ok(await server().call('POST', `/api/v1/actions/${f.a}/invoke`, {}, { authorization: `Bearer ${k.secret}` }));
  const p = await open(t, 'executions');
  await p.page.click(`[data-op=showExecution][data-id="${r.executionId}"]`);
  await p.opened();
  assert.match(await p.dialog.innerText(), /辛智能體[\s\S]*單獨授權/);

  const reader = ok(await server().admin('POST', '/admin/api/keys', { name: '讀者', kind: 'human', role: 'consumer' }));
  ok(await server().call('POST', `/api/v1/actions/${f.c}/invoke`, {}, { authorization: `Bearer ${reader.secret}` }));
  await change(f.c, { permission: 'contributor' });
  try {
    const context = await suite.login({ apiKey: reader.secret });
    const q = await open(t, 'executions', { context });
    assert.match(await q.page.locator('#content').innerText(), /權限已收回，不再顯示內容/);
    t.after(() => context.close());
  } finally { await change(f.c, { permission: 'consumer' }); }
});
