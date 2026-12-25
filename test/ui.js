// 後台頁面的瀏覽器測試共用：啟動 Chromium 和真實服務、登入、打開頁面，記下頁面送出的寫入和腳本錯誤。
// 沒有瀏覽器時：本機跳過；CI 上算失敗，不能悄悄略過。安裝：npx playwright-core install --only-shell chromium
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startServer } from './helpers.js';

export const PASSWORD = 'test-admin-pass';

/**
 * 每個測試檔調用一次，啟動一個服務。setup(s) 在測試前跑一次（載入示例資料等）；start 傳給 startServer；
 * password 是管理員密碼（或由 s 取得密碼的函數）。返回的 server() 是 startServer 的結果，要在測試裡才能調用。
 */
export async function uiSuite({ start = {}, setup, password = PASSWORD } = {}) {
  let browser = null;
  let why = '';
  try { browser = await chromium.launch(); } catch (err) {
    if (process.env.CI) throw err;
    why = `沒有可用的 Chromium：${String(err.message).split('\n')[0]}`;
  }
  const u = { s: null, session: null };
  u.server = () => u.s;
  const ready = browser && (async () => {
    u.s = await startServer(start);
    await setup?.(u.s);
    const context = await u.login({ password: typeof password === 'function' ? await password(u.s) : password });
    u.session = await context.storageState();
    await context.close();
  })();
  ready?.catch(() => {}); // 失敗由第一個測試報出
  after(async () => {
    await browser?.close();
    await u.s?.close();
  });

  u.ui = (name, fn) => test(name, { skip: !browser && why, timeout: 90000 }, async t => { await ready; await fn(t); });

  /** 一個瀏覽器會話；body 是 { password } 或 { apiKey }，null 為沒有登入。 */
  u.login = async (body, options = {}) => {
    const context = await browser.newContext({ locale: 'zh-TW', viewport: { width: 1280, height: 900 }, ...options });
    context.setDefaultTimeout(10000);
    if (body) assert.equal((await context.request.post(`${u.s.base}/admin/api/login`, { data: body })).status(), 200);
    return context;
  };

  /**
   * 打開後台的一頁。每次用新的瀏覽器會話（以管理員登入），上一個測試存在瀏覽器裡的偏好不會帶過來。
   *   goto(hash) 整頁重新載入後打開（等同按 F5 再點進去），不寫 hash 就是目前這一頁；
   *   sent(method, path) 頁面送出過的寫入；errors 頁面的腳本錯誤，測試結束時必須是空的（expectErrors 除外）；
   *   submit(button, method, path) 點按鈕並等這次寫入，返回請求內容；不是 2xx 就把服務的說明報出來。
   */
  u.open = async (t, hash, { context = null } = {}) => {
    const own = context ? null : await u.login(null, { storageState: u.session });
    const page = await (context || own).newPage();
    const writes = [];
    const errors = [];
    page.on('pageerror', e => errors.push(e.stack || e.message));
    page.on('response', r => {
      const q = r.request();
      const p = new URL(r.url()).pathname;
      if (r.status() >= 500) errors.push(`${q.method()} ${p} 返回 ${r.status()}`);
      if (q.method() === 'GET') return;
      let body = null;
      try { body = q.postDataJSON(); } catch { /* 上傳的檔案不是 JSON */ }
      writes.push({ method: q.method(), path: p, body, status: r.status() });
    });
    t.after(async () => {
      await page.close();
      await own?.close();
      assert.deepEqual(errors, [], '頁面的腳本錯誤或服務端 5xx');
    });
    // render() 先放一個「載入中…」的面板，頁面取到資料後才換掉
    const settle = () => page.waitForFunction(() => { const c = document.querySelector('#content'); return c?.firstElementChild && !c.querySelector(':scope > .panel.panel-body.muted:only-child'); });
    const goto = async (to = hash) => {
      hash = to;
      await page.goto('about:blank');
      await page.goto(`${u.s.base}/#${to}`);
      await settle();
    };
    await goto();
    const match = p => x => (p instanceof RegExp ? p.test(x) : x === p);
    const sent = (method, path) => writes.filter(w => w.method === method && match(path)(w.path));
    const submit = async (button, method, path) => {
      const [res] = await Promise.all([
        page.waitForResponse(r => r.request().method() === method && match(path)(new URL(r.url()).pathname)),
        typeof button === 'string' ? page.click(button) : button.click()
      ]);
      assert.ok(res.ok(), `${method} ${new URL(res.url()).pathname} 返回 ${res.status()}：${await res.text()}\n送出：${res.request().postData()}`);
      try { return res.request().postDataJSON(); } catch { return null; }
    };
    const dialog = page.locator('#dialog-content');
    /** 等對話框打開；提交對話框的主按鈕，等寫入成功並且對話框關上。 */
    const opened = title => page.locator('#dialog[open] #dialog-title', title ? { hasText: title } : {}).waitFor();
    const confirm = async (method, path) => {
      const body = await submit('#dialog-action', method, path);
      await page.waitForSelector('#dialog', { state: 'hidden' });
      return body;
    };
    /** 對話框裡的提示：就在對話框內容裡，對話框沒有關上。 */
    const dialogError = async () => { const e = page.locator('#dialog[open] #dialog-content > .form-error'); await e.waitFor(); return (await e.textContent()).trim(); };
    const value = (name, root = '#dialog-content') => page.locator(`${root} [name="${name}"]`).inputValue();
    const fill = async (values, root = '#dialog-content') => { for (const [k, v] of Object.entries(values)) await page.fill(`${root} [name="${k}"]`, String(v)); };
    /** 標籤式輸入（主體、客體、標籤、文檔）：逐個輸入後按 Enter；chips 讀出目前有哪些。 */
    const chipBox = name => page.locator(`[data-chips="${name}"]`).last();
    const addChips = async (name, ...list) => { for (const v of list) { const i = chipBox(name).locator('input'); await i.fill(v); if (await i.inputValue()) await i.press('Enter'); } };
    const chips = name => chipBox(name).locator('.chip').evaluateAll(l => l.map(x => x.dataset.v));
    return { page, goto, settle, addChips, chips, writes, errors, sent, submit, dialog, opened, confirm, dialogError, value, fill };
  };
  return u;
}
