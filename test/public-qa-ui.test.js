// 對外問答後台的表單，用真實瀏覽器（Chromium）連真實服務走一遍：填寫 → 保存 → 重新打開核對，出錯時看提示在哪裡、版面有沒有移位。
// 其他測試都是直接調 API，後台頁面自己送錯資料時攔不住（v0.15.0～v0.16.0 的「回答設置」因此一直存不了）。
// 沒有瀏覽器時：本機跳過；CI 上算失敗，不能悄悄略過。安裝：npx playwright-core install --only-shell chromium
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startServer } from './helpers.js';

let browser = null;
let why = '';
try { browser = await chromium.launch(); } catch (err) {
  if (process.env.CI) throw err;
  why = `沒有可用的 Chromium：${String(err.message).split('\n')[0]}`;
}
const ui = (name, fn) => test(name, { skip: !browser && why, timeout: 60000 }, fn);

const API = '/api/v1/qa-services';
let s;
let context;
let n = 0;

before(async () => {
  if (!browser) return;
  s = await startServer({ env: { PUBLIC_QA_PORT: '0' } });
  await s.admin('POST', '/admin/api/seed');
  context = await browser.newContext({ locale: 'zh-TW', viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(10000);
  const login = await context.request.post(`${s.base}/admin/api/login`, { data: { password: 'test-admin-pass' } });
  assert.equal(login.status(), 200);
});
after(async () => {
  await browser?.close();
  await s?.close();
});

/** 建一個服務並打開指定分頁。writes 記下頁面送出的寫入請求和狀態碼，errors 記下頁面的腳本錯誤。 */
async function open(t, tab, body = {}) {
  n += 1;
  const created = await s.admin('POST', API, { name: `測試服務 ${n}`, slug: `ui-test-${n}`, page: { title: '測試頁面', contact: '400-000-0000' }, ...body });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  const url = `${API}/${id}`;
  const page = await context.newPage();
  t.after(() => page.close());
  const writes = [];
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => {
    const q = r.request();
    if (q.method() !== 'GET') writes.push({ method: q.method(), path: new URL(q.url()).pathname, body: q.postDataJSON(), status: r.status() });
  });
  const goto = async (name = tab) => {
    await page.goto('about:blank');
    await page.goto(`${s.base}/#public-qa/${id}/${name}`);
    await page.waitForSelector('#qa-tab > *');
  };
  await goto();
  const sent = (method, path = url) => writes.filter(w => w.method === method && w.path === path);
  /** 點按鈕，等這次寫入有結果，返回請求內容；不是 2xx 就把服務的說明報出來。 */
  const submit = async (button, method = 'PATCH', path = url) => {
    const [res] = await Promise.all([page.waitForResponse(r => r.request().method() === method && new URL(r.url()).pathname === path), page.click(button)]);
    assert.ok(res.ok(), `${method} ${path} 返回 ${res.status()}：${await res.text()}\n送出：${res.request().postData()}`);
    return res.request().postDataJSON();
  };
  return { id, url, page, goto, sent, submit, errors, service: async () => (await s.admin('GET', url)).body.data };
}

const SAVE = '#qa-prompt .qa-savebar button.primary';
const value = (page, name, form = '#qa-prompt') => page.locator(`${form} [name="${name}"]`).inputValue();
/** 左右兩欄的位置；提示插進雙欄表單時會佔掉第一格，這裡就會變。 */
const columns = (page, form = '#qa-prompt') => page.locator(`${form} > .stack`).evaluateAll(list => list.map(e => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y + window.scrollY), width: Math.round(r.width) }; }));

