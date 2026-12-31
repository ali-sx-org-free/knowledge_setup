// 文檔庫附件（CSV，附件設計稿 §10）：附件頁、正文中的附件標籤和卡片、上傳（含同名處理）、
// 文檔庫列表的附件行與預覽、文檔頁的附件面板、發布對話框的附件清單。由 docs.js 調用 initFiles(ctx) 並註冊 PAGES.file。
// 介面文字經 t()；附件名稱、說明、CSV 內容按原文顯示。
import { $, $$, esc, setHeading, toast, modal, showError, copy, get, post, patch, del, pill, fmtTime, ago, panel, field, input, select, textarea, formData, ApiError } from './core.js';
import { t, tv, td, locale } from './i18n.js';

let ctx = null;
const me = () => ctx?.me() || null;
const canWrite = () => { const m = me(); return !!m && (m.isAdmin || m.role === 'contributor' || m.role === 'owner'); };
const isOwner = () => { const m = me(); return !!m && (m.isAdmin || m.role === 'owner'); };
const isHuman = () => { const m = me(); return !!m && (m.isAdmin || m.kind === 'human'); };
const content = () => $('#content');
const setActions = html => ($('#page-actions').innerHTML = html);
const enc = encodeURIComponent;
const qs = obj => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false)).toString();
const day = iso => (iso ? String(iso).slice(0, 10) : '—');
const who = s => (s ? `${td(s.name) || s.id}${s.kind === 'agent' ? t('（智能體）') : s.kind === 'pipeline' ? t('（管道）') : ''}` : '—');
const num = n => Number(n || 0).toLocaleString(locale() === 'en' ? 'en-US' : 'zh-CN');
const PREVIEW_ROWS = 200;

export function initFiles(context) { ctx = context; }

export const fmtSize = n => (n === null || n === undefined ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const fileBadge = (type = 'csv') => `<span class="file-badge">${esc(String(type).toUpperCase())}</span>`;
export const isCsvFile = f => /\.csv$/i.test(f?.name || '') || /text\/csv/i.test(f?.type || '');
const shapeText = f => [f.rows !== null && f.rows !== undefined ? t('{n} 行', { n: num(f.rows) }) : null, f.columns ? t('{n} 列', { n: f.columns }) : null, fmtSize(f.size)].filter(Boolean).join(' · ');
const DELIMITER_TEXT = { ',': () => t('逗號'), ';': () => t('分號'), '\t': () => 'Tab' };

/** 附件狀態徽章：草稿（從未發布）、vN、vN 待發布、已廢止。 */
export function fileStatusBadges(f) {
  const out = [];
  if (f.status === '已廢止') out.push(pill(tv('已廢止'), 'red'));
  else if (!f.version) out.push(pill(t('未發布'), 'amber'));
  else out.push(pill(`v${f.version}`, 'green'));
  if (f.pendingVersion && f.version) out.push(pill(t('v{v} 待發布', { v: f.pendingVersion }), 'amber'));
  return out.join(' ');
}

// ------------------------------------------------------------------ 正文中的 [[FILE-…]]
/** refResolver 的附件分支：服務端 refs 的附件資訊 → markdown.js 需要的 { label, state, title, href, file }。 */
export function fileRefResolve(id, r) {
  const state = r.state || 'ok';
  const ver = r.version ? `v${r.version}` : null;
  const note = state === 'draft' ? t('未發布') : state === 'e1' ? t('已廢止') : state === 'missing' ? t('不存在') : r.pendingVersion && canWrite() ? t('v{v} 待發布', { v: r.pendingVersion }) : null;
  const meta = shapeText(r);
  const title = [id, r.name, ver, note, r.replacedBy ? t('替代者 {id}', { id: r.replacedBy }) : null].filter(Boolean).join(' · ');
  return {
    label: r.name || id,
    state,
    title,
    href: `#file/${id}`,
    file: {
      badge: 'CSV', version: ver, note, meta, summary: r.summary || null,
      download: state === 'missing' ? null : state === 'draft' ? `${r.download}?pending=1` : r.download,
      pending: state === 'draft',
      labels: { expand: t('展開預覽'), download: t('下載') }
    }
  };
}

const miniTable = (data, { limit = 5 } = {}) => {
  const rows = data.rows.slice(0, limit);
  return `<div class="mini-table table-scroll"><table class="sheet-table"><thead><tr><th class="rn">#</th>${data.columns.map(c => `<th title="${esc(c)}">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r, i) => `<tr><td class="rn">${data.offset + i + 1}</td>${data.columns.map((_, j) => `<td title="${esc(r[j] ?? '')}">${esc(r[j] ?? '')}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${data.columns.length + 1}" class="empty-cell">${t('只有表頭，沒有數據行')}</td></tr>`}</tbody></table><div class="mini-foot">${esc(t('共 {n} 行，顯示前 {m} 行', { n: num(data.total), m: rows.length }))} · <a href="#file/${esc(data.id)}">${t('打開附件頁看全部')}</a></div></div>`;
};

/** 附件卡片的「展開預覽」：讀前 5 行（從未發布的附件讀待發布版本）。 */
export function bindFileCards(root) {
  if (!root || root.dataset.fileCards) return;
  root.dataset.fileCards = '1';
  root.addEventListener('click', async e => {
    const b = e.target.closest('[data-file-expand]');
    if (!b) return;
    const card = b.closest('.file-card');
    const box = card?.querySelector('.file-card-preview');
    if (!box) return;
    if (!box.hidden) { box.hidden = true; card.classList.remove('expanded'); b.textContent = t('展開預覽'); return; }
    box.hidden = false;
    card.classList.add('expanded');
    b.textContent = t('收起');
    if (box.dataset.loaded) return;
    box.innerHTML = `<p class="muted small">${t('載入中…')}</p>`;
    try {
      const data = await get(`/api/v1/files/${enc(b.dataset.fileExpand)}/rows?${qs({ limit: 5, pending: b.dataset.pending ? '1' : '' })}`);
      box.innerHTML = miniTable(data);
      box.dataset.loaded = '1';
    } catch (err) { box.innerHTML = `<p class="notice warn">${esc(err.message)}</p>`; }
  });
}

