// 文檔裡的交互圖表（docs/design/interactive-charts.md）：配置校驗、匯總和比例、體檢 D15、發布綁定附件版本、
// 歷史重現、讀者權限、搜索與問答、壓縮包導出。畫面和聯動在 ui-charts.test.js。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { SAMPLE, SAMPLE_V2, chartConfig, docBody, fence, as, draftWithChart, saveBody, publish } from './charts-fixture.js';
import {
  parseChartConfig, chartFromText, chartView, defaultSelection, pickFirst, percent, findChartBlocks, chartRefs, chartsAsText, replaceCharts,
  chartSource, problemText, suggestColumns, monthsOf, dayRanges, CHART_LIMITS
} from '../web/assets/chart-core.js';
import { parseCsv } from '../web/assets/csv.js';
import { extractRefs } from '../web/assets/markdown.js';
import { readZip } from '../src/services/zip.js';
import { sanitize } from '../src/services/qa-scope.js';

const F = 'FILE-0001';
const parse = c => parseChartConfig(typeof c === 'string' ? c : JSON.stringify(c));
const config = (over = {}) => { const r = parse(chartConfig(F, over)); assert.ok(r.ok, JSON.stringify(r.error)); return r.config; };
const build = (csv, over = {}) => chartFromText(String(csv), config(over));
const sample = () => build(SAMPLE).index;
const nums = v => [v.whole, v.l1.n, v.l2.n, ...v.items.map(x => x.n)];
const shares = v => [percent(v.whole, v.monthTotal), percent(v.l1.n, v.l1.base), percent(v.l2.n, v.l2.base), ...v.items.map(x => percent(x.n, x.base))];
const codes = r => r.problems.map(p => p.code);

test('需求 §6 的樣例：每一組選擇的數量和佔比', () => {
  const ix = sample();
  // 默認：4 月 1 日、甲馆、一区
  const d1 = chartView(ix, defaultSelection(ix));
  assert.deepEqual(nums(d1), [40, 20, 12, 8, 3, 1]);
  assert.deepEqual(shares(d1), ['50.00%', '50.00%', '60.00%', '66.67%', '25.00%', '8.33%']);
  assert.deepEqual([percent(d1.l2.n, d1.l2.whole), ...d1.items.map(x => percent(x.n, x.whole))], ['30.00%', '20.00%', '7.50%', '2.50%']);
  assert.equal(d1.activeDays, 2);
  assert.deepEqual(d1.items.map(x => x.label), ['觸屏', '按鍵', '掃碼'], '按字典的順序');
  // 4 月 2 日：保留路徑
  const d2 = chartView(ix, { ...defaultSelection(ix), day: '2032-04-02' });
  assert.deepEqual(nums(d2), [24, 16, 8, 0, 4, 4]);
  assert.deepEqual(shares(d2).slice(3), ['0.00%', '50.00%', '50.00%']);
  // 4 月 1 日換到乙馆：只有一区，掃碼 100%；不沿用甲馆的一区
  const other = chartView(ix, { day: '2032-04-01', path: pickFirst(ix, '乙馆') });
  assert.deepEqual(nums(other), [40, 20, 20, 0, 0, 20]);
  assert.deepEqual(shares(other).slice(3), ['0.00%', '0.00%', '100.00%']);
  // 4 月 3 日：甲馆 0%，一区和末級沒有分母
  const d3 = chartView(ix, { day: '2032-04-03', path: ['甲馆', '一区'] });
  assert.deepEqual(nums(d3), [16, 0, 0, 0, 0, 0]);
  assert.deepEqual(shares(d3), ['20.00%', '0.00%', '—', '—', '—', '—']);
  // 4 月 4 日顯式的零、4 月 5 日沒有數據，都不畫成滿柱
  assert.equal(chartView(ix, { day: '2032-04-04', path: ['甲馆', '一区'] }).dayState, 'zero');
  assert.equal(chartView(ix, { day: '2032-04-05', path: ['甲馆', '一区'] }).dayState, 'missing');
  assert.deepEqual(d1.bars.slice(0, 6).map(b => b.state), ['ok', 'ok', 'path_zero', 'zero', 'missing', 'missing']);
  assert.equal(d1.bars.length, 30);
  assert.equal(ix.missing.length, 26);
  assert.deepEqual(dayRanges(ix.missing), [['2032-04-05', '2032-04-30']]);
  // 全月：合計相除，不是每天的佔比再平均
  const m = chartView(ix, { day: null, path: ['甲馆', '一区'] });
  assert.deepEqual(nums(m), [80, 36, 20, 8, 7, 5]);
  assert.deepEqual(shares(m), ['100.00%', '45.00%', '55.56%', '40.00%', '35.00%', '25.00%']);
});

