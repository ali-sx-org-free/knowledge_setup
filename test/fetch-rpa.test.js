// RPA 取值與「校驗 → 取值」轉換（docs/design/fetch-actions.md §16）：用演示環境的模擬 RPA 與演示資料
// （scripts/mock-rpa.js、scripts/rpa-demo-seed.js），覆蓋問答等待與輪詢、202 後輪詢執行、參數核對與 SQL 字面量、
// 查無資料、守衛不符、每次問答的 RPA 上限、轉換計劃、批量轉換、授權轉換的審閱版本，以及改種類時的未結束執行。
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { startServer } from './helpers.js';
import { DEMO_SCENES, mockRpaApp } from '../scripts/mock-rpa.js';
import { seedRpaDemo } from '../scripts/rpa-demo-seed.js';

const EXEC_OPTS = { tickMs: 10, minPollMs: 0, backoffMs: 5 };
const QUESTION = '補貨單 RO2026121800012 到哪一步了？';
let t;
let rpa;
let rpaServer;
let ids;
let consumer;

const wait = ms => new Promise(r => setTimeout(r, ms));
const commits = () => Number(execFileSync('git', ['-C', t.srv.ctx.store.repo.dir, 'rev-list', '--count', 'HEAD']).toString().trim());
const lastCommit = () => execFileSync('git', ['-C', t.srv.ctx.store.repo.dir, 'log', '-1', '--format=%s']).toString().trim();
const action = async id => (await t.admin('GET', '/api/v1/actions')).body.data.find(a => a.id === id);
async function until(fn, timeout = 5000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('等待逾時');
    await wait(15);
  }
}

before(async () => {
  rpa = mockRpaApp(DEMO_SCENES, { token: 'demo-key', runMs: 40 });
  rpaServer = await new Promise(resolve => { const s = rpa.app.listen(0, '127.0.0.1', () => resolve(s)); });
  t = await startServer({ env: { RPA_DEMO_TOKEN: 'demo-key' }, executions: EXEC_OPTS });
  assert.equal((await t.admin('POST', '/admin/api/seed')).status, 201);
  ids = await seedRpaDemo(t.srv.ctx, { baseUrl: `http://127.0.0.1:${rpaServer.address().port}`, poll: { pollIntervalMs: 10, maxPollIntervalMs: 20 } });
  consumer = await t.keyFor('agent', 'consumer', '補貨問答智能體');
});
after(async () => {
  await t.close();
  await new Promise(r => rpaServer.close(r));
});
beforeEach(() => Object.assign(rpa.state, { hold: false, patch: null, runMs: 40 }));

test('問答在等待時間內取到：答案照抄實時引用，返回欄位按宣告，代碼和倉庫名翻譯好，不寫 Git', async () => {
  const before = commits();
  const r = (await consumer('POST', '/api/v1/ask', { question: QUESTION, compose: 'template', wait: 10 })).body.data;
  assert.equal(r.status, 'answered', JSON.stringify(r));
  const rt = r.realtime.find(x => x.actionId === ids.head);
  assert.ok(rt, '選中「按補貨單號查狀態」');
  assert.deepEqual(rt.inputs, { orderNo: 'RO2026121800012' });
  assert.deepEqual(Object.keys(rt.record).sort(), ['gmt_modified', 'order_no', 'plan_qty', 'status', 'warehouse_code']);
  assert.equal(rt.record.status, '30');
  assert.equal(rt.display.status, '揀貨中');
  assert.equal(rt.display.warehouse_code, '上海一號倉', '倉庫代碼按附件《倉庫代碼對照表》翻譯');
  assert.equal(rt.source.type, 'rpa');
  assert.ok(rt.source.runId);
  assert.match(r.answer, /揀貨中（30）/);
  assert.ok(r.answer.includes(rt.cite));
  assert.match(r.answer, /動態值不使用任何存儲值/);
  assert.ok(r.citations.some(c => c.id === ids.head && c.realtime));
  assert.equal(commits(), before, '取值不寫進知識倉庫');

  const lines = (await consumer('POST', '/api/v1/ask', { question: '補貨單 RO2026121800012 有哪些 SKU？', compose: 'template', wait: 10 })).body.data;
  const tbl = lines.realtime.find(x => x.actionId === ids.lines);
  assert.ok(tbl, JSON.stringify(lines.plan));
  assert.equal(tbl.shape, 'table');
  assert.ok(tbl.rows.length >= 1);
  assert.deepEqual(Object.keys(tbl.rows[0]).sort(), ['plan_qty', 'real_qty', 'sku_code', 'status'], 'SQL 多查的 order_no 不返回');
  assert.match(lines.answer, /\| SKU \| 計劃 \| 實際 \| 狀態 \|/);
});

