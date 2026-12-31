// 文檔裡的交互圖表（docs/design/interactive-charts.md）的純函數：找出 ```kb-chart 圍欄、解析和校驗配置、
// 把 CSV 匯總成「日期 × 三級分類」的索引、按選擇算出要顯示的數字、比例的寫法。
// 前後端共用（不依賴 DOM，也不翻譯）：文檔頁、編輯器預覽、服務端體檢 D15、壓縮包導出和測試用的是同一份。
// 問題以 { code, …參數 } 返回，problemText 給出說明的字典鍵，由調用方翻譯。
import { parseCsv } from './csv.js';

const tk = s => s;

export const CHART_LANG = 'kb-chart';
export const CHART_LIMITS = { chars: 20000, perDoc: 20, title: 60, label: 40, unit: 10, column: 200, code: 200, values: 100, types: 50, options: 500, problems: 20 };
/** 末級分類各有一種顏色的最多幾類；更多的在柱子裡合成「其餘」一段，清單裡仍逐項列出。 */
export const COLOR_SLOTS = 8;

const FENCE = /^(\s*)(```|~~~)/;
const QUOTED = /^\s*>[\s>]*(```|~~~)\s*kb-chart(?:\s|$)/;
const FILE_RE = /^FILE-[A-Za-z0-9]{1,30}$/;
const MONTH_RE = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;
const INTEGER = /^\d+$/;

// ---------------------------------------------------------------- 說明文字
/** 問題代碼 → 說明（字典鍵）。 */
const TEXT = {
  too_large: tk('配置超過 {max} 字'),
  json: tk('不是合法的 JSON'),
  shape: tk('配置要寫成一個 JSON 對象'),
  unknown_field: tk('不認識的欄位「{field}」'),
  schema_version: tk('不支持的配置版本：schemaVersion 目前只能是 1'),
  kind: tk('不支持的圖表類型：kind 目前只能是 daily-drilldown'),
  title: tk('title 要是 1 到 {max} 個字的文字'),
  attachment: tk('source.attachment 要寫附件編號，例如 FILE-0001'),
  month: tk('month 要寫成 YYYY-MM，例如 2032-04'),
  column: tk('{field} 要寫 CSV 的列名'),
  dimensions: tk('dimensions 要正好三個，按一級、二級、末級的順序'),
  dimension: tk('第 {n} 個分類要寫成對象，含 column'),
  column_reuse: tk('列「{column}」用了兩次：日期、三個分類和度量要用不同的列'),
  label: tk('{field} 要是 1 到 {max} 個字的文字'),
  values: tk('第 {n} 個分類的 values 要是最多 {max} 項的列表，每項寫 code 和 label'),
  value_code: tk('第 {n} 個分類的字典：code 要是文字（加引號，保留前導零），不能為空'),
  value_label: tk('第 {n} 個分類的字典：「{value}」的 label 要是 1 到 {max} 個字的文字'),
  value_dup: tk('第 {n} 個分類的字典：「{value}」重複'),
  measure: tk('measure 要寫成對象，含 column'),
  aggregate: tk('measure.aggregate 目前只能是 sum'),
  coverage: tk('coverage 要寫成 { "from": 日期, "to": 日期 }，都在 {month} 之內，from 不晚於 to'),
  default_day: tk('defaultSelection.day 要是 {month} 之內的日期（YYYY-MM-DD）'),
  default_path: tk('defaultSelection.path 要是最多兩個原碼的列表：一級、二級'),
  nested: tk('圖表的圍欄要頂格寫：不能縮排，也不能放在列表或引用段落裡'),
  too_many_charts: tk('一篇文檔最多 {max} 個圖表'),
  csv: tk('第 {line} 行開始的引號沒有閉合'),
  csv_empty: tk('CSV 是空的'),
  column_missing: tk('CSV 沒有列「{column}」；現有的列：{header}'),
  column_dup: tk('CSV 有兩列都叫「{column}」，不知道該用哪一列'),
  width: tk('第 {line} 行有 {got} 列，表頭是 {want} 列'),
  date: tk('第 {line} 行的日期「{value}」不合法：要寫成 2032-04-01 或 2032/4/1'),
  measure_empty: tk('第 {line} 行的「{column}」是空的'),
  measure_bad: tk('第 {line} 行的「{column}」是「{value}」：只能是非負整數，不帶千分位、小數和正負號'),
  overflow: tk('第 {line} 行加總後超出能準確表示的範圍'),
  outside_coverage: tk('第 {line} 行的日期 {day} 不在 coverage 寫明的範圍內'),
  too_many_types: tk('末級分類「{column}」這個月有 {got} 種，最多 {max} 種：是不是選錯了列'),
  too_many_options: tk('分類「{column}」這個月有 {got} 種，最多 {max} 種：是不是選錯了列'),
  month_empty: tk('{month} 沒有記錄'),
  default_missing: tk('預設選擇的「{value}」在 {month} 的數據裡沒有，會改用合計最多的一項'),
  unmapped: tk('末級分類有 {count} 個原碼沒有寫顯示名稱：{list}')
};
/** 只提醒、不阻止發布的問題。 */
const SOFT = new Set(['month_empty', 'default_missing', 'unmapped']);
export const isSoft = p => SOFT.has(p.code);
/** 問題 → { key, params }：key 是字典鍵，前端用 t()，服務端用 tr()。 */
export const problemText = p => ({ key: TEXT[p?.code] || TEXT.shape, params: p || {} });

