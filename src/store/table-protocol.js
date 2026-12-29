// SQL 表格協議（docs/design/fetch-actions.md §6.6）：分清「查無記錄」和「查詢失敗」。純函數，由執行服務調用。
// 遵守協議的場景：rowCount 是本次返回的行數（截斷前的 rows.length），零行時可以省略表頭（columns 為 []）。
// 場景契約只能寫出參的型別，寫不出這兩條語義，所以由負責人在 RPA 管道的 rpa.sqlTableScenes 登記場景 ID；
// 契約用來核對登記的場景真的有這三個出參。沒登記或核對不上時，判定和原來一樣。
import { templateRefs } from './rpa.js';
import { tk } from '../i18n/index.js';

const COUNT = 'rowCount';
const msg = (key, params = null) => ({ key, params });

/** 受理時：這個 Action 是不是管道登記過的 SQL 表格取值。返回放進執行快照的判定依據（還沒核對契約），不是就返回 null。 */
export function declaredTable(action, pipeline) {
  const { rpa, result } = action;
  if (action.kind !== '取值' || !rpa?.sqlInput || result?.shape !== 'table' || !result.table) return null;
  if (!pipeline?.rpa?.sqlTableScenes?.includes(rpa.sceneId)) return null;
  return { columns: result.table.columns, rows: result.table.rows, confirmed: false };
}

/** 派發前：用審閱版本的契約核對出參型別。missing 是對不上的入參、出參；有任何一個就不按協議判定。 */
export function confirmedTable(table, action, { contract, contentHash }) {
  const missing = [];
  if (contract?.inputs?.[action.rpa.sqlInput]?.type !== 'string') missing.push(action.rpa.sqlInput);
  for (const k of [table.columns, table.rows]) if (contract?.outputs?.[k]?.type !== 'array') missing.push(k);
  if (!['integer', 'number'].includes(contract?.outputs?.[COUNT]?.type)) missing.push(COUNT);
  if (contentHash !== action.rpa.contentHash) missing.push('contentHash');
  const { columns, rows } = table;
  return { columns, rows, confirmed: !missing.length, revision: action.rpa.revision, contentHash: contentHash || null, ...(missing.length ? { missing } : {}) };
}

/** 原始出參的結構問題（還沒轉型、補預設值、挑欄位和截斷）；沒有問題返回 null。說明只寫位置和數量，不帶結果內容。 */
export function tableProblem(output, table) {
  const count = output[COUNT];
  const columns = output[table.columns];
  const rows = output[table.rows];
  if (!Number.isSafeInteger(count) || count < 0) return msg(tk('{output} 必須是非負整數'), { output: COUNT });
  for (const k of [table.columns, table.rows]) if (!Array.isArray(output[k])) return msg(tk('{output} 必須是陣列'), { output: k });
  const badName = columns.findIndex(c => typeof c !== 'string' || !c.trim());
  if (badName >= 0) return msg(tk('第 {n} 個列名不是有效的文字'), { n: badName + 1 });
  if (count !== rows.length) return msg(tk('rowCount 是 {count}，實際返回 {rows} 行'), { count, rows: rows.length });
  if (rows.length && !columns.length) return msg(tk('返回了 {rows} 行，但沒有表頭'), { rows: rows.length });
  const badRow = rows.findIndex(r => !Array.isArray(r) || r.length !== columns.length);
  if (badRow >= 0) return msg(tk('第 {n} 行的列數和表頭（{columns} 列）不一致'), { n: badRow + 1, columns: columns.length });
  return null;
}

/** 固定列名的規則：「columns.<序號> 等於 固定值」。值引用了客體或入參的是定位守衛，不算。 */
function isColumnName(rule, key) {
  const [head, at = '', ...rest] = rule.output.split('.');
  return !rule.nonEmpty && head === key && /^(0|[1-9]\d*)$/.test(at) && !rest.length && !templateRefs(rule.equals).length;
}

/** 這次判定要用的守衛：嚴格空集（零行、沒有表頭）沒有列名可比，去掉固定列名的規則，其餘照舊。返回新陣列，不改原規則。 */
export function expectFor(expect, output, table) {
  if (output[COUNT] !== 0 || output[table.rows].length || output[table.columns].length) return expect;
  return expect.filter(rule => !isColumnName(rule, table.columns));
}
