// 後台的主體重要性：沒有評級的不顯示；列表、主體頁、編輯、批量和導航欄都能看、能改（docs/api/subject-importance.md）。
import assert from 'node:assert/strict';
import { uiSuite } from './ui.js';

const u = await uiSuite();
const { ui, open } = u;
const V1 = '/api/v1';
let n = 0;
const api = async (method, p, body) => { const r = await u.s.admin(method, V1 + p, body); assert.ok(r.status < 300, `${method} ${p} ${r.status} ${JSON.stringify(r.body)}`); return r.body.data; };
const subject = (body = {}) => api('POST', '/subjects', { name: `評級主體 ${++n}`, type: '指標', domain: 'INV', definition: '定義', owner: '甲', ...body });
const graded = async id => (await api('GET', `/subjects/${id}`)).subject.importance;
const saved = page => page.waitForResponse(r => r.request().method() === 'PATCH' && r.ok());

ui('沒有評級的主體：列表、預覽和主體頁都不顯示等級；只讀的人連欄位也看不到', async t => {
  const s = await subject();
  const p = await open(t, `subjects?view=all&ids=${s.id}`);
  await p.page.locator('#ws-preview h2').waitFor();
  assert.equal(await p.page.locator('.badge.imp').count(), 0);
  await p.goto(`subject/${s.id}`);
  assert.equal(await p.page.locator('.badge.imp').count(), 0);
  assert.equal((await p.page.textContent('[data-field=importance]')).replace('✎', '').trim(), '設定等級');
  const key = (await u.s.keyFor('human', 'consumer', '讀者')).secret;
  const context = await u.login({ apiKey: key });
  t.after(() => context.close());
  const reader = await open(t, `subject/${s.id}`, { context });
  assert.equal(await reader.page.locator('[data-field=importance]').count(), 0);
  await api('PATCH', `/subjects/${s.id}`, { importance: 'A' });
  await reader.goto();
  assert.equal((await reader.page.textContent('[data-field=importance]')).trim(), 'A', '評過的，只讀的人也看得到');
});

ui('主體頁行內評級：滑鼠選好就保存；鍵盤按方向鍵不保存，按 Enter 才保存，Esc 取消', async t => {
  const s = await subject();
  const p = await open(t, `subject/${s.id}`);
  const box = '#subject-info select.inline-input';
  await p.page.click('#subject-info [data-inline=importance]');
  await Promise.all([saved(p.page), p.page.selectOption(box, 'B')]);
  await p.page.locator('.title-chips .imp-B', { hasText: '重要性 B' }).waitFor();
  assert.equal(await graded(s.id), 'B');
  const sent = () => p.sent('PATCH', `${V1}/subjects/${s.id}`).length;
  const before = sent();
  await p.page.click('#subject-info [data-inline=importance]');
  await p.page.focus(box);
  await p.page.keyboard.press('ArrowDown');
  await p.page.keyboard.press('ArrowDown');
  assert.equal(await p.page.inputValue(box), 'D');
  await p.page.keyboard.press('Escape');
  await p.page.locator(box).waitFor({ state: 'detached' });
  assert.equal(sent(), before, '方向鍵和 Esc 都不寫入');
  await p.page.click('#subject-info [data-inline=importance]');
  await p.page.focus(box);
  await p.page.keyboard.press('ArrowDown');
  await Promise.all([saved(p.page), p.page.keyboard.press('Enter')]);
  await p.page.locator('.title-chips .imp-C').waitFor();
  assert.equal(await graded(s.id), 'C');
  await p.page.click('#subject-info [data-inline=importance]');
  await Promise.all([saved(p.page), p.page.selectOption(box, '')]);
  await p.page.locator('.title-chips .imp').waitFor({ state: 'detached' });
  assert.equal(await graded(s.id), null, '選「不評級」就清除');
});

