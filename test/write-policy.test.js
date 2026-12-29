// 受控寫入的策略檔和查詢檢查（純函數，docs/api/action-write.md §3、§4）。全部用虛構資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { checkWriteSelect, looksLikeWriteSql } from '../src/store/write-sql.js';
import { WritePolicy, parsePolicy, digestOf, sha256 } from '../src/store/write-policy.js';
import { checkWriteOutput } from '../src/store/write-action.js';
import { demoPolicy, WRITE_SCENE } from '../scripts/mock-write.js';
import { quiet, tmpDir } from './helpers.js';

const RULES = demoPolicy('P-0001').policies[0].query;
const problems = (sql, rules = RULES, opts) => checkWriteSelect(sql, rules, opts).problems;
const GOOD = "SELECT sku_id, SUM(qty) FROM demo_source WHERE ds = '20260101' LIMIT 100";

test('查詢檢查：批准範圍內的單條 SELECT 通過，返回來源表、分區和 LIMIT', () => {
  assert.deepEqual(checkWriteSelect(GOOD, RULES), { problems: [], source: 'demo_source', partitionValue: '20260101', limit: 100 });
  for (const sql of [
    "select * from demo_source where ds='20260101' limit 1",
    "SELECT sku_id AS id, CASE WHEN qty > 0 AND qty < 9 THEN 'a' ELSE '其他' END k FROM demo_source WHERE (a = 1 OR b = 2) AND ds = '20260101' AND qty BETWEEN 1 AND 5 LIMIT 1000",
    "SELECT sku_id, COUNT(DISTINCT wh) FROM demo_source WHERE ds = 20260101 AND wh IN ('A', 'B') GROUP BY sku_id HAVING COUNT(*) > 1 ORDER BY sku_id DESC LIMIT 10",
    "SELECT sku_id\nFROM demo_source\nWHERE ds = '20260101' AND CASE WHEN a = 1 OR b = 2 THEN 1 ELSE 0 END = 1\nLIMIT 10"
  ]) assert.deepEqual(problems(sql), [], sql);
  assert.deepEqual(problems('SELECT a FROM demo_source WHERE ds = {input.ds} LIMIT 5', RULES, { template: true }), []);
});

