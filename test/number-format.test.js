// 數值的易讀顯示（docs/design/number-display.md）的純函數：需求附的單元格用例、列名識別、進位、排序、表頭、圖表度量。
// 畫面和手動設置的隔離在 ui-number-format.test.js。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import zhCN from '../web/assets/locales/zh-CN.js';
import en from '../web/assets/locales/en.js';
import { parseCsv } from '../web/assets/csv.js';
import { percent } from '../web/assets/chart-core.js';
import { columnRule, effectiveRule, formatCell, sayCell, sortRows, headerTexts, measureFormat, formatMeasure, manualRule } from '../web/assets/number-format.js';
import { headerDigest } from '../web/assets/format-prefs.js';

const cn = k => zhCN[k];
const show = (column, raw, set = null, t = cn) => sayCell(formatCell(raw, effectiveRule(column, set)), t);
const kind = name => { const r = columnRule(name); return r.kind === 'text' ? r.why : [r.kind, r.in || r.unit].filter(Boolean).join(':'); };
const sample = parseCsv(readFileSync(new URL('../docs/samples/number-display.csv', import.meta.url), 'utf8')).records.map(r => r.cells);

test('需求附的單元格用例逐條相符', () => {
  const { cases } = JSON.parse(readFileSync(new URL('./number-format-cases.json', import.meta.url), 'utf8'));
  const sets = { auto: null, text: { k: 'text' }, yuanToWan: { k: 'money', in: 'yuan', out: 'wan' }, ratio: { k: 'ratio', in: 'decimal' }, percent: { k: 'ratio', in: 'percent' } };
  assert.ok(cases.length >= 60);
  // mode 為 raw 的是原值視圖，不經過這些函數（畫面測試裡查）
  for (const c of cases.filter(x => x.mode !== 'raw')) assert.equal(show(c.column, c.raw, sets[c.mode]), c.expected, c.id);
});

test('樣例第一行和需求第 1 節的表相同', () => {
  assert.deepEqual(sample[1].slice(0, 10).map((raw, j) => show(sample[0][j], raw)), ['00073', '2.59 亿元', '368.42 万元', '1,250.40 元', '-1.57 万元', '8.77%', '32.67%', '1.25 个百分点', '23,456', '3.50 天']);
});

test('列名識別：單位要獨立寫出，繁簡、全半形、大小寫、括號都認得；複合單位、外幣、倍數和互相矛盾的不猜', () => {
  const want = {
    'money:yuan': ['金額_元', '金额(单位:元)', '金额_人民币_元', 'amount_yuan', '收入(元)_本月'],
    'money:wan': ['預算金額（萬元）', '收入(人民币万元)'],
    'money:yi': ['预算 亿元', '預算金額_億元'],
    'ratio:decimal': ['佔比', '貢獻率', '到场率（去年）', '毛利率', '续费率', '混合比例', '美元占比'],
    'ratio:percent': ['占比(%)', '同比％', '完成度_百分數', 'discount_percent'],
    pp: ['同比差_百分點', '变化(PP)'],
    'duration:min': ['開放時長_分鐘'], 'duration:s': ['耗时(秒)', '95%分位耗时_秒'], 'duration:ms': ['duration_ms'], 'duration:h': ['时长_小时'], 'duration:d': ['布展天数', '有效期_天'],
    count: ['展品數量', '參觀人次', 'SKU数量', '动销SKU数', 'sales_qty'],
    identifier: ['展館編碼', '單號', '展馆ID', 'venueID', 'skuCode', 'SKU', 'order_no', '联系电话', '場次日期', '版本號', '展馆编码(旧)', '时间戳_秒'],
    conflict: ['占比(%)_百分点', '金额(美元)_万元', '费用率_元', '退货率(‰)', '毛利率_bp', '金额_元（万元）'],
    unknown: ['值', '变化', '分数', '收入', '时长', '金额_美元', '单价_元/件', '产能(件/小时)', '人次/天', '所属单元', '金额_千元', '汇率', '频率', '人工效率', '库存周转率', '费率', '完成百分比', 'account', 'paid', 'constructor', '']
  };
  for (const [k, names] of Object.entries(want)) for (const n of names) assert.equal(kind(n), k, n);
});