// ---------------------------------------------------------------- 圍欄
/**
 * 正文裡的 ```kb-chart 圍欄：[{ text, line, end, nested }]，line、end 是開頭和結尾那一行（從 1 起算）。
 * 和 markdown.js 的圍欄規則一致；縮排的（多半在列表裡）和引用段落裡的標 nested，不當成圖表。
 */
export function findChartBlocks(md) {
  const src = String(md || '');
  if (!src.includes(CHART_LANG)) return [];
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const f = FENCE.exec(lines[i]);
    const q = f ? null : QUOTED.exec(lines[i]);
    if (q) {
      const start = i++;
      while (i < lines.length && /^\s*>/.test(lines[i]) && !lines[i].replace(/^[\s>]*/, '').startsWith(q[1])) i++;
      out.push({ text: lines.slice(start + 1, i).map(l => l.replace(/^\s*>\s?/, '')).join('\n'), line: start + 1, end: Math.min(i, lines.length - 1) + 1, nested: true });
      continue;
    }
    if (!f) continue;
    const lang = lines[i].trim().slice(3).trim().split(/\s+/)[0];
    const start = i;
    const buf = [];
    i++;
    while (i < lines.length && FENCE.exec(lines[i])?.[2] !== f[2]) buf.push(lines[i++]);
    if (lang === CHART_LANG) out.push({ text: buf.join('\n'), line: start + 1, end: Math.min(i, lines.length - 1) + 1, nested: f[1].length > 0 });
  }
  return out;
}

/** 圖表引用的附件：[{ id, line }]。配置其他地方有錯也算引用，草稿裡的附件才不會漏掉。 */
export function chartRefs(md) {
  const out = [];
  for (const b of findChartBlocks(md)) {
    if (b.nested || b.text.length > CHART_LIMITS.chars) continue;
    let id;
    try { id = JSON.parse(b.text)?.source?.attachment; } catch { continue; }
    if (typeof id === 'string' && FILE_RE.test(id)) out.push({ id, line: b.line });
  }
  return out;
}

/** 把每個圖表圍欄換成別的文字（fn 收到 block，返回字串）。搜索、問答、導出用。 */
export function replaceCharts(md, fn) {
  const blocks = findChartBlocks(md);
  if (!blocks.length) return String(md || '');
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  for (const b of [...blocks].reverse()) lines.splice(b.line - 1, b.end - b.line + 1, ...String(fn(b)).split('\n'));
  return lines.join('\n');
}

/** 給搜索、問答和按章節讀的智能體：圖表換成一行文字（標題、月份、分類、字典裡的名稱、讀哪個附件），不讓它們讀 JSON 配置。 */
export const chartsAsText = md => replaceCharts(md, b => {
  const r = parseChartConfig(b.text);
  if (!r.ok) return '[圖表]';
  const c = r.config;
  const dims = c.dimensions.map(d => d.label + (d.values.length ? `：${d.values.map(v => v.label).join('、')}` : ''));
  return `[圖表] ${[c.title, c.month, ...dims, `數據 [[${c.attachment}]]`].filter(Boolean).join('；')}`;
});

