// 取值 Action 的結構化場景入參（docs/api/structured-inputs.md）：用模擬的「通用只讀調用」場景走完登記、存檔、重載、
// 預覽、試取值、正式調用、問答、授權和場景升級。派發了什麼，直接看模擬 RPA 收到的 JSON。
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer } from './helpers.js';
import { mockRpaApp } from '../scripts/mock-rpa.js';
import { catalogScene, catalogActions, CATALOG_SCENE, CATALOG_OPERATION } from '../scripts/mock-catalog.js';
import { STRUCTURE_LIMITS } from '../src/store/structure.js';

const SERVICE = 'demo.catalog.ReadService';
const STRING = 'java.lang.String';
const scene = catalogScene();
let t;
let rpa;
let rpaServer;
let pipe; // 登記了 operationInputs 的管道
let open; // 沒登記的管道，指向同一個 RPA
let consumer;
let four; // 1 通用 + 3 專用：{ general, nameByKey, statusByKey, keyByAlias } 的 ID
let restart;

const data = (r, status) => { assert.ok(status ? r.status === status : r.status < 300, JSON.stringify(r.body)); return r.body.data; };
const failed = (r, status, code) => { assert.equal(r.status, status, JSON.stringify(r.body)); if (code) assert.equal(r.body.error.code, code, JSON.stringify(r.body)); return r.body.error; };
const posts = () => [...rpa.state.runs.values()];
const sent = () => posts().at(-1).input;
/** 這段期間沒有派發任何運行。 */
async function noRun(fn) {
  const before = posts().length;
  const out = await fn();
  assert.equal(posts().length, before, '不能派發運行');
  return out;
}
const base = (o = {}) => catalogActions(pipe, o);
/** 在沒登記 operationInputs 的管道上放一份自訂映射的草稿：專門看結構和型別。 */
const custom = (inputs, callerInputs = [], o = {}) => ({
  ...base().statusByKey, pipelineId: open, name: '結構測試', enabled: false, review: { readOnly: false }, inputs: callerInputs, check: { mode: 'exists', expect: [] },
  rpa: { sceneId: CATALOG_SCENE, revision: 1, contentHash: `hash-${CATALOG_SCENE}-v1`, inputs: { interfaceName: SERVICE, ...inputs } }, ...o
});
const create = async (body, client = t.admin) => data(await client('POST', '/api/v1/actions', body), 201);
const read = async id => data(await t.admin('GET', '/api/v1/actions')).find(a => a.id === id);
const version = async (body, id) => data(await t.admin(id ? 'PUT' : 'POST', `/api/v1/actions${id ? `/${id}` : ''}`, { ...body, dryRun: true })).reviewVersion;
const preview = (id, body) => t.admin('POST', `/api/v1/actions/${id}/preview`, body);
/** 用一把金鑰調用；重啟服務之後也能接著用。 */
const as = secret => (method, p, b) => t.call(method, p, b, { authorization: `Bearer ${secret}` });
const invoke = (id, inputs, client = consumer) => client('POST', `/api/v1/actions/${id}/invoke`, { inputs, wait: 10 });
const trial = (body, inputs = {}) => t.admin('POST', '/api/v1/actions/new/trial-fetch', { action: body, inputs, wait: 10 });

