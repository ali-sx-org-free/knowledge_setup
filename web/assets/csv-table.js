// CSV 附件的表格（docs/design/number-display.md）：文檔裡的附件卡片、文檔庫側欄、附件頁共用。
// 預設「易讀」：按列名把金額、比例、時長換成好讀的寫法；「原值」是 CSV 裡的字串，一字不差。切換只重畫，不再請求。
// 識別和格式在 number-format.js，手動設置在 format-prefs.js，看原值的提示框在 value-tip.js。
import { $, esc, modal, field, select } from './core.js';
import { t, tk, locale } from './i18n.js';
import { effectiveRule, columnRule, headerTexts, formatCell, sayCell, sortRows, settingOf, isBlank, UNIT_TEXT, MONEY_UNITS, TIME_UNITS } from './number-format.js';
import { formatScope, columnFormats, setColumnFormat, resetColumnFormats } from './format-prefs.js';
import { bindTips, bindRoving, tableMove } from './value-tip.js';

const num = n => Number(n || 0).toLocaleString(locale() === 'en' ? 'en-US' : 'zh-CN');
const unit = u => t(UNIT_TEXT[u]);
const CELL = 'td[data-c]';

/** 「易讀 / 原值」切換。 */
export const viewSwitch = (raw, attr = 'data-num-view') => `<span class="segmented num-view" role="group" aria-label="${esc(t('數值的顯示方式'))}">${[['easy', t('易讀')], ['raw', t('原值')]].map(([k, l]) => `<button type="button" ${attr}="${k}" class="${(k === 'raw') === raw ? 'active' : ''}" aria-pressed="${(k === 'raw') === raw}">${esc(l)}</button>`).join('')}</span>`;

const KIND_TEXT = { money: tk('金額'), ratio: tk('比例'), pp: tk('百分點'), count: tk('數量'), duration: tk('時長') };
const WHY_TEXT = { identifier: tk('編號、日期一類，照原文顯示'), conflict: tk('列名的單位互相矛盾或不支持，照原文顯示'), unknown: tk('列名沒有寫明單位，照原文顯示'), manual: tk('原文') };
/** 規則 → 一句話：金額 · 輸入單位元 · 自動選單位。 */
export function ruleText(rule) {
  if (rule.kind === 'text') return t(WHY_TEXT[rule.why]);
  if (rule.kind === 'duration' && rule.unit === 'd') return t('天數');
  const more = rule.kind === 'money' ? [t('原始單位：{unit}', { unit: unit(rule.in) }), rule.out === 'auto' ? t('按大小選單位') : t('固定用{unit}', { unit: unit(rule.out) })]
    : rule.kind === 'ratio' ? [rule.in === 'percent' ? t('原始值是百分數') : t('原始值是小數')]
      : rule.kind === 'duration' ? [t('原始單位：{unit}', { unit: unit(rule.unit) })] : [];
  return [t(KIND_TEXT[rule.kind]), ...more].join(' · ');
}
/** 提示框裡的一組說明。 */
export const tipRows = rows => `<dl>${rows.filter(Boolean).map(([k, v, cls = '']) => `<dt>${esc(k)}</dt><dd class="${cls}">${esc(v)}</dd>`).join('')}</dl>`;
const rawShown = s => (s === '' ? t('（空）') : isBlank(s) ? t('（{n} 個空白字元）', { n: s.length }) : s);

