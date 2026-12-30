// 後台：對象、陣列和長文字入參（web/assets/fetch.js、structured.js、input-contract.js）。定義、換型別、保存、重開、
// 預覽（先遮蔽）、試取值、調用、問答補參數、執行記錄。資料全部是合成的，模擬場景在 scripts/mock-catalog.js，不連任何真實服務。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { uiSuite } from './ui.js';
import { mockRpaApp } from '../scripts/mock-rpa.js';
import { catalogScene, pagedAction, PAGE_CURSOR, CATALOG_SCENE, CATALOG_OPERATION } from '../scripts/mock-catalog.js';
import { parseInput, parseValue, contractProblem, contractNotes, inputText, readable } from '../web/assets/structured.js';
import { needInputsPayload, needInputsHtml, previewHtml } from '../web/assets/fetch.js';

const rpa = mockRpaApp([catalogScene()], { token: 'demo-key', runMs: 10 });
const rpaServer = await new Promise(resolve => { const x = rpa.app.listen(0, '127.0.0.1', () => resolve(x)); });
after(() => { rpaServer.close(); rpaServer.closeAllConnections(); });
let pipe;
let paged;
const { ui, open, server } = await uiSuite({
  start: { env: { RPA_TOKEN: 'demo-key' }, executions: { tickMs: 10, minPollMs: 0, backoffMs: 5 } },
  async setup(s) {
    const r = await s.admin('POST', '/api/v1/pipelines', { name: '示例目錄', type: 'rpa', baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, headers: { Authorization: 'Bearer ${env:RPA_TOKEN}' }, rpa: { pollIntervalMs: 5, maxPollIntervalMs: 10, operationInputs: { [CATALOG_SCENE]: CATALOG_OPERATION } } });
    pipe = r.body.data.id;
    const a = await s.admin('POST', '/api/v1/actions', pagedAction(pipe, { objectKinds: [] }));
    assert.equal(a.status, 201, JSON.stringify(a.body));
    paged = a.body.data.id;
    const objectId = (await s.admin('POST', '/api/v1/objects', { name: '目錄接口', category: '數字', kind: '接口', locator: 'demo.catalog.ReadService', actionIds: [paged] })).body.data.id;
    const subject = (await s.admin('POST', '/api/v1/subjects', { name: '示例目錄', type: '業務對象', domain: 'PLN', definition: '虛構的編碼目錄', owner: '示例組' })).body.data.id;
    assert.equal((await s.admin('POST', `/api/v1/subjects/${subject}/bindings`, { objectId, note: '目錄接口' })).status, 201);
  }
});
const QUERY = { code: 'D001', options: { limit: 0, active: false, note: null, labels: ['A', 'A'] }, pad: 'x'.repeat(300) };
const contract = () => pagedAction('PIPE-0001');
const def = name => contract().inputs.find(d => d.name === name);
const dialog = page => page.locator('#dialog-content');
const box = (page, name) => dialog(page).locator(`[name="${name}"]`);
const trial = (page, name) => dialog(page).locator(`[data-trial="${name}"]`);
const button = (page, name) => page.locator('#dialog').getByRole('button', { name, exact: true });
const actionOf = async id => (await server().admin('GET', '/api/v1/actions')).body.data.find(a => a.id === id);
const runs = () => [...rpa.state.runs.values()];
const lastArgs = () => runs().at(-1).input.args;
async function edit({ page, goto }, id) {
  await goto('actions');
  await page.locator(`button.text-btn[data-detail="${id}"]`).click();
  await dialog(page).locator('[data-detail-edit]').click();
  await box(page, 'in:args').waitFor();
}

