// 受控寫入的 SELECT 檢查（docs/api/action-write.md §4）。
// 白名單寫法：自己切詞，只認得 SELECT … FROM 一張批准的表 WHERE 分區 = 常量 … LIMIT n；認不出的字元和寫法一律拒絕，
// 不去猜「看起來無害」。取值用的 fetch-spec.checkSqlTemplate 面向只讀查詢，比這裡寬，寫入不能用它。
import { tr } from '../i18n/index.js';

/** 沒有另外設定時允許的函數：純計算，不讀別的表、不調用外部資源。 */
export const DEFAULT_FUNCTIONS = ['count', 'sum', 'avg', 'min', 'max', 'round', 'floor', 'ceil', 'abs', 'coalesce', 'nvl', 'if', 'concat', 'substr', 'length', 'lower', 'upper', 'trim', 'cast', 'to_char', 'to_date'];

/** 策略的 sqlPattern：整條 SQL 都要符合，自己有沒有寫 ^、$ 都一樣。寫法不合法時拋錯。 */
export function wholePattern(pattern) {
  let flags = 'u';
  try { new RegExp(pattern, flags); } catch { flags = ''; new RegExp(pattern, flags); } // u 模式不接受 \- 這類多餘的轉義
  return new RegExp(`^(?:${pattern})$`, flags);
}

const FORBIDDEN = new Set(['with', 'union', 'intersect', 'except', 'minus', 'join', 'lateral', 'view', 'transform', 'map', 'reduce', 'using', 'into', 'overwrite', 'insert', 'create', 'drop', 'alter', 'delete', 'update', 'merge', 'truncate', 'grant', 'revoke', 'set', 'load', 'unload', 'export', 'import', 'table', 'call', 'exec', 'execute', 'tablesample', 'values', 'qualify', 'pivot', 'unpivot', 'cluster', 'distribute', 'sort', 'window', 'over', 'partition', 'read', 'add', 'kill', 'replace', 'exists', 'offset', 'cache', 'explain']);
// 後面可以直接跟括號、但不是函數的關鍵字
const BEFORE_PAREN = new Set(['in', 'and', 'or', 'not', 'where', 'when', 'then', 'else', 'case', 'having', 'by', 'select', 'distinct', 'between', 'like', 'is']);
const CLAUSES = new Set(['group', 'having', 'order', 'limit']);
const TOKEN = /[ \t\r\n]+|(?<param>\{input\.[A-Za-z_]\w*\})|(?<str>'[^'\\]*')|(?<num>\d+(?:\.\d+)?)(?![A-Za-z0-9_])|(?<word>[A-Za-z_][A-Za-z0-9_]*)|(?<op><=|>=|<>|!=|[=<>(),.*+\-/%])/uy;
// 字串裡只能是看得見的字元：控制字元、零寬字元、雙向控制符都不行
const STRING_OK = /^[\x20-\x7e\u3000-\u303f\u3400-\u9fff\uff00-\uffef]*$/u;

function tokenize(sql) {
  const out = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < sql.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(sql);
    if (!m) return { tokens: out, bad: sql.slice(at, at + 12) };
    const g = m.groups;
    if (g.param) out.push({ type: 'param', value: g.param.slice(7, -1), at });
    else if (g.str !== undefined) out.push({ type: 'str', value: g.str.slice(1, -1), at });
    else if (g.num) out.push({ type: 'num', value: g.num, at });
    else if (g.word) out.push({ type: 'word', value: g.word.toLowerCase(), raw: g.word, at });
    else if (g.op) out.push({ type: 'op', value: g.op, at, end: TOKEN.lastIndex });
  }
  return { tokens: out, bad: null };
}

const isOp = (t, v) => t?.type === 'op' && t.value === v;
const isWord = (t, v) => t?.type === 'word' && t.value === v;

