// 模擬「建臨時表」的 RPA（Agent API /agent-api/v1）：只在記憶體裡記表名，不連任何真實服務。資料全部虛構。
// 受控寫入的測試（test/write-actions.test.js、test/write-ui.test.js）和演示（scripts/write-demo.js）共用。
import express from 'express';

export const WRITE_SCENE = 'demo-create-temp-table';
export const RENAMED_SCENE = 'demo-table-overview'; // 同一個場景換了 ID 和說明重新發布，契約一樣
export const READ_SCENE = 'demo-read-table';
export const STATUS_SCENE = 'demo-instance-status';
export const TEMPLATE_SQL = "SELECT sku_id, SUM(qty) FROM demo_source WHERE ds = {input.ds} GROUP BY sku_id LIMIT 100";

const yaml = o => JSON.stringify(o); // JSON 就是合法的 YAML
const writeContract = (id, name) => ({
  id, name, description: '示例：用一條查詢建一張新的臨時表。表已存在時失敗，不覆蓋。', deadline: 60000,
  inputs: { projectName: { type: 'string' }, targetTable: { type: 'string', pattern: '^[a-z][a-z0-9_]+$' }, lifecycle: { type: 'integer' }, query: { type: 'string' } },
  outputs: { projectName: { type: 'string' }, targetTable: { type: 'string' }, lifecycle: { type: 'integer' }, accepted: { type: 'boolean' }, instanceId: { type: 'string' } },
  verify: [{ output: 'instanceId', nonEmpty: true }], steps: []
});

/** 示例策略（虛構值，不能當作生產預設）：批准 WRITE_SCENE v1，由 pipelineId 這條管道執行。 */
export const demoPolicy = (pipelineId, patch = {}) => ({
  version: 1,
  writeScenes: ['demo-drop-table'],
  policies: [{
    id: 'demo-temp-table', name: '示例：建臨時結果表', pipelineId, sceneId: WRITE_SCENE, revision: 1, contentHash: `hash-${WRITE_SCENE}-v1`,
    inputs: { projectName: '{write.project}', targetTable: '{write.tableName}', lifecycle: '{write.lifecycleDays}', query: '{write.sql}' },
    outputs: { project: 'projectName', tableName: 'targetTable', lifecycleDays: 'lifecycle', instanceId: 'instanceId', accepted: { output: 'accepted', equals: true } },
    target: { project: 'demo_project', tablePattern: '^demo_result_[0-9]{3}$', lifecycleDays: 7 },
    query: { sources: [{ table: 'demo_source', partition: 'ds', partitionPattern: '^20[0-9]{6}$' }], maxLength: 1000, maxRows: 1000 },
    timeoutSec: 60,
    ...patch
  }]
});