test('參數框的文字 → 要送出的值：JSON 保留型別、順序、重複和 null；長文字一個字都不改；錯誤帶欄位路徑', () => {
  assert.deepEqual(parseInput(def('query'), JSON.stringify(QUERY)), QUERY);
  assert.deepEqual(parseInput(def('ids'), ' [1, 1, 2] '), [1, 1, 2]);
  assert.equal(parseInput(def('ids'), '  '), undefined, '留空是沒有給');
  assert.equal(parseInput(def('cursor'), PAGE_CURSOR), PAGE_CURSOR);
  assert.equal(parseInput(def('cursor'), '', true), null);
  assert.equal(parseInput({ name: 'sku', type: 'string' }, ' A '), ' A ', '舊的入參照舊送文字');
  assert.throws(() => parseInput(def('cursor'), ` ${PAGE_CURSOR}`), /cursor：格式不符/, '不去空白');
  assert.throws(() => parseInput(def('cursor'), 'a'.repeat(1025)), /cursor：長度 1025，上限 1024/);
  assert.throws(() => parseInput(def('ids'), JSON.stringify(Array(101).fill(1))), /ids：有 101 項，上限 100/);
  assert.throws(() => parseInput(def('ids'), '[1, "2"]'), /ids\[1\]：要的是 integer，得到的是 string/);
  assert.throws(() => parseInput(def('ids'), '[9007199254740993]'), /ids\[0\]：數字太大/);
  assert.throws(() => parseInput(def('query'), JSON.stringify({ ...QUERY, options: { ...QUERY.options, more: 1 } })), /query\.options\.more：沒有宣告這個欄位/);
  assert.throws(() => parseInput(def('query'), '{"code":'), /^Error: query：JSON 格式錯誤/);
  assert.throws(() => parseValue('[{"a": 1,}]', 'inputs.q.schema'), /inputs\.q\.schema：JSON 格式錯誤/);
  assert.equal(contractProblem(def('query')), '');
  assert.match(contractProblem({ name: 'q', type: 'object', schema: { type: 'object', properties: {}, patternProperties: {} } }), /inputs\.q\.schema.*additionalProperties/);
  assert.match(contractProblem({ ...def('ids'), example: ['1'] }), /inputs\.ids\.example\[0\]：要的是 integer/);
  assert.deepEqual(contractNotes(def('cursor')), ['最多 1024 個字，逐字傳遞', '可以是 null', '省略時用 null']);
  assert.deepEqual(contractNotes({ name: 'sku', type: 'string', required: true }), []);
});

test('摘要換成一句話；補參數表單按契約讀值；預覽先顯示摘要', () => {
  const sealed = { sealed: true, type: 'string', size: 288, sha256: '0123456789ab' };
  assert.equal(inputText(sealed), '長文字（288 字，摘要 0123456789ab）');
  assert.equal(inputText(['A', 'B']), 'A,B');
  assert.deepEqual(readable({ args: [{ sealed: true, type: 'array', size: 7, items: 3, sha256: '0123456789ab' }, null, 1] }), { args: ['陣列（3 項，摘要 0123456789ab）', null, 1] });
  const need = [{ actionId: 'ACT-0009', name: '分頁', found: {}, missing: [{ ...def('query'), example: def('query').example }, def('ids'), def('cursor')] }];
  const html = needInputsHtml(need);
  assert.match(html, /<textarea[^>]*name="ACT-0009:query"/);
  assert.match(html, /name="null:ACT-0009:cursor"/);
  assert.match(html, /陣列，最多 100 項/);
  assert.deepEqual(needInputsPayload({ 'ACT-0009:query': JSON.stringify(QUERY), 'ACT-0009:ids': '[1,1,2]', 'ACT-0009:cursor': '', 'null:ACT-0009:cursor': true }, need), { 'ACT-0009': { query: QUERY, ids: [1, 1, 2], cursor: null } });
  assert.throws(() => needInputsPayload({ 'ACT-0009:ids': '1,2' }, need), /ids：/);
  const r = { problems: [], inputs: { args: [PAGE_CURSOR] }, masked: { inputs: { args: [sealed] } } };
  assert.ok(!previewHtml(r).includes(PAGE_CURSOR));
  assert.ok(previewHtml(r, true).includes(PAGE_CURSOR));
});

