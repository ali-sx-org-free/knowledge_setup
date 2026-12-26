// 用例頁的原版和新版風格（docs/design/usecase-style.md），用真實瀏覽器走一遍：舊用例打開是原版，新用例是新版，
// 切換只影響自己，編輯器、草稿和歷史版本用同一條規則。舊用例是把時鐘撥到新版上線之前建立的。
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { PASSWORD, uiSuite } from './ui.js';

const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body.data; };
const http = (through, from) => ({ type: 'http', through, from });
const f = {};

const suite = await uiSuite({
  setup: async s => {
    const subject = async name => ok(await s.admin('POST', '/api/v1/subjects', { name, type: '系統', domain: 'ORD', definition: `${name}（測試用，虛構）`, owner: '示例團隊' })).id;
    f.apply = await subject('申請服務');
    f.notify = await subject('通知服務');
    const make = async input => {
      const d = ok(await s.admin('POST', '/api/v1/usecases', { domain: 'ORD', summary: `${input.title}的摘要。`, fields: { actor: '甲方', entry: '接口', trigger: 'POST /apply/v1/requests', goal: '完成申請', result: '返回申請編號' }, overview: '甲方提交，服務處理。', ...input }));
      ok(await s.admin('POST', `/api/v1/docs/${d.id}/publish`, { etag: d.etag, note: '第一版' }));
      return d.id;
    };
    const flow = child => [
      { steps: [
        { system: f.apply, text: '核對申請內容', via: http('POST /apply/v1/requests', '甲方'), code: ['code://apply-service/src/ApplyService.java#ApplyService.create'] },
        { usecase: child, text: '通知乙方' },
        { system: f.apply, text: '保存申請單' }
      ] },
      { id: '1a', name: '內容不完整', from: 1, then: 'end', steps: [{ system: f.apply, text: '退回給甲方' }] }
    ];
    ok(await s.admin('PUT', '/api/v1/code/repos/apply-service', { url: 'https://git.example.com/demo/apply-service' }));
    const child = title => ({ title, paths: [{ steps: [{ system: f.notify, text: '排隊發送' }, { system: f.notify, text: '發出短信' }] }] });
    const login = async () => ok(await s.call('POST', '/admin/api/login', { password: PASSWORD })); // 登入有時效，撥時鐘以後要重新登入
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T00:00:00Z') });
    try {
      await login();
      f.child = await make(child('通知一方'));
      f.old = await make({ title: '提交申請', paths: flow(f.child) });
      f.other = await make({ title: '撤回申請', paths: flow(f.child) });
      f.revised = await make({ title: '更正申請', paths: flow(f.child) });
    } finally { mock.timers.reset(); }
    await login();
    f.fresh = await make({ title: '查詢申請', paths: flow(f.child) });
  }
});
const { ui, open, server } = suite;
const PREFS = '/admin/api/prefs';
const doc = async (id, q = '') => ok(await server().admin('GET', `/api/v1/docs/${id}${q}`));
const SCENARIO = { name: '正常提交', requests: [{ name: '甲方提交', via: http('POST /apply/v1/requests', '甲方'), steps: ['1', '2', '3'], result: '申請編號', state: '等待乙方確認' }] };

/** 現在是哪一種風格：按鈕和正文要一致。 */
async function styleOn(p, { button = true } = {}) {
  await p.page.locator('.ucv, [data-ucc] .uc-main-head').first().waitFor();
  const v = await p.page.evaluate(() => ({ button: document.querySelector('#uc-style .active')?.dataset.ucStyle, classic: document.querySelectorAll('[data-ucc] .uc-main-head').length, modern: document.querySelectorAll('.ucv').length }));
  const style = v.classic ? 'classic' : 'new';
  assert.equal(v.classic + v.modern, 1, JSON.stringify(v));
  if (button) assert.equal(v.button, style);
  return style;
}
const choose = async (p, style) => { const body = await p.submit(`[data-uc-style=${style}]`, 'PUT', PREFS); await p.page.locator(style === 'new' ? '.ucv' : '[data-ucc] .uc-main-head').first().waitFor(); return body; };

ui('舊用例打開是原版：欄位卡、步驟和淺藍時序圖一次畫完，右欄都在；方框跳到步驟，子用例可以收起', async t => {
  const p = await open(t, `doc/${f.old}`);
  assert.equal(await styleOn(p), 'classic');
  const text = await p.page.locator('#doc-prose').innerText();
  for (const x of ['提交申請的摘要', '參與者', '返回申請編號', '甲方提交，服務處理', '核對申請內容', '1a 內容不完整', '退回給甲方']) assert.ok(text.includes(x), x);
  assert.deepEqual(await p.page.locator('.doc-side .panel h2').allInnerTexts().then(l => ['欄位', '標籤與關聯', '版本'].filter(x => !l.some(y => y.includes(x)))), []);
  assert.ok(await p.page.locator('.doc-side').isVisible());
  assert.equal(await p.page.locator('.uc-inc-box .uc-step:visible').count(), 2, '子用例預設展開一層');
  await p.page.click('.uc-toggle');
  assert.equal(await p.page.locator('.uc-inc-box .uc-step:visible').count(), 0);
  assert.equal(await p.page.evaluate(() => document.activeElement.className), 'uc-toggle', '焦點留在剛按的按鈕');
  await p.page.click('.uc-toggle');

  await p.page.click('[data-uc-view=sequence]');
  assert.equal(await p.page.locator('.seq-box').count(), 5, '主路徑、子用例和分支在同一張圖');
  assert.equal(await p.page.locator('.seq-box.main:not(.inner) rect').first().evaluate(e => getComputedStyle(e).fill), 'rgb(241, 247, 255)');
  await p.page.locator('.seq-frame').focus();
  await p.page.keyboard.press('Enter');
  assert.equal(await p.page.locator('.seq-box').count(), 3, '收起子用例');
  await p.goto();
  assert.equal(await p.page.locator('[data-uc-view=sequence].active').count(), 1, '重新打開還是時序圖');
  await p.page.click('.seq-box[data-goto=main-3]');
  await p.page.locator('#uc-step-main-3.flash').waitFor();
  assert.deepEqual(p.writes, [], '看用例不寫入');
});