test('比例的寫法：兩位小數四捨五入，極小和接近全部的不寫成 0% 或 100%', () => {
  assert.equal(percent(1, 3), '33.33%');
  assert.equal(percent(2, 3), '66.67%');
  assert.equal(percent(1, 20000), '<0.01%');
  assert.equal(percent(1, 10000), '0.01%');
  assert.equal(percent(19999, 20000), '>99.99%');
  assert.equal(percent(0, 5), '0.00%');
  assert.equal(percent(5, 5), '100.00%');
  assert.equal(percent(0, 0), '—');
  assert.equal(percent(4503599627370496, 9007199254740991), '50.00%', '大數不丟精度');
});

test('原碼：保留前導零和大小寫，空值和字面的「未填寫」分開，父子路徑完整分組，字典外的標待確認', () => {
  const csv = 'day,venue,zone,mode,n\n2032/4/1,A,z,1,1\n2032-04-01,a,z,01,2\n2032-04-01,A,z,,3\n2032-04-01,A,z,未填寫,4\n2032-04-01,A,z,  ,5\n';
  const r = build(csv, { dimensions: [{ column: 'venue' }, { column: 'zone' }, { column: 'mode', values: [{ code: '01', label: '觸屏' }] }], defaultSelection: undefined });
  assert.deepEqual(codes(r), ['unmapped']);
  const v = chartView(r.index, defaultSelection(r.index));
  assert.deepEqual(v.path, ['A', 'z'], '合計最多的在前');
  assert.deepEqual(v.items.map(x => [x.code, x.n, x.empty, x.unknown]), [['01', 0, false, false], ['', 8, true, false], ['未填寫', 4, false, true], ['1', 1, false, true]]);
  assert.equal(chartView(r.index, { day: null, path: pickFirst(r.index, 'a') }).l2.n, 2, '同名的二級分屬不同的一級');
  // 顏色跟著分類走：換路徑後同一個分類的 slot 不變
  const slot = (path, code) => chartView(r.index, { day: null, path }).items.find(x => x.code === code)?.slot;
  assert.equal(slot(['A', 'z'], '01'), slot(['a', 'z'], '01'));
});

