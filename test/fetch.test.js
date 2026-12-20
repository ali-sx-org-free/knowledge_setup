// 取值 Action 第一期（docs/design/fetch-actions.md §16）：純函數（入參、SQL 模板、結果整理、轉換），
// 以及示例資料裡同步取值的 HTTP 取值 Action ACT-0004（目錄、附件可選值、缺參數、快取、限流、權限、執行記錄、試問、實時數據交給模型的設定）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { normalizeCallerInputs, coerceInput, checkSqlTemplate, renderSql, sqlLimit, normalizeResult, shapeResult, withoutPrivate, localDate, detectSqlInput } from '../src/store/fetch-spec.js';
import { isPreprod, convertedAction, batchWrite } from '../src/services/fetch-convert.js';

const throwsCode = (fn, code) => assert.throws(fn, e => e.code === code, `應以 ${code} 拒絕`);

test('入參：每個入參要有格式、可選值或來源；按宣告轉型與核對', () => {
  const { inputs, problems } = normalizeCallerInputs([
    { name: 'orderNo', label: '補貨單號', required: true, pattern: 'RO\\d{13}' },
    { name: 'free', label: '隨便寫' },
    { name: 'warehouse', from: { objects: '物理', file: 'FILE-0003', match: ['倉庫名稱', '倉庫代碼'], value: '倉庫代碼' } },
    { name: 'status', type: 'integer', enum: [10, 20], labels: { 10: '已創建', 20: '已下發' } },
    { name: 'day', type: 'date', pattern: '\\d{4}-\\d{2}-\\d{2}' }
  ]);
  assert.deepEqual(problems.map(p => p.name), ['free'], '沒有格式、可選值或來源的入參要列為問題');
  assert.deepEqual(inputs[2].from, { objects: '物理', file: 'FILE-0003', value: '倉庫代碼', match: ['倉庫名稱', '倉庫代碼'] });
  assert.throws(() => normalizeCallerInputs([{ name: '1x' }]), /只能用字母/);
  assert.throws(() => normalizeCallerInputs([{ name: 'a', pattern: 'x' }, { name: 'a', pattern: 'y' }]), /重複/);
  assert.throws(() => normalizeCallerInputs([{ name: 'a', from: { file: 'nope' } }]), /附件 ID/);
  assert.throws(() => normalizeCallerInputs({}), /陣列/);

  const [order, , , status, day] = inputs;
  assert.equal(coerceInput(order, ' RO2026121800012 '), 'RO2026121800012');
  throwsCode(() => coerceInput(order, "RO2026121800012' OR '1'='1"), 'invalid_input');
  throwsCode(() => coerceInput(order, 'RO20261218\n00012'), 'invalid_input');
  assert.equal(coerceInput(status, '已下發'), 20, '可選值也認標籤');
  throwsCode(() => coerceInput(status, 30), 'invalid_input');
  assert.equal(coerceInput(day, '今天', { now: Date.parse('2026-12-20T03:00:00Z') }), localDate(Date.parse('2026-12-20T03:00:00Z')));
  assert.equal(coerceInput({ name: 'd', type: 'date' }, '2026/1/5'), '2026-01-05');
  throwsCode(() => coerceInput({ name: 'n', type: 'integer' }, '1.5'), 'invalid_input');
  assert.deepEqual(coerceInput({ name: 'l', type: 'list', pattern: 'SKU-\\d+' }, 'SKU-1，SKU-2 SKU-1'), ['SKU-1', 'SKU-2']);
});