// ------------------------------------------------------------------ 上傳
async function sendCsv(path, file) {
  const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'text/csv', 'accept-language': locale() }, body: file });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json);
  return json.warnings?.length ? { ...json.data, warnings: json.warnings } : json.data;
}

/** 上傳後的提示：成功訊息後面接上服務端的提醒（已從 GBK 轉換、像公式的儲存格等），同一條顯示，不會被下一條提示蓋掉。 */
export function uploadToast(text, warnings = [], ms = 6000) {
  const w = warnings.filter(Boolean);
  toast(w.length ? t('{text}。提示：{warn}', { text, warn: w.join(t('；')) }) : text, w.length ? Math.max(ms, 10000) : ms);
}

/**
 * 上傳一個 CSV：folder 是放到哪個文件夾，docId 表示在這篇文檔裡上傳（隨它發布）。
 * 同一文件夾已有同名附件、內容不同：問用戶上傳為它的新版本，還是換個名稱另存。返回附件（含 markdown），取消時返回 null。
 */
export async function uploadCsv(file, { folder = '', docId = '', name = '' } = {}) {
  if (!file) return null;
  if (!isCsvFile(file)) throw new Error(t('這一版只收 CSV：Excel 請先另存為「CSV UTF-8（逗號分隔）」'));
  const fileName = name || file.name;
  try {
    return await sendCsv(`/api/v1/files?${qs({ name: fileName, folder, docId })}`, file);
  } catch (err) {
    if (err.code !== 'duplicate_name' || !err.body?.error?.existing) throw err;
    const ex = err.body.error.existing;
    return new Promise(resolve => {
      const base = fileName.replace(/\.csv$/i, '');
      modal(t('文件夾裡已有 {name}', { name: fileName }), `<p class="notice">${esc(t('{id}《{name}》在這個文件夾裡，內容和你選的檔案不同。', { id: ex.id, name: fileName }))}</p>
        <div class="radio-cards"><label class="radio-card"><input type="radio" name="dup" value="version" checked><span><strong>${t('上傳為新版本')}</strong><small>${esc(ex.version ? t('{id} 的 v{v} 待發布；發布後引用它的文檔都看到新版本。', { id: ex.id, v: ex.version + 1 }) : t('替換 {id} 還沒發布的內容。', { id: ex.id }))}</small></span></label>
        <label class="radio-card"><input type="radio" name="dup" value="new"><span><strong>${t('另存為新附件')}</strong><small>${t('換一個名稱，作為另一個附件上傳。')}</small></span></label></div>
        ${field(t('新名稱'), input('newName', `${base}-2.csv`, 'maxlength="64"'))}`, {
        label: t('上傳'),
        run: async () => {
          const c = $('#dialog-content');
          const how = $('[name=dup]:checked', c).value;
          let out;
          if (how === 'version') out = await sendCsv(`/api/v1/files/${enc(ex.id)}/versions?${qs({ base: ex.etag, docId })}`, file);
          else out = await uploadCsv(file, { folder, docId, name: $('[name=newName]', c).value.trim() });
          resolve(out);
        }
      });
      $('#dialog').addEventListener('close', () => resolve(null), { once: true });
    });
  }
}

export const csvPicker = (id = 'csv-pick') => `<input type="file" id="${esc(id)}" accept=".csv,text/csv" multiple hidden>`;

// ------------------------------------------------------------------ 文檔頁、編輯器、發布對話框
/** 文檔頁右欄的「附件（n）」：歷史版本顯示當時的附件版本（atVersion）。 */
export function docFilesPanel(d, { historical = false } = {}) {
  const list = d.files || [];
  if (!list.length) return '';
  const rows = list.map(f => {
    const note = f.state === 'draft' ? pill(t('未發布'), 'amber') : f.state === 'e1' ? pill(tv('已廢止'), 'red') : f.state === 'missing' ? pill(t('不存在'), 'red') : '';
    const ver = historical && f.atVersion ? t('當時 v{v}', { v: f.atVersion }) : f.version ? `v${f.version}` : '';
    const pending = f.pendingVersion && canWrite() && f.state !== 'draft' ? pill(t('v{v} 待發布', { v: f.pendingVersion }), 'amber') : '';
    const dl = f.state === 'missing' ? '' : `<a class="text-btn" href="${esc(f.state === 'draft' ? `${f.download}?pending=1` : historical && f.atVersion ? `${f.download}?version=${f.atVersion}` : f.download)}" download>${t('下載')}</a>`;
    return `<div class="att-row">${fileBadge()}<div class="grow"><a class="att-name" href="#file/${esc(f.id)}" title="${esc(f.id)}">${esc(f.name || f.id)}</a><span class="att-sub"><span class="mono">${esc(f.id)}</span>${ver ? ` · ${esc(ver)}` : ''}${shapeText(f) ? ` · ${esc(shapeText(f))}` : ''} ${note}${pending}</span></div><div class="att-ops">${dl}</div></div>`;
  });
  return panel(t('附件（{n}）', { n: list.length }), `<div class="panel-body">${rows.join('')}</div>`);
}

/** 文檔時間線：當前版本發布之後，引用的附件單獨發布的新版本。 */
export function fileUpdatesHtml(list = []) {
  return list.map(u => `<li class="tl-file"><strong>${esc(t('附件 {name} 更新到 v{v}', { name: u.name, v: u.version }))}</strong>${u.note ? ` ${esc(u.note)}` : ''}<span class="cell-sub">${esc(who(u.publishedBy))} · ${esc(fmtTime(u.publishedAt))} · <a href="#file/${esc(u.fileId)}">${esc(u.fileId)}</a></span></li>`).join('');
}