test('配置校驗：版本、類型、欄位、列、字典、日期、默認選擇', () => {
  const bad = (over, code) => { const r = parse(typeof over === 'string' ? over : { ...chartConfig(F), ...over }); assert.equal(r.ok, false, JSON.stringify(over)); assert.equal(r.error.code, code, JSON.stringify(over)); assert.ok(problemText(r.error).key); };
  bad('{ not json', 'json');
  bad('[]', 'shape');
  bad({ schemaVersion: 2, future: 1 }, 'schema_version');
  bad({ kind: 'heatmap' }, 'kind');
  bad({ onClick: 'alert(1)' }, 'unknown_field');
  bad({ title: '' }, 'title');
  bad({ source: { attachment: 'SAMPLE_ATTACHMENT' } }, 'attachment');
  bad({ source: { attachment: 'https://example.com/a.csv' } }, 'attachment');
  bad({ source: { attachment: F, url: 'x' } }, 'unknown_field');
  bad({ month: '2032-13' }, 'month');
  bad({ dateColumn: '' }, 'column');
  bad({ dimensions: chartConfig(F).dimensions.slice(0, 2) }, 'dimensions');
  bad({ dimensions: [{ column: 'venue' }, { column: 'venue' }, { column: 'mode' }] }, 'column_reuse');
  bad({ dimensions: [{ column: 'venue' }, { column: 'zone' }, { column: 'mode', values: [{ code: 1, label: '觸屏' }] }] }, 'value_code');
  bad({ dimensions: [{ column: 'venue' }, { column: 'zone' }, { column: 'mode', values: [{ code: '01', label: 'x' }, { code: '01', label: 'y' }] }] }, 'value_dup');
  bad({ measure: { column: 'n', aggregate: 'avg' } }, 'aggregate');
  bad({ coverage: { from: '2032-04-02', to: '2032-05-01' } }, 'coverage');
  bad({ defaultSelection: { day: '2032-05-01' } }, 'default_day');
  bad({ defaultSelection: { path: ['a', 'b', 'c'] } }, 'default_path');
  bad(`{"schemaVersion":1,"x":"${'x'.repeat(CHART_LIMITS.chars)}"}`, 'too_large');
  // 可以省略標題、名稱、字典、默認選擇
  const min = parse({ schemaVersion: 1, kind: 'daily-drilldown', source: { attachment: F }, month: '2032-04', dateColumn: 'day', dimensions: [{ column: 'venue' }, { column: 'zone' }, { column: 'mode' }], measure: { column: 'n' } });
  assert.ok(min.ok);
  assert.equal(min.config.dimensions[0].label, 'venue');
  assert.equal(chartView(chartFromText(String(SAMPLE), min.config).index, defaultSelection(chartFromText(String(SAMPLE), min.config).index)).day, null, '沒寫日期時是全月');
});

test('CSV 校驗：指出行號或列名，不截斷、不猜列名、不把異常值當零', () => {
  const head = 'day,venue,zone,mode,n\n';
  const ok = '2032-04-01,a,b,c,1\n';
  const bad = (csv, code, extra = {}) => { const r = build(csv); assert.equal(r.index, null, csv); const p = r.problems.find(x => x.code === code); assert.ok(p, `${code}: ${JSON.stringify(r.problems)}`); for (const [k, v] of Object.entries(extra)) assert.equal(p[k], v); };
  bad(`${head}${ok}2032-02-30,a,b,c,1\n`, 'date', { line: 3, value: '2032-02-30' });
  bad(`${head}04/01/2032,a,b,c,1\n`, 'date', { line: 2 });
  bad(`${head}2032-04-01,a,b,c,\n`, 'measure_empty', { line: 2, column: 'n' });
  for (const v of ['1.5', '-1', '"1,000"', '1e3', 'x', '+2']) bad(`${head}${ok}2032-04-01,a,b,c,${v}\n`, 'measure_bad', { line: 3 });
  bad(`day,venue,zone,mode,n,n\n2032-04-01,a,b,c,1,2\n`, 'column_dup', { column: 'n' });
  bad(`day,venue,zone,n\n2032-04-01,a,b,1\n`, 'column_missing', { column: 'mode' });
  bad(`${head}2032-04-01,a,b,1\n`, 'width', { line: 2, got: 4, want: 5 });
  bad(`${head}2032-04-01,a,b,c,9007199254740991\n2032-04-01,a,b,c,1\n`, 'overflow');
  bad(`${head}2032-04-01,a,"b,c,1\n`, 'csv', { line: 2 });
  bad(`${head}2032-05-01,a,b,c,x\n`, 'measure_bad', { line: 2 });
  bad('', 'csv_empty');
  // 其他列、沒有用到的重複列、空行、CSV 裡現成的百分比都不影響
  const r = build('day,venue,zone,mode,n,pct,pct\n2032-04-01,a,b,c,1,0.9,x\n\n2032-05-01,a,b,c,7,1,\n');
  assert.equal(r.index.root.total, 1);
  assert.equal(r.index.outside, 1);
  // 本月沒有記錄：不是錯誤，畫面顯示空狀態
  assert.deepEqual(codes(build(`${head}2032-05-01,a,b,c,1\n`)), ['month_empty']);
  // 默認選擇不在數據裡：提醒，改用第一項
  const lost = build(`${head}${ok}`);
  assert.ok(codes(lost).includes('default_missing'));
  assert.deepEqual(defaultSelection(lost.index).path, ['a', 'b']);
});