ui('回答設置：短、適中、長都以數字送出並保存；測試問題留空或填了都能存', async t => {
  const p = await open(t, 'answer');
  for (const [length, question] of [[100, ''], [200, ''], [400, '如何查看幫助？'], [200, '如何查看幫助？']]) {
    await p.page.fill('#qa-prompt [name=audience]', `示例用戶 ${length}`);
    await p.page.selectOption('#qa-prompt [name=length]', String(length));
    await p.page.fill('#qa-prompt [name=testQuestions]', question);
    const body = await p.submit(SAVE);
    assert.strictEqual(body.answer.length, length);
    assert.deepEqual(body.prompt.testQuestions, question ? [question] : []);
    await p.goto();
    assert.equal(await value(p.page, 'length'), String(length));
    assert.equal(await value(p.page, 'audience'), `示例用戶 ${length}`);
    const svc = await p.service();
    assert.strictEqual(svc.answer.length, length);
    assert.deepEqual(svc.prompt.testQuestions, question ? [question] : []);
  }
  assert.deepEqual(p.errors, []);
});

ui('回答設置：自訂長度 250 只改受眾時保留', async t => {
  const p = await open(t, 'answer', { answer: { length: 250 } });
  assert.equal(await value(p.page, 'length'), '250');
  await p.page.fill('#qa-prompt [name=audience]', '示例用戶');
  assert.strictEqual((await p.submit(SAVE)).answer.length, 250);
  await p.goto();
  assert.equal(await value(p.page, 'length'), '250');
  assert.equal(await value(p.page, 'audience'), '示例用戶');
  assert.strictEqual((await p.service()).answer.length, 250);
});

ui('回答設置：模型、列出處、追問、記缺口和進階提示詞，重新打開都是剛才選的', async t => {
  const p = await open(t, 'answer');
  await p.page.click('.qa-adv > summary');
  const fields = { audience: '門店店員', model: 'test/other-model', role: '你是門店的小幫手。', style: '先說結論。', extra: '提到退貨時請對方保留發票。', terms: 'ATP = 可承諾量', testQuestions: '第一個問題\n第二個問題' };
  for (const [k, v] of Object.entries(fields)) await p.page.fill(`#qa-prompt [name=${k}]`, v);
  await p.page.selectOption('#qa-prompt [name=citations]', 'none');
  await p.page.selectOption('#qa-prompt [name=followUps]', '0');
  await p.page.uncheck('#qa-prompt [name=recordGaps]');
  await p.submit(SAVE);
  await p.goto();
  for (const [k, v] of Object.entries({ ...fields, citations: 'none', followUps: '0', length: '200' })) assert.equal(await value(p.page, k), v, k);
  assert.equal(await p.page.isChecked('#qa-prompt [name=recordGaps]'), false);
  const svc = await p.service();
  assert.deepEqual(svc.answer, { length: 200, citations: 'none', followUps: 0, recordGaps: false });
  assert.equal(svc.prompt.model, 'test/other-model');
  assert.deepEqual(svc.prompt.terms, { ATP: '可承諾量' });
  assert.deepEqual(p.errors, []);
});

ui('比一比：沒有問題時只在比較區域提示，不發請求，兩欄不動，已填的還在，接著能直接保存', async t => {
  const p = await open(t, 'answer');
  await p.page.fill('#qa-prompt [name=audience]', '示例用戶');
  await p.page.selectOption('#qa-prompt [name=length]', '400');
  const at = await columns(p.page);
  for (const blank of ['', '   \n\n  ']) {
    await p.page.fill('#qa-prompt [name=testQuestions]', blank);
    await p.page.click('#qa-compare');
    await p.page.waitForSelector('#qa-pcompare .form-error');
    assert.equal(await p.page.textContent('#qa-pcompare .form-error'), '先填幾個問題');
    assert.equal(await p.page.locator('.form-error').count(), 1, '提示只出現一次，而且只在比較區域');
    assert.deepEqual(await columns(p.page), at, '左右兩欄的位置和寬度不變');
  }
  assert.equal(await value(p.page, 'audience'), '示例用戶');
  assert.equal(await value(p.page, 'length'), '400');
  assert.equal(p.sent('POST', `${p.url}/trial`).length, 0);
  const body = await p.submit(SAVE);
  assert.strictEqual(body.answer.length, 400);
  assert.deepEqual(body.prompt.testQuestions, []);
});

