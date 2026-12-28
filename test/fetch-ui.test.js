// 後台取值介面的純函數（web/assets/fetch.js）：引用顏色、缺參數表單、SQL 即時檢查、代入示例、實時取值卡片。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { valueView, fenced } from '../web/assets/value-view.js';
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

const DDL = "CREATE TABLE `demo_exhibit` (\n  `id` bigint COMMENT '主键',\n  `note` varchar(64) COMMENT '<b>示例</b> \"引號\"',\n  PRIMARY KEY (`id`)\n)\n";
const unescape = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
/** 方框裡的原文（瀏覽器會去掉 <pre> 後面的第一個換行）。 */
const blocks = html => [...html.matchAll(/<pre tabindex="0">\n([\s\S]*?)<\/pre>/g)].map(m => unescape(m[1]));
const card = (fields, record, extra = {}) => realtimeCard({ actionId: 'ACT-0001', name: '表結構查詢', state: 'done', terminal: true, shape: 'record', fields, record, ...extra });

test('值的顯示方式：短值、一句話、長文字；原文不變', () => {
  const kind = (v, type) => valueView(v, type).kind;
  assert.deepEqual([0, 120, false, 'RO2026121800012', '揀貨中', null, undefined, ''].map(v => kind(v)), Array(8).fill('short'));
  assert.deepEqual([0, false, null].map(v => valueView(v).text), ['0', 'false', '—']);
  assert.equal(kind('因上海一號倉盤點，本單延遲到次日上午出庫，請門店提前安排人手。'), 'line');
  assert.deepEqual(['a'.repeat(120), 'a'.repeat(121)].map(v => kind(v)), ['line', 'block'], '超過 120 個字才算長文字');
  assert.equal(kind('第一行\n第二行'), 'block');
  assert.deepEqual([kind('x', 'text'), kind(null, 'text')], ['block', 'short'], '宣告為長文字的放進方框，沒有值的照舊顯示 —');
  assert.deepEqual(valueView(DDL), { kind: 'block', text: DDL }, '換行和縮排照原樣');
  assert.deepEqual(valueView({ a: 1 }), { kind: 'line', text: '{"a":1}' });
  const cfg = { hosts: ['10.0.0.1', '10.0.0.2'], owner: '計劃補貨組', ttl: '30m', retry: 3 };
  assert.deepEqual(valueView(cfg), { kind: 'block', text: JSON.stringify(cfg, null, 2) });
  assert.equal(fenced('a\n```\nb'), '````\na\n```\nb\n````');
});

test('取值卡片的主值：長文字進方框、內容和原文一致、不建立標籤；短值照舊放大', () => {
  const one = 'CREATE TABLE t ( ' + 'a int, '.repeat(40) + 'b int )';
  const cases = {
    指定主值: card([{ name: 'id' }, { name: 'ddl' }], { id: 1, ddl: DDL }, { primary: { field: 'ddl' } }),
    預設第一個欄位: card([{ name: 'ddl' }], { ddl: DDL }),
    沒有欄位: card([], null, { shape: 'value', value: DDL })
  };
  for (const [name, html] of Object.entries(cases)) {
    assert.deepEqual(blocks(html), [DDL], name);
    assert.doesNotMatch(html, /class="v[ "]|<b>/, name);
  }
  assert.match(cases.指定主值, /class="rt-body single"/, '佔滿整行，不擠在左邊的窄欄');
  assert.match(cases.指定主值, /<dt>id<\/dt><dd>1<\/dd>/, '其他欄位還在');
  assert.deepEqual(blocks(card([{ name: 'ddl' }], { ddl: one })), [one], '只有一行的不重排');
  const qty = card([{ name: 'qty', label: '數量', unit: '件' }], { qty: 0 });
  assert.match(qty, /<div class="v">0 <small class="unit">件<\/small><\/div>/);
  assert.match(card([{ name: 'log', label: '日誌', unit: 'UTF-8', type: 'text' }], { log: 'ok' }), /日誌 <small class="unit">UTF-8<\/small><\/small><div class="value-block">/);
  const mapped = card([{ name: 'status' }], { status: '30' }, { display: { status: '揀貨中' } });
  assert.match(mapped, /<div class="v">揀貨中<\/div><span class="code">30<\/span>/);
  assert.equal(blocks(card([{ name: 'k' }], { k: DDL }, { display: { k: '已建表' } })).length, 1, '代碼翻譯照舊放大，很長的原值放進方框');
});

test('取值卡片的其他欄位和表格：長文字進方框，對象不寫成 [object Object]，數字列表頭一起靠右', () => {
  const rest = card([{ name: 'table', label: '表名' }, { name: 'cfg', label: '配置', type: 'text' }, { name: 'ddl' }], { table: 'demo_exhibit', cfg: { ttl: '30m' }, ddl: DDL });
  assert.match(rest, /class="v">demo_exhibit</);
  assert.deepEqual(blocks(rest), ['{"ttl":"30m"}', DDL]);
  const grid = (rows, extra) => realtimeCard({ actionId: 'ACT-1', name: 'x', state: 'done', terminal: true, shape: 'table', rowCount: rows.length, fields: Object.keys(rows[0]).map(name => ({ name })), rows, display: rows.map(() => ({})), ...extra });
  const single = grid([{ Table: 't', 'Create Table': DDL }]);
  assert.doesNotMatch(single, /<table/, '只有一行又有長文字：按一條記錄顯示');
  assert.deepEqual(blocks(single), [DDL]);
  const table = grid([{ sku: 'SKU-1', qty: 5, status: '30', ddl: DDL }, { sku: 'SKU-2', qty: 12, status: '40', ddl: null }], { display: [{ status: '揀貨中' }, { status: '已完成' }] });
  assert.match(table, /<th>sku<\/th><th class="numeric">qty<\/th><th>status<\/th>/, '整列是數字才靠右；帶翻譯的代碼靠左');
  assert.match(table, /<pre class="cell-block" tabindex="0">\nCREATE TABLE/);
});

test('答案面板：代碼塊和表格不顯示成原始標記；其餘文字、換行和引用照舊', () => {
  const html = answerHtml(`表結構〔ACT-0001·實時·12-28 21:12〕：\n${fenced(DDL)}\n· 環境：生产\n\n| SKU | 數量 |\n| --- | --- |\n| a\\|b | 5 |\n結束`);
  assert.match(html, /^表結構<span class="cite-rt">〔ACT-0001·實時·12-28 21:12〕<\/span>：<div class="value-block">/);
  assert.deepEqual(blocks(html), [DDL]);
  assert.doesNotMatch(html, /```|\| ---/);
  assert.match(html, /<\/div>· 環境：生产\n<div class="table-scroll">/);
  assert.match(html, /<td class="">a\|b<\/td><td class="numeric">5<\/td>/);
  assert.match(html, /<\/div>結束$/);
  assert.equal(answerHtml('```\n沒有結尾 <b>'), '```\n沒有結尾 &lt;b&gt;');
  assert.equal(answerHtml('還有 **120** 件，電話 138**1234、139****5678'), '還有 <strong>120</strong> 件，電話 138**1234、139****5678');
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
