// 模擬 RPA 的 Agent API（/agent-api/v1）：6 個仿照 DMS 查詢的場景，運行結果由 scripts/mock-dms.js 的極簡 SQL 引擎算出。
// 演示環境（scripts/rpa-demo.js）和取值測試（test/fetch-rpa.test.js）共用。
import express from 'express';
import { sceneOutput } from './mock-dms.js';

/** 場景的 scenario.yaml（只含知識庫讀的部分）。 */
export const scenarioYaml = s => {
  const lines = [`id: ${s.id}`, `name: ${s.name}`, `description: ${JSON.stringify(s.description)}`];
  if (s.login) lines.push('login:', `  role: ${s.login}`);
  if (s.deadline) lines.push(`deadline: ${s.deadline}`);
  lines.push('inputs:', ...Object.entries(s.inputs).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`));
  lines.push('outputs:', ...Object.entries(s.outputs).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`));
  lines.push('verify:', ...Array.from({ length: s.verify || 1 }, () => [`  - output: ${Object.keys(s.outputs)[0]}`, '    nonEmpty: true']).flat(), 'steps: []');
  return `${lines.join('\n')}\n`;
};
export function mockRpaApp(scenes = DEMO_SCENES, { token = 'demo-key', runMs = 6000 } = {}) {
  const state = { runMs, runs: new Map(), calls: [], patch: null, hold: false };
  const app = express();
  app.use(express.json());
  const err = (res, status, code, message) => res.status(status).json({ error: { code, message } });
  const r = express.Router();
  r.use((req, res, next) => {
    state.calls.push(`${req.method} ${req.path}`);
    return req.headers.authorization === `Bearer ${token}` ? next() : err(res, 401, 'unauthorized', 'bad key');
  });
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
    res.json({ sceneId: s.id, number: Number(req.params.n), contentHash: `hash-${s.id}-v${req.params.n}`, status: 'published', files: { 'scenario.yaml': scenarioYaml({ id: s.id, name: s.name, description: s.description, ...rev }) } });
  });
  // 運行：受理後排隊，約 30% 時開始執行，runMs 後結束；結果由模擬 DMS 算出（SQL 寫錯時運行失敗）。
  // state.hold 讓運行停在執行中；state.patch(output, run) 可以改寫出參（測試守衛不符）。
  const runs = state.runs;
  const keys = new Map();
  let seq = 0;
  const shown = run => { const { createdAt, ...rest } = run; return rest; };
  r.post('/scenes/:id/runs', (req, res) => {
    const s = scenes.find(x => x.id === req.params.id);
    if (!s) return err(res, 404, 'scene_not_found', 'scene not found');
    const body = req.body || {};
    if (body.idempotencyKey && keys.has(body.idempotencyKey)) return res.status(202).json(shown(runs.get(keys.get(body.idempotencyKey))));
    if (body.expectedRevision && body.expectedRevision !== s.published) return res.status(409).json({ error: { code: 'revision_mismatch', message: 'revision mismatch', revision: s.published, expected: body.expectedRevision } });
    const id = `run-${String(++seq).padStart(4, '0')}`;
    const run = { id, sceneId: s.id, revision: s.published, status: 'queued', stage: null, input: body.inputs || {}, output: null, error: null, scenarioHash: `hash-${s.id}-v${s.published}`, finished: false, workerId: null, finishedAt: null, createdAt: Date.now() };
    runs.set(id, run);
    if (body.idempotencyKey) keys.set(body.idempotencyKey, id);
    res.status(202).json(shown(run));
  });
  r.get('/runs/:id', (req, res) => {
    const run = runs.get(req.params.id);
    if (!run) return err(res, 404, 'run_not_found', 'run not found');
    const age = Date.now() - run.createdAt;
    if (!run.finished && age >= state.runMs * 0.3) Object.assign(run, { status: 'running', workerId: 'w1', stage: 'execute' });
    if (!run.finished && !state.hold && age >= state.runMs) {
      try {
        const own = scenes.find(x => x.id === run.sceneId)?.run; // 場景自帶運行函數時用它，否則按 SQL 場景算
        const output = own ? own(run.input, run.revision) : sceneOutput(run.sceneId, run.revision, run.input);
        Object.assign(run, { status: 'passed', output: state.patch ? state.patch(output, run) : output });
      } catch (e) { Object.assign(run, { status: 'failed', error: e.message }); }
      Object.assign(run, { finished: true, finishedAt: new Date().toISOString(), stage: null });
    }
    res.json(shown(run));
  });
  r.post('/runs/:id/cancel', (req, res) => {
    const run = runs.get(req.params.id);
    if (!run) return err(res, 404, 'run_not_found', 'run not found');
    Object.assign(run, { status: 'cancelled', finished: true });
    res.json(shown(run));
  });
  app.use('/agent-api/v1', r);
  return { app, state };
}

