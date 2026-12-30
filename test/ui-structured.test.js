// 後台：結構化場景入參的編輯（web/assets/fetch.js、structured.js）。新建、預覽、保存、重開、進階 JSON 來回切換、
// 格式錯誤保留輸入、改了映射要重新確認只讀。模擬場景在 scripts/mock-catalog.js，不連任何真實服務。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { uiSuite } from './ui.js';
import { mockRpaApp } from '../scripts/mock-rpa.js';
import { catalogScene, catalogActions, CATALOG_SCENE, CATALOG_OPERATION } from '../scripts/mock-catalog.js';
import { parseNested, parseCombinations, lostPaths, showValue } from '../web/assets/structured.js';

const rpa = mockRpaApp([catalogScene()], { token: 'demo-key', runMs: 10 });
const rpaServer = await new Promise(resolve => { const x = rpa.app.listen(0, '127.0.0.1', () => resolve(x)); });
after(() => { rpaServer.close(); rpaServer.closeAllConnections(); });
let pipe;
let general;
const { ui, open, server } = await uiSuite({
  start: { env: { RPA_TOKEN: 'demo-key' }, executions: { tickMs: 10, minPollMs: 0, backoffMs: 5 } },
  async setup(s) {
    const r = await s.admin('POST', '/api/v1/pipelines', { name: '示例目錄', type: 'rpa', baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, headers: { Authorization: 'Bearer ${env:RPA_TOKEN}' }, rpa: { pollIntervalMs: 5, maxPollIntervalMs: 10, operationInputs: { [CATALOG_SCENE]: CATALOG_OPERATION } } });
    pipe = r.body.data.id;
    const g = await s.admin('POST', '/api/v1/actions', catalogActions(pipe).general);
    assert.equal(g.status, 201, JSON.stringify(g.body));
    general = g.body.data.id;
  }
});
const dialog = page => page.locator('#dialog-content');
const box = (page, name) => dialog(page).locator(`[name="${name}"]`);
const button = (page, name) => page.locator('#dialog').getByRole('button', { name, exact: true });
const actionOf = async id => (await server().admin('GET', '/api/v1/actions')).body.data.find(a => a.id === id);
const runs = () => rpa.state.runs.size;
async function edit({ page, goto }, id) {
  await goto('actions');
  await page.locator(`button.text-btn[data-detail="${id}"]`).click();
  await dialog(page).locator('[data-detail-edit]').click();
  await box(page, 'in:args').waitFor();
}

test('JSON 欄位：留空、整值變量、格式和型別錯誤都說得出是哪個欄位', () => {
  const p = 'rpa.inputs.args';
  assert.equal(parseNested('  ', 'array', p), undefined);
  assert.equal(parseNested(' {input.codes} ', 'array', p), '{input.codes}');
  assert.deepEqual(parseNested('[["{input.key}"], null, false, 0, [], {}]', 'array', p), [['{input.key}'], null, false, 0, [], {}]);
  assert.throws(() => parseNested('[1,', 'array', p), /^Error: rpa\.inputs\.args：JSON 格式錯誤/);
  assert.throws(() => parseNested('[{input.limit}]', 'array', p), /變量要放在引號裡/);
  assert.doesNotThrow(() => parseNested('[{"a":"{input.limit}"}]', 'array', p));
  assert.throws(() => parseNested('{"a":1}', 'array', p), /要的是陣列/);
  assert.throws(() => parseNested('[]', 'object', p), /要的是對象/);
  assert.throws(() => parseNested('[{"id": 9007199254740993}]', 'array', p), /rpa\.inputs\.args\[0\]\.id：數字太大/);
  assert.equal(parseCombinations(''), undefined);
  assert.throws(() => parseCombinations('{}'), /rpa\.combinations：要的是陣列/);
  assert.deepEqual(lostPaths({ a: 1, b: { c: [1, 2] }, d: null }, { a: 1, b: { c: [1, 3] } }), ['b.c[1]']);
  assert.deepEqual([showValue(''), showValue([]), showValue({ a: 1 })], ['""', '[]', '{"a":1}']);
});

