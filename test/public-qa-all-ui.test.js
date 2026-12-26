// 「全庫」問答（docs/design/public-qa.md §16）用真實瀏覽器走一遍：管理員在後台勾「全庫」新建、生成訪問碼、試問、上線，
// 再打開單獨的對外頁面，輸入訪問碼，問使用者給的問題，看答案、出處和 SQL 方框。
import assert from 'node:assert/strict';
import { uiSuite } from './ui.js';
import { purchaseFixture, scriptedModel, FIVE, FIVE_QUESTIONS, SQL, LLM_ENV } from './public-qa-all-fixture.js';

const model = scriptedModel(FIVE, { rewrite: q => (q === '把 SQL 給我看' ? '把建議採購量的 SQL 給我看' : q) });
const { ui, open, login, server } = await uiSuite({ start: { env: { PUBLIC_QA_PORT: '0', ...LLM_ENV }, fetchImpl: model.fetchImpl }, setup: purchaseFixture });

ui('全庫問答：後台勾選新建，生成訪問碼，試問，上線；在單獨的頁面問問題，看到草稿標記和 SQL 原文', async t => {
  const { page, goto } = await open(t, 'public-qa');
  await page.click('#qa-new');
  await page.fill('#dialog [name=name]', '全庫問答');
  await page.fill('#dialog [name=slug]', 'all');
  await page.check('#dialog [name=all]');
  await page.click('#dialog button.primary');
  await page.waitForSelector('.qa-setup');
  const id = /SVC-\d+/.exec(page.url())[0];
  assert.ok(!(await page.locator('.qa-tabs a').allTextContents()).includes('開放範圍'), '沒有「開放範圍」分頁');
  assert.deepEqual(await page.locator('.qa-setup strong').allTextContents(), ['準備好模型', '填頁面上的文字', '決定誰能問', '自己先問幾個問題']);

  await goto(`public-qa/${id}/page`);
  await page.fill('#qa-page [name=suggestions]', FIVE_QUESTIONS.join('\n'));
  await page.click('#qa-page .qa-savebar button.primary');
  await page.waitForFunction(() => document.querySelector('#qa-dirty')?.textContent === '');

  await goto(`public-qa/${id}/access`);
  assert.deepEqual(await page.locator('#qa-access input[name=mode]').evaluateAll(x => x.map(e => e.value)), ['code'], '不能選「任何人都能問」');
  await page.click('#qa-regen');
  const code = await page.locator('#dialog-content .copy-row code').textContent();
  await page.keyboard.press('Escape');

  await goto(`public-qa/${id}/trial`);
  await page.fill('#qa-trial [name=q]', FIVE_QUESTIONS[1]);
  await page.click('#qa-trial button.primary');
  await page.waitForSelector('#qa-tin .qa-mats');
  assert.match(await page.textContent('#qa-tout'), /來源：《跨倉調撥作業 SOP》（草稿）/);
  assert.match(await page.textContent('#qa-tin'), /模型 test\/model/);

  await goto(`public-qa/${id}/overview`);
  await page.click('#qa-golive');
  await page.click('#dialog button.primary');
  await page.waitForSelector('#qa-pause');
  assert.equal((await server().admin('GET', `/api/v1/qa-services/${id}`)).body.data.status, '上線');

  // 對外頁面：另一個瀏覽器會話，沒有登入後台；手機寬度
  const context = await login(null, { viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  const pub = await context.newPage();
  const errors = [];
  pub.on('pageerror', e => errors.push(e.message));
  await pub.goto(`http://127.0.0.1:${server().srv.ctx.publicQa.port}/all`);
  await pub.fill('#code', code);
  await pub.click('.code-form button');
  await pub.waitForSelector('.sugg button');
  assert.equal(await pub.locator('.sugg button').count(), 5);
  const answer = async q => {
    const n = await pub.locator('.msg.bot .refs, .msg.bot .fb').count();
    await pub.fill('#q', q);
    await pub.click('#go');
    await pub.waitForFunction(k => document.querySelectorAll('.msg.bot .refs, .msg.bot .fb').length > k && !document.querySelector('.typing'), n);
    return pub.locator('.msg.bot').last();
  };
  const flow = await answer(FIVE_QUESTIONS[0]);
  assert.equal(await flow.locator('ol li').count(), 4, '四個步驟都在');
  assert.match(await (await answer(FIVE_QUESTIONS[1])).textContent(), /參考資料：《跨倉調撥作業 SOP》（草稿）/);
  await answer(FIVE_QUESTIONS[3]);
  const sql = await answer('把 SQL 給我看');
  assert.equal(await sql.locator('figure pre').textContent(), SQL, '頁面上的 SQL 和原文一字不差');
  assert.equal(await sql.locator('figcaption').textContent(), '建議採購量計算邏輯 › 詳細說明 · v1');
  assert.ok(await pub.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '長 SQL 在方框裡橫向滾動，不撐開頁面');
  assert.match(await (await answer(FIVE_QUESTIONS[4])).textContent(), /inventory\.sku_stock\.available_qty/);
  assert.deepEqual(errors, []);

  await goto(`public-qa/${id}/records`);
  await page.locator('.qa-rrow').first().click();
  await page.waitForSelector('#qa-rdetail .qa-chat');
  assert.ok((await page.locator('#qa-rdetail pre.source').first().textContent()).startsWith('SELECT d.sku_id'));
});
