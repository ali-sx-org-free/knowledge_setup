// 文檔庫附件（第一步：CSV），設計見 docs/design/document-attachments.md。
// 附件是獨立條目 FILE-0001：已發布的當前版本在 docs/<文件夾>/FILE-0001-<名稱>.csv，待發布的新版本（含從未發布的）在
// docs/_drafts/FILE-0001.csv，說明、標籤、關聯和版本記錄在 docs/_files/FILE-0001.yaml。CSV 不能寫 front matter，
// 以檔名開頭的 FILE- 編號為準。一律保存為 UTF-8 帶 BOM；除了編碼和 BOM 不改內容。舊版本按記下的 Git blob ID 讀出。
// 讀者只看到已發布的版本；正文引用了的附件隨文檔發布；發布附件的新版本等於修改引用它的每一篇已發布文檔（§5.4）。
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import YAML from 'yaml';
import { RuleError, sourceOf } from './validity.js';
import { kindOfId, ID_PREFIX, FILE_STATUS, SCOPE_PUBLISH_DOCS, canDelegatePublish, isDocOwner } from './model.js';
import { analyzeCsv, parseCsv, columnName } from '../../web/assets/csv.js';
import { extractRefs } from '../../web/assets/markdown.js';
import { findSecrets } from '../services/doc-lint.js';
import { DOCS, DRAFTS, DEFAULT_FOLDER, folderOfPath, normalizeFolderPath } from './docs.js';
import { tr } from '../i18n/index.js';

export const FILES_DIR = 'docs/_files';
export const CSV_MAX_MB = 5;
export const CSV_MAX_MB_CAP = 20;
export const CSV_MAX_ROWS = 100000;
export const CSV_MAX_COLUMNS = 500;
export const ROWS_PAGE_MAX = 5000;
/** 單個 CSV 的位元組上限：KNOWLEDGE_CSV_MAX_MB（預設 5，最大 20）。 */
export const csvLimitBytes = env => {
  const n = Number(env?.KNOWLEDGE_CSV_MAX_MB);
  return Math.round((n > 0 ? Math.min(CSV_MAX_MB_CAP, n) : CSV_MAX_MB) * 1024 * 1024);
};

const META_ORDER = ['id', 'name', 'type', 'status', 'version', 'summary', 'tags', 'subjects', 'folder', 'csv', 'versions', 'pending', 'obsoleteReason', 'obsoleteAt', 'obsoleteBy', 'replacedBy', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const ILLEGAL_G = /[/\\:*?"<>|\u0000-\u001f]/g;
const DELIMITER_NAME = { ',': ',', ';': ';', '\t': 'Tab' };

const nowIso = () => new Date().toISOString();
const clean = v => (typeof v === 'string' ? v.trim() : v);
const uniq = list => [...new Set(list)];
const idList = v => (Array.isArray(v) ? v : v ? String(v).split(/[,，\s]+/) : []).map(x => String(x).trim()).filter(Boolean);
const fail = (status, code, message, extra = {}) => Object.assign(new RuleError(message, status, code), extra);
export const sha256Of = buf => crypto.createHash('sha256').update(buf).digest('hex');
/** Git 的 blob ID：上傳時就能算出，讀舊版本用 git cat-file blob。 */
export const gitBlobId = buf => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
const etagOfSha = sha => (sha ? String(sha).slice(0, 16) : null);
export const fileRefIds = body => uniq(extractRefs(body).map(r => r.id).filter(id => kindOfId(id) === 'file'));
const lineList = list => list.slice(0, 5).join(tr('、')) + (list.length > 5 ? tr(' 等') : '');

// ---------------------------------------------------------------- 名稱、編碼、檢查
/** 顯示名（也是下載時的檔名）：去掉路徑，檔名不允許的字元換成 -；必須是 .csv。 */
export function normalizeFileName(raw) {
  const s = String(raw ?? '').replace(/^.*[\\/]/, '').replace(ILLEGAL_G, '-').replace(/\s+/g, ' ').trim();
  if (!s) throw fail(400, 'invalid_input', tr('請提供檔名：查詢參數 name，或請求頭 X-File-Name（URL 編碼）'));
  if (!/\.csv$/i.test(s)) throw fail(415, 'unsupported_media_type', tr('這一版只收 CSV（.csv）檔案；Excel 請先另存為「CSV UTF-8（逗號分隔）」'));
  const base = s.slice(0, -4).replace(/[. ]+$/, '').replace(/^[. ]+/, '').trim();
  if (!base) throw fail(400, 'invalid_input', tr('檔名不能為空'));
  if ([...base].length > 60) throw fail(400, 'invalid_input', tr('檔名最長 60 字（不含 .csv）'));
  return `${base}.csv`;
}
/** 倉庫中的檔名：FILE-0001-<名稱>.csv。 */
export const diskNameOf = (id, name) => `${id}-${String(name).replace(/\.csv$/i, '')}.csv`;

/**
 * 判斷編碼並轉成 UTF-8 帶 BOM：接受 UTF-8（有沒有 BOM 都可以）和 GBK / GB18030；其他（UTF-16 等）返回 422。
 * 返回 { data（要保存的位元組）, text（不帶 BOM 的文字）, encoding（原始編碼）, bom（原來有沒有 BOM） }。
 */
export function decodeCsv(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw fail(400, 'invalid_input', tr('請求體是 CSV 檔案本身，不能為空'));
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) throw fail(422, 'invalid_csv', tr('不支援 UTF-16 編碼：請在 Excel 選「CSV UTF-8（逗號分隔）」另存'));
  if (buf.subarray(0, 4).toString('hex') === '504b0304' || buf.includes(0)) throw fail(415, 'unsupported_media_type', tr('看起來不是 CSV（可能是 Excel 檔改了擴展名）：請在 Excel 裡另存為 CSV'));
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const body = bom ? buf.subarray(3) : buf;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
    return { data: bom ? buf : Buffer.concat([BOM, body]), text, encoding: 'utf-8', bom };
  } catch {
    if (bom) throw fail(422, 'invalid_csv', tr('檔案標記為 UTF-8，但內容不是合法的 UTF-8'));
  }
  let text;
  try { text = new TextDecoder('gb18030', { fatal: true }).decode(body); } catch { throw fail(422, 'invalid_csv', tr('無法識別編碼：只接受 UTF-8 和 GBK（GB18030）。請在 Excel 選「CSV UTF-8（逗號分隔）」另存')); }
  return { data: Buffer.concat([BOM, Buffer.from(text, 'utf8')]), text, encoding: 'gb18030', bom: false };
}

/**
 * 上傳檢查（§4，在寫入事務之外做）：大小、是不是文字、編碼、能否解析、行列上限、機密、DDE；列數不一致和公式只提醒。
 * 返回 { data, text, size, sha256, blob, encoding, normalized, csv, warnings }。
 */
