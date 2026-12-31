// 文檔正文裡的交互圖表（docs/design/interactive-charts.md）：```kb-chart 圍欄掛載成「逐日三級下鑽」組件。
// 解析、匯總、比例在 chart-core.js（服務端體檢和導出用同一份）。這裡只取附件、畫出來、處理選擇。
// 數據只從本站的附件下載端點讀，權限由服務端判斷；同一附件的同一版在一頁裡只下載、解析一次。不發任何寫請求。
// 介面文字經 t()；標題、分類名稱、原碼來自配置和 CSV，一律轉義後按文字顯示。
import { esc, pill } from './core.js';
import { t, locale } from './i18n.js';
import { parseCsv, columnName } from './csv.js';
import { measureFormat, formatMeasure, sayCell, unitText } from './number-format.js';
import { formatScope, columnFormats } from './format-prefs.js';
import { viewSwitch, ruleText, tipRows } from './csv-table.js';
import { bindTips, bindRoving, tableMove } from './value-tip.js';
import {
  parseChartConfig, findChartBlocks, chartSource, buildChart, chartView, defaultSelection, pickFirst, percent, problemText, isSoft,
  dayRanges, fmtMonth, fmtDay, fmtDate, CHART_LANG, CHART_LIMITS, COLOR_SLOTS
} from './chart-core.js';

const enc = encodeURIComponent;
const num = n => Number(n).toLocaleString('en-US');
const FIG = '[data-fig]';
export const sayProblem = p => { const { key, params } = problemText(p); return t(key, params); };
export const chartName = x => (x.empty ? t('未填寫（空值）') : x.label);
let seq = 0;

/** 附件的位元組 → 文字：UTF-8，不是時按 GB18030（和服務端 decodeCsv 一樣，在 Git 裡直接放入的 GBK 也讀得到）。 */
function decode(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('gb18030').decode(buf); }
}

/**
 * 一頁（或一次編輯會話）共用的快取：附件的某一版 → 解析好的 CSV；配置 + 附件版本 → 索引；每個圖表目前的選擇，以及是不是在看原值。
 */
export function chartCache() {
  const files = new Map();
  const built = new Map();
  return {
    state: new Map(),
    raw: new Map(),
    file(url) {
      if (!files.has(url)) {
        const p = fetch(url, { credentials: 'same-origin', headers: { 'accept-language': locale() } }).then(async r => {
          if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
          return parseCsv(decode(await r.arrayBuffer()));
        });
        files.set(url, p);
        p.catch(() => files.delete(url)); // 失敗的不記住，可以重試
      }
      return files.get(url);
    },
    async build(url, text, config) {
      const parsed = await this.file(url);
      const key = `${url}\n${text}`;
      if (!built.has(key)) {
        if (built.size > 60) built.clear();
        built.set(key, buildChart(parsed, config));
      }
      return built.get(key);
    }
  };
}

/** 附件某一版的下載地址。待發布版本帶 etag：同一個版本號換了內容時不讀到舊的。 */
export function chartUrl(id, source, ref) {
  const q = source.pending ? `pending=1&v=${enc(ref?.pendingEtag || '')}` : `version=${enc(source.version)}`;
  return `/api/v1/files/${enc(id)}/download?${q}`;
}

/**
 * 把 container 裡的圖表圍欄掛成組件，返回 Promise：全部載入（或顯示錯誤）後完成。
 * o：{ docId, refs 附件資訊, files 帶 atVersion 的附件, draft 草稿, historical 歷史版本, cache, onEdit({ text, nth }) 編輯器裡改這個圖表 }。
 * text 是配置原文、nth 是第幾個一樣的配置：用例的排版會調換章節，不能按出現的次序認圖表。
 */
export function mountCharts(container, o = {}) {
  const cache = o.cache || chartCache();
  const at = new Map((o.files || []).map(f => [f.id, f.atVersion]));
  const seen = new Map();
  let count = 0;
  return Promise.all([...(container?.querySelectorAll(`pre[data-lang="${CHART_LANG}"]`) || [])].map(pre => {
    const text = pre.querySelector('code')?.textContent ?? pre.textContent;
    const root = document.createElement('section');
    root.className = 'kbc';
    const nested = !!pre.closest('blockquote, li');
    pre.replaceWith(root);
    if (nested) return fail(root, sayProblem({ code: 'nested' }), text);
    if (++count > CHART_LIMITS.perDoc) return fail(root, sayProblem({ code: 'too_many_charts', max: CHART_LIMITS.perDoc }), text);
    const r = parseChartConfig(text);
    const nth = seen.get(text) || 0;
    seen.set(text, nth + 1);
    const edit = o.onEdit ? () => o.onEdit({ text, nth }) : null;
    if (!r.ok) return fail(root, t('圖表的配置有誤：{reason}', { reason: sayProblem(r.error) }), text, edit);
    const ref = o.refs?.[r.config.attachment] || null;
    const source = chartSource(ref, { docId: o.docId, draft: !!o.draft, atVersion: at.get(r.config.attachment) });
    return new Chart(root, { config: r.config, text, ref, source, cache, stateKey: `${nth}\n${text}`, edit, historical: !!o.historical }).start();
  }));
}

