// 後台「動力層」和「接入」的表單，用真實瀏覽器連真實服務和模擬 RPA 走一遍：Action、管道、場景、審閱、轉換、
// 校驗、實時取值和問答測試。共用部分在 test/ui.js，RPA 和演示資料同 test/fetch-rpa.test.js。
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { uiSuite } from './ui.js';
import { DEMO_SCENES, mockRpaApp } from '../scripts/mock-rpa.js';
import { seedRpaDemo } from '../scripts/rpa-demo-seed.js';

const rpa = mockRpaApp(DEMO_SCENES, { token: 'demo-key', runMs: 40 });
const rpaServer = await new Promise(resolve => { const s = rpa.app.listen(0, '127.0.0.1', () => resolve(s)); });
after(() => new Promise(r => { rpaServer.close(r); rpaServer.closeAllConnections(); }));
let ids;
const { ui, open, ...u } = await uiSuite({
  start: { env: { RPA_DEMO_TOKEN: 'demo-key' }, executions: { tickMs: 10, minPollMs: 0, backoffMs: 5 } },
  setup: async s => {
    await s.admin('POST', '/admin/api/seed');
    ids = await seedRpaDemo(s.srv.ctx, { baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, poll: { pollIntervalMs: 10, maxPollIntervalMs: 20 } });
  }
});
const V1 = '/api/v1';
const api = async (method, path, body) => {
  const r = await u.server().admin(method, V1 + path, body);
  assert.ok(r.status < 300, `${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const actions = () => api('GET', '/actions');
const action = async id => (await actions()).find(a => a.id === id);
const named = async name => (await actions()).find(a => a.name === name);
const detail = async (p, id) => { await p.page.click(`button.text-btn[data-detail="${id}"]`); await p.opened(id); };
/** 人在編輯器裡能看到的設定；確認人、時間等由服務端另記。 */
const spec = a => { const { updatedAt, updatedBy, review, state, ...rest } = structuredClone(a); return { ...rest, inputs: rest.inputs || [], limits: rest.limits || null, readOnly: review?.readOnly }; };

ui('Action（JSON）：格式寫錯時說明原因、已填的還在；新增後再編輯，存下來的一致', async t => {
  const p = await open(t, 'actions');
  await p.page.click('#add-action');
  await p.opened();
  const draft = JSON.parse(await p.value('json'));
  await p.fill({ json: '{ "name": ' });
  await p.page.click('#dialog-action');
  assert.match(await p.dialogError(), /JSON/);
  assert.equal(await p.value('json'), '{ "name": ');
  await p.fill({ json: JSON.stringify({ ...draft, name: '瀏覽器新增的取值', description: '測試用' }) });
  await p.confirm('POST', `${V1}/actions`);
  const a = await named('瀏覽器新增的取值');
  await p.goto();
  await detail(p, a.id);
  await p.page.click('[data-detail-edit]');
  await p.opened('編輯');
  const body = JSON.parse(await p.value('json'));
  assert.equal(body.name, '瀏覽器新增的取值');
  await p.fill({ json: JSON.stringify({ ...body, description: '改過的說明' }) });
  await p.confirm('PUT', `${V1}/actions/${a.id}`);
  assert.deepEqual(spec(await action(a.id)), { ...spec(a), description: '改過的說明' });
});

ui('管道：明文憑證不收並說明原因；新增、編輯、測試；RPA 管道新增後進場景目錄', async t => {
  const p = await open(t, 'pipelines');
  await p.page.click('#add-pipeline');
  await p.opened();
  const draft = JSON.parse(await p.value('json'));
  await p.fill({ json: JSON.stringify({ ...draft, name: '測試網關', headers: { Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789' } }) });
  await p.page.click('#dialog-action');
  assert.ok(await p.dialogError());
  await p.fill({ json: JSON.stringify({ ...draft, name: '測試網關' }) });
  await p.confirm('POST', `${V1}/pipelines`);
  const pipe = (await api('GET', '/pipelines')).find(x => x.name === '測試網關');
  await p.settle();
  await p.page.click(`.edit-pipe[data-id="${pipe.id}"]`);
  await p.opened(pipe.id);
  const body = JSON.parse(await p.value('json'));
  await p.fill({ json: JSON.stringify({ ...body, timeoutMs: 5000 }) });
  await p.confirm('PUT', `${V1}/pipelines/${pipe.id}`);
  assert.equal((await api('GET', '/pipelines')).find(x => x.id === pipe.id).timeoutMs, 5000);
  await p.goto();
  await p.page.click(`.test-pipe[data-id="${ids.pipe}"]`);
  await p.opened(ids.pipe);
  await p.page.click('#dialog-close');
  await p.page.click('#add-rpa-pipeline');
  await p.opened('RPA');
  const rpaDraft = JSON.parse(await p.value('json'));
  await p.fill({ json: JSON.stringify({ ...rpaDraft, name: '第二條 RPA', baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, headers: { Authorization: 'Bearer ${env:RPA_DEMO_TOKEN}' } }) });
  await p.confirm('POST', `${V1}/pipelines`);
  await p.page.waitForURL(/#scenes\/P-\d+$/);
  await p.page.locator('.scene-row').first().waitFor();
});

ui('RPA 管道：編輯裡看得到 SQL 表格場景的登記；格式不對時說明原因，保存後照存', async t => {
  const p = await open(t, 'pipelines');
  const edit = async () => { await p.page.click(`.edit-pipe[data-id="${ids.pipe}"]`); await p.opened(ids.pipe); return JSON.parse(await p.value('json')); };
  const scenes = async () => (await api('GET', '/pipelines')).find(x => x.id === ids.pipe).rpa.sqlTableScenes;
  const body = await edit();
  assert.deepEqual(body.rpa.sqlTableScenes, []);
  await p.fill({ json: JSON.stringify({ ...body, rpa: { ...body.rpa, sqlTableScenes: 'tech-dms-sql-query' } }) });
  await p.page.click('#dialog-action');
  assert.match(await p.dialogError(), /sqlTableScenes/);
  await p.fill({ json: JSON.stringify({ ...body, rpa: { ...body.rpa, sqlTableScenes: ['tech-dms-sql-query'] } }) });
  await p.confirm('PUT', `${V1}/pipelines/${ids.pipe}`);
  assert.deepEqual(await scenes(), ['tech-dms-sql-query']);
  await p.goto();
  assert.deepEqual((await edit()).rpa.sqlTableScenes, ['tech-dms-sql-query']);
});

ui('RPA Action：不改任何內容直接保存，校驗和取值的設定都不變', async t => {
  const p = await open(t, 'actions');
  for (const id of [(await named('DMS数据库-SQL查询')).id, (await named('DMS数据库-查询表结构（生产）')).id, ids.head, ids.lines]) {
    const before = await action(id);
    await p.goto();
    await detail(p, id);
    await p.page.click('[data-detail-edit]');
    await p.opened('修改');
    await p.confirm('PUT', `${V1}/actions/${id}`);
    assert.deepEqual(spec(await action(id)), spec(before), before.name);
  }
});

ui('RPA Action：智能體經 API 設的、編輯器沒有欄位的設定，在後台改別的內容後都還在', async t => {
  const p = await open(t, 'actions');
  const edit = async (id, values) => {
    await p.goto();
    await detail(p, id);
    await p.page.click('[data-detail-edit]');
    await p.opened('修改');
    await p.fill(values);
    await p.confirm('PUT', `${V1}/actions/${id}`);
  };
  const { updatedAt, change, ...lines } = await action(ids.lines);
  await api('PUT', `/actions/${ids.lines}`, { ...lines, objectKinds: ['數據表', '表字段'], limits: { perMinute: 5 }, cacheSec: 300,
    rpa: { ...lines.rpa, inputs: { ...lines.rpa.inputs, sql: 'SELECT order_no, sku_code, plan_qty, real_qty, status FROM order_sku WHERE order_no = {input.orderNo} AND status = {input.status} LIMIT 50' } },
    inputs: [...lines.inputs, { name: 'status', label: '狀態', type: 'integer', required: false, enum: [10, 30], labels: { 10: '已創建', 30: '揀貨中' }, default: 30 }],
    result: { ...lines.result, table: { columns: 'columns', rows: 'rows' }, fields: lines.result.fields.map(f => ({ ...f, ...(f.name === 'status' ? { private: true } : {}) })) },
    check: { mode: 'exists', expect: [...lines.check.expect, { output: 'rows.length', nonEmpty: true }] } });
  const before = await action(ids.lines);
  await edit(ids.lines, { description: '只改了說明' });
  assert.deepEqual(spec(await action(ids.lines)), { ...spec(before), description: '只改了說明' });
  await api('PUT', `/actions/${ids.lines}`, { ...lines });

  const sql = await named('DMS数据库-SQL查询');
  const { updatedAt: u1, change: c1, ...check } = sql;
  await api('PUT', `/actions/${sql.id}`, { ...check, objectKinds: ['數據表', '表字段'] });
  const was = await action(sql.id);
  await edit(sql.id, { description: '只改了說明' });
  assert.deepEqual(spec(await action(sql.id)), { ...spec(was), description: '只改了說明' });
});

ui('從場景新建校驗 Action：每個欄位都存下來；先存草稿，再確認只讀啟用；掛到客體後校驗並寫回', async t => {
  const p = await open(t, `scenes/${ids.pipe}`);
  await p.page.click('[data-new="tech-dms-sql-show-create-table"]');
  await p.opened('新建 Action');
  await p.fill({ name: '', pattern: '^(?<databasePrefix>[^.\\s]+)\\.(?<tableName>[^.\\s]+)$', example: 'adb_wdk_scm_dpartner.order_sku', description: '瀏覽器新建' });
  await p.page.click('#dialog-action');
  assert.ok(await p.dialogError());
  assert.equal(await p.value('description'), '瀏覽器新建');
  await p.fill({ name: '瀏覽器新建的校驗', 'in:databasePrefix': '{locator.databasePrefix}', 'in:tableName': '{locator.tableName}' });
  await p.page.locator('#ed-groups', { hasText: 'order_sku' }).waitFor();
  await p.page.selectOption('#dialog-content [name="rule:tableName"]', 'equals');
  await p.fill({ 'eq:tableName': '{locator.tableName}' });
  await p.page.selectOption('#dialog-content [name="rule:createTable"]', 'nonEmpty');
  await p.page.selectOption('#dialog-content [name=permission]', 'owner');
  await p.submit('#dialog-secondary', 'POST', `${V1}/actions`);
  await p.page.waitForSelector('#dialog', { state: 'hidden' });
  const a = await named('瀏覽器新建的校驗');
  assert.equal(a.enabled, false);
  assert.equal(a.permission, 'owner');
  assert.ok(a.check.expect.some(e => e.output === 'tableName' && e.equals === '{locator.tableName}') && a.check.expect.some(e => e.output === 'createTable' && e.nonEmpty));
  await p.goto('actions');
  await p.page.click(`[data-review="${a.id}"]`);
  await p.page.locator('.rg-pick').first().waitFor();
  await p.confirm('POST', `${V1}/actions/review`);
  assert.deepEqual([(await action(a.id)).enabled, (await action(a.id)).review.readOnly], [true, true]);

  await p.goto(`object/${ids.roLines}`);
  await p.page.click('#edit-actions');
  await p.opened(ids.roLines);
  const now = await p.page.locator('#dialog-content [name=actionIds]').evaluate(e => [...e.selectedOptions].map(x => x.value));
  await p.page.selectOption('#dialog-content [name=actionIds]', [...now, a.id]);
  await p.confirm('PATCH', `${V1}/objects/${ids.roLines}`);
  const b = (await api('GET', `/subjects/${ids.subject}`)).bindings.find(x => x.object.id === ids.roLines);
  await p.goto(`item/${b.id}`);
  await p.page.click('#content [data-op=validate]');
  const until = Date.now() + 10000;
  for (;;) {
    if ((await api('GET', `/items/${b.id}`)).validity.level === 'L0') break;
    if (await p.page.isVisible('#dialog[open] #dialog-action')) await p.page.click('#dialog-action');
    assert.ok(Date.now() < until, '校驗通過後升到 L0');
    await p.page.waitForTimeout(100);
  }
  await p.goto(`executions/${a.id}`);
  await p.page.locator('#e-table', { hasText: b.id }).waitFor();
});

ui('從場景新建取值 Action：試取值、按列名生成欄位、試問，存草稿後再打開都還在，啟用後可以調用', async t => {
  const p = await open(t, `scenes/${ids.pipe}`);
  await p.page.click('[data-scene-detail="tech-dms-sql-query"]');
  await p.page.locator('#dialog-secondary', { hasText: '取值' }).click();
  await p.opened('新建取值 Action');
  await p.fill({ name: '瀏覽器新建的查詢', description: '按單號查計劃數', questions: '補貨單 RO2026121800012 計劃了幾件？\n計劃數是多少？', keywords: '計劃數，幾件', pattern: '^(?<databasePrefix>[^.\\s]+)\\.(?<table>[^.\\s]+)$', example: 'adb_wdk_scm_dpartner.replenish_order' });
  await p.fill({ 'in:databasePrefix': '{locator.databasePrefix}', 'in:environment': '生产', 'in:databaseType': '物理库', 'in:sql': 'SELECT order_no, plan_qty, status FROM replenish_order WHERE order_no = {input.orderNo} LIMIT 1' });
  const def = { 'd.label:orderNo': '補貨單號', 'd.pattern:orderNo': 'RO\\d{13}', 'd.example:orderNo': 'RO2026121800012' };
  await p.fill(def);
  await p.page.selectOption('#dialog-content [name=shape]', 'record');
  await p.fill({ maxRows: 1 });
  await p.page.selectOption('#dialog-content [name="rule:databaseName"]', 'equals');
  await p.fill({ 'eq:databaseName': '{locator.databasePrefix}' });
  for (const n of ['rowCount', 'rows']) if (await p.page.locator(`#dialog-content [name="rule:${n}"]`).count()) await p.page.selectOption(`#dialog-content [name="rule:${n}"]`, '');
  await p.page.selectOption('#fe-trial-object', ids.roHead);
  await p.page.fill('#fe-trial-inputs [data-trial=orderNo]', 'RO2026121800012');
  await p.page.click('#fe-trial');
  await p.page.locator('#fe-from-trial').waitFor();
  await p.page.click('#fe-from-trial');
  const fields = { 'f.label:plan_qty': '計劃數', 'f.unit:plan_qty': '件', 'f.codes:status': '10=已創建; 30=揀貨中' };
  await p.fill(fields);
  await p.page.selectOption('#dialog-content [name="f.type:plan_qty"]', 'integer');
  await p.page.uncheck('#dialog-content [name="f.on:order_no"]');
  await p.page.check('#dialog-content [name="f.primary"][value=plan_qty]');
  await p.page.check('#dialog-content [name="f.private:status"]');
  await p.page.fill('#fe-ask-q', '補貨單 RO2026121800012 計劃了幾件？');
  await p.submit('#fe-ask', 'POST', /\/trial-ask$/);
  await p.page.locator('#fe-ask-out', { hasText: 'RO2026121800012' }).waitFor();
  assert.equal(await p.page.locator('#dialog-content > .form-error').count(), 0);
  await p.submit('#dialog-secondary', 'POST', `${V1}/actions`);
  await p.page.waitForSelector('#dialog', { state: 'hidden' });
  const a = await named('瀏覽器新建的查詢');
  assert.deepEqual(a.result.fields.map(f => f.name), ['plan_qty', 'status']);
  await p.goto('actions');
  await detail(p, a.id);
  await p.page.click('[data-detail-edit]');
  await p.opened('修改');
  for (const [k, v] of Object.entries({ ...def, ...fields, description: '按單號查計劃數', keywords: '計劃數，幾件', maxRows: '1' })) assert.equal(await p.value(k), v, k);
  assert.ok(await p.page.isChecked('#dialog-content [name="f.private:status"]'));
  assert.ok(await p.page.isChecked('#dialog-content [name="f.primary"][value=plan_qty]'));
  await p.confirm('PUT', `${V1}/actions/${a.id}`);
  const b = await action(a.id);
  assert.equal(b.enabled, true);
  assert.deepEqual(spec({ ...b, enabled: false, review: a.review }), spec(a), '啟用時沒有動到其他設定');

  await api('PATCH', `/objects/${ids.roHead}`, { actionIds: [ids.head, a.id] });
  await p.goto('actions');
  await p.page.click(`[data-op=invoke][data-id="${a.id}"]`);
  await p.opened(a.id);
  await p.fill({ orderNo: '格式不對' });
  await p.page.click('#dialog-action');
  assert.ok(await p.dialogError());
  assert.equal(await p.value('orderNo'), '格式不對');
  await p.fill({ orderNo: 'RO2026121800012' });
  await p.page.click('#dialog-action');
  await p.page.locator('#invoke-result', { hasText: '計劃數' }).waitFor();
  await p.page.locator('#invoke-result', { hasText: '件' }).waitFor();
});

