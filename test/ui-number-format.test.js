// CSV 數值的易讀顯示（docs/design/number-display.md）的畫面：卡片、側欄、附件頁、交互圖表和打印；
// 切換保留狀態、看原值、複製原值、按列設置和它的隔離。識別、進位、排序的規則在 number-format.test.js。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { uiSuite, PASSWORD } from './ui.js';
import { chartConfig, docBody, as, draftWithChart, publish } from './charts-fixture.js';

const TABLE = readFileSync(new URL('../docs/samples/number-display.csv', import.meta.url));
const AMOUNTS = readFileSync(new URL('../docs/samples/chart-amounts.csv', import.meta.url));
let owner;
const { ui, open, login, server } = await uiSuite({
  setup: async s => {
    assert.equal((await s.admin('POST', '/admin/api/seed')).status, 201);
    owner = await as(s, 'owner');
  }
});

const text = l => l.evaluate(el => el.innerText.replace(/\s+/g, ' ').trim());
let made = 0;
const make = ({ csv = TABLE, ...o }) => draftWithChart(owner, { ...o, name: `${o.title}.csv`, csv: Buffer.concat([csv, Buffer.from('\n'.repeat(++made))]) });
const withCard = f => `${docBody()}\n[[${f}]]\n`;
const amounts = (f, over = {}) => chartConfig(f, { title: '每日金額', month: '2034-05', dateColumn: '日期', dimensions: [{ column: '展馆' }, { column: '展区' }, { column: '票种' }], measure: { column: '金额_元' }, defaultSelection: { day: '2034-05-01', path: ['甲馆', '东区'] }, ...over });
const cells = (root, r) => root.locator(`tr[data-r="${r}"] td[data-c]`).evaluateAll(l => l.map(x => x.textContent));
const column = (root, j) => root.locator(`tbody td[data-c="${j}"]`).evaluateAll(l => l.map(x => x.textContent));
const cell = (root, r, j) => root.locator(`tr[data-r="${r}"] td[data-c="${j}"]`);
const view = (root, k) => root.locator(`[data-num-view=${k}]`).click();
const FIRST = ['00073', '2.59 億元', '368.42 萬元', '1,250.40 元', '-1.57 萬元', '8.77%', '32.67%', '1.25 個百分點', '23,456', '3.50 天', '0.3750', '2034-05-01', '120.00 分鐘', '虚构场次甲'];
const RAW = ['00073', '258700000.000000', '3684200.500000', '1250.400000', '-15680.000000', '0.087654', '0.326700', '1.2500', '23456.0000', '3.5', '0.3750', '2034-05-01', '120', '虚构场次甲'];
const tipText = page => text(page.locator('#value-tip'));