/** 局部的錯誤提示：正文其他部分不受影響。配置原文摺疊起來，方便作者對照。 */
function fail(root, message, raw, edit = null, retry = null) {
  root.classList.add('kbc-failed');
  root.innerHTML = `<div class="notice warn">${esc(message)}${retry ? ` <button type="button" class="text-btn" data-k="retry">${esc(t('重試'))}</button>` : ''}${edit ? ` <button type="button" class="text-btn" data-k="edit">${esc(t('修改設定'))}</button>` : ''}</div>${raw ? `<details class="kbc-raw"><summary>${esc(t('配置原文'))}</summary><pre><code>${esc(raw)}</code></pre></details>` : ''}`;
  root.onclick = e => { const k = e.target.closest('[data-k]')?.dataset.k; if (k === 'retry') { root.classList.remove('kbc-failed'); retry(); } if (k === 'edit') edit(); };
  return null;
}

export class Chart {
  constructor(root, { config, text, ref, source, cache, stateKey = null, edit = null, historical = false }) {
    Object.assign(this, { root, config, text, ref, source, cache, stateKey, edit, historical });
    this.uid = `kbc${++seq}`;
    this.title = config.title || String(ref?.name || config.attachment).replace(/\.csv$/i, '');
    this.tip = null; // 正在顯示提示的日期
    this.tableOpen = false;
  }

  async start() {
    const { root, config } = this;
    root.setAttribute('aria-label', t('圖表：{title}', { title: this.title }));
    if (!this.source) return fail(root, t('圖表「{title}」的數據不能顯示：附件不存在，或你沒有權限。', { title: config.title || t('未命名') }), null, this.edit);
    root.innerHTML = `<div class="kbc-head"><h3>${esc(this.title)}</h3></div><p class="muted small kbc-loading">${esc(t('載入中…'))}</p>`;
    try {
      const url = chartUrl(config.attachment, this.source, this.ref);
      const { problems, problemCount, index } = await this.cache.build(url, this.text, config);
      this.format = this.measureFormat((await this.cache.file(url)).records[0]?.cells || []);
      return this.show({ problems, problemCount, index });
    } catch (err) {
      const denied = err?.status === 403 || err?.status === 404;
      return fail(root, denied ? t('圖表「{title}」的數據不能顯示：附件不存在，或你沒有權限。', { title: this.title }) : t('圖表「{title}」的數據載入失敗。', { title: this.title }), null, this.edit, denied ? null : () => this.start());
    }
  }

  /** 度量怎麼顯示：讀者在附件頁對這一列、這一版設過的格式也算。表頭和附件頁的一樣，空的列名用 A、B、C。 */
  measureFormat(header) {
    const { source, ref, config } = this;
    const names = header.map((c, i) => c || columnName(i));
    const sets = columnFormats(formatScope({ fileId: config.attachment, version: source.version, pending: source.pending, etag: ref?.pendingEtag, header: names }));
    return measureFormat(config.measure, sets[names.indexOf(config.measure.column)]);
  }

