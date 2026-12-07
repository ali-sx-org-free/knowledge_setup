// 動力層的審閱交互：服務端的版本狀態、契約差異、映射檢查，以及後台 power.js 的純函數。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewState, contractDiff, actionDrift, adoptedAction } from '../src/services/rpa-review.js';
import { mergeStatus, countBuckets, filterRows, diffLines, locatorGroups, renderExample, typedValue, evidenceFor } from '../web/assets/power.js';

const contract = (o = {}) => ({ inputs: { databasePrefix: { type: 'string' }, environment: { type: 'string', enum: ['生產', '預發'], default: '生產' }, sql: { type: 'string' } }, outputs: { databaseName: { type: 'string' }, rowCount: { type: 'integer' } }, loginRole: 'dev4dms', deadlineMs: 120000, verifyCount: 2, script: false, secrets: [], ...o });
const action = (o = {}) => ({ id: 'ACT-1', rpa: { sceneId: 'sql', revision: 3, contentHash: 'h3', inputs: { databasePrefix: '{locator.databasePrefix}', environment: '生產', sql: 'SELECT 1' } }, review: { readOnly: true }, enabled: true, check: { expect: [{ output: 'databaseName', equals: '{locator.databasePrefix}' }, { output: 'rowCount', nonEmpty: true }] }, evidence: { keep: ['databaseName'], digest: ['rowCount'] }, ...o });

test('版本狀態：最新、待審閱、草稿、場景不可用、讀不到 RPA', () => {
  assert.equal(reviewState(action(), { publishedRevision: 3 }), 'current');
  assert.equal(reviewState(action(), { publishedRevision: 6 }), 'outdated');
  assert.equal(reviewState(action({ review: { readOnly: false } }), { publishedRevision: 3 }), 'draft');
  assert.equal(reviewState(action(), { publishedRevision: 6, archived: true }), 'archived');
  assert.equal(reviewState(action(), { publishedRevision: null }), 'unpublished');
  assert.equal(reviewState(action(), null), 'scene_missing');
  assert.equal(reviewState(action(), undefined), 'unknown');
  assert.equal(reviewState({ id: 'ACT-2' }, { publishedRevision: 1 }), 'none');
});

test('契約差異：入參、出參、登入角色、期限、獨立斷言；沒變時 same', () => {
  assert.equal(contractDiff(contract(), contract()).same, true);
  const d = contractDiff(contract(), contract({ inputs: { ...contract().inputs, databaseType: { type: 'string', default: '物理庫' }, environment: { type: 'string', enum: ['prod', 'pre'], default: 'prod' } }, outputs: { databaseName: { type: 'string' }, instanceId: { type: 'string' } }, deadlineMs: 180000, verifyCount: 3 }));
  assert.equal(d.same, false);
  assert.deepEqual(d.inputs.added.map(x => x.name), ['databaseType']);
  assert.deepEqual(d.inputs.changed.map(x => [x.name, x.changes.map(c => c.field)]), [['environment', ['enum', 'default']]]);
  assert.deepEqual([d.outputs.added.map(x => x.name), d.outputs.removed.map(x => x.name)], [['instanceId'], ['rowCount']]);
  assert.deepEqual([d.deadlineMs, d.verifyCount, d.loginRole], [{ before: 120000, after: 180000 }, { before: 2, after: 3 }, null]);
  const lines = diffLines(d);
  assert.deepEqual(lines.map(l => l.kind), ['add', 'change', 'add', 'remove', 'change', 'change']);
  assert.ok(lines[0].detail.includes('預設 物理庫'), lines[0].detail);
});