test('金額進位、小值和固定單位；百分數、百分點和時長的小值不顯示成 0', () => {
  const wan = { k: 'money', in: 'yuan', out: 'wan' };
  const cases = [['99999999.994999', null, '1.00 亿元'], ['99994999.99', null, '9,999.50 万元'], ['-9999.995', null, '-1.00 万元'], ['0.005', null, '0.01 元'], ['0.0049999', null, '<0.01 元'], ['123456789012345678901234567890.125', null, '1,234,567,890,123,456,789,012.35 亿元'], ['99999999.99', wan, '10,000.00 万元'], ['-5', wan, '-0.01 万元 < 值 < 0 万元'], ['0', wan, '0'], ['+12.5', null, '12.50 元'], ['.5', null, '0.50 元']];
  for (const [raw, set, want] of cases) assert.equal(show('金额_元', raw, set), want, raw);
  assert.equal(show('变化(pp)', '0.001'), '<0.01 个百分点');
  assert.equal(show('变化(pp)', '0'), '0.00 个百分点');
  assert.equal(show('耗时_秒', '-0.001'), '-0.01 秒 < 值 < 0 秒');
  assert.equal(show('到场率', '0.00009999'), '<0.01%');
  assert.equal(show('到场率', '-0.0001'), '-0.01%');
  assert.equal(show('到场率', '12.5'), '1,250.00%');
  assert.equal(show('到场率', '0.10005'), '10.01%', '恰好一半時遠離零');
});

test('不是純數字的照原文，不做部分解析；儲存格自己帶的 % 只對那一格生效', () => {
  for (const raw of ['1,234.50', '¥12', '12元', '1e-3', '2034-05-01', '--1', '1.2.3', 'NaN', '-', '5.', '8.4%', '１２']) assert.equal(show('金额_元', raw), raw);
  assert.equal(show('测量值', '8.4%'), '8.40%');
  assert.equal(show('到场率', '8.4 ％'), '8.40%');
  assert.equal(show('展馆编码', '8.4%'), '8.4%');
  assert.equal(show('同比差_百分点', '8.4%'), '8.4%');
  assert.equal(show('备注', ' '), '—');
  assert.equal(show('参观人次', undefined), '—', '這一行比表頭短');
  assert.equal(show('参观人次', '-0012.500'), '-12.5');
});

test('排序按同一基礎單位的原始數值；空的和無效的一直在最後，相等的保持先後', () => {
  const sort = (name, col, dir, set = null) => sortRows(col.map((c, i) => ({ r: [c], i })), 0, dir, effectiveRule(name, set)).map(x => x.r[0]);
  const adj = sample.slice(1).map(r => r[4]);
  assert.deepEqual(sort('预算调整_元', adj, 1), ['-15680.000000', '-32.0000', '0.0000', '1.231', '1.234', '', 'NULL']);
  assert.deepEqual(sort('预算调整_元', adj, -1), ['1.234', '1.231', '0.0000', '-32.0000', '-15680.000000', '', 'NULL']);
  assert.deepEqual(sort('到场率', ['0.5', '8.4%', 'x', '0.084', '', '0.0839'], 1), ['0.0839', '8.4%', '0.084', '0.5', 'x', '']);
  assert.deepEqual(sort('到场率', ['0.5', '8.4%', 'x', '0.084', '', '0.0839'], -1), ['0.5', '8.4%', '0.084', '0.0839', 'x', '']);
  assert.deepEqual(sort('占比(%)', ['9', '8.4%', '10'], 1), ['8.4%', '9', '10']);
  assert.deepEqual(sort('参观人次', ['9007199254740993', '9007199254740992', '-1'], 1), ['-1', '9007199254740992', '9007199254740993']);
  // 看不出來的列：數字按大小（負數、小數都對），文字按文字
  assert.deepEqual(sort('测量值', ['0.5', '乙', '0.25', '-3', '甲', '-12', ' '], 1).slice(0, 4), ['-12', '-3', '0.25', '0.5']);
  assert.equal(sort('测量值', ['0.5', '乙', ' ', '甲'], -1).pop(), ' ');
  // 標識符、手動設成原文的沿用文字排序
  assert.deepEqual(sort('展馆编码', ['00100', '00074', 'A1', ''], 1), ['00074', '00100', 'A1', '']);
  assert.deepEqual(sort('预算调整_元', ['b', '10', '9'], 1, { k: 'text' }), ['9', '10', 'b']);
});