  show({ problems, problemCount, index }) {
    if (!index) {
      const hard = problems.filter(p => !isSoft(p));
      fail(this.root, t('圖表「{title}」的數據有 {n} 個問題，不能統計：', { title: this.title, n: problemCount }), null, this.edit);
      this.root.querySelector('.notice').insertAdjacentHTML('beforeend', `<ul class="kbc-problems">${hard.map(p => `<li>${esc(sayProblem(p))}</li>`).join('')}${problemCount > hard.length ? `<li>${esc(t('另有 {n} 個問題', { n: problemCount - hard.length }))}</li>` : ''}</ul>`);
      return null;
    }
    this.index = index;
    this.problems = problems;
    this.reset(false);
    // 編輯預覽重畫、打印時沿用讀者目前的選擇（數據或配置變了、選擇已經不存在時回到預設值）
    const kept = this.stateKey === null ? null : this.cache.state.get(this.stateKey);
    if (kept && (kept.path[0] === undefined || index.root.children.get(kept.path[0])?.children.has(kept.path[1]))) this.sel = kept;
    this.raw = this.cache.raw.get(this.stateKey) || false;
    this.root.classList.remove('kbc-failed');
    // 播報用的區域一直留著（跟著重畫的話讀屏不會念）
    this.root.innerHTML = '<div class="kbc-body"></div><p class="sr-only" role="status"></p>';
    this.body = this.root.firstElementChild;
    this.root.onclick = e => this.onClick(e);
    this.root.onchange = e => this.onChange(e);
    this.root.onkeydown = e => this.onKey(e);
    this.root.onpointerover = e => { if (e.pointerType !== 'touch') this.showTip(e.target.closest('.kbc-day')?.dataset.day || this.focusDay()); };
    this.root.onpointerleave = e => { if (e.pointerType !== 'touch') this.showTip(this.focusDay()); };
    // focusin、focusout 沒有 on… 屬性；重試時不重複掛
    if (!this.bound) {
      this.root.addEventListener('focusin', () => { this.closed = false; this.showTip(this.focusDay()); });
      this.root.addEventListener('focusout', () => this.showTip(null));
      bindTips(this.root, FIG, el => this.figTip(el));
      bindRoving(this.root, `.kbc-items ${FIG}`, (el, key) => ({ ArrowLeft: el.previousElementSibling, ArrowUp: el.previousElementSibling, ArrowRight: el.nextElementSibling, ArrowDown: el.nextElementSibling, Home: el.parentElement.firstElementChild, End: el.parentElement.lastElementChild }[key]));
      bindRoving(this.root, `td${FIG}`, tableMove(FIG));
      this.bound = true;
    }
    this.render();
    return this;
  }

  reset(draw = true) { this.sel = defaultSelection(this.index); if (draw) this.render(); }
  get isDefault() { const d = defaultSelection(this.index); return d.day === this.sel.day && d.path.every((x, i) => x === this.sel.path[i]); }

  select(sel) {
    this.sel = { ...this.sel, ...sel };
    if (this.stateKey !== null) this.cache.state.set(this.stateKey, this.sel);
    this.render();
    this.say();
  }

  // ---- 事件
  /** 鍵盤正停在哪一天：滑鼠移開、頁面捲動使滑鼠底下換了東西時，提示回到這一天，不消失。按過 Esc 就不再顯示。 */
  focusDay() {
    const d = document.activeElement;
    return !this.closed && this.root.contains(d) && d.matches('.kbc-day:focus-visible') ? d.dataset.day : null;
  }

  onChange(e) {
    const k = e.target.dataset.k;
    if (k === 'day') this.select({ day: e.target.value || null });
    // 選項的 value 是序號：原碼可以是空的、可以有任何字元
    if (k === 'l1') this.select({ path: pickFirst(this.index, this.view.options1[e.target.value].code) });
    if (k === 'l2') this.select({ path: [this.sel.path[0], this.view.options2[e.target.value].code] });
  }

  onClick(e) {
    const way = e.target.closest('[data-num-view]');
    if (way) {
      this.raw = way.dataset.numView === 'raw';
      if (this.stateKey !== null) this.cache.raw.set(this.stateKey, this.raw);
      this.render();
      return;
    }
    const b = e.target.closest('[data-k]');
    if (!b) return;
    const k = b.dataset.k;
    if (k === 'edit') this.edit?.();
    if (k === 'month') this.select({ day: null });
    if (k === 'reset') { this.cache.state.delete(this.stateKey); this.reset(); this.say(); }
    if (b.dataset.day) { this.select({ day: b.dataset.day }); this.showTip(b.dataset.day); }
  }