ui('切換到新版：只存在自己的偏好裡，重新打開還在；別的用例、別的人和文檔都不變；切回來就回到預設', async t => {
  const before = await doc(f.old);
  const p = await open(t, `doc/${f.old}`);
  assert.deepEqual(await choose(p, 'new'), { usecaseStyle: { [f.old]: 'new' } });
  assert.equal(await styleOn(p), 'new');
  await p.goto();
  assert.equal(await styleOn(p), 'new');
  await p.goto(`doc/${f.other}`);
  assert.equal(await styleOn(p), 'classic');

  const { secret } = await server().keyFor('human', 'consumer', '另一位讀者');
  const context = await suite.login({ apiKey: secret });
  t.after(() => context.close());
  const reader = await open(t, `doc/${f.old}`, { context });
  assert.equal(await styleOn(reader), 'classic', '別人看到的不變');
  await choose(reader, 'new'); // 只讀的人也能選
  assert.equal(await styleOn(reader), 'new');

  await p.goto(`doc/${f.old}`);
  assert.deepEqual(await choose(p, 'classic'), { usecaseStyle: { [f.old]: null } });
  assert.equal(await styleOn(p), 'classic');
  await p.goto();
  assert.equal(await styleOn(p), 'classic');
  assert.deepEqual([...new Set(p.writes.map(w => `${w.method} ${w.path}`))], [`PUT ${PREFS}`]);
  const now = await doc(f.old);
  assert.deepEqual([now.etag, now.version, now.updatedAt], [before.etag, before.version, before.updatedAt]);
});

ui('新用例打開是新版，也能切到原版；別人發來的走法鏈接用新版打開，切到原版後地址不再帶走法', async t => {
  const p = await open(t, `doc/${f.fresh}`);
  assert.equal(await styleOn(p), 'new');
  await choose(p, 'classic');
  await p.goto();
  assert.equal(await styleOn(p), 'classic');
  await choose(p, 'new');
  await p.goto(`doc/${f.other}?way=1a`);
  assert.equal(await styleOn(p), 'new');
  assert.equal(p.sent('PUT', PREFS).length, 2, '打開鏈接不改偏好');
  await choose(p, 'classic');
  assert.equal(await styleOn(p), 'classic');
  assert.ok(!p.page.url().includes('way='));
});

ui('舊用例的修訂加上場景：編輯器和草稿換成新版，發布前讀者看到的還是原版；發布後預設新版，歷史版本仍是原版', async t => {
  const id = f.revised;
  // 場景的寫法取自一篇用同一個接口建立的用例
  const sample = ok(await server().admin('POST', '/api/v1/usecases', { title: '場景的寫法', domain: 'ORD', paths: [{ steps: [{ system: f.apply, text: '一步' }, { system: f.apply, text: '兩步' }, { system: f.apply, text: '三步' }] }], scenarios: [SCENARIO] }));
  const text = /## 場景\n[\s\S]*?(?=\n## |$)/.exec((await doc(sample.id, '?draft=1')).body)[0];

  const p = await open(t, `doc-edit/${id}`);
  await p.page.locator('#md-preview [data-ucc] .uc-main-head').waitFor();
  const src = await p.page.inputValue('#md-src');
  await p.page.fill('#md-src', `${src.replace(/\n## 場景\n[\s\S]*?(?=\n## |$)/, '\n').trimEnd()}\n\n${text}\n`);
  await p.page.locator('#md-preview .ucv').waitFor();
  assert.equal(await styleOn(p, { button: false }), 'new');
  await p.submit('#ed-save', 'PUT', `/api/v1/docs/${id}/draft`);

  await p.goto(`doc/${id}`);
  assert.equal(await styleOn(p), 'classic');
  await p.goto(`doc/${id}?draft=1`);
  assert.equal(await styleOn(p), 'new');
  const d = await doc(id, '?draft=1');
  ok(await server().admin('POST', `/api/v1/docs/${id}/publish`, { etag: d.etag, note: '加上場景' }));
  await p.goto(`doc/${id}`);
  assert.equal(await styleOn(p), 'new');
  await p.goto(`doc/${id}?version=1`);
  assert.equal(await styleOn(p), 'classic');
  // 切回原版：場景按正文的寫法列出來，不會少
  await p.goto(`doc/${id}`);
  await choose(p, 'classic');
  assert.ok((await p.page.locator('#doc-prose').innerText()).includes('等待乙方確認'));
});

ui('原版也能在窄窗口裡讀；文檔庫的預覽欄仍是新版', async t => {
  const p = await open(t, `doc/${f.old}?view=sequence`);
  await p.page.setViewportSize({ width: 390, height: 844 });
  await p.goto(`doc/${f.old}?view=sequence`);
  assert.equal(await styleOn(p), 'classic');
  assert.ok(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '頁面不橫向捲動');
  await p.page.setViewportSize({ width: 1600, height: 900 });
  await p.goto(`docs?sel=${f.old}`);
  await p.page.locator('.ucv').first().waitFor();
  assert.equal(await p.page.locator('[data-ucc]').count(), 0);
});
