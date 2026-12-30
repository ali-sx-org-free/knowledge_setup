// 取值 Action 的原生入參契約（docs/api/input-contracts.md）：對象、整數陣列和長游標從調用者一路原樣送到 RPA。
// 場景、接口和數據都是合成的（scripts/mock-catalog.js）；派發了什麼，直接看模擬 RPA 收到的 JSON。
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer } from './helpers.js';
import { mockRpaApp } from '../scripts/mock-rpa.js';
import { catalogScene, catalogActions, pagedAction, CATALOG_SCENE, CATALOG_OPERATION, PAGE_CURSOR } from '../scripts/mock-catalog.js';
import { checkValue, checkSchema, VALUE_LIMITS } from '../web/assets/input-contract.js';
import { coerceInput, normalizeCallerInputs } from '../src/store/fetch-spec.js';
import { actionHash, reviewScope } from '../src/store/rpa.js';
import { actionDrift } from '../src/services/rpa-review.js';
import { STRUCTURE_LIMITS } from '../src/store/structure.js';

// 需求文件的合成樣例
const query = { code: 'D001', options: { limit: 0, active: false, note: null, labels: ['A', 'A'] }, pad: '' };
query.pad = 'x'.repeat(542 - JSON.stringify(query).length);
const cursor = 'Ab09_-+='.repeat(36);
const ids = Array.from({ length: 100 }, (_, i) => i + 1);
const first = { query, ids };
const next = { query, ids, cursor };
const expectedFirst = [query, ids, null];
const expectedNext = [query, ids, cursor];

const scene = catalogScene();
let t;
let rpa;
let rpaServer;
let pipe;
let paged;
let agent;
let restart;

const data = (r, status) => { assert.ok(status ? r.status === status : r.status < 300, JSON.stringify(r.body)); return r.body.data; };
const failed = (r, status, code) => { assert.equal(r.status, status, JSON.stringify(r.body)); if (code) assert.equal(r.body.error.code, code, JSON.stringify(r.body)); return r.body.error; };
const posts = () => [...rpa.state.runs.values()];
const sent = () => posts().at(-1).input;
async function noRun(fn) {
  const before = posts().length;
  const out = await fn();
  assert.equal(posts().length, before, '不能派發運行');
  return out;
}
const as = secret => (method, p, b) => t.call(method, p, b, { authorization: `Bearer ${secret}` });
const invoke = (inputs, id = paged, client = agent) => client('POST', `/api/v1/actions/${id}/invoke`, { inputs, wait: 10 });
const preview = (inputs, id = paged, extra = {}) => t.admin('POST', `/api/v1/actions/${id}/preview`, { inputs, ...extra });
const read = async id => data(await t.admin('GET', '/api/v1/actions')).find(a => a.id === id);
const execution = async id => data(await t.admin('GET', `/api/v1/action-executions/${id}`));
/** 分頁 Action 的一份修改：change 直接改草稿。 */
const variant = (change, o = {}) => { const a = structuredClone(pagedAction(pipe, o)); change(a, Object.fromEntries(a.inputs.map(d => [d.name, d]))); return a; };
const save = body => t.admin('POST', '/api/v1/actions', body);
const dry = body => t.admin('POST', '/api/v1/actions', { ...body, dryRun: true });
const problemsOf = error => error.problems.map(p => `${p.path}：${p.code}`);
/** 記錄、日誌裡不能出現的三樣東西。 */
const leaks = text => [cursor, query.pad, JSON.stringify(query), JSON.stringify(ids)].filter(s => text.includes(s));