test('調用：沒等到時 202 並給輪詢地址；參數按格式核對，SQL 裡是字面量；查無資料；守衛不符不給數據', async () => {
  const accepted = await consumer('POST', `/api/v1/actions/${ids.head}/invoke`, { inputs: { orderNo: 'RO2026121900001' }, wait: 0 });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  const { executionId, statusUrl } = accepted.body.data;
  assert.equal(statusUrl, `/api/v1/action-executions/${executionId}`);
  const done = await until(async () => { const r = (await consumer('GET', statusUrl)).body.data; return r.terminal && r; });
  assert.equal(done.realtime.record.warehouse_code, 'GZ01');
  assert.equal(done.realtime.display.warehouse_code, '廣州一號倉');
  assert.equal(done.sql, undefined, '消費者看不到 SQL');
  const full = (await t.admin('GET', statusUrl)).body.data;
  assert.match(full.sql, /WHERE order_no = 'RO2026121900001' LIMIT 1$/, '參數轉成字面量');

  const runs = rpa.state.runs.size;
  const injected = await consumer('POST', `/api/v1/actions/${ids.head}/invoke`, { inputs: { orderNo: "RO2026121800012' OR '1'='1" }, wait: 5 });
  assert.equal(injected.status, 400);
  assert.equal(injected.body.error.code, 'invalid_input');
  assert.equal(rpa.state.runs.size, runs, '不符合格式的參數不派發運行');

  const empty = await consumer('POST', `/api/v1/actions/${ids.head}/invoke`, { inputs: { orderNo: 'RO2026121800099' }, wait: 5 });
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.equal(empty.body.data.empty, true);
  assert.equal(empty.body.data.stateName, '查無資料');
  const emptyAsk = (await consumer('POST', '/api/v1/ask', { question: '補貨單 RO2026121800099 到哪一步了？', compose: 'template', wait: 5 })).body.data;
  assert.match(emptyAsk.answer, /查無資料/);

  rpa.state.patch = out => ({ ...out, environment: '预发' });
  const mismatch = await consumer('POST', `/api/v1/actions/${ids.head}/invoke`, { inputs: { orderNo: 'RO2026121700008' }, wait: 5 });
  assert.equal(mismatch.status, 502, JSON.stringify(mismatch.body));
  assert.equal(mismatch.body.error.code, 'action_failed');
  const view = mismatch.body.error.realtime;
  assert.equal(view.state, 'failed');
  assert.equal(view.record, undefined, '守衛不符時不返回任何數據');
  assert.equal(view.value, null);
  rpa.state.patch = null;
  const failedAsk = (await consumer('POST', '/api/v1/ask', { question: '補貨單 RO2026121700008 到哪一步了？', compose: 'template', wait: 5 })).body.data;
  assert.match(failedAsk.answer, /已完成（40）/, '失敗的結果不進快取：再問時重新取值');
});

test('問答沒等到：先答不需要實時數據的部分，之後讀 GET /asks 拿完整答案（只限提問的金鑰）', async () => {
  rpa.state.hold = true;
  const r = (await consumer('POST', '/api/v1/ask', { question: '補貨單 RO2026121800013 到哪一步了？', compose: 'template', wait: 0 })).body.data;
  assert.equal(r.status, 'fetching', JSON.stringify(r));
  assert.equal(r.statusUrl, `/api/v1/asks/${r.askId}`);
  assert.ok(r.retryAfterMs > 0);
  assert.match(r.answer, /正在實時讀取/);
  assert.equal(r.realtime[0].terminal, false);
  const still = (await consumer('GET', r.statusUrl)).body.data;
  assert.equal(still.status, 'fetching');
  const other = await t.keyFor('agent', 'consumer', '別的智能體');
  assert.equal((await other('GET', r.statusUrl)).status, 404, '別人讀不到');
  rpa.state.hold = false;
  const final = await until(async () => { const x = (await consumer('GET', r.statusUrl)).body.data; return x.status !== 'fetching' && x; });
  assert.equal(final.status, 'answered');
  assert.equal(final.realtime[0].record.warehouse_code, 'BJ01');
  assert.match(final.answer, /已下發（20）/);
  const again = (await consumer('GET', r.statusUrl)).body.data;
  assert.equal(again.answer, final.answer, '完整答案只組織一次');
  assert.equal((await consumer('GET', '/api/v1/asks/ASK-nope')).status, 404);
});