export function prepareCsv(buf, { maxBytes = csvLimitBytes() } = {}) {
  if (Buffer.isBuffer(buf) && buf.length > maxBytes) throw fail(413, 'file_too_large', tr('CSV 不超過 {n} MB', { n: Math.round((maxBytes / 1024 / 1024) * 10) / 10 }));
  const dec = decodeCsv(buf);
  if (!dec.text.trim()) throw fail(400, 'invalid_input', tr('CSV 是空的'));
  const a = analyzeCsv(dec.text);
  if (a.error) throw fail(422, 'invalid_csv', tr('第 {line} 行開始的引號沒有閉合：請檢查這一行的雙引號', { line: a.error.line }), { line: a.error.line });
  if (a.rows > CSV_MAX_ROWS) throw fail(413, 'file_too_large', tr('CSV 不超過 {n} 行（目前 {rows} 行）', { n: CSV_MAX_ROWS.toLocaleString('en-US'), rows: a.rows.toLocaleString('en-US') }));
  if (a.columns > CSV_MAX_COLUMNS) throw fail(413, 'file_too_large', tr('CSV 不超過 {n} 列（目前 {columns} 列）', { n: CSV_MAX_COLUMNS, columns: a.columns }));
  const secrets = findSecrets(dec.text);
  if (secrets.length) throw fail(422, 'secret_detected', tr('內容疑似包含機密（金鑰、權杖、密碼或私鑰），拒絕上傳：第 {lines} 行', { lines: lineList(secrets.map(s => s.line)) }), { lines: secrets.slice(0, 20).map(s => s.line) });
  if (a.dde.length) throw fail(422, 'unsafe_content', tr('第 {lines} 行含有 DDE 等可執行的公式寫法，拒絕上傳', { lines: lineList(uniq(a.dde.map(x => x.line))) }), { lines: a.dde.map(x => x.line) });
  const warnings = [];
  if (a.inconsistentCount) warnings.push(tr('有 {n} 行的列數與表頭（{columns} 列）不一致：第 {lines} 行', { n: a.inconsistentCount, columns: a.header.length, lines: lineList(a.inconsistent.map(x => x.line)) }));
  if (a.formulaCount) warnings.push(tr('有 {n} 個儲存格以 = + - @ 開頭（第 {lines} 行），用 Excel 打開時可能被當成公式', { n: a.formulaCount, lines: lineList(uniq(a.formulas.map(x => x.line))) }));
  if (a.delimiter !== ',') warnings.push(tr('分隔符是「{name}」：GitHub 只把逗號分隔的 CSV 顯示成表格', { name: DELIMITER_NAME[a.delimiter] || a.delimiter }));
  if (dec.encoding !== 'utf-8') warnings.push(tr('原檔是 {encoding} 編碼，已轉為 UTF-8（帶 BOM），Excel 打開不會亂碼', { encoding: 'GBK / GB18030' }));
  const data = dec.data;
  return {
    data, text: dec.text, size: data.length, sha256: sha256Of(data), blob: gitBlobId(data), encoding: dec.encoding,
    normalized: dec.encoding !== 'utf-8' || !dec.bom ? { from: dec.encoding, to: 'utf-8', bom: true } : null,
    csv: csvInfo(a, dec.encoding),
    warnings
  };
}

function csvInfo(a, encoding) {
  return {
    delimiter: a.delimiter, columns: a.columns, rows: a.rows, encoding,
    header: a.header.slice(0, 100).map(h => String(h).slice(0, 100)),
    ...(a.formulaCount ? { formulas: a.formulaCount } : {}),
    ...(a.inconsistentCount ? { inconsistent: a.inconsistentCount } : {})
  };
}

/** 讀成 JSON 的一頁：值一律是字串；header=false 時第一行也是數據，欄名用 A、B、C。 */
export function csvRows(text, { offset = 0, limit = 500, header = true } = {}) {
  const parsed = parseCsv(text);
  if (parsed.error) throw fail(422, 'invalid_csv', tr('第 {line} 行開始的引號沒有閉合：請檢查這一行的雙引號', { line: parsed.error.line }), { line: parsed.error.line });
  const recs = parsed.records;
  while (recs.length && recs[recs.length - 1].cells.length === 1 && recs[recs.length - 1].cells[0] === '') recs.pop();
  const width = Math.max(0, ...recs.map(r => r.cells.length));
  const columns = header && recs.length ? recs[0].cells.map((c, i) => c || columnName(i)) : Array.from({ length: width }, (_, i) => columnName(i));
  const data = header ? recs.slice(1) : recs;
  const off = Math.max(0, Number(offset) || 0);
  const lim = Math.min(ROWS_PAGE_MAX, Math.max(1, Number(limit) || 500));
  const page = data.slice(off, off + lim);
  return { columns, rows: page.map(r => r.cells), lines: page.map(r => r.line), total: data.length, offset: off, next: off + lim < data.length ? off + lim : null };
}

function normalizeMeta(raw) {
  const m = { ...raw };
  m.id = String(m.id);
  m.name = String(m.name || `${m.id}.csv`);
  m.type = 'csv';
  for (const k of ['tags', 'subjects']) m[k] = idList(m[k]);
  m.versions = (Array.isArray(m.versions) ? m.versions : []).filter(v => v && typeof v === 'object' && Number(v.version) > 0).sort((a, b) => Number(a.version) - Number(b.version));
  m.version = m.versions.length ? Number(m.versions[m.versions.length - 1].version) : null;
  if (!m.pending || typeof m.pending !== 'object') delete m.pending;
  if (!FILE_STATUS.includes(m.status)) m.status = m.versions.length ? '已發布' : '草稿';
  if (m.status === '草稿' && m.versions.length) m.status = '已發布';
  if (m.status !== '草稿' && !m.versions.length) m.status = '草稿';
  return m;
}

export function serializeFileMeta(meta) {
  const ordered = {};
  const put = (k, v) => {
    if (v === undefined || v === null || v === '') return;
    if (Array.isArray(v) && !v.length && k !== 'versions') return;
    ordered[k] = v;
  };
  for (const k of META_ORDER) put(k, meta[k]);
  for (const [k, v] of Object.entries(meta)) if (!META_ORDER.includes(k)) put(k, v);
  return YAML.stringify(ordered, { lineWidth: 0 });
}

// ---------------------------------------------------------------- 附件庫
export class FileLibrary {
  /** @param {import('./docs.js').DocLibrary} lib */
  constructor(lib) {
    this.lib = lib;
    this.hashCache = new Map();
    this.textCache = new Map();
    this.refCache = new WeakMap();
    this.reset();
  }

  get store() { return this.lib.store; }

  reset() {
    this.files = new Map();
    this.pubPaths = new Map();
    this.draftPaths = new Map();
  }

  // ------------------------------------------------------------ 載入
  /** 文檔庫掃描文件夾時遇到 .csv：有 FILE- 前綴的記為已發布檔，其他的進「待登記」。 */
  async noteCsv(rel, name) {
    const m = /^(FILE-\d+)(?:-.*)?\.csv$/i.exec(name);
    if (m) {
      const id = m[1].toUpperCase();
      if (!this.pubPaths.has(id)) this.pubPaths.set(id, []);
      this.pubPaths.get(id).push(rel);
      return;
    }
    const s = await fs.stat(path.join(this.store.root, rel)).catch(() => null);
    this.lib.unregistered.push({ path: rel, folder: rel.split('/').length > 2 ? folderOfPath(rel) : null, title: name.replace(/\.csv$/i, ''), size: s?.size || 0, type: 'csv' });
  }

  noteDraft(rel, name) {
    const m = /^(FILE-\d+)\.csv$/.exec(name);
    if (m) this.draftPaths.set(m[1], rel);
    else this.store.loadErrors.push({ file: rel, error: tr('草稿區的 CSV 應命名為 FILE-0001.csv') });
  }

  async hashFile(rel) {
    const full = path.join(this.store.root, rel);
    const s = await fs.stat(full);
    const key = `${rel}|${s.size}|${s.mtimeMs}`;
    if (this.hashCache.has(key)) return this.hashCache.get(key);
    const out = { size: s.size, sha256: sha256Of(await fs.readFile(full)) };
    if (this.hashCache.size > 2000) this.hashCache.clear();
    this.hashCache.set(key, out);
    return out;
  }

