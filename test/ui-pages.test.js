// 後台每一頁都用真實瀏覽器打開一遍（繁、簡、英三種介面語言）：沒有腳本錯誤、沒有服務端 5xx、沒有整頁的錯誤提示，
// 而且頁面真的換成了該頁的內容。各頁表單的保存和回顯在 ui-knowledge、ui-docs、ui-runtime、ui-settings 和 public-qa-ui。
import assert from 'node:assert/strict';
import { uiSuite, PASSWORD } from './ui.js';

const { ui, open, login, ...u } = await uiSuite({ start: { env: { PUBLIC_QA_PORT: '0' } }, setup: async s => {
  for (const p of ['', '/usecases', '/usecases/nesting', '/usecases/scenarios']) assert.ok((await s.admin('POST', `/admin/api/seed${p}`)).status < 300, `示例資料 ${p}`);
} });
// 選單裡的每一頁由頁面自己列出來（新增的頁不用改這裡），另加帶參數才能打開的頁
const EXTRA = ['search?q=庫存', 'subjects?view=all', 'docs?folder=庫存', 'prompt?role=consumer', 'prompt?role=tracer', 'prompt?role=qa', 'subject/S-INV-0012', 'subject/S-INV-0016', 'item/A-0001', 'object/O-0001', 'doc/DOC-0001', 'doc/DOC-0004', 'doc-edit/DOC-0001', 'doc-edit/DOC-0004', 'file/FILE-0001', 'graph/S-INV-0012', 'code?q=order'];

for (const locale of ['zh-TW', 'zh-CN', 'en']) ui(`每一頁都打得開（${locale}）`, async t => {
  const context = await login({ password: PASSWORD }, { locale });
  t.after(() => context.close());
  const p = await open(t, 'dashboard', { context });
  const groups = await p.page.locator('#topnav a').evaluateAll(l => l.map(a => a.getAttribute('href').slice(1)));
  const pages = [];
  for (const g of groups) {
    await p.goto(g);
    pages.push(...await p.page.locator('#sidenav a').evaluateAll(l => l.map(a => a.getAttribute('href').slice(1))));
  }
  assert.ok(pages.length >= 28, `選單有 ${pages.length} 頁`);
  for (const h of [...pages, ...EXTRA]) {
    await p.goto(h);
    assert.deepEqual(await p.page.locator('#content > .notice.warn').allTextContents(), [], h);
    if (pages.includes(h)) assert.equal(await p.page.locator('#sidenav a[aria-current=page]').getAttribute('href'), `#${h}`);
    assert.deepEqual(p.errors, [], h);
  }
});