before(async () => {
  rpa = mockRpaApp([scene], { token: 'demo-key', runMs: 10 });
  rpaServer = await new Promise(resolve => { const s = rpa.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const opts = { env: { RPA_TOKEN: 'demo-key' }, executions: { tickMs: 5, minPollMs: 0, backoffMs: 5 } };
  t = await startServer(opts);
  restart = async (env = {}) => { await t.close(); t = await startServer({ ...opts, env: { ...opts.env, ...env }, dataDir: t.dataDir }); };
  pipe = data(await t.admin('POST', '/api/v1/pipelines', { name: '示例目錄', type: 'rpa', baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, headers: { Authorization: 'Bearer ${env:RPA_TOKEN}' }, rpa: { pollIntervalMs: 5, maxPollIntervalMs: 10, maxConcurrent: 5, operationInputs: { [CATALOG_SCENE]: CATALOG_OPERATION } } })).id;
  const { secret } = await t.keyFor('agent', 'consumer', '示例調用方');
  agent = as(secret);
  paged = data(await noRun(() => save(pagedAction(pipe))), 201).id;
});
after(async () => {
  await t.close();
  await new Promise(r => { rpaServer.close(r); rpaServer.closeAllConnections(); });
});
beforeEach(() => { rpa.state.patch = null; rpa.state.hold = false; });

test('樣例符合需求：對象 542 字、游標 288 字、100 個編碼', () => {
  assert.deepEqual([JSON.stringify(query).length, cursor.length, ids.length], [542, 288, 100]);
  assert.equal(PAGE_CURSOR, cursor);
  assert.deepEqual([VALUE_LIMITS.depth, VALUE_LIMITS.nodes, VALUE_LIMITS.bytes], [STRUCTURE_LIMITS.depth, STRUCTURE_LIMITS.nodes, STRUCTURE_LIMITS.bytes]);
});

test('首次和續傳：預覽和模擬 RPA 收到的 args 都和給的完全一樣，每次調用只派發一次', async () => {
  await restart(); // 從倉庫重新載入的契約也一樣
  for (const [inputs, want] of [[first, expectedFirst], [next, expectedNext]]) {
    const p = data(await noRun(() => preview(inputs)));
    assert.deepEqual([p.problems, p.missing, p.inputs.args], [[], [], want]);
    const before = posts().length;
    const r = data(await invoke(inputs), 200);
    assert.equal(posts().length, before + 1);
    assert.deepEqual(sent().args, want);
    assert.equal(JSON.stringify(sent().args), JSON.stringify(want), '鍵的順序和數字的寫法也沒變');
    assert.equal(r.value, 2);
  }
  // 明確給 null 和省略一樣；鍵順序、重複項、前導零的文字、0、false、空陣列都保留
  const odd = { code: 'D001', pad: 'x', options: { note: '0042', active: false, labels: [], limit: 0 } };
  assert.equal(data(await invoke({ query: odd, ids: [3, 1, 1, 2], cursor: null }), 200).value, 2);
  assert.equal(JSON.stringify(sent().args), JSON.stringify([odd, [3, 1, 1, 2], null]));
});

test('返回的游標原樣拿去續傳；返回的對象沒有截斷', async () => {
  const open = variant(a => { a.name = '示例目錄：看原始響應'; a.result = { shape: 'record', primary: 'response.value.total', fields: [{ name: 'response.value.total', label: '總數' }, { name: 'response.value', label: '整個響應' }] }; });
  const id = data(await save(open), 201).id;
  const one = data(await invoke(first), 200);
  assert.equal(one.record['response.value.nextCursor'], cursor);
  assert.deepEqual(one.record['response.value.items'].map(x => x.key), ['0042']);
  const two = data(await invoke({ ...first, cursor: one.record['response.value.nextCursor'] }), 200);
  assert.deepEqual([two.record['response.value.items'].map(x => x.key), two.record['response.value.nextCursor']], [['0043'], null]);
  const raw = data(await invoke(next, id), 200).record['response.value'];
  assert.deepEqual(raw.received, expectedNext, '調用者拿到的對象和 RPA 返回的一樣');
});

test('長度和個數的邊界：前後端用同一份規則，超出的不派發，訊息有路徑、實際大小和上限', async () => {
  const defs = Object.fromEntries((await read(paged)).inputs.map(d => [d.name, d]));
  const long = n => 'A'.repeat(n);
  for (const n of [1, 200, 201, 288, 1024]) {
    assert.deepEqual(checkValue(defs.cursor, long(n)), []);
    assert.equal(data(await noRun(() => preview({ ...first, cursor: long(n) }))).inputs.args[2].length, n);
  }
  for (const n of [1, 50, 51, 100]) assert.equal(data(await noRun(() => preview({ query, ids: Array(n).fill(7) }))).inputs.args[1].length, n);
  const bad = [
    [{ cursor: long(1025) }, 'cursor', 'too_long', 1025, 1024],
    [{ cursor: '' }, 'cursor', 'pattern_mismatch'],
    [{ cursor: ` ${cursor}` }, 'cursor', 'pattern_mismatch'],
    [{ cursor: 12 }, 'cursor', 'type_mismatch'],
    [{ ids: Array(101).fill(7) }, 'ids', 'too_many', 101, 100],
    [{ ids: [] }, 'ids', 'too_few', 0, 1],
    [{ ids: [1, 2, '3'] }, 'ids[2]', 'type_mismatch'],
    [{ ids: [1, 2, 0] }, 'ids[2]', 'below_minimum', undefined, 1],
    [{ ids: '1,2,3' }, 'ids', 'type_mismatch'],
    [{ ids: null }, 'ids', 'null_not_allowed'],
    [{ query: JSON.stringify(query) }, 'query', 'type_mismatch'],
    [{ query: [query] }, 'query', 'type_mismatch'],
    [{ query: { ...query, options: { ...query.options, limit: 101 } } }, 'query.options.limit', 'above_maximum', undefined, 100],
    [{ query: { ...query, options: { ...query.options, limit: null } } }, 'query.options.limit', 'null_not_allowed'],
    [{ query: { ...query, options: { active: true, note: null, labels: [] } } }, 'query.options.limit', 'missing_field'],
    [{ query: { ...query, options: { ...query.options, labels: ['A', 'x'.repeat(17)] } } }, 'query.options.labels[1]', 'too_long', 17, 16],
    [{ query: { ...query, code: 'd001' } }, 'query.code', 'pattern_mismatch'],
    [{ query: { ...query, method: 'findMany' } }, 'query.method', 'unknown_field'],
    [{ ids: [9007199254740993] }, 'ids[0]', 'unsafe_number']
  ];
  for (const [change, at, code, actual, limit] of bad) {
    const inputs = { ...first, ...change };
    const e = failed(await noRun(() => invoke(inputs)), 400, 'invalid_input');
    assert.deepEqual([e.errors[0].path, e.errors[0].code, e.errors[0].actual, e.errors[0].limit], [at, code, actual, limit], JSON.stringify(e));
    assert.match(e.message, new RegExp(`^${at.replace(/[.[\]]/g, '\\$&')}：`));
    const name = Object.keys(change)[0];
    const mine = checkValue(defs[name], change[name]);
    assert.deepEqual([mine[0].path, mine[0].code], [at, code], '瀏覽器裡得到同樣的結論');
    const p = data(await noRun(() => preview(inputs)));
    assert.deepEqual([p.problems[0].path, p.problems[0].code], [at, code]);
    assert.ok(!p.problems.some(x => x.code === 'missing_inputs'), '不重複說沒有值');
    assert.deepEqual(leaks(JSON.stringify(e)), []);
    assert.ok(e.message.length < 300);
  }
  const e = failed(await noRun(() => invoke({ query })), 400, 'missing_inputs');
  assert.deepEqual(e.missing.map(m => [m.name, m.type, m.schema.maxItems]), [['ids', 'array', 100]]);
});

test('覆蓋固定配置、沒宣告的名稱、危險的鍵、太深太大：都在派發前拒絕', async () => {
  for (const [extra, at] of [[{ method: 'findMany' }, 'method'], [{ args: [1] }, 'args'], [{ rpa: { inputs: {} } }, 'rpa']]) {
    const e = failed(await noRun(() => invoke({ ...first, ...extra })), 400, 'invalid_input');
    assert.deepEqual([e.errors[0].path, e.errors[0].code], [at, 'unknown_field']);
  }
  failed(await noRun(() => t.call('POST', `/api/v1/actions/${paged}/invoke`, { inputs: first })), 401); // 沒有金鑰
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const inputs = JSON.parse(`{"query":{"${key}":{"a":1}},"ids":[1]}`);
    const e = failed(await noRun(() => invoke(inputs)), 400, 'invalid_input');
    assert.ok(e.errors.some(x => x.code === 'dangerous_key'), JSON.stringify(e));
  }
  const deep = n => (n ? { a: deep(n - 1) } : 1);
  for (const [value, code] of [[deep(20), 'too_deep'], [Object.fromEntries(Array.from({ length: 2100 }, (_, i) => [`k${i}`, i])), 'too_many_nodes']]) {
    const e = failed(await noRun(() => invoke({ query: value, ids })), 400, 'invalid_input');
    assert.equal(e.errors[0].code, code);
  }
  // 每個欄位都在上限內，合起來超過總量
  const wide = variant((a, d) => { a.name = '大內容'; d.query.schema.properties.pad.maxLength = 8192; d.cursor.maxLength = 8192; d.ids.schema.items = { type: 'string', maxLength: 8192 }; d.ids.example = ['y']; });
  const id = data(await save(wide), 201).id;
  assert.equal(failed(await noRun(() => invoke({ query, ids: Array(9).fill('y'.repeat(8000)) }, id)), 400, 'invalid_input').errors[0].code, 'too_large');
  const total = failed(await noRun(() => invoke({ query: { ...query, pad: 'x'.repeat(8192) }, ids: Array(7).fill('y'.repeat(8192)), cursor: 'A'.repeat(8192) }, id)), 400, 'inputs_invalid');
  assert.equal(total.problems[0].code, 'structure_too_large');
  // 內容是寫入語句：代入後再查一次
  const text = variant((a, d) => { a.name = '長文字'; d.cursor.pattern = '[\\s\\S]*'; });
  const free = data(await save(text), 201).id;
  assert.match(failed(await noRun(() => invoke({ ...first, cursor: 'DELETE FROM t WHERE 1=1' }, free)), 400, 'inputs_invalid').message, /寫入語句/);
  failed(await invoke({ ...first, cursor: 'x\n y ' }, free), 502); // 模擬服務不認得這個游標
  assert.equal(sent().args[2], 'x\n y ', '換行、結尾的空白由 pattern 決定，不會被去掉');
});

test('寫錯的契約不能保存：缺少的、不支持的約束逐項說明，不會默默忽略', async () => {
  const s = d => d.query.schema;
  const cases = [
    [(a, d) => { delete d.query.schema; }, ['inputs.query.schema：schema_shape']],
    [(a, d) => { delete s(d).additionalProperties; }, ['inputs.query.schema：schema_closed']],
    [(a, d) => { delete s(d).properties.options.type; }, ['inputs.query.schema.properties.options：schema_missing']],
    [(a, d) => { delete d.ids.schema.items; }, ['inputs.ids.schema：schema_missing']],
    [(a, d) => { d.ids.schema.uniqueItems = true; }, ['inputs.ids.schema.uniqueItems：schema_unsupported']],
    [(a, d) => { d.ids.schema.items.maxLength = 3; }, ['inputs.ids.schema.items.maxLength：schema_unsupported']],
    [(a, d) => { s(d).properties.code = { oneOf: [] }; }, ['inputs.query.schema.properties.code：schema_missing']],
    [(a, d) => { s(d).required.push('nope'); }, ['inputs.query.schema.required：schema_required']],
    [(a, d) => { d.ids.schema.maxItems = 1001; }, ['inputs.ids.schema.maxItems：schema_integer']],
    [(a, d) => { d.cursor.maxLength = 8193; }, ['inputs.cursor.maxLength：schema_integer']],
    [(a, d) => { delete d.cursor.pattern; }, ['inputs.cursor：schema_missing']],
    [(a, d) => { s(d).properties.pad.pattern = '(x+'; }, ['inputs.query.schema.properties.pad.pattern：schema_pattern']],
    [(a, d) => { s(d).properties.pad.pattern = '^(x+)+$'; }, ['inputs.query.schema.properties.pad.pattern：schema_pattern_slow']],
    [(a, d) => { d.query.schema = { type: 'array', items: { type: 'integer' } }; }, ['inputs.query.schema.type：schema_root']],
    [(a, d) => { d.cursor.nullable = false; }, ['inputs.cursor.default：null_not_allowed']],
    [(a, d) => { delete d.cursor.default; }, ['inputs.cursor.default：invalid_input']],
    [(a, d) => { d.cursor.required = true; }, ['inputs.cursor.default：invalid_input']],
    [(a, d) => { d.cursor.enum = ['a']; }, ['inputs.cursor：invalid_input']],
    [(a, d) => { d.query.pattern = '.*'; }, ['inputs.query：invalid_input']],
    [(a, d) => { d.ids.example = [0]; }, ['inputs.ids.example[0]：below_minimum']],
    [a => { a.rpa.inputs.resultPath = '/data/{input.cursor}'; }, ['rpa.inputs.resultPath：invalid_input']],
    [a => { a.rpa.inputs.args[1] = ['x{input.ids}']; }, ['rpa.inputs.args[1][0]：invalid_input']],
    [a => { a.rpa.inputs.resultPath = '{input.cursor}'; }, ['rpa.inputs.resultPath：invalid_input']],
    [a => { a.check.expect.push({ output: 'response.value.nextCursor', equals: '{input.cursor}' }); }, ['check.expect[2].equals：invalid_input']]
  ];
  for (const [change, want] of cases) {
    const e = failed(await noRun(() => save(variant(change))), 400);
    assert.deepEqual(problemsOf(e), want, e.message);
    assert.ok(e.problems.every(p => p.message && !/undefined|\{\w+\}(?!.*input)/.test(p.message)), e.message);
  }
  // 清單寫了不會生效的 maxItems：以前默默丟掉，現在說明改用 array
  assert.match(failed(await save(variant((a, d) => { Object.assign(d.ids, { type: 'list', schema: undefined, example: undefined, pattern: '[0-9]+', maxItems: 100 }); })), 400).message, /不支持 maxItems.*type: array/);
  // 巢狀的約束也不會漏掉
  assert.deepEqual(checkSchema({ type: 'object', additionalProperties: false, properties: { a: { type: 'object', additionalProperties: false, properties: { b: { type: 'string', format: 'uri' } } } } }, 'object').map(p => p.path), ['schema.properties.a.properties.b.format']);
  // 只有 RPA 取值支持
  const http = data(await t.admin('POST', '/api/v1/pipelines', { name: '接口', type: 'http', baseUrl: 'http://127.0.0.1:9' })).id;
  for (const d of [{ type: 'object', schema: { type: 'object', properties: {}, additionalProperties: false } }, { maxLength: 500, pattern: '.*' }, { nullable: true, pattern: '.*' }]) {
    assert.match(failed(await save({ name: 'h', kind: '取值', pipelineId: http, request: { path: '/{input.a}' }, inputs: [{ name: 'a', ...d }] }), 400).message, /只能用在 RPA/);
  }
});

test('存檔、重載、再保存：契約一字不差；改 schema、上限、預設值或映射都要重新確認只讀', async () => {
  const want = pagedAction(pipe).inputs;
  await restart();
  const a = await read(paged);
  assert.deepEqual(a.inputs, want);
  assert.equal(a.review.readOnly, true);
  const put = (change, o = {}) => t.admin('PUT', `/api/v1/actions/${paged}`, { ...variant(change), dryRun: true, ...o });
  assert.equal(data(await put(() => {})).newReview, false, '沒改就不用重新確認');
  assert.equal(data(await put(x => { x.description = '改說明'; x.inputs[0].label = '條件'; })).newReview, false);
  for (const change of [(x, d) => { d.ids.schema.maxItems = 99; }, (x, d) => { d.cursor.maxLength = 1000; }, (x, d) => { d.cursor.default = 'A'; }, (x, d) => { d.query.schema.properties.options.required.pop(); }, x => { x.rpa.inputs.args.reverse(); }]) {
    assert.equal(data(await put(change)).newReview, true);
  }
  // 審閱版本：看過 dryRun 之後又改了，不能保存
  const plan = data(await put(() => {}));
  failed(await t.admin('PUT', `/api/v1/actions/${paged}`, { ...variant((x, d) => { d.ids.schema.maxItems = 99; }), version: plan.reviewVersion }), 409, 'stale_action');
});

test('只加 nullable 的單個值照舊轉型，可以明確給 null', async () => {
  const body = variant((a, d) => {
    a.name = '可空的單個值';
    Object.assign(d.cursor, { type: 'integer', pattern: '-?[0-9]+' });
    delete d.cursor.maxLength;
  });
  const id = data(await save(body), 201).id;
  const args = async inputs => data(await noRun(() => preview({ query, ids: [1], ...inputs }, id))).inputs.args[2];
  assert.deepEqual([await args({}), await args({ cursor: null }), await args({ cursor: '7' }), await args({ cursor: 0 })], [null, null, 7, 0]);
});

test('舊的入參照原來的規則：文字 200 字、清單 50 個去重、轉型和去空白都沒變', async () => {
  const text = { name: 'a', type: 'string', pattern: '[a-z]+' };
  const list = { name: 'l', type: 'list', pattern: '[0-9]+' };
  const codes = n => Array.from({ length: n }, (_, i) => String(i));
  assert.equal(coerceInput(text, ` ${'a'.repeat(200)} `).length, 200);
  assert.throws(() => coerceInput(text, 'a'.repeat(201)), /過長（上限 200 字）/);
  assert.throws(() => coerceInput(text, { a: 1 }), /必須是單個值/);
  assert.equal(coerceInput(list, codes(50)).length, 50);
  assert.throws(() => coerceInput(list, codes(51)), /最多 50 個/);
  assert.deepEqual(coerceInput(list, ['1', '1', 2]), ['1', '2']);
  assert.equal(coerceInput({ name: 'n', type: 'integer' }, '042'), 42);
  // 沒用契約的 Action：配置雜湊、審閱範圍和 v0.24.1 算出來的一樣
  const legacy = catalogActions('PIPE-0001').nameByKey;
  assert.equal(actionHash(legacy), '81336619582ad12d');
  assert.ok(!/schema|maxLength|nullable/.test(reviewScope(legacy, null)));
  assert.equal(reviewScope({ ...legacy, rpa: { ...legacy.rpa, inputs: { a: '{input.key}' } } }, null), null);
  assert.deepEqual(normalizeCallerInputs([{ name: 'a', pattern: '.', note: 'x' }]).inputs, [{ name: 'a', label: null, type: 'string', required: false, pattern: '.' }]);
});

test('執行記錄、錯誤和接口都不留完整的對象、陣列和游標；RPA 錯誤裡帶出來的也換掉', async () => {
  const files = async () => (await Promise.all((await fs.readdir(t.dataDir, { recursive: true })).filter(f => /executions.*EX-.*\.json$|asks.*ASK-.*\.json$/.test(f)).map(f => fs.readFile(path.join(t.dataDir, f), 'utf8')))).join('\n');
  // 排隊中：原值只在派發要用的地方，接口看不到
  rpa.state.hold = true;
  const waiting = data(await agent('POST', `/api/v1/actions/${paged}/invoke`, { inputs: next, wait: 0 }), 202);
  assert.deepEqual(leaks(JSON.stringify([waiting, await execution(waiting.executionId), data(await agent('GET', `/api/v1/action-executions/${waiting.executionId}`))])), []);
  rpa.state.hold = false;
  const e = await (async () => { for (;;) { const x = await execution(waiting.executionId); if (x.terminal) return x; await new Promise(r => setTimeout(r, 10)); } })();
  assert.equal(e.verdict, 'ok');
  assert.equal(e.raw, undefined);
  assert.deepEqual([e.callerInputs.query.type, e.callerInputs.query.size, e.callerInputs.ids.items, e.callerInputs.cursor.size], ['object', 542, 100, 288]);
  assert.deepEqual(e.inputs.args, [e.callerInputs.query, e.callerInputs.ids, e.callerInputs.cursor]);
  assert.equal(e.inputs.method, 'findPage', '固定的入參照樣看得到');
  assert.equal(e.callerInputs.cursor.sha256, (await execution(data(await invoke(next)).executionId)).callerInputs.cursor.sha256, '同一個值的摘要一樣');
  // RPA 失敗，錯誤文字把入參整個帶出來
  const bad = catalogScene().run;
  scene.run = (input, rev) => { if (input.method === 'findPage') throw new Error(`cannot parse ${JSON.stringify(input.args)} near ${input.args[2]} / ${encodeURIComponent(input.args[2])}`); return bad(input, rev); };
  try {
    const r = await invoke(next);
    const err = failed(r, 502, 'action_failed');
    assert.match(err.message, /cannot parse .*…/);
    assert.deepEqual(leaks(JSON.stringify(r.body)), []);
    assert.deepEqual(leaks(JSON.stringify(await execution(err.realtime.executionId))), []);
  } finally { scene.run = bad; }
  await new Promise(r => setTimeout(r, 50));
  const text = (await files()).replace(/"response\.value[\s\S]*?(?=\n {2}"|\n\})/g, '');
  assert.deepEqual(leaks(text), [], '結果以外的地方都沒有原值');
});