/** 發布對話框：這次發布對引用的附件做什麼。 */
export function attachmentPlanHtml(list = []) {
  if (!list.length) return '';
  const line = x => {
    const name = `<a href="#file/${esc(x.id)}">${esc(x.name)}</a> <span class="mono small muted">${esc(x.id)}</span>`;
    if (x.action === 'publish_first') return `<li>${pill(t('一併發布'), 'blue')} ${name} ${esc(t('首次發布為 v{v}', { v: x.to }))}${x.uploadedBy ? ` <small class="muted">${esc(t('{who} 上傳', { who: who(x.uploadedBy) }))}</small>` : ''}</li>`;
    if (x.action === 'publish_version') return `<li>${pill(t('一併發布'), 'blue')} ${name} ${esc(`v${x.from} → v${x.to}`)}${x.alsoUpdates?.length ? `<br><small class="muted">${esc(t('同樣引用它的 {list} 也會看到新版本', { list: x.alsoUpdates.join(t('、')) }))}</small>` : ''}</li>`;
    if (x.obsolete) return `<li>${pill(tv('已廢止'), 'red')} ${name} v${esc(x.version)}${x.replacedBy ? ` <small class="muted">${esc(t('替代者 {id}', { id: x.replacedBy }))}</small>` : ''}</li>`;
    return `<li>${pill(t('鏈接'), '')} ${name} v${esc(x.version)}${x.pendingVersion ? ` <small class="muted">${esc(t('v{v} 待發布，不隨本文檔發布', { v: x.pendingVersion }))}</small>` : ''}</li>`;
  };
  return `<h3 class="dialog-h">${t('引用的附件（{n}）', { n: list.length })}</h3><ul class="att-plan">${list.map(line).join('')}</ul>`;
}

/** 編輯器右欄「附件」：正文引用的附件 + 這次保存後會怎樣。 */
export function editorFilesHtml(plan = [], refs = {}) {
  if (!plan.length) return `<p class="muted">${t('還沒有附件。把 CSV 拖到正文裡，或點「上傳」；正文中寫成 [[FILE-0001]]。')}</p>`;
  return plan.map(x => {
    const r = refs[x.id] || {};
    if (x.action === 'missing') return `<div class="att-row">${fileBadge()}<div class="grow"><span class="att-name mono">${esc(x.id)}</span><span class="att-sub">${pill(t('不存在'), 'red')}</span></div></div>`;
    const state = x.action === 'publish_first' ? pill(t('隨本文檔首次發布'), 'amber') : x.action === 'publish_version' ? pill(t('v{v} 隨本文檔發布', { v: x.to }), 'amber') : x.obsolete ? pill(tv('已廢止'), 'red') : pill(`v${x.version}`, 'green');
    return `<div class="att-row">${fileBadge()}<div class="grow"><a class="att-name" href="#file/${esc(x.id)}" target="_blank" rel="noopener">${esc(x.name)}</a><span class="att-sub"><span class="mono">${esc(x.id)}</span>${shapeText(r) ? ` · ${esc(shapeText(r))}` : ''} ${state}</span></div><div class="att-ops"><button type="button" class="text-btn" data-file-version="${esc(x.id)}">${t('新版本')}</button></div></div>`;
  }).join('');
}

/** 在編輯器裡為某個附件上傳新版本（隨這篇文檔發布）。 */
export function versionPicker(fileId, docId, onDone) {
  const pick = document.createElement('input');
  pick.type = 'file';
  pick.accept = '.csv,text/csv';
  pick.onchange = async () => {
    const file = pick.files[0];
    if (!file) return;
    try {
      const info = await get(`/api/v1/files/${enc(fileId)}`);
      const out = await sendCsv(`/api/v1/files/${enc(fileId)}/versions?${qs({ base: info.etag, docId })}`, file);
      uploadToast(out.duplicate ? t('內容和現在的版本相同，沒有變化') : t('已上傳 {name} v{v}（待發布，隨本文檔發布）', { name: out.name, v: out.pendingVersion }), out.warnings);
      onDone?.(out);
    } catch (err) { showError(err); }
  };
  pick.click();
}

// ------------------------------------------------------------------ 文檔庫列表
/** 文檔庫列表裡的附件行，列和文檔行一致：名稱、狀態、關聯主體、標籤（tags 為 false 時不顯示這一列）、更新。 */
export function fileListRow(f, { sel = '', folder = '', tags = true, compact = false } = {}) {
  const sub = `${esc(f.id)}${shapeText(f) ? ` · ${esc(shapeText(f))}` : ''}${folder !== f.folder ? ` · ${esc(f.folder)}` : ''}${f.referencedBy ? ` · ${esc(t('被 {n} 篇引用', { n: f.referencedBy }))}` : ` · ${esc(t('未被引用'))}`}`;
  const title = `<a href="#file/${esc(f.id)}" class="doc-title" draggable="false" title="${esc(f.name)}">${fileBadge()} ${esc(f.name)}</a>`;
  return `<tr data-file-id="${esc(f.id)}" class="file-row${sel === f.id ? ' selected' : ''}" draggable="${canWrite() && isHuman()}">${canWrite() ? '<td class="check-cell"></td>' : ''}<td class="doc-cell">${compact ? `<div class="doc-line">${title}<span class="cell-sub doc-id-inline">${esc(f.id)}</span></div>` : `${title}<span class="cell-sub doc-sub" title="${esc(sub.replace(/<[^>]+>/g, ''))}">${sub}</span>${f.match?.field === 'content' ? `<span class="doc-match">${esc(t('第 {line} 行：{text}', { line: f.match.line, text: f.match.text }))}</span>` : ''}`}</td><td class="doc-status">${fileStatusBadges(f)}</td><td class="doc-subjects">${f.subjects?.length ? esc(f.subjects.join(t('、'))) : '<span class="muted">—</span>'}</td>${tags ? `<td class="doc-tags">${(f.tags || []).map(x => `<span class="tag">${esc(x)}</span>`).join(' ') || '<span class="muted">—</span>'}</td>` : ''}<td class="doc-updated" title="${esc(fmtTime(f.updatedAt))}">${ago(f.updatedAt)}${compact ? '' : `<span class="cell-sub">${esc(who(f.updatedBy || f.createdBy))}</span>`}</td></tr>`;
}