ui('編輯契約：重開後內容不變；格式錯誤、不支持的約束寫在旁邊並保留輸入；換型別不丟內容；改了要重新確認只讀', async t => {
  const p = await open(t, 'actions');
  const { page } = p;
  const before = await actionOf(paged);
  await edit(p, paged);
  assert.equal(await box(page, 'd.type:query').inputValue(), 'object');
  assert.deepEqual(JSON.parse(await box(page, 'd.schema:query').inputValue()), before.inputs[0].schema);
  assert.deepEqual([await box(page, 'd.type:cursor').inputValue(), await box(page, 'd.maxLength:cursor').inputValue(), await box(page, 'd.when:cursor').inputValue(), await box(page, 'd.nullable:cursor').isChecked()], ['string', '1024', 'null', true]);
  await button(page, '保存').click();
  await page.waitForFunction(() => !document.querySelector('#dialog').open);
  const same = await actionOf(paged);
  assert.deepEqual([same.inputs, same.review], [before.inputs, before.review], '沒改內容：不用重新確認');

  await edit(p, paged);
  const err = dialog(page).locator('[data-err="d:ids"]');
  await box(page, 'd.schema:ids').fill('{"type": "array", "maxItems": 100');
  assert.match(await err.innerText(), /inputs\.ids\.schema：JSON 格式錯誤/);
  await box(page, 'd.schema:ids').fill('{"type": "array", "maxItems": 100, "uniqueItems": true, "items": {"type": "integer", "minimum": 1}}');
  assert.match(await err.innerText(), /inputs\.ids\.schema\.uniqueItems：不支持 uniqueItems/);
  const bad = await box(page, 'd.schema:ids').inputValue();
  await button(page, '保存').click();
  await dialog(page).locator('.form-error').filter({ hasText: 'uniqueItems' }).waitFor();
  assert.equal(await box(page, 'd.schema:ids').inputValue(), bad, '保留輸入');
  // 換成文字再換回來：寫過的 schema 還在
  await box(page, 'd.type:ids').selectOption('string');
  assert.equal(await box(page, 'd.schema:ids').count(), 0);
  await box(page, 'd.type:ids').selectOption('array');
  assert.equal(await box(page, 'd.schema:ids').inputValue(), bad);
  // 進階 JSON 也看得到同一份契約，來回切換不改內容
  await box(page, 'd.schema:ids').fill('{"type": "array", "minItems": 1, "maxItems": 60, "items": {"type": "integer", "minimum": 1}}');
  assert.equal(await err.isHidden(), true);
  const adv = dialog(page).locator('#ed-adv > summary');
  await adv.click();
  await page.waitForFunction(() => document.querySelector('#dialog-content [name=json]').value);
  const json = JSON.parse(await box(page, 'json').inputValue());
  assert.deepEqual(json.inputs, before.inputs.map(d => (d.name === 'ids' ? { ...d, schema: { ...d.schema, maxItems: 60 } } : d)));
  await adv.click();
  assert.equal(JSON.parse(await box(page, 'd.schema:ids').inputValue()).maxItems, 60);
  await button(page, '保存').click();
  await dialog(page).locator('.form-error').filter({ hasText: '要重新確認只讀' }).waitFor();
  assert.deepEqual((await actionOf(paged)).inputs, before.inputs, '還沒有保存');
  await button(page, '確認只讀並保存').click();
  await page.waitForFunction(() => !document.querySelector('#dialog').open);
  assert.equal((await actionOf(paged)).inputs[1].schema.maxItems, 60);
  const back = await server().admin('PUT', `/api/v1/actions/${paged}`, { ...pagedAction(pipe, { objectKinds: [] }), id: paged });
  assert.equal(back.status, 200, JSON.stringify(back.body));
});