export const chartFence = config => `\`\`\`${CHART_LANG}\n${JSON.stringify(config, null, 2)}\n\`\`\``;

// ---------------------------------------------------------------- 日期
const pad = n => String(n).padStart(2, '0');
export const daysInMonth = month => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
export const monthDays = month => Array.from({ length: daysInMonth(month) }, (_, i) => `${month}-${pad(i + 1)}`);

/** 日期儲存格 → YYYY-MM-DD；接受 2032-04-01 和 Excel 另存後的 2032/4/1，其他寫法和不存在的日期返回 null。 */
export function parseDay(raw) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw) || /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(raw);
  if (!m) return null;
  const month = `${m[1]}-${pad(m[2])}`;
  return MONTH_RE.test(month) && Number(m[3]) >= 1 && Number(m[3]) <= daysInMonth(month) ? `${month}-${pad(m[3])}` : null;
}

const utc = day => new Date(`${day}T00:00:00Z`);
export const fmtMonth = (month, locale) => (locale === 'en' ? new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(utc(`${month}-01`)) : `${Number(month.slice(0, 4))} 年 ${Number(month.slice(5, 7))} 月`);
export const fmtDay = (day, locale) => (locale === 'en' ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(utc(day)) : `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8))} 日`);
/** 日期帶星期：4 月 1 日（週四）、Apr 1 (Thu)。 */
export const fmtDate = (day, locale) => (locale === 'en' ? `${fmtDay(day, locale)} (${fmtWeekday(day, locale)})` : `${fmtDay(day, locale)}（${fmtWeekday(day, locale)}）`);
export const fmtWeekday = (day, locale) => new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : locale, { weekday: 'short', timeZone: 'UTC' }).format(utc(day));

// ---------------------------------------------------------------- 配置
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const bad = (code, params = {}) => ({ ok: false, error: { code, ...params } });
const extra = (obj, allowed) => Object.keys(obj).find(k => !allowed.includes(k));
/** 去掉首尾空白後 1 到 max 個字的文字；不合格返回 null。 */
const textOf = (v, max) => { const s = typeof v === 'string' ? v.trim() : ''; return s && [...s].length <= max && !/[\u0000-\u001f]/.test(s) ? s : null; };
const isColumn = v => typeof v === 'string' && v !== '' && v.length <= CHART_LIMITS.column;

/**
 * 解析並校驗配置。返回 { ok: true, config } 或 { ok: false, error: { code, …參數 } }（只報第一個問題）。
 * config 是補齊後的：title、coverage、defaultDay 沒寫時為 null，label 沒寫時是列名，values 沒寫時是空列表。
 */
