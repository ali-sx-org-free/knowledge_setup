// 後台「知識庫」和「治理」的表單，用真實瀏覽器連真實服務走一遍：填寫 → 提交 → 重新載入核對，出錯時看提示和已填的內容。
// 共用部分（啟動、登入、記下寫入和腳本錯誤）在 test/ui.js；每項結束時頁面不能有腳本錯誤。
import assert from 'node:assert/strict';
import { uiSuite, PASSWORD } from './ui.js';

const { ui, open, login, ...u } = await uiSuite({ setup: async s => { await s.admin('POST', '/admin/api/seed'); } });
const V1 = '/api/v1';
let n = 0;
const api = async (method, path, body) => {
  const r = await u.server().admin(method, V1 + path, body);
  assert.ok(r.status < 300, `${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const subject = (body = {}) => api('POST', '/subjects', { name: `測試主體 ${++n}`, type: '指標', domain: 'INV', definition: '原來的定義', owner: '甲', errorCost: 3, ...body });
const card = async id => (await api('GET', `/subjects/${id}`));
const assertion = (id, body = {}) => api('POST', `/subjects/${id}/assertions`, { type: '規則', content: `測試斷言 ${++n}`, evidence: { objectIds: ['O-0001'] }, ...body });
const item = id => api('GET', `/items/${id}`);
const pick = (obj, keys) => Object.fromEntries(keys.map(k => [k, obj[k]]));

ui('登入：密碼錯了在登入框裡說明，改對後進後台；登出後回到登入框', async t => {
  const context = await login(null);
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${u.server().base}/`);
  await page.fill('#login-form [name=secret]', '錯的密碼');
  await page.click('#login-form button[type=submit]');
  await page.locator('#login-error').waitFor();
  assert.ok((await page.textContent('#login-error')).trim());
  await page.fill('#login-form [name=secret]', PASSWORD);
  await page.click('#login-form button[type=submit]');
  await page.locator('#login').waitFor({ state: 'hidden' });
  await page.waitForSelector('.stat');
  await page.goto(`${u.server().base}/#account`);
  await page.click('#logout');
  await page.locator('#login').waitFor();
});