  async load() {
    const st = this.store;
    let names = [];
    try { names = (await fs.readdir(path.join(st.root, FILES_DIR))).filter(n => n.endsWith('.yaml')).sort(); } catch { names = []; }
    for (const n of names) {
      const rel = `${FILES_DIR}/${n}`;
      let raw;
      try { raw = YAML.parse(await fs.readFile(path.join(st.root, rel), 'utf8')); } catch (err) { st.loadErrors.push({ file: rel, error: tr('附件元數據不是合法的 YAML：{error}', { error: err.message }) }); continue; }
      const id = String(raw?.id || '');
      if (kindOfId(id) !== 'file' || n !== `${id}.yaml`) { st.loadErrors.push({ file: rel, error: tr('附件元數據缺少 id，或 id 與檔名不符') }); continue; }
      const f = { id, meta: normalizeMeta(raw), metaPath: rel, pub: null, draft: null, editedInGit: false };
      const pubs = this.pubPaths.get(id) || [];
      if (pubs.length > 1) for (const p of pubs.slice(1)) st.loadErrors.push({ file: p, error: tr('附件 {id} 與 {other} 重複，已忽略', { id, other: pubs[0] }) });
      if (pubs.length) {
        try {
          const h = await this.hashFile(pubs[0]);
          f.pub = { path: pubs[0], size: h.size, sha256: h.sha256 };
          const cur = this.current(f);
          if (cur && cur.sha256 !== h.sha256) f.editedInGit = true;
          if (!cur) {
            // 從未發布、卻在文件夾裡有檔：當作在 Git 中直接放入的版本，需要確認
            f.editedInGit = true;
          }
        } catch (err) { st.loadErrors.push({ file: pubs[0], error: err.message }); }
      } else if (f.meta.versions.length && f.meta.status !== '草稿') st.loadErrors.push({ file: rel, error: tr('附件 {id} 的已發布檔不見了', { id }) });
      const draft = this.draftPaths.get(id);
      if (draft) f.draft = { path: draft };
      if (f.meta.pending && !draft) {
        st.loadErrors.push({ file: rel, error: tr('附件 {id} 待發布版本的檔案不見了（{path}）', { id, path: `${DRAFTS}/${id}.csv` }) });
        delete f.meta.pending;
      }
      if (!f.meta.versions.length && !f.meta.pending && !f.pub) { st.loadErrors.push({ file: rel, error: tr('附件 {id} 既沒有已發布版本，也沒有待發布版本', { id }) }); continue; }
      this.files.set(id, f);
      st.bumpCounter(id);
    }
    for (const [id, paths] of this.pubPaths) if (!this.files.has(id)) for (const p of paths) st.loadErrors.push({ file: p, error: tr('附件 {id} 沒有元數據（{meta}）', { id, meta: `${FILES_DIR}/${id}.yaml` }) });
    for (const [id, p] of this.draftPaths) if (!this.files.has(id)) st.loadErrors.push({ file: p, error: tr('附件 {id} 沒有元數據（{meta}）', { id, meta: `${FILES_DIR}/${id}.yaml` }) });
  }

  // ------------------------------------------------------------ 查詢輔助
  has(id) { return this.files.has(id); }
  get(id) {
    const f = this.files.get(id);
    if (!f) throw fail(404, 'not_found', tr('找不到附件 {id}', { id }));
    return f;
  }
  visible(f, p) { return f.meta.status !== '草稿' || this.lib.canSeeDrafts(p); }
  getVisible(id, p) {
    const f = this.get(id);
    if (!this.visible(f, p)) throw fail(404, 'not_found', tr('找不到附件 {id}', { id }));
    return f;
  }
  current(f) { const v = f.meta.versions; return v.length ? v[v.length - 1] : null; }
  folderOf(f) { return f.pub ? folderOfPath(f.pub.path) : f.meta.folder || DEFAULT_FOLDER; }
  /** 當前內容的 sha256：待發布版本，沒有時為已發布檔（在 Git 中改過的以檔案為準）。 */
  contentSha(f) { return f.meta.pending?.sha256 || f.pub?.sha256 || this.current(f)?.sha256 || null; }
  /** API 的 etag：審閱過的那一版內容。 */
  etagOf(f) { return etagOfSha(this.contentSha(f)); }
  publishedEtag(f) { return etagOfSha(f.pub?.sha256 || this.current(f)?.sha256); }

  findByName(folder, name, selfId = null) {
    const lf = folder.toLowerCase();
    const ln = name.toLowerCase();
    for (const f of this.files.values()) if (f.id !== selfId && this.folderOf(f).toLowerCase() === lf && f.meta.name.toLowerCase() === ln) return f;
    return null;
  }

  /** 正文引用的附件 ID（按條目快取）。 */
  refsOfEntry(e) {
    if (!e) return [];
    const hit = this.refCache.get(e);
    if (hit && hit.body === e.body) return hit.ids;
    const ids = fileRefIds(e.body);
    this.refCache.set(e, { body: e.body, ids });
    return ids;
  }

  /**
   * 引用這個附件的文檔：已發布版本（side published）與草稿或修訂（side draft）。
   * charts 是讀它的圖表數；chartOnly 表示只有圖表用它：圖表固定讀文檔發布時的版本，附件單獨發布新版本時不變。
   */
  linkedBy(id) {
    const out = [];
    for (const d of this.lib.docs.values()) {
      for (const side of ['pub', 'draft']) {
        const e = d[side];
        if (!e || !this.refsOfEntry(e).includes(id)) continue;
        const refs = extractRefs(e.body).filter(r => r.id === id);
        const charts = refs.filter(r => r.chart).length;
        out.push({ id: d.id, title: e.meta.title, status: e.meta.status, version: d.pub?.meta.version ?? null, side: side === 'pub' ? 'published' : 'draft', ...(charts ? { charts, chartOnly: charts === refs.length } : {}) });
      }
    }
    return out;
  }
  /** 引用它、在用的已發布文檔（發布新版本要能發布其中每一篇）。 */
  publishedReferrers(id, exceptDoc = null) {
    return this.linkedBy(id).filter(x => x.side === 'published' && x.status === '已發布' && x.id !== exceptDoc);
  }

  async readRel(rel) {
    try { return await fs.readFile(path.join(this.store.root, rel)); } catch { throw fail(404, 'not_found', tr('找不到檔案 {path}', { path: rel })); }
  }

  /** 讀內容（Buffer）：pending 待發布版本；version 某個已發布版本（舊版本按 blob 從 Git 讀出）；都不給時為當前版本。 */
  async readContent(f, { version, pending = false } = {}) {
    if (pending) {
      if (!f.meta.pending || !f.draft) throw fail(409, 'no_pending', tr('{id} 沒有待發布的版本', { id: f.id }));
      return this.readRel(f.draft.path);
    }
    const v = version === undefined || version === null || version === '' ? null : Number(version);
    if (v === null || v === f.meta.version) {
      // 指名要某個版本、而檔案在 Git 中被直接改過：給當時發布的內容，不給還沒確認的修改（圖表按版本讀，不能跟著變）
      if (v !== null && f.editedInGit) {
        const data = await this.store.repo.catBlob(this.current(f)?.blob).catch(() => null);
        if (data) return data;
      }
      if (f.pub) return this.readRel(f.pub.path);
      if (f.meta.pending && f.draft && !f.meta.versions.length) return this.readRel(f.draft.path);
      throw fail(404, 'not_found', tr('找不到附件 {id} 的檔案', { id: f.id }));
    }
    const hit = f.meta.versions.find(x => Number(x.version) === v);
    if (!hit) throw fail(404, 'not_found', tr('{id} 沒有版本 v{version}', { id: f.id, version }));
    try { return await this.store.repo.catBlob(hit.blob); } catch { throw fail(404, 'not_found', tr('Git 中找不到 {id} v{version} 的內容（blob {blob}）', { id: f.id, version: v, blob: String(hit.blob || '').slice(0, 12) })); }
  }

  /** 內容的文字（去掉 BOM；GBK 在 Git 中直接放入時也能讀）。按 sha256 快取，最多約 64 MB。 */
  async textOf(f, opts = {}) {
    const buf = await this.readContent(f, opts);
    return this.cacheText(sha256Of(buf), buf);
  }

  /**
   * 同步讀待發布版本或當前版本的文字：體檢是同步的，在寫入事務裡也要能查圖表的數據（D15）。
   * 兩者都是工作區裡的檔案；讀不到時返回 null。
   */
  textNow(f, { pending = false } = {}) {
    const rel = pending ? f.draft?.path : f.pub?.path;
    const sha = pending ? f.meta.pending?.sha256 : f.pub?.sha256;
    if (!rel) return null;
    if (sha && this.textCache.has(sha)) return this.textCache.get(sha);
    let buf;
    try { buf = readFileSync(path.join(this.store.root, rel)); } catch { return null; }
    return this.cacheText(sha256Of(buf), buf);
  }

  cacheText(key, buf) {
    if (this.textCache.has(key)) return this.textCache.get(key);
    let text;
    try { text = decodeCsv(buf).text; } catch { text = buf.toString('utf8').replace(/^﻿/, ''); }
    let total = [...this.textCache.values()].reduce((n, x) => n + x.length, 0);
    for (const k of this.textCache.keys()) { if (total + text.length <= 64 * 1024 * 1024) break; total -= this.textCache.get(k).length; this.textCache.delete(k); }
    this.textCache.set(key, text);
    return text;
  }

