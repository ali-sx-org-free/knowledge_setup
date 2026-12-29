// SQL 表格取值的空結果判定（docs/design/fetch-actions.md §6.6）：用模擬 RPA 走完整取值鏈路。
// 每組輸入都走三條路：即時取值、異步輪詢、負責人試取值，三者的判定要一致；失敗時調用方拿不到任何業務行。
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startServer } from './helpers.js';
import { mockRpa, SCENE } from './rpa-mock.js';
import { normalizePipelineRpa } from '../src/store/rpa.js';
import { declaredTable, confirmedTable, tableProblem, expectFor } from '../src/store/table-protocol.js';

const EXEC_OPTS = { tickMs: 5, minPollMs: 0, backoffMs: 5 };
const MARK = 'ROW-MARK'; // 放在業務行裡的標記：失敗時任何返回都不能出現它
const scenario = (outputs = {}) => `id: ${SCENE}
name: 合成 SQL 查詢
deadline: 120000
inputs:
  databasePrefix: { type: string }
  environment: { type: string }
  sql: { type: string }
outputs:
${Object.entries({ databaseName: 'string', environment: 'string', instanceId: 'string', columns: 'array', rows: 'array', rowCount: 'integer', ...outputs }).filter(([, v]) => v).map(([k, v]) => `  ${k}: { type: ${v} }`).join('\n')}
verify: [{ output: databaseName, nonEmpty: true }]
steps: []
`;
const EXPECT = [
  { output: 'databaseName', equals: '{locator.databasePrefix}' },
  { output: 'environment', equals: 'demo' },
  { output: 'instanceId', nonEmpty: true },
  { output: 'columns.0', equals: 'item_key' },
  { output: 'columns.1', equals: 'item_value' }
];
const FIELDS = [{ name: 'item_key', label: '鍵' }, { name: 'item_value', label: '值' }];
const output = (o = {}) => ({ databaseName: 'demo_db', environment: 'demo', instanceId: 'demo_instance', columns: [], rows: [], rowCount: 0, ...o });
const without = key => { const o = output(); delete o[key]; return o; };
const HEAD = ['item_key', 'item_value'];