ui('主體列表：行內改等級、按重要性排序和分組、導航欄篩選帶數量', async t => {
  const list = [await subject({ importance: 'C' }), await subject(), await subject({ importance: 'Other' }), await subject({ importance: 'A' })];
  const ids = list.map(x => x.id);
  const hash = `subjects?view=all&ids=${ids.join(',')}`;
  const p = await open(t, hash);
  await p.page.click(`tr[data-id="${ids[1]}"] td[data-edit=importance]`);
  await Promise.all([saved(p.page), p.page.selectOption('.ws-inline', 'B')]);
  await p.page.locator(`tr[data-id="${ids[1]}"] .imp-B`).waitFor();
  assert.equal(await graded(ids[1]), 'B');
  const order = () => p.page.$$eval('tr.ws-row', rows => rows.map(r => r.dataset.id));
  await Promise.all([p.page.waitForResponse(r => r.url().includes('sort=-importance')), p.page.click('.ws-th[data-sort=importance]')]);
  await p.page.waitForFunction(id => document.querySelector('tr.ws-row')?.dataset.id === id, ids[3]);
  assert.deepEqual(await order(), [ids[3], ids[1], ids[0], ids[2]], '第一次點表頭就是 A 在最前，Other 在後');
  await p.goto(`${hash}&group=importance`);
  await p.page.locator('.ws-group-row').first().waitFor();
  assert.deepEqual(await p.page.$$eval('.ws-group-row', rows => rows.map(r => r.textContent.trim())), ['A 1', 'B 1', 'C 1', 'Other（其他領域） 1']);
  await p.goto(hash);
  const item = v => p.page.locator(`.ws-item[data-g=importance][data-v=${v}]`);
  assert.deepEqual(await Promise.all(['A', 'B', 'C', 'D', 'Other', 'none'].map(async v => (await item(v).locator('.ws-n').textContent()))), ['1', '1', '1', '0', '1', '0']);
  await item('A').click();
  await p.page.waitForFunction(() => document.querySelectorAll('tr.ws-row').length === 1);
  assert.deepEqual(await order(), [ids[3]]);
  assert.match(p.page.url(), /importance=A/);
});

ui('批量評級先預覽再提交，可撤銷；新增和編輯主體時可以選等級', async t => {
  const ids = [(await subject()).id, (await subject({ importance: 'D' })).id];
  const p = await open(t, `subjects?view=all&ids=${ids.join(',')}`);
  await p.page.check('#ws-all');
  await p.page.click('#ws-bulk details summary');
  await p.page.click('#ws-bulk [data-bulk=importance]');
  await p.opened();
  await p.page.click('#dialog-action');
  assert.ok(await p.dialogError(), '沒有選等級時不提交，免得誤清');
  await p.page.selectOption('#dialog-content [name=importance]', 'A');
  await p.page.locator('#batch-plan', { hasText: '將修改 2 個' }).waitFor();
  assert.match(await p.page.textContent('#batch-plan'), /重要性：— → A[\s\S]*重要性：D → A/);
  await Promise.all([p.page.waitForResponse(r => r.url().endsWith('/subjects/batch') && !r.request().postDataJSON().dryRun && r.ok()), p.page.click('#dialog-action')]);
  await p.page.waitForSelector('#dialog', { state: 'hidden' });
  assert.deepEqual(await Promise.all(ids.map(graded)), ['A', 'A']);
  await p.submit('#toast .toast-action', 'POST', `${V1}/subjects/batch/undo`);
  assert.deepEqual(await Promise.all(ids.map(graded)), [null, 'D']);

  await p.goto(`subject/${ids[1]}`);
  await p.page.keyboard.press('e');
  await p.opened(ids[1]);
  assert.equal(await p.value('importance'), 'D');
  await p.fill({ definition: '只改定義' });
  assert.ok(!('importance' in await p.confirm('PATCH', `${V1}/subjects/${ids[1]}`)), '沒動等級就不送');
  assert.equal(await graded(ids[1]), 'D');
  await p.goto('subjects');
  await p.page.click('#add-subject');
  await p.opened();
  await p.fill({ name: '新增時評級', definition: '定義' });
  await p.page.selectOption('#dialog-content [name=importance]', 'Other');
  const body = await p.confirm('POST', `${V1}/subjects`);
  assert.equal(body.importance, 'Other');
});