test('coverage：作者寫明涵蓋的日期時，沒有記錄的日期按 0 計；範圍外有記錄是錯誤', () => {
  const r = build(SAMPLE, { coverage: { from: '2032-04-01', to: '2032-04-10' } });
  assert.equal(r.index.missing.length, 20);
  assert.equal(chartView(r.index, { day: '2032-04-05', path: ['甲馆', '一区'] }).dayState, 'zero');
  assert.equal(chartView(r.index, { day: '2032-04-11', path: ['甲馆', '一区'] }).dayState, 'missing');
  const out = build(SAMPLE, { coverage: { from: '2032-04-02', to: '2032-04-10' } });
  assert.ok(codes(out).includes('outside_coverage'));
  assert.equal(out.index, null);
});

test('一萬行以上：匯總正確、連續切換不錯位', () => {
  const rows = [];
  const want = new Map();
  let total = 0;
  for (let i = 0; i < 12000; i++) {
    const [day, a, b, c, n] = [`2032-04-${String((i % 28) + 1).padStart(2, '0')}`, `v${i % 5}`, `z${i % 7}`, `m${i % 6}`, (i * 37) % 11];
    rows.push([day, a, b, c, n].join(','));
    total += n;
    const k = `${day}|${a}|${b}`;
    want.set(k, (want.get(k) || 0) + n);
  }
  const t0 = performance.now();
  const ix = build(`day,venue,zone,mode,n\n${rows.join('\n')}\n`, { dimensions: [{ column: 'venue' }, { column: 'zone' }, { column: 'mode' }], defaultSelection: undefined }).index;
  assert.equal(ix.root.total, total);
  for (const [k, n] of want) {
    const [day, a, b] = k.split('|');
    const v = chartView(ix, { day, path: [a, b] });
    assert.equal(v.l2.n, n, k);
    assert.equal(v.items.reduce((s, x) => s + x.n, 0), n, '末級相加等於二級');
  }
  assert.ok(performance.now() - t0 < 5000);
});

test('圍欄與引用：圖表的附件算引用；其他代碼塊和縮排、引用段落裡的不算', () => {
  const md = `前言 [[FILE-0002]]\n\n${fence(chartConfig('FILE-0003'))}\n\n\`\`\`json\n${JSON.stringify(chartConfig('FILE-0004'))}\n\`\`\`\n\n  ${fence(chartConfig('FILE-0005'))}\n\n> \`\`\`kb-chart\n> ${JSON.stringify(chartConfig('FILE-0006'))}\n> \`\`\`\n\n後文 [[S-INV-0012]]\n`;
  assert.deepEqual(extractRefs(md).map(r => [r.id, r.line, !!r.chart]), [['FILE-0002', 1, false], ['FILE-0003', 3, true], ['S-INV-0012', extractRefs(md).at(-1).line, false]]);
  assert.deepEqual(findChartBlocks(md).map(b => b.nested), [false, true, true]);
  assert.deepEqual(chartRefs(fence('{ "source": { "attachment": "FILE-0009" }, "kind": "x" }')), [{ id: 'FILE-0009', line: 1 }], '配置有錯也算引用');
  const text = chartsAsText(docBody(chartConfig(F)));
  assert.match(text, /\[圖表\] 展館互動記錄；2032-04；展館；展區；互動方式：觸屏、按鍵、掃碼；數據 \[\[FILE-0001\]\]/);
  assert.doesNotMatch(text, /schemaVersion/);
  assert.equal(replaceCharts('沒有圖表\r\n', () => 'x'), '沒有圖表\r\n', '沒有圖表的正文一字不動');
});

