// 動力層演示資料：RPA 管道、21 個校驗 Action（表結構、SQL 取樣、草稿）、兩個 SQL 取值 Action 與主體「補貨單」。
// 先載入庫存示例（seedInventory，取值 Action 的倉庫查表要用附件《倉庫代碼對照表》），再調用 seedRpaDemo。
// 演示環境（scripts/rpa-demo.js）和取值測試（test/fetch-rpa.test.js）共用。
import { ADMIN_PRINCIPAL } from '../src/api/auth.js';

/**
 * 寫入演示資料。baseUrl 是模擬 RPA 的地址，管道的金鑰讀環境變量 RPA_DEMO_TOKEN。
 * 返回 { pipe, head, lines, roHead, roLines, subject }：管道、兩個取值 Action、兩個數據表客體和主體的 ID。
 */
export async function seedRpaDemo(ctx, { baseUrl, poll = { pollIntervalMs: 1500, maxPollIntervalMs: 3000 } }) {
  const S = ctx.store;
  const pipe = (await S.tx(ADMIN_PRINCIPAL, '[演示] RPA 管道', t => S.upsertPipeline(t, { name: 'RPA（生產）', type: 'rpa', baseUrl, headers: { Authorization: 'Bearer ${env:RPA_DEMO_TOKEN}' }, rpa: { maxConcurrent: 2, queueTimeoutSec: 300, ...poll }, description: '知識庫專用的 API 用戶端：scenes:read、runs:execute、runs:read' }, ADMIN_PRINCIPAL))).result;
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
  // 取值（docs/design/fetch-actions.md）：兩個 SQL 取值 Action 掛在數據表客體上，客體綁到主體「補貨單」
  const codes = S.docs.files.findByName('庫存', '倉庫代碼對照表.csv');
  const sqlFetch = (name, sql, result, answers, description) => ({
    name, kind: '取值', pipelineId: pipe.id, objectKinds: ['數據表'], permission: 'consumer', enabled: true, review: { readOnly: true }, description,
    rpa: { sceneId: 'tech-dms-sql-query', revision: 6, contentHash: 'hash-tech-dms-sql-query-v6', loginRole: 'dev4dms', sqlInput: 'sql', inputs: { databasePrefix: '{locator.databasePrefix}', environment: '生产', databaseType: '物理库', sql } },
    locator: sqlLocator, check: { mode: 'exists', expect: [{ output: 'databaseName', equals: '{locator.databasePrefix}' }, { output: 'environment', equals: '生产' }] },
    inputs: [{ name: 'orderNo', label: '補貨單號', type: 'string', required: true, pattern: 'RO\\d{13}', example: 'RO2026121800012' }],
    result, answers, cacheSec: 60
  });
  const STATUS = { 10: '已創建', 20: '已下發', 30: '揀貨中', 40: '已完成' };
  const whLookup = codes ? { lookup: { file: codes.id, key: '倉庫代碼', show: '倉庫名稱' } } : {};
  const made = (await S.tx(ADMIN_PRINCIPAL, '[演示] 取值 Action：補貨單', t => {
    const head = S.upsertAction(t, sqlFetch('按補貨單號查狀態', 'SELECT order_no, warehouse_code, status, plan_qty, gmt_modified FROM replenish_order WHERE order_no = {input.orderNo} LIMIT 1',
      { shape: 'record', maxRows: 1, primary: 'status', fields: [{ name: 'status', label: '狀態', type: 'string', codes: STATUS }, { name: 'order_no', label: '補貨單號' }, { name: 'warehouse_code', label: '倉庫', ...whLookup }, { name: 'plan_qty', label: '計劃數量', type: 'integer', unit: '件' }, { name: 'gmt_modified', label: '最近更新', type: 'datetime', observedAt: true }] },
      { questions: ['補貨單 RO2026121800012 到哪一步了？', '補貨單現在是什麼狀態？'], keywords: ['補貨單', '狀態', '進度', '到哪'] }, '按補貨單號讀補貨單頭的狀態、倉庫和計劃數量（DMS 只讀查詢）'), ADMIN_PRINCIPAL);
    const lines = S.upsertAction(t, sqlFetch('按補貨單號查明細', 'SELECT order_no, sku_code, plan_qty, real_qty, status FROM order_sku WHERE order_no = {input.orderNo} LIMIT 50',
      { shape: 'table', maxRows: 50, fields: [{ name: 'sku_code', label: 'SKU' }, { name: 'plan_qty', label: '計劃', type: 'integer', unit: '件' }, { name: 'real_qty', label: '實際', type: 'integer', unit: '件' }, { name: 'status', label: '狀態', codes: STATUS }] },
      { questions: ['補貨單 RO2026121800012 有哪些 SKU？', '補貨單明細揀了多少？'], keywords: ['明細', '哪些 SKU', '揀了多少'] }, '按補貨單號讀明細：SKU、計劃與實際數量、行狀態'), ADMIN_PRINCIPAL);
    const roHead = S.createObject(t, { name: '數據表 replenish_order', category: '數字', kind: '數據表', locator: 'adb_wdk_scm_dpartner.replenish_order', actionIds: [head.id], description: '補貨單頭表' }, ADMIN_PRINCIPAL);
    const roLines = S.createObject(t, { name: '數據表 order_sku', category: '數字', kind: '數據表', locator: 'adb_wdk_scm_dpartner.order_sku', actionIds: [lines.id], description: '補貨單明細表' }, ADMIN_PRINCIPAL);
    const subject = S.createSubject(t, { name: '補貨單', type: '業務對象', domain: 'PLN', definition: '補貨申請審批後下發到倉庫執行的單據；單號格式 RO + 13 位數字', owner: '計劃補貨組' }, ADMIN_PRINCIPAL);
    S.createAssertion(t, subject.id, { type: '屬性', content: '補貨單狀態：10 已創建、20 已下發、30 揀貨中、40 已完成', evidence: { objectIds: [roHead.id], sourceRef: '演示：補貨單狀態碼' } }, ADMIN_PRINCIPAL);
    S.createBinding(t, subject.id, { objectId: roHead.id, note: '補貨單頭', level: 'L1' }, ADMIN_PRINCIPAL);
    S.createBinding(t, subject.id, { objectId: roLines.id, note: '補貨單明細', level: 'L1' }, ADMIN_PRINCIPAL);
    return { head: head.id, lines: lines.id, roHead: roHead.id, roLines: roLines.id, subject: subject.id };
  })).result;
  return { pipe: pipe.id, ...made };
}