test('沒等到的 RPA 取值跑完後也進快取：快取時間內再調用或再問，不重新派發', async () => {
  rpa.state.hold = true;
  const first = await consumer('POST', `/api/v1/actions/${ids.head}/invoke`, { inputs: { orderNo: 'RO2026121800014' }, wait: 0 });
  assert.equal(first.status, 202, JSON.stringify(first.body));
  const { executionId, statusUrl } = first.body.data;
  rpa.state.hold = false;
  await until(async () => (await consumer('GET', statusUrl)).body.data.terminal);
  await wait(5);
  const runs = rpa.state.runs.size;
  const again = await consumer('POST', `/api/v1/actions/${ids.head}/invoke`, { inputs: { orderNo: 'RO2026121800014' }, wait: 0 });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.data.cached, true);
  assert.equal(again.body.data.executionId, executionId, '用的是跑完的那次執行');
  assert.equal(rpa.state.runs.size, runs, '不重新派發');

  rpa.state.hold = true;
  const q = '補貨單 RO2026121800015 到哪一步了？';
  const asked = (await consumer('POST', '/api/v1/ask', { question: q, compose: 'template', wait: 0 })).body.data;
  assert.equal(asked.status, 'fetching', JSON.stringify(asked));
  rpa.state.hold = false;
  await until(async () => (await consumer('GET', asked.statusUrl)).body.data.status !== 'fetching');
  await wait(5);
  const before = rpa.state.runs.size;
  const second = (await consumer('POST', '/api/v1/ask', { question: q, compose: 'template', wait: 0 })).body.data;
  assert.equal(second.status, 'answered', JSON.stringify(second));
  assert.equal(second.realtime[0].cached, true);
  assert.equal(rpa.state.runs.size, before, '再問不重新派發');
});

test('每次問答最多 2 個 RPA 取值（KNOWLEDGE_ASK_MAX_RPA）', async () => {
  const q = '補貨單 RO2026121800012 的狀態和明細？哪些 SKU 揀了多少';
  const both = (await consumer('POST', '/api/v1/ask', { question: q, compose: 'template', wait: 10 })).body.data;
  assert.deepEqual(both.realtime.map(x => x.actionId).sort(), [ids.head, ids.lines].sort(), JSON.stringify(both.plan));
  process.env.KNOWLEDGE_ASK_MAX_RPA = '1';
  try {
    const one = (await consumer('POST', '/api/v1/ask', { question: q, compose: 'template', wait: 10 })).body.data;
    assert.equal(one.realtime.length, 1);
    assert.equal(one.plan.candidates.filter(c => c.picked).length, 1);
  } finally {
    delete process.env.KNOWLEDGE_ASK_MAX_RPA;
  }
});

test('轉換計劃：表結構組可以批量確認，SQL 組要逐個補查詢條件，預發不預設勾選，已是取值的不能轉', async () => {
  const all = (await t.admin('GET', '/api/v1/actions')).body.data.filter(a => a.pipelineId === ids.pipe);
  const plan = await t.admin('POST', '/api/v1/actions/convert-plan', { ids: all.map(a => a.id) });
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  const groups = plan.body.data.groups;
  const ddl = groups.find(g => g.sceneId === 'tech-dms-sql-show-create-table');
  const sql = groups.find(g => g.sceneId === 'tech-dms-sql-query');
  assert.equal(ddl.actions.length, 5);
  assert.ok(ddl.actions.every(e => e.mode === 'batch'), JSON.stringify(ddl.actions.map(e => [e.id, e.mode, e.problems])));
  const pre = ddl.actions.find(e => e.name.includes('预发'));
  assert.equal(pre.preprod, true);
  assert.equal(pre.defaultChecked, false);
  assert.ok(ddl.actions.filter(e => !e.preprod).every(e => e.defaultChecked));
  const old = ddl.actions.find(e => e.name.includes('旧版'));
  assert.equal(old.from, 2);
  assert.equal(old.to, 5);
  assert.ok(old.notes.some(n => n.includes('createTableSql') && n.includes('createTable')));
  const already = e => e.problems.some(p => p.code === 'already_fetch');
  assert.equal(sql.actions.filter(e => !already(e)).length, 17);
  assert.ok(sql.actions.filter(e => !already(e)).every(e => e.mode === 'editor'), 'SQL 場景要改寫查詢條件和返回欄位');
  assert.equal(sql.actions.find(e => e.name.includes('预发')).defaultChecked, false);
  const blocked = sql.actions.find(e => e.id === ids.head);
  assert.equal(blocked.mode, 'blocked', '已經是取值的列出原因，不能轉');
  assert.ok(already(blocked));
  const contributor = await t.keyFor('agent', 'contributor', '沒有註冊權限的智能體');
  assert.equal((await contributor('POST', '/api/v1/actions/convert-plan', { ids: [all[0].id] })).status, 403);
});