ui('卡片、文檔庫側欄、附件頁預設易讀，切到原值一字不差；不多請求、不送出寫入', async t => {
  const doc = await make({ title: '數值三處', body: withCard });
  await publish(owner, doc.id);
  const { page, goto, writes } = await open(t, `doc/${doc.id}`);
  await page.locator('[data-file-expand]').click();
  const card = page.locator('.file-card-preview');
  await card.locator('tbody tr').nth(4).waitFor();
  assert.equal(await card.locator('tbody tr').count(), 5);
  assert.deepEqual(await cells(card, 0), FIRST);
  assert.deepEqual((await card.locator('th[data-c]').allTextContents()).slice(0, 8), ['展馆编码', '预算金额', '展陈费用', '材料费', '预算调整', '到场率', '费用占比', '同比差']);
  assert.match(await text(card.locator('.mini-foot')), /共 7 行，顯示前 5 行 · 打開附件頁看全部/);
  const gets = [];
  page.on('request', r => gets.push(r.url()));
  await view(card, 'raw');
  assert.deepEqual(await cells(card, 0), RAW);
  assert.equal(await card.locator('th[data-c="1"]').textContent(), '预算金额_元');
  await view(card, 'easy');
  assert.deepEqual(await cells(card, 0), FIRST);
  assert.deepEqual(gets, []);
  assert.ok(await card.locator('.table-scroll').evaluate(x => x.scrollWidth > x.clientWidth), '表格在自己的框裡橫向捲動');

  await goto(`docs?folder=${encodeURIComponent('庫存')}&sel=${doc.file}`);
  const side = page.locator('#docs-preview');
  await side.locator('tbody tr').nth(4).waitFor();
  assert.deepEqual(await cells(side, 0), FIRST);
  await view(side, 'raw');
  assert.deepEqual(await cells(side, 0), RAW);

  await goto(`file/${doc.file}`);
  const sheet = page.locator('#sheet-out');
  await sheet.locator('tbody tr').nth(6).waitFor();
  assert.deepEqual(await cells(sheet, 0), FIRST);
  assert.deepEqual(await cells(sheet, 4), ['00077', '0', '—', '0', '—', '—', '0%', '-0.80 個百分點', '—', '1.25 天', '1.0000', '2034-05-05', '45.00 分鐘', '空白与零']);
  assert.deepEqual((await cells(sheet, 1)).slice(1, 9), ['1.00 億元', '1.00 萬元', '1.00 萬元', '-32.00 元', '0%', '<0.01%', '-2.50 個百分點', '0']);
  assert.equal((await cells(sheet, 1))[13], 'NULL', '文字列的 NULL 照原文');
  assert.equal(await cell(sheet, 5, 0).textContent(), '000000000000000000073');
  assert.equal(await cell(sheet, 2, 13).textContent(), '<展品>');
  await view(page.locator('#file-root'), 'raw');
  assert.equal(await cell(sheet, 5, 5).textContent(), '   ', '原值保留空白');
  assert.equal(await cell(sheet, 5, 5).evaluate(x => getComputedStyle(x).whiteSpace), 'pre');
  assert.equal(await sheet.locator('.sort-btn').nth(1).textContent(), '预算金额_元');
  assert.deepEqual(writes, []);
});

ui('附件頁：排序按原始數值、空值置後；切換顯示保留篩選、排序、捲動和焦點；按原值篩選', async t => {
  const head = String(TABLE).split('\n')[0].trim();
  const many = Array.from({ length: 460 }, (_, i) => `${String(i).padStart(5, '0')},${i * 1000}.50,,,,0.5,,,,,,,,第${i}行`);
  const doc = await make({ title: '數值排序', body: withCard });
  const big = await make({ title: '數值大表', csv: Buffer.from(`${head}\n${many.join('\n')}`), body: withCard });
  const { page, goto } = await open(t, `file/${doc.file}`);
  const sheet = page.locator('#sheet-out');
  const sort = j => sheet.locator(`[data-sheet-sort="${j}"]`).click();
  await sort(4);
  assert.deepEqual(await column(sheet, 4), ['-1.57 萬元', '-32.00 元', '0', '1.23 元', '1.23 元', '—', '—']);
  assert.deepEqual(await sheet.locator('tbody tr').evaluateAll(l => l.map(x => x.dataset.r)), ['0', '1', '5', '3', '2', '4', '6']);
  await sort(4);
  assert.deepEqual(await sheet.locator('tbody tr').evaluateAll(l => l.map(x => x.dataset.r)), ['2', '3', '5', '1', '0', '4', '6']);
  await view(page.locator('#file-root'), 'raw');
  assert.deepEqual(await column(sheet, 4), ['1.234', '1.231', '0.0000', '-32.0000', '-15680.000000', '', 'NULL'], '切換不換順序');
  await view(page.locator('#file-root'), 'easy');
  await page.locator('#sheet-q').fill('15680.000');
  await page.waitForFunction(() => document.querySelectorAll('#sheet-out tbody tr').length === 1);
  assert.match(await text(page.locator('#sheet-foot')), /按原值比對/);
  await view(page.locator('#file-root'), 'raw');
  assert.equal(await sheet.locator('tbody tr').count(), 1);

  // 載入更多：格式不變，捲動位置還在
  await goto(`file/${big.file}`);
  await sheet.locator('tbody tr').nth(199).waitFor();
  const box = sheet.locator('.table-scroll');
  await box.evaluate(x => { x.scrollTop = 900; x.scrollLeft = 260; });
  const at = () => box.evaluate(x => [x.scrollTop, x.scrollLeft]);
  const before = await at();
  await view(page.locator('#file-root'), 'raw');
  assert.equal((await at())[0], before[0]);
  await view(page.locator('#file-root'), 'easy');
  const after = await at();
  assert.equal(after[0], before[0]);
  assert.ok(Math.abs(after[1] - before[1]) <= 2, `${before} → ${after}`);
  await page.locator('[data-fact=more]').click();
  await sheet.locator('tr[data-r="399"]').waitFor({ state: 'attached' });
  assert.equal((await at())[0], before[0]);
  assert.equal(await cell(sheet, 5, 1).textContent(), '5,000.50 元');
  assert.equal(await cell(sheet, 399, 1).textContent(), '39.90 萬元');
});