  // ------------------------------------------------------------ 視圖
  brief(f) {
    return { id: f.id, name: f.meta.name, status: f.meta.status, version: f.meta.version ?? null };
  }

  /** 列表、搜索、引用用的摘要。 */
  summary(f, p) {
    const m = f.meta;
    const seeDrafts = this.lib.canSeeDrafts(p);
    const cur = this.current(f);
    const csv = cur?.csv || (seeDrafts ? m.pending?.csv : null) || (cur ? m.csv : null) || null;
    const linked = this.linkedBy(f.id).filter(x => seeDrafts || x.side === 'published');
    return {
      id: f.id, kind: 'file', type: 'csv', name: m.name, status: m.status, version: m.version ?? null, folder: this.folderOf(f),
      summary: m.summary || null, tags: m.tags, subjects: m.subjects,
      size: cur?.size ?? (seeDrafts ? m.pending?.size ?? null : null),
      rows: csv?.rows ?? null, columns: csv?.columns ?? null, header: csv?.header || [],
      pendingVersion: seeDrafts ? m.pending?.version ?? null : null,
      forDoc: seeDrafts ? m.pending?.forDoc || null : null,
      referencedBy: uniq(linked.map(x => x.id)).length,
      replacedBy: m.replacedBy || null,
      publishedAt: cur?.publishedAt || null,
      updatedAt: m.updatedAt || cur?.publishedAt || null,
      updatedBy: m.updatedBy || null,
      createdBy: m.createdBy || null
    };
  }

  /** 詳情（GET /files/{id}）。 */
  view(f, p) {
    const m = f.meta;
    const seeDrafts = this.lib.canSeeDrafts(p);
    const cur = this.current(f);
    const linked = this.linkedBy(f.id).filter(x => seeDrafts || x.side === 'published').map(x => ({ ...x, updatesOnPublish: !!m.pending && x.side === 'published' && x.status === '已發布' && !x.chartOnly }));
    const st = this.store;
    const file = f.pub?.path || (seeDrafts ? f.draft?.path : null) || null;
    return {
      ...this.summary(f, p),
      csv: cur?.csv || (seeDrafts ? m.pending?.csv : null) || null,
      etag: seeDrafts ? this.etagOf(f) : this.publishedEtag(f),
      path: file,
      git: file ? { file: `${st.subdir}/${file}` } : null,
      editedInGit: f.editedInGit,
      pending: seeDrafts && m.pending ? { ...m.pending, etag: etagOfSha(m.pending.sha256), path: f.draft?.path || null } : null,
      versions: m.versions.map(v => ({ version: v.version, size: v.size, sha256: v.sha256, csv: v.csv || null, publishedAt: v.publishedAt, publishedBy: v.publishedBy, uploadedBy: v.uploadedBy || null, withDoc: v.withDoc || null, note: v.note || null, ...(v.via ? { via: v.via } : {}), ...(v.method ? { method: v.method, scope: v.scope, reviewedEtag: v.reviewedEtag } : {}), ...(v.fromGit ? { fromGit: true } : {}) })).reverse(),
      linkedBy: linked,
      subjectInfo: m.subjects.map(id => this.store.subjectSummary(this.store.subjects.get(id)) || { id, missing: true }),
      obsoleteReason: m.obsoleteReason || null, obsoleteAt: m.obsoleteAt || null, obsoleteBy: m.obsoleteBy || null,
      createdAt: m.createdAt || null,
      download: `/api/v1/files/${f.id}/download`,
      url: `/api/v1/files/${f.id}`
    };
  }

  /** 正文中 [[FILE-…]] 的解析（文檔的 refs、體檢 D6/D13、渲染）。state：ok / draft（從未發布）/ e1（已廢止）/ missing。 */
  refInfo(id) {
    const f = this.files.get(id);
    if (!f) return { id, kind: 'file', state: 'missing' };
    const m = f.meta;
    const cur = this.current(f);
    const csv = cur?.csv || m.pending?.csv || m.csv || null;
    const base = { id, kind: 'file', label: m.name, name: m.name, version: m.version ?? null, size: cur?.size ?? m.pending?.size ?? null, rows: csv?.rows ?? null, columns: csv?.columns ?? null, summary: m.summary || null, download: `/api/v1/files/${id}/download`, pendingVersion: m.pending?.version ?? null, forDoc: m.pending?.forDoc || null, formulas: csv?.formulas || 0, ...(m.pending ? { pendingEtag: etagOfSha(m.pending.sha256) } : {}) };
    if (!cur) return { ...base, state: m.pending ? 'draft' : 'missing' };
    if (m.status === '已廢止') return { ...base, state: 'e1', replacedBy: m.replacedBy || null };
    return { ...base, state: 'ok' };
  }

  /** 讀者看到的引用：從未發布的當作不存在，不帶待發布版本的資訊。 */
  publicRef(r) {
    if (r.state === 'draft') return { id: r.id, kind: 'file', state: 'missing' };
    const { pendingVersion, forDoc, pendingEtag, ...rest } = r;
    return rest;
  }

  // ------------------------------------------------------------ 隨文檔發布（§5.3）
  /**
   * 文檔發布時對正文引用的附件會做什麼：publish_first（從未發布）、publish_version（待發布版本是在這篇文檔上傳的）、link（鏈接當前版本）。
   * alsoUpdates：還有哪些已發布文檔引用它（發布後它們也看到新版）。
   */
  planForDoc(docId, body) {
    const out = [];
    for (const id of fileRefIds(body)) {
      const f = this.files.get(id);
      if (!f) continue;
      const m = f.meta;
      const cur = this.current(f);
      const p = m.pending;
      const item = { id, name: m.name };
      if (m.status === '已廢止') out.push({ ...item, action: 'link', version: m.version, obsolete: true, replacedBy: m.replacedBy || null });
      else if (!cur && p) out.push({ ...item, action: 'publish_first', to: p.version, etag: etagOfSha(p.sha256), uploadedBy: p.uploadedBy || null });
      else if (p && p.forDoc === docId) out.push({ ...item, action: 'publish_version', from: cur.version, to: p.version, etag: etagOfSha(p.sha256), uploadedBy: p.uploadedBy || null, alsoUpdates: this.publishedReferrers(id, docId).filter(x => !x.chartOnly).map(x => x.id) });
      else if (cur) out.push({ ...item, action: 'link', version: cur.version, ...(p ? { pendingVersion: p.version } : {}) });
    }
    return out;
  }

  /** 草稿 front matter 的 withFiles：要隨這篇文檔一起發布的附件版本（etag）。草稿的 etag 因此涵蓋附件。 */
  withFilesFor(docId, body) {
    const plan = this.planForDoc(docId, body).filter(x => x.action !== 'link');
    return plan.length ? Object.fromEntries(plan.map(x => [x.id, x.etag])) : null;
  }

  /** 在已有草稿的文檔裡上傳附件後，重算草稿的 withFiles（變了才寫）。 */
  refreshDraftWithFiles(t, docId) {
    const doc = this.lib.docs.get(docId);
    const e = doc?.draft;
    if (!e) return null;
    const next = this.withFilesFor(docId, e.body);
    if (JSON.stringify(next || null) === JSON.stringify(e.meta.withFiles || null)) return null;
    const from = e.etag;
    if (next) e.meta.withFiles = next; else delete e.meta.withFiles;
    this.lib.writeEntry(t, doc, 'draft');
    // 編輯器用 from → etag 接著保存（只有 withFiles 變了，正文不變）
    return { id: docId, from, etag: e.etag };
  }