const env = { type: 'string', enum: ['生产', '预发'], default: '生产', description: '数据库环境' };
const dbType = { type: 'string', enum: ['物理库', '逻辑库'], default: '物理库', description: '库类型' };
const sqlV3 = { login: 'dev4dms', deadline: 120000, verify: 2, inputs: { databasePrefix: { type: 'string', description: '数据库前缀' }, environment: env, sql: { type: 'string', description: '单条只读 SQL' } }, outputs: { databaseName: { type: 'string', description: '实际查询的完整数据库名' }, environment: { type: 'string', description: '实际数据库环境标签' }, columns: { type: 'array', description: '按结果顺序排列的列名' }, rows: { type: 'array', description: '二维数据数组' }, rowCount: { type: 'integer', description: '本次实际返回条数' } } };
const sqlV6 = { ...sqlV3, deadline: 180000, verify: 3, inputs: { ...sqlV3.inputs, databaseType: dbType }, outputs: { databaseName: sqlV3.outputs.databaseName, instanceId: { type: 'string', description: '实际控制台标识（物理实例或逻辑库标识）' }, environment: sqlV3.outputs.environment, columns: sqlV3.outputs.columns, rows: { type: 'array', description: '二维数据数组，NULL为null，其余保留页面显示字符串，空结果为[]' }, rowCount: sqlV3.outputs.rowCount } };
const ddlV2 = { login: 'dev4dms', deadline: 120000, verify: 2, inputs: { databasePrefix: { type: 'string', description: '数据库前缀' }, environment: env, tableName: { type: 'string', pattern: '^[a-z0-9_]+$', description: '表名' } }, outputs: { databaseName: { type: 'string' }, environment: { type: 'string' }, tableName: { type: 'string' }, createTableSql: { type: 'string' } } };
const ddlV5 = { ...ddlV2, inputs: { ...ddlV2.inputs, databaseType: dbType }, outputs: { databaseName: { type: 'string' }, instanceId: { type: 'string' }, environment: { type: 'string' }, tableName: { type: 'string' }, createTable: { type: 'string', description: '建表 DDL 全文' } } };
const simple = (o = {}) => ({ login: 'dev4dms', deadline: 60000, verify: 1, inputs: { databasePrefix: { type: 'string' }, environment: env }, outputs: { databaseName: { type: 'string' }, environment: { type: 'string' } }, ...o });
/** 演示用的場景：SQL 查詢停在 v6（v3 → v5 加入參與出參）、表結構 v5（v4 把 createTableSql 改名為 createTable）。 */
export const DEMO_SCENES = [
  { id: 'tech-dms-sql-query', name: 'DMS数据库-SQL查询', category: 'tech', domainId: 'dms-tech', published: 6, revisions: { 3: sqlV3, 4: sqlV3, 5: sqlV6, 6: sqlV6 }, description: '使用已登录的dev4dms角色，在Worker可访问的DMS上执行单条只读查询。可直接传入SQL文本或使用SQL文件，默认文件查询生产库的order_sku表。按数据库前缀、环境和库类型唯一匹配，核对数据库、实例、提交的SQL及0～200行结果，返回列名、行数据和行数。提交查询会产生DMS查询历史。' },
  { id: 'tech-dms-sql-show-create-table', name: 'DMS数据库-查询表结构', category: 'tech', domainId: 'dms-tech', published: 5, revisions: { 2: ddlV2, 3: ddlV2, 4: ddlV5, 5: ddlV5 }, description: '使用dev4dms登录DMS，仅在物理库按数据库前缀与环境唯一定位，逻辑库在打开 DMS 前拒绝，仅执行SHOW CREATE TABLE查询指定表的建表DDL。入参为databasePrefix、environment、databaseType和tableName；输出数据库、实例、环境、表名及createTable完整文本。不修改业务数据；提交查询可能产生DMS查询历史。Worker须可访问DMS且角色已登录。' },
  { id: 'tech-dms-list-databases', name: 'DMS数据库-列出数据库', category: 'tech', domainId: 'dms-tech', published: 2, revisions: { 2: simple() }, description: '列出 dev4dms 可见的数据库与实例，按前缀过滤。只读。' },
  { id: 'scm-replenish-order-query', name: '补货单-查询详情', category: 'scm', domainId: 'scm', published: 4, revisions: { 4: simple({ login: 'scm-ops', inputs: { orderNo: { type: 'string' } }, outputs: { orderNo: { type: 'string' }, status: { type: 'string' } } }) }, description: '在供应链后台按补货单号查询单据头和明细，返回状态与行数。只读。' },
  { id: 'scm-purchase-order-status', name: '采购单-查询状态', category: 'scm', domainId: 'scm', published: 1, revisions: { 1: simple({ login: 'scm-ops', inputs: { poNo: { type: 'string' } }, outputs: { poNo: { type: 'string' }, status: { type: 'string' } } }) }, description: '按采购单号查询状态。' },
  { id: 'wms-stock-snapshot', name: '库存快照-查询', category: 'wms', domainId: 'wms', published: 3, revisions: { 3: simple({ login: null, inputs: { warehouse: { type: 'string' } }, outputs: { warehouse: { type: 'string' }, total: { type: 'integer' } } }) }, description: '查询指定仓库的库存快照。' }
];