export function parseChartConfig(text) {
  const L = CHART_LIMITS;
  const raw = String(text ?? '');
  if (raw.length > L.chars) return bad('too_large', { max: L.chars });
  let data;
  try { data = JSON.parse(raw); } catch { return bad('json'); }
  if (!isObj(data)) return bad('shape');
  // 版本和類型先看：以後的新版本會有現在不認識的欄位，要報「版本不支持」，不是「欄位不認識」
  if (data.schemaVersion !== 1) return bad('schema_version');
  if (data.kind !== 'daily-drilldown') return bad('kind');
  let odd = extra(data, ['schemaVersion', 'kind', 'title', 'source', 'month', 'dateColumn', 'dimensions', 'measure', 'coverage', 'defaultSelection']);
  if (odd) return bad('unknown_field', { field: odd });
  const title = data.title === undefined ? null : textOf(data.title, L.title);
  if (data.title !== undefined && !title) return bad('title', { max: L.title });
  if (!isObj(data.source) || typeof data.source.attachment !== 'string' || !FILE_RE.test(data.source.attachment)) return bad('attachment');
  if ((odd = extra(data.source, ['attachment']))) return bad('unknown_field', { field: `source.${odd}` });
  if (typeof data.month !== 'string' || !MONTH_RE.test(data.month)) return bad('month');
  const month = data.month;
  if (!isColumn(data.dateColumn)) return bad('column', { field: 'dateColumn' });

  if (!Array.isArray(data.dimensions) || data.dimensions.length !== 3) return bad('dimensions');
  const dimensions = [];
  for (let i = 0; i < 3; i++) {
    const d = data.dimensions[i];
    const n = i + 1;
    if (!isObj(d)) return bad('dimension', { n });
    if ((odd = extra(d, ['column', 'label', 'values']))) return bad('unknown_field', { field: `dimensions[${i}].${odd}` });
    if (!isColumn(d.column)) return bad('column', { field: `dimensions[${i}].column` });
    const label = d.label === undefined ? d.column : textOf(d.label, L.label);
    if (!label) return bad('label', { field: `dimensions[${i}].label`, max: L.label });
    const values = [];
    if (d.values !== undefined) {
      if (!Array.isArray(d.values) || d.values.length > L.values) return bad('values', { n, max: L.values });
      const codes = new Set();
      const labels = new Set();
      for (const v of d.values) {
        if (!isObj(v)) return bad('values', { n, max: L.values });
        if ((odd = extra(v, ['code', 'label']))) return bad('unknown_field', { field: `dimensions[${i}].values.${odd}` });
        if (typeof v.code !== 'string' || !v.code.trim() || v.code.length > L.code) return bad('value_code', { n });
        const lb = textOf(v.label, L.label);
        if (!lb) return bad('value_label', { n, value: v.code, max: L.label });
        // 名稱重複時讀者分不出是哪一個原碼，也不允許
        if (codes.has(v.code)) return bad('value_dup', { n, value: v.code });
        if (labels.has(lb)) return bad('value_dup', { n, value: lb });
        codes.add(v.code);
        labels.add(lb);
        values.push({ code: v.code, label: lb });
      }
    }
    dimensions.push({ column: d.column, label, values });
  }

  if (!isObj(data.measure)) return bad('measure');
  if ((odd = extra(data.measure, ['column', 'aggregate', 'unit']))) return bad('unknown_field', { field: `measure.${odd}` });
  if (!isColumn(data.measure.column)) return bad('column', { field: 'measure.column' });
  if (data.measure.aggregate !== undefined && data.measure.aggregate !== 'sum') return bad('aggregate');
  const unit = data.measure.unit === undefined ? null : textOf(data.measure.unit, L.unit);
  if (data.measure.unit !== undefined && !unit) return bad('label', { field: 'measure.unit', max: L.unit });
  const used = new Set();
  for (const c of [data.dateColumn, ...dimensions.map(d => d.column), data.measure.column]) {
    if (used.has(c)) return bad('column_reuse', { column: c });
    used.add(c);
  }

  const inMonth = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && parseDay(v) !== null && v.startsWith(month);
  let coverage = null;
  if (data.coverage !== undefined) {
    const c = data.coverage;
    if (!isObj(c) || extra(c, ['from', 'to']) || !inMonth(c.from) || !inMonth(c.to) || c.from > c.to) return bad('coverage', { month });
    coverage = { from: c.from, to: c.to };
  }
  let defaultDay = null;
  let defaultPath = [];
  if (data.defaultSelection !== undefined) {
    const s = data.defaultSelection;
    if (!isObj(s)) return bad('default_path');
    if ((odd = extra(s, ['day', 'path']))) return bad('unknown_field', { field: `defaultSelection.${odd}` });
    if (s.day !== undefined && s.day !== null) {
      if (!inMonth(s.day)) return bad('default_day', { month });
      defaultDay = s.day;
    }
    if (s.path !== undefined) {
      if (!Array.isArray(s.path) || s.path.length > 2 || s.path.some(x => typeof x !== 'string' || x.length > L.code)) return bad('default_path');
      defaultPath = s.path.map(keyOf);
    }
  }
  return { ok: true, config: { title, attachment: data.source.attachment, month, dateColumn: data.dateColumn, dimensions, measure: { column: data.measure.column, unit }, coverage, defaultDay, defaultPath } };
}

// ---------------------------------------------------------------- 附件的哪一版
/**
 * 圖表讀附件的哪一版。ref 是文檔 refs 裡這個附件的資訊；atVersion 是文檔這一版發布時記下的附件版本（change.files）。
 *   草稿：這篇文檔發布時會用的那一版（從未發布的、在這篇文檔裡上傳的新版本讀待發布版本，其他讀當前版本）；
 *   已發布和歷史版本：發布時記下的版本，之後附件單獨發布了新版本也不變。
 * 返回 { version, pending, latest, recorded } 或 null（不存在或沒有權限）。recorded 為 false：沒有記下版本，只能用當前版本。
 */