test('SQL 模板：單條只讀語句、要有 LIMIT、參數不放引號裡；渲染時轉成字面量', () => {
  const ok = 'SELECT order_no, status FROM replenish_order WHERE order_no = {input.orderNo} LIMIT 1';
  assert.deepEqual(checkSqlTemplate(ok), []);
  assert.deepEqual(checkSqlTemplate("SELECT 'DROP TABLE x; --' AS note FROM t /* delete */ WHERE a = 1 LIMIT 5"), [], '字串和註釋裡的關鍵字、分號不算');
  assert.match(checkSqlTemplate("SELECT * FROM t WHERE a = '{input.a}' LIMIT 1").join('|'), /不要自己加引號/);
  assert.match(checkSqlTemplate('SELECT * FROM t LIMIT 1; DELETE FROM t').join('|'), /只能有一條語句.*DELETE/);
  assert.match(checkSqlTemplate('UPDATE t SET a = 1 LIMIT 1').join('|'), /SELECT 或 WITH.*UPDATE/);
  assert.match(checkSqlTemplate('SELECT * FROM t').join('|'), /LIMIT n/);
  assert.match(checkSqlTemplate('SELECT * FROM t LIMIT 500', { maxRows: 50 }).join('|'), /超過返回行數上限 50/);
  assert.match(checkSqlTemplate('SELECT * FROM t FOR UPDATE LIMIT 1').join('|'), /FOR UPDATE/);
  assert.equal(sqlLimit('SELECT * FROM t LIMIT 10, 20;'), 20);
  assert.equal(sqlLimit('SELECT * FROM t LIMIT 20 OFFSET 40'), 20);

  const defs = [{ name: 'orderNo' }, { name: 'skus', type: 'list' }, { name: 'n', type: 'integer' }];
  assert.equal(renderSql(ok, { input: { orderNo: "RO1'; DROP TABLE x; --" } }, defs), "SELECT order_no, status FROM replenish_order WHERE order_no = 'RO1''; DROP TABLE x; --' LIMIT 1", '單引號加倍，整段是一個字面量');
  assert.equal(renderSql('SELECT * FROM {locator.table} WHERE sku IN {input.skus} AND qty > {input.n} LIMIT 5', { input: { skus: ['A', 'B'], n: 3 }, locator: { table: 'order_sku' } }, defs), "SELECT * FROM order_sku WHERE sku IN ('A', 'B') AND qty > 3 LIMIT 5");
  throwsCode(() => renderSql(ok, { input: { orderNo: 'a\\b' } }, defs), 'sql_param_invalid');
  throwsCode(() => renderSql('SELECT * FROM {locator.table} LIMIT 1', { locator: { table: 'x; drop' } }, defs), 'sql_param_invalid');
  throwsCode(() => renderSql(ok, { input: {} }, defs), 'missing_inputs');
  throwsCode(() => renderSql('SELECT {env.SECRET} LIMIT 1', {}, defs), 'sql_param_invalid');
  assert.equal(detectSqlInput({ databasePrefix: '{locator.databasePrefix}', query: 'select 1 limit 1' }), 'query');
  assert.equal(detectSqlInput({ databasePrefix: 'x' }, { inputs: { databasePrefix: {}, sql: {} } }), 'sql');
});

test('結果整理：只留宣告的欄位、代碼翻譯、截斷、查無資料、private 欄位不交給模型', () => {
  const table = normalizeResult({ shape: 'table', maxRows: 2, fields: [{ name: 'sku_code', label: 'SKU' }, { name: 'status', codes: { 30: '揀貨中' } }, { name: 'cost', private: true }] }, { sql: true });
  const raw = { columns: ['order_no', 'sku_code', 'status', 'cost'], rows: [['RO1', 'SKU-1', '30', 9], ['RO1', 'SKU-2', '40', 8], ['RO1', 'SKU-3', '30', 7]], rowCount: 3 };
  const r = shapeResult(table, raw);
  assert.deepEqual(r.rows, [{ sku_code: 'SKU-1', status: '30', cost: 9 }, { sku_code: 'SKU-2', status: '40', cost: 8 }], '沒宣告的列不返回');
  assert.equal(r.rowCount, 3);
  assert.equal(r.truncated, true);
  assert.deepEqual(r.display, [{ status: '揀貨中' }, {}]);
  assert.equal(r.empty, false);
  const shared = withoutPrivate(r);
  assert.deepEqual(shared.rows[0], { sku_code: 'SKU-1', status: '30' });
  assert.ok(!shared.fields.some(f => f.name === 'cost'));
  const none = shapeResult(table, { columns: ['sku_code'], rows: [], rowCount: 0 });
  assert.equal(none.empty, true);
  assert.equal(none.rowCount, 0);

  const record = normalizeResult({ shape: 'record', primary: 'status', fields: [{ name: 'status', codes: { 30: '揀貨中' } }, { name: 'plan_qty', type: 'integer', unit: '件' }] }, { sql: true });
  const rec = shapeResult(record, { columns: ['status', 'plan_qty', 'secret'], rows: [['30', 120, 'x']] });
  assert.deepEqual(rec.record, { status: '30', plan_qty: 120 });
  assert.deepEqual(rec.primary, { field: 'status', value: '30', text: '揀貨中' });
  assert.equal(shapeResult(record, { columns: ['status'], rows: [] }).empty, true);

  const value = normalizeResult(null, { legacyOutput: { path: 'available_qty', unit: '件' } });
  const v = shapeResult(value, { available_qty: 42 }, { legacyValue: 42 });
  assert.equal(v.value, 42);
  assert.equal(v.empty, false);
  assert.throws(() => normalizeResult({ shape: 'table', maxRows: 500 }), /200/);
  assert.throws(() => normalizeResult({ fields: [{ name: 'a' }], primary: 'b' }), /不在返回欄位裡/);
});