ui('校驗轉成取值：要逐個改的依次打開編輯器，保存一個接著下一個', async t => {
  const list = [await named('DMS数据库-SQL查询'), await named('DMS数据库-SQL查询（预发）')];
  const p = await open(t, 'actions');
  for (const a of list) await p.page.check(`.act-pick[data-id="${a.id}"]`);
  await p.page.click('#act-convert-picked');
  await p.page.locator('#dialog-secondary', { hasText: '編輯器' }).click();
  for (const a of list) {
    await p.opened(a.id);
    const label = await p.page.textContent('#dialog-title');
    assert.match(label, /轉成取值/);
    await p.page.locator('#dialog-content .fe-root').waitFor();
    await p.fill({ questions: `${a.name}：最近的補貨明細有哪些？\n取樣看看`, keywords: '取樣' });
    if (!(await p.page.locator('#dialog-content [name^="f.on:"]').count())) {
      p.page.once('dialog', d => d.accept('sku_code'));
      await p.page.click('#fe-add-field');
    }
    await p.submit('#dialog-action', 'PUT', `${V1}/actions/${a.id}`);
    await p.page.waitForFunction(title => !document.querySelector('#dialog[open]') || document.querySelector('#dialog-title').textContent !== title, label);
  }
  await p.page.waitForSelector('#dialog', { state: 'hidden' });
  for (const a of list) assert.equal((await action(a.id)).kind, '取值');
});

