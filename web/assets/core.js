// 後台共用：Portal 外殼（沿用視覺樣式包 shell.js 的結構與行為）、API 呼叫、表單與格式化工具。
import { t, tk, tv, locale } from './i18n.js';
import { renderInline } from './markdown.js';
export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 人和智能體寫的多行或很長的文字（說明、建表語句…）：保留換行和縮排，最多約十行高，其餘在框裡捲動；短文字照舊。 */
export const longText = value => {
  const s = String(value ?? '').trim();
  return s.includes('\n') || s.length > 300 ? `<span class="long-text">${esc(s)}</span>` : esc(s);
};

/** 結構化值保留標量原文；枚舉映射顯示編碼與含義，陣列和巢狀值保留 JSON 結構。返回純文字，渲染時仍須 esc()。 */
export function structuredValueText(value) {
  if (value === undefined) return '';
  if (value === null || typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return JSON.stringify(value);
  const entries = Object.entries(value);
  if (!entries.length) return '{}';
  if (entries.every(([key]) => /^-?(0|[1-9]\d*)$/.test(key))) {
    entries.sort(([a], [b]) => BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
  }
  return entries.map(([key, item]) => `${key}: ${item !== null && typeof item === 'object' ? JSON.stringify(item) : String(item)}`).join('; ');
}

const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17.5h7m-3.5-3.5v7"/>',
  node: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="10" cy="18" r="2.5"/><path d="M8.3 7l7.4.8M7.2 8.2l2 7.4M16.6 10l-5 6"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  shield: '<path d="M12 3l7 3v6c0 4.2-3 7.6-7 9-4-1.4-7-4.8-7-9V6z"/><path d="M9 12l2 2 4-4"/>',
  bolt: '<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>',
  plug: '<path d="M9 3v5M15 3v5M7 8h10v4a5 5 0 0 1-10 0zM12 17v4"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.3"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20.5 20.5l-4.9-4.9"/>',
  filter: '<path d="M4 5h16l-6 7.5V19l-4 1.5v-8z"/>',
  rail: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
  fire: '<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5.3 1.5 1 2.5 2 3 0-3 .5-6 1-8.5z"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  matrix: '<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>'
};
export const icon = (name = 'grid') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">${ICONS[name] || ICONS.grid}</svg>`;

/** 兩級 Portal：頂部第一級、左側第二級；支持 #page/參數 形式的詳情路由。 */
export function shell(config, route) {
  $('#brand').innerHTML = `<span class="brand-mark">${icon('node')}</span><span>${esc(config.title)}<small>${esc(config.subtitle)}</small></span>`;
  const groups = config.groups.filter(g => !g.hidden);
  const all = groups.flatMap(g => g.pages.map(p => ({ ...p, group: g })));
  const entry = all.find(p => p.id === route.page) || all.find(p => (p.aliases || []).includes(route.page)) || all[0];
  const group = entry.group;
  $('#topnav').innerHTML = groups.map(g => `<a href="#${g.pages[0].id}" class="${g.id === group.id ? 'active' : ''}" ${g.id === group.id ? 'aria-current="true"' : ''}>${esc(g.name)}</a>`).join('');
  $('#side-heading').innerHTML = `<small>${esc(group.en)}</small><strong>${esc(group.name)}</strong>`;
  $('#sidenav').innerHTML = group.pages.map(p => `<a href="#${p.id}" class="${p.id === entry.id ? 'active' : ''}" ${p.id === entry.id ? 'aria-current="page"' : ''} title="${esc(p.name)}"><span class="nav-icon">${icon(p.icon || group.icon)}</span><span class="nav-text">${esc(p.name)}</span></a>`).join('');
  setHeading(entry.name, entry.desc || '', group.name + ' › ' + entry.name);
  document.title = entry.name + ' · ' + config.title;
  $('#sidebar').classList.remove('open');
  $('#menu-toggle').setAttribute('aria-expanded', 'false');
  $('#page-actions').innerHTML = '';
  return entry;
}

export function setHeading(title, desc, crumb) {
  $('#title').textContent = title;
  const text = desc || '';
  $('#description').textContent = text;
  $('#description').title = text.length > 80 || text.includes('\n') ? text : ''; // 頁頭最多顯示四行，移上去看全文
  if (crumb) $('#crumb').textContent = crumb;
}

let toastTimer;
/** 提示條；action = { label, run } 時帶一個按鈕（例如批量後的「撤銷」，保留 ms 毫秒）。 */
export function toast(text, ms = 3200, action = null) {
  const box = $('#toast');
  box.textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label;
    b.onclick = async () => {
      box.hidden = true;
      try { await action.run(); } catch (err) { showError(err); }
    };
    box.append(' ', b);
  }
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (box.hidden = true), ms);
}