test('轉換：表結構場景直接轉；SQL 場景要補查詢條件；預發環境不預設勾選', () => {
  const ddl = {
    id: 'ACT-0006', name: '查詢表結構（生產）', kind: '校驗', pipelineId: 'P-1', objectKinds: ['數據表'], enabled: true, review: { readOnly: true, by: 'admin' }, permission: 'contributor', schedule: 'manual',
    rpa: { sceneId: 'ddl', revision: 5, contentHash: 'h5', inputs: { databasePrefix: '{locator.databasePrefix}', environment: '生产', tableName: '{locator.tableName}' } },
    locator: { pattern: '^(?<databasePrefix>[^.]+)\\.(?<tableName>[^.]+)$' },
    check: { mode: 'exists', expect: [{ output: 'databaseName', equals: '{locator.databasePrefix}' }, { output: 'tableName', equals: '{locator.tableName}' }, { output: 'createTableSql', nonEmpty: true }] },
    evidence: { keep: ['databaseName'], digest: ['createTableSql'] }
  };
  const contract = { inputs: { databasePrefix: {}, environment: {}, tableName: {} }, outputs: { databaseName: {}, tableName: {}, createTable: { type: 'string' } } };
  const c = convertedAction(ddl, { to: 5, contentHash: 'h5', contract });
  assert.equal(c.action.kind, '取值');
  assert.deepEqual(c.action.check.expect.map(e => e.output), ['databaseName', 'tableName'], '保留「等於」守衛，去掉「非空」');
  assert.equal(c.action.evidence, undefined);
  assert.deepEqual(c.action.result.fields.map(f => f.name), ['createTable'], 'v5 沒有 createTableSql，改用文字類出參');
  assert.equal(c.action.permission, 'consumer');
  assert.equal(c.sqlInput, null);
  assert.ok(c.notes.some(n => /createTableSql/.test(n) && /createTable/.test(n)));
  assert.ok(c.notes.some(n => /非空/.test(n)));
  const w = batchWrite(ddl, c.action);
  assert.equal(w.enabled, true);
  assert.equal(w.review.readOnly, true);

  const sql = { ...ddl, id: 'ACT-0011', name: '補貨詳情表 order_sku：生產取樣', rpa: { ...ddl.rpa, sceneId: 'sql', inputs: { databasePrefix: '{locator.databasePrefix}', environment: '生产', sql: "SELECT * FROM order_sku WHERE gmt_create >= '2026-11-01' LIMIT 20" } }, check: { mode: 'exists', expect: [{ output: 'databaseName', equals: '{locator.databasePrefix}' }, { output: 'rowCount', nonEmpty: true }] } };
  const s = convertedAction(sql, { to: 6, contract: { inputs: { databasePrefix: {}, environment: {}, sql: {} }, outputs: { databaseName: {}, columns: {}, rows: {}, rowCount: {} } } });
  assert.equal(s.sqlInput, 'sql');
  assert.equal(s.action.result.shape, 'table');
  assert.equal(s.action.result.maxRows, 20);
  assert.deepEqual(s.action.result.fields, [], 'SQL 場景先不挑欄位：試取值後再挑');
  assert.equal(isPreprod({ name: 'DMS数据库-查询表结构（预发）' }), true);
  assert.equal(isPreprod({ name: 'x', rpa: { inputs: { environment: '預發' } } }), true);
  assert.equal(isPreprod({ name: 'x', rpa: { inputs: { environment: '生产', sql: "SELECT 'staging' LIMIT 1" } } }), false, 'SQL 文本裡的字不算');
});