  // ------------------------------------------------------------ 權限（§5.4、§8）
  /**
   * 發布附件的新版本 = 修改引用它的每一篇已發布文檔：沒有文檔引用時同「知識條目」（人類貢獻者以上，或授權發布的金鑰）；
   * 有文檔引用時要能發布每一篇（模板 approval、指定審閱人、四眼：上傳這一版的人算作編寫者），用的是發布文檔的同一段代碼。
   * 返回 manual | delegated。exceptDoc：隨這篇文檔發布時，這篇文檔本身由文檔的發布檢查負責。
   */
  assertCanPublishFile(p, f, { exceptDoc = null, uploader = f.meta.pending?.uploadedBy?.id || null } = {}) {
    if (!p) throw fail(401, 'unauthorized', tr('需要身份驗證'));
    let mode;
    if (canDelegatePublish(p)) mode = 'delegated';
    else if (p.kind === 'agent' || p.kind === 'pipeline') throw fail(403, 'agent_cannot_publish', tr('智能體和管道不能發布附件：請由具備發布權限的人發布；或請管理員在「智能體 + 貢獻者」金鑰上授予附加權限 {scope}', { scope: SCOPE_PUBLISH_DOCS }));
    else { this.store.assertCanContribute(p); mode = 'manual'; }
    const lib = this.lib;
    const blocked = [];
    for (const x of this.publishedReferrers(f.id, exceptDoc)) {
      const doc = lib.docs.get(x.id);
      const tpl = lib.templates.get(doc.pub.meta.template);
      try {
        if (tpl) lib.assertCanPublish(p, tpl, doc);
        if (tpl?.requireOtherApprover && uploader && uploader === p.id) throw fail(403, 'four_eyes_required', tr('模板「{name}」要求四眼審閱：這一版附件是你上傳的，需要另一位負責人發布', { name: tpl.name }));
      } catch (err) {
        if (err.status !== 403) throw err;
        blocked.push({ id: x.id, title: x.title, code: err.code, message: err.message });
      }
    }
    if (blocked.length) {
      throw fail(403, blocked[0].code || 'forbidden', tr('附件 {id} 被已發布的文檔引用，發布新版本等於修改這些文檔，需要能發布每一篇。不能發布：{detail}', { id: f.id, detail: blocked.map(b => `${b.id}《${b.title}》（${b.message}）`).join(tr('；')) }), { blocked });
    }
    return mode;
  }

  // ------------------------------------------------------------ 寫入
  writeMeta(t, f) {
    t.writeRaw(f.metaPath, serializeFileMeta(f.meta));
  }

  checkSubjects(list) {
    const ids = uniq(idList(list));
    for (const id of ids) if (!this.store.subjects.has(id)) throw fail(422, 'unknown_subject', tr('主體 {id} 不存在', { id }));
    return ids;
  }

  checkSummary(s) {
    const v = clean(s) || null;
    if (v && [...v].length > 200) throw fail(400, 'invalid_input', tr('說明不超過 200 字（目前 {n} 字）', { n: [...v].length }));
    if (v && findSecrets(v).length) throw fail(422, 'secret_detected', tr('說明中疑似包含機密'));
    return v;
  }

  docFor(docId) {
    const id = clean(docId);
    if (!id) return null;
    const doc = this.lib.get(id);
    if (doc.pub?.meta.status === '已廢止') throw fail(409, 'doc_obsolete', tr('{id} 已廢止，不能修改', { id }));
    return doc;
  }

  /** 上傳新附件（成為草稿，待發布版本 v1）。同一文件夾同名：內容相同返回已有的（duplicate），不同返回 409。 */
  create(t, prep, input = {}, principal) {
    const lib = this.lib;
    this.store.assertCanContribute(principal);
    const name = normalizeFileName(input.name);
    const doc = this.docFor(input.docId);
    const folderIn = clean(input.folder) ? normalizeFolderPath(input.folder) : doc ? lib.folderOf(doc) : DEFAULT_FOLDER;
    const folder = lib.ensureFolder(t, folderIn, principal);
    const same = this.findByName(folder, name);
    if (same) {
      if (same.meta.status !== '已廢止' && this.contentSha(same) === prep.sha256) return { ...this.view(same, principal), duplicate: true, markdown: `[[${same.id}]]` };
      throw fail(409, 'duplicate_name', tr('文件夾「{folder}」已有同名附件 {id}《{name}》：要更新它請上傳為新版本，或換一個名稱', { folder, id: same.id, name: same.meta.name }), { existing: { id: same.id, version: same.meta.version ?? null, status: same.meta.status, etag: this.etagOf(same) } });
    }
    const summary = this.checkSummary(input.summary);
    const tags = lib.normalizeTags(input.tags);
    const subjects = this.checkSubjects(input.subjects);
    const id = this.store.nextId(ID_PREFIX.file);
    const by = sourceOf(principal);
    const at = nowIso();
    const note = clean(input.note) || null;
    const pending = { version: 1, size: prep.size, sha256: prep.sha256, blob: prep.blob, csv: prep.csv, uploadedAt: at, uploadedBy: by, ...(doc ? { forDoc: doc.id } : {}), ...(note ? { note } : {}) };
    const meta = { id, name, type: 'csv', status: '草稿', version: null, summary, tags, subjects, folder, csv: prep.csv, versions: [], pending, createdAt: at, createdBy: by, updatedAt: at, updatedBy: by };
    lib.ensureTags(t, tags);
    const f = { id, meta, metaPath: `${FILES_DIR}/${id}.yaml`, pub: null, draft: { path: `${DRAFTS}/${id}.csv` }, editedInGit: false };
    t.writeRaw(f.draft.path, prep.data);
    this.files.set(id, f);
    this.writeMeta(t, f);
    const draft = doc ? this.refreshDraftWithFiles(t, doc.id) : null;
    for (const w of prep.warnings) t.warn(w);
    return { ...this.view(f, principal), created: true, normalized: prep.normalized, markdown: `[[${id}]]`, ...(draft ? { draft } : {}) };
  }

  /** 上傳新版本：成為待發布版本（最多一個，新的替換舊的）。base 是上次讀到的 etag，不一致返回 409 file_conflict。 */
  uploadVersion(t, id, prep, input = {}, principal) {
    this.store.assertCanContribute(principal);
    const f = this.get(id);
    const m = f.meta;
    if (m.status === '已廢止') throw fail(409, 'file_obsolete', tr('{id} 已廢止，不能上傳新版本', { id }));
    const base = clean(input.base) || null;
    const etag = this.etagOf(f);
    if (base && base !== etag) throw fail(409, 'file_conflict', tr('{id} 在你讀取之後有了新的版本（目前 etag {etag}）：請重新讀取後再上傳', { id, etag }), { current: { etag, version: m.version ?? null, pending: m.pending ? { version: m.pending.version, uploadedAt: m.pending.uploadedAt, uploadedBy: m.pending.uploadedBy, forDoc: m.pending.forDoc || null } : null } });
    if (prep.sha256 === this.contentSha(f)) return { ...this.view(f, principal), duplicate: true, markdown: `[[${id}]]` };
    const doc = this.docFor(input.docId);
    const by = sourceOf(principal);
    const at = nowIso();
    const old = m.pending || null;
    if (old && old.uploadedBy?.id !== by.id) t.warn(tr('替換了 {who} 於 {time} 上傳的待發布版本{doc}', { who: old.uploadedBy?.name || old.uploadedBy?.id || '—', time: old.uploadedAt, doc: old.forDoc ? tr('（隨 {id} 發布）', { id: old.forDoc }) : '' }));
    const note = clean(input.note) || null;
    const version = (Number(m.version) || 0) + 1;
    const draftPath = `${DRAFTS}/${id}.csv`;
    t.writeRaw(draftPath, prep.data);
    f.draft = { path: draftPath };
    m.pending = { version, size: prep.size, sha256: prep.sha256, blob: prep.blob, csv: prep.csv, uploadedAt: at, uploadedBy: by, ...(doc ? { forDoc: doc.id } : {}), ...(note ? { note } : {}) };
    if (!m.versions.length) m.csv = prep.csv;
    m.updatedAt = at;
    m.updatedBy = by;
    this.writeMeta(t, f);
    const draft = doc ? this.refreshDraftWithFiles(t, doc.id) : null;
    if (old?.forDoc && old.forDoc !== doc?.id) this.refreshDraftWithFiles(t, old.forDoc);
    for (const w of prep.warnings) t.warn(w);
    return { ...this.view(f, principal), normalized: prep.normalized, markdown: `[[${id}]]`, replaced: old ? { version: old.version, uploadedBy: old.uploadedBy || null, forDoc: old.forDoc || null } : null, ...(draft ? { draft } : {}) };
  }

