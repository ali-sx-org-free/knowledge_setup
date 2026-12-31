// 交互圖表的畫面（docs/design/interactive-charts.md）：聯動、提示、鍵盤和觸摸、窄屏、只下載一次、固定附件版本、
// 局部的錯誤提示、編輯器插入、打印。數值和服務端規則在 charts.test.js。
import assert from 'node:assert/strict';
import { uiSuite } from './ui.js';
import { SAMPLE, SAMPLE_V2, chartConfig, docBody, fence, as, draftWithChart, publish } from './charts-fixture.js';

let owner;
const { ui, open, login, server } = await uiSuite({
  setup: async s => {
    assert.equal((await s.admin('POST', '/admin/api/seed')).status, 201);
    owner = await as(s, 'owner');
  }
});
const text = l => l.evaluate(el => el.innerText.replace(/\s+/g, ' ').trim());
const rows = c => c.locator('.kbc-row').evaluateAll(l => l.map(r => { const s = r.querySelector('select'); return [s.selectedOptions[0].textContent.split(' · ')[0], ...[...r.querySelectorAll('.kbc-figs b')].map(b => b.textContent)]; }));
const items = c => c.locator('.kbc-items li').evaluateAll(l => l.map(x => [x.querySelector('.kbc-item-name span').textContent, x.querySelector('.kbc-pct').textContent, x.querySelector(':scope > span').textContent]));
const col = (c, n) => c.locator(`.kbc-day[data-day="2032-04-${String(n).padStart(2, '0')}"]`);
// 內容一樣的 CSV 會合併成同一個附件：每篇文檔用不同的名稱，末尾加不同數目的空行（空行不算）
let made = 0;
const make = ({ csv = SAMPLE, ...o }) => draftWithChart(owner, { ...o, name: `${o.title}.csv`, csv: Buffer.concat([csv, Buffer.from('\n'.repeat(++made))]) });
const ready = page => page.waitForSelector('.kbc-plot');

ui('數值和聯動：下拉與點柱子同步，換日保留路徑，換一級重選二級，恢復預設；兩個圖表互不影響', async t => {
  const doc = await make({ title: '展館聯動', body: f => docBody(chartConfig(f), chartConfig(f, { title: '第二張', defaultSelection: { path: ['乙馆'] } })) });
  await publish(owner, doc.id);
  const { page } = await open(t, `doc/${doc.id}`);
  await page.waitForFunction(() => document.querySelectorAll('.kbc-plot').length === 2);
  const [a, b] = [page.locator('.kbc').nth(0), page.locator('.kbc').nth(1)];
  assert.deepEqual(await rows(a), [['4 月 1 日（週四）', '40 行', '50.00%'], ['甲馆', '20 行', '50.00%'], ['一区', '12 行', '60.00%', '30.00%']]);
  assert.deepEqual(await items(a), [['觸屏', '66.67%', '8 行'], ['按鍵', '25.00%', '3 行'], ['掃碼', '8.33%', '1 行']]);
  assert.match(await text(a), /2 個展館 · 3 個展館與展區組合.*有記錄 2 天/);
  // 點柱子 → 下拉跟著變，路徑保留
  await col(a, 2).click();
  assert.deepEqual(await rows(a), [['4 月 2 日（週五）', '24 行', '30.00%'], ['甲馆', '16 行', '66.67%'], ['一区', '8 行', '50.00%', '33.33%']]);
  assert.deepEqual((await items(a)).map(x => x[1]), ['0%', '50.00%', '50.00%']);
  assert.equal(await col(a, 2).getAttribute('aria-pressed'), 'true');
  assert.equal(await col(a, 1).getAttribute('aria-pressed'), 'false');
  // 下拉選日期 → 選中的柱子跟著變
  await a.locator('select[data-k=day]').selectOption('2032-04-03');
  assert.equal(await col(a, 3).getAttribute('aria-pressed'), 'true');
  assert.deepEqual((await rows(a)).slice(1), [['甲馆', '0 行', '0%'], ['一区', '0 行', '—', '0%']]);
  assert.deepEqual((await items(a)).map(x => x[1]), ['—', '—', '—']);
  // 換一級 → 重選二級；末級跟著變
  await a.locator('select[data-k=day]').selectOption('2032-04-01');
  await a.locator('select[data-k=l1]').selectOption({ index: (await a.locator('select[data-k=l1] option').allTextContents()).findIndex(x => x.startsWith('乙馆')) });
  assert.deepEqual((await rows(a)).slice(1), [['乙馆', '20 行', '50.00%'], ['一区', '20 行', '100.00%', '50.00%']]);
  assert.deepEqual((await items(a)).map(x => x[1]), ['0%', '0%', '100.00%']);
  // 全月、恢復預設
  await a.locator('[data-k=month]').click();
  assert.deepEqual((await rows(a))[0], ['全月', '80 行', '100.00%']);
  await a.locator('[data-k=reset]').click();
  assert.equal(await a.locator('[data-k=reset]').count(), 0);
  assert.equal((await rows(a))[0][1], '40 行');
  // 第二張從頭到尾沒有變
  assert.deepEqual((await rows(b)).map(x => x[0]), ['全月', '乙馆', '一区']);
});