ui('預覽先遮蔽、按按鈕才顯示完整內容，都不派發；試取值把同樣的內容交給 RPA，記錄只留摘要', async t => {
  const p = await open(t, 'actions');
  const { page } = p;
  await edit(p, paged);
  const before = runs().length;
  await trial(page, 'query').fill(JSON.stringify(QUERY));
  await trial(page, 'ids').fill('[1, 1, 2]');
  await trial(page, 'cursor').fill('a'.repeat(1025));
  await button(page, '預覽入參（不派發）').click();
  await page.getByText('cursor：長度 1025，上限 1024').first().waitFor();
  await trial(page, 'cursor').fill(PAGE_CURSOR);
  await button(page, '預覽入參（不派發）').click();
  const pre = dialog(page).locator('.fe-preview pre');
  await pre.waitFor();
  const masked = await pre.innerText();
  assert.ok(!masked.includes(PAGE_CURSOR) && !masked.includes('D001'));
  assert.match(masked, /長文字（288 字，摘要 [0-9a-f]{12}）/);
  await button(page, '顯示完整內容').click();
  assert.deepEqual(JSON.parse(await pre.innerText()).args, [QUERY, [1, 1, 2], PAGE_CURSOR]);
  await button(page, '只顯示摘要').click();
  assert.ok(!(await pre.innerText()).includes(PAGE_CURSOR));
  assert.equal(runs().length, before, '預覽不派發');
  await button(page, '試取值').click();
  await dialog(page).locator('#fe-trial-out').filter({ hasText: '總數' }).waitFor();
  assert.equal(runs().length, before + 1, '只派發一次');
  assert.deepEqual(lastArgs(), [QUERY, [1, 1, 2], PAGE_CURSOR]);
  const list = (await server().admin('GET', '/api/v1/action-executions')).body.data;
  assert.ok(!JSON.stringify(list).includes(PAGE_CURSOR) && !JSON.stringify(list).includes('D001'));
});

ui('調用對話框：省略游標時傳 null，參數位置不變；錯的內容不送出', async t => {
  const p = await open(t, 'actions');
  const { page } = p;
  await page.locator(`button.text-btn[data-detail="${paged}"]`).click();
  await dialog(page).locator('[data-op="trialFetch"]').click();
  await box(page, 'query').waitFor();
  const before = runs().length;
  await box(page, 'query').fill(JSON.stringify(QUERY));
  await box(page, 'ids').fill(JSON.stringify(Array(101).fill(1)));
  await button(page, '試取值').click();
  await page.getByText('ids：有 101 項，上限 100').first().waitFor();
  assert.equal(runs().length, before, '沒有派發');
  await box(page, 'ids').fill(JSON.stringify(Array(100).fill(7)));
  await button(page, '試取值').click();
  await dialog(page).locator('#invoke-result').filter({ hasText: '總數' }).waitFor();
  assert.equal(runs().length, before + 1);
  assert.deepEqual(lastArgs(), [QUERY, Array(100).fill(7), null]);
});

ui('問答測試：缺的參數按契約補，寫錯時留在原處；帶上參數後派發一次，頁面和記錄都不寫出完整內容', async t => {
  const p = await open(t, 'playground');
  const { page } = p;
  const before = runs().length;
  await page.locator('#ask-form [name=question]').fill('示例目錄現在一共有多少項？');
  await page.locator('#ask-form [type=submit]').click();
  const need = page.locator('#ask-result .need-box');
  await need.waitFor();
  assert.equal(runs().length, before, '缺參數：沒有派發');
  assert.equal(await need.locator(`[name="${paged}:cursor"]`).count(), 0, '可以省略的游標不追問');
  await need.locator(`[name="${paged}:query"]`).fill(JSON.stringify({ ...QUERY, code: 'd001' }));
  await need.locator(`[name="${paged}:ids"]`).fill('[1, 1, 2]');
  await page.locator('#need-ask').click();
  await need.getByText(/query\.code：格式不符/).waitFor();
  assert.equal(runs().length, before, '不符合契約：沒有派發');
  await need.locator(`[name="${paged}:query"]`).fill(JSON.stringify(QUERY));
  await page.locator('#need-ask').click();
  await page.locator('#ask-result').filter({ hasText: '總數' }).waitFor();
  assert.equal(runs().length, before + 1);
  assert.deepEqual(lastArgs(), [QUERY, [1, 1, 2], null]);
  await p.goto('executions');
  await page.locator('[data-op="showExecution"]').first().click();
  await dialog(page).locator('pre').first().waitFor();
  const text = await page.locator('body').innerText();
  assert.match(text, /query=對象（\d+ 字，摘要 [0-9a-f]{12}）/);
  assert.ok(!text.includes('D001') && !text.includes('xxxxxxxx') && !text.includes('[object Object]'));
});