let t;
let rpa;
let rpaServer;
let base;
let consumer;
let pipe; // 登記了 SQL 表格場景的管道
let plain; // 沒登記的管道，指向同一個 RPA
let objectId;
let main; // 複現示例的 Action
const wait = ms => new Promise(r => setTimeout(r, ms));
const pipeline = (name, scenes) => ({ name, type: 'rpa', baseUrl: base, headers: { authorization: 'Bearer ${env:RPA_TOKEN}' }, rpa: { pollIntervalMs: 10, maxPollIntervalMs: 20, maxConcurrent: 10, ...(scenes ? { sqlTableScenes: scenes } : {}) } });
const definition = (o = {}) => ({
  name: '合成鍵值查詢', kind: '取值', pipelineId: pipe, objectKinds: ['數據表'], permission: 'consumer', enabled: true, review: { readOnly: true },
  rpa: { sceneId: SCENE, revision: 2, contentHash: 'hash-v2', sqlInput: 'sql', inputs: { databasePrefix: '{locator.databasePrefix}', environment: 'demo', sql: 'SELECT item_key, item_value FROM demo_items LIMIT 5' } },
  locator: { pattern: '^(?<databasePrefix>[^.\\s]+)\\.(?<table>[^.\\s]+)$', example: 'demo_db.demo_items' },
  check: { mode: 'exists', expect: EXPECT }, inputs: [], result: { shape: 'table', maxRows: 5, fields: FIELDS }, cacheSec: 0, limits: { perMinute: 600 }, ...o
});
const actionIds = [];
async function must(status, call) {
  const r = await call;
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r.body.data;
}
/** 註冊一個 Action 並掛到同一個客體。 */
async function register(o) {
  const { id } = await must(201, t.admin('POST', '/api/v1/actions', definition(o)));
  actionIds.push(id);
  const obj = await must(200, t.admin('GET', '/api/v1/objects')).then(l => l.find(x => x.locator === 'demo_db.demo_items'));
  if (!obj) objectId = (await must(201, t.admin('POST', '/api/v1/objects', { name: '合成表 demo_items', category: '數字', kind: '數據表', locator: 'demo_db.demo_items', actionIds }))).id;
  else await must(200, t.admin('PATCH', `/api/v1/objects/${obj.id}`, { actionIds }));
  return id;
}
const record = id => must(200, t.admin('GET', `/api/v1/action-executions/${id}`));
async function finished(id, client = t.admin) {
  for (let i = 0; i < 400; i++) {
    const r = await must(200, client('GET', `/api/v1/action-executions/${id}`));
    if (r.terminal) return r;
    await wait(10);
  }
  throw new Error('等待逾時');
}
/** 只調用一次（同步等結果）：返回 { status, view, exec, text }。 */
async function invoke(id = main) {
  const r = await consumer('POST', `/api/v1/actions/${id}/invoke`, { wait: 10 });
  const view = r.body.data || r.body.error?.realtime;
  assert.ok(view?.executionId, JSON.stringify(r.body));
  return { status: r.status, view, exec: await record(view.executionId), text: JSON.stringify(r.body) };
}
/** 同一組輸入走三條路，核對判定一致後返回 [即時視圖, 異步終態視圖, 試取值視圖]。 */
async function threeWays(run, verdict, reason, id = main) {
  rpa.m.finish = () => (typeof run === 'function' ? run() : { status: 'passed', output: run });
  const now = await invoke(id);
  assert.equal(now.status, reason ? 502 : 200, now.text);
  const { executionId } = await must(202, consumer('POST', `/api/v1/actions/${id}/invoke`, { wait: 0 }));
  const later = await finished(executionId, consumer);
  const trial = await must(200, t.admin('POST', `/api/v1/actions/${id}/trial-fetch`, { objectId, wait: 10 }));
  for (const exec of [now.exec, later, await record(trial.executionId)]) {
    assert.deepEqual([exec.state, exec.verdict, exec.reason], ['done', verdict, reason], JSON.stringify(exec));
    if (reason) assert.equal(exec.result, null, '失敗的記錄不存結果');
  }
  const views = [now.view, later.realtime, trial];
  for (const v of views) {
    assert.equal(v.terminal, true);
    assert.equal(v.cached, false);
    if (!reason) { assert.equal(v.state, 'done'); assert.equal(v.error, undefined); continue; }
    assert.equal(v.state, 'failed');
    assert.equal(v.reason, reason);
    assert.ok(v.error);
    for (const k of ['rows', 'record', 'rowCount', 'empty']) assert.equal(v[k], undefined, `失敗時不返回 ${k}`);
    assert.equal(v.value, null);
  }
  if (reason) for (const s of [now.text, JSON.stringify(later), JSON.stringify(trial)]) assert.ok(!s.includes(MARK), '失敗時不返回業務行');
  return views;
}