  /** 丟棄待發布版本：上傳者本人或負責人；從未發布的附件整個刪除。 */
  discardPending(t, id, principal) {
    this.store.assertCanContribute(principal);
    const f = this.get(id);
    const m = f.meta;
    if (!m.pending) throw fail(409, 'no_pending', tr('{id} 沒有待發布的版本', { id }));
    if (!isDocOwner(principal) && m.pending.uploadedBy?.id !== principal.id) throw fail(403, 'forbidden', tr('只有上傳者本人或負責人可以丟棄待發布版本'));
    return this.dropPending(t, f, principal);
  }

  dropPending(t, f, principal) {
    const m = f.meta;
    const forDoc = m.pending?.forDoc || null;
    const version = m.pending?.version ?? null;
    if (f.draft) t.removeRaw(f.draft.path);
    f.draft = null;
    if (!m.versions.length) {
      t.removeRaw(f.metaPath);
      this.files.delete(f.id);
      if (forDoc) this.refreshDraftWithFiles(t, forDoc);
      return { id: f.id, name: m.name, deleted: true, discarded: version };
    }
    delete m.pending;
    m.csv = this.current(f)?.csv || m.csv;
    m.updatedAt = nowIso();
    m.updatedBy = sourceOf(principal);
    this.writeMeta(t, f);
    if (forDoc) this.refreshDraftWithFiles(t, forDoc);
    return { id: f.id, name: m.name, deleted: false, discarded: version };
  }

  /**
   * 把待發布版本發布為當前版本（在事務內；隨文檔發布和單獨發布共用）：從未發布的移到文件夾，否則覆蓋已發布檔；
   * versions 記發布人、隨哪篇文檔、說明、經 API 與授權發布的審計欄位。
   */
  async publishPending(t, f, { by, at = nowIso(), note = null, withDoc = null, via = null, delegated = {} }) {
    const m = f.meta;
    const p = m.pending;
    const data = await this.readRel(f.draft.path);
    if (sha256Of(data) !== p.sha256) throw fail(409, 'stale_attachment', tr('附件 {id} 待發布版本的檔案與記錄不符（可能在 Git 中改過）：請重新上傳', { id: f.id }));
    const folder = this.folderOf(f);
    const rel = f.pub ? f.pub.path : `${DOCS}/${folder}/${diskNameOf(f.id, m.name)}`;
    t.writeRaw(rel, data);
    t.removeRaw(f.draft.path);
    const entry = {
      version: p.version, size: p.size, sha256: p.sha256, blob: p.blob, csv: p.csv, publishedAt: at, publishedBy: by,
      ...(p.uploadedBy && p.uploadedBy.id !== by.id ? { uploadedBy: p.uploadedBy } : {}),
      ...(withDoc ? { withDoc } : {}), ...(note || p.note ? { note: note || p.note } : {}),
      ...(via ? { via } : {}), ...(delegated.method ? { method: delegated.method, scope: delegated.scope, reviewedEtag: delegated.reviewedEtag } : {})
    };
    m.versions.push(entry);
    m.version = p.version;
    m.status = '已發布';
    m.csv = p.csv;
    delete m.pending;
    delete m.folder;
    m.updatedAt = at;
    m.updatedBy = by;
    f.pub = { path: rel, size: p.size, sha256: p.sha256 };
    f.draft = null;
    f.editedInGit = false;
    if (!this.lib.folders.has(folder)) this.lib.createFolderEntry(t, folder, {});
    this.writeMeta(t, f);
    return entry;
  }

  /** 單獨發布前的全部檢查（不寫入）：有待發布版本（或確認在 Git 中的修改）、§5.4 權限、授權發布的 etag。 */
  publishCheck(id, input = {}, principal, { dryRun = false } = {}) {
    const f = this.get(id);
    const m = f.meta;
    if (m.status === '已廢止') throw fail(409, 'file_obsolete', tr('{id} 已廢止，不能發布新版本', { id }));
    const gitEdit = !m.pending && f.editedInGit && input.confirmGitEdit === true;
    if (!m.pending && !gitEdit) throw fail(409, 'no_pending', tr('{id} 沒有待發布的版本', { id }));
    const mode = this.assertCanPublishFile(principal, f, { uploader: gitEdit ? null : undefined });
    const etag = input.etag == null || input.etag === '' ? null : String(input.etag);
    const current = this.etagOf(f);
    if (mode === 'delegated' && !dryRun && !etag) throw fail(400, 'etag_required', tr('授權發布必須附審閱過的附件版本 etag（讀取附件時返回的 etag，或 dryRun 返回的 etag）'));
    if (etag && etag !== current) throw fail(409, 'stale_attachment', tr('{id} 的待發布版本在審閱後已變更（目前 etag {etag}）：請重新讀取並請用戶再審', { id, etag: current }), { current: { etag: current, version: m.pending?.version ?? null, uploadedAt: m.pending?.uploadedAt || null, uploadedBy: m.pending?.uploadedBy || null } });
    const referrers = this.publishedReferrers(id);
    return { f, mode, etag: current, gitEdit, from: m.version ?? null, to: gitEdit ? (Number(m.version) || 0) + 1 : m.pending.version, referrers };
  }

  publishDryRun(id, input = {}, principal, { via = null } = {}) {
    const c = this.publishCheck(id, input, principal, { dryRun: true });
    return { dryRun: true, id, name: c.f.meta.name, from: c.from, to: c.to, first: !c.from, alsoUpdates: c.referrers.filter(x => !x.chartOnly).map(x => x.id), referrers: c.referrers, publishedBy: sourceOf(principal), ...(via === 'api' ? { via } : {}), ...delegationOf(c.mode, c.etag), etag: c.etag };
  }

  async publish(t, id, input = {}, principal, { via = null } = {}) {
    const c = this.publishCheck(id, input, principal);
    const f = c.f;
    const by = sourceOf(principal);
    const delegated = delegationOf(c.mode, c.etag);
    const note = clean(input.note) || null;
    const viaApi = via === 'api' ? 'api' : null;
    let entry;
    if (c.gitEdit) {
      // 確認在 Git 中直接修改（或直接放入）的已發布檔為新版本：內容不動，補記版本
      const data = await this.readRel(f.pub.path);
      const prep = prepareCsv(data, { maxBytes: Infinity });
      const at = nowIso();
      entry = { version: c.to, size: data.length, sha256: sha256Of(data), blob: gitBlobId(data), csv: prep.csv, publishedAt: at, publishedBy: by, fromGit: true, ...(note ? { note } : {}), ...(viaApi ? { via: viaApi } : {}), ...(delegated.method ? delegated : {}) };
      f.meta.versions.push(entry);
      Object.assign(f.meta, { version: c.to, status: '已發布', csv: prep.csv, updatedAt: at, updatedBy: by });
      delete f.meta.folder;
      f.pub.sha256 = entry.sha256;
      f.pub.size = entry.size;
      f.editedInGit = false;
      this.writeMeta(t, f);
    } else {
      const forDoc = f.meta.pending.forDoc || null;
      entry = await this.publishPending(t, f, { by, note, via: viaApi, delegated });
      if (forDoc) this.refreshDraftWithFiles(t, forDoc);
    }
    return { id, name: f.meta.name, version: entry.version, from: c.from, first: !c.from, note: entry.note || null, fromGit: c.gitEdit || undefined, alsoUpdates: c.referrers.filter(x => !x.chartOnly).map(x => x.id), publishedBy: by, ...(viaApi ? { via: viaApi } : {}), ...delegated };
  }