ui('從場景新建專用取值：JSON 錯了保留輸入並指出欄位；預覽不派發；保存、重開後型別一致', async t => {
  const p = await open(t, `scenes/${pipe}`);
  const { page } = p;
  await page.locator(`tr[data-scene="${CATALOG_SCENE}"]`).getByRole('button', { name: '詳情' }).click();
  await button(page, '新建取值 Action').click();
  await box(page, 'in:args').waitFor();
  assert.equal(await box(page, 'in:args').inputValue(), '', '陣列的預設值不寫進草稿');
  assert.equal(await box(page, 'in:args').getAttribute('placeholder'), '留空用預設 []');
  assert.equal(await box(page, 'in:expected').getAttribute('placeholder'), '留空用預設 {"/success":true}');
  assert.match(await dialog(page).innerText(), /決定調用什麼的入參：interfaceName、version、group、method、paramTypes/);
  await box(page, 'name').fill('按編碼查名稱');
  await box(page, 'in:interfaceName').fill('demo.catalog.ReadService');
  await box(page, 'in:method').fill('findMany');
  await box(page, 'in:paramTypes').fill('["java.util.List"]');
  await box(page, 'in:requiredPaths').fill('["/data/{input.key}"]');
  await box(page, 'in:expected').fill('{"/success": true, "/code": 200}');
  await box(page, 'in:resultPath').fill('/data/{input.key}/label');
  await box(page, 'in:args').fill('[["{input.key}"]');
  const err = dialog(page).locator('[data-err="in:args"]');
  assert.match(await err.innerText(), /rpa\.inputs\.args：JSON 格式錯誤/);
  await button(page, '存為草稿（不啟用）').click();
  await dialog(page).locator('.form-error').filter({ hasText: 'rpa.inputs.args' }).waitFor();
  assert.equal(await box(page, 'in:args').inputValue(), '[["{input.key}"]', '保留輸入');
  await box(page, 'in:args').fill('[["{input.key}"]]');
  assert.equal(await err.isHidden(), true);
  await box(page, 'd.pattern:key').fill('[0-9]{4}');
  await box(page, 'd.example:key').fill('0042');
  await box(page, 'd.example:key').blur();
  const before = runs();
  await button(page, '預覽入參（不派發）').click();
  const shown = JSON.parse(await dialog(page).locator('.fe-preview pre').innerText());
  assert.deepEqual([shown.args, shown.paramTypes, shown.requiredPaths, shown.expected], [[['0042']], ['java.util.List'], ['/data/0042'], { '/success': true, '/code': 200 }]);
  assert.equal(runs(), before, '預覽不派發');
  // 返回欄位：出參 response 裡的 value
  page.once('dialog', d => d.accept('response.value'));
  await button(page, '加一個欄位').click();
  for (const n of ['interfaceName', 'method', 'response']) if (await box(page, `f.on:${n}`).count()) await box(page, `f.on:${n}`).uncheck();
  await box(page, 'shape').selectOption('value');
  await button(page, '試取值').click();
  await dialog(page).locator('#fe-trial-out').filter({ hasText: '示例項' }).waitFor();
  assert.equal(runs(), before + 1);
  await button(page, '確認只讀並啟用').click();
  await page.waitForFunction(() => !document.querySelector('#dialog').open);
  const saved = (await server().admin('GET', '/api/v1/actions')).body.data.find(a => a.name === '按編碼查名稱');
  assert.equal(saved.enabled, true);
  assert.deepEqual(saved.rpa.inputs.args, [['{input.key}']]);
  assert.deepEqual(saved.rpa.inputs.expected, { '/success': true, '/code': 200 });
  await edit(p, saved.id);
  assert.deepEqual(JSON.parse(await box(page, 'in:args').inputValue()), [['{input.key}']]);
  assert.deepEqual(JSON.parse(await box(page, 'in:expected').inputValue()), { '/success': true, '/code': 200 });
  // 沒改內容：直接保存，不用重新確認
  await button(page, '保存').click();
  await page.waitForFunction(() => !document.querySelector('#dialog').open);
  assert.deepEqual((await actionOf(saved.id)).review, saved.review);
});

ui('進階 JSON 和表單來回切換：改動帶回表單；寫錯時留在原處；映射變了要再按一次確認只讀', async t => {
  const p = await open(t, 'actions');
  const { page } = p;
  await edit(p, general);
  const before = await actionOf(general);
  assert.equal(JSON.parse(await box(page, 'combinations').inputValue()).length, 4);
  const adv = dialog(page).locator('#ed-adv > summary');
  await adv.click();
  await page.waitForFunction(() => document.querySelector('#dialog-content [name=json]').value);
  const text = await box(page, 'json').inputValue();
  assert.deepEqual(JSON.parse(text).rpa.inputs, before.rpa.inputs, '表單 → JSON 不改內容');
  await box(page, 'json').fill(`${text.slice(0, -2)},`);
  await adv.click();
  await dialog(page).locator('.form-error').filter({ hasText: '進階 JSON 還沒有帶回表單' }).waitFor();
  assert.equal(await box(page, 'json').inputValue(), `${text.slice(0, -2)},`, '保留輸入');
  const next = JSON.parse(text);
  next.rpa.inputs.requiredPaths = [];
  next.rpa.inputs.args = ['{input.value}'];
  next.rpa.inputs.expected = { '/success': true, '/note': null };
  next.rpa.inputs.nope = 1;
  await box(page, 'json').fill(JSON.stringify(next));
  await adv.click();
  await dialog(page).locator('.form-error').filter({ hasText: 'rpa.inputs.nope' }).waitFor();
  assert.equal(await box(page, 'in:requiredPaths').inputValue(), '[]', 'JSON → 表單：空陣列還在');
  assert.deepEqual(JSON.parse(await box(page, 'in:expected').inputValue()), { '/success': true, '/note': null });
  await button(page, '保存').click();
  await dialog(page).locator('.form-error').filter({ hasText: '要重新確認只讀' }).waitFor();
  assert.deepEqual((await actionOf(general)).rpa.inputs, before.rpa.inputs, '還沒有保存');
  await button(page, '確認只讀並保存').click();
  await page.waitForFunction(() => !document.querySelector('#dialog').open);
  const after = await actionOf(general);
  assert.deepEqual([after.rpa.inputs.requiredPaths, after.rpa.inputs.expected, 'nope' in after.rpa.inputs], [[], { '/success': true, '/note': null }, false]);
  assert.notEqual(after.review.at, before.review.at);
  assert.equal(after.enabled, true);
});
