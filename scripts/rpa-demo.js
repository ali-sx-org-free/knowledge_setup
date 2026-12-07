// 動力層審閱交互的演示環境：模擬 RPA（6 個場景）+ 知識庫服務 + 示例資料 + 22 個 RPA Action。
//   npm run demo:rpa      然後打開 http://127.0.0.1:8090 ，密碼 demo-pass
// 資料放在臨時目錄（DEMO_DIR 可指定），不碰正式的 DATA_DIR。場景與 Action 仿照實際的 DMS 查詢場景：
//  - DMS 數據庫-SQL 查詢：14 個按表登記的 Action 停在 v3，場景已發布 v6（新增入參與出參、期限變長）→ 可直接批量採用；
//  - DMS 數據庫-查詢表結構：2 個停在 v2，v5 把出參 createTableSql 改名為 createTable → 要先修改判定規則再採用；
//  - 另有 1 個還沒確認只讀的草稿、4 個沒有 Action 的場景。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createServer } from '../src/server.js';
import { seedInventory } from '../src/seed/inventory.js';
import { ADMIN_PRINCIPAL } from '../src/api/auth.js';

const PORT = Number(process.env.PORT || 8090);
const RPA_PORT = Number(process.env.RPA_PORT || PORT + 1);
const DIR = process.env.DEMO_DIR || path.join(os.tmpdir(), 'knowledge-rpa-demo');
const PASSWORD = process.env.ADMIN_PASSWORD || 'demo-pass';
await fs.rm(DIR, { recursive: true, force: true });

// ------------------------------------------------------------ 模擬 RPA 的 Agent API
const yaml = s => {
  const lines = [`id: ${s.id}`, `name: ${s.name}`, `description: ${JSON.stringify(s.description)}`];
  if (s.login) lines.push('login:', `  role: ${s.login}`);
  if (s.deadline) lines.push(`deadline: ${s.deadline}`);
  lines.push('inputs:', ...Object.entries(s.inputs).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`));
  lines.push('outputs:', ...Object.entries(s.outputs).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`));
  lines.push('verify:', ...Array.from({ length: s.verify || 1 }, () => [`  - output: ${Object.keys(s.outputs)[0]}`, '    nonEmpty: true']).flat(), 'steps: []');
  return `${lines.join('\n')}\n`;
};
function mockRpa(scenes) {
  const app = express();
  app.use(express.json());
  const err = (res, status, code, message) => res.status(status).json({ error: { code, message } });
  const r = express.Router();
  r.use((req, res, next) => (req.headers.authorization === 'Bearer demo-key' ? next() : err(res, 401, 'unauthorized', 'bad key')));
  r.get('/meta', (req, res) => res.json({ apiVersion: '1', serverVersion: 'demo', client: { id: 'kb', name: 'knowledge' }, scopes: ['scenes:read', 'runs:execute', 'runs:read'], pageContent: false, limits: { queuedRuns: 5 }, domains: ['dms-tech', 'scm', 'wms'], target: 'any' }));
  r.get('/workers', (req, res) => res.json({ workers: [{ id: 'w1', name: 'Worker 1', status: 'online' }] }));
  r.get('/roles', (req, res) => res.json({ roles: [{ id: 'dev4dms', name: 'dev4dms', status: 'logged_in' }, { id: 'scm-ops', name: 'scm-ops', status: 'needs_login' }] }));
  const meta = s => ({ id: s.id, name: s.name, category: s.category, domainId: s.domainId, description: s.description, publishedRevision: s.published, latestRevision: s.published, archived: false });
  r.get('/scenes', (req, res) => res.json({ scenes: scenes.map(meta) }));
  r.get('/scenes/:id', (req, res) => {
    const s = scenes.find(x => x.id === req.params.id);
    if (!s) return err(res, 404, 'scene_not_found', 'scene not found');
    res.json({ ...meta(s), revisions: Object.keys(s.revisions).map(n => ({ number: Number(n), contentHash: `hash-${s.id}-v${n}`, status: 'published' })) });
  });
  r.get('/scenes/:id/revisions/:n', (req, res) => {
    const s = scenes.find(x => x.id === req.params.id);
    const rev = s?.revisions[req.params.n];
    if (!rev) return err(res, 404, 'revision_not_found', 'revision not found');
    res.json({ sceneId: s.id, number: Number(req.params.n), contentHash: `hash-${s.id}-v${req.params.n}`, status: 'published', files: { 'scenario.yaml': yaml({ id: s.id, name: s.name, description: s.description, ...rev }) } });
  });
  app.use('/agent-api/v1', r);
  return app;
}