  obsolete(t, id, input = {}, principal) {
    const lib = this.lib;
    lib.assertOwnerRole(principal);
    const f = this.get(id);
    const m = f.meta;
    if (!m.versions.length) throw fail(409, 'not_published', tr('{id} 還沒有發布：不需要廢止，丟棄即可', { id }));
    if (m.status === '已廢止') throw fail(409, 'file_obsolete', tr('{id} 已廢止', { id }));
    const ids = lib.folderDefaults(this.folderOf(f)).ownerIds;
    if (!principal.isAdmin && ids.length && !ids.includes(principal.id)) throw fail(403, 'forbidden', tr('你不是文件夾「{folder}」的指定負責人', { folder: this.folderOf(f) }));
    const reason = clean(input.reason);
    if (!reason) throw fail(400, 'invalid_input', tr('廢止需要填寫原因'));
    const replacedBy = clean(input.replacedBy) || null;
    if (replacedBy) {
      const r = this.files.get(replacedBy);
      if (!r || replacedBy === id || r.meta.status !== '已發布') throw fail(422, 'invalid_replacement', tr('替代附件 {id} 必須是另一個已發布的附件', { id: replacedBy }));
    }
    let discarded = null;
    if (m.pending) discarded = this.dropPending(t, f, principal).discarded;
    const at = nowIso();
    Object.assign(m, { status: '已廢止', obsoleteReason: reason, obsoleteAt: at, obsoleteBy: sourceOf(principal), replacedBy, updatedAt: at, updatedBy: sourceOf(principal) });
    this.writeMeta(t, f);
    return { id, name: m.name, replacedBy, discarded, linkedBy: this.publishedReferrers(id).map(x => x.id) };
  }

  /** 整理：說明、標籤、關聯（貢獻者）；名稱、文件夾（限人）。不改版本。 */
  async organize(t, id, patch = {}, principal) {
    const lib = this.lib;
    this.store.assertCanContribute(principal);
    const f = this.get(id);
    const m = f.meta;
    if (m.status === '已廢止') throw fail(409, 'file_obsolete', tr('{id} 已廢止，不能修改', { id }));
    const changes = {};
    if (patch.summary !== undefined) {
      const s = this.checkSummary(patch.summary);
      if (s !== (m.summary || null)) { m.summary = s; changes.summary = true; }
    }
    if (patch.tags !== undefined) {
      const next = lib.normalizeTags(patch.tags);
      if (JSON.stringify(next) !== JSON.stringify(m.tags)) {
        changes.tags = { added: next.filter(x => !m.tags.includes(x)), removed: m.tags.filter(x => !next.includes(x)) };
        m.tags = next;
        lib.ensureTags(t, next);
      }
    }
    if (patch.subjects !== undefined) {
      const next = this.checkSubjects(patch.subjects);
      if (JSON.stringify(next) !== JSON.stringify(m.subjects)) { m.subjects = next; changes.subjects = true; }
    }
    const rename = patch.name !== undefined ? normalizeFileName(patch.name) : null;
    const moveTo = clean(patch.folder) ? normalizeFolderPath(patch.folder) : null;
    if ((rename && rename !== m.name) || (moveTo && moveTo !== this.folderOf(f))) {
      lib.assertHuman(principal, tr('只有人可以改附件的名稱或移動附件'));
      const folder = moveTo ? lib.ensureFolder(t, moveTo, principal) : this.folderOf(f);
      const name = rename || m.name;
      const clash = this.findByName(folder, name, id);
      if (clash) throw fail(409, 'duplicate_name', tr('文件夾「{folder}」已有同名附件 {id}《{name}》：要更新它請上傳為新版本，或換一個名稱', { folder, id: clash.id, name: clash.meta.name }), { existing: { id: clash.id, version: clash.meta.version ?? null, status: clash.meta.status, etag: this.etagOf(clash) } });
      const from = this.folderOf(f);
      if (name !== m.name) { changes.renamed = { from: m.name, to: name }; m.name = name; }
      if (folder !== from) changes.moved = { from, to: folder };
      if (f.pub) {
        const rel = `${DOCS}/${folder}/${diskNameOf(id, name)}`;
        if (rel !== f.pub.path) {
          t.writeRaw(rel, await this.readRel(f.pub.path));
          t.removeRaw(f.pub.path);
          f.pub.path = rel;
        }
      } else m.folder = folder;
    }
    if (!Object.keys(changes).length) return { id, name: m.name, changes, unchanged: true };
    m.updatedAt = nowIso();
    m.updatedBy = sourceOf(principal);
    this.writeMeta(t, f);
    return { id, name: m.name, folder: this.folderOf(f), changes };
  }

  remove(t, id, principal) {
    if (!principal?.isAdmin) throw fail(403, 'forbidden', tr('只有管理員可以從倉庫刪除附件（Git 歷史仍保留）；正常情況請廢止'));
    const f = this.get(id);
    if (f.pub) t.removeRaw(f.pub.path);
    if (f.draft) t.removeRaw(f.draft.path);
    t.removeRaw(f.metaPath);
    this.files.delete(id);
    if (f.meta.pending?.forDoc) this.refreshDraftWithFiles(t, f.meta.pending.forDoc);
    return { id, name: f.meta.name, deleted: true, linkedBy: uniq(this.linkedBy(id).map(x => x.id)) };
  }

  /** 登記 Git 中沒有 FILE- 前綴的 .csv：分配編號、轉成 UTF-8 帶 BOM、補元數據，成為草稿附件（一次提交）。 */
  async register(t, input = {}, principal) {
    const lib = this.lib;
    lib.assertHuman(principal, tr('只有人可以登記附件'));
    const rel = String(input.path || '');
    const hit = lib.unregistered.find(u => u.path === rel && u.type === 'csv');
    if (!hit) throw fail(404, 'not_found', tr('找不到待登記的檔案 {path}', { path: rel }));
    const prep = prepareCsv(await this.readRel(rel), { maxBytes: input.maxBytes || csvLimitBytes() });
    const out = this.create(t, prep, { name: clean(input.name) || path.posix.basename(rel), folder: clean(input.folder) || hit.folder || DEFAULT_FOLDER, summary: input.summary, tags: input.tags, subjects: input.subjects }, principal);
    if (out.duplicate) throw fail(409, 'duplicate_name', tr('文件夾「{folder}」已有內容相同的附件 {id}：直接刪除這個檔案即可', { folder: out.folder, id: out.id }), { existing: { id: out.id, version: out.version, etag: out.etag } });
    t.removeRaw(rel);
    lib.unregistered = lib.unregistered.filter(u => u.path !== rel);
    return { ...out, registeredFrom: rel };
  }

  /** 刪除從未發布的文檔草稿時：在它裡面上傳、沒被其他文檔引用的未發布附件一起刪除。 */
  cleanupForDoc(t, docId) {
    const removed = [];
    for (const f of [...this.files.values()]) {
      if (f.meta.versions.length || f.meta.pending?.forDoc !== docId) continue;
      if (this.linkedBy(f.id).some(x => x.id !== docId)) continue;
      if (f.draft) t.removeRaw(f.draft.path);
      t.removeRaw(f.metaPath);
      this.files.delete(f.id);
      removed.push(f.id);
    }
    return removed;
  }

  /** 文件夾重命名或移動後：已發布檔隨目錄移動（文檔庫已把磁碟上的檔案搬過去），從未發布的改寫 folder。 */
  folderMoved(t, swap, from) {
    const inside = f => f === from || f.startsWith(`${from}/`);
    for (const f of this.files.values()) {
      if (f.pub) {
        const dir = folderOfPath(f.pub.path);
        if (inside(dir)) f.pub.path = `${DOCS}/${swap(dir)}/${path.posix.basename(f.pub.path)}`;
      } else if (f.meta.folder && inside(f.meta.folder)) {
        f.meta.folder = swap(f.meta.folder);
        this.writeMeta(t, f);
      }
    }
  }