test('表頭去掉已經跟著數字走的單位；去掉後撞名、或讀者改了格式時保留原名', () => {
  const heads = (names, sets = {}) => headerTexts(names, names.map((n, j) => effectiveRule(n, sets[j])));
  assert.deepEqual(heads(sample[0]), ['展馆编码', '预算金额', '展陈费用', '材料费', '预算调整', '到场率', '费用占比', '同比差', '参观人次', '布展天数', '测量值', '场次日期', '开放时长', '备注']);
  assert.deepEqual(heads(['预算金额（万元）', '变化率（%）', '同比%', '金额 (单位：元)', '95%分位耗时_秒', '元']), ['预算金额', '变化率', '同比', '金额', '95%分位耗时', '元']);
  assert.deepEqual(heads(['金额_元', '金额_万元', '到场_%', '到场', '数量', '金额_元']), ['金额_元', '金额_万元', '到场_%', '到场', '数量', '金额_元']);
  assert.deepEqual(heads(['金额_元', '费用_元'], { 0: { k: 'text' }, 1: { k: 'money', in: 'yuan', out: 'wan' } }), ['金额_元', '费用']);
  assert.deepEqual(heads(['金额_元'], { 0: { k: 'money', in: 'wan', out: 'auto' } }), ['金额_元'], '改了原始單位，表頭寫的單位和讀者說的不同');
});

test('手動設置壞了當作沒有；重名的列、不同的表頭有不同的摘要', () => {
  for (const bad of [undefined, null, 'x', {}, { k: 'money' }, { k: 'money', in: 'usd', out: 'auto' }, { k: 'ratio', in: '' }, { k: 'duration', unit: 'constructor' }, { k: 'toString' }]) assert.equal(manualRule(bad), null);
  assert.notEqual(headerDigest(['a', 'b']), headerDigest(['b', 'a']));
  assert.notEqual(headerDigest(['a,b']), headerDigest(['a', 'b']));
  assert.equal(headerDigest(['金额_元']), headerDigest(['金额_元']));
  assert.doesNotMatch(headerDigest(['金额_元']), /金额/);
});

test('圖表的度量：單位看配置和列名，兩邊不同時照作者寫的；比例類的手動設置不適用', () => {
  const say = (n, measure, set = null) => sayCell(formatMeasure(n, measureFormat(measure, set)), cn);
  assert.equal(say(100000, { column: '金额_元' }), '10.00 万元');
  assert.equal(say(100000, { column: 'amount', unit: '元' }), '10.00 万元');
  assert.equal(say(100000, { column: '金额_元', unit: '元' }), '10.00 万元');
  assert.equal(say(12345, { column: 'amount', unit: '万元' }), '1.23 亿元');
  assert.equal(say(100000, { column: '金额_元', unit: '万元' }), '100,000 万元');
  assert.equal(say(100000, { column: '金额_元', unit: '行' }), '100,000 行');
  assert.equal(say(100000, { column: '金额_美元', unit: '美元' }), '100,000 美元');
  assert.equal(say(12345, { column: 'n', unit: 's' }), '12,345 s', '作者寫的單位照原樣');
  assert.equal(say(12345, { column: 'n' }), '12,345');
  assert.equal(say(0, { column: 'n', unit: '行' }), '0 行');
  assert.equal(say(120, { column: '开放时长_分钟' }), '120.00 分钟');
  assert.equal(say(100000, { column: '金额_元' }, { k: 'money', in: 'yuan', out: 'yuan' }), '100,000.00 元');
  assert.equal(say(100000, { column: '金额_元' }, { k: 'text' }), '100000 元');
  assert.equal(say(100000, { column: '金额_元' }, { k: 'ratio', in: 'decimal' }), '10.00 万元');
  assert.deepEqual([percent(0, 5), percent(0, 0), percent(1, 100000), percent(55, 100), percent(99999, 100000)], ['0%', '—', '<0.01%', '55.00%', '>99.99%']);
});

test('英文介面：單位有英文寫法，小值的說明也翻譯', () => {
  const t = k => en[k];
  assert.equal(show('金额_元', '258700000', null, t), '2.59 ×100M CNY');
  assert.equal(show('金额_元', '-0.003', null, t), '-0.01 CNY < value < 0 CNY');
  assert.equal(show('同比差_百分点', '1.25', null, t), '1.25 pp');
});