  onKey(e) {
    const d = e.target.closest('.kbc-day');
    if (!d) return;
    const days = this.index.days;
    const i = days.indexOf(d.dataset.day);
    const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: days.length - 1 }[e.key];
    if (e.key === 'Escape') { this.closed = true; this.showTip(null); return; }
    if (to === undefined || !days[to]) return;
    e.preventDefault();
    const el = this.root.querySelector(`.kbc-day[data-day="${days[to]}"]`);
    d.tabIndex = -1;
    el.tabIndex = 0;
    el.focus();
  }

  // ---- 畫面
  /** 分母的說法：甲館 › 一區。 */
  pathText(v = this.view) { return [v.l1, v.l2].filter(Boolean).map(chartName).join(' › '); }
  dayText(day) { return fmtDate(day, locale()); }
  /** 合計的原樣：沒有縮放、沒有千分位，帶基礎單位。 */
  plain(n) { return `${n}${unitText(this.format.base, t)}`; }
  count(n) { return this.raw ? this.plain(n) : sayCell(formatMeasure(n, this.format), t); }
  /** 提示裡用的：縮放過單位的後面補上完整的數字，例如 1.23 萬元（12345 元）。 */
  exact(n) { const { rule, base } = this.format; return !this.raw && n && rule.kind === 'money' && formatMeasure(n, this.format).unit !== base ? t('{a}（{b}）', { a: this.count(n), b: this.plain(n) }) : this.count(n); }
  /** 表格的儲存格：數量不重複寫單位。 */
  cell(n) { return this.raw ? String(n) : ['count', 'text'].includes(this.format.rule.kind) ? sayCell({ ...formatMeasure(n, this.format), unit: null }, t) : this.count(n); }

  /** 看原值：圖上的數字都是 CSV 很多行的合計，寫明是哪一列、合計多少、比例的分子和分母；不冒充某一格的原值。 */
  figTip(el) {
    const v = this.view;
    const [kind, a, b] = el.dataset.fig.split(':');
    const month = v.day ? t('佔當日') : t('佔全月');
    const share = (label, n, d) => [label, d ? `${n} ÷ ${d} = ${percent(n, d)}` : t('分母是 0，不能計算')];
    let n;
    let shares = [];
    if (kind === 'day') { n = v.whole; shares = [share(t('佔全月'), n, v.monthTotal)]; }
    if (kind === 'l1') { n = v.l1.n; shares = [share(month, n, v.l1.base)]; }
    if (kind === 'l2') { n = v.l2.n; shares = [share(t('佔{name}', { name: chartName(v.l1) }), n, v.l2.base), share(month, n, v.l2.whole)]; }
    if (kind === 'item') { const x = v.items[a]; n = x.n; shares = [share(t('佔{name}', { name: chartName(v.l2) }), n, x.base), share(month, n, x.whole)]; }
    if (kind === 'cell') {
      const row = v.bars[a];
      n = b === 'path' ? row.total : b === 'all' ? row.dayTotal : row.parts[b];
      if (b !== 'path' && b !== 'all') shares = [share(t('佔{name}', { name: chartName(v.l2) }), n, row.total)];
    }
    const { rule } = this.format;
    return { raw: String(n), html: tipRows([[t('列'), this.config.measure.column], [t('原始合計'), this.plain(n), 'value-tip-raw'], this.raw ? null : [t('顯示'), this.count(n)], [t('格式'), `${ruleText(rule)}${rule.manual ? t('（手動設置）') : ''}`], ...shares, [t('說明'), t('CSV 中符合條件的行加總，不是單一儲存格')]]) };
  }

  render() {
    const v = (this.view = chartView(this.index, this.sel));
    const at = this.root.contains(document.activeElement) ? document.activeElement.dataset : {};
    const focus = ['k', 'numView', 'fig'].filter(k => at[k]).map(k => `[data-${{ k: 'k', numView: 'num-view', fig: 'fig' }[k]}="${CSS.escape(at[k])}"]`)[0];
    const { scrollLeft = 0, scrollTop = 0 } = this.root.querySelector('.kbc-scroll') || {};
    this.tableOpen = this.root.querySelector('.kbc-table')?.open ?? this.tableOpen;
    this.body.innerHTML = v.l1 ? this.headHtml(v) + this.controlsHtml(v) + this.itemsHtml(v) + this.plotHtml(v) + this.tableHtml(v) + this.footHtml(v) : `${this.headHtml(v)}<p class="kbc-empty">${esc(t('{month} 沒有記錄。', { month: fmtMonth(this.config.month, locale()) }))}</p>${this.footHtml(v)}`;
    // 整塊重畫後焦點留在原來的控件上
    if (focus) this.root.querySelector(focus)?.focus({ preventScroll: true });
    this.root.querySelector('.kbc-scroll')?.scrollTo(scrollLeft, scrollTop);
  }

  headHtml(v) {
    const [d1, d2] = this.config.dimensions;
    const ix = this.index;
    const notes = [];
    if (v.l1 && ix.missing.length) {
      const ranges = dayRanges(ix.missing).map(([a, b]) => (a === b ? fmtDay(a, locale()) : `${fmtDay(a, locale())}–${fmtDay(b, locale())}`));
      notes.push(t('已提供 {a} 天的數據，缺 {b} 天（{ranges}）；全月統計只含已提供的日期。', { a: ix.provided.size, b: ix.missing.length, ranges: ranges.slice(0, 6).join(t('、')) + (ranges.length > 6 ? '…' : '') }));
    }
    if (this.config.coverage) notes.push(t('作者寫明數據涵蓋 {from}–{to}：這段時間裡沒有記錄的日期按 0 計。', { from: fmtDay(this.config.coverage.from, locale()), to: fmtDay(this.config.coverage.to, locale()) }));
    const lost = this.problems.find(p => p.code === 'default_missing');
    if (lost) notes.push(sayProblem(lost));
    return `<div class="kbc-head"><div><h3>${esc(this.title)}</h3>${v.l1 ? `<p class="kbc-sub">${esc(t('{n} 個{name}', { n: v.groups, name: d1.label }))} · ${esc(t('{n} 個{a}與{b}組合', { n: v.pairs, a: d1.label, b: d2.label }))}</p>` : ''}</div><div class="kbc-side"><strong>${esc(fmtMonth(this.config.month, locale()))}</strong>${v.l1 ? viewSwitch(this.raw) : ''}${v.l1 && !this.isDefault ? `<button type="button" class="text-btn" data-k="reset">${esc(t('恢復預設'))}</button>` : ''}${this.edit ? `<button type="button" class="text-btn" data-k="edit">${esc(t('修改設定'))}</button>` : ''}</div></div>${notes.map(n => `<p class="kbc-note">${esc(n)}</p>`).join('')}`;
  }

  controlsHtml(v) {
    const none = v.dayState === 'missing';
    const [d1, d2] = this.config.dimensions;
    const period = v.day ? t('佔當日') : t('佔全月');
    const share = (label, n, d) => `<span class="kbc-share">${esc(label)} <b>${none ? '—' : percent(n, d)}</b></span>`;
    const value = n => `<b class="kbc-n">${esc(none ? t('無數據') : this.count(n))}</b>`;
    const suffix = b => (b.state === 'missing' ? ` · ${t('無數據')}` : b.state === 'zero' ? ` · ${t('當日總量為 0')}` : '');
    const opt = (list, cur) => list.map((x, i) => `<option value="${i}"${x.code === cur ? ' selected' : ''}>${esc(chartName(x))}${x.unknown ? esc(t('（待確認）')) : ''} · ${none ? esc(t('無數據')) : percent(x.n, x.base)}</option>`).join('');
    const row = (k, label, options, cur, rest) => `<div class="kbc-row"><label for="${this.uid}-${k}">${esc(label)}</label><select id="${this.uid}-${k}" data-k="${k}">${options}</select><span class="kbc-print">${esc(cur)}</span><div class="kbc-figs"${none ? '' : ` data-fig="${k}" tabindex="0" role="group" aria-label="${esc(label)}"`}>${rest}</div></div>`;
    const days = `<option value=""${v.day ? '' : ' selected'}>${esc(t('全月'))}</option>${v.bars.map(b => `<option value="${b.day}"${b.day === v.day ? ' selected' : ''}>${esc(this.dayText(b.day) + suffix(b))}</option>`).join('')}`;
    const unk = x => (x.unknown ? ` ${pill(t('待確認'), 'amber')}` : '');
    return `<div class="kbc-controls">
      ${row('day', t('日期'), days, v.day ? this.dayText(v.day) : t('全月'), value(v.whole) + share(t('佔全月'), v.whole, v.monthTotal) + (v.day ? `<button type="button" class="text-btn" data-k="month">${esc(t('看全月'))}</button>` : ''))}
      ${row('l1', d1.label, opt(v.options1, v.path[0]), chartName(v.l1), value(v.l1.n) + share(period, v.l1.n, v.l1.base) + unk(v.l1))}
      ${row('l2', d2.label, opt(v.options2, v.path[1]), chartName(v.l2), value(v.l2.n) + share(t('佔{name}', { name: chartName(v.l1) }), v.l2.n, v.l2.base) + share(period, v.l2.n, v.l2.whole) + unk(v.l2))}
    </div>${none ? `<p class="kbc-state">${esc(t('{day} 無數據：這一天不在數據裡，不當成 0。', { day: fmtDay(v.day, locale()) }))}</p>` : v.dayState === 'zero' ? `<p class="kbc-state">${esc(t('{day} 當日總量為 0。', { day: fmtDay(v.day, locale()) }))}</p>` : ''}`;
  }

  say() {
    const v = this.view;
    if (v.l1) this.root.lastElementChild.textContent = [v.day ? this.dayText(v.day) : t('全月'), this.pathText(v), v.dayState === 'missing' ? t('無數據') : this.count(v.l2.n)].join(' · ');
  }

  swatch(slot) { return `<i class="kbc-sw" style="background:${slot < COLOR_SLOTS ? `var(--kbc-${slot + 1})` : 'var(--kbc-rest)'}" aria-hidden="true"></i>`; }

  itemsHtml(v) {
    const none = v.dayState === 'missing';
    const [, d2, d3] = this.config.dimensions;
    const items = v.items.map((x, i) => `<li${none ? '' : ` data-fig="item:${i}" tabindex="${i ? -1 : 0}"`}><div class="kbc-item-name">${this.swatch(x.slot)}<span>${esc(chartName(x))}</span>${x.unknown ? pill(t('待確認'), 'amber') : ''}</div><b class="kbc-pct">${none ? '—' : percent(x.n, x.base)}</b><span>${esc(none ? t('無數據') : this.count(x.n))}</span><small>${esc(v.day ? t('佔當日') : t('佔全月'))} ${none ? '—' : percent(x.n, x.whole)}</small></li>`).join('');
    return `<div class="kbc-bar"><h4>${esc(t('{a}佔所選{b}的比例', { a: d3.label, b: d2.label }))}</h4><span>${esc(v.day ? fmtDay(v.day, locale()) : t('全月'))}</span></div><ul class="kbc-items">${items}</ul>`;
  }

  /** 一天的說明：提示框、柱子的 aria-label 用同一份內容。 */
  dayDetail(b) {
    if (b.state === 'missing') return { lines: [], note: t('無數據：這一天不在數據裡') };
    if (b.state === 'zero') return { lines: [], note: t('當日總量為 0') };
    const base = t('分母：{path} 當日 {n}', { path: this.pathText(), n: this.exact(b.total) });
    return { lines: this.view.items.map((x, i) => ({ x, n: b.parts[i], pct: percent(b.parts[i], b.total) })), note: b.state === 'path_zero' ? `${t('{path} 當日 0，全部分類當日 {n}', { path: this.pathText(), n: this.exact(b.dayTotal) })}` : `${base}${t('；')}${t('佔當日全部 {pct}', { pct: percent(b.total, b.dayTotal) })}` };
  }

  plotHtml(v) {
    const sel = v.day ? Number(v.day.slice(8)) : null;
    const cols = v.bars.map((b, i) => {
      const n = i + 1;
      const d = this.dayDetail(b);
      const label = [this.dayText(b.day), ...(b.state === 'ok' ? d.lines.map(l => `${chartName(l.x)} ${this.count(l.n)} ${l.pct}`) : []), d.note].join(t('；'));
      // 第九種以後的分類合成灰色的「其餘」一段，精確數字在提示、清單和表格裡
      const segs = [];
      b.parts.forEach((p, j) => { const s = Math.min(v.items[j].slot, COLOR_SLOTS); if (p) segs[s] = (segs[s] || 0) + p; });
      const stack = segs.map((p, s) => (p ? `<i style="flex:${p / b.total} 0 0;background:${s < COLOR_SLOTS ? `var(--kbc-${s + 1})` : 'var(--kbc-rest)'}"></i>` : '')).join('');
      const mark = b.state === 'ok' ? `<span class="kbc-stack">${stack}</span>` : b.state === 'missing' ? '<span class="kbc-none"></span>' : '<span class="kbc-zero">0</span>';
      // 窄的時候只寫 1、5、10…；選中的日期一直寫，緊挨著它的讓位
      const minor = !(n === 1 || n % 5 === 0) || (sel && n !== sel && Math.abs(n - sel) < 2);
      const on = n === sel;
      return `<button type="button" class="kbc-day is-${b.state}${on ? ' is-on' : ''}" data-k="d${n}" data-day="${b.day}" tabindex="${(sel || 1) === n ? 0 : -1}" aria-pressed="${on}" aria-label="${esc(label)}">${mark}<span class="kbc-x${minor && !on ? ' minor' : ''}">${n}</span></button>`;
    }).join('');
    const has = s => v.bars.some(b => b.state === s);
    const key = [
      sel ? `<span><u class="kbc-key-on">${sel}</u>${esc(t('選中的日期'))}</span>` : '',
      has('zero') || has('path_zero') ? `<span><b class="kbc-key-zero">0</b>${esc(t('有數據，所選{name}當日為 0', { name: this.config.dimensions[1].label }))}</span>` : '',
      has('missing') ? `<span><i class="kbc-key-none"></i>${esc(t('無數據'))}</span>` : '',
      v.items.some(x => x.slot >= COLOR_SLOTS) ? `<span>${this.swatch(COLOR_SLOTS)}${esc(t('第 {n} 種以後的分類合在一起', { n: COLOR_SLOTS + 1 }))}</span>` : ''
    ].join('');
    return `<div class="kbc-bar"><h4>${esc(t('每日構成 · 0–100%'))}</h4><span>${esc(t('有記錄 {n} 天', { n: v.activeDays }))}</span></div>
      <p class="kbc-hint">${esc(t('{path}：每天各{name}的佔比。點柱子選日期，鍵盤用左右方向鍵移動、Enter 選取。', { path: this.pathText(v), name: this.config.dimensions[2].label }))}</p>
      <div class="kbc-plot"><div class="kbc-y" aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div><div class="kbc-cols" role="group" aria-label="${esc(t('每日構成 · 0–100%'))}">${cols}</div><div class="kbc-tip" role="tooltip" hidden></div></div>
      ${key ? `<div class="kbc-key">${key}</div>` : ''}`;
  }

  showTip(day) {
    const box = this.root.querySelector('.kbc-tip');
    if (!box) return;
    const col = day && this.root.querySelector(`.kbc-day[data-day="${day}"]`);
    if (!col) { box.hidden = true; return; }
    const d = this.dayDetail(this.view.bars[this.index.days.indexOf(day)]);
    box.innerHTML = `<strong>${esc(this.dayText(day))}</strong>${d.lines.length ? `<div class="kbc-tip-rows">${d.lines.map(l => `${this.swatch(l.x.slot)}<b>${esc(l.pct)}</b><span>${esc(this.exact(l.n))}</span><span>${esc(chartName(l.x))}</span>`).join('')}</div>` : ''}<p>${esc(d.note)}</p>`;
    box.hidden = false;
    // 放在柱子旁邊空的一側，不擋住這根柱子；兩側都放不下（窄屏）時放到圖的上方
    const plot = box.parentElement.getBoundingClientRect();
    const c = col.getBoundingClientRect();
    const w = box.offsetWidth;
    const [l, r] = [c.left - plot.left - 8 - w, c.right - plot.left + 8];
    const beside = r + w <= plot.width || l >= 0;
    const left = r + w <= plot.width ? r : l >= 0 ? l : Math.max(0, Math.min(plot.width - w, c.left - plot.left + c.width / 2 - w / 2));
    box.classList.toggle('above', !beside);
    box.style.left = `${left}px`;
  }

  tableHtml(v) {
    const [, d2, d3] = this.config.dimensions;
    let first = true;
    const td = (i, k, n, more = '') => { const tab = first ? 0 : -1; first = false; return `<td data-fig="cell:${i}:${k}" tabindex="${tab}">${esc(this.cell(n))}${more}</td>`; };
    const rows = v.bars.map((b, i) => {
      const text = b.state === 'missing' ? t('無數據') : b.state === 'zero' ? t('當日總量為 0') : null;
      return `<tr${b.day === v.day ? ' class="is-on"' : ''}><th scope="row">${esc(this.dayText(b.day))}</th>${text ? `<td colspan="${v.items.length + 2}" class="muted">${esc(text)}</td>` : `${b.parts.map((p, k) => td(i, k, p, `<small>${percent(p, b.total)}</small>`)).join('')}${td(i, 'path', b.total)}${td(i, 'all', b.dayTotal)}`}</tr>`;
    }).join('');
    return `<details class="kbc-table"${this.tableOpen ? ' open' : ''}><summary>${esc(t('用表格看每日數值'))}</summary><div class="kbc-scroll"><table><thead><tr><th>${esc(t('日期'))}</th>${v.items.map(x => `<th>${esc(chartName(x))}</th>`).join('')}<th>${esc(t('所選{name}合計', { name: d2.label }))}</th><th>${esc(t('當日合計'))}</th></tr></thead><tbody>${rows}</tbody></table></div><p class="kbc-hint">${esc(t('百分比的分母是所選{b}當日的合計；{a}各項相加為 100%。', { a: d3.label, b: d2.label }))}${this.raw && this.format.base ? esc(t('數值的單位：{unit}。', { unit: unitText(this.format.base, t).trim() })) : ''}</p></details>`;
  }

  footHtml() {
    const { source, ref, config } = this;
    const id = config.attachment;
    const url = chartUrl(id, source, ref);
    const ver = source.pending ? t('v{v} 待發布', { v: source.version }) : `v${source.version}`;
    const notes = [];
    if (!source.recorded && this.historical) notes.push(t('這一版沒有記下附件的版本，這裡用的是附件當前的版本。'));
    else if (!source.pending && source.latest && source.version < source.latest) notes.push(t('圖表固定用文檔發布時的 v{a}；附件現在是 v{b}，發布文檔的新修訂後才會更新。', { a: source.version, b: source.latest }));
    if (ref?.state === 'e1') notes.push(t('這個附件已廢止。'));
    if (this.index?.outside) notes.push(t('CSV 另有 {n} 行不在這個月，沒有計入。', { n: num(this.index.outside) }));
    return `<div class="kbc-foot"><span>${esc(t('數據：'))}<a href="#file/${esc(id)}">${esc(ref?.name || id)}</a> <span class="mono">${esc(id)}</span> ${esc(ver)}</span><a class="kbc-dl" href="${esc(url)}" download>${esc(t('下載原始 CSV'))}</a>${notes.map(n => `<p>${esc(n)}</p>`).join('')}</div>`;
  }
}

