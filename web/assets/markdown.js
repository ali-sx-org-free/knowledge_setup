// 文檔正文的 Markdown：安全渲染、章節切分、引用提取。前後端共用（不依賴 DOM，服務端與測試直接 import）。
//   renderMarkdown(md, { resolveRef, assetUrl })  → { html, toc }
//   renderInline(text, { resolveRef, assetUrl })   → 一行內的語法（代碼、粗體、斜體、刪除線、鏈接、引用），可以互相嵌套
//   parseSections(md)                              → 按 #、##、### 切分的章節（錨點與渲染時的標題 id 一致）
//   extractRefs(md)                                → 正文中的 [[ID]]、[[ID#錨點]]，和圖表（```kb-chart）讀的附件
// [[FILE-…]] 是附件：resolveRef 返回 file 時，行內顯示成附件標籤，單獨成段顯示成附件卡片。
// 安全規則：正文中的 HTML 一律轉義；鏈接只允許 http、https、mailto 和站內 #；圖片只顯示本文檔的附件（assets/檔名），
// 外部圖片顯示為鏈接，閱讀時不向外部發請求。

import { chartRefs } from './chart-core.js';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);

export const REF_RE = /\[\[([A-Z]{1,4}-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)(?:#([^\]\n]+))?\]\]/g;
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const COMMENT = /<!--[\s\S]*?-->/g;
const CODE_OR_COMMENT = /(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)|<!--[\s\S]*?-->/g;
export const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** 去掉行內標記，得到標題的純文字。 */
export function plainText(s) {
  return String(s || '')
    .replace(REF_RE, (m, id, a) => (a ? `${id}#${a}` : id))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|[^*\w])\*([^*]+)\*(?!\*)/g, '$1$2')
    .trim();
}

/** 章節錨點：標題純文字，空白換成 -，去掉網址中有特殊含義的字元。 */
export function slug(text) {
  return plainText(text).replace(/[#%?/\\"'<>&|^`{}]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'section';
}

/** 逐行標記是否在代碼塊內（代碼塊中的標題、引用、註釋都不算）。 */
function fenceMask(lines) {
  const mask = [];
  let open = null;
  for (const line of lines) {
    const m = FENCE.exec(line);
    if (open) {
      mask.push(true);
      if (m && m[1] === open) open = null;
    } else if (m) {
      open = m[1];
      mask.push(true);
    } else mask.push(false);
  }
  return mask;
}

/** 去掉代碼塊以外的 HTML 註釋（模板提示 <!-- 提示：… --> 預覽時不顯示）。keepCode：行內代碼裡寫的 `<!-- … -->` 是正文，保留。 */
export function stripComments(md, { keepCode = false } = {}) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const mask = fenceMask(lines);
  const out = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    const text = buf.join('\n');
    out.push(...(keepCode ? text.replace(CODE_OR_COMMENT, (m, tick) => (tick ? m : '')) : text.replace(COMMENT, '')).split('\n'));
    buf = [];
  };
  lines.forEach((l, i) => {
    if (mask[i]) { flush(); out.push(l); } else buf.push(l);
  });
  flush();
  return out.join('\n');
}

/**
 * 按標題切分章節。#、##、### 開新章節（#### 及更深留在所屬章節內）；第一個標題之前的內容是錨點為空的前言。
 * 返回 [{ level, heading, anchor, path, line, text, raw }]；line 從 1 起算，對應正文中的標題行。
 */
export function parseSections(md, { maxLevel = 3 } = {}) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const mask = fenceMask(lines);
  const sections = [];
  const used = new Map();
  const stack = [];
  let cur = { level: 0, heading: '', anchor: '', path: [], line: 1, rawLines: [] };
  const push = () => {
    const raw = cur.rawLines.join('\n');
    const text = stripComments(raw).trim();
    if (cur.level || text) sections.push({ level: cur.level, heading: cur.heading, anchor: cur.anchor, path: cur.path, line: cur.line, text, raw });
  };
  lines.forEach((line, i) => {
    const h = !mask[i] && HEADING.exec(line);
    if (h && h[1].length <= maxLevel) {
      push();
      const level = h[1].length;
      const heading = plainText(h[2]);
      let anchor = slug(h[2]);
      const n = (used.get(anchor) || 0) + 1;
      used.set(anchor, n);
      if (n > 1) anchor = `${anchor}-${n}`;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, heading });
      cur = { level, heading, anchor, path: stack.map(s => s.heading), line: i + 1, rawLines: [] };
    } else cur.rawLines.push(line);
  });
  push();
  return sections;
}