test('查詢檢查：多語句、寫入語句、註解、越界的表、子查詢、分區和 LIMIT 不對的一律拒絕', () => {
  const bad = {
    多語句: `${GOOD}; DROP TABLE demo_source`,
    只有分號: `${GOOD};`,
    建表: `CREATE TABLE x AS ${GOOD}`,
    覆蓋: `INSERT OVERWRITE TABLE demo_source ${GOOD}`,
    CTE: `WITH t AS (${GOOD}) SELECT * FROM t LIMIT 1`,
    聯合: `SELECT a FROM demo_source WHERE ds = '20260101' UNION ALL SELECT a FROM other LIMIT 1`,
    別的表: "SELECT a FROM other_table WHERE ds = '20260101' LIMIT 1",
    別的專案: "SELECT a FROM prod.demo_source WHERE ds = '20260101' LIMIT 1",
    兩張表: "SELECT a FROM demo_source, other WHERE ds = '20260101' LIMIT 1",
    連接: "SELECT a FROM demo_source JOIN other ON 1 = 1 WHERE ds = '20260101' LIMIT 1",
    子查詢: "SELECT a FROM demo_source WHERE ds = '20260101' AND id IN (SELECT id FROM other) LIMIT 1",
    FROM子查詢: "SELECT a FROM (SELECT a FROM other) WHERE ds = '20260101' LIMIT 1",
    行註解: "SELECT a FROM demo_source WHERE ds = '20260101' -- x\n LIMIT 1",
    塊註解: "SELECT /*+ mapjoin(x) */ a FROM demo_source WHERE ds = '20260101' LIMIT 1",
    沒有分區: 'SELECT a FROM demo_source WHERE qty > 1 LIMIT 1',
    沒有WHERE: 'SELECT a FROM demo_source LIMIT 1',
    OR繞過分區: "SELECT a FROM demo_source WHERE ds = '20260101' OR 1 = 1 LIMIT 1",
    分區在OR括號裡: "SELECT a FROM demo_source WHERE (ds = '20260101' OR 1 = 1) LIMIT 1",
    分區被取反: "SELECT a FROM demo_source WHERE NOT ds = '20260101' LIMIT 1",
    分區範圍: "SELECT a FROM demo_source WHERE ds >= '20260101' LIMIT 1",
    分區格式: "SELECT a FROM demo_source WHERE ds = '2026' LIMIT 1",
    沒有LIMIT: "SELECT a FROM demo_source WHERE ds = '20260101'",
    LIMIT太大: "SELECT a FROM demo_source WHERE ds = '20260101' LIMIT 1001",
    LIMIT為零: "SELECT a FROM demo_source WHERE ds = '20260101' LIMIT 0",
    LIMIT偏移: "SELECT a FROM demo_source WHERE ds = '20260101' LIMIT 1, 10",
    LIMIT後還有: "SELECT a FROM demo_source WHERE ds = '20260101' LIMIT 10 OFFSET 5",
    沒批准的函數: "SELECT my_udf(a) FROM demo_source WHERE ds = '20260101' LIMIT 1",
    窗口函數: "SELECT SUM(a) OVER (ORDER BY b) FROM demo_source WHERE ds = '20260101' LIMIT 1",
    反引號: "SELECT a FROM `demo_source` WHERE ds = '20260101' LIMIT 1",
    雙引號: 'SELECT a FROM demo_source WHERE ds = "20260101" LIMIT 1',
    反斜線: "SELECT 'a\\' FROM demo_source WHERE ds = '20260101' LIMIT 1",
    雙單引號: "SELECT 'a''b' FROM demo_source WHERE ds = '20260101' LIMIT 1",
    零寬字元: "SELECT 'a\u200bb' FROM demo_source WHERE ds = '20260101' LIMIT 1",
    全形字: "SELECT a FROM demo_source WHERE ds = '20260101' LIMIT １",
    沒代入的參數: 'SELECT a FROM demo_source WHERE ds = {input.ds} LIMIT 1',
    括號不成對: "SELECT (a FROM demo_source WHERE ds = '20260101' LIMIT 1",
    空的: '   ',
    太長: `SELECT a FROM demo_source WHERE ds = '20260101' AND b = '${'x'.repeat(1000)}' LIMIT 1`
  };
  for (const [name, sql] of Object.entries(bad)) assert.ok(problems(sql).length > 0, `${name}：應該拒絕 ${sql.slice(0, 120)}`);
});

test('只讀 Action 的固定入參：認得出寫入語句，不誤傷一般文字和查詢', () => {
  for (const v of ['INSERT INTO t VALUES (1)', ' /* x */ insert overwrite table t select 1', '-- a\nCREATE TABLE t (a INT)', 'create or replace view v as select 1', 'DROP TABLE t', 'DELETE FROM t', 'UPDATE t SET a = 1', 'MERGE INTO t', 'SELECT 1; DROP TABLE t', ';TRUNCATE TABLE t']) assert.ok(looksLikeWriteSql(v), v);
  for (const v of ['SELECT * FROM t LIMIT 20', 'Update status of order', 'create', '生产', 'SHOW CREATE TABLE t', 'drop-off', 5, true, null]) assert.ok(!looksLikeWriteSql(v), String(v));
});

test('策略檔：格式、錨定、命名空間、未知欄位都嚴格檢查；有一處不對整份不用', () => {
  assert.equal(parsePolicy(JSON.stringify(demoPolicy('P-0001'))).entries.length, 1);
  const variants = {
    表名沒錨定: { target: { project: 'demo_project', tablePattern: 'demo_result_[0-9]{3}', lifecycleDays: 7 } },
    表名什麼都行: { target: { project: 'demo_project', tablePattern: '^.*$', lifecycleDays: 7 } },
    表名外層分支: { target: { project: 'demo_project', tablePattern: '^demo_result_1|.*$', lifecycleDays: 7 } },
    沒有生命週期: { target: { project: 'demo_project', tablePattern: '^demo_result_[0-9]{3}$' } },
    沒有來源表: { query: { sources: [], maxLength: 1000, maxRows: 1000 } },
    沒有交出生命週期: { inputs: { projectName: '{write.project}', targetTable: '{write.tableName}', query: '{write.sql}', lifecycle: 30 } },
    不認識的變量: { inputs: { projectName: '{write.project}', targetTable: '{write.tableName}', query: '{write.sql}', lifecycle: '{write.lifecycleDays}', x: '{input.x}' } },
    沒有逾時: { timeoutSec: undefined },
    不認識的欄位: { allowOverwrite: true }
  };
  for (const [name, patch] of Object.entries(variants)) assert.throws(() => parsePolicy(JSON.stringify(demoPolicy('P-0001', patch))), undefined, name);
  assert.throws(() => parsePolicy('version: 1\npolicies: [}'));
  assert.throws(() => parsePolicy(JSON.stringify({ ...demoPolicy('P-0001'), version: 2 })));
});

