// 取值 Action 的後台介面（設計 docs/design/fetch-actions.md §11）：
//  - 實時取值卡片：問答測試、調用對話框、主體與客體頁共用，不再印 JSON；
//  - 問答測試的取值進度、缺參數選擇和取值規劃；
//  - RPA 取值 Action 的編輯器（場景入參、SQL 檢查、調用者入參、返回欄位、試取值與試問）；
//  - 校驗 Action 直接改種類成取值的對話框（按場景分組，表結構組批量確認，SQL 組逐個打開編輯器）。
import { $, $$, esc, toast, modal, showError, get, post, put, api, pill, table, field, input, select, textarea, fmtTime } from './core.js';
import { t, tk, tv } from './i18n.js';
import { cellsOf } from './markdown.js';
import { valueView, isBlock, textWidth } from './value-view.js';
import { usesJson, isNested, showValue, editText, parseNested, parseCombinations, lostPaths, parseValue, parseInput, contractProblem, contractNotes, inputText, readable } from './structured.js';
import { isStructured, isNative, isContract } from './input-contract.js';
import { locatorGroups, renderExample, typedValue, specText, guardOutputs, keptKinds } from './power.js';

// ------------------------------------------------------------------ 純函數（test/fetch-ui.test.js）
/** 答案裡的引用：實時值、文檔原文、知識各用一種顏色。 */
export function citeClass(cite) {
  const body = String(cite).replace(/^〔|〕$/g, '');
  if (/^ACT-\d+·/.test(body)) return 'cite-rt';
  if (/^DOC-\d+/.test(body)) return 'cite-doc';
  return 'cite-kn';
}

/** 一段答案文字：轉義後把〔…〕換成帶顏色的引用，**粗體** 換成粗體；138**1234 這種遮掉的號碼不是粗體，照原樣顯示。 */
const answerText = s => esc(s).replace(/(^|[^A-Za-z0-9*])\*\*(?!\s)([^*\n]+?)\*\*(?![A-Za-z0-9*])/g, '$1<strong>$2</strong>').replace(/〔[^〔〕]{1,80}〕/g, m => `<span class="${citeClass(m)}">${m}</span>`);
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEP = /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/;

/** 答案文字 → HTML：代碼塊和表格換成方框和表格，其餘文字保留換行。 */
export function answerHtml(text) {
  const lines = String(text ?? '').split('\n');
  const out = [];
  let buf = [];
  const flush = () => { if (buf.length) out.push(answerText(buf.join('\n'))); buf = []; };
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*(`{3,})[^`]*$/.exec(lines[i]);
    const end = fence ? lines.findIndex((l, j) => j > i && l.trim() === fence[1]) : -1;
    if (end > 0) {
      flush();
      out.push(valueBlock(lines.slice(i + 1, end).join('\n')));
      i = end;
    } else if (TABLE_ROW.test(lines[i]) && TABLE_SEP.test(lines[i + 1] || '')) {
      flush();
      const head = cellsOf(lines[i]);
      const rows = [];
      for (i += 2; i < lines.length && TABLE_ROW.test(lines[i]); i++) rows.push(cellsOf(lines[i]));
      i--;
      out.push(gridHtml(head.map(esc), rows.map(r => head.map((_, c) => ({ value: r[c] ?? '', html: answerText(r[c] ?? '') })))));
    } else buf.push(lines[i]);
  }
  flush();
  return out.join('');
}

/** 一格的顯示文字：值（單位），代碼後面帶翻譯。 */
export function cellText(value, field = {}, display = null) {
  if (value === null || value === undefined || value === '') return '—';
  const v = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const unit = field.unit ? ` ${field.unit}` : '';
  return display !== null && display !== undefined && String(display) !== v ? `${v}${unit} → ${display}` : `${v}${unit}`;
}

/**
 * 缺參數表單 → 按 Action 分的 inputs：{ ACT-0004: { sku, warehouse } }。表單欄位名是 「Action ID:入參名」，
 * 「null:Action ID:入參名」是勾選了 null。needInputs 給出契約：對象和陣列按 JSON 讀，不符合時拋錯。
 */
export function needInputsPayload(values, needInputs = []) {
  const out = {};
  for (const [k, raw] of Object.entries(values || {})) {
    const i = k.indexOf(':');
    if (i < 1 || k.startsWith('null:')) continue;
    const id = k.slice(0, i);
    const name = k.slice(i + 1);
    const def = needInputs.find(n => n.actionId === id)?.missing.find(m => m.name === name) || { name };
    const v = parseInput(def, raw, values[`null:${k}`] === true);
    if (v !== undefined) (out[id] ||= {})[name] = v;
  }
  return out;
}

/** SQL 模板的即時檢查（保存時服務端還會再查一次）：單條、只讀、有 LIMIT 且不超過上限、{input.x} 不放在引號裡。 */
export function sqlChecks(sql, maxRows = 20) {
  const s = String(sql || '');
  const body = s.replace(/'(?:[^']|'')*'/g, "''").replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').trim().replace(/;\s*$/, '');
  const limit = /\bLIMIT\s+(\d+)(?:\s*,\s*(\d+)|\s+OFFSET\s+\d+)?\s*$/i.exec(body);
  const n = limit ? Number(limit[2] ?? limit[1]) : null;
  return [
    { ok: !!body && !body.includes(';'), text: t('單條語句') },
    { ok: /^(SELECT|WITH)\b/i.test(body) && !/\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE|CALL|EXEC|LOAD|INTO\s+OUTFILE|LOCK)\b/i.test(body), text: t('只讀查詢') },
    { ok: n !== null && n <= maxRows, text: n === null ? t('要有 LIMIT') : t('LIMIT {n}（上限 {max}）', { n, max: maxRows }) },
    { ok: !/'[^']*\{input\.[A-Za-z_]\w*\}[^']*'/.test(s), text: t('參數不放在引號裡') }
  ];
}

/** 模板引用的調用者入參名（{input.x}）。 */
export const inputRefsOf = value => [...new Set([...JSON.stringify(value ?? '').matchAll(/\{input\.([A-Za-z_]\w*)\}/g)].map(m => m[1]))];

/** 代入示例後的 SQL：{input.x} 換成字面量（數字原樣，其餘加引號），{locator.x} 換成示例客體的分組。 */
export function sqlExample(sql, examples = {}, groups = {}, defs = []) {
  return String(sql || '').replace(/\{(input|locator)\.([A-Za-z_]\w*)\}/g, (all, root, name) => {
    if (root === 'locator') return groups && name in groups ? groups[name] : all;
    const v = examples[name];
    if (v === undefined || v === '') return all;
    const def = defs.find(d => d.name === name);
    if ((def?.type === 'integer' || def?.type === 'number') && Number.isFinite(Number(v))) return String(Number(v));
    if (def?.type === 'list') return String(v).split(/[,，\s]+/).filter(Boolean).map(x => `'${x.replace(/'/g, "''")}'`).join(', ');
    return `'${String(v).replace(/'/g, "''")}'`;
  });
}

// ------------------------------------------------------------------ 實時取值卡片
const isNum = v => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));
const isEmpty = v => v === null || v === undefined || v === '' || v === '—';

/** 長文字的方框：等寬字、保留換行和縮排、限高捲動，複製得到原文。瀏覽器會吃掉 <pre> 後面的第一個換行，所以先補一個。 */
export function valueBlock(text) {
  return `<div class="value-block"><div class="value-bar"><span>${esc(t('{n} 行', { n: text.split('\n').length }))}</span><button type="button" class="text-btn" data-op="copyValue">${esc(t('複製'))}</button></div><pre tabindex="0">\n${esc(text)}</pre></div>`;
}

/** 表格的一格：短值不折行，一句話折行，長文字放進限高的方框。html 是短值的內容。 */
export function valueCell(value, html = esc(cellText(value)), cls = '') {
  const view = valueView(value);
  if (isBlock(view)) return `<td class="wrap"><pre class="cell-block" tabindex="0">\n${esc(view.text)}</pre></td>`;
  return `<td class="${[view.kind === 'line' ? 'wrap' : '', cls].filter(Boolean).join(' ')}">${html}</td>`;
}