/**
 * 打開對話框。action = { label, run }：主按鈕；run 返回 true 時不關閉。
 * opts.wide 寬版；opts.secondary = { label, run } 次按鈕；opts.note 頁腳左側的說明（例如按下主按鈕代表什麼）。
 */
let dialogSeq = 0;
export function modal(title, html, action, opts = {}) {
  const seq = ++dialogSeq;
  $('#dialog-title').textContent = title;
  // 上一個對話框掛在內容容器上的事件不留給下一個
  for (const k of ['onclick', 'onchange', 'oninput']) $('#dialog-content')[k] = null;
  $('#dialog-content').innerHTML = html;
  $('#dialog').classList.toggle('wide', !!opts.wide);
  const note = $('#dialog-note');
  if (note) {
    note.hidden = !opts.note;
    note.textContent = opts.note || '';
  }
  const wire = (btn, a) => {
    if (!btn) return;
    btn.hidden = !a;
    btn.disabled = false;
    if (!a) return;
    btn.textContent = a.label;
    btn.onclick = async () => {
      btn.disabled = true;
      $('.form-error', $('#dialog-content'))?.remove(); // 再按一次時清掉上一次的錯誤
      try {
        const keep = await a.run();
        if (keep !== true && seq === dialogSeq) $('#dialog').close(); // run 裡又打開了別的對話框時，不把它關掉
      } catch (err) {
        showError(err, $('#dialog-content'));
      } finally {
        btn.disabled = false;
      }
    };
  };
  wire($('#dialog-action'), action);
  wire($('#dialog-secondary'), opts.secondary);
  if (!$('#dialog').open) $('#dialog').showModal();
  const first = $('#dialog-content input, #dialog-content select, #dialog-content textarea');
  if (first) first.focus();
}
export const closeModal = () => $('#dialog').close();

export function showError(err, container) {
  const msg = err?.message || String(err);
  if (container) {
    let box = $('.form-error', container);
    if (!box) {
      box = document.createElement('div');
      box.className = 'notice warn form-error';
      container.prepend(box);
    }
    box.textContent = msg;
    box.scrollIntoView({ block: 'nearest' });
  } else toast(msg, 5000);
}

export function download(name, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copy(text) {
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch { /* HTTP 部署沒有 Clipboard API，改用同步選取複製。 */ }
  if (!copied) {
    const focus = document.activeElement;
    const selection = document.getSelection();
    const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
    const area = document.createElement('textarea');
    area.value = text;
    area.readOnly = true;
    area.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    // 模態對話框之外的元素是 inert；複製來源詳情時必須放在對話框內。
    (document.querySelector('dialog[open]') || document.body).append(area);
    try { area.select(); copied = document.execCommand('copy'); } catch { /* 留下可選取的原文供手動複製。 */ }
    finally {
      area.remove();
      focus?.focus({ preventScroll: true });
      if (selection) { selection.removeAllRanges(); ranges.forEach(range => selection.addRange(range)); }
    }
  }
  toast(copied ? t('已複製') : t('無法使用剪貼簿，請手動選取複製'));
  return copied;
}

// ---- API
export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || t('請求失敗（HTTP {status}）', { status }));
    this.status = status;
    this.code = body?.error?.code;
    this.body = body;
  }
}

export let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