export async function filePreviewHtml(id) {
  const [f, rows] = await Promise.all([get(`/api/v1/files/${enc(id)}`), get(`/api/v1/files/${enc(id)}/rows?limit=5`).catch(() => null)]);
  return `<div class="panel-body docs-preview-body">
    <div class="chip-row"><span class="tag">${esc(f.id)}</span> ${fileStatusBadges(f)}</div>
    <h2 class="preview-title">${fileBadge()} ${esc(f.name)}</h2>
    ${f.summary ? `<p class="muted preview-summary">${esc(f.summary)}</p>` : ''}
    <dl class="kv"><dt>${t('大小')}</dt><dd>${esc(shapeText(f) || '—')}</dd><dt>${t('文件夾')}</dt><dd>${esc(f.folder)}</dd>${f.publishedAt ? `<dt>${t('發布')}</dt><dd>${esc(day(f.publishedAt))}</dd>` : ''}</dl>
    <h3>${t('被引用（{n}）', { n: f.linkedBy.length })}</h3>${f.linkedBy.length ? `<div class="chip-col">${f.linkedBy.map(x => `<a class="ref" href="#doc/${esc(x.id)}"><span class="ref-id">${esc(x.id)}</span>《${esc(x.title)}》${x.side === 'draft' ? ` <small class="muted">${t('草稿')}</small>` : ''}</a>`).join('')}</div>` : `<p class="muted">${t('還沒有文檔引用它')}</p>`}
    ${rows ? `<h3>${t('前 5 行')}</h3>${miniTable(rows)}` : ''}
    <div class="actions"><a class="button primary" href="#file/${esc(f.id)}">${t('打開')}</a><a class="button" href="${esc(f.version ? f.download : `${f.download}?pending=1`)}" download>${t('下載')}</a></div>
  </div>`;
}

/** 文檔庫的「待登記」：在 Git 裡直接放進 docs/ 的 CSV。 */
export function registerCsvDialog(u, { folderOptions = '' } = {}) {
  modal(t('登記附件 · {path}', { path: u.path }), `${folderOptions}<p class="notice">${t('轉成附件：分配編號，成為草稿附件（檔案移到草稿區）；在文檔裡引用後隨文檔發布，或在附件頁單獨發布。GBK 會轉成 UTF-8。一次提交。')}</p>
    ${field(t('名稱'), input('name', u.path.split('/').pop(), 'required maxlength="64"'))}
    ${field(t('文件夾'), input('folder', u.folder || '', 'list="folder-options"'))}
    ${field(t('說明（選填）'), input('summary', '', 'maxlength="200"'))}`, {
    label: t('登記'),
    run: async () => { const r = await post('/api/v1/files/register', { path: u.path, ...formData($('#dialog-content')) }); toast(t('已登記為 {id}', { id: r.data.id })); location.hash = `file/${r.data.id}`; }
  });
}