ui('零、無數據、當日總量為 0：柱子、下拉、提示和圖例都有文字，不畫成滿柱', async t => {
  const doc = await make({ title: '展館零值' });
  await publish(owner, doc.id);
  const { page } = await open(t, `doc/${doc.id}`);
  await ready(page);
  const c = page.locator('.kbc');
  assert.deepEqual(await c.locator('.kbc-day').evaluateAll(l => l.slice(0, 6).map(x => [x.className.match(/is-(\w+)/)[1], x.querySelectorAll('.kbc-stack').length])), [['ok', 1], ['ok', 1], ['path_zero', 0], ['zero', 0], ['missing', 0], ['missing', 0]]);
  assert.equal(await c.locator('.kbc-day').count(), 30);
  assert.match(await text(c.locator('.kbc-key')), /選中的日期.*有數據，所選展區當日為 0.*無數據/);
  assert.match(await text(c), /已提供 4 天的數據，缺 26 天（4 月 5 日–4 月 30 日）/);
  await col(c, 4).click();
  assert.match(await text(c), /4 月 4 日 當日總量為 0/);
  assert.deepEqual((await rows(c)).slice(0, 2), [['4 月 4 日（週日）', '0 行', '0%'], ['甲馆', '0 行', '—']]);
  await col(c, 5).click();
  assert.match(await text(c), /4 月 5 日 無數據：這一天不在數據裡/);
  assert.deepEqual((await rows(c))[1], ['甲馆', '無數據', '—']);
  // 分類還在，切回有數據的日期就恢復
  await col(c, 1).click();
  assert.equal((await rows(c))[2][1], '12 行');
  // 表格是同一份數值
  await c.locator('.kbc-table > summary').click();
  assert.match(await text(c.locator('.kbc-table tbody tr').nth(0)), /4 月 1 日（週四） 8 ?66\.67% 3 ?25\.00% 1 ?8\.33% 12 40/);
  assert.match(await text(c.locator('.kbc-table tbody tr').nth(4)), /無數據/);
  await col(c, 2).click();
  assert.equal(await c.locator('.kbc-table').getAttribute('open'), '', '重畫後表格仍打開');
});

ui('提示：滑鼠移上去、鍵盤聚焦都看得到各項數量、佔比和分母；方向鍵移動、Enter 選取、Esc 關閉', async t => {
  const doc = await make({ title: '展館提示' });
  await publish(owner, doc.id);
  const { page } = await open(t, `doc/${doc.id}`);
  await ready(page);
  const c = page.locator('.kbc');
  const tip = c.locator('.kbc-tip');
  assert.ok(await tip.isHidden());
  await col(c, 2).hover();
  assert.match(await text(tip), /4 月 2 日（週五）.*0% 0 行 觸屏 50\.00% 4 行 按鍵 50\.00% 4 行 掃碼 分母：甲馆 › 一区 當日 8 行；佔當日全部 33\.33%/);
  await c.locator('.kbc-head h3').hover();
  assert.ok(await tip.isHidden());
  // 鍵盤：整張圖只有一個 Tab 停靠點
  assert.equal(await c.locator('.kbc-day[tabindex="0"]').count(), 1);
  await c.locator('select[data-k=l2]').focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab'); // 二級的數字、末級清單（一個停靠點）、柱子
  assert.equal(await page.evaluate(() => document.activeElement.dataset.day), '2032-04-01');
  assert.match(await text(tip), /66\.67% 8 行 觸屏/);
  await page.keyboard.press('ArrowRight');
  assert.match(await text(tip), /4 月 2 日/);
  await page.keyboard.press('Escape');
  assert.ok(await tip.isHidden());
  await page.keyboard.press('End');
  assert.match(await text(tip), /4 月 30 日.*無數據/);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.day), '2032-04-02', '選取後焦點還在這一天');
  assert.equal((await rows(c))[0][1], '24 行');
  assert.match(await c.locator('[role=status]').textContent(), /4 月 2 日（週五） · 甲馆 › 一区 · 8 行/);
  assert.match(await col(c, 3).getAttribute('aria-label'), /4 月 3 日.*甲馆 › 一区 當日 0，全部分類當日 16 行/);
});