const env = { type: 'string', enum: ['生产', '预发'], default: '生产', description: '数据库环境' };
const dbType = { type: 'string', enum: ['物理库', '逻辑库'], default: '物理库', description: '库类型' };
const sqlV3 = { login: 'dev4dms', deadline: 120000, verify: 2, inputs: { databasePrefix: { type: 'string', description: '数据库前缀' }, environment: env, sql: { type: 'string', description: '单条只读 SQL' } }, outputs: { databaseName: { type: 'string', description: '实际查询的完整数据库名' }, environment: { type: 'string', description: '实际数据库环境标签' }, columns: { type: 'array', description: '按结果顺序排列的列名' }, rows: { type: 'array', description: '二维数据数组' }, rowCount: { type: 'integer', description: '本次实际返回条数' } } };
const sqlV6 = { ...sqlV3, deadline: 180000, verify: 3, inputs: { ...sqlV3.inputs, databaseType: dbType }, outputs: { databaseName: sqlV3.outputs.databaseName, instanceId: { type: 'string', description: '实际控制台标识（物理实例或逻辑库标识）' }, environment: sqlV3.outputs.environment, columns: sqlV3.outputs.columns, rows: { type: 'array', description: '二维数据数组，NULL为null，其余保留页面显示字符串，空结果为[]' }, rowCount: sqlV3.outputs.rowCount } };
const ddlV2 = { login: 'dev4dms', deadline: 120000, verify: 2, inputs: { databasePrefix: { type: 'string', description: '数据库前缀' }, environment: env, tableName: { type: 'string', pattern: '^[a-z0-9_]+$', description: '表名' } }, outputs: { databaseName: { type: 'string' }, environment: { type: 'string' }, tableName: { type: 'string' }, createTableSql: { type: 'string' } } };
const ddlV5 = { ...ddlV2, inputs: { ...ddlV2.inputs, databaseType: dbType }, outputs: { databaseName: { type: 'string' }, instanceId: { type: 'string' }, environment: { type: 'string' }, tableName: { type: 'string' }, createTable: { type: 'string', description: '建表 DDL 全文' } } };
const simple = (o = {}) => ({ login: 'dev4dms', deadline: 60000, verify: 1, inputs: { databasePrefix: { type: 'string' }, environment: env }, outputs: { databaseName: { type: 'string' }, environment: { type: 'string' } }, ...o });
const scenes = [
  { id: 'tech-dms-sql-query', name: 'DMS数据库-SQL查询', category: 'tech', domainId: 'dms-tech', published: 6, revisions: { 3: sqlV3, 4: sqlV3, 5: sqlV6, 6: sqlV6 }, description: '使用已登录的dev4dms角色，在Worker可访问的DMS上执行单条只读查询。可直接传入SQL文本或使用SQL文件，默认文件查询生产库的order_sku表。按数据库前缀、环境和库类型唯一匹配，核对数据库、实例、提交的SQL及0～200行结果，返回列名、行数据和行数。提交查询会产生DMS查询历史。' },
  { id: 'tech-dms-sql-show-create-table', name: 'DMS数据库-查询表结构', category: 'tech', domainId: 'dms-tech', published: 5, revisions: { 2: ddlV2, 3: ddlV2, 4: ddlV5, 5: ddlV5 }, description: '使用dev4dms登录DMS，仅在物理库按数据库前缀与环境唯一定位，逻辑库在打开 DMS 前拒绝，仅执行SHOW CREATE TABLE查询指定表的建表DDL。入参为databasePrefix、environment、databaseType和tableName；输出数据库、实例、环境、表名及createTable完整文本。不修改业务数据；提交查询可能产生DMS查询历史。Worker须可访问DMS且角色已登录。' },
  { id: 'tech-dms-list-databases', name: 'DMS数据库-列出数据库', category: 'tech', domainId: 'dms-tech', published: 2, revisions: { 2: simple() }, description: '列出 dev4dms 可见的数据库与实例，按前缀过滤。只读。' },
  { id: 'scm-replenish-order-query', name: '补货单-查询详情', category: 'scm', domainId: 'scm', published: 4, revisions: { 4: simple({ login: 'scm-ops', inputs: { orderNo: { type: 'string' } }, outputs: { orderNo: { type: 'string' }, status: { type: 'string' } } }) }, description: '在供应链后台按补货单号查询单据头和明细，返回状态与行数。只读。' },
  { id: 'scm-purchase-order-status', name: '采购单-查询状态', category: 'scm', domainId: 'scm', published: 1, revisions: { 1: simple({ login: 'scm-ops', inputs: { poNo: { type: 'string' } }, outputs: { poNo: { type: 'string' }, status: { type: 'string' } } }) }, description: '按采购单号查询状态。' },
  { id: 'wms-stock-snapshot', name: '库存快照-查询', category: 'wms', domainId: 'wms', published: 3, revisions: { 3: simple({ login: null, inputs: { warehouse: { type: 'string' } }, outputs: { warehouse: { type: 'string' }, total: { type: 'integer' } } }) }, description: '查询指定仓库的库存快照。' }
];
await new Promise(resolve => mockRpa(scenes).listen(RPA_PORT, '127.0.0.1', resolve));