// ------------------------------------------------------------------ 示例資料：HTTP 取值 Action
let t;
before(async () => {
  t = await startServer();
  const seed = await t.admin('POST', '/admin/api/seed');
  assert.equal(seed.status, 201, JSON.stringify(seed.body));
});
after(() => t.close());

test('取值目錄：消費者能看到能回答的問題、入參和可選值（附件 + 客體），看不到請求細節', async () => {
  const consumer = await t.keyFor('agent', 'consumer', '目錄智能體');
  const r = await consumer('GET', '/api/v1/actions/catalog');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const atp = r.body.data.find(a => a.id === 'ACT-0004');
  assert.ok(atp, '示例的取值 Action 在目錄裡');
  assert.equal(atp.source, 'http');
  assert.ok(atp.answers.questions.length >= 2);
  const wh = atp.inputs.find(i => i.name === 'warehouse');
  assert.deepEqual(wh.options.map(o => o.value).sort(), ['BJ01', 'CD01', 'GZ01', 'SH01', 'SH02', 'WH01'], '附件的六個倉加上客體，去重');
  assert.equal(atp.result.fields[0].name, 'available_qty');
  assert.ok(!JSON.stringify(r.body.data).includes('/inventory/v1/availability'), '不含請求路徑');
});

test('問答：附件裡的倉名換成代碼；缺參數時列出可選值，帶上參數重問', async () => {
  const consumer = await t.keyFor('agent', 'consumer', '問答智能體 A');
  const sh02 = (await consumer('POST', '/api/v1/ask', { question: 'SKU-123 在上海二號倉還有多少可售？', compose: 'template' })).body.data;
  assert.equal(sh02.status, 'answered', JSON.stringify(sh02));
  assert.deepEqual(sh02.realtime[0].inputs, { sku: 'SKU-123', warehouse: 'SH02' }, '倉庫來自附件《倉庫代碼對照表》');
  assert.match(sh02.realtime[0].cite, /^〔ACT-0004·實時·\d{2}-\d{2} \d{2}:\d{2}〕$/);
  assert.ok(sh02.answer.includes(sh02.realtime[0].cite), '答案照抄實時引用');
  assert.ok(sh02.citations.some(c => c.id === 'ACT-0004' && c.realtime === true && c.level === null), '實時引用沒有層級');
  assert.equal(sh02.plan.candidates.find(c => c.actionId === 'ACT-0004').picked, true);

  const need = (await consumer('POST', '/api/v1/ask', { question: 'SKU-123 現在還有多少可售？', compose: 'template' })).body.data;
  assert.equal(need.status, 'need_inputs');
  const miss = need.needInputs[0];
  assert.equal(miss.actionId, 'ACT-0004');
  assert.deepEqual(miss.found, { sku: 'SKU-123' });
  const wh = miss.missing.find(m => m.name === 'warehouse');
  assert.ok(wh.options.length >= 6);
  assert.ok(wh.from.some(f => f.type === 'file' && f.name === '倉庫代碼對照表.csv'), '說明可選值來自哪個附件');
  assert.ok(wh.from.some(f => f.type === 'objects' && f.count === 2));
  const again = (await consumer('POST', '/api/v1/ask', { question: 'SKU-123 現在還有多少可售？', compose: 'template', inputs: { 'ACT-0004': { warehouse: '上海二號倉' } } })).body.data;
  assert.equal(again.status, 'answered', JSON.stringify(again));
  assert.equal(again.realtime[0].inputs.warehouse, 'SH02');
});