ui('比一比：補上問題後舊提示消失，只發一次對比請求，不觸發保存', async t => {
  const p = await open(t, 'answer');
  await p.page.click('#qa-compare');
  await p.page.waitForSelector('#qa-pcompare .form-error');
  await p.page.fill('#qa-prompt [name=testQuestions]', '如何查看幫助？');
  const body = await p.submit('#qa-compare', 'POST', `${p.url}/trial`);
  assert.strictEqual(body.compare, true);
  assert.deepEqual(body.questions, ['如何查看幫助？']);
  await p.page.waitForSelector('#qa-pcompare .qa-cmp');
  assert.equal(await p.page.locator('.form-error').count(), 0);
  assert.equal(p.sent('POST', `${p.url}/trial`).length, 1);
  assert.equal(p.sent('PATCH').length, 0);
});

ui('回答設置：保存失敗時表單裡有說明，填好的內容還在，改好後能存', async t => {
  const p = await open(t, 'answer');
  await p.page.click('.qa-adv > summary');
  await p.page.fill('#qa-prompt [name=audience]', '示例用戶');
  await p.page.fill('#qa-prompt [name=terms]', '這一行沒有等號');
  await p.page.click(SAVE);
  await p.page.waitForSelector('#qa-prompt .form-error');
  assert.match(await p.page.textContent('#qa-prompt .form-error'), /這一行沒有等號/);
  assert.equal(p.sent('PATCH').length, 0);
  assert.equal(await value(p.page, 'audience'), '示例用戶');
  await p.page.fill('#qa-prompt [name=terms]', 'ATP = 可承諾量');
  await p.submit(SAVE);
  await p.goto();
  assert.equal(await p.page.locator('.form-error').count(), 0);
  assert.equal(await value(p.page, 'terms'), 'ATP = 可承諾量');
});

ui('頁面文字：兩種語言的文字和基本設定一次保存，重新打開都在', async t => {
  const p = await open(t, 'page');
  const v = name => value(p.page, name, '#qa-page');
  const zh = { title: '庫存小幫手', welcome: '你好，想問什麼？', suggestions: '可售庫存是什麼意思？\n怎麼補貨？', contact: '客服 400-111-2222', disclaimer: '僅供參考' };
  const en = { title: 'Stock helper', contact: 'Support: 400-111-2222' };
  const base = { name: '改過的名稱', slug: 'ui-renamed', color: '#aa3366' };
  for (const [k, x] of Object.entries({ ...zh, ...base })) await p.page.fill(`#qa-page [name=${k}]`, x);
  await p.page.click('#qa-page [data-lang=en]');
  for (const [k, x] of Object.entries(en)) await p.page.fill(`#qa-page [name=${k}]`, x);
  await p.submit('#qa-page .qa-savebar button.primary');
  await p.goto();
  for (const [k, x] of Object.entries({ ...zh, ...base })) assert.equal(await v(k), x, k);
  await p.page.click('#qa-page [data-lang=en]');
  for (const [k, x] of Object.entries(en)) assert.equal(await v(k), x, `en ${k}`);
  assert.deepEqual(p.errors, []);
});