/** 打印的新視窗用：把 html 裡還沒掛載的圖表掛好（用例的打印版是重新渲染的），等數據到了再返回 html。 */
export async function printableCharts(html, o) {
  if (!html.includes(`data-lang="${CHART_LANG}"`)) return html;
  const box = document.createElement('div');
  box.innerHTML = html;
  await mountCharts(box, o);
  return box.innerHTML;
}

/** 打印視窗的樣式：控件換成文字，保留標題、選中條件、數值和來源。 */
export const CHART_PRINT_CSS = '.kbc{--kbc-1:#257de0;--kbc-2:#f47230;--kbc-3:#00b894;--kbc-4:#f2a600;--kbc-5:#ee7fac;--kbc-6:#008a17;--kbc-7:#6a4ce2;--kbc-8:#ec4647;--kbc-rest:#8a94a3;border:1px solid #d7dee8;border-radius:6px;padding:10px 14px;margin:12px 0;break-inside:avoid;-webkit-print-color-adjust:exact;print-color-adjust:exact}.kbc h3,.kbc h4,.kbc p{margin:0 0 4px}.kbc h4{font-size:13px}.kbc button.text-btn,.kbc .num-view,.kbc select,.kbc-hint,.kbc-table,.kbc-tip,.kbc-dl,.kbc .sr-only{display:none}.kbc-head,.kbc-bar{display:flex;justify-content:space-between;gap:12px;margin-top:8px}.kbc-row{display:flex;gap:12px}.kbc-row label{min-width:72px;color:#64758b}.kbc-print{min-width:110px;font-weight:600}.kbc-figs{display:flex;gap:14px}.kbc-items{display:flex;flex-wrap:wrap;gap:6px 24px;list-style:none;padding:0;margin:6px 0}.kbc-items li{display:grid}.kbc-item-name{display:flex;gap:6px;align-items:center}.kbc-sw{display:inline-block;width:10px;height:10px;border-radius:2px}.kbc-plot{position:relative;padding-left:40px}.kbc-y{position:absolute;left:0;top:0;height:140px;display:flex;flex-direction:column;justify-content:space-between;font-size:10px;color:#64758b}.kbc-cols{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:2px}.kbc-day{display:flex;flex-direction:column;justify-content:flex-end;align-items:center;border:0;background:none;padding:0;height:160px;font:inherit}.kbc-stack{flex:1;display:flex;flex-direction:column-reverse;gap:1px;width:100%;max-width:18px}.kbc-stack i{min-height:1px}.kbc-zero{font-size:9px;color:#64758b}.kbc-none,.kbc-key-none{display:inline-block;width:80%;max-width:14px;height:8px;background:repeating-linear-gradient(45deg,#b7c2d0 0 1px,#fff 1px 4px)}.kbc-key-none{width:14px;margin-right:4px}.kbc-x{height:20px;line-height:20px;font-size:9px}.kbc-day.is-on .kbc-x{font-weight:700;text-decoration:underline}.kbc-key{display:flex;gap:16px;font-size:11px;color:#64758b}.kbc-key b,.kbc-key u{margin-right:4px}.kbc-foot{font-size:11px;color:#64758b;margin-top:6px}.kbc-foot a{color:inherit}';

/** 正文裡對應的圖表圍欄（mountCharts 交給 onEdit 的 text、nth）。 */
export const chartBlockOf = (md, { text, nth }) => findChartBlocks(md).filter(b => !b.nested && b.text.trim() === text.trim())[nth] || null;