/** 結果表格：整列都是數字時，表頭和內容一起靠右。head 是表頭 HTML，格子是 { value, html }。 */
function gridHtml(head, rows) {
  const num = head.map((_, c) => rows.some(r => !isEmpty(r[c].value)) && rows.every(r => isEmpty(r[c].value) || isNum(r[c].value)));
  return `<div class="table-scroll"><table class="value-grid"><thead><tr>${head.map((h, c) => `<th${num[c] ? ' class="numeric"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((x, c) => valueCell(x.value, x.html, num[c] ? 'numeric' : '')).join('')}</tr>`).join('')}</tbody></table></div>`;
}

const params = inputs => Object.entries(inputs || {}).filter(([k]) => !k.startsWith('_')).map(([k, v]) => `<code>${esc(k)}=${esc(inputText(v))}</code>`).join(' ');
const runLinkHtml = s => (s?.runId ? (s.portalUrl ? `<a href="${esc(s.portalUrl)}" target="_blank" rel="noopener">${esc(t('RPA 運行 {id}', { id: s.runId }))}</a>` : esc(t('RPA 運行 {id}', { id: s.runId }))) : '');

function rtFoot(rt) {
  return `<div class="rt-foot">${Object.keys(rt.inputs || {}).length ? `<span>${esc(t('參數'))} ${params(rt.inputs)}</span>` : ''}${rt.fetchedAt ? `<span>${esc(rt.cached ? t('{sec} 秒內的結果，取於 {at}', { sec: rt.cacheSec || 60, at: fmtTime(rt.fetchedAt) }) : t('取於 {at}', { at: fmtTime(rt.fetchedAt) }))}</span>` : ''}${rt.observedAt ? `<span>${esc(t('數據時間 {at}', { at: fmtTime(rt.observedAt) }))}</span>` : ''}${rt.source?.pipeline ? `<span>${esc(t('來源 {name}', { name: rt.source.pipeline }))}</span>` : ''}${runLinkHtml(rt.source) ? `<span>${runLinkHtml(rt.source)}</span>` : ''}${rt.executionId ? `<span><button type="button" class="text-btn" data-op="showExecution" data-id="${esc(rt.executionId)}">${esc(rt.executionId)}</button></span>` : ''}</div>`;
}

function rtTable(rt) {
  const fields = rt.fields || [];
  const rows = (rt.rows || []).slice(0, 10);
  // 只有一行、又有長文字（例如 SHOW CREATE TABLE）：按一條記錄顯示，不擠在表格的一格裡
  if (rows.length === 1 && !(rt.rowCount > 1) && fields.some(f => isBlock(valueView(rows[0][f.name], f.type)))) return rtRecord({ ...rt, record: rows[0], display: rt.display?.[0], primary: null });
  const head = fields.map(f => `${esc(f.label || f.name)}${f.unit ? ` <span class="muted">${esc(f.unit)}</span>` : ''}`);
  const cells = rows.map((row, i) => fields.map(f => {
    const text = cellText(row[f.name], { ...f, unit: null }, rt.display?.[i]?.[f.name]);
    return { value: text === cellText(row[f.name]) ? row[f.name] : text, html: esc(text) };
  }));
  const more = rt.rowCount > rows.length ? `<p class="muted small rt-more">${esc(t('共 {n} 行，這裡顯示前 {m} 行', { n: rt.rowCount, m: rows.length }))}${rt.truncated ? esc(t('；超過行數上限的沒有返回')) : ''}</p>` : '';
  return gridHtml(head, cells) + more;
}

function rtRecord(rt) {
  const fields = rt.fields || [];
  const rec = rt.record || {};
  const disp = rt.display && !Array.isArray(rt.display) ? rt.display : {};
  const pname = rt.primary?.field || fields[0]?.name;
  const pf = fields.find(f => f.name === pname);
  const pv = pf ? rec[pf.name] : rt.value;
  const mapped = disp[pname] !== undefined && String(disp[pname]) !== String(pv);
  const view = valueView(disp[pname] ?? pv, mapped ? null : pf?.type);
  const raw = mapped ? valueView(pv) : null;
  const unit = pf?.unit ? ` <small class="unit">${esc(pf.unit)}</small>` : '';
  const size = view.kind === 'line' ? ' line' : textWidth(view.text) > 16 ? ' mid' : '';
  const value = isBlock(view) ? valueBlock(view.text) : `<div class="v${size}">${esc(view.text)}${unit}</div>`;
  const primary = `<div class="rt-primary"><small class="muted">${esc(pf?.label || pf?.name || rt.label || t('值'))}${isBlock(view) ? unit : ''}</small>${value}${raw ? (isBlock(raw) ? valueBlock(raw.text) : `<span class="code">${esc(raw.text)}</span>`) : ''}</div>`;
  const rest = fields.filter(f => f !== pf);
  const views = new Map(rest.map(f => [f, valueView(rec[f.name], f.type)]));
  const wide = isBlock(view) || (raw && isBlock(raw)) || [...views.values()].some(isBlock);
  const item = f => (isBlock(views.get(f)) ? `<dt class="full">${esc(f.label || f.name)}</dt><dd class="full">${valueBlock(views.get(f).text)}</dd>` : `<dt>${esc(f.label || f.name)}</dt><dd>${esc(cellText(rec[f.name], f, disp[f.name]))}</dd>`);
  return `<div class="rt-body${rest.length && !wide ? '' : ' single'}">${primary}${rest.length ? `<dl class="rt-fields">${rest.map(item).join('')}</dl>` : ''}</div>`;
}

/** 一個實時取值的卡片（§6.4 的結果）。 */
export function realtimeCard(rt) {
  const fin = rt.terminal !== false && rt.state !== 'accepted' && rt.state !== 'submitted' && rt.state !== 'running';
  const color = rt.error ? 'red' : !fin ? 'blue' : rt.empty ? 'amber' : 'green';
  const head = `<div class="rt-head"><strong>${esc(rt.name || rt.actionId)}</strong><span class="mono muted">${esc(rt.actionId)}</span>${pill(rt.stateName || (rt.error ? t('取值失敗') : fin ? t('已取到') : t('執行中')), color)}${rt.cached ? pill(t('快取'), '') : ''}<span class="grow"></span>${rt.cite ? `<span class="cite-rt">${esc(rt.cite)}</span>` : ''}</div>`;
  let body;
  if (rt.error) body = `<div class="rt-msg"><p class="notice warn">${esc(rt.error)}</p><p class="muted small">${esc(t('取值失敗時不給數字；請稍後再試，或看執行記錄裡的原因。'))}</p></div>`;
  else if (!fin) body = `<div class="rt-msg"><span class="spin" aria-hidden="true"></span> ${esc(t('{state}：RPA 一般要 30～120 秒，關掉頁面不影響執行', { state: rt.stateName || t('執行中') }))}</div>`;
  else if (rt.empty) body = `<div class="rt-msg"><p>${esc(t('查無資料：查詢成功，但沒有符合條件的數據'))}</p></div>`;
  else if (rt.purged) body = `<div class="rt-msg muted">${esc(t('數值只保留 24 小時，已清除；共 {n} 行', { n: rt.rowCount ?? 0 }))}</div>`;
  else if (rt.shape === 'table') body = rtTable(rt);
  else body = rtRecord(rt);
  return `<div class="rt-card">${head}${body}${rtFoot(rt)}</div>`;
}

export const realtimeCards = list => (list || []).map(realtimeCard).join('');

// ------------------------------------------------------------------ 取值規劃、缺參數、進度
const SOURCE_TEXT = { given: tk('調用者給的'), question: tk('來自問題'), object: tk('來自客體'), file: tk('來自附件'), enum: tk('來自可選值'), default: tk('預設值') };
const sourceText = s => (s ? `${t(SOURCE_TEXT[s.source] || s.source)}${s.via ? ` ${s.via}` : ''}` : '');

function reasonText(r) {
  if (r.type === 'format') return t('格式命中 {label}：{value}', { label: r.label, value: inputText(r.value) });
  if (r.type === 'input') return t('找到 {label}：{value}（{source}）', { label: r.label, value: inputText(r.value), source: sourceText(r) });
  if (r.type === 'object') return t('問題提到客體 {name}', { name: r.name });
  if (r.type === 'keyword') return t('關鍵詞 {words}', { words: r.words.join(t('、')) });
  if (r.type === 'question') return t('和示例問題相近（{n} 個詞）', { n: r.overlap });
  return '';
}

/** 取值規劃：為什麼選了（或沒選）每個候選、抽出了哪些參數、從哪裡來。 */
export function planHtml(plan) {
  if (!plan?.candidates?.length) return `<p class="muted small">${esc(plan?.available ? t('問題不像動態問題，沒有取值') : t('命中的主體沒有可用的取值 Action'))}</p>`;
  const method = plan.method === 'llm' ? t('模型挑選') : t('規則打分');
  return `<p class="muted small">${esc(t('挑選方式：{method}', { method }))}</p>${plan.candidates.map(c => `<div class="plan-row ${c.picked ? '' : 'off'}"><div><strong>${esc(c.name)}</strong> <span class="mono muted">${esc(c.actionId)}</span>${c.objectName ? ` <span class="muted">· ${esc(c.objectName)}</span>` : ''}</div><div>${c.picked ? pill(t('已選'), 'green') : pill(t('未選'))} <span class="score ${c.picked ? 'hi' : ''}">${esc(t('{n} 分', { n: c.score }))}</span></div><div class="why">${[...(c.reasons || []).map(reasonText), c.llmReason ? t('模型：{reason}', { reason: c.llmReason }) : ''].filter(Boolean).map(esc).join(t('；')) || esc(t('沒有找到依據'))}${(c.missing || []).length ? ` · <b>${esc(t('缺 {list}', { list: c.missing.join(t('、')) }))}</b>` : ''}</div></div>`).join('')}`;
}

/** 缺參數：找到的打勾，缺的列出可選值（客體與附件合併去重），選好後帶上參數重問。 */
export function needInputsHtml(needInputs) {
  return `<div class="need-box"><p><strong>${esc(t('需要補充參數'))}</strong> <span class="muted small">${esc(t('這是動態值，要實時取值；選好後按「帶上參數重問」'))}</span></p>${needInputs.map(n => `<div class="need-action"><p class="small"><strong>${esc(n.name)}</strong> <span class="mono muted">${esc(n.actionId)}</span></p>${Object.entries(n.found || {}).map(([k, v]) => `<div class="row"><span class="lbl ok">✓ ${esc(k)}</span><span><code>${esc(inputText(v))}</code></span></div>`).join('')}${n.missing.map(m => {
    const opts = m.options || [];
    const files = (m.from || []).filter(f => f.type === 'file');
    const src = [...files.map(f => t('選項來自《{name}》v{v}', { name: f.name, v: f.version })), ...(m.from || []).filter(f => f.type === 'objects').map(f => t('已登記的{category}客體 {n} 個', { category: tv(f.category), n: f.count }))].join(t('；'));
    const ctl = opts.length ? select(`${n.actionId}:${m.name}`, [['', t('請選擇')], ...opts.map(o => [o.value, o.label && o.label !== String(o.value) ? `${o.label}（${o.value}）` : String(o.value)])], '', `aria-label="${esc(m.label)}"`) : isContract(m) ? inputControl(m, '', `${n.actionId}:${m.name}`) : input(`${n.actionId}:${m.name}`, '', `placeholder="${esc(m.example || m.pattern || '')}" aria-label="${esc(m.label)}"`);
    const notes = contractNotes(m).join(t('，'));
    return `<div class="row"><span class="lbl">${esc(m.label)}</span><span>${ctl}${src || notes ? `<span class="src">${esc(src || notes)}</span>` : ''}</span></div>`;
  }).join('')}</div>`).join('')}<div class="actions"><button type="button" class="button primary" id="need-ask">${esc(t('帶上參數重問'))}</button></div></div>`;
}

const STEPS = [['accepted', tk('已受理')], ['submitted', tk('排隊中')], ['running', tk('執行中')], ['compose', tk('組織答案')]];
/** 取值進行中：進度條（已受理 → 排隊中 → 執行中 → 組織答案）、已等多久、RPA 運行連結。 */
export function fetchingHtml(realtime, startedAt) {
  const pending = (realtime || []).filter(r => r.terminal === false);
  const order = ['accepted', 'submitted', 'running'];
  const at = pending.length ? Math.min(...pending.map(r => Math.max(0, order.indexOf(r.state)))) : 3;
  const sec = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  const steps = STEPS.map(([k, label], i) => `${i ? `<span class="bar ${i <= at ? 'done' : ''}"></span>` : ''}<span class="st ${i < at ? 'done' : i === at ? 'now' : ''}"><i>${i < at ? '✓' : i + 1}</i>${esc(t(label))}</span>`).join('');
  return `<div class="fetch-box"><div class="t"><span class="spin" aria-hidden="true"></span><strong>${esc(t('正在實時取值'))}</strong><span class="muted">${esc(t('已等 {n} 秒', { n: sec }))}</span>${pending.map(r => `<span>${esc(r.name)}${runLinkHtml(r.source) ? ` · ${runLinkHtml(r.source)}` : ''}</span>`).join('')}</div><div class="steps-line">${steps}</div><p class="hint">${esc(t('RPA 一般要 30～120 秒，關掉頁面不影響執行。下面先顯示不需要實時數據的部分，取到值後自動換成完整答案。'))}</p></div>`;
}

// ------------------------------------------------------------------ 調用對話框（消費者也能用）
/** 等一個取值執行到終態（invoke 返回 202 時）。 */
async function pollExecution(id, onUpdate) {
  for (;;) {
    await new Promise(r => setTimeout(r, 2000));
    if (!$('#dialog').open) return null;
    const e = await get(`/api/v1/action-executions/${id}`);
    const rt = e.realtime;
    onUpdate(rt);
    if (e.terminal) return rt;
  }
}

/** 對象和陣列用 JSON 編輯框，長文字用多行框（換行和空白照樣送出）；可以是 null 的另外有一個勾選框。 */
const nativeBox = (d, value, attrs) => textareaHtml(isStructured(d) ? 'code fe-json' : 'code', value, isStructured(d) ? Math.min(10, Math.max(3, String(value).split('\n').length)) : 2, `placeholder="${esc(d.example !== undefined && d.example !== null ? editText(d.example) : isStructured(d) ? (d.type === 'array' ? '[1, 2]' : '{"a": 1}') : d.pattern || '')}" aria-label="${esc(d.label || d.name)}" ${attrs}`);
const textareaHtml = (cls, value, rows, attrs) => `<textarea class="${cls} fe-native" rows="${rows}" spellcheck="false" ${attrs}>\n${esc(value)}</textarea>`;
const nullBox = attrs => `<label class="fe-null"><input type="checkbox" ${attrs}> null</label>`;

function inputControl(d, value = '', name = d.name) {
  const box = d.nullable ? nullBox(`name="${esc(`null:${name}`)}"`) : '';
  if (isNative(d)) return `${nativeBox(d, value, `name="${esc(name)}"`)}${box}`;
  return `${scalarControl(d, value, name)}${box}`;
}
function scalarControl(d, value, name) {
  const opts = d.options || [];
  if (opts.length) return select(name, [['', d.required ? t('請選擇') : t('（不填）')], ...opts.map(o => [o.value, o.label && o.label !== String(o.value) ? `${o.label}（${o.value}）` : String(o.value)])], value);
  return input(name, value ?? '', `placeholder="${esc(d.example || d.pattern || '')}" spellcheck="false"`);
}

/**
 * 調用取值 Action：參數用目錄裡的可選值（客體、附件、枚舉）；結果顯示成卡片。
 * opts.trial 負責人試取值（POST trial-fetch，記錄標 dryRun）；opts.objectId 指定客體。
 */
export async function invokeDialog(id, { trial = false, objectId = null } = {}) {
  let entry = trial ? null : (await get('/api/v1/actions/catalog')).find(x => x.id === id);
  if (!entry) {
    const a = (await get('/api/v1/actions')).find(x => x.id === id);
    if (!a) throw new Error(t('找不到 Action {id}', { id }));
    entry = { id: a.id, name: a.name, description: a.description, inputs: (a.inputs || []).map(d => ({ ...d, label: d.label || d.name, options: d.enum ? d.enum.map(v => ({ value: v, label: d.labels?.[v] || String(v) })) : null })), objects: [], async: !!a.rpa };
    if (a.rpa || (a.inputs || []).some(d => d.from || d.fromObjects)) {
      const objs = await get('/api/v1/objects?status=在用').catch(() => []);
      entry.objects = objs.filter(o => (o.actionIds || []).includes(id)).map(o => ({ id: o.id, name: o.name, locator: o.locator }));
      if (trial && !entry.objects.length) entry.objects = objs.filter(o => !a.objectKinds?.length || a.objectKinds.includes(o.kind)).slice(0, 50).map(o => ({ id: o.id, name: o.name, locator: o.locator }));
    }
  }
  const objField = entry.objects?.length > 1 || (trial && entry.objects?.length) ? field(t('客體'), select('_object', [['', t('請選擇')], ...entry.objects.map(o => [o.id, `${o.name}${o.locator ? `（${o.locator}）` : ''}`])], objectId || '')) : '';
  const fields = (entry.inputs || []).map(d => field(`${d.label || d.name}${d.required ? '' : t('（選填）')}`, inputControl(d, d.example !== undefined && d.example !== null && trial ? (isNative(d) ? editText(d.example) : d.example) : ''), [...contractNotes(d), d.pattern ? t('格式 {pattern}', { pattern: d.pattern }) : ''].filter(Boolean).join(t('，')))).join('');
  const lead = trial ? t('試取值：走一遍完整流程（RPA 會真的派發一次運行），記錄標「試取值」，不進快取。') : t('{name}：實時讀取，不使用任何存儲值。', { name: entry.name });
  modal(trial ? t('試取值 {id}', { id }) : t('調用取值 Action {id}', { id }), `<p class="notice">${esc(lead)}</p>${objField}${fields || `<p class="muted">${t('此 Action 沒有輸入參數。')}</p>`}<div id="invoke-result" class="stack"></div>`, {
    label: trial ? t('試取值') : t('調用'),
    run: async () => {
      const el = name => $(`#dialog-content [name="${CSS.escape(name)}"]`);
      const _object = el('_object')?.value;
      const inputs = {};
      for (const d of entry.inputs || []) {
        const v = parseInput(d, el(d.name)?.value ?? '', !!el(`null:${d.name}`)?.checked);
        if (v !== undefined) inputs[d.name] = v;
      }
      const box = $('#invoke-result');
      box.innerHTML = `<p class="muted">${esc(t('取值中…'))}</p>`;
      const r = await api('POST', trial ? `/api/v1/actions/${id}/trial-fetch` : `/api/v1/actions/${id}/invoke`, { inputs, objectId: _object || objectId || null, wait: 5 });
      const data = r.data;
      const show = rt => { if ($('#invoke-result')) $('#invoke-result').innerHTML = `${realtimeCard(rt)}${data.sql ? `<details class="rt-sql"><summary>${esc(t('代入後的 SQL'))}</summary><pre class="mono-block">${esc(data.sql)}</pre></details>` : ''}`; };
      if (data.executionId && data.realtime && !data.realtime.terminal) {
        show(data.realtime);
        pollExecution(data.executionId, show).catch(err => showError(err, $('#dialog-content')));
      } else show(data.realtime || data);
      return true;
    }
  });
}

/** 主體、客體頁的「實時查詢」：能用的取值 Action 和調用（負責人另有試取值）。 */
export function realtimeSectionHtml(actions, { owner = false } = {}) {
  const list = (actions || []).filter(a => a.kind === '取值');
  if (!list.length) return '';
  return `<div class="rt-section">${list.map(a => `<div class="library-item"><div><strong>${esc(a.name)}</strong><span class="cell-sub">${esc(a.id)}${a.enabled === false ? ` · ${esc(t('未啟用'))}` : ''}${a.answers?.questions?.[0] ? ` · ${esc(t('例如：{q}', { q: a.answers.questions[0] }))}` : ''}</span></div><div class="cell-actions">${a.enabled !== false ? `<button class="button" data-op="invoke" data-id="${esc(a.id)}">${esc(t('實時取值'))}</button>` : ''}${owner ? `<button class="text-btn" data-op="trialFetch" data-id="${esc(a.id)}">${esc(t('試取值'))}</button>` : ''}</div></div>`).join('')}</div>`;
}

// ------------------------------------------------------------------ 取值 Action 編輯器（RPA）
const FETCH_NOTE = tk('按下按鈕表示：查詢不改數據；返回的欄位可以給能調用這個 Action 的人看；問題裡的內容只會填進宣告過格式的參數位。確認人和時間會記在 Action 上。');
const TYPE_OPTIONS = [['string', tk('文字')], ['integer', tk('整數')], ['number', tk('數字')], ['boolean', tk('是或否')], ['date', tk('日期')], ['list', tk('清單')], ['object', tk('對象')], ['array', tk('陣列')]];
const FIELD_TYPE_OPTIONS = [['string', tk('文字')], ['number', tk('數字')], ['integer', tk('整數')], ['date', tk('日期')], ['datetime', tk('時間')], ['text', tk('長文字')]];
const SHAPE_OPTIONS = [['record', tk('一條記錄')], ['table', tk('表格（多行）')], ['value', tk('單個值')]];
const RULES = [['equals', tk('等於')], ['nonEmpty', tk('非空')], ['', tk('不檢查')]];
const isSqlName = (name, value) => /^sql(text)?$/i.test(name) || /^\s*(SELECT|WITH)\b/i.test(String(value || ''));
const codesText = codes => Object.entries(codes || {}).map(([k, v]) => `${k}=${v}`).join('; ');
const parseCodes = s => Object.fromEntries(String(s || '').split(/[;；\n]+/).map(x => x.split(/[=＝]/)).filter(p => p.length >= 2 && p[0].trim() && p.slice(1).join('=').trim()).map(p => [p[0].trim(), p.slice(1).join('=').trim()]));
const splitList = s => String(s || '').split(/[\n,，、]+/).map(x => x.trim()).filter(Boolean);
/** 返回欄位的預設勾選：已宣告的欄位勾上；Action 還沒宣告欄位時，非 SQL 場景的出參全部勾上（SQL 場景等試取值後再選）。 */
export const fieldOn = (name, declared = [], sqlName = null) => declared.some(f => f.name === name) || (!sqlName && !declared.length);

/**
 * 新建、修改 RPA 取值 Action，也用於把校驗 Action 轉成取值（mode = convert，同一個 ID）。
 *   base: 場景草稿、已登記的 Action，或 convert-plan 返回的轉換後內容
 *   operation 管道登記的「決定調用什麼」的入參名（rpa.operationInputs）
 *   onSaved(saved) 保存後回調（轉換時用來打開下一個）
 *   origin、carry 只在進階 JSON 帶回表單時用：重新打開前的 base 和試取值的狀態
 */
export async function fetchEditor(ctx, opts) {
  const { mode = 'create', base, pipelineId, sceneId, sceneName, revision, contract, problems = [], notes = [], operation = [], onSaved = null, origin = opts.base, carry = {} } = opts;
  const kinds = ctx.schema()?.objectCategories?.數字?.kinds || ['數據表'];
  const kind = base.objectKinds?.[0] || (kinds.includes('數據表') ? '數據表' : kinds[0]);
  const outputs = contract.outputs || {};
  const cInputs = contract.inputs || {};
  const sqlName = base.rpa?.sqlInput || Object.keys(cInputs).find(k => isSqlName(k, base.rpa?.inputs?.[k])) || null;
  const defsBy = new Map((base.inputs || []).map(d => [d.name, d]));
  const res = base.result || { shape: sqlName ? 'table' : 'record', maxRows: 20, fields: [] };
  const guardBy = new Map((base.check?.expect || []).map(e => [e.output, e]));
  const reviewedSame = mode === 'edit' && origin.kind === '取值' && origin.review?.readOnly === true && origin.rpa?.revision === revision.number;
  const st = { trialColumns: [], defText: new Map(), ...carry, fieldNames: [...new Set([...(res.fields || []).map(f => f.name), ...(sqlName ? [] : Object.keys(outputs).filter(n => !guardBy.has(n) || !(guardBy.get(n).equals !== undefined)))])] };
  const fieldBy = new Map((res.fields || []).map(f => [f.name, f]));
  const title = mode === 'create' ? t('新建取值 Action · {scene} v{n}', { scene: sceneName || sceneId, n: revision.number }) : mode === 'convert' ? t('{id} 轉成取值 · v{n}', { id: base.id, n: revision.number }) : mode === 'adopt' ? t('修改 {id} 並採用 v{n}', { id: base.id, n: revision.number }) : t('修改 {id}', { id: base.id });

  // 陣列和對象用 JSON 編輯；其餘照舊是一行文字
  const jsonNames = Object.keys(cInputs).filter(name => name !== sqlName && usesJson(cInputs[name], base.rpa?.inputs?.[name]));
  const jsonBox = (name, value, holder) => `${textarea(name, editText(value), `class="code fe-json" rows="${Math.min(12, Math.max(2, editText(value).split('\n').length))}" placeholder="${esc(holder)}" spellcheck="false"`)}<span class="field-err" data-err="${esc(name)}" hidden></span>`;
  const holderOf = spec => (spec.default !== undefined && spec.default !== null ? t('留空用預設 {value}', { value: showValue(spec.default) }) : t('必填'));
  const sceneRows = Object.entries(cInputs).map(([name, spec]) => {
    const value = base.rpa?.inputs?.[name];
    const ctl = jsonNames.includes(name) ? `${jsonBox(`in:${name}`, value, holderOf(spec))}<span class="cell-sub ed-example" data-for="${esc(name)}"></span>` : name === sqlName
      ? `${textarea(`in:${name}`, value ?? '', 'class="code fe-sql" rows="6" spellcheck="false"')}<div class="sql-checks" id="fe-sql-checks"></div><div class="sql-render" id="fe-sql-render"></div>`
      : `${input(`in:${name}`, value ?? '', `placeholder="${esc(holderOf(spec))}" spellcheck="false"`)}<span class="cell-sub ed-example" data-for="${esc(name)}"></span>`;
    return `<tr><td class="mono">${esc(name)}${name === sqlName ? ` ${pill('SQL', 'blue')}` : ''}<span class="cell-sub">${esc(specText(spec))}</span></td><td class="wrap muted">${esc(spec.description || '')}</td><td class="ed-val">${ctl}</td></tr>`;
  });
  // 允許的組合：通用入口用它限定審閱過的幾種調用
  const combos = base.rpa?.combinations;
  const comboHtml = !sqlName || combos || operation.length ? `<details class="fe-combos" ${combos || operation.length ? 'open' : ''}><summary>${esc(t('允許的組合（選填，JSON）'))}</summary><p class="fe-hint">${operation.length ? `${esc(t('這個場景登記了決定調用什麼的入參：{list}。它們只能寫固定值；要讓調用者選，就在這裡逐組列出審閱過的值。', { list: operation.join(t('、')) }))}<br>` : ''}${esc(t('每一組寫幾個場景入參和它們的值，例如 [{"method": "findByKey", "resultPath": "/data/label"}]。代入後的入參要整組等於其中一組，否則不派發。'))}</p>${jsonBox('combinations', combos, t('留空不限定'))}</details>` : '';
  const guardNames = guardOutputs(outputs, guardBy);
  const guardRows = guardNames.map(name => {
    const g = guardBy.get(name);
    const rule = g ? (g.nonEmpty ? 'nonEmpty' : 'equals') : '';
    return `<tr><td class="mono">${esc(name)}</td><td class="wrap muted">${esc(outputs[name]?.description || '')}</td><td>${select(`rule:${name}`, RULES.map(([v, l]) => [v, t(l)]), rule, 'class="ed-rule"')}</td><td class="ed-val"><input name="eq:${esc(name)}" value="${esc(g && !g.nonEmpty ? g.equals : '')}" ${rule === 'equals' ? '' : 'hidden'} spellcheck="false"></td></tr>`;
  });

  const html = `<div class="ed-root fe-root">${problems.length ? `<div class="notice warn"><ul class="problem-list">${problems.map(p => `<li class="${p.level}">${esc(p.text)}</li>`).join('')}</ul></div>` : ''}${notes.length ? `<div class="notice"><ul class="problem-list">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
    <div class="ed-section"><h4 class="dialog-h">${esc(t('1. 基本'))}</h4>
      <div class="field-pair">${field(t('名稱'), input('name', base.name || '', `placeholder="${esc(t('例如：按補貨單號查明細'))}"`))}${field(t('適用的客體種類'), select('objectKind', [...new Set([...kinds, kind])].map(k => [k, tv(k)]), kind))}</div>
      <div class="field-pair">${field(t('說明（選填）'), input('description', base.description || ''))}${field(t('誰可以調用'), select('permission', ['consumer', 'contributor', 'owner'].map(r => [r, ctx.mapText(ctx.ROLE_TEXT, r)]), base.kind === '取值' ? base.permission || 'consumer' : 'consumer'))}</div>
      <div class="field-pair fe-top">${field(t('能回答的問題（一行一個，2～5 個）'), textarea('questions', (base.answers?.questions || []).join('\n'), `rows="3" placeholder="${esc(t('例如：補貨單 RO2026121800012 到哪一步了？'))}"`))}${field(t('關鍵詞（逗號分隔）'), input('keywords', (base.answers?.keywords || []).join('，'), `placeholder="${esc(t('例如：補貨單，狀態，進度'))}"`))}</div></div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('2. 客體定位怎麼拆'))}</h4>
      <div class="field-pair">${field(t('定位格式（正則）'), input('pattern', base.locator?.pattern || '', 'class="mono" spellcheck="false"'))}${field(t('定位示例'), input('example', base.locator?.example || '', 'spellcheck="false"'))}</div>
      <div class="ed-groups" id="ed-groups"></div></div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('3. 查詢：每次提交給 RPA 的入參'))}</h4>
      <p class="fe-hint">${esc(t('值可以寫 {input.x}（調用者給的參數）、{locator.x}（客體定位）或固定值。SQL 裡的 {input.x} 由知識庫轉成字面量，不要加引號。'))}${jsonNames.length ? `<br>${esc(t('陣列和對象用 JSON 寫，變量放在引號裡，例如 [["{input.key}"]]；引號裡只有一個變量時保留它原來的型別。留空用場景的預設值，要傳空的就寫 [] 或 {}。'))}` : ''}</p>
      ${sceneRows.length ? `<div class="table-scroll"><table class="ed-table"><thead><tr><th>${esc(t('入參'))}</th><th>${esc(t('說明'))}</th><th>${esc(t('值'))}</th></tr></thead><tbody>${sceneRows.join('')}</tbody></table></div>` : `<p class="muted">${esc(t('這個場景沒有入參'))}</p>`}${comboHtml}</div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('4. 調用者入參'))}</h4>
      <p class="fe-hint">${esc(t('從第 3 步引用到的 {input.x} 自動列出。每個入參要有格式、可選值或來源，問題裡的文字才不會直接進入查詢。'))}<br>${esc(t('對象、陣列和寫了最長字數的文字由調用者原樣給，不轉型、不去重、不去空白：對象和陣列在 schema 裡寫清楚允許的欄位和上限。清單照舊轉成文字並去重，最多 50 個。'))}</p>
      <div id="fe-inputs"></div></div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('5. 返回什麼'))}</h4>
      <div class="field-pair">${field(t('形狀'), select('shape', SHAPE_OPTIONS.map(([v, l]) => [v, t(l)]), res.shape))}${field(t('最多行數（不超過 200）'), input('maxRows', res.maxRows || 20, 'type="number" min="1" max="200"'))}</div>
      <p class="fe-hint">${esc(t('只返回勾選的欄位。SQL 場景先存為草稿、試取值，再從返回的列名生成欄位。'))}</p>
      <div id="fe-fields"></div>
      <div class="cell-actions"><button type="button" class="text-btn" id="fe-add-field">${esc(t('加一個欄位'))}</button><button type="button" class="text-btn" id="fe-from-trial" hidden>${esc(t('用試取值的列名生成欄位'))}</button></div></div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('6. 守衛'))}</h4>
      <p class="fe-hint">${esc(t('對不上就不返回數據：用「等於」核對回顯的環境、庫名、表名，確認查的就是這個客體。查無資料是有效的結果，數據欄位不要設「非空」。'))}</p>
      ${guardRows.length ? `<div class="table-scroll"><table class="ed-table"><thead><tr><th>${esc(t('出參'))}</th><th>${esc(t('說明'))}</th><th>${esc(t('規則'))}</th><th>${esc(t('期望值'))}</th></tr></thead><tbody>${guardRows.join('')}</tbody></table></div>` : ''}</div>
    <div class="ed-section"><h4 class="dialog-h">${esc(t('7. 試取值與試問'))}</h4>
      <div class="trial"><div class="trial-top" id="fe-trial-inputs"></div><div id="fe-trial-out"></div>
      <div class="trial-ask">${esc(t('試問'))} <input id="fe-ask-q" placeholder="${esc(t('填一個示例問題，看問答會不會選中這個 Action'))}"><button type="button" class="button small" id="fe-ask">${esc(t('試問'))}</button><span id="fe-ask-out" class="small"></span></div></div></div>
    <details class="ed-adv" id="ed-adv"><summary>${esc(t('進階：直接編輯 JSON'))}</summary>${textarea('json', '', 'class="code" spellcheck="false" rows="14"')}</details></div>`;

  const root = () => $('#dialog-content .fe-root');
  const val = n => root()?.querySelector(`[name="${CSS.escape(n)}"]`)?.value ?? '';
  const checked = n => !!root()?.querySelector(`[name="${CSS.escape(n)}"]`)?.checked;
  const sceneValues = () => Object.fromEntries(Object.keys(cInputs).map(k => [k, val(`in:${k}`)]));
  const refs = () => inputRefsOf(sceneValues());

  // 調用者入參表單裡的文字：重畫、換型別時都留著，寫到一半或格式錯誤的 JSON 也不會丟
  const boxOf = name => root()?.querySelector(`[name="${CSS.escape(name)}"]`);
  const startText = d => {
    const from = d.from || (d.fromObjects ? { objects: d.fromObjects } : null);
    const json = isStructured(d);
    return {
      label: d.label || '', type: d.type || 'string', pattern: d.pattern || '', maxLength: String(d.maxLength ?? ''), enum: (d.enum || []).join(','),
      objects: from?.objects || '', file: from?.file || '', match: (from?.match || []).join(','), value: from?.value || '',
      schema: d.schema ? JSON.stringify(d.schema, null, 2) : '', nullable: d.nullable === true,
      when: d.default === undefined ? (d.required === false ? 'skip' : '') : d.default === null ? 'null' : 'value', default: d.default === undefined || d.default === null ? '' : json ? editText(d.default) : String(d.default),
      example: d.example === undefined || d.example === null ? '' : json ? editText(d.example) : String(d.example)
    };
  };
  const textOf = n => {
    if (!st.defText.has(n)) st.defText.set(n, startText(defsBy.get(n) || { name: n }));
    const r = st.defText.get(n);
    if (boxOf(`d.type:${n}`)) for (const f of Object.keys(r)) { const el = boxOf(`d.${f}:${n}`); if (el) r[f] = f === 'nullable' ? el.checked : el.value; }
    return r;
  };
  const drawInputs = () => {
    const names = refs();
    const box = $('#fe-inputs');
    const prev = Object.fromEntries(names.map(n => [n, textOf(n)]));
    if (!names.length) { box.innerHTML = `<p class="muted small">${esc(t('沒有用到 {input.x}：每次查詢都一樣（例如表結構），參數全部來自客體定位和固定值。'))}</p>`; return; }
    box.innerHTML = `<div class="table-scroll"><table class="fe-table"><thead><tr><th>${esc(t('名稱'))}</th><th>${esc(t('標籤'))}</th><th>${esc(t('類型'))}</th><th>${esc(t('格式（正則）'))}</th><th>${esc(t('可選值'))}</th><th>${esc(t('來源'))}</th><th>${esc(t('省略時'))}</th><th>${esc(t('示例'))}</th></tr></thead><tbody>${names.map(n => {
      const r = prev[n];
      const json = isStructured(r);
      const line = `<span class="field-err" data-err="d:${esc(n)}" hidden></span>`;
      const rule = json
        ? `<td colspan="3">${textareaHtml('code fe-json', r.schema, Math.min(12, Math.max(4, r.schema.split('\n').length)), `name="d.schema:${esc(n)}" aria-label="${esc(t('{name} 的 schema', { name: n }))}" placeholder="${esc(r.type === 'array' ? '{"type": "array", "maxItems": 100, "items": {"type": "integer"}}' : '{"type": "object", "additionalProperties": false, "required": ["a"], "properties": {"a": {"type": "string"}}}')}"`)}${line}</td>`
        : `<td>${input(`d.pattern:${n}`, r.pattern, 'class="mono" spellcheck="false"')}${r.type === 'string' ? input(`d.maxLength:${n}`, r.maxLength, `inputmode="numeric" placeholder="${esc(t('最長字數（寫了就逐字傳遞）'))}"`) : ''}${line}</td><td>${input(`d.enum:${n}`, r.enum, `placeholder="${esc(t('逗號分隔'))}"`)}</td><td>${select(`d.objects:${n}`, [['', t('—')], ['物理', tv('物理')], ['數字', tv('數字')], ['制度', tv('制度')]], r.objects)}${input(`d.file:${n}`, r.file, `placeholder="${esc(t('附件 FILE-xxxx'))}" class="mono"`)}${input(`d.match:${n}`, r.match, `placeholder="${esc(t('比對的列'))}"`)}${input(`d.value:${n}`, r.value, `placeholder="${esc(t('取值的列'))}"`)}</td>`;
      const valueBox = (f, value) => (json ? textareaHtml('code fe-json', value, Math.min(8, Math.max(2, value.split('\n').length)), `name="d.${f}:${esc(n)}"`) : input(`d.${f}:${n}`, value, 'spellcheck="false"'));
      const when = [['', t('必填')], ...(isNative({ type: r.type, maxLength: r.maxLength.trim() || null }) && r.when !== 'skip' ? [] : [['skip', t('可以不給')]]), ...(r.type === 'list' ? [] : [['null', t('給 null')]]), ['value', t('給預設值')]];
      const omit = `${select(`d.when:${n}`, when, r.when, `aria-label="${esc(t('省略 {name} 時', { name: n }))}"`)}${r.when === 'value' ? valueBox('default', r.default) : ''}${r.type === 'list' ? '' : `<label class="fe-null"><input type="checkbox" name="d.nullable:${esc(n)}" ${r.nullable || r.when === 'null' ? 'checked' : ''} ${r.when === 'null' ? 'disabled' : ''}> ${esc(t('可以是 null'))}</label>`}`;
      return `<tr data-input="${esc(n)}"><td class="mono">${esc(n)}</td><td>${input(`d.label:${n}`, r.label)}</td><td>${select(`d.type:${n}`, TYPE_OPTIONS.map(([v, l]) => [v, t(l)]), r.type)}</td>${rule}<td>${omit}</td><td>${valueBox('example', r.example)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  };
  /** 表單 → 一個入參的宣告。strict：JSON 寫錯時拋錯（保存、預覽、試取值）；否則當作還沒寫，讓其他地方照常顯示。 */
  function readDef(n, strict = false) {
    const r = textOf(n);
    const old = defsBy.get(n);
    const json = (text, key) => { try { return parseValue(text, `inputs.${n}.${key}`); } catch (e) { if (strict) throw e; return undefined; } };
    const d = { name: n, label: r.label.trim() || null, type: r.type };
    const structured = isStructured(d);
    if (structured) d.schema = json(r.schema, 'schema');
    else {
      const pattern = r.pattern.trim();
      if (pattern) d.pattern = pattern;
      const max = r.maxLength.trim();
      if (max && r.type === 'string') d.maxLength = Number.isFinite(Number(max)) ? Number(max) : max;
      const en = splitList(r.enum);
      if (en.length) d.enum = String(en) === String(old?.enum || []) ? old.enum : en; // 沒改時保留原值（數字不變成文字）
      const objects = r.objects;
      const file = r.file.trim();
      if (objects || file) d.from = { ...(objects ? { objects } : {}), ...(file ? { file, match: splitList(r.match), value: r.value.trim() || null } : {}) };
      if (old?.labels && en.length) d.labels = old.labels;
    }
    const when = r.type === 'list' && r.when === 'null' ? '' : r.when;
    if (r.type !== 'list' && (r.nullable || when === 'null')) d.nullable = true;
    // 用了契約的入參：可以省略就要有預設值，由服務端檢查；舊的入參同時寫了必填和預設值的，保持原樣
    d.required = when === '' || (when === 'value' && !isContract(d) && old?.default !== undefined && old.required !== false);
    if (when === 'null') d.default = null;
    else if (when === 'value') d.default = structured ? json(r.default, 'default') : old && old.default !== undefined && String(old.default) === r.default ? old.default : r.default;
    const example = structured ? json(r.example, 'example') : isNative(d) ? r.example : r.example.trim();
    if (example !== undefined && example !== '') d.example = example;
    return d;
  }
  const defs = (strict = false) => refs().map(n => readDef(n, strict));

  const drawFields = () => {
    const prev = new Map(readFields(true).map(f => [f.name, f]));
    const names = st.fieldNames;
    $('#fe-fields').innerHTML = names.length ? `<div class="table-scroll"><table class="fe-table"><thead><tr><th class="cb">${esc(t('返回'))}</th><th>${esc(t('欄位'))}</th><th>${esc(t('標籤'))}</th><th>${esc(t('類型'))}</th><th>${esc(t('單位'))}</th><th>${esc(t('代碼翻譯（代碼=名稱; …）'))}</th><th class="cb">${esc(t('主值'))}</th><th class="cb">${esc(t('不交給模型'))}</th></tr></thead><tbody>${names.map(n => {
      const f = prev.get(n) || fieldBy.get(n) || { name: n, type: /sql|ddl|create|text/i.test(n) ? 'text' : 'string' };
      const on = prev.has(n) ? prev.get(n).on : fieldOn(n, res.fields || [], sqlName);
      return `<tr class="${on ? '' : 'off'}"><td class="cb"><input type="checkbox" name="f.on:${esc(n)}" ${on ? 'checked' : ''}></td><td class="mono">${esc(n)}</td><td>${input(`f.label:${n}`, f.label || outputs[n]?.description?.slice(0, 40) || '')}</td><td>${select(`f.type:${n}`, FIELD_TYPE_OPTIONS.map(([v, l]) => [v, t(l)]), f.type || 'string')}</td><td>${input(`f.unit:${n}`, f.unit || '')}</td><td>${input(`f.codes:${n}`, codesText(f.codes), 'spellcheck="false"')}</td><td class="cb"><input type="radio" name="f.primary" value="${esc(n)}" ${(res.primary || names[0]) === n ? 'checked' : ''}></td><td class="cb"><input type="checkbox" name="f.private:${esc(n)}" ${f.private ? 'checked' : ''}></td></tr>`;
    }).join('')}</tbody></table></div>` : `<p class="muted small">${esc(t('還沒有欄位：先存為草稿並試取值，再用返回的列名生成；或者手動加一個。'))}</p>`;
    $('#fe-from-trial').hidden = !st.trialColumns.length;
  };
  function readFields(all = false) {
    const out = [];
    for (const n of st.fieldNames) {
      if (!root()?.querySelector(`[name="${CSS.escape(`f.type:${n}`)}"]`)) continue;
      const on = checked(`f.on:${n}`);
      if (!on && !all) continue;
      const f = { name: n, label: val(`f.label:${n}`).trim() || null, type: val(`f.type:${n}`) };
      const unit = val(`f.unit:${n}`).trim();
      if (unit) f.unit = unit;
      const codes = parseCodes(val(`f.codes:${n}`));
      if (Object.keys(codes).length) f.codes = codes;
      if (checked(`f.private:${n}`)) f.private = true;
      const old = fieldBy.get(n);
      if (old?.lookup) f.lookup = old.lookup;
      if (old?.observedAt) f.observedAt = true;
      out.push(all ? { ...f, on } : f);
    }
    return out;
  }

  const collect = () => {
    const inputs = {};
    for (const [name, spec] of Object.entries(cInputs)) {
      if (jsonNames.includes(name)) {
        const v = parseNested(val(`in:${name}`), spec.type, `rpa.inputs.${name}`);
        if (v !== undefined) inputs[name] = v;
        continue;
      }
      const raw = name === sqlName ? val(`in:${name}`) : val(`in:${name}`).trim();
      if (raw.trim() !== '') inputs[name] = name === sqlName ? raw.trim() : typedValue(raw, spec);
    }
    const expect = [];
    for (const name of guardNames) {
      const rule = val(`rule:${name}`);
      if (rule === 'nonEmpty') expect.push({ output: name, nonEmpty: true });
      else if (rule === 'equals') expect.push({ output: name, equals: typedValue(val(`eq:${name}`), outputs[name]) });
    }
    const combinations = parseCombinations(val('combinations'));
    const pattern = val('pattern').trim();
    const fields = readFields();
    const primary = root().querySelector('[name="f.primary"]:checked')?.value;
    return {
      ...(base.id ? { id: base.id } : {}),
      name: val('name').trim(), kind: '取值', pipelineId, description: val('description').trim() || null,
      objectKinds: keptKinds(base, kind, val('objectKind')), permission: val('permission'),
      rpa: { sceneId, revision: revision.number, contentHash: revision.contentHash, loginRole: contract.loginRole || null, inputs, ...(sqlName ? { sqlInput: sqlName } : {}), ...(combinations ? { combinations } : {}) },
      locator: pattern ? { pattern, example: val('example').trim() || null } : null,
      check: { mode: 'exists', expect },
      inputs: defs(true),
      result: { ...Object.fromEntries(['table', 'path', 'output'].filter(k => base.result?.[k]).map(k => [k, base.result[k]])), shape: val('shape'), maxRows: Number(val('maxRows')) || 20, fields, primary: fields.some(f => f.name === primary) ? primary : fields[0]?.name || null },
      answers: { questions: val('questions').split('\n').map(x => x.trim()).filter(Boolean), keywords: splitList(val('keywords')) },
      cacheSec: base.cacheSec ?? 60,
      limits: base.limits || null
    };
  };
  const bodyOf = () => {
    if (!$('#ed-adv').open) return collect();
    try { return JSON.parse(val('json')); } catch (e) { throw new Error(t('JSON 格式錯誤：{message}', { message: e.message })); }
  };
  const save = async ({ enable }) => {
    const body = bodyOf();
    body.review = { readOnly: enable };
    body.enabled = enable ? (reviewedSame ? origin.enabled !== false : true) : false;
    // 按鈕寫的是「保存」：改動讓只讀確認失效時（映射、組合或調用者能給的範圍變了）先說明，再按一次才算確認
    if (reviewedSame && !st.confirming && (await put(`/api/v1/actions/${base.id}`, { ...body, dryRun: true })).data.newReview) {
      st.confirming = true;
      $('#dialog-action').textContent = t('確認只讀並保存');
      Object.assign($('#dialog-note'), { hidden: false, textContent: t(FETCH_NOTE) });
      throw new Error(t('這次修改改變了調用的內容或調用者能給的範圍，要重新確認只讀。核對後按「確認只讀並保存」，還沒有保存。'));
    }
    const r = base.id ? await put(`/api/v1/actions/${base.id}`, body) : await post('/api/v1/actions', body);
    const saved = r.data;
    if (!enable) toast(t('已存為草稿 {id}：試取值、挑好欄位後再確認只讀並啟用', { id: saved.id }), 6000);
    else if (mode === 'convert') toast(t('{id} 已轉成取值並啟用', { id: saved.id }), 6000);
    else if (mode === 'create') toast(t('已建立並啟用 {id}。下一步：到客體頁把它掛到「可用 Action」，問答就能用它取值', { id: saved.id }), 8000);
    else toast(t('已保存 {id}', { id: saved.id }));
    (r.warnings || []).forEach(w => toast(w, 6000));
    if (onSaved) await onSaved(saved);
    else ctx.render();
  };
  const primaryLabel = reviewedSame ? t('保存') : mode === 'convert' ? t('轉成取值並確認只讀') : t('確認只讀並啟用');
  modal(title, html, { label: primaryLabel, run: () => save({ enable: true }) }, {
    wide: true,
    note: reviewedSame ? '' : t(FETCH_NOTE),
    secondary: reviewedSame ? null : { label: t('存為草稿（不啟用）'), run: () => save({ enable: false }) }
  });

  const usesObject = () => /\{(locator|object)\./.test(JSON.stringify(sceneValues()));
  const drawTrialInputs = () => {
    const list = defs();
    const prev = Object.fromEntries($$('#fe-trial-inputs [data-trial]').map(el => [el.dataset.trial, el.value]));
    const nulls = new Set($$('#fe-trial-inputs [data-null]').filter(el => el.checked).map(el => el.dataset.null));
    const objs = (st.objects || []).filter(o => o.kind === val('objectKind') || (o.actionIds || []).includes(base.id));
    // 控件沒有變就不重畫：正在點進去填的框才不會被換掉
    const key = JSON.stringify([list.map(d => [d.name, d.label, d.type, d.maxLength, d.nullable, d.enum, d.pattern, d.example]), usesObject(), objs.map(o => o.id)]);
    if (key === st.trialKey && $('#fe-preview')) return;
    st.trialKey = key;
    const objSel = usesObject() ? `<label class="small">${esc(t('客體'))} <select id="fe-trial-object">${objs.length ? objs.map(o => `<option value="${esc(o.id)}" ${o.id === st.objectId ? 'selected' : ''}>${esc(`${o.name}（${o.locator || o.id}）`)}</option>`).join('') : `<option value="">${esc(t('沒有這個種類的客體'))}</option>`}</select></label>` : '';
    if (usesObject() && !st.objectId && objs[0]) st.objectId = objs[0].id;
    const control = d => {
      const box = d.nullable ? nullBox(`data-null="${esc(d.name)}" ${nulls.has(d.name) ? 'checked' : ''}`) : '';
      if (isNative(d)) return `${nativeBox(d, prev[d.name] ?? editText(d.example), `data-trial="${esc(d.name)}"`)}${box}`;
      return `${scalarBox(d)}${box}`;
    };
    const scalarBox = d => {
      const value = String(prev[d.name] || d.example || '');
      const choices = d.enum || (d.type === 'boolean' ? ['true', 'false'] : null);
      return choices ? `<select data-trial="${esc(d.name)}" aria-label="${esc(d.label || d.name)}">${['', ...choices.map(String)].map(v => `<option ${v === value ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>` : `<input data-trial="${esc(d.name)}" value="${esc(value)}" aria-label="${esc(d.label || d.name)}" spellcheck="false">`;
    };
    $('#fe-trial-inputs').innerHTML = `${objSel}${list.map(d => `<div class="small fe-given${isNative(d) ? ' wide' : ''}"><span>${esc(d.label || d.name)}</span> ${control(d)}</div>`).join('')}<button type="button" class="button small" id="fe-preview">${esc(t('預覽入參（不派發）'))}</button><button type="button" class="button small primary" id="fe-trial">${esc(t('試取值'))}</button><span class="muted small">${esc(t('RPA 會真的派發一次運行'))}</span>`;
  };
  const contractErrors = () => {
    for (const n of refs()) {
      const line = root().querySelector(`[data-err="${CSS.escape(`d:${n}`)}"]`);
      if (!line) continue;
      let message = '';
      try { const d = readDef(n, true); message = isStructured(d) && d.schema === undefined ? t('要寫 schema：允許哪些欄位、每個欄位的型別和上限') : contractProblem(d); } catch (e) { message = e.message; }
      Object.assign(line, { hidden: !message, textContent: message });
      boxOf(`d.schema:${n}`)?.toggleAttribute('aria-invalid', !!message);
    }
  };
  const jsonErrors = () => {
    for (const [name, check] of [...jsonNames.map(n => [`in:${n}`, () => parseNested(val(`in:${n}`), cInputs[n].type, `rpa.inputs.${n}`)]), ['combinations', () => parseCombinations(val('combinations'))]]) {
      const box = root().querySelector(`[name="${CSS.escape(name)}"]`);
      if (!box) continue;
      let message = '';
      try { check(); } catch (e) { message = e.message; }
      const line = root().querySelector(`[data-err="${CSS.escape(name)}"]`);
      Object.assign(line, { hidden: !message, textContent: message });
      box.toggleAttribute('aria-invalid', !!message);
    }
  };
  const refresh = () => {
    jsonErrors();
    contractErrors();
    const { groups, error } = locatorGroups(val('pattern').trim(), val('example').trim());
    const gbox = $('#ed-groups');
    if (error) gbox.innerHTML = `<span class="bad-text">${esc(error)}</span>`;
    else gbox.innerHTML = groups && Object.keys(groups).length ? `${esc(t('示例拆出：'))}${Object.entries(groups).map(([k, v]) => `<span class="kv-chip"><code>${esc(k)}</code> = ${esc(v)}</span>`).join(' ')}` : '';
    const ex = val('example').trim();
    $$('#dialog-content .ed-example[data-for]').forEach(el => {
      const v = val(`in:${el.dataset.for}`);
      const shown = groups && /\{locator\.|\{object\./.test(v) ? renderExample(v, groups, ex) : '';
      el.textContent = shown && shown !== v ? t('示例：{value}', { value: shown }) : '';
    });
    if (sqlName) {
      const sql = val(`in:${sqlName}`);
      $('#fe-sql-checks').innerHTML = sqlChecks(sql, Number(val('maxRows')) || 20).map(c => `<span class="${c.ok ? 'ok' : 'bad'}">${c.ok ? '✓' : '✗'} ${esc(c.text)}</span>`).join('');
      const examples = Object.fromEntries($$('#fe-trial-inputs [data-trial]').map(el => [el.dataset.trial, el.value]));
      const list = defs();
      list.forEach(d => { if (examples[d.name] === undefined && d.example) examples[d.name] = d.example; });
      $('#fe-sql-render').textContent = sql ? t('代入示例：{sql}', { sql: sqlExample(sql, examples, groups || {}, list) }) : '';
    }
  };
  const syncRefs = () => {
    const now = refs().join(',');
    if (now !== st.refs) { st.refs = now; drawInputs(); drawTrialInputs(); }
  };
  root().addEventListener('input', e => {
    if (e.target.name?.startsWith('in:')) syncRefs();
    refresh();
  });
  root().addEventListener('change', e => {
    if (e.target.classList.contains('ed-rule')) {
      const eq = root().querySelector(`[name="${CSS.escape(`eq:${e.target.name.slice(5)}`)}"]`);
      eq.hidden = e.target.value !== 'equals';
    }
    if (e.target.name?.startsWith('f.on:')) e.target.closest('tr')?.classList.toggle('off', !e.target.checked);
    if (/^d\.(type|when):/.test(e.target.name || '')) { drawInputs(); boxOf(e.target.name)?.focus(); }
    if (e.target.name?.startsWith('d.') || e.target.name === 'objectKind') drawTrialInputs();
    if (e.target.id === 'fe-trial-object') st.objectId = e.target.value;
    refresh();
  });
  root().addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.id === 'fe-add-field') {
        const name = (window.prompt(t('欄位名（出參或列名）')) || '').trim();
        if (name && !st.fieldNames.includes(name)) {
          st.fieldNames.push(name);
          drawFields();
          const box = root().querySelector(`[name="${CSS.escape(`f.on:${name}`)}"]`);
          if (box) { box.checked = true; box.closest('tr')?.classList.remove('off'); }
        }
      }
      if (b.id === 'fe-from-trial') {
        for (const c of st.trialColumns) if (!st.fieldNames.includes(c)) st.fieldNames.push(c);
        drawFields();
        st.trialColumns.forEach(c => { const box = root().querySelector(`[name="${CSS.escape(`f.on:${c}`)}"]`); if (box) { box.checked = true; box.closest('tr')?.classList.remove('off'); } });
      }
      const given = () => {
        const list = defs();
        const nulls = new Set($$('#fe-trial-inputs [data-null]').filter(el => el.checked).map(el => el.dataset.null));
        return Object.fromEntries($$('#fe-trial-inputs [data-trial]').map(el => [el.dataset.trial, parseInput(list.find(d => d.name === el.dataset.trial) || { name: el.dataset.trial }, el.value, nulls.has(el.dataset.trial))]).filter(([, v]) => v !== undefined));
      };
      if (b.id === 'fe-preview') {
        st.preview = null;
        $('#fe-trial-out').innerHTML = '';
        const r = (await post(`/api/v1/actions/${encodeURIComponent(base.id || 'new')}/preview`, { action: collect(), inputs: given(), ...(usesObject() ? (st.objectId ? { objectId: st.objectId } : { locator: val('example').trim() }) : {}) })).data;
        st.preview = { r, full: false };
        $('#fe-trial-out').innerHTML = previewHtml(r);
      }
      if (b.id === 'fe-full' && st.preview) {
        st.preview.full = !st.preview.full;
        $('#fe-trial-out').innerHTML = previewHtml(st.preview.r, st.preview.full);
      }
      if (b.id === 'fe-trial') {
        const inputs = given();
        const out = $('#fe-trial-out');
        out.innerHTML = `<p class="muted small rt-msg">${esc(t('取值中…'))}</p>`;
        const started = Date.now();
        const r = await api('POST', `/api/v1/actions/${encodeURIComponent(base.id || 'new')}/trial-fetch`, { action: collect(), inputs, objectId: st.objectId || null, wait: 5 });
        const d = r.data;
        const show = rt => {
          if (!$('#fe-trial-out')) return;
          if (rt.unfiltered && rt.columns?.length) { st.trialColumns = rt.columns; $('#fe-from-trial').hidden = false; }
          else if (rt.columns?.length) st.trialColumns = rt.columns;
          $('#fe-trial-out').innerHTML = `${realtimeCard(rt)}<p class="muted small rt-msg">${esc(t('耗時 {n} 秒', { n: Math.round((Date.now() - started) / 100) / 10 }))}</p>${d.sql ? `<details class="rt-sql"><summary>${esc(t('代入後的 SQL'))}</summary><pre class="mono-block">${esc(d.sql)}</pre></details>` : Object.values(d.sceneInputs || {}).some(isNested) ? `<details class="rt-sql"><summary>${esc(t('提交給 RPA 的入參'))}</summary><pre class="mono-block">${esc(JSON.stringify(readable(d.sceneInputs), null, 2))}</pre></details>` : ''}`;
        };
        if (d.executionId && d.realtime && !d.realtime.terminal) { show(d.realtime); pollExecution(d.executionId, show).catch(err => showError(err, $('#dialog-content'))); } else show(d.realtime || d);
      }
      if (b.id === 'fe-ask') {
        const q = $('#fe-ask-q').value.trim();
        if (!q) return;
        const r = (await post(`/api/v1/actions/${encodeURIComponent(base.id || 'new')}/trial-ask`, { action: collect(), question: q })).data;
        const found = Object.entries(r.inputs || {}).map(([k, v]) => `${k}=${inputText(v)}（${sourceText(r.sources?.[k])}）`).join(t('、'));
        $('#fe-ask-out').innerHTML = `${r.picked ? pill(t('會選中'), 'green') : pill(t('不會選中'), 'amber')} <span class="score">${esc(t('{n} 分', { n: r.score }))}</span> ${esc([found ? t('抽出 {list}', { list: found }) : '', r.missing.length ? t('缺 {list}', { list: r.missing.map(m => m.label).join(t('、')) }) : '', !r.gate ? t('問題不像動態問題') : ''].filter(Boolean).join(' · '))}`;
      }
    } catch (err) { showError(err, $('#dialog-content')); }
  });
  // 進階 JSON：打開時由表單填入；關上時把改動帶回表單。任何一邊寫錯都留在原處，說明哪裡錯
  const adv = $('#ed-adv');
  adv.addEventListener('toggle', async () => {
    const box = root().querySelector('[name=json]');
    if (adv.open === (st.advText !== undefined)) return; // 出錯時還原開合引起的
    $('.form-error', $('#dialog-content'))?.remove();
    if (adv.open) {
      try { box.value = st.advText = JSON.stringify(collect(), null, 2); } catch (err) { adv.open = false; showError(err, $('#dialog-content')); }
      return;
    }
    if (box.value === st.advText) { st.advText = undefined; return; }
    try {
      const parsed = JSON.parse(box.value);
      if (!isNested(parsed) || Array.isArray(parsed)) throw new Error(t('要的是對象，例如 {} 或 {"a": 1}'));
      const { id, review, enabled } = base;
      await fetchEditor(ctx, { ...opts, origin, base: { ...base, ...parsed, id, review, enabled }, carry: { trialColumns: st.trialColumns, objectId: st.objectId, confirming: st.confirming, json: parsed } });
    } catch (err) {
      adv.open = true;
      showError(new Error(t('進階 JSON 還沒有帶回表單：{message}', { message: err.message })), $('#dialog-content'));
    }
  });
  st.refs = refs().join(',');
  drawInputs();
  drawFields();
  drawTrialInputs();
  refresh();
  if (carry.json) {
    st.json = undefined;
    const lost = lostPaths(carry.json, collect()).filter(p => !['review', 'enabled', 'id'].includes(p));
    if (lost.length) showError(new Error(t('表單裡沒有這些內容，在表單按保存時不會帶上：{list}。要保留就在進階 JSON 裡直接保存。', { list: lost.join(t('、')) })), $('#dialog-content'));
  }
  if (st.confirming) $('#dialog-action').textContent = t('確認只讀並保存');
  get('/api/v1/objects?status=在用').then(list => { st.objects = list; if ($('#fe-trial-inputs')) drawTrialInputs(); }).catch(() => {});
}