/** 正文中的引用（代碼塊和行內代碼中的不算）。圖表的配置寫在代碼圍欄裡，它讀的附件也是引用，帶 chart: true。 */
export function extractRefs(md) {
  const lines = String(md || '').split('\n');
  const mask = fenceMask(lines);
  const out = [];
  lines.forEach((l, i) => {
    if (mask[i]) return;
    const text = l.replace(/`[^`]*`/g, '');
    for (const m of text.matchAll(REF_RE)) out.push({ id: m[1], anchor: m[2] || null, line: i + 1 });
  });
  const charts = chartRefs(md);
  return charts.length ? [...out, ...charts.map(c => ({ id: c.id, anchor: null, line: c.line, chart: true }))].sort((a, b) => a.line - b.line) : out;
}

export function safeHref(href) {
  const h = String(href || '').trim();
  if (/^https?:\/\/[^\s<>"']+$/i.test(h)) return { href: h, external: true };
  if (/^mailto:[^\s<>"']+$/i.test(h)) return { href: h, external: true };
  if (/^#[^\s<>"']*$/.test(h)) return { href: h, external: false };
  return null;
}

const defaultRefHref = (id, anchor) => {
  const p = id.split('-')[0];
  const base = p === 'S' ? `#subject/${id}` : p === 'O' ? `#object/${id}` : p === 'DOC' ? `#doc/${id}` : p === 'FILE' ? `#file/${id}` : `#item/${id}`;
  return anchor ? `${base}/${encodeURIComponent(anchor)}` : base;
};

const INLINE = /\[\[([A-Z]{1,4}-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)(?:#([^\]\n]+))?\]\]|!\[([^\]\n]*)\]\(([^)\s]*)(?:\s+"[^"\n]*")?\)|\[([^\]\n]+)\]\(([^)\s]*)(?:\s+"[^"\n]*")?\)|<((?:https?:\/\/|mailto:)[^>\s]+)>/g;

/**
 * 附件引用（[[FILE-…]]）：resolveRef 返回 file 時顯示成附件標籤（類型、名稱、版本、下載）；
 * 單獨成段時顯示成附件卡片（說明、行列數、展開預覽、下載）。文字由調用方給（file.labels），這裡不翻譯。
 */
function fileParts(id, r) {
  const f = r.file || {};
  const state = r.state || 'ok';
  const href = r.href || defaultRefHref(id);
  const name = `<a class="file-ref-name" href="${escapeHtml(href)}"><span class="file-badge">${escapeHtml(f.badge || 'CSV')}</span><span class="ref-id">${escapeHtml(id)}</span>${escapeHtml(r.label || id)}</a>`;
  const ver = f.version ? `<span class="file-ver">${escapeHtml(f.version)}</span>` : '';
  const note = f.note ? `<span class="file-note">${escapeHtml(f.note)}</span>` : '';
  const dl = f.download ? `<a class="file-dl" href="${escapeHtml(f.download)}" download title="${escapeHtml(f.labels?.download || '')}" aria-label="${escapeHtml(`${f.labels?.download || ''} ${r.label || id}`.trim())}">⤓</a>` : '';
  return { f, state, name, ver, note, dl };
}

function renderFileRef(id, r) {
  const { state, name, ver, note, dl } = fileParts(id, r);
  return `<span class="file-ref file-${escapeHtml(state)}" data-ref="${escapeHtml(id)}" title="${escapeHtml(r.title || id)}">${name}${ver}${note}${dl}</span>`;
}

function renderFileCard(id, r) {
  const { f, state, name, ver, note } = fileParts(id, r);
  const labels = f.labels || {};
  const actions = [
    f.expand !== false && state !== 'missing' ? `<button type="button" class="text-btn" data-file-expand="${escapeHtml(id)}"${f.pending ? ' data-pending="1"' : ''}>${escapeHtml(labels.expand || '▸')}</button>` : '',
    f.download ? `<a class="text-btn" href="${escapeHtml(f.download)}" download>${escapeHtml(labels.download || '⤓')}</a>` : ''
  ].filter(Boolean).join('');
  return `<div class="file-card file-${escapeHtml(state)}" data-file="${escapeHtml(id)}" title="${escapeHtml(r.title || id)}"><div class="file-card-head">${name}${ver}${note}</div>${f.meta ? `<div class="file-card-meta">${escapeHtml(f.meta)}</div>` : ''}${f.summary ? `<p class="file-card-summary">${escapeHtml(f.summary)}</p>` : ''}${actions ? `<div class="file-card-actions">${actions}</div>` : ''}<div class="file-card-preview" hidden></div></div>`;
}

const FILE_LINE = /^\s*\[\[(FILE-[A-Za-z0-9]+)\]\]\s*$/;

function renderRef(id, anchor, opts) {
  const r = opts.resolveRef?.(id, anchor) || null;
  if (r?.file) return renderFileRef(id, r);
  const href = r?.href || defaultRefHref(id, anchor);
  const state = r?.state || (opts.resolveRef ? 'missing' : 'ok');
  const label = r?.label ? `${r.label}${anchor ? ` § ${anchor}` : ''}` : anchor ? `${id} § ${anchor}` : id;
  const badge = r?.level ? `<span class="ref-level lvl-${escapeHtml(r.level)}">${escapeHtml(r.level)}</span>` : '';
  const title = r?.title || id;
  const idPart = r?.label && r.label !== id ? `<span class="ref-id">${escapeHtml(id)}</span>` : '';
  return `<a class="ref ref-${escapeHtml(state)}" href="${escapeHtml(href)}" data-ref="${escapeHtml(id)}" title="${escapeHtml(title)}">${idPart}${escapeHtml(label)}${badge}</a>`;
}

/** 行內代碼的位置：開頭幾個反引號，結尾就要幾個（和 CommonMark 一樣）；中間的字元原樣保留。 */
function codeSpans(text) {
  const runs = [...text.matchAll(/`+/g)];
  const next = new Map();
  const close = [];
  for (let i = runs.length - 1; i >= 0; i--) {
    close[i] = next.get(runs[i][0].length);
    next.set(runs[i][0].length, i);
  }
  const spans = [];
  for (let i = 0; i < runs.length; i++) {
    const j = close[i];
    if (j === undefined) continue;
    const n = runs[i][0].length;
    const code = text.slice(runs[i].index + n, runs[j].index);
    // `` `a` ``：為了寫反引號而留的首尾空格不算內容
    spans.push({ start: runs[i].index, end: runs[j].index + n, code: /^ .*\S.* $/.test(code) ? code.slice(1, -1) : code });
    i = j;
  }
  return spans;
}

/**
 * 行內不再拆開的部分：代碼、引用、圖片、鏈接、<網址>，按位置排好。
 * 代碼優先：代碼裡的方括號不是鏈接；鏈接文字裡可以有完整的代碼，但不再有鏈接（inLink）。
 */
function atomsOf(text, { inLink } = {}) {
  const codes = codeSpans(text);
  if (inLink) return codes;
  const atoms = [];
  const re = new RegExp(INLINE);
  let k = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index;
    const end = re.lastIndex;
    while (k < codes.length && codes[k].end <= start) atoms.push(codes[k++]);
    const label = m[3] ?? m[5];
    const labelEnd = label === undefined ? start : start + (m[3] === undefined ? 1 : 2) + label.length;
    let j = k;
    while (j < codes.length && codes[j].start > start && codes[j].end <= labelEnd) j++;
    if (j < codes.length && codes[j].start < end) { re.lastIndex = codes[j].start < start ? codes[j].end : start + 1; continue; }
    atoms.push({ start, end, m });
    k = j;
  }
  return atoms.concat(codes.slice(k));
}

/**
 * 行內代碼。長的欄位清單先在逗號、頓號、分號後換行：<wbr> 只是可以換行的位置，複製出來的文字不變。
 * code-long：長到可以從中間斷開（短的名稱在表格裡不拆成兩行）；code-box：整段（整格）就是一條長代碼，顯示成一個框。
 */
function codeHtml(code, whole) {
  const cls = code.length <= 24 ? '' : whole && code.length > 60 ? ' class="code-long code-box"' : ' class="code-long"';
  return `<code${cls}>${code.split(/(?<=[,，、;；])(?=\S)/).map(escapeHtml).join('<wbr>')}</code>`;
}

function linkHtml(m, opts) {
  if (m[1]) return renderRef(m[1], m[2] || null, opts);
  if (m[3] !== undefined) {
    const alt = m[3].replace(/`/g, '');
    const src = m[4];
    const asset = /^assets\/(.+)$/.exec(src);
    if (asset && ASSET_NAME.test(asset[1]) && opts.assetUrl) return `<img src="${escapeHtml(opts.assetUrl(asset[1]))}" alt="${escapeHtml(alt)}" loading="lazy">`;
    const safe = safeHref(src);
    const label = `🖼 ${escapeHtml(alt || src)}`;
    return safe ? `<a href="${escapeHtml(safe.href)}" class="ext-image"${safe.external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>` : `<span class="ext-image">${label}</span>`;
  }
  if (m[5] !== undefined) {
    const safe = safeHref(m[6]);
    const label = renderInline(m[5], { ...opts, inLink: true });
    return safe ? `<a href="${escapeHtml(safe.href)}"${safe.external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>` : `<span class="unsafe-link" title="${escapeHtml(m[6])}">${label}</span>`;
  }
  const safe = safeHref(m[7]);
  return safe ? `<a href="${escapeHtml(safe.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(m[7])}</a>` : escapeHtml(m[0]);
}

const WORD = /\w/;
const TAGS = { 2: ['<strong>', '</strong>'], 1: ['<em>', '</em>'], '~': ['<del>', '</del>'] };

/**
 * 給強調標記（*、_、~~）配對，把標籤記在標記上（open、close），沒配上的照原樣顯示。做法同 CommonMark 的分隔符棧：
 * 由左往右，遇到可以結尾的標記就找最近一個可以配的開頭，兩者之間沒配上的開頭作廢，所以標籤一定正確嵌套。
 *   - 標記要貼著內容（`3 * 4 * 5` 不是斜體）；英文單詞中間的底線不是標記（user__name__id 原樣顯示）。
 *   - 一串星號最多開頭一次粗體、結尾一次粗體，多出來的照原樣顯示（遮罩用的 **** 不會整串消失）。
 *   - 例外：** a ** 這種標記和文字之間有空格的，中間只有純文字時仍算粗體。已有的文檔裡有這種寫法。
 */
function pairMarks(marks) {
  const stack = [];
  const last = {}; // 每種標記的上一個
  const floor = {}; // 這個位置之前找過了，沒有開頭可配，不重複找
  for (const c of marks) {
    const prev = last[c.ch];
    last[c.ch] = c;
    const canClose = c.ch !== '_' || !WORD.test(c.after);
    while (canClose && c.n) {
      const pair = c.n > 1 && !c.close.includes(TAGS[2][1]);
      const key = `${c.ch}${pair}${c.n % 2}${c.tightEnd}`;
      let i = stack.length - 1;
      let use = 0;
      for (; i >= 0 && stack[i].at >= (floor[key] ?? 0); i--) {
        const o = stack[i];
        if (o.ch !== c.ch) continue;
        const tight = o.tightStart && c.tightEnd;
        if (pair && o.n > 1 && !o.open.includes(TAGS[2][0]) && (tight || (o === prev && o.atoms === c.atoms))) use = 2;
        else if (o.n % 2 && c.n % 2 && tight && o.free) use = 1;
        if (use) break;
      }
      if (!use) { floor[key] = c.at; break; }
      const o = stack[i];
      const [open, close] = TAGS[c.ch === '~' ? '~' : use];
      o.open = open + o.open;
      c.close += close;
      o.n -= use;
      c.n -= use;
      c.free = true;
      stack.length = o.n ? i + 1 : i;
    }
    if (c.n && (c.free || c.ch !== '_')) stack.push(c);
  }
}

/**
 * 行內語法 → HTML。先切成記號（代碼、鏈接、引用、強調標記、文字），再給強調標記配對，
 * 所以粗體、斜體、刪除線裡可以有代碼、鏈接和引用，代碼裡的 *、_、[ 不會被當成標記。文字一律轉義。
 */
export function renderInline(text, opts = {}) {
  const s = String(text ?? '');
  const tokens = [];
  const marks = [];
  let atoms = 0;
  const plain = (from, to) => {
    let at = from;
    for (const m of s.slice(from, to).matchAll(/\*+|_+|~+/g)) {
      const n = m[0].length;
      if (m[0][0] === '~' && n !== 2) continue;
      const start = from + m.index;
      const before = s[start - 1] ?? ' ';
      const after = s[start + n] ?? ' ';
      const mark = { ch: m[0][0], n, at: start, atoms, before, after, tightStart: /\S/.test(after), tightEnd: /\S/.test(before), free: !WORD.test(before), open: '', close: '' };
      tokens.push(escapeHtml(s.slice(at, start)), mark);
      marks.push(mark);
      at = start + n;
    }
    tokens.push(escapeHtml(s.slice(at, to)));
  };
  let pos = 0;
  for (const a of atomsOf(s, opts)) {
    plain(pos, a.start);
    tokens.push(a.m ? linkHtml(a.m, opts) : codeHtml(a.code, a.start === 0 && a.end === s.length));
    atoms++;
    pos = a.end;
  }
  plain(pos, s.length);
  pairMarks(marks);
  return tokens.map(x => (typeof x === 'string' ? x : x.close + x.ch.repeat(x.n) + x.open)).join('');
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
/** 表格的一行 → 各格的文字（格子裡的 \| 還原成 |）。 */
export const cellsOf = row => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));

function renderList(lines, opts) {
  // lines：連續的列表行（含縮排的續行）；按第一個標記的縮排分項，更深的縮排遞歸成子列表
  const first = LIST_ITEM.exec(lines[0]);
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const start = ordered ? parseInt(first[2], 10) : 1;
  const items = [];
  for (const line of lines) {
    const m = LIST_ITEM.exec(line);
    if (m && m[1].length <= indent) items.push({ head: m[3], rest: [] });
    else if (items.length) items[items.length - 1].rest.push(line);
  }
  const lis = items.map(it => {
    let head = it.head;
    let box = '';
    const task = /^\[([ xX])\]\s+(.*)$/.exec(head);
    if (task) { box = task[1] === ' ' ? '<span class="task">☐</span> ' : '<span class="task done">☑</span> '; head = task[2]; }
    const sub = [];
    const text = [];
    let inSub = false;
    for (const r of it.rest) {
      if (LIST_ITEM.test(r) || (inSub && /^\s+\S/.test(r))) { inSub = true; sub.push(r); } else if (r.trim()) text.push(r.trim());
    }
    return `<li>${box}${renderInline([head, ...text].join(' '), opts)}${sub.length ? renderList(sub, opts) : ''}</li>`;
  });
  return ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${lis.join('')}</ol>` : `<ul>${lis.join('')}</ul>`;
}

function renderBlocks(lines, opts, ctx) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      const lang = line.trim().slice(3).trim().split(/\s+/)[0];
      const buf = [];
      i++;
      while (i < lines.length && !(FENCE.exec(lines[i]) && FENCE.exec(lines[i])[1] === fence[1])) buf.push(lines[i++]);
      i++;
      out.push(`<pre${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><code>${escapeHtml(buf.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const h = HEADING.exec(line);
    if (h) {
      const level = h[1].length;
      const tagLevel = Math.min(6, Math.max(2, level));
      let anchor = null;
      if (level <= 3 && ctx.sections) {
        anchor = ctx.sections[ctx.si++]?.anchor || slug(h[2]);
        ctx.toc.push({ level, text: plainText(h[2]), anchor });
      }
      out.push(`<h${tagLevel}${anchor ? ` id="sec-${escapeHtml(anchor)}" data-anchor="${escapeHtml(anchor)}"` : ''}>${renderInline(h[2], opts)}</h${tagLevel}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${renderBlocks(buf, opts, { toc: [], sections: null, si: 0 })}</blockquote>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = cellsOf(line);
      const align = cellsOf(lines[i + 1]).map(c => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : null));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cellsOf(lines[i++]));
      const td = (c, j, tag) => `<${tag}${align[j] ? ` style="text-align:${align[j]}"` : ''}>${renderInline(c, opts)}</${tag}>`;
      out.push(`<div class="table-scroll"><table><thead><tr>${head.map((c, j) => td(c, j, 'th')).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, j) => td(r[j] ?? '', j, 'td')).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (LIST_ITEM.test(line)) {
      const buf = [];
      while (i < lines.length && (LIST_ITEM.test(lines[i]) || (/^\s+\S/.test(lines[i]) && buf.length) || (!lines[i].trim() && i + 1 < lines.length && /^\s+([-*+]|\d+[.)])\s/.test(lines[i + 1])))) {
        if (lines[i].trim()) buf.push(lines[i]);
        i++;
      }
      out.push(renderList(buf, opts));
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !HEADING.test(lines[i]) && !FENCE.test(lines[i]) && !/^\s*>/.test(lines[i]) && !LIST_ITEM.test(lines[i]) && !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))) para.push(lines[i++]);
    if (!para.length) { out.push(`<p>${renderInline(lines[i++], opts)}</p>`); continue; }
    if (para.length === 1 && FILE_LINE.test(para[0])) {
      const id = FILE_LINE.exec(para[0])[1];
      const r = opts.resolveRef?.(id, null) || null;
      if (r?.file) { out.push(renderFileCard(id, r)); continue; }
    }
    out.push(`<p>${para.map(p => renderInline(p.trim(), opts)).join(para.length > 1 ? '<br>' : '')}</p>`);
  }
  return out.join('\n');
}

/**
 * 渲染文檔正文。
 * @param {string} md
 * @param {object} [opts]
 * @param {(id: string, anchor: string|null) => ({ href?, label?, level?, state?: 'ok'|'e1'|'missing'|'draft', title?, file? }|null)} [opts.resolveRef]
 *        file：附件的顯示資訊 { badge, version, note, meta, summary, download, pending, labels: { expand, download } }
 * @param {(name: string) => string} [opts.assetUrl]  本文檔附件的地址；不提供時圖片顯示為文字
 */
export function renderMarkdown(md, opts = {}) {
  const source = stripComments(md, { keepCode: true });
  const sections = parseSections(source).filter(s => s.level);
  const ctx = { toc: [], sections, si: 0 };
  const html = renderBlocks(source.split('\n'), opts, ctx);
  return { html, toc: ctx.toc };
}
