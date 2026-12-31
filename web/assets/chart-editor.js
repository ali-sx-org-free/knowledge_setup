// 編輯器的「插入交互圖表」對話框（docs/design/interactive-charts.md §6）：選 CSV、對應列、填名稱，邊填邊預覽，
// 插入 ```kb-chart 圍欄；游標在圍欄裡或按預覽的「修改設定」時改原來的圖表。這裡只產生配置，校驗和匯總用 chart-core.js。
import { $, esc, modal, field, input, select, get } from './core.js';
import { t, locale } from './i18n.js';
import { Chart, chartUrl, chartName, sayProblem } from './chart.js';
import { parseChartConfig, chartSource, chartFence, suggestColumns, monthsOf, monthDays, optionsOf, describe, isSoft, fmtMonth, fmtDate, CHART_LIMITS } from './chart-core.js';

const enc = encodeURIComponent;
const LEVELS = [() => t('一級分類'), () => t('二級分類'), () => t('末級分類（堆疊的顏色）')];

/** 現有的配置 → 表單。配置壞了時能讀出多少算多少，讓作者接著改，不清空。 */
function fromText(text) {
  let c = null;
  try { c = JSON.parse(text); } catch { /* 不是 JSON：從空白開始 */ }
  const o = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const s = v => (typeof v === 'string' ? v : '');
  const d = o(c);
  const dims = Array.isArray(d.dimensions) ? d.dimensions : [];
  return {
    attachment: s(o(d.source).attachment), title: s(d.title), month: s(d.month), dateColumn: s(d.dateColumn),
    dims: [0, 1, 2].map(i => ({ column: s(o(dims[i]).column), label: s(o(dims[i]).label), names: new Map((Array.isArray(o(dims[i]).values) ? dims[i].values : []).map(v => [s(o(v).code), s(o(v).label)]).filter(v => v[0])) })),
    measure: s(o(d.measure).column), unit: s(o(d.measure).unit), from: s(o(d.coverage).from), to: s(o(d.coverage).to),
    day: s(o(d.defaultSelection).day), path: Array.isArray(o(d.defaultSelection).path) ? d.defaultSelection.path.filter(x => typeof x === 'string') : []
  };
}

/** 表單 → 配置。沒填的選填項不寫進去。 */
function toConfig(f) {
  const out = { schemaVersion: 1, kind: 'daily-drilldown' };
  if (f.title.trim()) out.title = f.title.trim();
  out.source = { attachment: f.attachment };
  out.month = f.month;
  out.dateColumn = f.dateColumn;
  out.dimensions = f.dims.map(d => {
    const values = [...d.names].filter(([, label]) => label.trim()).map(([code, label]) => ({ code, label: label.trim() }));
    return { column: d.column, ...(d.label.trim() && d.label.trim() !== d.column ? { label: d.label.trim() } : {}), ...(values.length ? { values } : {}) };
  });
  out.measure = { column: f.measure, aggregate: 'sum', ...(f.unit.trim() ? { unit: f.unit.trim() } : {}) };
  if (f.from || f.to) out.coverage = { from: f.from, to: f.to };
  if (f.day || f.path.length) out.defaultSelection = { ...(f.day ? { day: f.day } : {}), ...(f.path.length ? { path: f.path } : {}) };
  return out;
}

