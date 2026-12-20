// 模擬 DMS 的極簡 SQL 引擎：演示環境（scripts/rpa-demo.js）與取值測試共用。表結構和數據都是虛構的。
// 只支持取值需要的子集：SELECT 列 | * FROM 表 [WHERE 列 =|>=|<=|>|<|IN 字面量 [AND …]] [ORDER BY 列 [DESC]] LIMIT n。

const T = (columns, rows) => ({ columns, rows });

export const TABLES = {
  replenish_order: T(['order_no', 'warehouse_code', 'status', 'plan_qty', 'gmt_create', 'gmt_modified'], [
    ['RO2026121800012', 'SH01', 30, 120, '2026-12-18 09:12:00', '2026-12-20 10:05:00'],
    ['RO2026121800013', 'BJ01', 20, 80, '2026-12-18 10:40:00', '2026-12-19 16:22:00'],
    ['RO2026121900001', 'GZ01', 10, 45, '2026-12-19 08:03:00', '2026-12-19 08:03:00'],
    ['RO2026121700008', 'SH02', 40, 200, '2026-12-17 14:30:00', '2026-12-19 11:47:00']
  ]),
  order_sku: T(['order_no', 'sku_code', 'plan_qty', 'real_qty', 'status', 'gmt_create'], [
    ['RO2026121800012', 'SKU-10023', 40, 38, 30, '2026-12-18 09:12:00'],
    ['RO2026121800012', 'SKU-10024', 50, 50, 40, '2026-12-18 09:12:00'],
    ['RO2026121800012', 'SKU-10031', 30, 0, 20, '2026-12-18 09:12:00'],
    ['RO2026121800013', 'SKU-10023', 80, 0, 20, '2026-12-18 10:40:00'],
    ['RO2026121900001', 'SKU-20001', 45, 0, 10, '2026-12-19 08:03:00'],
    ['RO2026121700008', 'SKU-10023', 120, 120, 40, '2026-12-17 14:30:00'],
    ['RO2026121700008', 'SKU-10051', 80, 80, 40, '2026-12-17 14:30:00']
  ])
};

/** 建表語句：已知的表照實寫，其他的給一個通用的。 */
export function createTable(name) {
  const t = TABLES[name];
  const cols = t ? t.columns : ['id', 'gmt_create', 'gmt_modified'];
  const type = c => (/qty|status|^id$/.test(c) ? 'bigint' : /gmt_/.test(c) ? 'datetime' : 'varchar(64)');
  return `CREATE TABLE \`${name}\` (\n${cols.map(c => `  \`${c}\` ${type(c)} NOT NULL`).join(',\n')},\n  PRIMARY KEY (\`${cols[0]}\`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;
}

// 沒有登記數據的表：生成幾行示意數據，讓「生產取樣」這類校驗查得到東西
function synthetic(name) {
  return T(['id', 'biz_no', 'status', 'gmt_create'], [1, 2, 3].map(i => [i, `${name.toUpperCase().slice(0, 4)}${String(i).padStart(6, '0')}`, 10 * i, `2026-12-1${i} 09:00:00`]));
}

function literal(raw) {
  const s = raw.trim();
  if (/^'(?:[^']|'')*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'");
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (/^null$/i.test(s)) return null;
  throw new Error(`不支持的值：${s}`);
}

function splitList(s) {
  const out = [];
  let cur = '';
  let q = false;
  for (const ch of s) {
    if (ch === "'") q = !q;
    if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const cmp = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a ?? '').localeCompare(String(b ?? '')));

/** 執行一條只讀 SQL：返回 { columns, rows, rowCount }；不支持的語法拋錯（像真的 DMS 一樣報錯）。 */
export function runSql(sql) {
  const text = String(sql || '').trim().replace(/;\s*$/, '');
  const m = /^SELECT\s+([\s\S]+?)\s+FROM\s+([A-Za-z0-9_.`]+)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([A-Za-z0-9_]+)(?:\s+(ASC|DESC))?)?\s+LIMIT\s+(\d+)$/i.exec(text);
  if (!m) throw new Error('SQL 語法不支持（演示環境只支持 SELECT … FROM … [WHERE …] [ORDER BY …] LIMIT n）');
  const name = m[2].replace(/`/g, '').split('.').pop();
  const table = TABLES[name] || synthetic(name);
  let rows = table.rows.map(r => Object.fromEntries(table.columns.map((c, i) => [c, r[i]])));
  if (m[3]) {
    for (const cond of m[3].split(/\s+AND\s+/i)) {
      const c = /^`?([A-Za-z0-9_]+)`?\s*(=|>=|<=|<>|!=|>|<|\bIN\b)\s*([\s\S]+)$/i.exec(cond.trim());
      if (!c) throw new Error(`不支持的條件：${cond}`);
      const [, col, op, rawValue] = c;
      if (!table.columns.includes(col)) throw new Error(`Unknown column '${col}' in 'where clause'`);
      if (/^IN$/i.test(op)) {
        const list = splitList(rawValue.trim().replace(/^\(|\)$/g, '')).map(literal);
        rows = rows.filter(r => list.some(v => String(v) === String(r[col])));
      } else {
        const v = literal(rawValue);
        rows = rows.filter(r => {
          const d = cmp(r[col], v);
          return op === '=' ? String(r[col]) === String(v) : op === '>=' ? d >= 0 : op === '<=' ? d <= 0 : op === '>' ? d > 0 : op === '<' ? d < 0 : String(r[col]) !== String(v);
        });
      }
    }
  }
  if (m[4]) {
    if (!table.columns.includes(m[4])) throw new Error(`Unknown column '${m[4]}' in 'order clause'`);
    rows.sort((a, b) => cmp(a[m[4]], b[m[4]]) * (/DESC/i.test(m[5] || '') ? -1 : 1));
  }
  rows = rows.slice(0, Number(m[6]));
  const cols = m[1].trim() === '*' ? table.columns : m[1].split(',').map(x => x.trim().replace(/`/g, ''));
  for (const c of cols) if (!table.columns.includes(c)) throw new Error(`Unknown column '${c}' in 'field list'`);
  return { columns: cols, rows: rows.map(r => cols.map(c => (r[c] === null || r[c] === undefined ? null : String(r[c])))), rowCount: rows.length };
}

/** 模擬場景的運行結果：DMS SQL 查詢、查詢表結構、補貨單詳情；其他場景回顯入參。 */
export function sceneOutput(sceneId, revision, input = {}) {
  const base = { databaseName: input.databasePrefix, instanceId: 'rm-demo-001', environment: input.environment || '生产' };
  if (sceneId === 'tech-dms-sql-query') {
    const r = runSql(input.sql);
    return revision >= 5 ? { ...base, ...r } : { databaseName: base.databaseName, environment: base.environment, ...r };
  }
  if (sceneId === 'tech-dms-sql-show-create-table') {
    const ddl = createTable(input.tableName);
    return revision >= 4 ? { ...base, tableName: input.tableName, createTable: ddl } : { databaseName: base.databaseName, environment: base.environment, tableName: input.tableName, createTableSql: ddl };
  }
  if (sceneId === 'scm-replenish-order-query') {
    const row = TABLES.replenish_order.rows.find(r => r[0] === input.orderNo);
    return { databaseName: 'scm', environment: '生产', orderNo: input.orderNo, status: row ? String(row[2]) : null };
  }
  return { ...base, ...input };
}