/** 參數預覽：問題（帶欄位路徑）和代入後的場景入參，不派發運行。對象、陣列和長文字先顯示摘要，按按鈕才顯示完整內容。 */
export function previewHtml(r, full = false) {
  const inputs = r.masked && !full ? readable(r.masked.inputs) : r.inputs;
  const text = p => `${p.path && p.path !== 'rpa.combinations' ? p.path : p.name}：${p.message}`;
  return `<div class="fe-preview">${[...(r.problems || []).map(text), ...(r.warnings || [])].map(x => `<p class="notice warn">${esc(x)}</p>`).join('')}<p class="muted small rt-msg">${esc((r.problems || []).length ? t('有問題的入參不會派發：') : t('代入後的場景入參（沒有派發）：'))}</p><pre class="mono-block">${esc(inputs ? JSON.stringify(inputs, null, 2) : '—')}</pre>${r.masked ? `<button type="button" class="text-btn" id="fe-full">${esc(full ? t('只顯示摘要') : t('顯示完整內容'))}</button>` : ''}</div>`;
}

/** 編輯已登記的 RPA 取值 Action：讀它鎖定版本的契約。 */
export async function editFetchAction(ctx, a, extra = {}) {
  const sc = await get(`/api/v1/pipelines/${encodeURIComponent(a.pipelineId)}/scenes/${encodeURIComponent(a.rpa.sceneId)}?revision=${a.rpa.revision}`);
  if (!sc.contract) throw new Error(t('讀不到場景 {id} v{n} 的契約', { id: a.rpa.sceneId, n: a.rpa.revision }));
  return fetchEditor(ctx, { mode: 'edit', base: a, pipelineId: a.pipelineId, sceneId: a.rpa.sceneId, sceneName: sc.scene?.name, revision: { number: a.rpa.revision, contentHash: a.rpa.contentHash }, contract: sc.contract, operation: sc.operationInputs, ...extra });
}