  // ------------------------------------------------------------ 列表、搜索
  /** GET /files：篩選、智能視圖（pending、unreferenced）、搜索名稱、說明、標籤和表頭。 */
  async list(query = {}, principal) {
    const seeDrafts = this.lib.canSeeDrafts(principal);
    const statuses = idList(query.status).filter(s => s !== 'all');
    const withObsolete = query.status === 'all' || query.obsolete === '1' || query.obsolete === true || statuses.includes('已廢止');
    let list = [...this.files.values()].filter(f => this.visible(f, principal));
    if (statuses.length) list = list.filter(f => statuses.includes(f.meta.status) || (statuses.includes('待發布') && seeDrafts && f.meta.pending));
    else if (!withObsolete) list = list.filter(f => f.meta.status !== '已廢止');
    const folder = clean(query.folder);
    if (folder) list = list.filter(f => { const x = this.folderOf(f); return x === folder || (query.sub !== '0' && x.startsWith(`${folder}/`)); });
    const tags = idList(query.tags).map(x => this.lib.canonicalTag(x).toLowerCase());
    if (tags.length) list = list.filter(f => tags.every(x => f.meta.tags.some(y => y.toLowerCase() === x)));
    if (clean(query.subjectId)) list = list.filter(f => f.meta.subjects.includes(clean(query.subjectId)));
    if (clean(query.docId)) {
      const doc = this.lib.get(clean(query.docId));
      const ids = new Set([...this.refsOfEntry(doc.pub), ...(seeDrafts ? this.refsOfEntry(doc.draft) : [])]);
      list = list.filter(f => ids.has(f.id));
    }
    const view = clean(query.view);
    if (view === 'pending') list = seeDrafts ? list.filter(f => f.meta.pending) : [];
    else if (view === 'unreferenced') list = list.filter(f => !this.linkedBy(f.id).length);
    else if (view) throw fail(400, 'invalid_input', tr('{field} 必須為 {values}', { field: 'view', values: 'pending / unreferenced' }));
    const q = clean(query.q)?.toLowerCase();
    let items;
    if (q) {
      const hits = [];
      for (const f of list) hits.push({ f, hit: this.matchMeta(f, q) || (await this.matchContent(f, q)) });
      items = hits.filter(x => x.hit).sort((a, b) => b.hit.score - a.hit.score || a.f.id.localeCompare(b.f.id)).map(x => ({ ...this.summary(x.f, principal), score: x.hit.score, match: x.hit.match }));
    } else {
      items = list.map(f => this.summary(f, principal));
      const sort = query.sort || 'updated';
      if (sort === 'name') items.sort((a, b) => a.name.localeCompare(b.name));
      else if (sort === 'id') items.sort((a, b) => a.id.localeCompare(b.id));
      else items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || b.id.localeCompare(a.id));
    }
    const total = items.length;
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 100));
    const offset = Math.max(0, Number(query.cursor) || 0);
    return { items: items.slice(offset, offset + limit), total, next: offset + limit < total ? String(offset + limit) : null };
  }

  matchMeta(f, q) {
    const m = f.meta;
    const name = m.name.toLowerCase();
    if (f.id.toLowerCase() === q || name === q || name.replace(/\.csv$/, '') === q) return { score: 100, match: { field: 'name' } };
    if (name.includes(q) || f.id.toLowerCase().includes(q)) return { score: 40, match: { field: 'name' } };
    if (m.tags.some(x => x.toLowerCase().includes(q))) return { score: 15, match: { field: 'tag' } };
    if ((m.summary || '').toLowerCase().includes(q)) return { score: 12, match: { field: 'summary', snippet: m.summary } };
    const header = (this.current(f)?.csv || m.csv)?.header || [];
    const h = header.find(x => String(x).toLowerCase().includes(q));
    if (h) return { score: 10, match: { field: 'header', text: h } };
    return null;
  }

  /** 全局搜索：名稱、說明、標籤、表頭，以及已發布內容（命中內容時給出所在行）。 */
  /** 在 CSV 內容裡找 nq（小寫）：讀者搜已發布版本，從未發布的附件搜待發布版本。返回命中的行。 */
  async matchContent(f, nq) {
    if (!f.pub && !f.meta.pending) return null;
    try {
      const text = await this.textOf(f, !f.pub ? { pending: true } : {});
      const idx = text.toLowerCase().indexOf(nq);
      if (idx < 0) return null;
      const start = text.lastIndexOf('\n', idx) + 1;
      const end = text.indexOf('\n', idx);
      const line = text.slice(0, idx).split('\n').length;
      return { score: 5, match: { field: 'content', line, text: text.slice(start, end < 0 ? undefined : end).replace(/^\uFEFF/, '').slice(0, 200) } };
    } catch { return null; /* 檔案讀不到時略過內容搜索 */ }
  }

  async search(q, principal, limit = 10) {
    const nq = String(q || '').trim().toLowerCase();
    if (!nq) return { items: [], total: 0 };
    const out = [];
    for (const f of this.files.values()) {
      if (!this.visible(f, principal) || f.meta.status === '已廢止') continue;
      const hit = this.matchMeta(f, nq) || (await this.matchContent(f, nq));
      if (hit) out.push({ ...this.summary(f, principal), score: hit.score, match: hit.match });
    }
    out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return { items: out.slice(0, limit), total: out.length };
  }

  /** 總覽、文件夾樹用的計數。 */
  stats() {
    let total = 0; let published = 0; let drafts = 0; let pending = 0; let obsolete = 0; let unreferenced = 0;
    for (const f of this.files.values()) {
      total++;
      if (f.meta.status === '已發布') published++;
      else if (f.meta.status === '已廢止') obsolete++;
      else drafts++;
      if (f.meta.pending) pending++;
      if (f.meta.status !== '已廢止' && !this.linkedBy(f.id).length) unreferenced++;
    }
    return { total, published, drafts, pending, obsolete, unreferenced };
  }
}

/** 授權發布的審計欄位。 */
export function delegationOf(mode, etag) {
  return mode === 'delegated' ? { method: 'delegated', scope: SCOPE_PUBLISH_DOCS, reviewedEtag: etag } : {};
}

const sizeText = n => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.ceil(n / 1024))} KB`);

/** 附件相關的提交說明（繁體原文，寫入 Git）。 */
export const fileMessages = {
  upload: r => (r.duplicate ? `[附件] ${r.id} 內容相同，未變更` : `[附件] 上傳 ${r.id}《${r.name}》（${sizeText(r.pending?.size || r.size || 0)}${r.normalized?.from && r.normalized.from !== 'utf-8' ? '，GBK 已轉為 UTF-8' : ''}${r.pending?.forDoc ? `，隨 ${r.pending.forDoc}` : ''}）`),
  version: r => (r.duplicate ? `[附件] ${r.id} 內容相同，未變更` : `[附件] 上傳新版本 ${r.id} v${r.pending?.version}（待發布${r.pending?.forDoc ? `，隨 ${r.pending.forDoc}` : ''}）${r.pending?.note ? `：${String(r.pending.note).slice(0, 80)}` : ''}`),
  discard: r => (r.deleted ? `[附件] 刪除未發布的附件 ${r.id}《${r.name}》` : `[附件] 丟棄 ${r.id} 待發布的 v${r.discarded}`),
  publish: r => {
    const parts = [];
    if (r.fromGit) parts.push('確認 Git 中的修改');
    if (r.alsoUpdates?.length) parts.push(`更新 ${r.alsoUpdates.join('、')}`);
    if (r.method === 'delegated') parts.push(`授權金鑰 ${r.publishedBy?.name || r.publishedBy?.id}（${r.publishedBy?.id}，${r.scope}）`);
    else if (r.via === 'api') parts.push('經 API');
    return `[附件] 發布 ${r.id} v${r.version}${parts.length ? `（${parts.join('，')}）` : ''}${r.note ? `：${String(r.note).slice(0, 80)}` : ''}`;
  },
  obsolete: r => `[附件] 廢止 ${r.id}${r.replacedBy ? `，由 ${r.replacedBy} 替代` : ''}`,
  organize: r => {
    const c = r.changes || {};
    if (c.moved && !c.renamed) return `[附件] 移動 ${r.id} → ${c.moved.to}`;
    if (c.renamed && !c.moved) return `[附件] 改名 ${r.id}：${c.renamed.from} → ${c.renamed.to}`;
    const what = [c.summary && '說明', c.tags && '標籤', c.subjects && '關聯', c.renamed && '改名', c.moved && `移動 → ${c.moved.to}`].filter(Boolean).join('、');
    return `[附件] 整理 ${r.id}（${what || '無變化'}）`;
  },
  remove: r => `[管理] 刪除附件 ${r.id}《${r.name}》`,
  register: r => `[附件] 登記 ${r.registeredFrom} → ${r.id}《${r.name}》`
};