test('編輯器猜列：日期、三個分類、最後一個整數列；月份從日期列取', () => {
  const { records } = parseCsv(String(SAMPLE));
  assert.deepEqual(suggestColumns(records), { dateColumn: 'day', measure: 'n', dimensions: ['venue', 'zone', 'mode'] });
  assert.deepEqual(monthsOf(records, 'day'), [['2032-04', records.length - 1]]);
});

test('圖表讀附件的哪一版：草稿讀發布時會用的，已發布的讀記下的', () => {
  const ref = { id: F, version: 2, pendingVersion: 3, forDoc: 'DOC-0001', state: 'ok' };
  const at = (r, o) => { const x = chartSource(r, o); return x && [x.version, x.pending, x.recorded]; };
  assert.deepEqual(at(ref, { docId: 'DOC-0001', draft: true }), [3, true, true]);
  assert.deepEqual(at(ref, { docId: 'DOC-0009', draft: true }), [2, false, true], '別的文檔上傳的新版本不用');
  assert.deepEqual(at({ ...ref, version: null, pendingVersion: 1 }, { docId: 'DOC-0009', draft: true }), [1, true, true]);
  assert.deepEqual(at(ref, { atVersion: 1 }), [1, false, true]);
  assert.deepEqual(at(ref, {}), [2, false, false]);
  assert.equal(chartSource({ id: F, state: 'missing' }, { draft: true }), null);
  assert.equal(chartSource(null), null);
});

test('發布綁定附件版本：附件單獨換版後已發布的圖表不變，修訂後才更新，歷史版本仍讀舊版', async t => {
  const s = await startServer();
  t.after(() => s.close());
  assert.equal((await s.admin('POST', '/admin/api/seed')).status, 201);
  const owner = await as(s, 'owner');
  const reader = await as(s, 'consumer');
  const doc = await draftWithChart(owner);

  // 草稿：發布計劃帶上圖表的附件；讀者看不到草稿和附件
  const draft = (await owner.call('GET', `/api/v1/docs/${doc.id}`)).body.data;
  assert.deepEqual(Object.keys(draft.withFiles), [doc.file]);
  assert.deepEqual(draft.attachments.map(a => [a.id, a.action]), [[doc.file, 'publish_first']]);
  assert.ok(draft.refs[doc.file].pendingEtag);
  assert.equal((await owner.get(`/api/v1/files/${doc.file}/download?pending=1`)).status, 200);
  for (const p of [`/api/v1/docs/${doc.id}`, `/api/v1/files/${doc.file}`, `/api/v1/files/${doc.file}/download`]) assert.equal((await reader.get(p)).status, 404, p);

  await publish(owner, doc.id);
  const v1 = (await reader.call('GET', `/api/v1/docs/${doc.id}`)).body.data;
  assert.equal(v1.files.find(f => f.id === doc.file).atVersion, 1);
  assert.equal(v1.refs[doc.file].version, 1);

  // 別處上傳新版本：待發布時讀者看不到，發布預覽說明這篇文檔不會跟著變
  assert.equal((await owner.send(`/api/v1/files/${doc.file}/versions`, SAMPLE_V2)).status, 201);
  const hidden = (await reader.call('GET', `/api/v1/docs/${doc.id}`)).body.data.refs[doc.file];
  for (const k of ['pendingVersion', 'pendingEtag', 'forDoc']) assert.equal(k in hidden, false, k);
  assert.ok([403, 404].includes((await reader.get(`/api/v1/files/${doc.file}/download?pending=1`)).status));
  const dry = (await owner.call('POST', `/api/v1/files/${doc.file}/publish`, { dryRun: true })).body.data;
  assert.deepEqual(dry.alsoUpdates, []);
  assert.deepEqual(dry.referrers.map(r => [r.id, r.charts, r.chartOnly]), [[doc.id, 1, true]]);
  assert.equal((await owner.call('POST', `/api/v1/files/${doc.file}/publish`, {})).status, 200);

  // 附件到 v2，文檔仍記 v1，讀者按 v1 下載到的是當時的內容
  const after = (await reader.call('GET', `/api/v1/docs/${doc.id}`)).body.data;
  assert.equal(after.version, 1);
  assert.equal(after.refs[doc.file].version, 2);
  assert.equal(after.files.find(f => f.id === doc.file).atVersion, 1);
  const total = async v => chartFromText((await reader.get(`/api/v1/files/${doc.file}/download?version=${v}`)).buf.toString(), config()).index.root.total;
  assert.equal(await total(1), 80);
  assert.equal(await total(2), 180);

  // 發布新修訂：綁定 v2；歷史 v1 仍是附件 v1
  await saveBody(owner, doc.id, docBody(chartConfig(doc.file, { title: '展館互動記錄（四月）' })));
  await publish(owner, doc.id, { note: '更新數據' });
  assert.equal((await reader.call('GET', `/api/v1/docs/${doc.id}`)).body.data.files.find(f => f.id === doc.file).atVersion, 2);
  assert.equal((await reader.call('GET', `/api/v1/docs/${doc.id}?version=1`)).body.data.files.find(f => f.id === doc.file).atVersion, 1);
});