// ------------------------------------------------------------------ 附件頁
function sheetTable(data, { filter = '', sort = null, dir = 1 } = {}) {
  let rows = data.rows.map((r, i) => ({ r, n: data.offset + i + 1 }));
  const q = filter.trim().toLowerCase();
  if (q) rows = rows.filter(x => x.r.some(c => String(c).toLowerCase().includes(q)));
  if (sort !== null) rows.sort((a, b) => String(a.r[sort] ?? '').localeCompare(String(b.r[sort] ?? ''), undefined, { numeric: true }) * dir);
  const isNum = j => data.rows.length && data.rows.slice(0, 50).every(r => r[j] === undefined || r[j] === '' || /^-?\d+(\.\d+)?$/.test(r[j]));
  const numCols = data.columns.map((_, j) => isNum(j));
  return `<div class="table-scroll sheet-scroll"><table class="sheet-table"><thead><tr><th class="rn">#</th>${data.columns.map((c, j) => `<th title="${esc(c)}"><button type="button" class="sort-btn" data-sheet-sort="${j}">${esc(c)}${sort === j ? (dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`).join('')}</tr></thead><tbody>${rows.map(x => `<tr><td class="rn">${x.n}</td>${data.columns.map((_, j) => `<td${numCols[j] ? ' class="num"' : ''} title="${esc(x.r[j] ?? '')}">${esc(x.r[j] ?? '')}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${data.columns.length + 1}" class="empty-cell">${esc(q ? t('沒有相符的行') : t('只有表頭，沒有數據行'))}</td></tr>`}</tbody></table></div>`;
}

function diffTableHtml(x) {
  const tb = x.table;
  const cols = tb.columns;
  const head = `<tr><th class="rn"></th>${cols.map(c => `<th class="${c.state === 'added' ? 'add' : c.state === 'removed' ? 'del' : ''}">${esc(c.name)}</th>`).join('')}</tr>`;
  const body = tb.rows.map(r => {
    if (r.op === ' ') return `<tr class="same"><td class="rn"></td><td colspan="${cols.length}" class="muted small">${esc(t('{n} 行沒有變化', { n: r.count }))}</td></tr>`;
    const cls = r.op === '+' ? 'add' : r.op === '-' ? 'del' : '';
    return `<tr class="${cls}"><td class="rn">${esc(r.op === '~' ? '~' : r.op)}</td>${cols.map((_, j) => {
      const changed = r.op === '~' && r.changed.includes(j);
      const before = changed ? `<del>${esc(r.before?.[j] ?? '')}</del> ` : '';
      return `<td class="${changed ? 'chg' : ''}">${before}${esc(r.cells[j] ?? '')}</td>`;
    }).join('')}</tr>`;
  }).join('');
  const s = tb.stats;
  return `<div class="diff-head"><strong>${esc(x.from.label)} → ${esc(x.to.label)}</strong> <span class="diff-add">+${s.added}</span> <span class="diff-del">−${s.removed}</span> <span class="badge amber">~${s.changed}</span> <small class="muted">${esc(t('{a} 行 → {b} 行', { a: s.rowsBefore, b: s.rowsAfter }))}${s.columnsAdded || s.columnsRemoved ? ` · ${esc(t('列：+{a} −{r}', { a: s.columnsAdded, r: s.columnsRemoved }))}` : ''}</small></div>${tb.truncated ? `<p class="muted small">${t('變化太多，只顯示前 500 行；下載兩個版本自行比較。')}</p>` : ''}<div class="table-scroll"><table class="sheet-table diff-sheet"><thead>${head}</thead><tbody>${body || `<tr><td colspan="${cols.length + 1}" class="empty-cell">${t('內容沒有變化')}</td></tr>`}</tbody></table></div>`;
}
function diffLinesHtml(x) {
  const h = x.lines.hunks || [];
  return h.length ? h.map(hk => `<div class="diff"><div class="dl hunk">${esc(hk.header)}</div>${hk.lines.map(l => `<div class="dl${l.op === '+' ? ' add' : l.op === '-' ? ' del' : ''}"><span class="ln">${l.a ?? ''}</span><span class="ln">${l.b ?? ''}</span><span class="op">${esc(l.op)}</span>${esc(l.text) || ' '}</div>`).join('')}</div>`).join('') : `<p class="muted">${t('內容沒有變化')}</p>`;
}

function diffDialog(f, { from = '', to = '' } = {}) {
  const opts = [...(f.pending ? [['pending', t('v{v} 待發布', { v: f.pending.version })]] : []), ...f.versions.map(v => [String(v.version), `v${v.version}`])];
  const to0 = to || opts[0]?.[0];
  const idx = opts.findIndex(o => o[0] === String(to0));
  const from0 = from || opts[idx + 1]?.[0] || to0;
  modal(t('版本差異 · {name}', { name: f.name }), `<div id="fdiff-root"><div class="inline-form diff-pick">${field(t('從'), select('from', opts, from0))}${field(t('到'), select('to', opts, to0))}<div class="segmented" role="group">${[['table', t('按表格')], ['lines', t('按行')]].map(([k, l], i) => `<button type="button" data-diff-mode="${k}" class="${i ? '' : 'active'}">${l}</button>`).join('')}</div></div><div id="fdiff-out" class="diff-out"></div></div>`, null, { wide: true });
  let mode = 'table';
  let last = null;
  const show = async () => {
    const out = $('#fdiff-out');
    const a = $('#dialog-content [name=from]').value;
    const b = $('#dialog-content [name=to]').value;
    if (a === b) { out.innerHTML = `<p class="notice">${t('請選擇兩個不同的版本。')}</p>`; return; }
    out.innerHTML = `<p class="muted">${t('載入中…')}</p>`;
    try { last = await get(`/api/v1/files/${enc(f.id)}/diff?${qs({ from: a, to: b })}`); out.innerHTML = mode === 'table' ? diffTableHtml(last) : diffLinesHtml(last); } catch (err) { out.innerHTML = `<p class="notice warn">${esc(err.message)}</p>`; }
  };
  $('#fdiff-root').addEventListener('change', show);
  $('#fdiff-root').addEventListener('click', e => {
    const b = e.target.closest('[data-diff-mode]');
    if (!b) return;
    mode = b.dataset.diffMode;
    $$('[data-diff-mode]').forEach(x => x.classList.toggle('active', x === b));
    if (last) $('#fdiff-out').innerHTML = mode === 'table' ? diffTableHtml(last) : diffLinesHtml(last);
  });
  if (opts.length > 1) show(); else $('#fdiff-out').innerHTML = `<p class="notice">${t('只有一個版本，沒有更早的版本可比較。')}</p>`;
}

async function publishFileDialog(f, { confirmGitEdit = false } = {}) {
  const dry = await post(`/api/v1/files/${enc(f.id)}/publish`, { dryRun: true, ...(confirmGitEdit ? { confirmGitEdit: true } : {}) });
  const x = dry.data;
  // 只有圖表用它的文檔不會跟著變：圖表固定讀文檔發布時的附件版本（docs/design/interactive-charts.md §4）
  const all = x.referrers || [];
  const refs = all.filter(r => !r.chartOnly);
  const charts = all.filter(r => r.charts);
  modal(t('發布 {name} v{v}', { name: f.name, v: x.to }), `<div id="fpub-root">
    ${refs.length ? `<p class="notice warn">${esc(t('發布後，引用它的 {n} 篇已發布文檔都會看到新版本：', { n: refs.length }))}</p><ul class="att-plan">${refs.map(r => `<li><a href="#doc/${esc(r.id)}">${esc(r.id)}</a>《${esc(r.title)}》</li>`).join('')}</ul>` : `<p class="notice">${x.first ? t('首次發布：讀者從此能看到並下載它。') : all.length ? t('沒有已發布的文檔會跟著改變。') : t('沒有已發布的文檔引用它。')}</p>`}
    ${charts.length ? `<p class="notice">${esc(t('{ids} 的圖表固定用文檔發布時的版本，不會跟著變；要更新圖表，請發布那篇文檔的新修訂。', { ids: charts.map(r => r.id).join(t('、')) }))}</p>` : ''}
    ${f.pending?.forDoc && !confirmGitEdit ? `<p class="muted small">${esc(t('這個版本是在 {id} 裡上傳的，通常隨那篇文檔一起發布。', { id: f.pending.forDoc }))}</p>` : ''}
    ${field(t('版本說明'), input('note', f.pending?.note || '', `maxlength="200" placeholder="${esc(t('這一版改了什麼'))}"`))}
    <p class="muted small">${t('一次 Git 提交。')}</p></div>`, {
    label: t('發布 v{v}', { v: x.to }),
    run: async () => {
      const r = await post(`/api/v1/files/${enc(f.id)}/publish`, { note: $('#fpub-root [name=note]').value, ...(confirmGitEdit ? { confirmGitEdit: true } : {}) });
      toast(t('已發布 {id} v{v}', { id: f.id, v: r.data.version ?? x.to }));
      ctx.render();
    }
  });
}

function organizeFileDialog(f, { folderOptions = '' } = {}) {
  const human = isHuman();
  modal(t('整理 · {name}', { name: f.name }), `${folderOptions}<p class="notice">${t('說明、標籤、關聯主體即時生效，不產生新版本。改名稱、移動只限人。')}</p>
    ${field(t('說明'), textarea('summary', f.summary || '', 'rows="2" maxlength="200"'), t('一兩句話說明這張表是什麼、什麼時候用'))}
    ${field(t('標籤'), input('tags', (f.tags || []).join('、')), t('用頓號或逗號分隔'))}
    ${field(t('關聯主體'), input('subjects', (f.subjects || []).join('、')), t('主體 ID，用頓號或逗號分隔'))}
    ${human ? `<div class="field-pair">${field(t('名稱'), input('name', f.name, 'maxlength="64"'))}${field(t('文件夾'), input('folder', f.folder, 'list="folder-options"'))}</div>` : ''}`, {
    label: t('保存'),
    run: async () => {
      const c = $('#dialog-content');
      const split = v => String(v || '').split(/[,，、\s]+/).map(x => x.trim()).filter(Boolean);
      const body = { summary: $('[name=summary]', c).value, tags: $('[name=tags]', c).value.split(/[,，、]/).map(x => x.trim()).filter(Boolean), subjects: split($('[name=subjects]', c).value) };
      if (human) {
        if ($('[name=name]', c).value.trim() !== f.name) body.name = $('[name=name]', c).value.trim();
        if ($('[name=folder]', c).value.trim() !== f.folder) body.folder = $('[name=folder]', c).value.trim();
      }
      await patch(`/api/v1/files/${enc(f.id)}`, body);
      toast(t('已保存'));
      ctx.render();
    }
  });
}

function obsoleteFileDialog(f) {
  modal(t('廢止 · {name}', { name: f.name }), `<p class="notice warn">${esc(t('廢止後仍可下載；引用它的 {n} 篇文檔在體檢時會收到提醒，請改引用替代者。', { n: f.linkedBy.length }))}</p>${field(t('原因'), input('reason', '', 'required maxlength="200"'))}${field(t('替代附件（選填）'), input('replacedBy', '', 'placeholder="FILE-0002"'))}`, {
    label: t('確認廢止'),
    run: async () => { await post(`/api/v1/files/${enc(f.id)}/obsolete`, formData($('#dialog-content'))); toast(t('已廢止')); ctx.render(); }
  });
}

async function pageFile({ param }) {
  const id = String(param || '').split('?')[0].split('/')[0];
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  const [f, history] = await Promise.all([get(`/api/v1/files/${enc(id)}`), get(`/api/v1/files/${enc(id)}/history`).catch(() => null)]);
  const st = { side: p.get('pending') === '1' && f.pending ? 'pending' : f.version ? 'current' : 'pending', filter: '', sort: null, dir: 1, data: null };
  const obsolete = f.status === '已廢止';
  const cur = f.versions[0] || null;
  const metaLine = [f.id, 'CSV', f.version ? `v${f.version}` : t('未發布'), tv(f.status), cur ? t('{who} 於 {date} 發布', { who: who(cur.publishedBy), date: day(cur.publishedAt) }) : null].filter(Boolean).join(' · ');
  setHeading(f.name, metaLine, [t('文檔庫'), t('文檔'), ...f.folder.split('/'), f.name].join(' › '));
  document.title = `${f.name} · ${ctx.title}`;
  const canDiscard = f.pending && canWrite() && (isOwner() || f.pending.uploadedBy?.id === me()?.id);
  const more = [];
  if (canWrite() && !obsolete) more.push(`<button type="button" data-fact="organize">${t('整理（說明、標籤、名稱、移動）')}</button>`);
  if (canDiscard) more.push(`<button type="button" data-fact="discard">${f.version ? t('丟棄待發布版本') : t('刪除這個附件')}</button>`);
  if (isOwner() && f.version && !obsolete) more.push(`<button type="button" data-fact="obsolete" class="danger-text">${t('廢止')}</button>`);
  if (me()?.isAdmin) more.push(`<button type="button" data-fact="remove" class="danger-text">${t('刪除（管理員）')}</button>`);
  const dlHref = f.version ? f.download : `${f.download}?pending=1`;
  setActions(`<div class="actions" id="file-actions"><a class="button" href="${esc(dlHref)}" download>${t('下載')}</a>${canWrite() && !obsolete ? `<button class="button" data-fact="upload">${t('上傳新版本')}</button>` : ''}<button class="button" data-fact="diff"${f.versions.length + (f.pending ? 1 : 0) > 1 && canWrite() ? '' : ' disabled'}>${t('版本差異')}</button>${f.git?.url ? `<a class="button" href="${esc(f.git.url)}" target="_blank" rel="noopener noreferrer">${t('在 Git 中查看')}</a>` : `<button class="button" data-fact="git">${t('在 Git 中查看')}</button>`}${more.length ? `<details class="menu"><summary class="button">${t('更多')}</summary><div class="menu-list">${more.join('')}</div></details>` : ''}${f.pending && canWrite() ? `<button class="button primary" data-fact="publish">${t('發布 v{v}…', { v: f.pending.version })}</button>` : ''}<input type="file" id="file-version-pick" accept=".csv,text/csv" hidden></div>`);

  const notes = [];
  if (obsolete) notes.push(`<div class="notice warn">${esc(t('已廢止（{date}）：{reason}', { date: day(f.obsoleteAt), reason: f.obsoleteReason || '—' }))}${f.replacedBy ? ` ${t('替代者：')}<a href="#file/${esc(f.replacedBy)}">${esc(f.replacedBy)}</a>` : ''}</div>`);
  if (f.pending) {
    const text = f.version ? t('v{v} 待發布：{who} 於 {time} 上傳。', { v: f.pending.version, who: who(f.pending.uploadedBy), time: fmtTime(f.pending.uploadedAt) }) : t('還沒有發布：{who} 於 {time} 上傳，讀者看不到。', { who: who(f.pending.uploadedBy), time: fmtTime(f.pending.uploadedAt) });
    const forDoc = f.pending.forDoc ? ` ${t('在 {id} 裡上傳，隨它一起發布。', { id: `<a href="#doc/${esc(f.pending.forDoc)}">${esc(f.pending.forDoc)}</a>` })}` : '';
    notes.push(`<div class="notice warn">${esc(text)}${forDoc}${f.pending.note ? ` <span class="muted">${esc(f.pending.note)}</span>` : ''}${f.version ? ` <button type="button" class="text-btn" data-fact="diff">${t('查看差異')}</button>` : ''}${canWrite() ? ` · <button type="button" class="text-btn" data-fact="publish">${t('發布')}</button>` : ''}${canDiscard ? ` · <button type="button" class="text-btn" data-fact="discard">${t('丟棄')}</button>` : ''}</div>`);
  }
  if (f.editedInGit && isHuman() && canWrite() && !f.pending) notes.push(`<div class="notice warn">${t('已發布的檔案在 Git 中被直接修改過，還沒有確認為新版本。')} <button type="button" class="text-btn" data-fact="confirm-git">${t('確認為新版本')}</button></div>`);
  if ((f.csv?.formulas || 0) > 0) notes.push(`<div class="notice">${esc(t('有 {n} 個儲存格以 = + - @ 開頭，用 Excel 打開時可能被當成公式。', { n: f.csv.formulas }))}</div>`);

  const csv = st.side === 'pending' && f.pending ? f.pending.csv : f.csv;
  const info = [
    [t('名稱'), esc(f.name)],
    [t('文件夾'), `<a href="#docs?folder=${enc(f.folder)}">${esc(f.folder)}</a>`],
    [t('大小'), esc(shapeText(f) || '—')],
    [t('分隔符'), esc(DELIMITER_TEXT[csv?.delimiter]?.() || csv?.delimiter || '—')],
    [t('編碼'), esc(t('UTF-8（帶 BOM）'))],
    [t('說明'), f.summary ? esc(f.summary) : '<span class="muted">—</span>'],
    [t('標籤'), (f.tags || []).map(x => `<span class="tag">${esc(x)}</span>`).join(' ') || '<span class="muted">—</span>'],
    [t('關聯主體'), (f.subjectInfo || []).map(s => `<a class="ref" href="#subject/${esc(s.id)}"><span class="ref-id">${esc(s.id)}</span>${esc(s.name || '')}</a>`).join(' ') || '<span class="muted">—</span>'],
    [t('檔案'), `<span class="mono small">${esc(f.git?.file || f.path || '—')}</span>`]
  ];
  const linked = f.linkedBy.map(x => `<div class="backlink"><span class="grow"><a href="#doc/${esc(x.id)}">${esc(x.title)}</a><span class="cell-sub">${esc(x.id)} · ${esc(x.side === 'draft' ? t('草稿') : tv(x.status))}${x.version ? ` v${esc(x.version)}` : ''}</span></span>${x.updatesOnPublish ? pill(t('發布後看到新版本'), 'amber') : ''}</div>`).join('');
  const versions = f.versions.map((v, i) => `<li class="tl-publish"><strong>v${esc(v.version)}</strong>${v.note ? ` ${esc(v.note)}` : ''}<span class="cell-sub">${esc(t('{who} 發布', { who: who(v.publishedBy) }))} · ${esc(fmtTime(v.publishedAt))}${v.withDoc ? ` · ${esc(t('隨 {id} 發布', { id: v.withDoc }))}` : ''}${v.fromGit ? ` · ${esc(t('確認 Git 中的修改'))}` : ''}${v.method === 'delegated' ? ` · ${esc(t('授權發布（{scope}）', { scope: v.scope || 'docs:publish' }))}` : v.via === 'api' ? ` · ${esc(t('經 API'))}` : ''} · ${esc(fmtSize(v.size))}${v.csv ? ` · ${esc(t('{n} 行', { n: num(v.csv.rows) }))}` : ''}</span><span class="tl-ops"><a class="text-btn" href="${esc(f.download)}?version=${esc(v.version)}" download>${t('下載')}</a>${i < f.versions.length - 1 && canWrite() ? `<button type="button" class="text-btn" data-diff-to="${esc(v.version)}">${t('與上一版比較')}</button>` : ''}</span></li>`).join('');
  const pendingLi = f.pending ? `<li class="tl-draft"><strong>${esc(t('v{v} 待發布', { v: f.pending.version }))}</strong>${f.pending.note ? ` ${esc(f.pending.note)}` : ''}<span class="cell-sub">${esc(t('{who} 上傳', { who: who(f.pending.uploadedBy) }))} · ${esc(fmtTime(f.pending.uploadedAt))}</span></li>` : '';

  content().innerHTML = `<div id="file-root"><div class="doc-notes">${notes.join('')}</div><div class="doc-page">
    <section class="panel doc-article"><div class="panel-header"><h2>${t('預覽')}</h2><div class="actions">${f.pending && f.version ? `<div class="segmented" role="group">${[['current', t('當前 v{v}', { v: f.version })], ['pending', t('v{v} 待發布', { v: f.pending.version })]].map(([k, l]) => `<button type="button" data-side="${k}" class="${st.side === k ? 'active' : ''}">${esc(l)}</button>`).join('')}</div>` : ''}<input type="search" id="sheet-q" placeholder="${esc(t('篩選行'))}" aria-label="${esc(t('篩選行'))}"></div></div><div id="sheet-out"><p class="panel-body muted">${t('載入中…')}</p></div><div class="preview-foot" id="sheet-foot"></div></section>
    <aside class="stack doc-side">
      ${panel(t('資訊'), `<div class="panel-body"><dl class="kv">${info.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>${csv?.header?.length ? `<h3>${t('列（{n}）', { n: csv.columns })}</h3><div class="chip-row">${csv.header.map(h => `<span class="tag">${esc(h)}</span>`).join(' ')}</div>` : ''}</div>`, canWrite() && !obsolete ? `<button type="button" class="text-btn" data-fact="organize">${t('編輯')}</button>` : '')}
      ${panel(t('被引用（{n}）', { n: f.linkedBy.length }), `<div class="panel-body">${linked || `<p class="muted">${t('還沒有文檔引用它。在文檔正文寫 [[{id}]] 即可引用。', { id: f.id })}</p>`}</div>`, `<button type="button" class="text-btn" data-copy-ref="${esc(f.id)}">${t('複製引用寫法')}</button>`)}
      ${panel(t('版本'), `<div class="panel-body"><ul class="timeline doc-timeline">${pendingLi}${versions || `<li>${t('還沒有發布過')}</li>`}</ul>${history?.events?.length ? `<details class="file-events"><summary>${t('提交記錄（{n}）', { n: history.events.length })}</summary><ul class="timeline">${history.events.slice(0, 30).map(ev => `<li><span class="mono-hash">${esc(ev.hash.slice(0, 7))}</span> ${esc(ev.subject)}<span class="cell-sub">${esc(td(ev.author))} · ${esc(fmtTime(ev.date))}</span></li>`).join('')}</ul></details>` : ''}</div>`)}
    </aside></div></div>`;

  const loadRows = async ({ more = false } = {}) => {
    const out = $('#sheet-out');
    if (!out) return;
    try {
      const offset = more && st.data ? st.data.rows.length : 0;
      const data = await get(`/api/v1/files/${enc(f.id)}/rows?${qs({ offset, limit: PREVIEW_ROWS, pending: st.side === 'pending' && f.version ? '1' : !f.version ? '1' : '' })}`);
      if (more && st.data) { st.data.rows.push(...data.rows); st.data.next = data.next; } else st.data = { ...data, offset: 0 };
      renderSheet();
    } catch (err) { out.innerHTML = `<p class="panel-body notice warn">${esc(err.message)}</p>`; }
  };
  const renderSheet = () => {
    const d = st.data;
    $('#sheet-out').innerHTML = sheetTable(d, st);
    $('#sheet-foot').innerHTML = `<span>${esc(t('共 {n} 行 · 已載入 {m} 行', { n: num(d.total), m: num(d.rows.length) }))}${st.filter ? ` · ${esc(t('只在已載入的行中篩選'))}` : ''}</span>${d.next ? `<button type="button" class="text-btn" data-fact="more">${t('再載入 {n} 行', { n: Math.min(PREVIEW_ROWS, d.total - d.rows.length) })}</button>` : ''}`;
  };
  loadRows();

  const act = async name => {
    switch (name) {
      case 'upload': return $('#file-version-pick').click();
      case 'diff': return diffDialog(f);
      case 'publish': return publishFileDialog(f);
      case 'confirm-git': return publishFileDialog(f, { confirmGitEdit: true });
      case 'organize': return organizeFileDialog(f, { folderOptions: ctx.folderOptions?.() || '' });
      case 'obsolete': return obsoleteFileDialog(f);
      case 'discard': return modal(f.version ? t('丟棄 {name} 的待發布版本', { name: f.name }) : t('刪除 {name}', { name: f.name }), `<p class="notice warn">${f.version ? t('丟棄後當前版本不變。') : t('這個附件從未發布，刪除後只在 Git 歷史中保留；引用它的草稿會在體檢時提醒。')}</p>`, { label: t('確認'), run: async () => { const r = await del(`/api/v1/files/${enc(f.id)}/pending`); toast(t('已丟棄')); if (r.data.deleted) location.hash = 'docs'; else ctx.render(); } });
      case 'remove': return modal(t('刪除 {id}', { id: f.id }), `<p class="notice warn">${esc(t('刪除會移除檔案和元數據（Git 歷史仍保留），引用它的 {n} 篇文檔會出現失效引用。正常情況請用「廢止」。', { n: f.linkedBy.length }))}</p>`, { label: t('確認刪除'), run: async () => { await del(`/api/v1/files/${enc(f.id)}`); toast(t('已刪除')); location.hash = 'docs'; } });
      case 'more': return loadRows({ more: true });
      case 'git': {
        const file = f.git?.file || f.path || '';
        modal(t('在 Git 中查看'), `<p class="notice">${t('知識倉庫的遠端不是 GitHub 或 GitLab，或還沒有配置遠端。檔案在倉庫中的路徑：')}</p><div class="copy-row" style="margin-top:10px"><code>${esc(file)}</code><button type="button" class="button" id="copy-file-path">${t('複製')}</button></div>`);
        $('#copy-file-path').onclick = () => copy(file);
        return null;
      }
      default: return null;
    }
  };
  const root = $('#file-root');
  root.addEventListener('click', e => {
    const b = e.target.closest('[data-fact]');
    if (b) return act(b.dataset.fact).catch(showError);
    const s = e.target.closest('[data-sheet-sort]');
    if (s) { const j = Number(s.dataset.sheetSort); st.dir = st.sort === j ? -st.dir : 1; st.sort = j; return renderSheet(); }
    const side = e.target.closest('[data-side]');
    if (side) { st.side = side.dataset.side; $$('[data-side]', root).forEach(x => x.classList.toggle('active', x === side)); return loadRows(); }
    const dt = e.target.closest('[data-diff-to]');
    if (dt) { const i = f.versions.findIndex(v => String(v.version) === dt.dataset.diffTo); return diffDialog(f, { to: dt.dataset.diffTo, from: String(f.versions[i + 1]?.version || '') }); }
    const cr = e.target.closest('[data-copy-ref]');
    if (cr) return copy(`[[${cr.dataset.copyRef}]]`);
    return null;
  });
  $('#file-actions').addEventListener('click', e => {
    const b = e.target.closest('[data-fact]');
    if (!b) return;
    b.closest('details')?.removeAttribute('open');
    act(b.dataset.fact).catch(showError);
  });
  let timer;
  $('#sheet-q').oninput = () => { clearTimeout(timer); timer = setTimeout(() => { st.filter = $('#sheet-q').value; if (st.data) renderSheet(); }, 200); };
  $('#file-version-pick').onchange = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      if (!isCsvFile(file)) throw new Error(t('這一版只收 CSV：Excel 請先另存為「CSV UTF-8（逗號分隔）」'));
      const out = await sendCsv(`/api/v1/files/${enc(f.id)}/versions?${qs({ base: f.etag })}`, file);
      uploadToast(out.duplicate ? t('內容和現在的版本相同，沒有變化') : t('已上傳 v{v}，待發布', { v: out.pendingVersion }), out.warnings);
      ctx.render();
    } catch (err) {
      if (err.code === 'file_conflict') return modal(t('有人先上傳了新版本'), `<p class="notice warn">${esc(err.message)}</p>`, { label: t('重新載入'), run: async () => ctx.render() });
      showError(err);
    }
  };
  if (p.get('publish') === '1' && f.pending && canWrite()) publishFileDialog(f).catch(showError);
  if (p.get('diff') === '1') diffDialog(f);
}

/** 主體頁「相關附件」、全局搜索的附件組共用的一行。 */
export function fileLinkRow(f) {
  return `<div class="att-row">${fileBadge()}<div class="grow"><a class="att-name" href="#file/${esc(f.id)}">${esc(f.name)}</a><span class="att-sub"><span class="mono">${esc(f.id)}</span>${shapeText(f) ? ` · ${esc(shapeText(f))}` : ''}${f.match ? ` · ${esc(f.match.field === 'content' ? t('第 {line} 行：{text}', { line: f.match.line, text: f.match.text }) : f.match.text || '')}` : ''}</span></div></div>`;
}

export function registerFilePages(PAGES) {
  PAGES.file = pageFile;
}