/** o：{ docId, block 要改的圍欄或 null, refs, bodyFiles 正文引用的附件, cache, refOf(附件) → ref, onDone(圍欄文字, ref) }。 */
export async function chartDialog(o) {
  const f = fromText(o.block?.text || '');
  const list = (await get('/api/v1/files?drafts=1&limit=500').catch(() => [])).filter(x => x.status !== '已廢止');
  const byId = new Map(list.map(x => [x.id, x]));
  const here = o.bodyFiles.filter(id => byId.has(id) || (o.refs[id] && o.refs[id].state !== 'missing'));
  if (!f.attachment) f.attachment = here[0] || '';
  const refs = new Map();
  let records = null; // 目前附件的 CSV
  let loadError = '';
  let chart = null;
  let timer = null;
  let run = 0;
  const memo = new Map(); // 換過列再換回來時，填過的顯示名稱和對照還在

  const nameOf = id => byId.get(id)?.name || o.refs[id]?.name || id;
  const fileOptions = () => {
    const opt = id => `<option value="${esc(id)}"${id === f.attachment ? ' selected' : ''}>${esc(nameOf(id))}（${esc(id)}）</option>`;
    const others = list.map(x => x.id).filter(id => !here.includes(id));
    const lost = f.attachment && !here.includes(f.attachment) && !byId.has(f.attachment) ? opt(f.attachment) : '';
    return `<option value="">${esc(t('選一個 CSV 附件'))}</option>${lost}${here.length ? `<optgroup label="${esc(t('正文引用的'))}">${here.map(opt).join('')}</optgroup>` : ''}${others.length ? `<optgroup label="${esc(t('文檔庫裡的'))}">${others.map(opt).join('')}</optgroup>` : ''}`;
  };
  const header = () => [...new Set((records?.[0]?.cells || []).filter(h => h.trim() !== ''))];
  const columnSelect = (name, value) => select(name, [['', t('選一列')], ...(value && !header().includes(value) ? [[value, t('{name}（CSV 沒有這一列）', { name: value })]] : []), ...header().map(h => [h, h])], value);
  /** 某一列出現過的原碼，多的在前；字典裡已有的排在前面，保持作者的順序。 */
  const codesOf = d => {
    const j = (records?.[0]?.cells || []).indexOf(d.column);
    const n = new Map();
    if (j >= 0) for (const r of records.slice(1)) { const c = r.cells[j] ?? ''; if (c.trim()) n.set(c, (n.get(c) || 0) + 1); }
    const rest = [...n.keys()].filter(c => !d.names.has(c)).sort((a, b) => n.get(b) - n.get(a) || (a < b ? -1 : 1));
    return [...d.names.keys(), ...rest].slice(0, CHART_LIMITS.values);
  };

  const dimHtml = (d, i) => {
    const codes = codesOf(d);
    const named = [...d.names.values()].filter(x => x.trim()).length;
    return `<fieldset class="kbe-dim"><legend>${esc(LEVELS[i]())}</legend><div class="field-pair">${field(t('CSV 的列'), columnSelect(`dim${i}`, d.column))}${field(t('顯示名稱'), input(`label${i}`, d.label, `maxlength="${CHART_LIMITS.label}" placeholder="${esc(d.column || t('例如：展館'))}"`))}</div>
      ${codes.length ? `<details data-names="${i}"${d.open ? ' open' : ''}><summary>${esc(t('原碼的名稱（{a} / {b}）', { a: named, b: codes.length }))}</summary><p class="muted small">${esc(i === 2 ? t('不填就直接顯示原碼；填了一部分時，其餘的標「待確認」。清單和堆疊按這裡的順序。') : t('不填就直接顯示原碼；填了一部分時，其餘的標「待確認」。'))}</p><div class="kbe-names">${codes.map((c, n) => `<label><span class="mono">${esc(c)}</span><input data-code="${n}" data-dim="${i}" value="${esc(d.names.get(c) || '')}" maxlength="${CHART_LIMITS.label}" aria-label="${esc(t('{code} 的名稱', { code: c }))}">${i === 2 ? `<button type="button" class="text-btn" data-up="${n}"${n ? '' : ' disabled'} aria-label="${esc(t('{code} 上移', { code: c }))}">↑</button>` : ''}</label>`).join('')}</div></details>` : ''}</fieldset>`;
  };
  const defaultsHtml = () => {
    const ix = chart?.index;
    const days = /^\d{4}-(0[1-9]|1[0-2])$/.test(f.month) ? monthDays(f.month) : [];
    const dayOpts = days.map(d => [d, fmtDate(d, locale())]);
    const codes = (k1, level) => (ix ? optionsOf(ix, k1).map(c => [c, chartName(describe(ix.config, level, c))]) : []);
    const keep = (opts, v) => (v === undefined || opts.some(x => x[0] === v) ? opts : [...opts, [v, t('{name}（這個月沒有）', { name: v })]]);
    // 選項的 value 前面加 =，和「不指定」分開（原碼可以是空的）
    const pick = (name, opts, v) => select(name, [['', t('合計最多的一項')], ...keep(opts, v).map(([c, l]) => [`=${c}`, l])], v === undefined ? '' : `=${v}`);
    return `<div class="field-pair">${field(t('預設日期'), select('day', [['', t('全月')], ...dayOpts], f.day))}${field(t('預設一級'), pick('path0', codes(undefined, 0), f.path[0]))}</div>
      <div class="field-pair">${field(t('預設二級'), pick('path1', f.path[0] !== undefined && ix?.root.children.has(f.path[0]) ? codes(f.path[0], 1) : [], f.path[1]))}<span></span></div>
      <details${f.from || f.to ? ' open' : ''}><summary>${esc(t('這份數據沒有記錄的日期就是 0'))}</summary><p class="muted small">${esc(t('不寫時，CSV 裡沒有的日期顯示「無數據」。確定某段時間都有統計、沒有記錄就代表 0 時，才在這裡寫明起訖日期。'))}</p><div class="field-pair">${field(t('從'), select('from', [['', '—'], ...dayOpts], f.from))}${field(t('到'), select('to', [['', '—'], ...dayOpts], f.to))}</div></details>`;
  };
  const formHtml = () => `${field(t('數據'), `<select name="attachment">${fileOptions()}</select>`, t('列表裡沒有時，先關掉這個視窗，用工具列的「插入附件（CSV）」上傳。圖表固定讀文檔發布時的附件版本。'))}
    ${loadError ? `<p class="notice warn">${esc(loadError)}</p>` : ''}
    ${records ? `${field(t('標題'), input('title', f.title, `maxlength="${CHART_LIMITS.title}" placeholder="${esc(nameOf(f.attachment).replace(/\.csv$/i, ''))}"`))}
    <div class="field-pair">${field(t('日期的列'), columnSelect('dateColumn', f.dateColumn))}${field(t('月份'), monthSelect())}</div>
    <div class="field-pair">${field(t('數量的列（非負整數）'), columnSelect('measure', f.measure))}${field(t('單位'), input('unit', f.unit, `maxlength="${CHART_LIMITS.unit}" placeholder="${esc(t('例如：次'))}"`))}</div>
    ${f.dims.map(dimHtml).join('')}
    <div id="kbe-defaults">${defaultsHtml()}</div>` : ''}`;
  const monthSelect = () => {
    const found = monthsOf(records || [], f.dateColumn);
    const opts = found.map(([m, n]) => [m, `${fmtMonth(m, locale())} · ${t('{n} 行', { n })}`]);
    if (f.month && !found.some(x => x[0] === f.month)) opts.push([f.month, `${f.month} · ${t('{n} 行', { n: 0 })}`]);
    return select('month', [['', t('選月份')], ...opts], f.month);
  };

  const draw = () => { const box = $('#kbe-form'); if (box) box.innerHTML = formHtml(); };
  const preview = async () => {
    const mine = ++run;
    const box = $('#kbe-preview');
    if (!box) return;
    const r = parseChartConfig(JSON.stringify(toConfig(f)));
    if (!records || !r.ok) { chart = null; box.innerHTML = `<p class="muted">${esc(!records ? t('選好附件後在這裡預覽。') : t('還差：{reason}', { reason: sayProblem(r.error) }))}</p>`; return; }
    const ref = refs.get(f.attachment);
    const root = document.createElement('section');
    root.className = 'kbc';
    const next = await new Chart(root, { config: r.config, text: JSON.stringify(toConfig(f)), ref, source: chartSource(ref, { docId: o.docId, draft: true }), cache: o.cache }).start();
    if (mine !== run || !$('#kbe-preview')) return;
    chart = next;
    const soft = (next?.problems || []).filter(p => isSoft(p) && p.code !== 'default_missing').map(sayProblem);
    box.replaceChildren(root);
    if (soft.length) box.insertAdjacentHTML('afterbegin', `<p class="notice">${soft.map(esc).join('<br>')}</p>`);
    // 預設選擇的選項跟著數據走；正在用鍵盤選的時候不重畫
    const def = $('#kbe-defaults');
    if (def && !def.contains(document.activeElement)) def.innerHTML = defaultsHtml();
  };
  const refresh = (wait = 200) => { clearTimeout(timer); timer = setTimeout(preview, wait); };

  /** 換附件：取發布時會用的那一版，按內容猜各列；原來選的列還在就不動。 */
  const load = async () => {
    records = null;
    loadError = '';
    const id = f.attachment;
    if (!id) return;
    try {
      const ref = o.refOf(await get(`/api/v1/files/${enc(id)}`));
      refs.set(id, ref);
      const source = chartSource(ref, { docId: o.docId, draft: true });
      const parsed = await o.cache.file(chartUrl(id, source, ref));
      if (f.attachment !== id) return;
      records = parsed.records;
      if (parsed.error) { loadError = sayProblem({ code: 'csv', line: parsed.error.line }); records = null; return; }
      const guess = suggestColumns(records);
      const has = c => header().includes(c);
      if (!has(f.dateColumn)) f.dateColumn = guess.dateColumn;
      if (!has(f.measure)) f.measure = guess.measure;
      if (!f.dims.some(d => has(d.column))) f.dims.forEach((d, i) => { d.column = guess.dimensions[i] || ''; });
      if (!f.month) f.month = monthsOf(records, f.dateColumn)[0]?.[0] || '';
    } catch (err) {
      loadError = err.status === 404 || err.status === 403 ? t('這個附件不存在，或你沒有權限。') : t('附件載入失敗，請重試。');
    }
  };

  const setMonth = m => { f.month = m; for (const k of ['day', 'from', 'to']) if (f[k] && !f[k].startsWith(m)) f[k] = ''; };
  modal(o.block ? t('修改交互圖表') : t('插入交互圖表'), `<div class="kbe"><div id="kbe-form"><p class="muted">${esc(t('載入中…'))}</p></div><div id="kbe-preview" class="kbe-preview" aria-live="off"></div></div>`, {
    label: o.block ? t('更新') : t('插入'),
    run: () => {
      if (!f.attachment) throw new Error(t('先選一個 CSV 附件'));
      const config = toConfig(f);
      const r = parseChartConfig(JSON.stringify(config));
      if (!r.ok) throw new Error(sayProblem(r.error));
      setTimeout(() => o.onDone(chartFence(config), refs.get(f.attachment)), 0); // 對話框關上後再改正文，焦點回到編輯區
    }
  }, { wide: true });
  const root = $('.kbe');
  root.addEventListener('change', async e => {
    const k = e.target.name;
    const v = e.target.value;
    if (e.target.closest('.kbe-preview') || !k) return;
    if (k === 'attachment') { f.attachment = v; await load(); draw(); return refresh(0); }
    if (k === 'month') { setMonth(v); f.path = []; }
    else if (k === 'dateColumn') { f.dateColumn = v; if (!monthsOf(records, v).some(x => x[0] === f.month)) setMonth(monthsOf(records, v)[0]?.[0] || ''); }
    else if (k === 'measure') f.measure = v;
    else if (/^dim\d$/.test(k)) { const i = Number(k[3]); memo.set(`${i}|${f.dims[i].column}`, f.dims[i]); f.dims[i] = memo.get(`${i}|${v}`) || { column: v, label: '', names: new Map() }; f.path = []; }
    else if (k === 'path0') f.path = v ? [v.slice(1)] : [];
    else if (k === 'path1') f.path = v ? [f.path[0], v.slice(1)] : f.path.slice(0, 1);
    else if (['day', 'from', 'to'].includes(k)) { f[k] = v; return refresh(0); }
    else return undefined; // 文字欄位在 input 事件裡處理
    draw();
    $(`#kbe-form [name="${k}"]`)?.focus({ preventScroll: true });
    return refresh(0);
  });
  root.addEventListener('input', e => {
    const k = e.target.name;
    if (e.target.dataset.code) {
      const d = f.dims[Number(e.target.dataset.dim)];
      const codes = codesOf(d);
      // 記住整個順序：末級按這裡的順序排
      const names = new Map(codes.map(c => [c, d.names.get(c) || '']));
      names.set(codes[Number(e.target.dataset.code)], e.target.value);
      d.names = names;
      $(`details[data-names="${e.target.dataset.dim}"] summary`, root).textContent = t('原碼的名稱（{a} / {b}）', { a: [...names.values()].filter(x => x.trim()).length, b: codes.length });
    } else if (k === 'title' || k === 'unit') f[k] = e.target.value;
    else if (/^label\d$/.test(k || '')) f.dims[Number(k[5])].label = e.target.value;
    else return;
    refresh();
  });
  root.addEventListener('click', e => {
    const up = e.target.closest('[data-up]');
    if (!up) return;
    const d = f.dims[2];
    const codes = codesOf(d);
    const n = Number(up.dataset.up);
    [codes[n - 1], codes[n]] = [codes[n], codes[n - 1]];
    d.names = new Map(codes.map(c => [c, d.names.get(c) || '']));
    d.open = true;
    draw();
    $(`[data-up="${n - 1}"]:not([disabled]), [data-up="${n}"]`, root)?.focus();
    refresh(0);
  });
  root.addEventListener('toggle', e => { const i = e.target.dataset?.names; if (i !== undefined) f.dims[Number(i)].open = e.target.open; }, true);
  await load();
  draw();
  await preview();
}