const tsv = s => (/[\t\r\n"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

// 沒選文字時瀏覽器把 copy 事件送到 body，不是有焦點的儲存格，所以掛在 document 上，再找是哪一張表
const tables = new WeakMap();
globalThis.document?.addEventListener('copy', e => {
  const sel = getSelection();
  const at = sel.isCollapsed ? document.activeElement : sel.getRangeAt(0).commonAncestorContainer;
  tables.get((at?.nodeType === Node.TEXT_NODE ? at.parentElement : at)?.closest?.('[data-csv-table]'))?.onCopy(e);
});

export class CsvTable {
  /**
   * o：{ data 附件的一頁（columns、rows、offset、total、id、version、pending）, etag 待發布版本的標識,
   *      full 附件頁（可排序、可設置列格式）, limit 只顯示前幾行, onChange 設置或顯示方式變了 }
   */
  constructor(root, o) {
    Object.assign(this, { root, full: false, limit: Infinity, onChange: null }, o);
    this.raw = false;
    this.filter = '';
    this.sort = null;
    this.dir = 1;
    this.setData(this.data, this.etag);
    root.addEventListener('click', e => this.onClick(e));
    tables.set(root, this);
    root.dataset.csvTable = '';
    bindTips(root, CELL, el => this.tip(el));
    bindRoving(root, CELL, tableMove(CELL));
  }

  /** 換成另一版的數據（或同一版載入了更多行）。 */
  setData(data, etag = null) {
    this.data = data;
    this.scope = formatScope({ fileId: data.id, version: data.version, pending: data.pending, etag, header: data.columns });
    if (this.sort !== null && this.sort >= data.columns.length) this.sort = null;
    this.loadRules();
  }
  loadRules() {
    this.sets = columnFormats(this.scope);
    this.rules = this.data.columns.map((c, j) => effectiveRule(c, this.sets[j]));
    this.heads = headerTexts(this.data.columns, this.rules);
  }
  get customized() { return Object.keys(this.sets).length > 0; }

  setRaw(raw, draw = true) {
    if (raw === this.raw) return;
    this.raw = raw;
    if (draw) this.render();
  }

  /** 顯示的行：{ r 儲存格, i 在 data.rows 裡的序號 }。篩選比對原始字串。 */
  visible() {
    let rows = this.data.rows.slice(0, this.limit).map((r, i) => ({ r, i }));
    const q = this.filter.trim().toLowerCase();
    if (q) rows = rows.filter(x => x.r.some(c => String(c).toLowerCase().includes(q)));
    return this.sort === null ? rows : sortRows(rows, this.sort, this.dir, this.rules[this.sort]);
  }

  render() {
    const { data, raw, rules } = this;
    const keep = this.position();
    const rows = this.visible();
    // 看不出來的列沿用原來的判斷：前 50 行都是數字就靠右
    const right = rules.map((r, j) => r.kind !== 'text' || (r.why === 'unknown' && data.rows.length > 0 && data.rows.slice(0, 50).every(x => x[j] === undefined || x[j] === '' || /^-?\d+(\.\d+)?$/.test(x[j]))));
    const arrow = j => (this.sort === j ? (this.dir > 0 ? ' ▲' : ' ▼') : '');
    const head = (c, j) => {
      const label = raw ? c : this.heads[j];
      const title = esc(`${c}\n${ruleText(rules[j])}`);
      if (!this.full) return `<th data-c="${j}"${right[j] ? ' class="num"' : ''} title="${title}">${esc(label)}</th>`;
      return `<th data-c="${j}"${right[j] ? ' class="num"' : ''}${this.sort === j ? ` aria-sort="${this.dir > 0 ? 'ascending' : 'descending'}"` : ''}><span class="col-head"><button type="button" class="sort-btn" data-sheet-sort="${j}" title="${title}">${esc(label)}${arrow(j)}</button><button type="button" class="col-fmt${this.sets[j] ? ' on' : ''}" data-col-fmt="${j}" title="${esc(t('列格式'))}" aria-label="${esc(t('列格式：{name}', { name: c }))}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5h5M11 5h3M2 11h3M9 11h5"/><circle cx="9" cy="5" r="1.8"/><circle cx="7" cy="11" r="1.8"/></svg></button></span></th>`;
    };
    const cls = right.map(r => (r ? ' class="num"' : ''));
    const cell = (x, j, first) => `<td data-c="${j}"${cls[j]} tabindex="${first && j === 0 ? 0 : -1}">${esc(raw ? x.r[j] ?? '' : sayCell(formatCell(x.r[j], rules[j]), t))}</td>`;
    const none = this.filter.trim() ? t('沒有相符的行') : t('只有表頭，沒有數據行');
    const body = rows.map((x, n) => `<tr data-r="${x.i}"><td class="rn">${data.offset + x.i + 1}</td>${data.columns.map((_, j) => cell(x, j, n === 0)).join('')}</tr>`).join('') || `<tr><td colspan="${data.columns.length + 1}" class="empty-cell">${esc(none)}</td></tr>`;
    this.root.innerHTML = `<div class="table-scroll${this.full ? ' sheet-scroll' : ''}"><table class="sheet-table${raw ? ' is-raw' : ''}"><thead><tr><th class="rn">#</th>${data.columns.map(head).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
    this.restore(keep);
    this.onChange?.(this);
  }

  // ---- 重畫後回到原來的位置：最左邊看得到的列和它露出多少（兩種顯示的列寬不同）、垂直捲動、鍵盤停在哪一格
  position() {
    const box = this.root.querySelector('.table-scroll');
    if (!box) return null;
    const cols = [...box.querySelectorAll('thead th[data-c]')];
    const j = cols.findIndex(th => th.offsetLeft + th.offsetWidth > box.scrollLeft);
    const a = this.root.contains(document.activeElement) ? document.activeElement : null;
    const focus = a?.matches(CELL) ? `tr[data-r="${a.parentElement.dataset.r}"] > td[data-c="${a.dataset.c}"]` : a?.dataset.sheetSort ? `[data-sheet-sort="${a.dataset.sheetSort}"]` : a?.dataset.colFmt ? `[data-col-fmt="${a.dataset.colFmt}"]` : null;
    return { top: box.scrollTop, j, part: box.scrollLeft && j >= 0 ? (box.scrollLeft - cols[j].offsetLeft) / cols[j].offsetWidth : null, focus };
  }
  restore(keep) {
    if (!keep) return;
    const box = this.root.querySelector('.table-scroll');
    const th = keep.part === null ? null : box.querySelector(`thead th[data-c="${keep.j}"]`);
    if (th) box.scrollLeft = th.offsetLeft + keep.part * th.offsetWidth;
    box.scrollTop = keep.top;
    const el = keep.focus && box.querySelector(keep.focus);
    if (!el) return;
    if (el.matches(CELL)) { box.querySelectorAll(`${CELL}[tabindex="0"]`).forEach(x => { x.tabIndex = -1; }); el.tabIndex = 0; }
    el.focus({ preventScroll: true });
  }

  // ---- 看原值、複製原值
  rawAt(td) { return String(this.data.rows[Number(td.parentElement.dataset.r)]?.[Number(td.dataset.c)] ?? ''); }

  tip(td) {
    const j = Number(td.dataset.c);
    const s = this.rawAt(td);
    const rule = this.rules[j];
    const view = formatCell(s, rule);
    const asText = !this.raw && view.k === 'raw' && rule.kind !== 'text';
    return {
      raw: s,
      html: tipRows([
        [t('列'), this.data.columns[j]],
        [t('原值'), rawShown(s), 'value-tip-raw'],
        this.raw ? null : [t('顯示'), sayCell(view, t)],
        [t('格式'), `${ruleText(rule)}${rule.manual ? t('（手動設置）') : ''}`],
        asText ? [t('說明'), t('這一格不是單純的數字，照原文顯示')] : null
      ])
    };
  }

  /** 複製儲存格得到原值：沒選文字時是鍵盤停著的那一格，選了好幾格時是一張用 Tab 分隔的表。 */
  onCopy(e) {
    const sel = getSelection();
    const put = s => { e.clipboardData.setData('text/plain', s); e.preventDefault(); };
    if (sel.isCollapsed) {
      const td = document.activeElement?.closest?.(CELL);
      if (td) put(this.rawAt(td));
      return;
    }
    const range = sel.getRangeAt(0);
    const rows = [...this.root.querySelectorAll('tr')].filter(tr => range.intersectsNode(tr)).map(tr => [...tr.children].filter(x => range.intersectsNode(x))).filter(r => r.length);
    const cells = rows.flat();
    if (!cells.length) return;
    const text = x => (x.matches(CELL) ? this.rawAt(x) : x.dataset.c ? this.data.columns[x.dataset.c] : x.textContent);
    // 只在一格裡選了一段：這一格顯示的就是原文時，照選的那一段複製
    if (cells.length === 1) { if (text(cells[0]) !== cells[0].textContent) put(text(cells[0])); return; }
    put(rows.map(r => r.map(x => tsv(text(x))).join('\t')).join('\n'));
  }

  // ---- 排序、列格式
  onClick(e) {
    const s = e.target.closest('[data-sheet-sort]');
    if (s) { const j = Number(s.dataset.sheetSort); this.dir = this.sort === j ? -this.dir : 1; this.sort = j; this.render(); return; }
    const f = e.target.closest('[data-col-fmt]');
    if (f) this.formatDialog(Number(f.dataset.colFmt));
  }

  /** 手動設置變了：重新取規則、重畫。 */
  refresh() { this.loadRules(); this.render(); }
  resetAll() { resetColumnFormats(this.scope); this.refresh(); }

  formatDialog(j) {
    const name = this.data.columns[j];
    const auto = columnRule(name);
    const now = this.sets[j] || { k: 'auto' };
    const same = this.data.columns.filter(c => c === name).length > 1;
    // 換成某一種格式時的預設：自動認得出的沿用認出的單位
    const guess = settingOf(auto);
    const pre = k => (now.k === k ? now : guess.k === k ? guess : {});
    const opts = [['auto', t('自動（{rule}）', { rule: ruleText(auto) })], ['text', t('原文')], ['money', t('金額')], ['ratio', t('比例')], ['pp', t('百分點')], ['count', t('數量')], ['days', t('天數')], ['duration', t('時長')]];
    const units = (list, own) => [...(own ? [own] : []), ...list.map(u => [u, unit(u)])];
    modal(t('列格式 · {name}', { name: same ? t('{name}（第 {n} 列）', { name, n: j + 1 }) : name }), `<div id="col-format">${field(t('格式'), select('k', opts, now.k))}
      <div class="field-pair" data-for="money">${field(t('原始單位'), select('moneyIn', units(MONEY_UNITS), pre('money').in || 'yuan'))}${field(t('顯示單位'), select('moneyOut', units(MONEY_UNITS, ['auto', t('自動，按大小選')]), pre('money').out || 'auto'))}</div>
      <div data-for="ratio">${field(t('原始值'), select('ratioIn', [['decimal', t('小數：0.084 是 8.40%')], ['percent', t('百分數：8.4 是 8.40%')]], pre('ratio').in || 'decimal'))}</div>
      <div data-for="duration">${field(t('原始單位'), select('unit', units(TIME_UNITS.filter(u => u !== 'd')), pre('duration').unit || 'min'))}</div>
      <table class="col-format-try"><thead><tr><th>${t('原值')}</th><th>${t('顯示')}</th></tr></thead><tbody></tbody></table>
      <p class="muted small">${esc(this.scope.lasting ? t('只改你在這個瀏覽器裡看到的樣子，只對這個附件的這一版有效；不改檔案，也不影響其他人。') : t('只在這次打開頁面期間有效；不改檔案，也不影響其他人。'))}</p></div>`, {
      label: t('套用'),
      run: () => { this.set(j, read()); }
    }, this.sets[j] ? { secondary: { label: t('恢復自動'), run: () => { this.set(j, null); } } } : {});
    $('#dialog').addEventListener('close', () => this.root.querySelector(`[data-col-fmt="${j}"]`)?.focus({ preventScroll: true }), { once: true });
    const box = $('#col-format');
    const val = n => box.querySelector(`[name=${n}]`).value;
    const read = () => { const k = val('k'); return k === 'auto' ? null : k === 'money' ? { k, in: val('moneyIn'), out: val('moneyOut') } : k === 'ratio' ? { k, in: val('ratioIn') } : k === 'duration' ? { k, unit: val('unit') } : { k }; };
    const samples = [...new Set(this.data.rows.map(r => String(r[j] ?? '')).filter(s => !isBlank(s)))].slice(0, 4);
    const draw = () => {
      const k = val('k');
      for (const x of box.querySelectorAll('[data-for]')) x.hidden = x.dataset.for !== k;
      const rule = effectiveRule(name, read());
      box.querySelector('tbody').innerHTML = samples.map(s => `<tr><td class="mono">${esc(s)}</td><td>${esc(sayCell(formatCell(s, rule), t))}</td></tr>`).join('') || `<tr><td colspan="2" class="muted">${esc(t('已載入的行裡，這一列都是空的'))}</td></tr>`;
    };
    box.addEventListener('change', draw);
    draw();
  }
  set(j, value) { setColumnFormat(this.scope, j, value); this.refresh(); }
}

/** 前幾行的小表格：文檔裡的附件卡片和文檔庫側欄用。 */
export function mountMiniTable(root, data, { etag = null, limit = 5 } = {}) {
  root.innerHTML = `<div class="mini-table"><div class="mini-bar">${viewSwitch(false)}</div><div class="mini-body"></div><div class="mini-foot">${esc(t('共 {n} 行，顯示前 {m} 行', { n: num(data.total), m: Math.min(limit, data.rows.length) }))} · <a href="#file/${esc(data.id)}">${t('打開附件頁看全部')}</a></div></div>`;
  const table = new CsvTable(root.querySelector('.mini-body'), { data, etag, limit });
  table.render();
  bindSwitch(root.querySelector('.mini-bar'), () => table);
  return table;
}

/** 切換按鈕 → table()；焦點和按下的狀態留在按鈕上。live() 為空時（還沒讀到數據）只記住選了哪一種，讀到再畫。 */
export function bindSwitch(root, table, live = table) {
  root.addEventListener('click', e => {
    const b = e.target.closest('[data-num-view]');
    if (!b) return;
    for (const x of root.querySelectorAll('[data-num-view]')) { x.classList.toggle('active', x === b); x.setAttribute('aria-pressed', String(x === b)); }
    table()?.setRaw(b.dataset.numView === 'raw', !!live());
  });
}