/** 把 WHERE 的頂層條件按 AND 拆開；括號和 CASE … END 裡面的不拆，BETWEEN x AND y 的 AND 不是分隔。 */
function conjuncts(tokens) {
  const out = [[]];
  let depth = 0;
  let between = false;
  let or = false;
  for (const t of tokens) {
    if (isOp(t, '(') || isWord(t, 'case')) depth++;
    if (isOp(t, ')') || isWord(t, 'end')) depth--;
    if (depth === 0 && isWord(t, 'between')) between = true;
    if (depth === 0 && isWord(t, 'and')) {
      if (!between) { out.push([]); continue; }
      between = false;
    }
    if (depth === 0 && (isWord(t, 'or') || isWord(t, 'xor'))) or = true;
    out[out.length - 1].push(t);
  }
  return { list: out, or };
}

/**
 * 檢查一條查詢是不是批准範圍內的單條 SELECT。
 *   rules     策略的 query：{ sources: [{ table, partition, partitionPattern }], maxLength, maxRows, functions }
 *   template  true 時 {input.x} 當作一個常量（發布前檢查模板；執行前要用代入後的 SQL 再完整檢查一次）
 * 返回 { problems, source, partitionValue, limit }；problems 為空才可以用。
 */
export function checkWriteSelect(sql, rules, { template = false } = {}) {
  const text = String(sql ?? '');
  const out = { problems: [], source: null, partitionValue: null, limit: null };
  const add = message => { if (!out.problems.includes(message)) out.problems.push(message); };
  if (!text.trim()) { add(tr('SQL 是空的')); return out; }
  if (text.length > rules.maxLength) { add(tr('SQL 有 {n} 個字元，超過上限 {max}', { n: text.length, max: rules.maxLength })); return out; }
  const { tokens, bad } = tokenize(text);
  if (bad !== null) { add(tr('SQL 有不允許的字元或寫法：「{text}」（不能有註解、分號、反引號、雙引號、反斜線）', { text: bad })); return out; }
  if (!template && tokens.some(t => t.type === 'param')) add(tr('SQL 還有沒代入的參數'));
  tokens.forEach((t, i) => {
    const next = tokens[i + 1];
    if (t.type === 'str' && !STRING_OK.test(t.value)) add(tr('SQL 的字串裡有看不見的字元或不允許的字元'));
    if (t.type === 'str' && next?.type === 'str') add(tr('SQL 的字串裡不能有單引號'));
    if (t.type === 'op' && next?.type === 'op' && t.end === next.at && ((t.value === '-' && next.value === '-') || (t.value === '/' && next.value === '*'))) add(tr('SQL 不能有註解'));
    if (t.type === 'word' && FORBIDDEN.has(t.value)) add(tr('SQL 不能用 {word}：只接受從一張批准的表查詢的單條 SELECT', { word: t.value.toUpperCase() }));
  });
  // 還有沒代入的參數時先不比對：執行前會用代入後的 SQL 再查一次
  if (rules.sqlPattern && !tokens.some(t => t.type === 'param') && !wholePattern(rules.sqlPattern).test(text.trim())) add(tr('SQL 不符合策略的 sqlPattern（整條都要符合）'));
  if (!isWord(tokens[0], 'select')) add(tr('SQL 必須以 SELECT 開頭'));
  if (tokens.filter(t => isWord(t, 'select')).length > 1) add(tr('SQL 只能有一個 SELECT，不能有子查詢'));
  let depth = 0;
  for (const t of tokens) {
    if (isOp(t, '(')) depth++;
    if (isOp(t, ')') && --depth < 0) break;
  }
  if (depth !== 0) add(tr('SQL 的括號不成對'));
  if (out.problems.length) return out;

  // FROM：恰好一個，後面是一張批准的表，不能有別名、逗號、子查詢
  const froms = tokens.flatMap((t, i) => (isWord(t, 'from') ? [i] : []));
  if (froms.length !== 1) { add(tr('SQL 要有而且只有一個 FROM')); return out; }
  const f = froms[0];
  let end = f + 1;
  let table = tokens[end]?.type === 'word' ? tokens[end].value : '';
  if (table && isOp(tokens[end + 1], '.') && tokens[end + 2]?.type === 'word') { table += `.${tokens[end + 2].value}`; end += 2; }
  const source = rules.sources.find(s => s.table.toLowerCase() === table);
  if (!source) { add(tr('來源表「{table}」不在批准的清單內（{list}）', { table: table || '—', list: rules.sources.map(s => s.table).join(tr('、')) })); return out; }
  if (!isWord(tokens[end + 1], 'where')) { add(tr('來源表後面必須直接是 WHERE：不接受別名、多張表，也不能不限分區')); return out; }
  tokens.forEach((t, i) => { if (isOp(t, '.') && !(i > f && i <= end)) add(tr('欄位不能帶表名或別名')); });

  // 函數白名單
  const allowed = new Set((rules.functions || DEFAULT_FUNCTIONS).map(x => x.toLowerCase()));
  tokens.forEach((t, i) => {
    if (t.type === 'word' && isOp(tokens[i + 1], '(') && !BEFORE_PAREN.has(t.value) && !allowed.has(t.value)) add(tr('SQL 用了沒有批准的函數 {name}', { name: t.raw }));
  });

  // LIMIT：只有一個，在最後，是 1 到上限的整數
  const limits = tokens.flatMap((t, i) => (isWord(t, 'limit') ? [i] : []));
  const n = tokens[tokens.length - 1];
  if (limits.length !== 1 || limits[0] !== tokens.length - 2 || n.type !== 'num' || !/^\d{1,9}$/.test(n.value)) add(tr('SQL 必須以 LIMIT n 結尾'));
  else if (Number(n.value) < 1 || Number(n.value) > rules.maxRows) add(tr('LIMIT 必須在 1 到 {max} 之間', { max: rules.maxRows }));
  else out.limit = Number(n.value);

  // WHERE：頂層用 AND 連接，其中一項是「分區 = 常量」
  let stop = end + 2;
  depth = 0;
  while (stop < tokens.length) {
    const t = tokens[stop];
    if (isOp(t, '(')) depth++;
    if (isOp(t, ')')) depth--;
    if (depth === 0 && t.type === 'word' && CLAUSES.has(t.value)) break;
    stop++;
  }
  const { list, or } = conjuncts(tokens.slice(end + 2, stop));
  if (or) add(tr('WHERE 的最外層不能用 OR：會繞過分區限制（可以把 OR 放進括號）'));
  const part = source.partition.toLowerCase();
  const hit = list.filter(c => c.length === 3 && isWord(c[0], part) && isOp(c[1], '=') && ['str', 'num', 'param'].includes(c[2].type));
  if (hit.length !== 1) add(tr('WHERE 要有而且只有一個「{partition} = 常量」來指定分區', { partition: source.partition }));
  else if (hit[0][2].type !== 'param') {
    const v = hit[0][2].value;
    if (!new RegExp(source.partitionPattern, 'u').test(v)) add(tr('分區 {partition} 的值「{value}」不符合 {pattern}', { partition: source.partition, value: v, pattern: source.partitionPattern }));
    else out.partitionValue = v;
  }
  if (!out.problems.length) out.source = source.table;
  return out;
}

/** 看起來是寫入語句：只讀 Action 的固定入參不能是這種內容（第二個詞也要對上，避免誤傷「Update status」之類的說明文字）。 */
const WRITE_SQL = /^(?:insert\s+(?:into|overwrite)|replace\s+into|create\s+(?:or\s+replace\s+)?(?:external\s+|temporary\s+)?(?:table|view|function|resource)|drop\s+(?:table|view|function|partition)|alter\s+table|delete\s+from|update\s+\S+\s+set|merge\s+into|truncate\s+table|load\s+(?:data|overwrite)|unload\s+from|grant\s+\S+\s+on|revoke\s+\S+\s+on)\b/i;
export function looksLikeWriteSql(value) {
  if (typeof value !== 'string') return false;
  const body = value.replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|;)+/, '');
  return WRITE_SQL.test(body) || /;\s*(?:insert|create|drop|alter|delete|update|merge|truncate)\s/i.test(value);
}