test('試取值和正式調用一樣；預覽另外給出遮蔽後的樣子', async () => {
  const p = data(await noRun(() => preview(next)));
  assert.deepEqual(p.inputs.args, expectedNext);
  assert.deepEqual(leaks(JSON.stringify(p.masked)), []);
  assert.equal(p.masked.inputs.args[2].size, 288);
  const tried = data(await t.admin('POST', '/api/v1/actions/new/trial-fetch', { action: pagedAction(pipe), inputs: next, wait: 10 }), 200);
  assert.equal(tried.value, 2);
  assert.deepEqual(sent().args, expectedNext);
  assert.deepEqual(leaks(JSON.stringify([tried.inputs, tried.sceneInputs])), []);
});

test('問答：缺的參數問調用者，不從問題裡猜；給了對象和游標就原樣用；答案和規劃只寫摘要', async () => {
  const body = { question: '示例目錄現在一共有多少項？續傳 abc', compose: 'template', wait: 10 };
  const objectId = data(await t.admin('POST', '/api/v1/objects', { name: '目錄接口', category: '數字', kind: '接口', locator: 'demo.catalog.ReadService', actionIds: [paged] })).id;
  const subject = data(await t.admin('POST', '/api/v1/subjects', { name: '示例目錄', type: '業務對象', domain: 'PLN', definition: '虛構的編碼目錄', owner: '示例組' })).id;
  data(await t.admin('POST', `/api/v1/subjects/${subject}/bindings`, { objectId, note: '目錄接口' }));
  const need = data(await noRun(() => agent('POST', '/api/v1/ask', body)));
  assert.equal(need.status, 'need_inputs');
  assert.deepEqual(need.needInputs[0].missing.map(m => m.name), ['query', 'ids']);
  assert.equal(need.needInputs[0].missing[0].schema.type, 'object');
  for (const inputs of [{ [paged]: next }, next]) {
    const r = data(await agent('POST', '/api/v1/ask', { ...body, inputs }));
    assert.equal(r.status, 'answered', JSON.stringify(r).slice(0, 600));
    assert.deepEqual(sent().args, expectedNext);
    const { realtime, ...rest } = r;
    assert.deepEqual(leaks(JSON.stringify([rest, realtime.map(x => x.inputs)])), []);
    assert.match(r.answer, /cursor=長文字（288 字，摘要 [0-9a-f]{12}）/);
  }
  // 第一頁返回了游標：答案文字裡只寫摘要，realtime 裡的可以直接拿去續傳
  const r = data(await agent('POST', '/api/v1/ask', { ...body, inputs: first }));
  assert.equal(r.realtime[0].record['response.value.nextCursor'], cursor);
  assert.ok(!r.answer.includes(cursor));
  assert.match(r.answer, /下一頁游標：長文字（288 字/);
  const bad = data(await noRun(() => agent('POST', '/api/v1/ask', { ...body, inputs: { [paged]: { ...next, cursor: `${cursor} ` } } })));
  assert.match(bad.realtime[0].error, /^cursor：格式不符/);
  assert.deepEqual(leaks(JSON.stringify(bad)), []);
});

