// 文檔裡的交互圖表（docs/design/interactive-charts.md）的服務端部分：體檢 D15、壓縮包導出的靜態版。
// 配置的解析、匯總和比例與前端共用 web/assets/chart-core.js，所以「預覽看到什麼」和「發布時檢查什麼」不會兩樣。
import crypto from 'node:crypto';
import {
  findChartBlocks, parseChartConfig, chartFromText, chartSource, problemText, isSoft, chartView, defaultSelection, percent,
  dayRanges, fmtMonth, fmtDay, fmtDate, CHART_LIMITS
} from '../../web/assets/chart-core.js';
import { tr, currentLocale } from '../i18n/index.js';

const say = p => { const { key, params } = problemText(p); return tr(key, params); };

/** 同一份 CSV、同一份配置只查一次（打開草稿、保存、發布都會體檢）。鍵是內容的 sha256 和配置原文。 */
const CHECKED = new Map();
function check(files, f, source, config, text) {
  const sha = source.pending ? f.meta.pending?.sha256 : f.pub?.sha256;
  const key = `${sha}|${crypto.createHash('sha256').update(text).digest('hex')}`;
  if (sha && CHECKED.has(key)) return CHECKED.get(key);
  const csv = files.textNow(f, { pending: source.pending });
  if (csv === null) return null;
  const { problems, problemCount } = chartFromText(csv, config);
  if (CHECKED.size >= 500) CHECKED.clear();
  const out = { problems, problemCount };
  if (sha) CHECKED.set(key, out);
  return out;
}

/**
 * 體檢 D15：圖表的配置和它讀的數據。按「現在發布會用的附件版本」查。
 * 配置有誤、列名對不上、日期或度量不合法：保存時提醒，提交和發布時是錯誤，寫明 CSV 的行號或列名。
 * 本月沒有記錄、預設選擇不在數據裡、有原碼沒寫名稱：只提醒。附件不存在由 D6 報，這裡不重複。
 * 返回 [{ rule, level, message, line, fileId? }]。
 */
export function lintCharts(lib, { id = null, body, strict = false }) {
  const out = [];
  const lvl = strict ? 'error' : 'warning';
  const add = (level, message, line, extra = {}) => out.push({ rule: 'D15', level, message, line, ...extra });
  const blocks = findChartBlocks(body);
  const at = (b, reason) => tr('第 {line} 行的圖表：{reason}', { line: b.line, reason });
  blocks.forEach((b, i) => {
    if (i === CHART_LIMITS.perDoc) add(lvl, tr('一篇文檔最多 {max} 個圖表', { max: CHART_LIMITS.perDoc }), b.line);
    if (i >= CHART_LIMITS.perDoc) return;
    if (b.nested) { add(lvl, at(b, say({ code: 'nested' })), b.line); return; }
    const r = parseChartConfig(b.text);
    if (!r.ok) { add(lvl, at(b, say(r.error)), b.line); return; }
    const fid = r.config.attachment;
    const source = chartSource(lib.files.refInfo(fid), { docId: id, draft: true });
    if (!source) return;
    const f = lib.files.files.get(fid);
    const extra = { fileId: fid };
    const where = reason => tr('第 {line} 行的圖表讀附件 {id}《{name}》：{reason}', { line: b.line, id: fid, name: f.meta.name, reason });
    const res = check(lib.files, f, source, r.config, b.text);
    if (!res) { add(lvl, where(tr('讀不到檔案')), b.line, extra); return; }
    const hard = res.problems.filter(p => !isSoft(p));
    for (const p of hard.slice(0, 5)) add(lvl, where(say(p)), b.line, extra);
    const more = res.problemCount - 5;
    if (hard.length > 5) add(lvl, where(tr('另有 {n} 個問題', { n: more })), b.line, extra);
    for (const p of res.problems.filter(isSoft)) add(p.code === 'unmapped' ? 'info' : 'warning', where(say(p)), b.line, extra);
  });
  return out;
}