before(async () => {
  rpa = mockRpaApp([scene], { token: 'demo-key', runMs: 10 });
  rpaServer = await new Promise(resolve => { const s = rpa.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const opts = { env: { RPA_TOKEN: 'demo-key' }, executions: { tickMs: 5, minPollMs: 0, backoffMs: 5 } };
  t = await startServer(opts);
  restart = async (env = {}) => { await t.close(); t = await startServer({ ...opts, env: { ...opts.env, ...env }, dataDir: t.dataDir }); };
  const pipeline = (name, extra = {}) => ({ name, type: 'rpa', baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, headers: { Authorization: 'Bearer ${env:RPA_TOKEN}' }, rpa: { pollIntervalMs: 5, maxPollIntervalMs: 10, maxConcurrent: 5, ...extra } });
  pipe = data(await t.admin('POST', '/api/v1/pipelines', pipeline('示例目錄', { operationInputs: { [CATALOG_SCENE]: CATALOG_OPERATION } }))).id;
  open = data(await t.admin('POST', '/api/v1/pipelines', pipeline('示例目錄（沒登記）'))).id;
  const { secret } = await t.keyFor('agent', 'consumer', '示例調用方');
  consumer = as(secret);
  four = {};
  for (const [k, body] of Object.entries(base())) four[k] = (await create(body)).id;
});
after(async () => {
  await t.close();
  await new Promise(r => { rpaServer.close(r); rpaServer.closeAllConnections(); });
});
beforeEach(() => { scene.published = 1; rpa.state.patch = null; });

test('單個 List 參數：保存、重載、預覽和派發都是 [["0042"]]，結果取自 response.value', async () => {
  const want = {
    interfaceName: SERVICE, version: '1.0.0', group: 'DEMO', method: 'findMany', paramTypes: ['java.util.List'], args: [['0042']],
    requiredPaths: ['/data/0042'], resultPath: '/data/0042/label', expected: { '/success': true, '/code': 200 }
  };
  await restart();
  assert.deepEqual((await read(four.nameByKey)).rpa.inputs, base().nameByKey.rpa.inputs, '重載後結構不變');
  const p = data(await noRun(() => preview(four.nameByKey, { inputs: { key: '0042' } })));
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.inputs, want);
  assert.deepEqual(p.expect[1], { output: 'method', equals: 'findMany' });
  const r = data(await invoke(four.nameByKey, { key: '0042' }), 200);
  assert.equal(r.value, '示例項');
  assert.deepEqual(r.record, { 'response.value': '示例項' });
  assert.deepEqual(sent(), want);
  const tried = data(await t.admin('POST', `/api/v1/actions/${four.nameByKey}/trial-fetch`, { inputs: { key: '0042' }, wait: 10 }));
  assert.equal(tried.value, '示例項');
  assert.deepEqual(tried.sceneInputs, want);
  // 業務失敗或缺少必要位置：照失敗處理，不返回業務值
  const none = await invoke(four.nameByKey, { key: '9999' });
  assert.equal(none.status, 502);
  assert.equal(none.body.error.realtime.value, null);
});

test('四個 Action 用同一個場景：通用的只能走四種組合，專用的改不了方法和返回範圍', async () => {
  const value = async (id, inputs) => data(await invoke(id, inputs), 200).value;
  assert.equal(await value(four.nameByKey, { key: '0043' }), '備用項');
  assert.equal(await value(four.statusByKey, { key: '0042' }), 'ACTIVE');
  assert.equal(await value(four.keyByAlias, { alias: 'spare-item' }), '0043');
  assert.equal(await value(four.general, { by: 'findByKey', value: '0042', field: 'label' }), '示例項');
  assert.equal(await value(four.general, { by: 'findByAlias', value: 'sample-item', field: 'status' }), 'ACTIVE');
  assert.deepEqual([sent().method, sent().args, sent().resultPath], ['findByAlias', ['sample-item'], '/data/status']);
  // 多帶的欄位不理會，送出去的仍是固定配置
  const fixed = { ...base().statusByKey.rpa.inputs, args: ['0042'] };
  for (const extra of [{ method: 'findByAlias' }, { args: [['0043']] }, { resultPath: '' }, { rpa: { inputs: { method: 'findMany' } } }]) {
    assert.equal(await value(four.statusByKey, { key: '0042', ...extra }), 'ACTIVE');
    assert.deepEqual(sent(), fixed);
  }
  // 調用者給不了別的方法、別的欄位
  await noRun(async () => {
    failed(await invoke(four.general, { by: 'findMany', value: '0042', field: 'label' }), 400);
    failed(await invoke(four.general, { by: 'findByKey', value: '0042', field: 'alias' }), 400);
    failed(await invoke(four.nameByKey, { key: ['0042'] }), 400);
    failed(await invoke(four.nameByKey, { key: { a: 1 } }), 400);
  });
  // 可選值允許、但沒有列進組合的，也不派發：錯誤指出是組合沒有審閱過
  const body = base().general;
  body.rpa.combinations.pop();
  const id = (await create({ ...body, name: '少一種組合' })).id;
  await noRun(async () => {
    const e = failed(await invoke(id, { by: 'findByAlias', value: 'sample-item', field: 'status' }), 400, 'inputs_invalid');
    assert.match(JSON.stringify(e), /這個組合沒有審閱過/);
    assert.equal(data(await preview(id, { inputs: { by: 'findByAlias', value: 'sample-item', field: 'status' } })).problems[0].code, 'combination_not_approved');
  });
});

test('決定調用什麼的入參沒有寫死：登記時就擋下；管道後來才登記的，已有的 Action 也不能派發', async () => {
  const loose = base().general;
  delete loose.rpa.combinations;
  await noRun(async () => {
    const e = failed(await t.admin('POST', '/api/v1/actions', loose), 409, 'operation_not_fixed');
    assert.match(e.message, /method/);
    failed(await t.admin('POST', '/api/v1/actions', { ...loose, dryRun: true }), 409, 'operation_not_fixed');
    const half = base().general; // 組合裡漏了 method
    half.rpa.combinations = [{ resultPath: '/data/label' }];
    failed(await t.admin('POST', '/api/v1/actions', half), 409, 'operation_not_fixed');
    failed(await trial(loose, { by: 'findByKey', value: '0042', field: 'label' }), 409, 'operation_not_fixed');
  });
  // 沒登記的管道可以存，但會提醒
  const saved = await t.admin('POST', '/api/v1/actions', { ...loose, pipelineId: open });
  const made = data(saved, 201);
  assert.match(saved.body.warnings.join(), /operationInputs/);
  data(await invoke(made.id, { by: 'findByKey', value: '0042', field: 'label' }), 200);
  const p = data(await t.admin('GET', '/api/v1/pipelines')).find(x => x.id === open);
  const set = operationInputs => t.admin('PUT', `/api/v1/pipelines/${open}`, { ...p, rpa: { ...p.rpa, operationInputs } });
  data(await set({ [CATALOG_SCENE]: CATALOG_OPERATION }));
  await noRun(async () => {
    const e = failed(await invoke(made.id, { by: 'findByKey', value: '0042', field: 'label' }), 409, 'operation_not_fixed');
    assert.match(e.message, /method/);
    assert.ok(data(await preview(made.id, { inputs: { by: 'findByKey', value: '0042', field: 'label' } })).problems.some(x => x.code === 'operation_not_fixed'));
  });
  failed(await set({ [CATALOG_SCENE]: 'method' }), 400);
  data(await set({}));
});

test('重複類型、重複值保留兩個位置；交換參數順序後審閱版本改變', async () => {
  const pair = args => custom({ method: 'echoPair', paramTypes: [STRING, STRING], args, resultPath: '/data' }, [{ name: 'a', type: 'string', pattern: '.{1,40}' }, { name: 'b', type: 'string', pattern: '.{1,40}' }]);
  const body = pair(['{input.a}', '{input.b}']);
  const { id } = await create(body);
  assert.equal(data(await t.admin('POST', `/api/v1/actions/${id}/trial-fetch`, { inputs: { a: 'A', b: 'A' }, wait: 10 })).value, 'A|A');
  assert.deepEqual([sent().paramTypes, sent().args], [[STRING, STRING], ['A', 'A']]);
  const swapped = pair(['{input.b}', '{input.a}']);
  assert.notEqual(await version(swapped), await version(body));
  assert.notEqual(await version(swapped, id), await version(body, id));
  // 帶引號、大括號、看起來像模板或 JSON 的文字都只是文字
  for (const [a, b] of [['"x"', "{'y'}"], ['{input.b}', '["0042"]'], ['{locator.x}', '{"a":1}']]) {
    assert.equal(data(await trial(body, { a, b })).value, `${a}|${b}`);
    assert.deepEqual(sent().args, [a, b]);
  }
});

test('多參數與對象：字串、嵌套對象、陣列、數字、布爾和內層 null 的型別逐項不變', async () => {
  const types = [STRING, 'java.util.Map', 'java.util.List', 'java.lang.Integer', 'java.lang.Boolean'];
  const callers = [{ name: 'code', type: 'string', pattern: '[0-9]+' }, { name: 'limit', type: 'integer', pattern: '[0-9]{1,3}' }, { name: 'flag', type: 'boolean' }, { name: 'tags', type: 'list', pattern: '[a-z]+' }];
  const body = custom({
    method: 'echoAll', paramTypes: types, resultPath: '/data',
    args: ['{input.code}', { page: { limit: '{input.limit}', active: false, note: null, rows: [], opts: {} }, text: '第 {input.limit} 頁' }, '{input.tags}', 0, '{input.flag}']
  }, callers);
  const { id } = await create(body);
  await restart();
  assert.deepEqual((await read(id)).rpa.inputs, body.rpa.inputs, '重載後 null、false、0、[]、{} 都在');
  const inputs = { code: '007', limit: 3, flag: false, tags: 'b, a, b' };
  const args = ['007', { page: { limit: 3, active: false, note: null, rows: [], opts: {} }, text: '第 3 頁' }, ['b', 'a'], 0, false];
  assert.deepEqual(data(await noRun(() => preview(id, { inputs }))).inputs.args, args);
  const r = data(await t.admin('POST', `/api/v1/actions/${id}/trial-fetch`, { inputs, wait: 10 }));
  assert.deepEqual(sent().args, args);
  assert.deepEqual(JSON.parse(r.value), args);
  failed(await t.admin('POST', `/api/v1/actions/${id}/trial-fetch`, { inputs: { ...inputs, flag: 'yes' }, wait: 10 }), 400);
});

test('無參、預設值與空容器：沒映射的用場景預設值，寫了 [] 或 {} 就照送', async () => {
  const bare = { method: 'countAll', resultPath: '/data' };
  assert.equal(data(await trial(custom(bare))).value, 2);
  assert.deepEqual(sent(), { interfaceName: SERVICE, ...bare }, '沒映射的不送，由場景用預設值');
  const body = custom({ ...bare, paramTypes: [], args: [], expected: {} });
  const { id } = await create(body);
  await restart();
  assert.deepEqual((await read(id)).rpa.inputs, body.rpa.inputs);
  data(await t.admin('POST', `/api/v1/actions/${id}/trial-fetch`, { wait: 10 }));
  assert.deepEqual([sent().paramTypes, sent().args, sent().expected], [[], [], {}]);
  assert.notEqual(await version(custom({ ...bare, expected: {} })), await version(custom(bare)), '寫了 {} 和沒寫是兩個版本');
});

test('非法定義：錯誤指到欄位，不派發', async () => {
  const nest = n => { let v = 'x'; for (let i = 0; i < n; i++) v = [v]; return v; };
  const limit = [{ name: 'limit', type: 'integer', pattern: '[0-9]{1,3}' }];
  const cases = [
    [{ args: [{ limit: '{input.limit}' }] }, [], 'rpa.inputs.args[0].limit', /沒有宣告調用者入參「limit」/],
    [{ args: [{ x: '{foo.bar}' }] }, [], 'rpa.inputs.args[0].x', /不支持的模板變量/],
    [{ args: [{ x: '{input.limit.y}' }] }, limit, 'rpa.inputs.args[0].x', /不支持的模板變量/],
    [{ args: [], expected: null }, [], 'rpa.inputs.expected', /不能是 null/],
    [{ args: [JSON.parse('{"a":{"__proto__":1}}')] }, [], 'rpa.inputs.args[0].a.__proto__', /不能用/],
    [{ args: [{ constructor: 1 }] }, [], 'rpa.inputs.args[0].constructor', /不能用/],
    [{ expected: { '/data/{input.limit}': 1 }, args: ['{input.limit}'] }, limit, 'rpa.inputs.expected["/data/{input.limit}"]', /鍵是固定的/],
    [{ args: nest(STRUCTURE_LIMITS.depth + 1) }, [], `rpa.inputs.args${'[0]'.repeat(STRUCTURE_LIMITS.depth)}`, /嵌套太深/, 'structure_too_large'],
    [{ args: Array(STRUCTURE_LIMITS.nodes).fill(0) }, [], null, /節點太多/, 'structure_too_large'],
    [{ args: ['字'.repeat(STRUCTURE_LIMITS.bytes / 3 + 1)] }, [], 'rpa.inputs', /內容太大/, 'structure_too_large'],
    [{ args: [2 ** 60] }, [], 'rpa.inputs.args[0]', /改用文字/],
    [{ args: ['DELETE FROM demo_items WHERE id = 1'] }, [], 'rpa.inputs.args[0]', /寫入語句/, 'write_sql'],
    [{ args: ['SELECT a FROM t WHERE id = {input.limit}'] }, limit, 'rpa.inputs.args[0]', /嵌套的 SQL/, 'sql_invalid']
  ];
  await noRun(async () => {
    for (const [inputs, callers, where, message, code = 'invalid_input'] of cases) {
      for (const dryRun of [true, false]) {
        const e = failed(await t.admin('POST', '/api/v1/actions', { ...custom({ method: 'x', ...inputs }, callers), dryRun }), 400, code);
        assert.match(e.message, message);
        if (where) assert.equal(e.problems[0].path, where, e.message);
        else assert.match(e.problems[0].path, /^rpa\.inputs\.args\[\d+\]$/);
      }
    }
    // 剛好在上限以內的可以存
    await create(custom({ method: 'x', args: nest(STRUCTURE_LIMITS.depth) }));
    // 校驗 Action 仍然只接受單個值
    failed(await t.admin('POST', '/api/v1/actions', { ...custom({ method: 'x', args: [] }), kind: '校驗', check: { mode: 'exists', expect: [{ output: 'method', equals: 'x' }] } }), 400);
    // 沒有用到的調用者入參：嵌套裡用了才算用了
    failed(await t.admin('POST', '/api/v1/actions', custom({ method: 'x', args: [] }, limit)), 400);
    failed(await t.admin('POST', '/api/v1/actions', custom({ method: 'x', args: ['{input.constructor}'] }, [{ name: 'constructor', type: 'string' }])), 400);
  });
});

test('非法調用：缺值、型別不符、字串形式的 JSON、路徑裡的斜線、代入後超限，都在派發前擋下並指出欄位', async () => {
  const text = [{ name: 'v', type: 'string', required: false, pattern: '[\\s\\S]{1,190}' }];
  const at = async (body, inputs) => {
    const p = data(await t.admin('POST', '/api/v1/actions/new/preview', { action: body, inputs }));
    assert.ok(p.problems.length, JSON.stringify(p));
    const e = await trial(body, inputs);
    assert.ok([400, 422].includes(e.status), JSON.stringify(e.body));
    return p.problems[0];
  };
  await noRun(async () => {
    let p = await at(custom({ method: 'x', args: [{ limit: '{input.v}' }] }, text), {});
    assert.deepEqual([p.path, p.code], ['rpa.inputs.args[0].limit', 'missing_inputs']);
    p = await at(custom({ method: 'x', args: '{input.v}', paramTypes: [] }, text), { v: '["0042"]' });
    assert.deepEqual([p.path, p.code], ['rpa.inputs.args', 'type_mismatch']);
    p = await at(custom({ method: 'x', args: { a: 1 } }), {});
    assert.deepEqual([p.path, p.code], ['rpa.inputs.args', 'type_mismatch']);
    p = await at(custom({ method: 'x', args: [], expected: '{"a":1}' }), {});
    assert.deepEqual([p.path, p.code], ['rpa.inputs.expected', 'type_mismatch']);
    p = await at(custom({ method: 'x', args: [], requiredPaths: ['/data/{input.v}'] }, text), { v: 'a/b' });
    assert.equal(p.path, 'rpa.inputs.requiredPaths[0]');
    p = await at(custom({ method: 'x', args: ['{input.v}'] }, text), { v: 'DROP TABLE demo_items' });
    assert.deepEqual([p.path, p.code], ['rpa.inputs.args[0]', 'write_sql']);
    p = await at(custom({ method: 'x', args: Array(500).fill('{input.v}') }, text), { v: 'x'.repeat(190) });
    assert.equal(p.code, 'structure_too_large');
    p = await at(custom({ method: 'x', args: [], unknown: 1 }), {});
    assert.equal(p.path, 'rpa.inputs.unknown');
    // 缺必填的調用者入參：說明缺哪個
    failed(await invoke(four.nameByKey, {}), 400);
  });
});

test('只讀確認：映射、組合或調用者可給的範圍一變就要重新確認；只改名稱不用', async () => {
  const { id } = await create({ ...base().general, name: '確認範圍' });
  const first = (await read(id)).review;
  const put = async change => { const a = structuredClone(await read(id)); change(a); return data(await t.admin('PUT', `/api/v1/actions/${id}`, { ...a, dryRun: true })); };
  const again = async change => (await put(change)).newReview;
  assert.equal(await again(a => { a.name = '換個名稱'; }), false);
  assert.equal(await again(a => { a.rpa.inputs.args = ['{input.value}', 1]; }), true);
  assert.equal(await again(a => { a.rpa.combinations.pop(); }), true);
  assert.equal(await again(a => { a.inputs[1].pattern = '.{1,99}'; }), true);
  assert.equal(await again(a => { a.pipelineId = open; }), true, '換到別的管道，同名場景不一定是同一個');
  assert.equal((await read(id)).review.at, first.at);
  // 組合只能寫映射過的入參和允許的值
  const bad = async (combinations, message) => { const b = base().general; b.rpa.combinations = combinations; assert.match(failed(await t.admin('POST', '/api/v1/actions', b), 400).message, message); };
  await bad([], /1 到 50 個/);
  await bad([{ nope: 'x' }], /沒有映射/);
  await bad([{ method: '{input.by}' }], /不能整個由調用者決定/);
  await bad([{ method: 'findAll' }], /不在入參 by 的可選值內/);
  await bad([{ method: 'findByKey' }, { method: 'findByKey', resultPath: '/data/label' }], /同樣的入參/);
  await bad([{ interfaceName: 'demo.other.WriteService' }], /永遠不會成立/);
  // 映射全是單個值、只限定了組合的，規則一樣
  const flat = custom({ method: '{input.m}', resultPath: '/data/{input.f}' }, [{ name: 'm', type: 'string', enum: ['a', 'b'] }, { name: 'f', type: 'string', pattern: '.{1,20}' }]);
  flat.rpa.combinations = [{ method: 'a' }];
  const problems = async inputs => data(await t.admin('POST', '/api/v1/actions/new/preview', { action: flat, inputs })).problems.map(p => [p.path, p.code]);
  assert.deepEqual(await problems({ m: 'a', f: 'label' }), []);
  assert.deepEqual(await problems({ m: 'b', f: 'label' }), [['rpa.combinations', 'combination_not_approved']]);
  assert.deepEqual(await problems({ m: 'a', f: 'x/y' }), [['rpa.inputs.resultPath', 'invalid_input']]);
});

test('單獨授權：空容器和 null 的變化也會暫停授權；沒授權不派發', async () => {
  const body = custom({ method: 'countAll', args: [], expected: {}, resultPath: '/data' }, [], { permission: 'contributor', enabled: true, review: { readOnly: true } });
  const { id } = await create(body);
  const k = data(await t.admin('POST', '/admin/api/keys', { name: '受託調用方', kind: 'agent', role: 'consumer' }));
  const caller = as(k.secret);
  await noRun(async () => failed(await invoke(id, {}, caller), 403));
  data(await t.admin('PATCH', `/admin/api/keys/${k.id}`, { fetchActionGrants: { grant: [id], confirmReadOnly: true } }));
  assert.equal(data(await invoke(id, {}, caller), 200).value, 2);
  data(await t.admin('PUT', `/api/v1/actions/${id}`, { ...body, rpa: { ...body.rpa, inputs: { ...body.rpa.inputs, expected: { '/x': null } } } }));
  await noRun(async () => failed(await invoke(id, {}, caller), 403, 'grant_review_required'));
});

test('場景升級後入參型別變了：審閱計劃報錯，不能直接沿用；發布了新版本後舊的也不派發', async () => {
  scene.published = 2;
  const ids = Object.values(four);
  const plan = data(await t.admin('POST', '/api/v1/actions/review-plan', { ids }));
  assert.equal(plan.groups[0].actions.length, 4);
  for (const a of plan.groups[0].actions) {
    assert.equal(a.blocked, true);
    assert.deepEqual(a.problems.filter(p => p.level === 'error').map(p => p.code), ['input_type']);
    assert.match(a.problems[0].text, /v2 的入參 args 是 object，現在的映射給的是 array/);
  }
  const done = data(await t.admin('POST', '/api/v1/actions/review', { ids, readOnly: true }));
  assert.deepEqual([done.updated.length, done.skipped.map(x => x.code)], [0, Array(4).fill('review_blocked')]);
  failed(await t.admin('POST', `/api/v1/actions/${four.nameByKey}/review`, { readOnly: true }), 422, 'review_blocked');
  assert.equal((await read(four.nameByKey)).rpa.revision, 1);
  await noRun(async () => assert.ok((await invoke(four.nameByKey, { key: '0042' })).status >= 400));
});

test('場景目錄：能從帶陣列、對象和空字串預設值的場景建取值草稿；不啟用、不確認只讀', async () => {
  const d = data(await t.admin('GET', `/api/v1/pipelines/${open}/scenes/${CATALOG_SCENE}?objectKind=${encodeURIComponent('接口')}&kind=${encodeURIComponent('取值')}`)).draft;
  assert.equal(d.kind, '取值');
  assert.equal(d.enabled, false);
  assert.deepEqual(d.review, { readOnly: false });
  for (const k of ['paramTypes', 'args', 'requiredPaths', 'expected', 'resultPath']) assert.equal(k in d.rpa.inputs, false, k);
  const plan = data(await noRun(() => t.admin('POST', '/api/v1/actions', { ...d, dryRun: true })));
  assert.equal(plan.newReview, false);
  const { id } = await create(d);
  assert.equal((await read(id)).enabled, false);
  await noRun(async () => assert.ok((await invoke(id, {})).status >= 400));
  // 沒帶 kind 時照舊是校驗草稿，也不再把陣列放進映射
  const old = data(await t.admin('GET', `/api/v1/pipelines/${open}/scenes/${CATALOG_SCENE}`)).draft;
  assert.equal(old.kind, '校驗');
  assert.equal('args' in old.rpa.inputs, false);
});

test('問答走同一套渲染：抽到編碼後派發的 args 仍是 [["0042"]]', async () => {
  const obj = data(await t.admin('POST', '/api/v1/objects', { name: '示例目錄接口', category: '數字', kind: '接口', locator: SERVICE, actionIds: [four.nameByKey] }));
  const subject = data(await t.admin('POST', '/api/v1/subjects', { name: '示例目錄', type: '業務對象', domain: 'PLN', definition: '虛構的編碼目錄', owner: '示例組' }));
  data(await t.admin('POST', `/api/v1/subjects/${subject.id}/bindings`, { objectId: obj.id, note: '目錄接口', level: 'L1' }));
  const r = data(await consumer('POST', '/api/v1/ask', { question: '示例目錄編碼 0042 現在叫什麼名稱？', compose: 'template', wait: 10 }));
  const rt = (r.realtime || []).find(x => x.actionId === four.nameByKey);
  assert.ok(rt, JSON.stringify(r));
  assert.equal(rt.value, '示例項');
  assert.deepEqual(sent().args, [['0042']]);
});

test('知識倉庫裡直接改成越權的配置：調用時照樣擋下', async () => {
  const a = t.srv.ctx.store.actions.get(four.statusByKey);
  const saved = structuredClone(a);
  try {
    a.rpa.inputs.method = '{input.key}';
    await noRun(async () => failed(await invoke(four.statusByKey, { key: '0042' }), 409, 'operation_not_fixed'));
    a.rpa.inputs = { ...saved.rpa.inputs, args: JSON.parse('[{"__proto__":{"x":1}}]') };
    await noRun(async () => assert.ok((await invoke(four.statusByKey, { key: '0042' })).status >= 400));
  } finally { Object.assign(a, saved); }
});

test('寫入場景偽裝成取值：策略檔列為寫入之後，不能登記，已登記的也不派發', async () => {
  const file = path.join(t.dataDir, 'write-policy.yaml');
  await fs.writeFile(file, JSON.stringify({ version: 1, writeScenes: [CATALOG_SCENE], policies: [] }), { mode: 0o600 });
  await restart({ KNOWLEDGE_WRITE_POLICY_FILE: file });
  try {
    await noRun(async () => {
      for (const body of Object.values(base())) failed(await t.admin('POST', '/api/v1/actions', body), 409, 'write_scene');
      failed(await invoke(four.nameByKey, { key: '0042' }), 409, 'write_scene');
      failed(await invoke(four.general, { by: 'findByKey', value: '0042', field: 'label' }), 409, 'write_scene');
      failed(await trial(base().nameByKey, { key: '0042' }), 409, 'write_scene');
    });
  } finally { await restart(); }
  assert.equal(data(await invoke(four.nameByKey, { key: '0042' }), 200).value, '示例項');
});