test('策略檔：沒設定、讀不到、格式不對、釘住的摘要不一致時，寫入一律拒絕；改了檔案不用重啟；讀到過的寫入場景不會被忘掉', async () => {
  const spec = { pipelineId: 'P-0001', sceneId: WRITE_SCENE, revision: 1, contentHash: `hash-${WRITE_SCENE}-v1` };
  const code = p => { try { p.require(spec); return 'ok'; } catch (err) { return err.code; } };
  assert.equal(code(new WritePolicy({ logger: quiet })), 'write_policy_unavailable');
  const file = path.join(await tmpDir(), 'policy.json');
  const p = new WritePolicy({ file, logger: quiet });
  assert.equal(code(p), 'write_policy_unavailable');
  const text = JSON.stringify(demoPolicy('P-0001'));
  await fs.writeFile(file, text);
  assert.equal(code(p), 'ok');
  assert.equal(code(new WritePolicy({ file, pin: sha256(text), logger: quiet })), 'ok');
  assert.equal(code(new WritePolicy({ file, pin: sha256(`${text} `), logger: quiet })), 'write_policy_unavailable');
  assert.ok(p.knows({ sceneId: 'demo-drop-table' }));
  assert.ok(p.knows({ sceneId: 'other', contentHash: spec.contentHash }), '按內容雜湊也認得');
  for (const [patch, want] of [[{ sceneId: 'x' }, 'write_scene_not_approved'], [{ pipelineId: 'P-0002' }, 'write_scene_not_approved'], [{ revision: 2 }, 'write_scene_changed'], [{ contentHash: 'x' }, 'write_scene_changed']]) assert.throws(() => p.require({ ...spec, ...patch }), { code: want });
  await fs.writeFile(file, '{');
  assert.equal(code(p), 'write_policy_unavailable');
  assert.ok(p.knows({ sceneId: WRITE_SCENE }));
});

test('摘要：空值不影響，內容變了就不同', () => {
  assert.equal(digestOf({ a: 1, b: null, c: [], d: {} }), digestOf({ a: 1 }));
  assert.notEqual(digestOf({ a: 1 }), digestOf({ a: '1' }));
});

test('返回結果：專案、表名、生命週期、受理標記逐項相等，實例 ID 非空', () => {
  const policy = { outputs: demoPolicy('P-0001').policies[0].outputs };
  const target = { project: 'demo_project', tableName: 'demo_result_001', lifecycleDays: 7 };
  const good = { projectName: 'demo_project', targetTable: 'demo_result_001', lifecycle: 7, accepted: true, instanceId: 'demo-instance-1' };
  assert.deepEqual(checkWriteOutput(policy, target, good), { ok: true, failures: [], instanceId: 'demo-instance-1' });
  assert.ok(checkWriteOutput(policy, target, { ...good, lifecycle: '7' }).ok);
  for (const patch of [{ projectName: 'prod' }, { targetTable: 'demo_result_002' }, { lifecycle: 30 }, { lifecycle: null }, { lifecycle: true }, { accepted: 'true' }, { accepted: false }, { instanceId: '' }, { instanceId: '  ' }, { instanceId: null }, { instanceId: {} }]) {
    const r = checkWriteOutput(policy, target, { ...good, ...patch });
    assert.ok(!r.ok && r.instanceId === null, JSON.stringify(patch));
  }
});

test('文檔裡的策略示例可以直接解析，沒有寫錯欄位', async () => {
  const md = await fs.readFile(new URL('../docs/api/action-write.md', import.meta.url), 'utf8');
  const { entries, writeScenes } = parsePolicy(/```yaml\n([\s\S]*?)```/.exec(md)[1]);
  assert.deepEqual([entries.map(e => e.id), writeScenes], [['demo-temp-table'], ['demo-drop-table']]);
  const { write } = JSON.parse(/```json\n([\s\S]*?)```/.exec(md)[1]);
  assert.deepEqual(checkWriteSelect(write.sql, entries[0].query, { template: true }).problems, []);
});
