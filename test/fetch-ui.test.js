// 後台取值介面的純函數（web/assets/fetch.js）：引用顏色、缺參數表單、SQL 即時檢查、代入示例、實時取值卡片。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldOn, citeClass, answerHtml, cellText, needInputsPayload, sqlChecks, inputRefsOf, sqlExample, realtimeCard, needInputsHtml, planHtml } from '../web/assets/fetch.js';

test('引用：實時值、文檔原文、知識各用一種顏色；答案先轉義', () => {
  assert.equal(citeClass('〔ACT-0031·實時·12-20 10:32〕'), 'cite-rt');
  assert.equal(citeClass('〔DOC-0001 §2〕'), 'cite-doc');
  assert.equal(citeClass('〔A-0001·L0〕'), 'cite-kn');
  assert.equal(answerHtml('<b>庫存</b> 120〔ACT-0004·實時·12-20 10:32〕'), '&lt;b&gt;庫存&lt;/b&gt; 120<span class="cite-rt">〔ACT-0004·實時·12-20 10:32〕</span>');
  assert.equal(cellText('30', {}, '揀貨中'), '30 → 揀貨中');
  assert.equal(cellText(120, { unit: '件' }), '120 件');
  assert.equal(cellText(null), '—');
});

test('缺參數表單按 Action 分組，空值不提交', () => {
  assert.deepEqual(needInputsPayload({ 'ACT-0004:sku': 'SKU-1', 'ACT-0004:warehouse': 'SH02', 'ACT-0028:orderNo': '', bad: 'x' }), { 'ACT-0004': { sku: 'SKU-1', warehouse: 'SH02' } });
});

test('SQL 即時檢查與代入示例', () => {
  const ok = 'SELECT order_no FROM replenish_order WHERE order_no = {input.orderNo} LIMIT 1';
  assert.deepEqual(sqlChecks(ok, 20).map(c => c.ok), [true, true, true, true]);
  assert.deepEqual(sqlChecks("SELECT * FROM t WHERE a = '{input.a}'", 20).map(c => c.ok), [true, true, false, false]);
  assert.deepEqual(sqlChecks('DELETE FROM t; SELECT 1 LIMIT 500', 50).map(c => c.ok), [false, false, false, true]);
  assert.deepEqual(inputRefsOf({ sql: ok, other: '{input.orderNo} {input.day}' }), ['orderNo', 'day']);
  assert.equal(sqlExample('SELECT * FROM {locator.table} WHERE no = {input.orderNo} AND qty > {input.n} AND sku IN ({input.skus}) LIMIT 5', { orderNo: "RO1'x", n: '3', skus: 'A, B' }, { table: 'order_sku' }, [{ name: 'n', type: 'integer' }, { name: 'skus', type: 'list' }]),
    "SELECT * FROM order_sku WHERE no = 'RO1''x' AND qty > 3 AND sku IN ('A', 'B') LIMIT 5");
  assert.equal(sqlExample('SELECT {input.missing} LIMIT 1', {}), 'SELECT {input.missing} LIMIT 1', '沒有示例的參數照原樣顯示');
});

test('實時取值卡片：記錄、表格、查無資料、失敗；缺參數與取值規劃', () => {
  const record = realtimeCard({
    actionId: 'ACT-0028', name: '按補貨單號查狀態', state: 'done', terminal: true, shape: 'record', cite: '〔ACT-0028·實時·12-20 10:32〕',
    fields: [{ name: 'status', label: '狀態' }, { name: 'plan_qty', label: '計劃數量', unit: '件' }], record: { status: '30', plan_qty: 120 }, display: { status: '揀貨中' }, primary: { field: 'status', value: '30', text: '揀貨中' },
    inputs: { orderNo: 'RO2026121800012' }, fetchedAt: '2026-12-20T02:32:00Z', source: { pipeline: 'RPA（生產）', runId: 'run-0001' }, executionId: 'EX-1'
  });
  assert.match(record, /揀貨中/);
  assert.match(record, /120 件/);
  assert.match(record, /orderNo=RO2026121800012/);
  assert.match(record, /RPA 運行 run-0001/);
  const rows = Array.from({ length: 12 }, (_, i) => ({ sku: `SKU-${i}`, qty: i }));
  const table = realtimeCard({ actionId: 'ACT-0029', name: '明細', state: 'done', terminal: true, shape: 'table', fields: [{ name: 'sku', label: 'SKU' }, { name: 'qty', label: '數量' }], rows, display: rows.map(() => ({})), rowCount: 30, truncated: true });
  assert.equal((table.match(/<tr>/g) || []).length, 11, '表頭加前 10 行');
  assert.match(table, /共 30 行，這裡顯示前 10 行；超過行數上限的沒有返回/);
  assert.match(realtimeCard({ actionId: 'ACT-1', name: 'x', state: 'done', terminal: true, shape: 'record', empty: true, fields: [] }), /查無資料/);
  const failed = realtimeCard({ actionId: 'ACT-1', name: 'x', state: 'failed', terminal: true, error: '守衛不符：environment' });
  assert.match(failed, /守衛不符/);
  assert.doesNotMatch(failed, /rt-primary/, '失敗時不顯示數值');

  const need = needInputsHtml([{ actionId: 'ACT-0004', name: '查詢可售庫存', found: { sku: 'SKU-1' }, missing: [{ name: 'warehouse', label: '倉庫', options: [{ value: 'SH02', label: '上海二號倉', source: 'file' }], from: [{ type: 'file', name: '倉庫代碼對照表.csv', version: 1, count: 6 }] }] }]);
  assert.match(need, /name="ACT-0004:warehouse"/);
  assert.match(need, /上海二號倉/);
  assert.match(need, /倉庫代碼對照表\.csv/);
  const plan = planHtml({ method: 'rule', candidates: [{ actionId: 'ACT-0004', name: '查詢可售庫存', score: 7, picked: true, reasons: ['格式命中 SKU：SKU-1'], inputs: { sku: 'SKU-1' }, missing: [] }, { actionId: 'ACT-0005', name: '別的', score: 0, picked: false, reasons: [], inputs: {}, missing: ['x'] }] });
  assert.match(plan, /ACT-0004/);
  assert.match(plan, /已選/);
  assert.match(plan, /未選/);
});

test('返回欄位的預設勾選：已宣告的欄位才勾上；還沒宣告欄位的非 SQL 場景全部勾上', () => {
  const declared = [{ name: 'ddl', type: 'text' }];
  assert.equal(fieldOn('ddl', declared, null), true);
  assert.equal(fieldOn('instanceId', declared, null), false, '修改已有的取值 Action：契約裡多出來的出參不預設返回');
  assert.equal(fieldOn('environment', declared, null), false);
  assert.equal(fieldOn('instanceId', [], null), true, '新建：非 SQL 場景的出參預設全部返回');
  assert.equal(fieldOn('order_no', [], 'sql'), false, 'SQL 場景等試取值後再選');
  assert.equal(fieldOn('order_no', [{ name: 'order_no' }], 'sql'), true);
});