ui('頁面文字：沒保存就切換語言，基本設定的修改還在，保存後重新打開也在', async t => {
  const p = await open(t, 'page');
  const v = name => value(p.page, name, '#qa-page');
  const langs = () => p.page.locator('#qa-page [name=lang]:checked').evaluateAll(list => list.map(e => e.value));
  const base = { name: '改過的名稱', slug: `ui-lang-${n}`, color: '#aa3366' };
  for (const [k, x] of Object.entries(base)) await p.page.fill(`#qa-page [name=${k}]`, x);
  await p.page.uncheck('#qa-page [name=lang][value=en]');
  await p.page.selectOption('#qa-page [name=defaultLanguage]', 'zh-CN');
  const same = async when => {
    for (const [k, x] of Object.entries({ ...base, defaultLanguage: 'zh-CN' })) assert.equal(await v(k), x, `${when}：${k}`);
    assert.deepEqual(await langs(), ['zh-TW', 'zh-CN'], `${when}：語言`);
  };
  for (const l of ['zh-CN', 'zh-TW']) { await p.page.click(`#qa-page [data-lang=${l}]`); await same(`切到 ${l}`); }
  assert.equal(p.sent('PATCH').length, 0, '切換語言不保存');
  // 換預設語言分兩次保存：等第二次完成、表單重畫後再看
  await Promise.all([p.page.waitForResponse(async r => r.request().method() === 'PATCH' && !!r.request().postDataJSON().page?.defaultLanguage), p.page.click('#qa-page .qa-savebar button.primary')]);
  await p.goto();
  await same('重新打開');
  const svc = await p.service();
  assert.deepEqual({ name: svc.name, slug: svc.slug, color: svc.page.color.toLowerCase(), languages: svc.page.languages, defaultLanguage: svc.page.defaultLanguage }, { ...base, languages: ['zh-TW', 'zh-CN'], defaultLanguage: 'zh-CN' });
  assert.deepEqual(p.errors, []);
});

ui('保存失敗的提示：在三張雙欄表單裡都橫跨兩欄，左右兩欄的左右位置和寬度不變，已填的還在', async t => {
  const p = await open(t, 'page');
  const forms = [
    ['page', '#qa-page', '.qa-savebar button.primary', f => p.page.fill(`${f} [name=slug]`, 'A'), 'slug', 'A'],
    ['answer', '#qa-prompt', '.qa-savebar button.primary', async f => { await p.page.click('.qa-adv > summary'); await p.page.fill(`${f} [name=terms]`, '這一行沒有等號'); }, 'terms', '這一行沒有等號'],
    ['access', '#qa-access', 'button.primary', async f => { await p.page.fill(`${f} [name=dailyCap]`, '77'); await p.page.route(`**${p.url}/access`, r => r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { code: 'invalid_input', message: '測試用的錯誤' } }) })); }, 'dailyCap', '77']
  ];
  for (const [tab, form, button, spoil, name, kept] of forms) {
    await p.goto(tab);
    await spoil(form);
    const before = await columns(p.page, form);
    await p.page.click(`${form} ${button}`);
    const tip = p.page.locator(`${form} > .form-error`);
    await tip.waitFor();
    assert.ok((await tip.textContent()).trim(), `${tab}：寫明原因`);
    const after = await columns(p.page, form);
    assert.deepEqual(after.map(c => [c.x, c.width]), before.map(c => [c.x, c.width]), `${tab}：兩欄沒有換位置`);
    assert.equal(after[0].y, after[1].y, `${tab}：兩欄仍然並排`);
    const box = await tip.boundingBox();
    assert.ok(Math.abs(box.width - (after[1].x + after[1].width - after[0].x)) <= 2, `${tab}：提示橫跨兩欄`);
    assert.equal(await value(p.page, name, form), kept, `${tab}：已填的還在`);
  }
});