export function chartSource(ref, { docId = null, draft = false, atVersion = null } = {}) {
  if (!ref || ref.state === 'missing') return null;
  const latest = ref.version ?? null;
  if (draft) {
    const own = ref.pendingVersion && (!latest || (ref.forDoc === docId && ref.state !== 'e1'));
    if (own) return { version: ref.pendingVersion, pending: true, latest, recorded: true };
    return latest ? { version: latest, pending: false, latest, recorded: true } : null;
  }
  const version = atVersion || latest;
  return version ? { version, pending: false, latest, recorded: !!atVersion } : null;
}

// ---------------------------------------------------------------- 匯總
/** 分類的鍵：原樣的文字；空的和只有空白的都是 ''，和字面值為「未填寫」的原碼不會混在一起。 */
const keyOf = raw => (String(raw).trim() === '' ? '' : String(raw));
const node = code => ({ code, total: 0, days: new Map(), children: new Map() });
const add = (n, day, v) => { n.total += v; n.days.set(day, (n.days.get(day) || 0) + v); };
const child = (n, code) => { let c = n.children.get(code); if (!c) n.children.set(code, (c = node(code))); return c; };
/** 整月合計多的在前，同量按原碼（逐字元比較，和語言環境無關）。 */
const byTotal = (a, b) => b.total - a.total || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
const short = s => { const c = [...String(s)]; return c.length > 40 ? `${c.slice(0, 40).join('')}…` : String(s); };

/**
 * 按配置檢查 CSV 並匯總。records 是 parseCsv 的結果（同一附件的多個圖表共用一次解析）。
 * 返回 { problems, problemCount, index }；有阻止發布的問題時 index 為 null。問題最多列 CHART_LIMITS.problems 條，problemCount 是總數。
 * 整個檔案的每一行都檢查，配置月份以外的行只計數（index.outside），不進統計。
 */
export function buildChart(parsed, config) {
  const problems = [];
  let hard = 0;
  let count = 0;
  const report = p => { count++; if (!isSoft(p)) hard++; if (problems.length < CHART_LIMITS.problems) problems.push(p); };
  const done = index => ({ problems, problemCount: count, index: hard ? null : index });
  if (parsed.error) { report({ code: 'csv', line: parsed.error.line }); return done(null); }
  const [head, ...rows] = parsed.records;
  if (!head) { report({ code: 'csv_empty' }); return done(null); }
  const header = head.cells;
  const col = name => {
    const at = header.indexOf(name);
    if (at < 0) report({ code: 'column_missing', column: name, header: header.slice(0, 20).map(short).join(', ') });
    else if (header.indexOf(name, at + 1) >= 0) report({ code: 'column_dup', column: name });
    return at;
  };
  const cDate = col(config.dateColumn);
  const cDims = config.dimensions.map(d => col(d.column));
  const cN = col(config.measure.column);
  if (hard) return done(null);

  const root = node(null);
  const byType = new Map();
  const provided = new Set();
  let outside = 0;
  let over = false;
  const inside = d => d.startsWith(config.month);
  for (const { cells, line } of rows) {
    if (cells.every(c => c.trim() === '')) continue; // 空行、Excel 留下的一串逗號
    if (cells.length !== header.length && (cells.length < header.length || cells.slice(header.length).some(c => c !== ''))) { report({ code: 'width', line, got: cells.length, want: header.length }); continue; }
    const day = parseDay(cells[cDate]);
    if (!day) report({ code: 'date', line, value: short(cells[cDate]) });
    const rawN = cells[cN];
    let n = null;
    if (rawN.trim() === '') report({ code: 'measure_empty', line, column: config.measure.column });
    else if (!INTEGER.test(rawN)) report({ code: 'measure_bad', line, column: config.measure.column, value: short(rawN) });
    else n = Number(rawN);
    if (!day || n === null) continue;
    if (!inside(day)) { outside++; continue; }
    if (config.coverage && (day < config.coverage.from || day > config.coverage.to)) { report({ code: 'outside_coverage', line, day }); continue; }
    if (over) continue;
    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(root.total + n)) { report({ code: 'overflow', line }); over = true; continue; }
    provided.add(day);
    const [k1, k2, k3] = cDims.map(c => keyOf(cells[c]));
    const l1 = child(root, k1);
    const l2 = child(l1, k2);
    add(root, day, n);
    add(l1, day, n);
    add(l2, day, n);
    add(child(l2, k3), day, n);
    let ty = byType.get(k3);
    if (!ty) byType.set(k3, (ty = { code: k3, total: 0 }));
    ty.total += n;
  }
  const L = CHART_LIMITS;
  if (byType.size > L.types) report({ code: 'too_many_types', column: config.dimensions[2].column, got: byType.size, max: L.types });
  if (root.children.size > L.options) report({ code: 'too_many_options', column: config.dimensions[0].column, got: root.children.size, max: L.options });
  const widest = Math.max(0, ...[...root.children.values()].map(x => x.children.size));
  if (widest > L.options) report({ code: 'too_many_options', column: config.dimensions[1].column, got: widest, max: L.options });
  if (hard) return done(null);

  if (!root.children.size) report({ code: 'month_empty', month: config.month });
  if (config.coverage) for (const d of monthDays(config.month)) if (d >= config.coverage.from && d <= config.coverage.to) provided.add(d);
  const days = monthDays(config.month);
  // 末級的順序和顏色按整張圖固定：先是字典的順序，再是沒有對照的原碼。換篩選條件不變
  const dict = new Map(config.dimensions[2].values.map(v => [v.code, v.label]));
  const rest = [...byType.values()].filter(x => !dict.has(x.code)).sort(byTotal);
  const types = [...dict.keys(), ...rest.map(x => x.code)].map((code, slot) => ({ ...describe(config, 2, code), slot }));
  const index = { config, root, days, provided, missing: days.filter(d => !provided.has(d)), outside, types };
  const unmapped = types.filter(x => x.unknown);
  if (unmapped.length) report({ code: 'unmapped', count: unmapped.length, list: unmapped.slice(0, 5).map(x => short(x.code)).join(', ') });
  if (root.children.size) {
    const [p1, p2] = config.defaultPath;
    if (p1 !== undefined && !root.children.has(p1)) report({ code: 'default_missing', value: short(p1), month: config.month });
    else if (p2 !== undefined && !root.children.get(p1).children.has(p2)) report({ code: 'default_missing', value: short(p2), month: config.month });
  }
  return done(index);
}