before(async () => {
  rpa = mockRpa();
  rpa.m.revisions[2].files['scenario.yaml'] = scenario();
  rpa.m.revisions[3].files['scenario.yaml'] = scenario({ rowCount: null, total: 'integer' });
  rpaServer = await new Promise(resolve => { const s = rpa.app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${rpaServer.address().port}`;
  t = await startServer({ env: { RPA_TOKEN: 'test-key' }, executions: EXEC_OPTS });
  consumer = await t.keyFor('agent', 'consumer', '合成調用方');
  pipe = (await must(201, t.admin('POST', '/api/v1/pipelines', pipeline('合成 RPA', [SCENE])))).id;
  plain = (await must(201, t.admin('POST', '/api/v1/pipelines', pipeline('合成 RPA（未登記）')))).id;
  main = await register();
});
after(async () => {
  await t.close();
  await new Promise(r => rpaServer.close(r));
});
beforeEach(() => { rpa.m.reset(); });

test('嚴格空集：done / empty，返回空陣列和宣告的欄位，沒有錯誤也沒有全空的一行', async () => {
  for (const v of await threeWays(output(), 'empty', null)) {
    assert.equal(v.empty, true);
    assert.deepEqual(v.rows, []);
    assert.equal(v.rowCount, 0);
    assert.equal(v.truncated, false);
    assert.deepEqual(v.fields.map(f => [f.name, f.label]), [['item_key', '鍵'], ['item_value', '值']]);
    assert.equal(v.stateName, '查無資料');
  }
});

test('有表頭的空集：列名和順序正確是 empty；錯列、漏列、順序不對照樣失敗', async t2 => {
  await t2.test('列名、順序正確', async () => { for (const v of await threeWays(output({ columns: HEAD }), 'empty', null)) assert.deepEqual(v.rows, []); });
  for (const [name, columns] of [['錯列', ['item_key', 'other']], ['漏列', ['item_key']], ['順序不對', ['item_value', 'item_key']]]) {
    await t2.test(name, () => threeWays(output({ columns }), 'failed', 'expect_failed'));
  }
});

test('有數據：欄位對得上，null 和數值零照實返回；錯列不會被欄位投影掩蓋', async t2 => {
  await t2.test('多行，值可以是 null', async () => {
    for (const v of await threeWays(output({ columns: HEAD, rows: [['a', '1'], ['b', null]], rowCount: 2 }), 'ok', null)) {
      assert.deepEqual(v.rows, [{ item_key: 'a', item_value: '1' }, { item_key: 'b', item_value: null }]);
      assert.equal(v.empty, false);
    }
  });
  await t2.test('統計值為零不是查無記錄', async () => {
    for (const v of await threeWays(output({ columns: HEAD, rows: [['total', 0]], rowCount: 1 }), 'ok', null)) {
      assert.deepEqual(v.rows, [{ item_key: 'total', item_value: 0 }]);
      assert.equal(v.empty, false);
      assert.equal(v.rowCount, 1);
    }
  });
  await t2.test('列名不符', () => threeWays(output({ columns: ['item_key', 'other'], rows: [[MARK, MARK]], rowCount: 1 }), 'failed', 'expect_failed'));
  await t2.test('位置不符', () => threeWays(output({ columns: ['item_value', 'item_key'], rows: [[MARK, MARK]], rowCount: 1 }), 'failed', 'expect_failed'));
});

test('嚴格空集只免列名：定位不符照樣失敗', async t2 => {
  for (const [name, o] of [['庫名錯誤', { databaseName: 'other_db' }], ['環境錯誤', { environment: 'staging' }], ['實例為空', { instanceId: '' }], ['庫名缺失', { databaseName: null }]]) {
    await t2.test(name, () => threeWays(output(o), 'failed', 'expect_failed'));
  }
  const byObject = await register({ name: '列名引用客體', check: { mode: 'exists', expect: [{ output: 'columns.0', equals: '{locator.table}' }] } });
  await t2.test('列名規則引用了客體：是定位守衛，保留', () => threeWays(output(), 'failed', 'expect_failed', byObject));
});

test('嚴格空集只免列名：明確要求非空的規則保留', async t2 => {
  for (const [name, rule] of [['columns 非空', { output: 'columns', nonEmpty: true }], ['第一個列名非空', { output: 'columns.0', nonEmpty: true }], ['首行必有值', { output: 'rows.0.0', nonEmpty: true }], ['要求恰好一行', { output: 'rowCount', equals: 1 }]]) {
    const id = await register({ name, check: { mode: 'exists', expect: [...EXPECT, rule] } });
    await t2.test(name, () => threeWays(output(), 'failed', 'expect_failed', id));
  }
});

test('缺字段、類型錯誤：result_invalid，不把缺失值、布林值或字串當成零', async t2 => {
  for (const key of ['columns', 'rows', 'rowCount']) {
    await t2.test(`缺 ${key}`, () => threeWays(without(key), 'failed', 'result_invalid'));
    await t2.test(`${key} 為 null`, () => threeWays(output({ [key]: null }), 'failed', 'result_invalid'));
  }
  for (const key of ['columns', 'rows']) await t2.test(`${key} 為對象`, () => threeWays(output({ [key]: {} }), 'failed', 'result_invalid'));
  for (const rowCount of ['0', false, -1, 0.5]) await t2.test(`rowCount 為 ${JSON.stringify(rowCount)}`, () => threeWays(output({ rowCount }), 'failed', 'result_invalid'));
  await t2.test('列名不是文字', () => threeWays(output({ columns: ['item_key', 7] }), 'failed', 'result_invalid'));
  await t2.test('沒有出參', () => threeWays(null, 'failed', 'result_invalid'));
});

test('結構矛盾：result_invalid', async t2 => {
  for (const [name, o] of [
    ['說零行卻有行', { columns: HEAD, rows: [[MARK, '1']], rowCount: 0 }],
    ['說有行卻沒有', { columns: HEAD, rowCount: 2 }],
    ['說有行，兩個陣列都空', { rowCount: 1 }],
    ['有行沒有表頭', { rows: [[MARK, '1']], rowCount: 1 }],
    ['行比表頭窄', { columns: HEAD, rows: [['a', '1'], [MARK]], rowCount: 2 }],
    ['行比表頭寬', { columns: HEAD, rows: [[MARK, '1', '2']], rowCount: 1 }],
    ['行不是陣列', { columns: HEAD, rows: [MARK], rowCount: 1 }]
  ]) await t2.test(name, () => threeWays(output(o), 'failed', 'result_invalid'));
});

test('上游異常附帶嚴格空集：保留原來的失敗原因', async t2 => {
  for (const [name, run, reason] of [
    ['運行失敗', { status: 'failed', error: 'boom' }, 'rpa_failed'],
    ['運行逾時', { status: 'timed_out' }, 'rpa_timed_out'],
    ['運行取消', { status: 'cancelled' }, 'rpa_cancelled'],
    ['版本不符', { status: 'passed', revision: 3 }, 'revision_changed'],
    ['內容不符', { status: 'passed', scenarioHash: 'hash-other' }, 'revision_changed']
  ]) await t2.test(name, () => threeWays(() => ({ ...run, output: output() }), 'failed', reason));
});

test('同一配置連續執行：empty → failed → ok，Action 的規則沒有被改動', async () => {
  const rules = async () => (await must(200, t.admin('GET', '/api/v1/actions'))).find(a => a.id === main).check;
  const before = await rules();
  const seen = [];
  for (const o of [output(), output({ columns: ['item_key', 'other'], rows: [['a', '1']], rowCount: 1 }), output({ columns: HEAD, rows: [['a', '1']], rowCount: 1 })]) {
    rpa.m.finish = () => ({ status: 'passed', output: o });
    const { exec } = await invoke();
    seen.push([exec.verdict, exec.reason]);
    assert.deepEqual(t.srv.ctx.executions.get(exec.id).spec.check, before, '執行快照裡的規則也不變');
  }
  assert.deepEqual(seen, [['empty', null], ['failed', 'expect_failed'], ['ok', null]]);
  assert.deepEqual(await rules(), before);
});

test('合法結果超過展示上限：照舊截斷，rowCount 是原始行數', async () => {
  for (const v of await threeWays(output({ columns: HEAD, rows: Array.from({ length: 7 }, (_, i) => [`k${i}`, String(i)]), rowCount: 7 }), 'ok', null)) {
    assert.equal(v.rows.length, 5);
    assert.equal(v.rowCount, 7);
    assert.equal(v.truncated, true);
  }
});

test('快取：查無記錄按 cacheSec 快取；失敗和試取值不寫快取', async () => {
  const id = await register({ name: '有快取的查詢', cacheSec: 60 });
  const runs = () => rpa.m.runs.size;
  rpa.m.finish = () => ({ status: 'passed', output: output({ columns: ['bad'] }) });
  assert.equal((await invoke(id)).status, 502);
  rpa.m.finish = () => ({ status: 'passed', output: output() });
  const trial = await must(200, t.admin('POST', `/api/v1/actions/${id}/trial-fetch`, { objectId, wait: 10 }));
  assert.equal(trial.empty, true);
  const n = runs();
  const first = await invoke(id);
  assert.equal(runs(), n + 1, '失敗和試取值都沒有進快取，要重新派發');
  assert.deepEqual([first.view.cached, first.view.empty], [false, true]);
  const second = await invoke(id);
  assert.equal(runs(), n + 1);
  assert.deepEqual([second.view.cached, second.view.empty, second.view.rows], [true, true, []]);
});

test('不適用的情況維持原判定：沒登記、契約對不上、記錄型結果、校驗 Action', async t2 => {
  const other = await register({ name: '管道沒登記', pipelineId: plain });
  await t2.test('沒登記的管道：空表頭照樣要比列名', () => threeWays(output(), 'failed', 'expect_failed', other));
  await t2.test('沒登記的管道：rowCount 是總量、rows 是一頁時照樣可用', async () => {
    for (const v of await threeWays(output({ columns: HEAD, rows: [['a', '1'], ['b', '2']], rowCount: 500 }), 'ok', null, other)) assert.deepEqual([v.rows.length, v.rowCount, v.truncated], [2, 500, true]);
  });
  const dynamic = await register({ name: '動態列', pipelineId: plain, check: { mode: 'exists', expect: EXPECT.slice(0, 3) }, result: { shape: 'table', maxRows: 5, fields: [{ name: 'x' }] } });
  await t2.test('沒登記的動態列查詢', async () => {
    for (const v of await threeWays(output({ columns: ['x'], rows: [['1']], rowCount: 1 }), 'ok', null, dynamic)) assert.deepEqual(v.rows, [{ x: '1' }]);
    await threeWays(output(), 'empty', null, dynamic);
  });
  const single = await register({ name: '記錄型結果', result: { shape: 'record', fields: FIELDS } });
  await t2.test('登記了，但結果是記錄', () => threeWays(output(), 'failed', 'expect_failed', single));

  rpa.m.scene.publishedRevision = 3;
  const v3 = await register({ name: '契約沒有 rowCount', rpa: { ...definition().rpa, revision: 3, contentHash: 'hash-v3' } });
  await t2.test('登記了，但這個版本的契約沒有 rowCount', async () => {
    rpa.m.scene.publishedRevision = 3;
    await threeWays(output(), 'failed', 'expect_failed', v3);
    const { exec, view } = await invoke(v3);
    assert.deepEqual([exec.tableProtocol.confirmed, exec.tableProtocol.missing], [false, ['rowCount']], '貢獻者以上看得到為什麼不適用');
    assert.equal((await must(200, consumer('GET', `/api/v1/action-executions/${view.executionId}`))).tableProtocol, undefined, '消費者看不到場景細節');
  });

  const { inputs, result, cacheSec, limits, ...rest } = definition({ name: '校驗型', kind: '校驗', permission: 'contributor' });
  const { sqlInput, ...scene } = rest.rpa;
  const check = (await must(201, t.admin('POST', '/api/v1/actions', { ...rest, rpa: scene, evidence: { keep: [], digest: [] }, schedule: 'manual' }))).id;
  await t2.test('校驗 Action', async () => {
    rpa.m.finish = () => ({ status: 'passed', output: output() });
    const exec = await finished((await must(202, t.admin('POST', `/api/v1/actions/${check}/trial`, { objectId }))).executionId);
    assert.deepEqual([exec.verdict, exec.reason, exec.failures.map(f => f.output)], ['inconclusive', 'expect_failed', ['columns.0', 'columns.1']]);
  });
});

test('已受理的請求用受理時的判定依據：之後改管道登記、改 Action 都不影響；沒有依據的舊記錄維持原判定', async () => {
  const start = async () => (await must(202, consumer('POST', `/api/v1/actions/${main}/invoke`, { wait: 0 }))).executionId;
  const reach = async (id, state) => { for (let i = 0; i < 400 && (await record(id)).state !== state; i++) await wait(5); assert.equal((await record(id)).state, state); };
  const register2 = scenes => must(200, t.admin('PUT', `/api/v1/pipelines/${pipe}`, pipeline('合成 RPA', scenes)));
  rpa.m.finish = () => ({ status: 'passed', output: output() });

  rpa.m.hold = true;
  const running = await start();
  await reach(running, 'running');
  await register2([]);
  const action = (await must(200, t.admin('GET', '/api/v1/actions'))).find(a => a.id === main);
  await must(200, t.admin('PUT', `/api/v1/actions/${main}`, { ...action, check: { mode: 'exists', expect: [{ output: 'columns', nonEmpty: true }] }, review: { readOnly: true } }));
  rpa.m.hold = false;
  assert.equal((await finished(running)).verdict, 'empty', '執行中取消登記、改規則：照受理時的依據和規則');
  await must(200, t.admin('PUT', `/api/v1/actions/${main}`, { ...action, review: { readOnly: true } }));

  rpa.m.hold = true;
  const undeclared = await start();
  await reach(undeclared, 'running');
  await register2([SCENE]);
  rpa.m.hold = false;
  assert.equal((await finished(undeclared)).reason, 'expect_failed', '受理之後才登記：不追溯');

  rpa.m.down = true;
  const queued = await start();
  await wait(30);
  assert.equal((await record(queued)).state, 'accepted');
  await register2([]);
  rpa.m.down = false;
  assert.equal((await finished(queued)).verdict, 'empty', '還沒派發的也用受理時的登記');
  await register2([SCENE]);

  rpa.m.hold = true;
  const old = await start();
  await reach(old, 'running');
  delete t.srv.ctx.executions.get(old).tableProtocol;
  rpa.m.hold = false;
  assert.equal((await finished(old)).reason, 'expect_failed', '升級前受理的記錄沒有判定依據');
});

test('重啟後繼續輪詢：判定依據和登記都從檔案讀回來', async () => {
  rpa.m.finish = () => ({ status: 'passed', output: output() });
  rpa.m.hold = true;
  const { executionId } = await must(202, consumer('POST', `/api/v1/actions/${main}/invoke`, { wait: 0 }));
  for (let i = 0; i < 400 && (await record(executionId)).state !== 'running'; i++) await wait(5);
  const { dataDir } = t;
  await t.close();
  t = await startServer({ env: { RPA_TOKEN: 'test-key' }, executions: EXEC_OPTS, dataDir });
  rpa.m.hold = false;
  const exec = await finished(executionId);
  assert.deepEqual([exec.verdict, exec.tableProtocol.confirmed, exec.tableProtocol.contentHash], ['empty', true, 'hash-v2']);
  assert.deepEqual(t.srv.ctx.store.pipelines.get(pipe).rpa.sqlTableScenes, [SCENE]);
  await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
});

test('純函數：登記的格式、契約核對、只免「columns.<序號> 等於 固定值」', () => {
  assert.deepEqual(normalizePipelineRpa({}).sqlTableScenes, []);
  assert.deepEqual(normalizePipelineRpa({ sqlTableScenes: [' a ', 'a', 'b'] }).sqlTableScenes, ['a', 'b']);
  for (const v of ['a', [1], [''], { a: 1 }]) assert.throws(() => normalizePipelineRpa({ sqlTableScenes: v }), e => e.code === 'invalid_input');

  const a = { kind: '取值', rpa: { sceneId: 's', revision: 2, contentHash: 'h', sqlInput: 'sql' }, result: { shape: 'table', table: { columns: 'cols', rows: 'data' } } };
  const p = { rpa: { sqlTableScenes: ['s'] } };
  const table = declaredTable(a, p);
  assert.deepEqual(table, { columns: 'cols', rows: 'data', confirmed: false });
  for (const [x, y] of [[{ ...a, kind: '校驗' }, p], [{ ...a, rpa: { ...a.rpa, sqlInput: undefined } }, p], [{ ...a, result: { ...a.result, shape: 'value' } }, p], [a, { rpa: {} }], [a, { rpa: { sqlTableScenes: ['S'] } }], [a, undefined]]) assert.equal(declaredTable(x, y), null);
  const contract = { inputs: { sql: { type: 'string' } }, outputs: { cols: { type: 'array' }, data: { type: 'array' }, rowCount: { type: 'integer' } } };
  assert.equal(confirmedTable(table, a, { contract, contentHash: 'h' }).confirmed, true);
  assert.deepEqual(confirmedTable(table, a, { contract, contentHash: null }).missing, ['contentHash']);
  assert.deepEqual(confirmedTable(table, a, { contract: { inputs: {}, outputs: { ...contract.outputs, data: { type: 'string' } } }, contentHash: 'h' }).missing, ['sql', 'data']);

  assert.equal(tableProblem({ cols: [], data: [], rowCount: 0 }, table), null);
  for (const rowCount of [NaN, Infinity, 2 ** 53, [], {}]) assert.ok(tableProblem({ cols: [], data: [], rowCount }, table));
  const rules = Object.freeze([['cols.0', 'a'], ['cols.12', 5], ['cols.00', 'a'], ['cols.-1', 'a'], ['cols.1.x', 'a'], ['cols.length', 2], ['cols', 'a'], ['colsX.0', 'a'], ['x.cols.0', 'a'], ['cols.0', '{input.name}']].map(([o, equals]) => Object.freeze({ output: o, equals })));
  assert.deepEqual(expectFor(rules, { cols: [], data: [], rowCount: 0 }, table), rules.slice(2));
  assert.equal(expectFor(rules, { cols: ['a'], data: [], rowCount: 0 }, table), rules, '有表頭就完整校驗');
});