ui('看原值：滑鼠、鍵盤、觸屏都有列名、原值和格式；複製得到原值；長內容和 HTML 只當文字', async t => {
  const long = `<img src=x onerror="window.__xss=1">${'很長的備註'.repeat(80)}`;
  const doc = await make({ title: '數值提示', csv: Buffer.concat([TABLE, Buffer.from(`00080,1,1,1,1,1,1,1,1,1,1,2034-05-08,1,"${long.replaceAll('"', '""')}"`)]), body: withCard });
  await publish(owner, doc.id);
  const { page } = await open(t, `file/${doc.file}`);
  const sheet = page.locator('#sheet-out');
  const tip = page.locator('#value-tip');
  await cell(sheet, 0, 1).hover();
  await tip.waitFor();
  assert.match(await tipText(page), /列 预算金额_元 原值 258700000\.000000 顯示 2\.59 億元 格式 金額 · 原始單位：元 · 按大小選單位 點一下這格，可以捲動和複製/);
  assert.equal(await cell(sheet, 0, 1).getAttribute('aria-describedby'), 'value-tip');
  // 停留時不擋滑鼠：蓋住的下一格直接指得到，離開就收起
  const through = () => tip.evaluate(x => { const r = x.getBoundingClientRect(); return !x.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
  assert.ok(await through());
  await cell(sheet, 1, 1).hover();
  await page.waitForFunction(() => document.querySelector('#value-tip .value-tip-raw')?.textContent === '100000000');
  await page.locator('#title').hover();
  await tip.waitFor({ state: 'hidden' });
  // 點一下固定：移開不收起，可以在裡面選文字、複製；再點一下、點別處、Esc 都收起
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await cell(sheet, 0, 1).click();
  assert.ok(!(await through()));
  await page.locator('#title').hover();
  await cell(sheet, 5, 1).hover();
  await page.waitForTimeout(300);
  assert.equal(await tip.locator('.value-tip-raw').textContent(), '258700000.000000');
  await tip.locator('.value-tip-raw').dblclick();
  assert.ok(await tip.isVisible(), '在提示框裡選文字不收起');
  await tip.locator('[data-tip-copy]').click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '258700000.000000');
  await page.evaluate(() => getSelection().removeAllRanges());
  await cell(sheet, 0, 1).click();
  assert.ok(await tip.isHidden());
  await cell(sheet, 0, 1).click();
  await page.locator('#title').click();
  assert.ok(await tip.isHidden());
  await cell(sheet, 0, 1).click();
  await page.keyboard.press('Escape');
  assert.ok(await tip.isHidden());
  // 整張表只有一個 Tab 停靠點，方向鍵移動，Esc 收起
  assert.equal(await sheet.locator('td[tabindex="0"]').count(), 1);
  await sheet.locator('[data-col-fmt="13"]').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight'); // 從剛才點過的那一格開始
  assert.match(await tipText(page), /列 到场率 原值 8\.4% 顯示 8\.40% 格式 比例 · 原始值是小數/);
  const copied = () => page.evaluate(() => { let s; const f = e => { s = e.clipboardData.getData('text/plain'); }; window.addEventListener('copy', f, { once: true }); document.execCommand('copy'); return s; });
  assert.equal(await copied(), '8.4%');
  await page.keyboard.press('Escape');
  assert.ok(await tip.isHidden());
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.match(await tipText(page), /原值 （3 個空白字元） 顯示 —/);
  // 選了幾格：Tab 分隔的原值
  const select = (a, b) => page.evaluate(([[r1, c1], [r2, c2]]) => { const at = (r, c) => document.querySelector(`#sheet-out tr[data-r="${r}"] td[data-c="${c}"]`); getSelection().setBaseAndExtent(at(r1, c1).firstChild, 0, at(r2, c2).firstChild, 1); }, [a, b]);
  await select([0, 1], [0, 3]);
  assert.equal(await copied(), '258700000.000000\t3684200.500000\t1250.400000');
  await select([0, 13], [1, 1]);
  assert.equal(await copied(), '虚构场次甲\n2\t00074\t100000000');
  await select([0, 1], [0, 1]);
  assert.equal(await copied(), '258700000.000000', '只選了一格裡的一段，也是這一格的原值');
  await page.evaluate(() => getSelection().removeAllRanges());
  await cell(sheet, 7, 13).scrollIntoViewIfNeeded();
  await cell(sheet, 7, 13).hover();
  await page.waitForFunction(() => document.querySelector('#value-tip .value-tip-raw')?.textContent.startsWith('<img'));
  assert.equal(await tip.locator('.value-tip-raw').textContent(), long);
  await cell(sheet, 7, 13).click();
  await tip.locator('.value-tip-body').hover();
  await page.mouse.wheel(0, 4000);
  await page.waitForFunction(() => { const x = document.querySelector('.value-tip-body'); return x.scrollTop > 0 && x.scrollTop + x.clientHeight >= x.scrollHeight - 1; });
  assert.equal(await page.evaluate(() => window.__xss), undefined);

  // 觸屏：輕觸看，點別處收起；工具列換行、頁面不被撐寬
  const context = await login({ password: PASSWORD }, { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  const m = (await open(t, `doc/${doc.id}`, { context })).page;
  await m.locator('[data-file-expand]').tap();
  const card = m.locator('.file-card-preview');
  await cell(card, 0, 2).tap();
  assert.match(await tipText(m), /原值 3684200\.500000 顯示 368\.42 萬元/);
  const b = await m.locator('#value-tip').boundingBox();
  assert.ok(b.x >= 0 && b.x + b.width <= 360);
  await m.locator('.mini-foot').tap({ position: { x: 5, y: 5 } });
  assert.ok(await m.locator('#value-tip').isHidden());
  assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

ui('列格式：固定萬元、測量值按比例，恢復自動；同一版在卡片一致；換人、換版、重名列不串用；只存格式參數', async t => {
  const doc = await make({ title: '數值設置', body: withCard });
  await publish(owner, doc.id);
  const { page, goto, writes } = await open(t, `file/${doc.file}`);
  const sheet = page.locator('#sheet-out');
  const dlg = page.locator('#dialog');
  const pick = async (j, set) => {
    await sheet.locator(`[data-col-fmt="${j}"]`).click();
    for (const [k, v] of Object.entries(set)) await dlg.locator(`[name=${k}]`).selectOption(v);
    await dlg.getByRole('button', { name: '套用', exact: true }).click();
    await dlg.waitFor({ state: 'hidden' });
  };
  assert.ok(await page.locator('#sheet-reset').isHidden());
  await sheet.locator('[data-col-fmt="1"]').click();
  assert.match(await text(dlg), /列格式 · 预算金额_元.*自動（金額 · 原始單位：元 · 按大小選單位）/);
  await dlg.locator('[name=k]').selectOption('money');
  assert.equal(await dlg.locator('[name=moneyIn]').inputValue(), 'yuan', '沿用認出的單位');
  await dlg.locator('[name=moneyOut]').selectOption('wan');
  assert.match(await text(dlg.locator('.col-format-try')), /258700000\.000000 25,870\.00 萬元/);
  await dlg.getByRole('button', { name: '套用', exact: true }).click();
  await dlg.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement.dataset.colFmt === '1'); // 焦點回到這一列
  await pick(10, { k: 'ratio', ratioIn: 'decimal' });
  assert.deepEqual([await cell(sheet, 0, 1).textContent(), await cell(sheet, 0, 10).textContent()], ['25,870.00 萬元', '37.50%']);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  for (const x of ['258700000', '预算金额', '测量值', '虚构']) assert.ok(!stored.includes(x), `不存 ${x}`);

  await goto(`doc/${doc.id}`);
  await page.locator('[data-file-expand]').click();
  const card = page.locator('.file-card-preview');
  await card.locator('tbody tr').first().waitFor();
  assert.deepEqual([(await cells(card, 0))[1], (await cells(card, 0))[10]], ['25,870.00 萬元', '37.50%']);

  // 同一個瀏覽器換一個人：看不到
  const key = (await server().admin('POST', '/admin/api/keys', { name: '另一位負責人', kind: 'human', role: 'owner' })).body.data.secret;
  const context = page.context();
  assert.equal((await context.request.post(`${server().base}/admin/api/login`, { data: { apiKey: key } })).status(), 200);
  await goto(`file/${doc.file}`);
  assert.equal(await cell(sheet, 0, 1).textContent(), '2.59 億元');
  assert.equal((await context.request.post(`${server().base}/admin/api/login`, { data: { password: PASSWORD } })).status(), 200);

  // 上傳新版本（表頭相同）：待發布的那一版是自動，當前版本的設置還在；換掉待發布的內容後它的設置也不沿用
  const upload = async (more, base) => { const r = await owner.send(`/api/v1/files/${doc.file}/versions${base ? `?base=${encodeURIComponent(base)}` : ''}`, Buffer.concat([TABLE, Buffer.from(more)])); assert.ok(r.status < 300, JSON.stringify(r.body)); };
  await upload('00081,1');
  await goto(`file/${doc.file}`);
  assert.equal(await cell(sheet, 0, 1).textContent(), '25,870.00 萬元');
  await page.locator('[data-side=pending]').click();
  await sheet.locator('tr[data-r="7"]').waitFor();
  assert.equal(await cell(sheet, 0, 1).textContent(), '2.59 億元');
  await pick(1, { k: 'text' });
  assert.equal(await cell(sheet, 0, 1).textContent(), '258700000.000000');
  await goto(`file/${doc.file}?pending=1`);
  await sheet.locator('tr[data-r="7"]').waitFor();
  assert.equal(await cell(sheet, 0, 1).textContent(), '258700000.000000');
  await upload('00082,2', (await owner.call('GET', `/api/v1/files/${doc.file}`)).body.data.etag);
  await goto(`file/${doc.file}?pending=1`);
  await sheet.locator('tr[data-r="7"]').waitFor();
  assert.equal(await cell(sheet, 0, 1).textContent(), '2.59 億元');

  // 恢復自動：一列、整張表
  await page.locator('[data-side=current]').click();
  await page.waitForFunction(() => document.querySelector('#sheet-out td[data-c="1"]')?.textContent === '25,870.00 萬元');
  await sheet.locator('[data-col-fmt="10"]').click();
  await dlg.getByRole('button', { name: '恢復自動', exact: true }).click();
  await dlg.waitFor({ state: 'hidden' });
  assert.deepEqual([await cell(sheet, 0, 1).textContent(), await cell(sheet, 0, 10).textContent()], ['25,870.00 萬元', '0.3750']);
  await page.locator('#sheet-reset').click();
  assert.equal(await cell(sheet, 0, 1).textContent(), '2.59 億元');
  assert.ok(await page.locator('#sheet-reset').isHidden());
  assert.deepEqual(writes, []);
});

ui('重名的列各自設置；瀏覽器不讓存的時候，這次打開期間仍然有效', async t => {
  const doc = await make({ title: '數值重名', csv: Buffer.from('金额_元,金额_元,比例\n12500,12500,0.5'), body: withCard });
  const { page } = await open(t, 'docs');
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
  await page.goto(`${server().base}/?x=1#file/${doc.file}`);
  const sheet = page.locator('#sheet-out');
  await sheet.locator('tbody tr').first().waitFor();
  assert.deepEqual(await sheet.locator('.sort-btn').allTextContents(), ['金额_元', '金额_元', '比例'], '去掉單位後分不出來時保留原名');
  await sheet.locator('[data-col-fmt="1"]').click();
  assert.match(await text(page.locator('#dialog')), /金额_元（第 2 列）/);
  await page.locator('#dialog [name=k]').selectOption('text');
  await page.locator('#dialog').getByRole('button', { name: '套用', exact: true }).click();
  assert.deepEqual(await cells(sheet, 0), ['1.25 萬元', '12500', '50.00%']);
  await page.evaluate(() => { location.hash = 'docs'; });
  await page.waitForSelector('#docs-preview');
  await page.evaluate(h => { location.hash = h; }, `file/${doc.file}`);
  await sheet.locator('tbody tr').first().waitFor();
  assert.deepEqual(await cells(sheet, 0), ['1.25 萬元', '12500', '50.00%']);
});

ui('交互圖表：金額自動換單位，佔比用合計相除；原值、提示、附件頁設的格式和打印都一致', async t => {
  const doc = await make({ title: '圖表金額', csv: AMOUNTS, body: f => docBody(amounts(f)) });
  await publish(owner, doc.id);
  const { page, goto, writes } = await open(t, `doc/${doc.id}`);
  const c = page.locator('.kbc');
  await c.locator('.kbc-plot').waitFor();
  const figs = () => c.locator('.kbc-n').allTextContents();
  const items = () => c.locator('.kbc-items li').evaluateAll(l => Object.fromEntries(l.map(x => [x.querySelector('.kbc-item-name span').textContent, [x.querySelector('.kbc-pct').textContent, x.querySelector(':scope > span').textContent]])));
  const day = d => c.locator('select[data-k=day]').selectOption(d);
  assert.deepEqual(await items(), { 全票: ['25.00%', '1.00 萬元'], 优惠票: ['75.00%', '3.00 萬元'] });
  await day('2034-05-02');
  assert.equal((await items()).全票[0], '75.00%');
  await day('');
  assert.deepEqual([(await figs())[0], (await items()).全票], ['10.00 萬元', ['55.00%', '5.50 萬元']]);
  await day('2034-05-03');
  assert.deepEqual([(await figs()), (await items()).全票], [['0', '0', '0'], ['—', '0']]);
  await day('2034-05-04');
  assert.deepEqual(await figs(), ['無數據', '無數據', '無數據']);
  // 切換保留日期和路徑；原值不縮放、帶基礎單位
  await day('');
  await view(c, 'raw');
  assert.equal(await c.locator('select[data-k=day]').inputValue(), '');
  assert.deepEqual([(await figs())[0], (await items()).全票], ['100000 元', ['55.00%', '55000 元']]);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.numView), 'raw');
  await c.locator('.kbc-table > summary').click();
  assert.match(await text(c.locator('.kbc-table')), /5 月 1 日（週一） 10000 ?25\.00% 30000 ?75\.00% 40000 40000|5 月 1 日（週一） 30000 ?75\.00% 10000 ?25\.00% 40000 40000/);
  assert.match(await text(c.locator('.kbc-table')), /數值的單位：元/);
  await view(c, 'easy');
  assert.match(await text(c.locator('.kbc-table tbody tr').first()), /4\.00 萬元 4\.00 萬元$/);
  // 數字的提示：寫明是合計，比例給出分子和分母
  await c.locator('.kbc-items li', { hasText: '全票' }).hover();
  await page.locator('#value-tip').waitFor();
  assert.match(await tipText(page), /列 金额_元 原始合計 55000 元 顯示 5\.50 萬元 格式 金額 · 原始單位：元 · 按大小選單位 佔东区 55000 ÷ 100000 = 55\.00% 佔全月 55000 ÷ 100000 = 55\.00% 說明 CSV 中符合條件的行加總，不是單一儲存格/);
  // 數字的提示框會蓋住下面的柱子：直接移到柱子上也指得到
  await c.locator('.kbc-day[data-day="2034-05-01"]').hover();
  await c.locator('.kbc-tip').waitFor();
  assert.match(await text(c.locator('.kbc-tip')), /25\.00% 1\.00 萬元（10000 元） 全票.*分母：甲馆 › 东区 當日 4\.00 萬元（40000 元）/);

  // 打印沿用目前的顯示
  await page.context().addInitScript(() => { window.print = () => {}; });
  const print = async () => {
    await page.locator('#doc-actions summary', { hasText: '導出' }).click();
    const [w] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-act=print]').click()]);
    await w.waitForSelector('.kbc-items');
    const out = await text(w.locator('.kbc'));
    assert.equal(await w.locator('.num-view:visible').count(), 0);
    await w.close();
    return out;
  };
  assert.match(await print(), /10\.00 萬元.*5\.50 萬元/);
  await view(c, 'raw');
  assert.match(await print(), /100000 元.*55000 元/);

  // 附件頁對這一版設的格式，圖表也用；比例對合計不適用
  await goto(`file/${doc.file}`);
  const set = async (k, o = {}) => {
    await page.locator('#sheet-out [data-col-fmt="4"]').click();
    for (const [n, v] of Object.entries({ k, ...o })) await page.locator(`#dialog [name=${n}]`).selectOption(v);
    await page.locator('#dialog').getByRole('button', { name: '套用', exact: true }).click();
  };
  await set('money', { moneyIn: 'yuan', moneyOut: 'yuan' });
  await goto(`doc/${doc.id}`);
  await c.locator('.kbc-plot').waitFor();
  assert.equal((await figs())[0], '40,000.00 元');
  await goto(`file/${doc.file}`);
  await set('ratio');
  await goto(`doc/${doc.id}`);
  await c.locator('.kbc-plot').waitFor();
  assert.equal((await figs())[0], '4.00 萬元');
  assert.deepEqual(writes, []);
});

ui('下載和版本差異仍是原始內容；讀不到的附件沒有預覽數據', async t => {
  const doc = await make({ title: '數值原始', body: withCard });
  await publish(owner, doc.id);
  assert.equal((await owner.send(`/api/v1/files/${doc.file}/versions`, Buffer.from(String(TABLE).replace('258700000.000000', '258700000.000001')))).status, 201);
  const { page, goto } = await open(t, `file/${doc.file}`);
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#file-actions a[download]').click()]);
  assert.ok(readFileSync(await d.path()).includes(TABLE.subarray(3, 400)), '下載的內容沒有改');
  await page.locator('#file-actions [data-fact=diff]').click();
  await page.waitForFunction(() => /258700000/.test(document.querySelector('#fdiff-out').innerText));
  assert.match(await text(page.locator('#fdiff-out')), /258700000\.000000 258700000\.000001/);
  await page.route('**/api/v1/files/*/rows**', r => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found","message":"不存在"}}' }));
  await goto(`doc/${doc.id}`);
  await page.locator('[data-file-expand]').click();
  await page.waitForFunction(() => document.querySelector('.file-card-preview .notice'));
  assert.equal(await page.locator('.file-card-preview td').count(), 0);
});