test('映射檢查：刪掉的入參、沒預設值的新入參、固定值不在可選值內、守衛用到的出參沒了', () => {
  assert.deepEqual(actionDrift(action(), contract(), 4), []);
  const next = contract({ inputs: { databasePrefix: { type: 'string' }, environment: { type: 'string', enum: ['prod', 'pre'] }, tableName: { type: 'string' } }, outputs: { databaseName: { type: 'string' } } });
  const problems = actionDrift(action(), next, 4);
  assert.deepEqual(problems.map(p => [p.level, p.code, p.name]), [['error', 'fixed_enum', 'environment'], ['error', 'input_removed', 'sql'], ['error', 'input_unmapped', 'tableName'], ['error', 'guard_output_removed', 'rowCount']]);
  assert.ok(!problems.some(p => p.code === 'evidence_output_removed'), '守衛已報的出參不重複報證據');
  const evOnly = actionDrift(action({ evidence: { keep: ['databaseName', 'gone'] } }), contract(), 4);
  assert.deepEqual(evOnly.map(p => [p.level, p.code]), [['warn', 'evidence_output_removed']]);
});

test('採用：鎖到新版本、記下只讀確認；草稿一併啟用，停用的保持停用', () => {
  const g = { to: 6, contentHash: 'h6', contract: contract({ loginRole: 'dev4dms' }) };
  const a = adoptedAction(action(), g);
  assert.deepEqual([a.rpa.revision, a.rpa.contentHash, a.review.readOnly, a.enabled], [6, 'h6', true, true]);
  assert.equal(adoptedAction(action({ review: { readOnly: false }, enabled: false }), g).enabled, true);
  assert.equal(adoptedAction(action({ enabled: false }), g).enabled, false);
});

test('後台：狀態合併、按狀態計數與篩選', () => {
  const list = [action({ id: 'A' }), action({ id: 'B' }), action({ id: 'C', review: { readOnly: false } }), { id: 'H', name: 'http', pipelineId: 'P-1' }];
  assert.deepEqual(mergeStatus(list, null).map(r => r.state), ['checking', 'checking', 'draft', 'none'], '讀到 RPA 之前');
  const rows = mergeStatus(list, [{ id: 'A', state: 'current', publishedRevision: 3 }, { id: 'B', state: 'outdated', publishedRevision: 6, sceneName: 'SQL 查詢' }, { id: 'C', state: 'draft' }]);
  const n = countBuckets(rows);
  assert.deepEqual([n.all, n.review, n.current, n.other, n.outdated, n.draft], [4, 2, 1, 1, 1, 1]);
  assert.deepEqual(filterRows(rows, { bucket: 'review' }).map(r => r.id), ['B', 'C']);
  assert.deepEqual(filterRows(rows, { q: 'sql 查' }).map(r => r.id), ['B'], '按場景名稱搜索');
});

test('後台編輯器：定位拆分、示例代入、型別轉換、證據欄位', () => {
  const pattern = '^(?<db>[^.]+)\\.(?<table>[^.]+)$';
  assert.deepEqual(locatorGroups(pattern, 'adb_x.order_sku').groups, { db: 'adb_x', table: 'order_sku' });
  assert.ok(locatorGroups(pattern, 'nodot').error);
  assert.ok(locatorGroups('(?<a', 'x').error);
  assert.equal(renderExample('SELECT * FROM {locator.table}', { table: 'order_sku' }, 'adb_x.order_sku'), 'SELECT * FROM order_sku');
  assert.equal(renderExample('{object.locator}', {}, 'adb_x.order_sku'), 'adb_x.order_sku');
  assert.equal(typedValue('20', { type: 'integer' }), 20);
  assert.equal(typedValue('true', { type: 'boolean' }), true);
  assert.equal(typedValue('{locator.n}', { type: 'integer' }), '{locator.n}');
  assert.equal(typedValue('20', { type: 'string' }), '20');
  const outputs = { databaseName: {}, createTable: {}, rows: {} };
  assert.deepEqual(evidenceFor([{ output: 'databaseName', equals: 'x' }, { output: 'createTable', nonEmpty: true }], outputs), { keep: ['databaseName'], digest: ['createTable'] });
  assert.deepEqual(evidenceFor([{ output: 'createTable', nonEmpty: true }], outputs, { keep: ['databaseName', 'gone'], digest: ['createTableSql'] }), { keep: ['databaseName'], digest: ['createTable'] }, '保留仍存在的原有設定，去掉新版本沒有的出參');
});