ui('誰能問：公開、次數上限和保留天數保存後重新打開都在；改成要訪問碼時當場給出訪問碼', async t => {
  const p = await open(t, 'access');
  const v = name => value(p.page, name, '#qa-access');
  const save = () => p.submit('#qa-access button.primary', 'PUT', `${p.url}/access`);
  const limits = { perIpPerMinute: 7, perIpPerDay: 70, dailyCap: 700, retentionDays: 30 };
  await p.page.check('#qa-access [name=mode][value=public]');
  await p.page.check('#qa-access [name=indexable]');
  for (const [k, x] of Object.entries(limits)) await p.page.fill(`#qa-access [name=${k}]`, String(x));
  assert.deepEqual(await save(), { mode: 'public', ...limits, indexable: true });
  await p.goto();
  for (const [k, x] of Object.entries(limits)) assert.equal(await v(k), String(x), k);
  assert.equal(await p.page.isChecked('#qa-access [name=mode][value=public]'), true);
  assert.equal(await p.page.isChecked('#qa-access [name=indexable]'), true);
  await p.page.check('#qa-access [name=mode][value=code]');
  await save();
  await p.page.waitForSelector('#dialog[open] .copy-row code');
  assert.match(await p.page.textContent('#dialog .copy-row code'), /^\S{4,32}$/);
  assert.deepEqual(p.errors, []);
});

ui('開放範圍的五條規則：在對話框裡改，重新打開都在', async t => {
  const p = await open(t, 'scope');
  const dialog = async (rule, fn) => { await p.page.click(`[data-rule=${rule}]`); await p.page.waitForSelector('#dialog[open]'); return fn(p.page.locator('#dialog-content')); };
  const save = async () => { await p.submit('#dialog-action'); await p.page.waitForSelector('#dialog', { state: 'hidden' }); };
  await dialog('auto', d => d.locator('[name=docTagsNew]').fill('對外專用、門店'));
  await save();
  const tpl = await dialog('hide', async d => { const box = d.locator('[name=tplOff]:not(:checked)').first(); const id = await box.getAttribute('value'); await box.check(); return id; });
  await save();
  await dialog('types', async d => { await d.locator('[name=atype][value=規則]').uncheck(); await d.locator('[name=allowL1]').check(); });
  await save();
  await dialog('blocked', d => d.locator('[name=blocked]').fill('天眼系統\nWMS'));
  await save();
  await dialog('guard', d => d.locator('[name=humanConfirmOnly]').check());
  await save();
  await p.goto();
  const close = () => p.page.click('#dialog-close');
  for (const tag of ['對外專用', '門店']) assert.equal(await dialog('auto', async d => { const on = await d.locator(`[name=docTags][value="${tag}"]`).isChecked(); await close(); return on; }), true, tag);
  assert.equal(await dialog('hide', async d => { const on = await d.locator(`[name=tplOff][value="${tpl}"]`).isChecked(); await close(); return on; }), true);
  assert.deepEqual(await dialog('types', async d => { const on = [await d.locator('[name=atype][value=規則]').isChecked(), await d.locator('[name=allowL1]').isChecked()]; await close(); return on; }), [false, true]);
  assert.equal(await dialog('blocked', async d => { const x = await d.locator('[name=blocked]').inputValue(); await close(); return x; }), '天眼系統\nWMS');
  assert.equal(await dialog('guard', async d => { const on = await d.locator('[name=humanConfirmOnly]').isChecked(); await close(); return on; }), true);
  assert.deepEqual(p.errors, []);
});

ui('新建服務：填好名稱、鏈接名、受眾和聯繫方式，建立後設定頁上都在', async t => {
  const p = await open(t, 'overview');
  await p.page.goto(`${s.base}/#public-qa`);
  await p.page.click('#qa-new');
  const input = { name: '新建的服務', slug: 'ui-created', audience: '供應商', contact: '郵箱 help@example.com' };
  for (const [k, x] of Object.entries(input)) await p.page.fill(`#dialog-content [name=${k}]`, x);
  await p.submit('#dialog-action', 'POST', API);
  await p.page.waitForURL(/#public-qa\/SVC-\d+$/);
  const id = p.page.url().split('/').at(-1);
  const svc = (await s.admin('GET', `${API}/${id}`)).body.data;
  assert.deepEqual({ name: svc.name, slug: svc.slug, audience: svc.audience, contact: svc.page.contact }, input);
  assert.deepEqual(p.errors, []);
});