test('單獨授權鎖定契約：重啟後仍然有效，改了預設值或上限就暫停', async () => {
  const id = data(await save(pagedAction(pipe, { name: '受限的分頁查詢', permission: 'contributor' })), 201).id;
  const key = (await t.admin('POST', '/admin/api/keys', { name: '授權測試', kind: 'agent', role: 'consumer' })).body.data;
  const client = as(key.secret);
  failed(await noRun(() => invoke(next, id, client)), 403);
  data(await t.admin('PATCH', `/admin/api/keys/${key.key?.id || key.id}`, { fetchActionGrants: { grant: [id], confirmReadOnly: true } }));
  assert.equal(data(await invoke(next, id, client), 200).value, 2);
  await restart();
  assert.equal(data(await invoke(next, id, client), 200).value, 2, '重新載入的定義和授權時一樣');
  data(await t.admin('PUT', `/api/v1/actions/${id}`, variant((a, d) => { d.cursor.default = 'A'; }, { permission: 'contributor' })));
  failed(await noRun(() => invoke(next, id, client)), 403, 'grant_review_required');
});

test('直接推送到倉庫的契約寫錯了：不退回舊規則，一律不派發', async () => {
  const id = data(await save(pagedAction(pipe, { name: '手改的配置' })), 201).id;
  const file = (await fs.readdir(t.dataDir, { recursive: true })).find(f => f.endsWith(`${id}.yaml`));
  assert.ok(file, '找得到 Action 檔');
  const full = path.join(t.dataDir, file);
  const text = await fs.readFile(full, 'utf8');
  await fs.writeFile(full, text.replace('additionalProperties: false', 'additionalProperties: true'));
  await restart();
  const e = failed(await noRun(() => invoke(next, id)), 400, 'invalid_input');
  assert.match(e.message, /契約不能用/);
});