export function mockWriteRpa({ token = 'test-key', runMs = 0 } = {}) {
  const m = {
    runMs,
    scenes: null, runs: null, keys: null, tables: null, posts: 0, calls: null,
    onPost: null,   // async (body) => 'drop' 建了運行但斷線 | 'lost' 還沒收到就斷線 | { status, code } 明確拒收 | undefined 正常
    onScene: null,  // async () => {}  讀場景時先跑（測試在派發途中收回權限）
    output: null    // (output) => output 改寫返回的出參
  };
  m.reset = () => {
    const rev = (contract, n = 1) => ({ published: n, archived: false, hashes: { [n]: `hash-${contract.id}-v${n}` }, contracts: { [n]: contract }, name: contract.name, description: contract.description });
    m.scenes = {
      [WRITE_SCENE]: rev(writeContract(WRITE_SCENE, '示例-建臨時結果表')),
      [RENAMED_SCENE]: rev(writeContract(RENAMED_SCENE, '示例-結果表概覽')),
      'demo-drop-table': rev({ id: 'demo-drop-table', name: '示例-刪表', description: '示例：沒有獲批准的寫入場景', inputs: { t: { type: 'string', default: 'x' } }, outputs: { t: { type: 'string' } }, verify: [], steps: [] }),
      [READ_SCENE]: rev({ id: READ_SCENE, name: '示例-看表', description: '示例：只讀', inputs: { tableName: { type: 'string' } }, outputs: { tableName: { type: 'string' }, rows: { type: 'integer' } }, verify: [{ output: 'rows' }], steps: [] }),
      [STATUS_SCENE]: rev({ id: STATUS_SCENE, name: '示例-查任務實例', description: '示例：按實例 ID 查最終狀態，只讀', inputs: { instanceId: { type: 'string' } }, outputs: { instanceId: { type: 'string' }, status: { type: 'string' } }, verify: [{ output: 'status' }], steps: [] })
    };
    Object.assign(m, { runs: new Map(), keys: new Map(), tables: new Map(), posts: 0, calls: [], onPost: null, onScene: null, output: null });
  };
  m.reset();
  const app = express();
  app.use(express.json());
  const r = express.Router();
  const err = (res, status, code, extra = {}) => res.status(status).json({ error: { code, message: code, ...extra } });
  r.use((req, res, next) => {
    m.calls.push(`${req.method} ${req.path}`);
    if (req.headers.authorization !== `Bearer ${token}`) return err(res, 401, 'unauthorized', { message: `bad key ${req.headers.authorization}` });
    next();
  });
  const meta = (id, s) => ({ id, name: s.name, category: 'demo', domainId: 'demo', description: s.description, publishedRevision: s.published, latestRevision: s.published, archived: s.archived });
  r.get('/meta', (req, res) => res.json({ apiVersion: '1', serverVersion: 'mock', client: { id: 'kb', name: 'knowledge' }, scopes: ['scenes:read', 'runs:execute', 'runs:read'], target: 'any' }));
  r.get('/workers', (req, res) => res.json({ workers: [{ id: 'w1', status: 'online' }] }));
  r.get('/roles', (req, res) => res.json({ roles: [] }));
  r.get('/scenes', (req, res) => res.json({ scenes: Object.entries(m.scenes).map(([id, s]) => meta(id, s)) }));
  r.get('/scenes/:id', async (req, res) => {
    await m.onScene?.(req.params.id);
    const s = m.scenes[req.params.id];
    return s ? res.json(meta(req.params.id, s)) : err(res, 404, 'scene_not_found');
  });
  r.get('/scenes/:id/revisions/:n', (req, res) => {
    const s = m.scenes[req.params.id];
    const c = s?.contracts[req.params.n];
    return c ? res.json({ sceneId: req.params.id, number: Number(req.params.n), contentHash: s.hashes[req.params.n], status: 'published', files: { 'scenario.yaml': yaml(c) } }) : err(res, 404, 'revision_not_found');
  });
  /** 運行完成時的結果；建表場景在這時建表，表已存在就失敗。 */
  const settle = run => {
    if (run.finished || Date.now() - run.createdAt < m.runMs) return run;
    const i = run.inputs;
    let output;
    if ([WRITE_SCENE, RENAMED_SCENE].includes(run.sceneId)) {
      const key = `${i.projectName}.${i.targetTable}`;
      if (m.tables.has(key)) return Object.assign(run, { status: 'failed', finished: true, error: `table ${key} already exists` });
      const instanceId = `demo-instance-${String(m.tables.size + 1).padStart(4, '0')}`;
      m.tables.set(key, { sql: i.query, lifecycle: i.lifecycle, instanceId });
      output = { projectName: i.projectName, targetTable: i.targetTable, lifecycle: i.lifecycle, accepted: true, instanceId };
    } else if (run.sceneId === STATUS_SCENE) output = { instanceId: i.instanceId, status: [...m.tables.values()].some(t => t.instanceId === i.instanceId) ? 'SUCCESS' : 'UNKNOWN' };
    else output = { ...i, rows: 3 };
    return Object.assign(run, { status: 'passed', finished: true, finishedAt: new Date().toISOString(), output: m.output ? m.output(output, run) : output });
  };
  const shown = run => { const { createdAt, ...rest } = run; return rest; };
  r.post('/scenes/:id/runs', async (req, res) => {
    m.posts += 1;
    const s = m.scenes[req.params.id];
    if (!s) return err(res, 404, 'scene_not_found');
    const act = await m.onPost?.(req.body, req.params.id);
    if (act === 'lost') return req.socket.destroy();
    if (act?.status) return err(res, act.status, act.code || 'error');
    if (req.body.expectedRevision && req.body.expectedRevision !== s.published) return err(res, 409, 'revision_mismatch', { revision: s.published });
    let id = m.keys.get(req.body.idempotencyKey);
    if (!id) {
      id = `run-${String(m.runs.size + 1).padStart(4, '0')}`;
      m.keys.set(req.body.idempotencyKey, id);
      m.runs.set(id, { id, sceneId: req.params.id, revision: s.published, scenarioHash: s.hashes[s.published], status: 'queued', stage: null, inputs: req.body.inputs, output: null, error: null, finished: false, workerId: 'w1', createdAt: Date.now() });
    }
    const run = settle(m.runs.get(id));
    if (act === 'drop') return req.socket.destroy();
    res.status(202).json(shown(run));
  });
  r.get('/runs/:id', (req, res) => {
    const run = m.runs.get(req.params.id);
    return run ? res.json(shown(settle(run))) : err(res, 404, 'run_not_found');
  });
  r.post('/runs/:id/cancel', (req, res) => {
    const run = m.runs.get(req.params.id);
    if (!run) return err(res, 404, 'run_not_found');
    res.json(shown(Object.assign(run, { status: 'cancelled', finished: true })));
  });
  app.use('/agent-api/v1', r);
  return { app, m };
}