ui('新增主體：每個欄位都存下來；再編輯，對話框裡是剛才存的，改過的也都在', async t => {
  const p = await open(t, 'subjects');
  await p.page.click('#add-subject');
  await p.opened();
  await p.fill({ name: '在途庫存', definition: '已發貨、未入庫', owner: '王小明', errorCost: 5, tags: '口徑, 測試標籤' });
  await p.page.selectOption('#subject-type', '業務對象');
  await p.page.selectOption('#dialog-content [name=domain]', 'WMS');
  await p.confirm('POST', `${V1}/subjects`);
  await p.page.waitForURL(/#subject\/S-WMS-\d+$/);
  const id = p.page.url().split('/').at(-1);
  const keys = ['name', 'type', 'domain', 'definition', 'owner', 'errorCost', 'tags'];
  assert.deepEqual(pick((await card(id)).subject, keys), { name: '在途庫存', type: '業務對象', domain: 'WMS', definition: '已發貨、未入庫', owner: '王小明', errorCost: 5, tags: ['口徑', '測試標籤'] });

  const edit = async () => { await p.goto(`subject/${id}`); await p.page.click('#page-actions details.menu summary >> nth=0'); await p.page.click('#edit-subject'); await p.opened(id); };
  await edit();
  for (const [k, v] of Object.entries({ name: '在途庫存', type: '業務對象', domain: 'WMS', definition: '已發貨、未入庫', owner: '王小明', errorCost: '5', tags: '口徑, 測試標籤', expiryDays: '' })) assert.equal(await p.value(k), v, k);
  await p.fill({ name: '在途庫存（調撥）', definition: '調撥單已發出、未入庫', owner: '李小華', errorCost: 2, tags: '測試標籤', expiryDays: 45 });
  await p.confirm('PATCH', `${V1}/subjects/${id}`);
  await edit();
  for (const [k, v] of Object.entries({ name: '在途庫存（調撥）', definition: '調撥單已發出、未入庫', owner: '李小華', errorCost: '2', tags: '測試標籤', expiryDays: '45' })) assert.equal(await p.value(k), v, k);
  await p.fill({ expiryDays: '' });
  assert.strictEqual((await p.confirm('PATCH', `${V1}/subjects/${id}`)).expiryDays, null);
  await edit();
  assert.equal(await p.value('expiryDays'), '');
});

ui('新增主體：名稱留空時對話框裡說明原因、已填的還在；勾「連續新增」保留領域和負責人', async t => {
  const p = await open(t, 'subjects');
  await p.page.click('#add-subject');
  await p.fill({ definition: '先填了定義', owner: '王小明' });
  await p.page.selectOption('#dialog-content [name=domain]', 'ORD');
  await p.page.click('#dialog-action');
  assert.ok(await p.dialogError());
  assert.equal(await p.value('definition'), '先填了定義');
  await p.fill({ name: '連續新增一' });
  await p.page.check('#dialog-content [name=continue]');
  await p.submit('#dialog-action', 'POST', `${V1}/subjects`);
  await p.page.waitForFunction(() => document.querySelector('#dialog-content [name=name]').value === '');
  assert.deepEqual([await p.value('domain'), await p.value('owner'), await p.value('definition')], ['ORD', '王小明', '']);
  assert.equal(await p.page.locator('#dialog-content .form-error').count(), 0, '成功後不留著上一次的錯誤');
  await p.page.uncheck('#dialog-content [name=continue]');
  await p.fill({ name: '連續新增二' });
  const second = await p.confirm('POST', `${V1}/subjects`);
  assert.deepEqual(pick(second, ['name', 'domain', 'owner', 'definition']), { name: '連續新增二', domain: 'ORD', owner: '王小明', definition: '' });
});

ui('別名：從主體頁新增，指向兩個主體；再編輯只改名稱，指向不變', async t => {
  const a = await subject();
  const b = await subject();
  const p = await open(t, `subject/${a.id}`);
  await p.page.click('#add-alias-inline');
  await p.opened();
  assert.equal(await p.value('aliasOf'), a.id);
  assert.equal(await p.page.isVisible('#dialog-content [name=definition]'), false, '別名沒有定義');
  await p.fill({ name: `別名 ${++n}`, aliasOf: `${a.id}, ${b.id}` });
  await p.confirm('POST', `${V1}/subjects`);
  await p.page.waitForURL(u2 => /#subject\/S-INV-\d+$/.test(u2.href) && !u2.href.endsWith(a.id));
  const id = p.page.url().split('/').at(-1);
  assert.deepEqual((await card(id)).alias.targets.map(x => x.id), [a.id, b.id]);
  await p.goto(`subjects?view=all&type=${encodeURIComponent('別名')}&ids=${id}`);
  await p.page.locator('tr.ws-row').first().focus();
  await p.page.keyboard.press('e');
  await p.opened(id);
  assert.equal(await p.page.isVisible('#dialog-content [name=definition]'), false, '別名頁不顯示定義和負責人，編輯時也不該讓人填');
  await p.fill({ name: '改過的別名' });
  assert.deepEqual(await p.confirm('PATCH', `${V1}/subjects/${id}`), { name: '改過的別名' });
  const after = await card(id);
  assert.equal(after.subject.name, '改過的別名');
  assert.deepEqual(after.alias.targets.map(x => x.id), [a.id, b.id]);
});

ui('主體頁行內修改：定義、負責人、出錯代價、標籤按 Enter 保存，Esc 不保存', async t => {
  const s = await subject();
  const p = await open(t, `subject/${s.id}`);
  const edit = async (field, text, key) => { await p.page.click(`#subject-info [data-inline=${field}]`); await p.page.fill('#subject-info .inline-input', text); if (key === 'Enter') await Promise.all([p.page.waitForResponse(r => r.request().method() === 'PATCH'), p.page.keyboard.press('Enter')]); else await p.page.keyboard.press(key); await p.page.locator('#subject-info .inline-input').waitFor({ state: 'detached' }); await p.settle(); };
  await edit('definition', '行內改的定義', 'Enter');
  await edit('owner', '乙', 'Enter');
  await edit('errorCost', '4', 'Enter');
  await edit('tags', '標籤一、標籤二', 'Enter');
  await edit('owner', '不要保存', 'Escape');
  assert.deepEqual(pick((await card(s.id)).subject, ['definition', 'owner', 'errorCost', 'tags']), { definition: '行內改的定義', owner: '乙', errorCost: 4, tags: ['標籤一', '標籤二'] });
  await p.goto();
  assert.match(await p.page.textContent('#subject-info'), /行內改的定義[\s\S]*乙[\s\S]*4 \/ 5[\s\S]*標籤一\s*標籤二/);
});

ui('主體列表行內修改：出錯代價和負責人', async t => {
  const s = await subject();
  const p = await open(t, `subjects?view=all&ids=${s.id}`);
  await p.page.click('.ws-cols summary');
  await p.page.check('#ws-cols [data-col=errorCost]');
  for (const [col, text] of [['errorCost', '5'], ['owner', '丙']]) {
    await p.page.click(`tr[data-id="${s.id}"] td[data-edit=${col}]`);
    await p.page.fill('.ws-inline', text);
    await Promise.all([p.page.waitForResponse(r => r.request().method() === 'PATCH' && r.ok()), p.page.keyboard.press('Enter')]);
    await p.page.locator('.ws-inline').waitFor({ state: 'detached' });
  }
  assert.deepEqual(pick((await card(s.id)).subject, ['errorCost', 'owner']), { errorCost: 5, owner: '丙' });
});

ui('新增斷言：類型、內容、結構化值、多個證據和來源都存下來；內容留空時說明原因', async t => {
  const s = await subject();
  for (const objectId of ['O-0001', 'O-0002', 'O-0003']) await api('POST', `/subjects/${s.id}/bindings`, { objectId });
  const p = await open(t, `subject/${s.id}`);
  await p.page.click('#new-menu summary');
  await p.page.click('#add-assertion');
  await p.opened();
  await p.page.selectOption('#dialog-content [name=type]', '約束');
  await p.fill({ key: 'reserve.ttl', value: '30m', sourceRef: '評審記錄 12' });
  await p.page.click('#dialog-action');
  assert.ok(await p.dialogError());
  assert.equal(await p.value('key'), 'reserve.ttl');
  await p.fill({ content: '超時自動釋放' });
  await p.page.selectOption('#dialog-content [name=objectIds]', ['O-0001', 'O-0003']);
  await p.confirm('POST', `${V1}/subjects/${s.id}/assertions`);
  const [a] = (await card(s.id)).assertions;
  assert.deepEqual({ type: a.type, content: a.content, structured: a.structured, level: a.level, objectIds: a.validity.evidence.objectIds, sourceRef: a.validity.evidence.sourceRef },
    { type: '約束', content: '超時自動釋放', structured: { key: 'reserve.ttl', value: '30m' }, level: 'L1', objectIds: ['O-0001', 'O-0003'], sourceRef: '評審記錄 12' });
  await p.settle();
  assert.match(await p.page.textContent('#subject-assertion-table'), /超時自動釋放/);
});

ui('綁定客體、新增關係：選的客體、類型、兩端、證據和來源都存下來', async t => {
  const a = await subject();
  const b = await subject();
  const p = await open(t, `subject/${a.id}`);
  await p.page.click('#new-menu summary');
  await p.page.click('#add-binding');
  await p.opened();
  await p.page.selectOption('#dialog-content [name=objectId]', 'O-0004');
  await p.fill({ note: '以配置中心為準' });
  await p.confirm('POST', `${V1}/subjects/${a.id}/bindings`);
  await p.settle();
  await p.page.click('#new-menu summary');
  await p.page.click('#add-relation');
  await p.opened();
  assert.match(await p.value('from'), new RegExp(`^${a.id}`));
  await p.page.selectOption('#dialog-content [name=type]', '計算自');
  await p.fill({ to: `${b.id} ${b.name}`, sourceRef: '設計文檔 v2' });
  await p.page.selectOption('#dialog-content [name=objectIds]', ['O-0001', 'O-0002']);
  await p.confirm('POST', `${V1}/relations`);
  const c = await card(a.id);
  assert.deepEqual(c.bindings.map(x => x.object.id), ['O-0004']);
  assert.equal((await item(c.bindings[0].id)).note, '以配置中心為準');
  const [r] = c.relations.outgoing;
  assert.deepEqual({ type: r.type, to: r.to.id, objectIds: r.validity.evidence.objectIds, sourceRef: r.validity.evidence.sourceRef }, { type: '計算自', to: b.id, objectIds: ['O-0001', 'O-0002'], sourceRef: '設計文檔 v2' });
});

ui('登記客體：欄位都存下來；改可用 Action；標記下線要寫原因', async t => {
  const p = await open(t, 'objects');
  await p.page.click('#add-object');
  await p.opened();
  await p.fill({ name: '表字段 orders.status', kind: '表字段', locator: 'orders.status', description: '訂單狀態' });
  await p.page.selectOption('#dialog-content [name=actionIds]', ['ACT-0001', 'ACT-0002']);
  await p.confirm('POST', `${V1}/objects`);
  const o = (await api('GET', '/objects')).find(x => x.locator === 'orders.status');
  assert.deepEqual(pick(o, ['name', 'category', 'kind', 'description', 'actionIds']), { name: '表字段 orders.status', category: '數字', kind: '表字段', description: '訂單狀態', actionIds: ['ACT-0001', 'ACT-0002'] });
  await p.goto(`object/${o.id}`);
  await p.page.click('#edit-actions');
  await p.opened(o.id);
  assert.deepEqual(await p.page.locator('#dialog-content [name=actionIds]').evaluate(e => [...e.selectedOptions].map(x => x.value)), ['ACT-0001', 'ACT-0002']);
  await p.page.selectOption('#dialog-content [name=actionIds]', ['ACT-0003']);
  await p.confirm('PATCH', `${V1}/objects/${o.id}`);
  await p.settle();
  await p.page.click('[data-op=offline]');
  await p.opened(o.id);
  await p.fill({ reason: '表已刪除' });
  await p.confirm('PATCH', `${V1}/objects/${o.id}`);
  assert.deepEqual(pick(await api('GET', `/objects/${o.id}`), ['status', 'offlineReason', 'actionIds']), { status: '下線', offlineReason: '表已刪除', actionIds: ['ACT-0003'] });
});

ui('條目操作：補證據、確認（說明和有效期）、反饋有誤、判定失效（原因和替代者）', async t => {
  const s = await subject();
  const a = await assertion(s.id, { evidence: undefined });
  const b = await assertion(s.id);
  const p = await open(t, `item/${a.id}`);
  const op = async (name, fn, path) => { await p.page.click(`#content [data-op=${name}]`); await p.opened(a.id); await fn(); const body = await p.confirm('POST', path); await p.settle(); return body; };
  await op('evidence', async () => { await p.page.selectOption('#dialog-content [name=objectIds]', ['O-0001', 'O-0004']); await p.fill({ sourceRef: '評審 7' }); }, `${V1}/items/${a.id}/evidence`);
  let v = (await item(a.id)).validity;
  assert.deepEqual([v.level, v.evidence.objectIds, v.evidence.sourceRef], ['L1', ['O-0001', 'O-0004'], '評審 7']);
  await op('confirm', () => p.fill({ note: '已對照文檔', expiryDays: 10 }), `${V1}/items/${a.id}/confirm`);
  v = (await item(a.id)).validity;
  assert.equal(v.level, 'L0');
  assert.equal(Math.round((Date.parse(v.expiresAt) - Date.parse(v.verifiedAt)) / 86400000), 10);
  assert.equal(v.history.at(-1).note, '已對照文檔');
  await p.page.click('#content [data-op=confirm]');
  await p.opened(a.id);
  assert.deepEqual([await p.value('note'), await p.value('expiryDays')], ['', '']);
  await p.confirm('POST', `${V1}/items/${a.id}/confirm`);
  v = (await item(a.id)).validity;
  assert.equal(Math.round((Date.parse(v.expiresAt) - Date.parse(v.verifiedAt)) / 86400000), 30, '有效期留空時用預設');
  await p.settle();
  await op('feedback', () => p.fill({ comment: '現在是 15 分鐘', question: '多久釋放？' }), `${V1}/feedback`);
  assert.equal((await item(a.id)).validity.level, 'L1');
  await op('invalidate', () => p.fill({ reason: '規則改了', replacedBy: b.id }), `${V1}/items/${a.id}/invalidate`);
  v = (await item(a.id)).validity;
  assert.deepEqual([v.level, v.invalidReason, v.replacedBy], ['E1', '規則改了', b.id]);
  assert.match(await p.page.textContent('#content'), /規則改了/);
});

ui('治理：登記衝突後裁決給 B、關閉反饋、標記缺口已處理', async t => {
  const s = await subject();
  const [a, b] = [await assertion(s.id), await assertion(s.id)];
  const p = await open(t, 'conflicts');
  await p.page.click('#add-conflict');
  await p.opened();
  await p.fill({ a: a.id, b: '沒有這個編號', note: '兩條說法不同' });
  await p.page.click('#dialog-action');
  assert.ok(await p.dialogError());
  assert.equal(await p.value('note'), '兩條說法不同');
  await p.fill({ b: b.id });
  await p.confirm('POST', `${V1}/conflicts`);
  const c = (await api('GET', '/conflicts')).find(x => x.a === a.id);
  await p.settle();
  await p.page.click(`[data-op=resolveConflict][data-id="${c.id}"]`);
  await p.opened(c.id);
  await p.page.check(`#dialog-content [name=winner][value="${b.id}"]`);
  await p.fill({ reason: '以新規則為準' });
  assert.deepEqual(await p.confirm('POST', `${V1}/conflicts/${c.id}/resolve`), { winner: b.id, reason: '以新規則為準' });
  assert.deepEqual([(await item(a.id)).validity.level, (await item(b.id)).validity.level], ['E1', 'L0']);

  const f = await api('POST', '/feedback', { targetId: b.id, comment: '有誤' });
  await p.goto('feedback');
  await p.page.click(`[data-op=closeFeedback][data-id="${f.id}"]`);
  await p.opened(f.id);
  await p.fill({ resolution: '已核對，內容正確' });
  await p.confirm('POST', `${V1}/feedback/${f.id}/close`);
  await p.goto();
  assert.match(await p.page.textContent('#content'), /已核對，內容正確/);

  await api('POST', '/ask', { question: '退貨運費由誰承擔？' });
  await p.goto('gaps');
  const g = (await api('GET', '/gaps')).find(x => x.question === '退貨運費由誰承擔？');
  await p.page.click(`[data-op=closeGap][data-id="${g.id}"]`);
  await p.opened(g.id);
  await p.fill({ resolution: '已補充斷言' });
  await p.confirm('POST', `${V1}/gaps/${g.id}/close`);
  assert.notEqual((await api('GET', '/gaps')).find(x => x.id === g.id)?.status, 'open');
});

ui('批量整理：改負責人、加標籤、出錯代價、有效期先預覽再提交；撤銷還原', async t => {
  const list = [await subject(), await subject()];
  const ids = list.map(x => x.id);
  const p = await open(t, `subjects?view=all&ids=${ids.join(',')}`);
  const get = async keys => Promise.all(ids.map(async id => pick((await card(id)).subject, keys)));
  const bulk = async (key, fn) => {
    await p.page.locator('tr.ws-row').first().waitFor();
    if (!(await p.page.isChecked('#ws-all'))) await p.page.check('#ws-all');
    const b = p.page.locator(`#ws-bulk [data-bulk=${key}]`);
    if (!(await b.isVisible())) await p.page.click('#ws-bulk details summary');
    await b.click();
    await p.opened();
    await fn();
    await p.page.locator('#batch-plan', { hasText: '將修改 2 個' }).waitFor();
    await Promise.all([p.page.waitForResponse(r => r.url().endsWith('/subjects/batch') && !r.request().postDataJSON().dryRun && r.ok()), p.page.click('#dialog-action')]);
    await p.page.waitForSelector('#dialog', { state: 'hidden' });
  };
  await bulk('tags', () => p.fill({ addTags: '批量標籤，另一個' }));
  await bulk('errorCost', () => p.page.selectOption('#dialog-content [name=errorCost]', '5'));
  await bulk('expiry', () => p.page.locator('#dialog-content input[type=number]').fill('60'));
  await bulk('owner', () => p.fill({ owner: '丁' }));
  assert.deepEqual(await get(['owner', 'errorCost', 'expiryDays', 'tags']), ids.map(() => ({ owner: '丁', errorCost: 5, expiryDays: 60, tags: ['批量標籤', '另一個'] })));
  await p.submit('#toast .toast-action', 'POST', `${V1}/subjects/batch/undo`);
  assert.deepEqual(await get(['owner', 'errorCost']), ids.map(() => ({ owner: '甲', errorCost: 5 })));
});

ui('批量新增關係、批量確認：先預覽再提交，結果和勾選一致', async t => {
  const list = [await subject(), await subject()];
  const target = await subject();
  const items = [await assertion(list[0].id), await assertion(list[1].id)];
  const p = await open(t, `subjects?view=all&ids=${list.map(x => x.id).join(',')}`);
  await p.page.locator('tr.ws-row').first().waitFor();
  await p.page.check('#ws-all');
  await p.page.click('#ws-bulk details summary');
  await p.page.click('#ws-bulk [data-bulk=relations]');
  await p.opened();
  await p.fill({ target: `${target.id} ${target.name}`, sourceRef: '表血緣' });
  await p.page.selectOption('#dialog-content [name=type]', '計算自');
  await p.page.click('#dialog-action');
  await p.page.locator('#rel-plan', { hasText: '將新增 2 條' }).waitFor();
  await p.confirm('POST', `${V1}/relations/batch`);
  for (const s of list) assert.deepEqual((await card(s.id)).relations.outgoing.map(r => [r.type, r.to.id, r.validity.evidence.sourceRef]), [['計算自', target.id, '表血緣']]);
  if (!(await p.page.isChecked('#ws-all'))) await p.page.check('#ws-all');
  await p.page.click('#ws-bulk [data-bulk=confirm]');
  await p.opened();
  await p.page.click('#dialog-content [data-pick=only][data-kind=assertion]');
  await p.page.uncheck(`#dialog-content [data-item="${items[1].id}"]`);
  await p.fill({ note: '批量核實' });
  await p.confirm('POST', `${V1}/items/confirm-batch`);
  assert.deepEqual(await Promise.all(items.map(async x => (await item(x.id)).validity.level)), ['L0', 'L1']);
});

ui('批量導入主體：貼上表格先預覽，錯誤的行標出來，提交後主體和別名都在', async t => {
  const p = await open(t, 'subjects');
  await p.page.click('#import-subjects');
  await p.opened();
  await p.page.click('#dialog-action');
  assert.ok(await p.dialogError());
  await p.fill({ table: '名稱\t類型\t領域\t定義\t負責人\t別名\t標籤\t出錯代價\n導入甲\t指標\tINV\t定義甲\t王小明\t導入別名\t口徑、導入\t4\n導入乙\t沒有的類型\tINV\t定義乙\t\t\t\t\n' });
  await p.page.click('#dialog-action');
  await p.page.locator('#import-plan', { hasText: '將新增 1 個主體、1 個別名' }).waitFor();
  assert.match(await p.page.textContent('#import-plan'), /錯誤 1 行/);
  assert.equal(await p.page.locator('#dialog-content > .form-error').count(), 0, '改好之後不留著上一次的錯誤');
  await p.confirm('POST', `${V1}/subjects/import`);
  const s = (await api('GET', `/subjects?q=${encodeURIComponent('導入甲')}`))[0];
  const c = await card(s.id);
  assert.deepEqual(pick(c.subject, ['type', 'domain', 'definition', 'owner', 'errorCost', 'tags']), { type: '指標', domain: 'INV', definition: '定義甲', owner: '王小明', errorCost: 4, tags: ['口徑', '導入'] });
  assert.deepEqual(c.aliases.map(a => a.name), ['導入別名']);
});