ui('手機：圖表不撐寬頁面，長名稱換行，輕觸柱子選日期並顯示提示', async t => {
  const long = '一個特別特別長的互動方式名稱用來確認窄屏時會換行而不是把正文撐寬';
  const doc = await make({ title: '展館窄屏', body: f => { const c = chartConfig(f); c.dimensions[2].values[0].label = long; return docBody(c); } });
  await publish(owner, doc.id);
  const context = await login({ password: 'test-admin-pass' }, { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  const { page } = await open(t, `doc/${doc.id}`, { context });
  await ready(page);
  const c = page.locator('.kbc');
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(await wide() <= 0);
  await col(c, 2).tap();
  assert.equal((await rows(c))[0][1], '24 行');
  assert.match(await text(c.locator('.kbc-tip')), /4 月 2 日/);
  assert.ok(await wide() <= 0);
  const box = await c.boundingBox();
  for (const s of ['.kbc-tip', '.kbc-cols', '.kbc-items', '.kbc-row select']) { const b = await c.locator(s).first().boundingBox(); assert.ok(b.x >= box.x && b.x + b.width <= box.x + box.width + 1, s); }
  assert.ok((await c.locator('.kbc-item-name').first().boundingBox()).height > 30, '長名稱換行');
  assert.ok(await c.locator('.kbc-dl').isVisible());
});

ui('一萬多行、兩張圖同一個附件：只下載一次，連續切換不再請求、不錯位', async t => {
  const lines = ['day,venue,zone,mode,n'];
  const sum = {};
  for (let i = 0; i < 12000; i++) { const d = String((i % 30) + 1).padStart(2, '0'); lines.push(`2032-04-${d},v${i % 4},z${i % 3},0${(i % 3) + 1},${i % 7}`); if (i % 4 === 0 && i % 3 === 0) sum[d] = (sum[d] || 0) + (i % 7); }
  const doc = await make({ title: '展館一萬行', csv: Buffer.from(lines.join('\n')), body: f => docBody(chartConfig(f, { defaultSelection: { path: ['v0', 'z0'] } }), chartConfig(f, { title: '第二張', defaultSelection: undefined })) });
  await publish(owner, doc.id);
  const { page } = await open(t, 'doc/DOC-0001');
  const gets = [];
  page.on('request', r => { if (/\/files\/.+\/download/.test(r.url())) gets.push(r.url()); });
  await page.evaluate(h => { location.hash = h; }, `doc/${doc.id}`);
  await page.waitForFunction(() => document.querySelectorAll('.kbc-plot').length === 2);
  const c = page.locator('.kbc').first();
  await page.evaluate(() => { window.__same = true; });
  for (const [d, n] of Object.entries(sum)) {
    await c.locator('select[data-k=day]').selectOption(`2032-04-${d}`);
    assert.equal((await rows(c))[2][1], `${n} 行`, d);
    assert.equal(await c.locator('.kbc-day.is-on').getAttribute('data-day'), `2032-04-${d}`);
  }
  assert.equal(gets.length, 1);
  assert.equal(await page.evaluate(() => window.__same), true, '沒有整頁重載');
});

ui('附件換版：已發布的圖表和歷史版本讀當時的附件，頁面說明有新版本；修訂草稿讀新的', async t => {
  const doc = await make({ title: '展館換版' });
  await publish(owner, doc.id);
  assert.equal((await owner.send(`/api/v1/files/${doc.file}/versions`, SAMPLE_V2)).status, 201);
  const { page, goto } = await open(t, `doc/${doc.id}`);
  await ready(page);
  assert.equal((await rows(page.locator('.kbc')))[0][1], '40 行', '附件的新草稿不影響');
  // 附件頁的發布對話框說明圖表不會跟著變
  await goto(`file/${doc.file}?publish=1`);
  assert.match(await text(page.locator('#fpub-root')), new RegExp(`沒有已發布的文檔會跟著改變.*${doc.id} 的圖表固定用文檔發布時的版本`));
  assert.equal((await owner.call('POST', `/api/v1/files/${doc.file}/publish`, {})).status, 200);
  for (const hash of [`doc/${doc.id}`, `doc/${doc.id}?version=1`]) {
    await goto(hash);
    await ready(page);
    const c = page.locator('.kbc');
    assert.equal((await rows(c))[0][1], '40 行', hash);
    assert.match(await text(c.locator('.kbc-foot')), /v1 .*圖表固定用文檔發布時的 v1；附件現在是 v2/);
    assert.match(await c.locator('.kbc-dl').getAttribute('href'), /version=1$/);
  }
  await goto(`doc-edit/${doc.id}`);
  await ready(page);
  assert.equal((await rows(page.locator('#md-preview .kbc')))[0][1], '140 行');
});

ui('錯誤只影響那一塊：沒有權限、載入失敗可重試、配置不支持、數據有誤；內容一律按文字顯示', async t => {
  const evil = '<img src=x onerror="window.__xss=1">';
  const doc = await make({ title: '展館錯誤', csv: Buffer.from(String(SAMPLE).replaceAll('甲馆', evil)), body: f => docBody(chartConfig(f, { title: evil, defaultSelection: { path: [evil] }, dimensions: [{ column: 'venue', label: evil }, { column: 'zone' }, { column: 'mode' }] }), { ...chartConfig(f), kind: 'heatmap' }, chartConfig(f, { title: '列名不對', measure: { column: 'zone2' } })) });
  const { page, goto } = await open(t, `doc/${doc.id}`);
  await ready(page);
  const c = page.locator('.kbc');
  assert.match(await text(c.nth(0).locator('h3')), /^<img src=x onerror=/);
  await col(c.nth(0), 1).hover();
  assert.match(await text(c.nth(0).locator('.kbc-tip')), /<img src=x/);
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.equal(await c.locator('img').count(), 0);
  assert.match(await text(c.nth(1)), /圖表的配置有誤：不支持的圖表類型/);
  assert.match(await text(c.nth(2)), /圖表「列名不對」的數據有 1 個問題.*CSV 沒有列「zone2」/);
  assert.match(await text(page.locator('#doc-prose')), /圖表後的正文/);

  // 沒有權限：不顯示數據和下載入口；網絡錯誤：可以重試
  let status = 403;
  await page.route('**/api/v1/files/*/download**', r => (status ? r.fulfill({ status, body: '{}' }) : r.continue()));
  await goto(`doc/${doc.id}`);
  await page.waitForSelector('.kbc-failed');
  assert.match(await text(c.nth(0)), /數據不能顯示：附件不存在，或你沒有權限/);
  assert.equal(await c.nth(0).locator('a, .kbc-plot, [data-k=retry]').count(), 0);
  assert.match(await text(page.locator('#doc-prose')), /圖表後的正文/);
  status = 429;
  await goto(`doc/${doc.id}`);
  await page.waitForSelector('[data-k=retry]');
  status = 0;
  await c.nth(0).locator('[data-k=retry]').click();
  await ready(page);
  assert.match(await text(c.nth(0)), /80/);
});

ui('編輯器：插入交互圖表按 CSV 猜好各列，邊改邊預覽，插入後能再改；保存後正文就是這份配置', async t => {
  const doc = await make({ title: '展館編輯', body: f => docBody().replace('圖表前的正文。', `圖表前的正文。\n\n[[${f}]]`) });
  const { page, submit } = await open(t, `doc-edit/${doc.id}`);
  const src = page.locator('#md-src');
  await page.waitForSelector('#md-preview .file-card');
  await src.evaluate(ta => { const i = ta.value.indexOf('\n\n## 詳細說明'); ta.focus(); ta.setSelectionRange(i, i); });
  await page.locator('[data-tool=chart]').click();
  const dlg = page.locator('#dialog');
  await dlg.locator('.kbe-preview .kbc-plot').waitFor();
  assert.deepEqual(await dlg.locator('select[name=dateColumn], select[name=measure], select[name^=dim]').evaluateAll(l => l.map(x => [x.name, x.value])), [['dateColumn', 'day'], ['measure', 'n'], ['dim0', 'venue'], ['dim1', 'zone'], ['dim2', 'mode']]);
  assert.equal(await dlg.locator('select[name=month]').inputValue(), '2032-04');
  await dlg.locator('input[name=title]').fill('每日互動');
  await dlg.locator('input[name=unit]').fill('次');
  await dlg.locator('input[name=label0]').fill('展館');
  await dlg.locator('details[data-names="2"] summary').click();
  for (const [code, name] of [['01', '觸屏'], ['02', '按鍵'], ['03', '掃碼']]) await dlg.getByLabel(`${code} 的名稱`).fill(name);
  await dlg.getByLabel('03 上移').click();
  await dlg.locator('select[name=day]').selectOption('2032-04-02');
  await dlg.locator('select[name=path0]').selectOption('=甲馆');
  await page.waitForFunction(() => document.querySelector('.kbe-preview .kbc-n')?.textContent === '24 次');
  assert.deepEqual((await items(dlg)).map(x => x[0]).sort(), ['按鍵', '掃碼', '觸屏'].sort());
  // 選了同一列兩次：說明原因，不能插入
  await dlg.locator('select[name=dim1]').selectOption('venue');
  await dlg.getByRole('button', { name: '插入', exact: true }).click();
  assert.match(await text(dlg.locator('.form-error')), /列「venue」用了兩次/);
  await dlg.locator('select[name=dim1]').selectOption('zone');
  await dlg.getByRole('button', { name: '插入', exact: true }).click();
  await page.waitForSelector('#md-preview .kbc-plot');
  const value = await src.inputValue();
  const cfg = JSON.parse(value.match(/```kb-chart\n([\s\S]*?)\n```/)[1]);
  assert.equal(cfg.source.attachment, doc.file);
  assert.equal(cfg.title, '每日互動');
  assert.deepEqual(cfg.dimensions[2].values.map(v => v.code).length, 3);
  assert.equal(cfg.measure.unit, '次');
  assert.match(value, /```\n\n## 詳細說明/);
  // 改這一個：在原位替換，其餘正文不動
  await page.locator('#md-preview [data-k=edit]').click();
  await dlg.locator('.kbe-preview .kbc-plot').waitFor();
  assert.equal(await dlg.locator('input[name=title]').inputValue(), '每日互動');
  await dlg.locator('input[name=title]').fill('每日互動（改）');
  await page.waitForFunction(() => document.querySelector('.kbe-preview .kbc h3')?.textContent === '每日互動（改）');
  // 預覽裡數字的提示框蓋得到對話框的按鈕，但不能擋住它
  await dlg.locator('.kbe-preview .kbc-items li').first().hover();
  await page.locator('#value-tip').waitFor();
  assert.equal(await page.evaluate(() => {
    const r = document.querySelector('#dialog-action').getBoundingClientRect();
    Object.assign(document.querySelector('#value-tip').style, { left: `${r.left - 60}px`, top: `${r.top - 40}px` });
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).id;
  }), 'dialog-action');
  await dlg.getByRole('button', { name: '更新', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#md-preview .kbc h3')?.textContent === '每日互動（改）');
  assert.equal(await src.inputValue(), value.replace('"每日互動"', '"每日互動（改）"'));
  const sent = await submit('#ed-save', 'PUT', `/api/v1/docs/${doc.id}/draft`);
  assert.match(sent.body, /每日互動（改）/);
});

ui('打印：保留標題、選中條件、數值和來源，不帶控件；歷史、列表預覽也畫得出圖表', async t => {
  const doc = await make({ title: '展館打印' });
  await publish(owner, doc.id);
  const { page, goto } = await open(t, `doc/${doc.id}`);
  await ready(page);
  await col(page.locator('.kbc'), 2).click();
  await page.locator('#doc-actions summary', { hasText: '導出' }).click();
  await page.context().addInitScript(() => { window.print = () => {}; });
  const [w] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-act=print]').click()]);
  await w.waitForSelector('.kbc-items');
  const out = await text(w.locator('.kbc'));
  for (const x of [/展館互動記錄/, /2032 年 4 月/, /4 月 2 日（週五）/, /甲馆/, /24 行/, /50\.00%/, /數據：展館打印\.csv FILE-\d+ v1/]) assert.match(out, x);
  assert.equal(await w.locator('.kbc select:visible, .kbc button.text-btn:visible, .kbc-dl:visible').count(), 0);
  await w.close();
  await goto(`docs?sel=${doc.id}`);
  await page.waitForSelector('.preview-prose .kbc-plot');
});