// ------------------------------------------------------------------ 校驗 → 取值
const MODE_TEXT = { batch: [tk('可以批量確認'), 'green'], editor: [tk('要寫查詢條件或挑欄位'), 'amber'], blocked: [tk('不能轉'), 'red'] };

/**
 * 轉成取值（§9.4）：按場景分組，列出每個 Action 被多少知識引用；表結構這類沒有調用者入參的預先勾選、一次轉換並確認只讀；
 * SQL 這類要寫查詢條件的，按「逐個打開編輯器」，存好一個自動打開下一個。
 */
export async function openConvert(ids, ctx) {
  modal(t('轉成取值'), `<p class="muted">${esc(t('正在讀取場景和影響…'))}</p>`, null, { wide: true });
  let plan;
  try { plan = (await post('/api/v1/actions/convert-plan', { ids })).data; } catch (err) { showError(err, $('#dialog-content')); return; }
  const entries = plan.groups.flatMap((g, gi) => g.actions.map(a => ({ ...a, gi })));
  const picked = new Set(entries.filter(e => e.defaultChecked).map(e => e.id));
  const editors = entries.filter(e => e.mode === 'editor');
  const rowHtml = e => {
    const [mt, mc] = MODE_TEXT[e.mode];
    const errs = e.problems.filter(p => p.level === 'error');
    const warns = e.problems.filter(p => p.level === 'warn');
    return `<tr class="${e.mode === 'batch' ? '' : 'off'}"><td class="cb">${e.mode === 'batch' ? `<input type="checkbox" class="cv-pick" data-id="${esc(e.id)}" ${picked.has(e.id) ? 'checked' : ''} aria-label="${esc(t('選擇 {id}', { id: e.id }))}">` : ''}</td><td><strong>${esc(e.name)}</strong><span class="cell-sub mono">${esc(e.id)}${e.from !== e.to && e.to ? ` · v${esc(e.from)} → v${esc(e.to)}` : ''}${e.enabled ? '' : ` · ${esc(t('草稿'))}`}</span></td><td>${esc(t('{n} 條引用', { n: e.impact.references }))}${e.impact.validatedBy ? `<span class="cell-sub">${esc(t('{n} 條靠它校驗', { n: e.impact.validatedBy }))}</span>` : ''}</td><td class="wrap">${pill(t(mt), mc)}${errs.length ? `<ul class="problem-list">${errs.map(p => `<li class="error">${esc(p.text)}</li>`).join('')}</ul>` : ''}${warns.length ? `<ul class="problem-list">${warns.map(p => `<li class="warn">${esc(p.text)}</li>`).join('')}</ul>` : ''}${e.notes.length ? `<ul class="problem-list">${e.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}</td></tr>`;
  };
  const html = `<div class="cv-root"><p class="review-lead">${esc(t('直接把種類改成取值：ID、場景、定位和「等於」守衛不變；證據、排程和數據欄位上的「非空」守衛去掉；只讀確認要重新做。過去的校驗記錄照舊保留，但這些 Action 以後不能再用來校驗。'))}</p>
    ${plan.groups.map((g, gi) => `<section class="dg"><div class="dg-head"><strong>${esc(g.sceneName || g.sceneId)}</strong><span class="mono muted">${esc(g.sceneId)}</span>${g.to ? `<span class="ver">v${esc(g.to)}</span>` : ''}<span class="grow"></span><span class="muted">${esc(t('{n} 個 Action', { n: g.actions.length }))}</span></div>${g.error ? `<div class="dg-note bad-text">${esc(g.error)}</div>` : ''}<div class="table-scroll"><table><thead><tr><th class="cb"></th><th>Action</th><th>${esc(t('影響'))}</th><th>${esc(t('轉換'))}</th></tr></thead><tbody>${entries.filter(e => e.gi === gi).map(rowHtml).join('')}</tbody></table></div></section>`).join('')}
    ${plan.skipped.length ? `<div class="notice warn">${esc(t('沒有列入：'))}${plan.skipped.map(s => `${esc(s.id)}（${esc(s.reason)}）`).join(t('、'))}</div>` : ''}</div>`;
  const label = () => (picked.size ? t('轉成取值並確認只讀（{n}）', { n: picked.size }) : t('轉成取值並確認只讀'));
  const openNext = async queue => {
    const e = queue.shift();
    if (!e) { ctx.render(); return; }
    const g = plan.groups[e.gi];
    await fetchEditor(ctx, { mode: 'convert', base: e.action, pipelineId: g.pipelineId, sceneId: g.sceneId, sceneName: g.sceneName, revision: { number: g.to, contentHash: g.contentHash }, contract: g.contract, problems: e.problems.filter(p => p.level === 'warn'), notes: e.notes, onSaved: () => openNext(queue) });
  };
  const anyBatch = entries.some(e => e.mode === 'batch');
  modal(t('轉成取值（{n}）', { n: entries.length }), html, anyBatch ? {
    label: label(),
    run: async () => {
      if (!picked.size) throw new Error(t('請至少勾選一個 Action'));
      const items = entries.filter(e => picked.has(e.id)).map(e => ({ id: e.id, version: e.reviewVersion }));
      const r = await post('/api/v1/actions/convert', { items, readOnly: true });
      const d = r.data;
      toast(d.skipped.length ? t('已轉成取值 {n} 個；{m} 個沒有轉：{list}', { n: d.converted.length, m: d.skipped.length, list: d.skipped.map(s => s.id).join(t('、')) }) : t('已轉成取值 {n} 個，並確認只讀', { n: d.converted.length }), 6000);
      (r.warnings || []).slice(0, 3).forEach(w => toast(w, 6000));
      if (editors.length) { await openNext([...editors]); return true; }
      ctx.render();
    }
  } : null, {
    wide: true,
    note: anyBatch ? t(FETCH_NOTE) : '',
    secondary: editors.length ? { label: t('逐個打開編輯器（{n}）', { n: editors.length }), run: async () => { await openNext([...editors]); return true; } } : null
  });
  $('#dialog-content .cv-root')?.addEventListener('change', e => {
    if (!e.target.classList.contains('cv-pick')) return;
    e.target.checked ? picked.add(e.target.dataset.id) : picked.delete(e.target.dataset.id);
    $('#dialog-action').textContent = label();
  });
}