/** 直接從 CSV 文字匯總（測試和服務端用）。 */
export const chartFromText = (text, config) => buildChart(parseCsv(text), config);

/** 原碼 → { code, label, empty, unknown }：empty 是空值（名稱由介面翻譯），unknown 是有字典但沒寫到。 */
export function describe(config, level, code) {
  const values = config.dimensions[level].values;
  const hit = values.find(v => v.code === code);
  return { code, label: hit ? hit.label : code, empty: code === '', unknown: !hit && code !== '' && values.length > 0 };
}

/** 一級的選項，或某個一級下二級的選項：整月合計多的在前。 */
export const optionsOf = (index, k1) => [...((k1 === undefined ? index.root : index.root.children.get(k1))?.children.values() || [])].sort(byTotal).map(n => n.code);

/** 作者設的有效默認值：日期照配置，分類在數據裡沒有時改用第一項。 */
export function defaultSelection(index) {
  const [p1, p2] = index.config.defaultPath;
  const l1 = optionsOf(index);
  const k1 = l1.includes(p1) ? p1 : l1[0];
  const l2 = k1 === undefined ? [] : optionsOf(index, k1);
  return { day: index.config.defaultDay, path: k1 === undefined ? [] : [k1, k1 === p1 && l2.includes(p2) ? p2 : l2[0]] };
}
/** 換一級：重新選這個一級下的第一個二級，不沿用另一個一級下的同名分類。 */
export const pickFirst = (index, k1) => [k1, optionsOf(index, k1)[0]];

/**
 * 按選擇算出要顯示的數字。sel：{ day: 日期或 null（全月）, path: [一級, 二級] }。
 * 每個數字都帶分母（base 上一級、whole 同期全部）；比例由 percent 算，不在這裡舍入。
 * dayState：month 全月、ok、zero 當日總量為 0、missing 無數據。bars 的 state 另有 path_zero：當日有數據、這條路徑是 0。
 */
