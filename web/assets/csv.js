// CSV 解析：前後端共用（不依賴 DOM）。文檔庫的 CSV 附件、主體批量導入都用它。
//   detectDelimiter(text)            → ',' | ';' | '\t'（看第一條記錄，引號內的不算）
//   parseCsv(text, { delimiter })    → { delimiter, records: [{ cells, line }], error }（line 從 1 起算，是記錄開始的行）
//   analyzeCsv(text, { delimiter })  → 行列統計、列數不一致的行、像公式的儲存格、DDE 寫法
// 規則（RFC 4180，按 Excel 的寬鬆讀法）：欄位可以用雙引號包住，引號內的分隔符、換行原樣保留，"" 表示一個引號；
// 沒有用引號包住的欄位中間出現引號時照字面保留。記錄以 \n、\r\n 或 \r 分隔；開頭的 BOM 去掉。

export const CSV_DELIMITERS = [',', ';', '\t'];
export const stripBom = text => String(text ?? '').replace(/^﻿/, '');

/** 按第一條記錄判斷分隔符：有 Tab 時是 Tab（從 Excel 複製的表格），否則逗號、分號中出現多的（引號內的不算）；都沒有時為逗號。 */
export function detectDelimiter(text) {
  const s = stripBom(text);
  const count = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') i++;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === '\n' || ch === '\r') break;
    else if (ch in count) count[ch]++;
  }
  if (count['\t']) return '\t';
  return count[';'] > count[','] ? ';' : ',';
}

/**
 * 解析成記錄。maxRecords 超過時停止並設 truncated。
 * 引號不成對時返回 error：{ code: 'unbalanced_quote', line }（line 是沒有閉合的引號所在的行）。
 */
export function parseCsv(text, { delimiter, maxRecords = Infinity } = {}) {
  const src = stripBom(text);
  const sep = delimiter || detectDelimiter(src);
  const records = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let quoteLine = 0;
  let line = 1;
  let start = 1;
  let atCellStart = true;
  let truncated = false;
  const endRow = () => {
    row.push(cell);
    records.push({ cells: row, line: start });
    row = [];
    cell = '';
    atCellStart = true;
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else {
        if (ch === '\n' || (ch === '\r' && src[i + 1] !== '\n')) line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && atCellStart) { quoted = true; quoteLine = line; atCellStart = false; continue; }
    if (ch === sep) { row.push(cell); cell = ''; atCellStart = true; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      line++;
      endRow();
      start = line;
      if (records.length >= maxRecords) { truncated = i + 1 < src.length; break; }
      continue;
    }
    cell += ch;
    atCellStart = false;
  }
  if (quoted) return { delimiter: sep, records, error: { code: 'unbalanced_quote', line: quoteLine } };
  if (!truncated && (cell || row.length)) endRow();
  return { delimiter: sep, records, truncated };
}

const NUMBER = /^[+-]?(\d+([.,]\d+)*|\d*\.\d+)([eE][+-]?\d+)?%?$/;
const DDE = /(^|[=+\-@(*&,;\s])(cmd|msexcel|powershell|pwsh|mshta|rundll32|regsvr32|certutil|bitsadmin|wscript|cscript)(\.exe)?\s*\||\bDDE(AUTO)?\s*\(|\bHYPERLINK\s*\(\s*["']?(file|\\\\)/i;

/** 用 Excel 打開時可能被當成公式的儲存格：以 = + - @ 開頭，且不是數字或純粹的破折號。 */
export function isFormulaLike(cell) {
  const s = String(cell ?? '');
  if (!/^[=+\-@]/.test(s)) return false;
  if (s.length < 2 || NUMBER.test(s.trim()) || /^[-=+\s]+$/.test(s)) return false;
  return true;
}
/** DDE 等危險寫法（只看像公式的儲存格）。 */
export const isDangerousFormula = cell => isFormulaLike(cell) && DDE.test(String(cell));

/**
 * 統計：表頭、行數（不含表頭）、列數、各行列數不一致的地方、像公式的儲存格與 DDE。
 * 返回 { delimiter, header, rows, columns, records, inconsistent: [{ line, count }], formulas: [{ line, column }], dde: [{ line, column }], error }。
 * 只返回前 limit 處不一致或公式的位置，總數另計在 inconsistentCount、formulaCount。
 */
export function analyzeCsv(text, { delimiter, limit = 20 } = {}) {
  const parsed = parseCsv(text, { delimiter });
  const out = { delimiter: parsed.delimiter, header: [], rows: 0, columns: 0, records: parsed.records, inconsistent: [], inconsistentCount: 0, formulas: [], formulaCount: 0, dde: [], error: parsed.error || null };
  if (parsed.error) return out;
  // 結尾的空記錄（檔案末尾多個換行）不算
  const recs = parsed.records;
  while (recs.length && recs[recs.length - 1].cells.length === 1 && recs[recs.length - 1].cells[0] === '') recs.pop();
  if (!recs.length) return out;
  out.header = recs[0].cells;
  out.columns = recs[0].cells.length;
  out.rows = recs.length - 1;
  for (const r of recs) {
    if (r.cells.length !== out.columns) {
      out.inconsistentCount++;
      if (out.inconsistent.length < limit) out.inconsistent.push({ line: r.line, count: r.cells.length });
    }
    r.cells.forEach((c, j) => {
      if (!isFormulaLike(c)) return;
      out.formulaCount++;
      if (out.formulas.length < limit) out.formulas.push({ line: r.line, column: j + 1 });
      if (DDE.test(c) && out.dde.length < limit) out.dde.push({ line: r.line, column: j + 1 });
    });
  }
  out.columns = Math.max(out.columns, ...recs.map(r => r.cells.length));
  return out;
}

/** Excel 式的列名：A、B、…、Z、AA、AB…（header=0 時的欄名）。 */
export function columnName(i) {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