test('體檢 D15：保存時提醒、發布時是錯誤，寫明行號或列名；從不擋保存；軟性問題不擋發布', async t => {
  const s = await startServer();
  t.after(() => s.close());
  assert.equal((await s.admin('POST', '/admin/api/seed')).status, 201);
  const w = await as(s, 'contributor');
  const bad = String(SAMPLE).replace('甲馆,一区,02,3', '甲馆,一区,02,3.5');
  const doc = await draftWithChart(w, { csv: Buffer.from(bad) });
  const lint = async (body, phase = 'publish') => (await w.call('POST', '/api/v1/docs/lint', { id: doc.id, title: '展館互動說明', summary: '摘要', fields: { topic: ['S-INV-0012'] }, body, phase })).body.data.filter(p => p.rule === 'D15');
  const line = bad.split('\n').findIndex(l => l.includes('3.5')) + 1;
  const [p] = await lint(docBody(chartConfig(doc.file)));
  assert.equal(p.level, 'error');
  assert.equal(p.fileId, doc.file);
  assert.equal(p.section, '概述');
  assert.match(p.message, new RegExp(`第 5 行的圖表讀附件 ${doc.file}《展館互動\\.csv》：第 ${line} 行的「n」是「3\\.5」`));
  assert.equal((await lint(docBody(chartConfig(doc.file)), 'save'))[0].level, 'warning');
  const pub = await w.call('POST', `/api/v1/docs/${doc.id}/publish`, {});
  assert.equal(pub.status, 422);
  assert.deepEqual(pub.body.error.problems.filter(x => x.level === 'error').map(x => x.rule), ['D15']);
  // 換一份正確的 CSV 後可以發布
  assert.equal((await w.send(`/api/v1/files/${doc.file}/versions?docId=${doc.id}`, SAMPLE)).status < 300, true);
  assert.deepEqual(await lint(docBody(chartConfig(doc.file))), []);
  // 配置錯誤、嵌在引用裡、本月沒有數據、沒寫名稱的原碼
  assert.match((await lint(docBody('{')))[0].message, /不是合法的 JSON/);
  assert.match((await lint(docBody().replace('圖表後的正文。', `> \`\`\`kb-chart\n> {}\n> \`\`\``)))[0].message, /頂格/);
  assert.match((await lint(docBody(chartConfig(doc.file, { dateColumn: 'date' }))))[0].message, /CSV 沒有列「date」；現有的列：day, venue, zone, mode, n/);
  assert.deepEqual((await lint(docBody(chartConfig(doc.file, { month: '2032-05', defaultSelection: undefined })))).map(x => x.level), ['warning']);
  const dims = chartConfig(doc.file).dimensions;
  assert.deepEqual((await lint(docBody(chartConfig(doc.file, { dimensions: [dims[0], dims[1], { ...dims[2], values: dims[2].values.slice(0, 2) }] })))).map(x => x.level), ['info']);
  // 附件不存在由 D6 報，不重複
  const gone = (await w.call('POST', '/api/v1/docs/lint', { id: doc.id, title: 'x', summary: 'x', fields: {}, body: docBody(chartConfig('FILE-9999')), phase: 'publish' })).body.data;
  assert.ok(gone.some(x => x.rule === 'D6' && /FILE-9999/.test(x.message)));
  assert.equal(gone.some(x => x.rule === 'D15'), false);
  assert.equal((await publish(w, doc.id)).version, 1);
});