export function chartView(index, sel) {
  const { root, config } = index;
  const day = sel.day || null;
  const at = n => (n ? (day ? n.days.get(day) || 0 : n.total) : 0);
  const whole = at(root);
  const [k1, k2] = sel.path;
  const n1 = root.children.get(k1);
  const n2 = n1?.children.get(k2);
  const options1 = optionsOf(index).map(code => ({ ...describe(config, 0, code), n: at(root.children.get(code)), base: whole }));
  const options2 = n1 ? optionsOf(index, k1).map(code => ({ ...describe(config, 1, code), n: at(n1.children.get(code)), base: at(n1) })) : [];
  // 字典裡的類型一直列出；沒有對照的，只列這條路徑這個月出現過的
  const items = index.types.filter(x => (!x.unknown && !x.empty && config.dimensions[2].values.length) || n2?.children.has(x.code)).map(x => ({ ...x, n: at(n2?.children.get(x.code)), base: at(n2), whole }));
  const bars = index.days.map(d => {
    const dayTotal = root.days.get(d) || 0;
    const total = n2?.days.get(d) || 0;
    const state = !index.provided.has(d) ? 'missing' : !dayTotal ? 'zero' : !total ? 'path_zero' : 'ok';
    return { day: d, state, total, dayTotal, parts: items.map(x => n2?.children.get(x.code)?.days.get(d) || 0) };
  });
  return {
    day, path: sel.path, whole, monthTotal: root.total,
    dayState: !day ? 'month' : !index.provided.has(day) ? 'missing' : whole ? 'ok' : 'zero',
    l1: n1 ? { ...describe(config, 0, k1), n: at(n1), base: whole } : null,
    l2: n2 ? { ...describe(config, 1, k2), n: at(n2), base: at(n1), whole } : null,
    options1, options2, items, bars,
    activeDays: bars.filter(b => b.total > 0).length,
    groups: root.children.size,
    pairs: [...root.children.values()].reduce((n, x) => n + x.children.size, 0)
  };
}

/**
 * 比例的寫法：用整數算到 0.01%，四捨五入；分母是 0 時是「—」，分子是 0 時是「0%」。
 * 正值小於 0.01% 寫「<0.01%」；沒到 100% 但會舍入成 100.00% 的寫「>99.99%」，不讓讀者以為是全部。
 */
export function percent(n, d) {
  if (!d) return '—';
  if (!n) return '0%';
  const N = BigInt(n);
  const D = BigInt(d);
  if (N * 10000n < D) return '<0.01%';
  const h = (N * 20000n + D) / (2n * D);
  if (N < D && h >= 10000n) return '>99.99%';
  return `${h / 100n}.${pad(h % 100n)}%`;
}

/** 連續的日期合成一段：[[from, to], …]。 */
export function dayRanges(days) {
  const out = [];
  for (const d of days) {
    const last = out[out.length - 1];
    if (last && Number(d.slice(8)) === Number(last[1].slice(8)) + 1) last[1] = d;
    else out.push([d, d]);
  }
  return out;
}

// ---------------------------------------------------------------- 編輯器
/** 編輯器預填的列：第一個全是日期的列、最後一個全是非負整數的列，其餘按順序當三級分類。只是預填，作者看得到、改得了。 */
export function suggestColumns(records, sample = 500) {
  const header = records[0]?.cells || [];
  const rows = records.slice(1, sample + 1).filter(r => r.cells.some(c => c.trim() !== ''));
  const every = (j, ok) => rows.length > 0 && rows.every(r => ok(r.cells[j] ?? ''));
  const names = header.map((h, j) => ({ h, j })).filter(x => x.h !== '' && header.indexOf(x.h) === x.j);
  const date = names.find(x => every(x.j, c => parseDay(c) !== null));
  const measure = names.filter(x => x !== date && every(x.j, c => INTEGER.test(c))).pop();
  return { dateColumn: date?.h || '', measure: measure?.h || '', dimensions: names.filter(x => x !== date && x !== measure).slice(0, 3).map(x => x.h) };
}

/** 某一列裡的月份：[[YYYY-MM, 行數]]，新的在前。 */
export function monthsOf(records, column) {
  const j = (records[0]?.cells || []).indexOf(column);
  const out = new Map();
  if (j >= 0) for (const r of records.slice(1)) { const d = parseDay(r.cells[j] ?? ''); if (d) out.set(d.slice(0, 7), (out.get(d.slice(0, 7)) || 0) + 1); }
  return [...out].sort((a, b) => (a[0] < b[0] ? 1 : -1));
}