// ------------------------------------------------------------ 知識庫：示例資料、RPA 管道與 Action
const srv = await createServer({ dataDir: DIR, env: { ...process.env, ADMIN_PASSWORD: PASSWORD, RPA_DEMO_TOKEN: 'demo-key' }, schedulers: false, logger: { log() {}, warn() {}, error: console.error } });
await seedInventory(srv.ctx, ADMIN_PRINCIPAL);
const S = srv.ctx.store;
const pipe = (await S.tx(ADMIN_PRINCIPAL, '[演示] RPA 管道', t => S.upsertPipeline(t, { name: 'RPA（生產）', type: 'rpa', baseUrl: `http://127.0.0.1:${RPA_PORT}`, headers: { Authorization: 'Bearer ${env:RPA_DEMO_TOKEN}' }, rpa: { maxConcurrent: 2, queueTimeoutSec: 300 }, description: '知識庫專用的 API 用戶端：scenes:read、runs:execute、runs:read' }, ADMIN_PRINCIPAL))).result;
const sqlLocator = { pattern: '^(?<databasePrefix>[^.\\s]+)\\.(?<table>[^.\\s]+)$', example: 'adb_wdk_scm_dpartner.replenish_order' };
const sqlAction = (name, table, revision, extra = {}) => ({
  name, kind: '校驗', pipelineId: pipe.id, objectKinds: ['數據表'], permission: 'contributor', enabled: true, review: { readOnly: true },
  description: `生產取樣：按 ${table} 表取 20 行，核對庫與表存在。`,
  rpa: { sceneId: 'tech-dms-sql-query', revision, contentHash: `hash-tech-dms-sql-query-v${revision}`, loginRole: 'dev4dms', inputs: { databasePrefix: '{locator.databasePrefix}', environment: '生产', sql: `SELECT * FROM ${table} WHERE gmt_create >= '2026-11-01' LIMIT 20` } },
  locator: sqlLocator, check: { mode: 'exists', expect: [{ output: 'databaseName', equals: '{locator.databasePrefix}' }, { output: 'environment', equals: '生产' }, { output: 'rowCount', nonEmpty: true }] },
  evidence: { keep: ['databaseName', 'environment', 'rowCount'], digest: ['rows'] }, schedule: 'manual', ...extra
});
const ddlAction = (name, revision) => ({
  name, kind: '校驗', pipelineId: pipe.id, objectKinds: ['數據表'], permission: 'contributor', enabled: true, review: { readOnly: true }, description: '查詢建表語句，確認表存在',
  rpa: { sceneId: 'tech-dms-sql-show-create-table', revision, contentHash: `hash-tech-dms-sql-show-create-table-v${revision}`, loginRole: 'dev4dms', inputs: { databasePrefix: '{locator.databasePrefix}', environment: '生产', tableName: '{locator.tableName}' } },
  locator: { pattern: '^(?<databasePrefix>[^.\\s]+)\\.(?<tableName>[^.\\s]+)$', example: 'adb_wdk_scm_dpartner.replenish_order' },
  check: { mode: 'exists', expect: [{ output: 'databaseName', equals: '{locator.databasePrefix}' }, { output: 'tableName', equals: '{locator.tableName}' }, { output: revision >= 4 ? 'createTable' : 'createTableSql', nonEmpty: true }] },
  evidence: { keep: ['databaseName', 'tableName'], digest: [revision >= 4 ? 'createTable' : 'createTableSql'] }, schedule: 'manual'
});
const tables = [['补货详情表', 'order_sku'], ['采购单表', 'spurchase_order'], ['采购订单详情表', 'spurchase_order_sku'], ['配货单表', 'allocate_order'], ['配货订单详情表', 'shard_allocate_order_sku'], ['调拨单表', 'transfer_order'], ['调拨单详情表', 'transfer_order_sku'], ['集分单任务记录', 'task_record', '（level=1）'], ['集分单任务记录', 'task_record', '（level=2）'], ['集分单 SKU 映射', 'sku_relation'], ['集分单目标单据', 'destination_order'], ['集分单目标单据明细', 'destination_order_sku'], ['集分单规则配置', 'rule'], ['集分单配置范围', 'rule_scope']];
await S.tx(ADMIN_PRINCIPAL, '[演示] RPA Action', t => {
  for (const [name, rev] of [['DMS数据库-查询表结构（生产）', 5], ['DMS数据库-查询表结构（预发）', 5], ['DMS数据库-查询表结构（补货域）', 5], ['DMS数据库-查询表结构（旧版）', 2], ['DMS数据库-查询表结构（采购域）', 2]]) S.upsertAction(t, ddlAction(name, rev), ADMIN_PRINCIPAL);
  for (const [label, table, level] of tables) S.upsertAction(t, sqlAction(`${label} ${table}${level ? ` · 生产取样${level}` : '：生产取样（2026年11月）'}`, table, 3), ADMIN_PRINCIPAL);
  S.upsertAction(t, sqlAction('DMS数据库-SQL查询', 'order_sku', 6), ADMIN_PRINCIPAL);
  S.upsertAction(t, sqlAction('DMS数据库-SQL查询（预发）', 'order_sku', 6), ADMIN_PRINCIPAL);
  S.upsertAction(t, sqlAction('库存快照 SQL 取样（草稿）', 'stock_snapshot', 6, { enabled: false, review: { readOnly: false } }), ADMIN_PRINCIPAL);
});
await srv.listen(PORT, '127.0.0.1');
console.log(`動力層演示環境已啟動：http://127.0.0.1:${PORT}（密碼 ${PASSWORD}）\n  RPA 管道 ${pipe.id} → 模擬 RPA http://127.0.0.1:${RPA_PORT}/agent-api/v1\n  資料目錄 ${DIR}（每次啟動重建）\n  按 Ctrl+C 結束`);