export async function api(method, path, body) {
  const headers = { 'accept-language': locale() };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(path, { method, credentials: 'same-origin', headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (res.status === 401 && !path.endsWith('/login')) onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, json);
  if (json.warnings?.length) toast(t('提示：{text}', { text: json.warnings.join(t('；')) }), 6000);
  return json;
}
export const get = path => api('GET', path).then(r => r.data ?? r);
export const post = (path, body = {}) => api('POST', path, body);
export const put = (path, body = {}) => api('PUT', path, body);
export const patch = (path, body = {}) => api('PATCH', path, body);
export const del = path => api('DELETE', path);

// ---- 格式化
const LEVEL_KEYS = { L0: tk('L0 可靠'), L1: tk('L1 參考'), L2: tk('L2 探索'), E1: tk('E1 失效') };
export const LEVEL_TEXT = new Proxy(LEVEL_KEYS, { get: (o, k) => (Object.hasOwn(o, k) ? t(o[k]) : undefined) });
const LEVEL_CLASS = { L0: 'green', L1: 'blue', L2: 'amber', E1: 'red' };
export const level = l => (l ? `<span class="badge ${LEVEL_CLASS[l] || ''} lvl-${esc(l)}" title="${esc(LEVEL_TEXT[l] || l)}">${esc(LEVEL_TEXT[l] || l)}</span>` : '<span class="muted">—</span>');
// 主體的重要性：A 最重要，依次降低；Other 是其他領域，不和 A–D 比較。沒有評級的不顯示任何東西
const IMPORTANCE_KEYS = { A: tk('最重要'), B: tk('次於 A'), C: tk('次於 B'), D: tk('次於 C'), Other: tk('其他領域') };
export const IMPORTANCE = Object.keys(IMPORTANCE_KEYS);
export const importanceTitle = v => t('重要性 {value}：{desc}', { value: v, desc: t(IMPORTANCE_KEYS[v]) });
/** named：旁邊沒有「重要性」字樣時（標題、預覽）把它寫出來，免得單獨一個字母看不懂。 */
export const importance = (v, named = false) => (IMPORTANCE_KEYS[v] ? `<span class="badge imp imp-${v}" title="${esc(importanceTitle(v))}">${esc(named ? t('重要性 {value}', { value: v }) : v)}</span>` : '');
export const importanceOptions = () => [['', t('（不評級）')], ...IMPORTANCE.map(v => [v, `${v} — ${t(IMPORTANCE_KEYS[v])}`])];
export const pill = (s, c = '') => `<span class="badge ${c}">${esc(s)}</span>`;
/** 枚舉值（主體類型、客體狀態等）的徽章：顯示譯文，title 保留 API 原值。 */
export const vpill = (v, c = '', ctx) => `<span class="badge ${c}" title="${esc(v)}">${esc(tv(v, ctx))}</span>`;
export const tag = s => `<span class="tag">${esc(s)}</span>`;
export const idLink = (id, label) => {
  if (!id) return '';
  const href = id.startsWith('S-') ? `#subject/${id}` : id.startsWith('O-') ? `#object/${id}` : id.startsWith('DOC-') ? `#doc/${id}` : id.startsWith('FILE-') ? `#file/${id}` : id.startsWith('TPL-') ? '#doc-templates' : id.startsWith('ACT-') ? `#actions` : id.startsWith('P-') ? '#pipelines' : `#item/${id}`;
  return `<a href="${href}" class="tag">${esc(label || id)}</a>`;
};
export function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function ago(iso) {
  if (!iso) return '—';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return t('剛剛');
  if (s < 3600) return t('{n} 分鐘前', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n} 小時前', { n: Math.floor(s / 3600) });
  return t('{n} 天前', { n: Math.floor(s / 86400) });
}
export const pct = v => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`);

export function panel(title, body, extra = '', cls = '') {
  return `<section class="panel ${cls}"><div class="panel-header"><h2>${title}</h2><div class="actions">${extra}</div></div>${body}</section>`;
}

export function table(headers, rows, empty = t('沒有相符項目')) {
  return `<div class="table-scroll"><table><thead><tr>${headers.map(h => `<th${h.startsWith('#') ? ' class="numeric"' : ''}>${esc(h.replace(/^#/, ''))}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.join('') : `<tr><td colspan="${headers.length}" class="empty-cell">${esc(empty)}</td></tr>`}</tbody></table></div>`;
}

export function formData(root) {
  const out = {};
  for (const el of $$('[name]', root)) {
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.multiple) out[el.name] = [...el.selectedOptions].map(o => o.value);
    else out[el.name] = el.value;
  }
  return out;
}

export const field = (label, inner, hint = '') => `<label class="field">${esc(label)}${inner}${hint ? `<small>${esc(hint)}</small>` : ''}</label>`;
export const input = (name, value = '', attrs = '') => `<input name="${name}" value="${esc(value)}" ${attrs}>`;
export const select = (name, options, value = '', attrs = '') => `<select name="${name}" ${attrs}>${options.map(o => {
  const [v, l] = Array.isArray(o) ? o : [o, o];
  return `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`;
}).join('')}</select>`;
/** 行內的下拉選單：滑鼠選好就保存；用鍵盤時每按一下方向鍵都會觸發 change，所以等按 Enter 才保存。 */
export function saveOnPick(box, save) {
  let keyed = false;
  box.addEventListener('keydown', e => { keyed = e.key !== 'Enter'; });
  box.addEventListener('pointerdown', () => { keyed = false; });
  box.addEventListener('change', () => { if (!keyed) save(); });
}
export const textarea = (name, value = '', attrs = '') => `<textarea name="${name}" ${attrs}>${esc(value)}</textarea>`;

/** 極簡 Markdown 渲染（標題、段落、列表、表格、程式碼塊），給教程用；行內語法和文檔正文用同一套。 */
export function markdown(md) {
  const lines = String(md || '').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('```')) {
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) buf.push(lines[i++]);
      i++;
      out.push(`<pre>${esc(buf.join('\n'))}</pre>`);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { const n = Math.min(3, h[1].length + 1); out.push(`<h${n}>${renderInline(h[2])}</h${n}>`); i++; continue; }
    if (line.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]);
      const cells = r => r.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const head = cells(rows[0]);
      const body = rows.slice(2).map(cells);
      out.push(`<div class="table-scroll"><table><thead><tr>${head.map(c => `<th>${renderInline(c)}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td class="wrap">${renderInline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ''));
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map(x => `<li>${renderInline(x)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#|\||```|\s*([-*]|\d+\.)\s)/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${renderInline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}