test('降級：章節、搜索不含配置原文，對外問答整段去掉，壓縮包換成靜態數值並帶上當時的附件版本', async t => {
  const s = await startServer();
  t.after(() => s.close());
  assert.equal((await s.admin('POST', '/admin/api/seed')).status, 201);
  const owner = await as(s, 'owner');
  const reader = await as(s, 'consumer');
  const doc = await draftWithChart(owner, { body: f => docBody(chartConfig(f, { title: '展館 *互動* 記錄' })) });
  await publish(owner, doc.id);
  assert.equal((await owner.send(`/api/v1/files/${doc.file}/versions`, SAMPLE_V2)).status, 201);
  assert.equal((await owner.call('POST', `/api/v1/files/${doc.file}/publish`, {})).status, 200);

  const sec = (await reader.call('GET', `/api/v1/docs/${doc.id}/sections`)).body.data.sections.find(x => x.heading === '概述');
  assert.match(sec.text, /\[圖表\] 展館/);
  assert.doesNotMatch(sec.text, /schemaVersion/);
  assert.deepEqual(sec.refs, [doc.file]);
  const hit = (await reader.call('GET', `/api/v1/docs?q=${encodeURIComponent('掃碼')}`)).body.data;
  assert.ok(hit.some(x => x.id === doc.id), '搜得到字典裡的名稱');

  const clean = sanitize(s.srv.store, docBody(chartConfig(doc.file)));
  assert.doesNotMatch(JSON.stringify(clean.text ?? clean.md ?? clean.body ?? clean), /venue|展館互動記錄|schemaVersion/);

  const files = readZip((await reader.get('/api/v1/docs/export?format=zip')).buf);
  const names = [...files.keys()];
  const md = files.get(names.find(n => n.includes(doc.id))).toString();
  assert.doesNotMatch(md, /kb-chart|schemaVersion/);
  assert.match(md, /\*\*圖表：展館 \\\*互動\\\* 記錄\*\*（2032 年 4 月）/);
  assert.match(md, /選中條件：4 月 1 日（.+?） · 展館 甲馆 · 展區 一区/);
  assert.match(md, /\| 互動方式：觸屏 \| 8 行 \| 佔一区 66\.67% \|/);
  assert.match(md, /缺 26 天/);
  const link = md.match(/數據：\[展館互動\.csv\]\((.+?)\) v1/)[1];
  const csv = names.find(n => n.endsWith('-v1.csv'));
  assert.ok(csv && decodeURIComponent(link).endsWith(csv.split('/').pop()), link);
  assert.match(files.get(csv).toString(), /甲馆,一区,01,5/);
});
