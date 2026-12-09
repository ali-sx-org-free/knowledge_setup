// CSV 附件的版本差異（附件設計 §7.4）：「按表格」對齊列名，標出新增、刪除的列和行、改動的儲存格；
// 「按行」是原文的逐行差異，沿用文檔的差異算法（doc-history.js）。
import { parseCsv } from '../../web/assets/csv.js';
import { diffLines, hunks } from './doc-history.js';

const recordsOf = text => {
  const recs = parseCsv(text).records;
  while (recs.length && recs[recs.length - 1].cells.length === 1 && recs[recs.length - 1].cells[0] === '') recs.pop();
  return recs;
};

/**
 * 按表格比較：第一行是表頭，按列名對齊（重名或空列名按位置）。行按共同列的內容逐行比較，
 * 刪除和新增緊挨著時配對成「改動的行」，標出改了哪些儲存格。返回最多 maxRows 處變化。
 * @returns {{ columns: { name, state: 'same'|'added'|'removed' }[], rows: object[], stats: object, truncated: boolean }}
 */
export function csvDiff(aText, bText, { maxRows = 500 } = {}) {
  const A = recordsOf(aText);
  const B = recordsOf(bText);
  const keys = cells => {
    const seen = new Map();
    return cells.map((h, i) => {
      const base = String(h || '').trim() || `#${i + 1}`;
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      return n > 1 ? `${base} (${n})` : base;
    });
  };
  const aKeys = keys(A[0]?.cells || []);
  const bKeys = keys(B[0]?.cells || []);
  const columns = [...bKeys.map(k => ({ name: k, state: aKeys.includes(k) ? 'same' : 'added' })), ...aKeys.filter(k => !bKeys.includes(k)).map(k => ({ name: k, state: 'removed' }))];
  const idxA = new Map(aKeys.map((k, i) => [k, i]));
  const idxB = new Map(bKeys.map((k, i) => [k, i]));
  const proj = (cells, idx) => columns.map(c => (idx.has(c.name) ? cells[idx.get(c.name)] ?? '' : null));
  const rowsA = A.slice(1).map(r => ({ cells: proj(r.cells, idxA), line: r.line }));
  const rowsB = B.slice(1).map(r => ({ cells: proj(r.cells, idxB), line: r.line }));
  const common = columns.map((c, i) => (c.state === 'same' ? i : -1)).filter(i => i >= 0);
  const sig = r => common.map(i => r.cells[i]).join('\u001f');
  const ops = diffLines(rowsA.map(sig), rowsB.map(sig));
  const out = [];
  const stats = { added: 0, removed: 0, changed: 0, unchanged: 0, columnsAdded: columns.filter(c => c.state === 'added').length, columnsRemoved: columns.filter(c => c.state === 'removed').length, rowsBefore: rowsA.length, rowsAfter: rowsB.length };
  let gap = 0;
  const flushGap = () => { if (gap) { out.push({ op: ' ', count: gap }); gap = 0; } };
  for (let i = 0; i < ops.length;) {
    if (ops[i].op === ' ') { gap++; stats.unchanged++; i++; continue; }
    const dels = [];
    const adds = [];
    while (i < ops.length && ops[i].op === '-') dels.push(ops[i++]);
    while (i < ops.length && ops[i].op === '+') adds.push(ops[i++]);
    flushGap();
    const pairs = Math.min(dels.length, adds.length);
    for (let k = 0; k < pairs; k++) {
      const a = rowsA[dels[k].a - 1];
      const b = rowsB[adds[k].b - 1];
      out.push({ op: '~', a: a.line, b: b.line, before: a.cells, cells: b.cells, changed: common.filter(j => a.cells[j] !== b.cells[j]) });
      stats.changed++;
    }
    for (const d of dels.slice(pairs)) { const a = rowsA[d.a - 1]; out.push({ op: '-', a: a.line, cells: a.cells }); stats.removed++; }
    for (const x of adds.slice(pairs)) { const b = rowsB[x.b - 1]; out.push({ op: '+', b: b.line, cells: b.cells }); stats.added++; }
  }
  flushGap();
  const changes = out.filter(r => r.op !== ' ').length;
  let truncated = false;
  let rows = out;
  if (changes > maxRows) {
    truncated = true;
    let n = 0;
    rows = out.filter(r => (r.op === ' ' ? n < maxRows : n++ < maxRows));
  }
  return { columns, rows, stats, truncated };
}

/** 按行比較原文（同文檔的差異）。 */
export function textDiff(aText, bText) {
  const lines = diffLines(String(aText).split('\n'), String(bText).split('\n'));
  return { hunks: hunks(lines), stats: { added: lines.filter(l => l.op === '+').length, removed: lines.filter(l => l.op === '-').length } };
}