test('批量轉換：一次提交，ID 不變，只讀確認重做；SQL 組跳過；改種類時有未結束的執行就拒絕', async () => {
  const ddlIds = (await t.admin('GET', '/api/v1/actions')).body.data.filter(a => a.rpa?.sceneId === 'tech-dms-sql-show-create-table').map(a => a.id);
  const [first] = ddlIds;
  const sqlId = (await t.admin('GET', '/api/v1/actions')).body.data.find(a => a.rpa?.sceneId === 'tech-dms-sql-query' && a.kind === '校驗' && a.enabled).id;
  assert.equal((await t.admin('POST', '/api/v1/actions/convert', { ids: [first] })).body.error.code, 'review_required');
  const r = await t.admin('POST', '/api/v1/actions/convert', { ids: [first, sqlId], readOnly: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.data.converted.map(c => c.id), [first]);
  assert.deepEqual(r.body.data.skipped.map(s => [s.id, s.code]), [[sqlId, 'needs_editor']]);
  assert.equal(lastCommit(), `[動力層] ${first} 校驗 → 取值`);
  const a = await action(first);
  assert.equal(a.kind, '取值');
  assert.equal(a.id, first);
  assert.equal(a.convertedFrom.kind, '校驗');
  assert.equal(a.enabled, true);
  assert.equal(a.review.readOnly, true);
  assert.equal(a.rpa.revision, 5);
  assert.deepEqual(a.check.expect.map(e => e.output), ['databaseName', 'tableName']);
  assert.equal(a.evidence, undefined);

  // 轉過來的取值 Action 還沒掛到客體：負責人可以拿任何數據表客體試取值
  const trial = await t.admin('POST', `/api/v1/actions/${first}/trial-fetch`, { objectId: ids.roHead, wait: 5 });
  assert.equal(trial.status, 200, JSON.stringify(trial.body));
  assert.match(trial.body.data.record.createTable, /CREATE TABLE `replenish_order`/);
  assert.equal(trial.body.data.cached, false);

  rpa.state.hold = true;
  const held = await t.admin('POST', `/api/v1/actions/${first}/trial-fetch`, { objectId: ids.roLines, wait: 0 });
  assert.equal(held.status, 202, JSON.stringify(held.body));
  const back = { ...a, kind: '校驗' };
  const busy = await t.admin('PUT', `/api/v1/actions/${first}`, back);
  assert.equal(busy.status, 409, JSON.stringify(busy.body));
  assert.equal(busy.body.error.code, 'executions_active');
  rpa.state.hold = false;
  await until(async () => (await t.admin('GET', `/api/v1/action-executions/${held.body.data.executionId}`)).body.data.terminal);
  const ok = await t.admin('PUT', `/api/v1/actions/${first}`, back);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(lastCommit(), `[動力層] ${first} 取值 → 校驗`);
  assert.equal((await action(first)).convertedFrom.kind, '取值');
});

test('授權轉換：智能體金鑰要逐個附計劃的審閱版本，內容變了就拒絕', async () => {
  const issued = await t.admin('POST', '/admin/api/keys', { name: '轉換智能體', kind: 'agent', role: 'contributor', scopes: ['actions:register'] });
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  const agent = (method, p, b) => t.call(method, p, b, { authorization: `Bearer ${issued.body.data.secret}` });
  const id = (await t.admin('GET', '/api/v1/actions')).body.data.find(a => a.rpa?.sceneId === 'tech-dms-sql-show-create-table' && a.kind === '校驗' && !a.name.includes('预发')).id;
  const plan = (await agent('POST', '/api/v1/actions/convert-plan', { ids: [id] })).body.data;
  const entry = plan.groups[0].actions[0];
  assert.ok(entry.reviewVersion);
  const noVersion = await agent('POST', '/api/v1/actions/convert', { ids: [id], readOnly: true });
  assert.equal(noVersion.status, 400, JSON.stringify(noVersion.body));
  const stale = await agent('POST', '/api/v1/actions/convert', { ids: [id], readOnly: true, items: [{ id, version: 'stale-version' }] });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'stale_action');
  const ok = await agent('POST', '/api/v1/actions/convert', { ids: [id], readOnly: true, items: [{ id, version: entry.reviewVersion }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.data.converted.map(c => c.id), [id]);
  assert.match(lastCommit(), new RegExp(`^\\[動力層\\] ${id} 校驗 → 取值`));
  assert.equal((await action(id)).kind, '取值');
});