ui('問答測試：指定主體、規則模板、消歧、實時取值；提問失敗時說明原因', async t => {
  const p = await open(t, 'playground');
  const F = '#ask-form';
  await p.fill({ question: '可用庫存是怎麼算的？' }, F);
  await p.page.selectOption(`${F} [name=compose]`, 'template');
  let body = await p.submit(`${F} [type=submit]`, 'POST', `${V1}/ask`);
  assert.deepEqual([body.question, body.compose, body.subjectIds], ['可用庫存是怎麼算的？', 'template', []]);
  await p.page.locator('#ask-result', { hasText: '答案' }).waitFor();
  await p.fill({ question: '可售庫存的口徑是什麼？', subjectIds: 'S-INV-0012，S-INV-0001' }, F);
  body = await p.submit(`${F} [type=submit]`, 'POST', `${V1}/ask`);
  assert.deepEqual(body.subjectIds, ['S-INV-0012', 'S-INV-0001']);
  await p.page.locator('#ask-result .answer').waitFor();
  await p.fill({ question: '補貨單 RO2026121800012 到哪一步了？', subjectIds: '' }, F);
  await p.page.click(`${F} [type=submit]`);
  await p.page.locator('#ask-result', { hasText: '揀貨中' }).waitFor();
});

ui('取值結果是建表語句：調用對話框、執行記錄和問答都保留換行、不放大，複製得到原文', async t => {
  const ddl = `CREATE TABLE \`replenish_apply\` (\n${Array.from({ length: 40 }, (_, i) => `  \`col_${i}\` varchar(64) COMMENT '說明 ${i}, <b>備註</b>'`).join(',\n')}\n) ENGINE=InnoDB`;
  const pipe = await api('POST', '/pipelines', { name: '元數據（測試）', type: 'mock', routes: [{ method: 'GET', path: '/ddl', status: 200, body: { ddl } }] });
  const act = await api('POST', '/actions', {
    name: '補貨申請表：建表語句查詢', kind: '取值', pipelineId: pipe.id, objectKinds: ['數據表'], request: { method: 'GET', path: '/ddl' }, inputs: [],
    output: { path: 'ddl', label: '建表語句' }, result: { shape: 'value', fields: [{ name: 'ddl', label: '建表語句', type: 'text' }] },
    answers: { questions: ['補貨單的建表語句現在是什麼？'], keywords: ['建表語句'] }, permission: 'consumer', enabled: true
  });
  const o = await api('GET', `/objects/${ids.roHead}`);
  await u.server().admin('PATCH', `${V1}/objects/${ids.roHead}`, { actionIds: [...o.actionIds, act.id] });
  const p = await open(t, `object/${ids.roHead}`);
  const check = async pre => {
    await pre.waitFor();
    assert.equal(await pre.textContent(), ddl, '內容、換行和縮排同原文');
    const box = await pre.evaluate(el => { const c = getComputedStyle(el); return { size: parseFloat(c.fontSize), space: c.whiteSpace, scroll: el.scrollHeight > el.clientHeight, over: el.scrollWidth - el.clientWidth, tab: el.tabIndex }; });
    assert.ok(box.size <= 13, `不放大（${box.size}px）`);
    assert.deepEqual([box.space, box.scroll, box.over, box.tab], ['pre-wrap', true, 0, 0], '保留換行，方框裡捲動，可以用鍵盤');
  };
  await p.page.click(`[data-op="invoke"][data-id="${act.id}"]`);
  await p.opened(act.id);
  await p.submit('#dialog-action', 'POST', `${V1}/actions/${act.id}/invoke`);
  await check(p.page.locator('#invoke-result .value-block pre'));
  await p.page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async s => { window.copied = s; } } }));
  await p.page.click('#invoke-result [data-op="copyValue"]');
  await p.page.locator('#toast', { hasText: '已複製' }).waitFor();
  assert.equal(await p.page.evaluate(() => window.copied), ddl);

  await p.page.click('#invoke-result [data-op="showExecution"]');
  await check(p.page.locator('#exec-box .value-block pre'));

  await p.goto('playground');
  await p.fill({ question: '補貨單的建表語句現在是什麼？' }, '#ask-form');
  await p.page.selectOption('#ask-form [name=compose]', 'template');
  await p.submit('#ask-form [type=submit]', 'POST', `${V1}/ask`);
  await check(p.page.locator('#ask-result .answer .value-block pre'));
  assert.doesNotMatch(await p.page.locator('#ask-result .answer').textContent(), /```/);
});