test('採用新的場景版本：原生入參整個交給頂層入參時，型別要一樣；放在陣列裡的照場景的陣列檢查', () => {
  const contract = args => ({ inputs: { ...Object.fromEntries(Object.keys(pagedAction('P').rpa.inputs).map(k => [k, { type: { args: 'array', paramTypes: 'array', expected: 'object' }[k] || 'string' }])), args }, outputs: { interfaceName: {}, method: {}, response: {} } });
  const at = (args, type) => { const a = pagedAction('P'); a.rpa.inputs.args = args; return actionDrift(a, contract({ type }), 2).filter(p => p.name === 'args').map(p => [p.code, p.text]); };
  assert.deepEqual(at(['{input.query}', '{input.ids}', '{input.cursor}'], 'array'), []);
  assert.deepEqual(at('{input.ids}', 'array'), []);
  assert.deepEqual(at('{input.query}', 'object'), []);
  for (const [args, type, got] of [['{input.query}', 'array', 'object'], ['{input.query}', 'string', 'object'], ['{input.ids}', 'object', 'array'], ['{input.cursor}', 'array', 'string']]) {
    const [[code, text]] = at(args, type);
    assert.equal(code, 'input_type');
    assert.ok(text.includes(`給的是 ${got}`) && !text.includes('[object Object]'), text);
  }
});