// ---------------------------------------------------------------- 靜態版（壓縮包導出）
/** 標題、原碼、名稱都是文字：轉義 Markdown 的標記，表格裡的 | 也轉義。 */
const md = s => String(s).replace(/[\\`*_{}[\]<>|#~$]/g, c => `\\${c}`).replace(/\s+/g, ' ');

/**
 * 一個圖表的靜態 Markdown：標題、選中條件（作者設的預設值）、每一級的數值、缺哪些日期、數據來源。
 * source：{ name, version, link（包內鏈接） }。讀不到或數據有誤時 csv 為 null，只留標題和一句說明。
 */
export function staticChart(text, { csv, source }) {
  const r = parseChartConfig(text);
  if (!r.ok) return `> ${tr('圖表：{reason}', { reason: md(say(r.error)) })}`;
  const c = r.config;
  const locale = currentLocale();
  const title = md(c.title || String(source?.name || c.attachment).replace(/\.csv$/i, ''));
  const head = `**${tr('圖表：{title}', { title })}**（${fmtMonth(c.month, locale)}）`;
  const built = csv === null || csv === undefined ? null : chartFromText(csv, c);
  if (!built?.index) return `${head}\n\n> ${tr('圖表的數據讀不到，沒有導出數值。')}`;
  const index = built.index;
  const from = source ? tr('數據：{file} v{v}（{id}）', { file: `[${md(source.name)}](${source.link})`, v: source.version, id: c.attachment }) : '';
  if (!index.root.children.size) return [head, `${tr('{month} 沒有記錄', { month: c.month })}`, from].filter(Boolean).join('\n\n');
  const v = chartView(index, defaultSelection(index));
  const unit = c.measure.unit || '';
  const none = v.dayState === 'missing';
  const num = n => (none ? tr('無數據') : `${n.toLocaleString('en-US')}${unit ? ` ${md(unit)}` : ''}`);
  const pct = (n, d) => (none ? '—' : percent(n, d));
  const name = x => md(x.empty ? tr('未填寫（空值）') : x.label) + (x.unknown ? tr('（待確認）') : '');
  const when = v.day ? fmtDate(v.day, locale) : tr('全月');
  const dims = c.dimensions.map(d => md(d.label));
  const rows = [
    [`${tr('日期')}：${when}`, num(v.whole), `${tr('佔全月')} ${pct(v.whole, v.monthTotal)}`],
    [`${dims[0]}：${name(v.l1)}`, num(v.l1.n), `${v.day ? tr('佔當日') : tr('佔全月')} ${pct(v.l1.n, v.l1.base)}`],
    [`${dims[1]}：${name(v.l2)}`, num(v.l2.n), `${tr('佔{name}', { name: name(v.l1) })} ${pct(v.l2.n, v.l2.base)}`],
    ...v.items.map(x => [`${dims[2]}：${name(x)}`, num(x.n), `${tr('佔{name}', { name: name(v.l2) })} ${pct(x.n, x.base)}`])
  ];
  const ranges = dayRanges(index.missing).map(([a, b]) => (a === b ? fmtDay(a, locale) : `${fmtDay(a, locale)}–${fmtDay(b, locale)}`)).join(tr('、'));
  return [
    head,
    tr('選中條件：{text}', { text: [when, `${dims[0]} ${name(v.l1)}`, `${dims[1]} ${name(v.l2)}`].join(' · ') }),
    [`| ${tr('項目')} | ${tr('數值')} | ${tr('佔比')} |`, '| --- | ---: | ---: |', ...rows.map(x => `| ${x.join(' | ')} |`)].join('\n'),
    index.missing.length ? tr('已提供 {a} 天的數據，缺 {b} 天（{ranges}）；全月統計只含已提供的日期。', { a: index.provided.size, b: index.missing.length, ranges }) : '',
    from
  ].filter(Boolean).join('\n\n');
}