test('調用：快取、限流、權限；消費者只看到自己發起的取值記錄', async () => {
  const a = await t.keyFor('agent', 'consumer', '調用智能體 A');
  const b = await t.keyFor('agent', 'consumer', '調用智能體 B');
  const first = await a('POST', '/api/v1/actions/ACT-0004/invoke', { inputs: { sku: 'SKU-77', warehouse: 'GZ01' } });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data.cached, false);
  assert.equal(first.body.data.state, 'done');
  const second = await a('POST', '/api/v1/actions/ACT-0004/invoke', { inputs: { sku: 'SKU-77', warehouse: '廣州一號倉' } });
  assert.equal(second.body.data.cached, true, '同一組參數 60 秒內走快取');
  assert.equal(second.body.data.value, first.body.data.value);
  const missing = await a('POST', '/api/v1/actions/ACT-0004/invoke', { inputs: { sku: 'SKU-77' } });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error.code, 'missing_inputs');
  const badWh = await a('POST', '/api/v1/actions/ACT-0004/invoke', { inputs: { sku: 'SKU-77', warehouse: '火星倉' } });
  assert.equal(badWh.status, 400);
  assert.equal(badWh.body.error.code, 'invalid_input');
  assert.equal((await a('POST', '/api/v1/actions/ACT-0001/invoke', {})).body.error.code, 'not_fetch_action');

  const mine = await a('GET', '/api/v1/action-executions?kind=fetch');
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  const execId = first.body.data.executionId;
  assert.ok(mine.body.data.some(e => e.id === execId));
  const others = await b('GET', '/api/v1/action-executions?kind=fetch');
  assert.ok(!others.body.data.some(e => e.id === execId), '別人的取值記錄看不到');
  assert.notEqual((await b('GET', `/api/v1/action-executions/${execId}`)).status, 200);
  const one = await a('GET', `/api/v1/action-executions/${execId}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.data.realtime.value, first.body.data.value);
  assert.equal(one.body.data.request, undefined, '消費者看不到請求細節');

  // 限流：改成每分鐘 2 次、不快取
  const cur = (await t.admin('GET', '/api/v1/actions')).body.data.find(x => x.id === 'ACT-0004');
  const put = await t.admin('PUT', '/api/v1/actions/ACT-0004', { ...cur, cacheSec: 0, limits: { perMinute: 2 } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const call = () => b('POST', '/api/v1/actions/ACT-0004/invoke', { inputs: { sku: 'SKU-8', warehouse: 'BJ01' } });
  assert.equal((await call()).status, 200);
  assert.equal((await call()).status, 200);
  const limited = await call();
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error.code, 'rate_limited');
  assert.equal((await a('POST', '/api/v1/actions/ACT-0004/invoke', { inputs: { sku: 'SKU-8', warehouse: 'BJ01' } })).status, 200, '按金鑰分開計數');

  const restricted = await t.admin('PUT', '/api/v1/actions/ACT-0004', { ...cur, permission: 'contributor' });
  assert.equal(restricted.status, 200, JSON.stringify(restricted.body));
  assert.equal((await a('POST', '/api/v1/actions/ACT-0004/invoke', { inputs: { sku: 'SKU-9', warehouse: 'BJ01' } })).status, 403);
  assert.ok(!(await a('GET', '/api/v1/actions/catalog')).body.data.some(x => x.id === 'ACT-0004'), '沒權限的不在目錄裡');
  assert.equal((await t.admin('PUT', '/api/v1/actions/ACT-0004', cur)).status, 200);
});

test('試問：示例問題會不會選中這個取值 Action、抽出什麼參數（只規劃，不調用）', async () => {
  const before = (await t.admin('GET', '/api/v1/action-executions?kind=fetch')).body.data.length;
  const r = await t.admin('POST', '/api/v1/actions/ACT-0004/trial-ask', { question: 'SKU-55 在北京一號倉還有多少可售？' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.picked, true);
  assert.deepEqual(r.body.data.inputs, { sku: 'SKU-55', warehouse: 'BJ01' });
  assert.deepEqual(r.body.data.missing, []);
  const no = await t.admin('POST', '/api/v1/actions/ACT-0004/trial-ask', { question: '可售庫存的定義是什麼？' });
  assert.equal(no.body.data.picked, false);
  assert.equal((await t.admin('GET', '/api/v1/action-executions?kind=fetch')).body.data.length, before, '試問不調用');
  const consumer = await t.keyFor('agent', 'consumer', '試問智能體');
  assert.equal((await consumer('POST', '/api/v1/actions/ACT-0004/trial-ask', { question: 'x' })).status, 403);
});

test('動態問題沒有能用的取值 Action：記缺口「缺取值 Action」，不給數字', async () => {
  const consumer = await t.keyFor('agent', 'consumer', '缺口智能體');
  const r = (await consumer('POST', '/api/v1/ask', { question: '預佔庫存現在有多少？', compose: 'template' })).body.data;
  assert.equal(r.gap?.reason, '缺取值 Action', JSON.stringify(r));
  assert.match(r.answer, /還沒有能讀取它的取值 Action/);
  assert.deepEqual(r.realtime, []);
  const gaps = (await t.admin('GET', '/api/v1/gaps')).body.data;
  assert.ok(gaps.some(g => g.reason === '缺取值 Action' && g.question.includes('預佔庫存')));
});

test('實時數據交給模型的設定：關掉時有實時值的問答改用規則模板，不調用模型', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    if (String(url).startsWith('https://openrouter.test/')) {
      const body = JSON.parse(init.body);
      const user = body.messages.at(-1).content;
      if (body.messages[0].content.includes('調用哪些取值 Action')) {
        // 挑選取值 Action：只收到問題和目錄，沒有實時數據
        calls.push({ kind: 'plan', user });
        return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: JSON.stringify({ calls: [{ actionId: 'ACT-0004', inputs: {}, reason: '問可售數量' }] }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      calls.push({ kind: 'answer', user });
      const cite = /〔ACT-0004·實時·[^〕]+〕/.exec(user)?.[0] || '';
      const content = JSON.stringify({ covered: true, answer: `SKU-1 在上海一號倉的可售庫存見實時值${cite}`, citations: [{ id: 'ACT-0004' }], missingInfo: null });
      return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content } }], usage: { total_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return fetch(url, init);
  };
  const s = await startServer({ fetchImpl: fakeFetch, env: { OPENROUTER_API_KEY: 'sk-or-test', OPENROUTER_BASE_URL: 'https://openrouter.test/api/v1', OPENROUTER_MODEL: 'test/model' } });
  try {
    await s.admin('POST', '/admin/api/seed');
    const consumer = await s.keyFor('agent', 'consumer');
    const on = (await consumer('POST', '/api/v1/ask', { question: 'SKU-1 在上海一號倉還有多少可售？' })).body.data;
    assert.equal(on.composer.type, 'openrouter', JSON.stringify(on.composer));
    assert.ok(calls.some(c => c.kind === 'plan'), '模型挑選取值 Action');
    assert.match(calls.at(-1).user, /〔ACT-0004·實時·/, '預設把實時值交給模型');
    assert.ok(on.citations.some(c => c.id === 'ACT-0004' && c.realtime));

    assert.equal((await s.admin('PUT', '/admin/api/settings/llm', { shareRealtime: false })).body.data.shareRealtime, false);
    const n = calls.length;
    const off = (await consumer('POST', '/api/v1/ask', { question: 'SKU-2 在上海一號倉還有多少可售？' })).body.data;
    assert.equal(off.status, 'answered');
    assert.deepEqual(off.composer, { type: 'template', realtimeBlocked: true });
    assert.deepEqual(calls.slice(n).map(c => c.kind), ['plan'], '只讓模型挑選取值 Action，不讓它組織有實時值的答案');
    assert.ok(!calls.slice(n).some(c => c.user.includes('〔ACT-0004·實時')));
    assert.match(off.answer, /實時取值/);
    const plain = (await consumer('POST', '/api/v1/ask', { question: '可售庫存怎麼算？' })).body.data;
    assert.equal(plain.composer.type, 'openrouter', '沒有實時值的問答照舊交給模型');
  } finally {
    await s.close();
  }
});
