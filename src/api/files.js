// 文檔庫附件 API（附件設計 §9），掛在 /api/v1 下。回應格式不變：{ data, commit?, warnings?, problems? }。
// 上傳的請求體是 CSV 本身（同圖片上傳和 Word、PDF 導入），名稱用查詢參數 name 或請求頭 X-File-Name（URL 編碼）。
// 讀已發布和已廢止的附件：consumer；讀從未發布的附件和待發布版本、上傳、整理：contributor；發布、廢止由附件庫按 §5.4、§8 再判定。
import path from 'node:path';
import express from 'express';
import { HttpError, requireAdmin } from './auth.js';
import { prepareCsv, csvLimitBytes, csvRows, fileMessages } from '../store/files.js';
import { csvDiff, textDiff } from '../services/csv-diff.js';
import { gitWebUrl } from './docs.js';
import { tr } from '../i18n/index.js';

const json = (res, out, status = 200) => {
  const { problems, ...data } = out.result && typeof out.result === 'object' ? out.result : { value: out.result };
  res.status(status).json({ data, commit: out.commit, warnings: out.warnings, ...(problems ? { problems } : {}) });
};

const headerName = req => {
  const h = req.headers['x-file-name'];
  if (!h) return '';
  try { return decodeURIComponent(String(h)); } catch { return String(h); }
};

/** Content-Disposition：ASCII 後備名 + RFC 5987 的 filename*。 */
export function contentDisposition(name) {
  const ascii = String(name).replace(/[^\x20-\x7e]+/g, '_').replace(/["\\]/g, '_') || 'file.csv';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

export function fileRoutes(r, ctx, { consumer, contributor }) {
  const S = () => ctx.store;
  const F = () => ctx.store.docs.files;
  const tx = (req, message, fn) => S().tx(req.principal, message, fn);
  const maxBytes = csvLimitBytes(ctx.env);
  const needDrafts = req => {
    if (!S().docs.canSeeDrafts(req.principal)) throw new HttpError(403, tr('讀未發布的附件和待發布版本需要 contributor 權限'), 'forbidden');
  };
  const rawParser = express.raw({ type: () => true, limit: maxBytes + 1024 });
  const raw = (req, res, next) => rawParser(req, res, err => {
    if (err?.type === 'entity.too.large') return next(new HttpError(413, tr('CSV 不超過 {n} MB', { n: Math.round((maxBytes / 1024 / 1024) * 10) / 10 }), 'file_too_large'));
    next(err);
  });
  const prep = req => prepareCsv(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), { maxBytes });
  const via = req => (req.authVia === 'api_key' ? 'api' : null);
  const readOpts = req => {
    const pending = req.query.pending === '1' || req.query.version === 'pending';
    if (pending) needDrafts(req);
    return { pending, version: pending ? undefined : req.query.version };
  };

  // ------------------------------------------------------------ 列表、上傳、登記
  r.get('/files', consumer, async (req, res) => {
    const out = await F().list(req.query, req.principal);
    res.json({ data: out.items, total: out.total, next: out.next });
  });

  r.post('/files', contributor, raw, async (req, res) => {
    S().assertCanContribute(req.principal);
    const p = prep(req);
    const input = { ...req.query, name: req.query.name || headerName(req) };
    const out = await tx(req, fileMessages.upload, t => F().create(t, p, input, req.principal));
    json(res, out, out.result.duplicate ? 200 : 201);
  });

  r.post('/files/register', contributor, async (req, res) => {
    const out = await tx(req, fileMessages.register, t => F().register(t, { ...(req.body || {}), maxBytes }, req.principal));
    json(res, out, 201);
  });

  // ------------------------------------------------------------ 單個附件
  r.get('/files/:id', consumer, (req, res) => {
    const f = F().getVisible(req.params.id, req.principal);
    const view = F().view(f, req.principal);
    const st = S();
    if (view.git) view.git.url = gitWebUrl(st.repo.status.remote, st.repo.status.branch, view.git.file);
    res.json({ data: view });
  });

  r.get('/files/:id/download', consumer, async (req, res) => {
    const f = F().getVisible(req.params.id, req.principal);
    const opts = readOpts(req);
    const data = await F().readContent(f, opts);
    const v = opts.pending ? f.meta.pending?.version : opts.version ? Number(opts.version) : f.meta.version;
    const base = f.meta.name.replace(/\.csv$/i, '');
    const name = opts.pending ? `${base}-v${v}-pending.csv` : opts.version && Number(opts.version) !== f.meta.version ? `${base}-v${v}.csv` : f.meta.name;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition(name));
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.send(data);
  });

  r.get('/files/:id/rows', consumer, async (req, res) => {
    const f = F().getVisible(req.params.id, req.principal);
    const opts = readOpts(req);
    const text = await F().textOf(f, opts);
    const page = csvRows(text, { offset: req.query.offset, limit: req.query.limit, header: req.query.header !== '0' });
    const version = opts.pending ? f.meta.pending.version : opts.version ? Number(opts.version) : f.meta.version ?? f.meta.pending?.version ?? null;
    res.json({ data: { id: f.id, name: f.meta.name, version, pending: opts.pending || (!f.meta.versions.length && !!f.meta.pending), ...page } });
  });

  r.get('/files/:id/diff', contributor, async (req, res) => {
    const f = F().get(req.params.id);
    const m = f.meta;
    const parse = v => (v === undefined || v === '' ? null : v === 'pending' ? 'pending' : Number(v));
    let to = parse(req.query.to) ?? (m.pending ? 'pending' : m.version);
    if (to === null || to === undefined) throw new HttpError(404, tr('{id} 還沒有可以比較的版本', { id: f.id }), 'not_found');
    const versions = m.versions.map(x => Number(x.version));
    const prevOf = v => (v === 'pending' ? m.version : versions.filter(x => x < v).pop() ?? null);
    const from = parse(req.query.from) ?? prevOf(to);
    if (from === null || from === undefined) throw new HttpError(409, tr('{id} 只有一個版本，沒有更早的版本可比較', { id: f.id }), 'no_previous_version');
    const read = v => F().textOf(f, v === 'pending' ? { pending: true } : { version: v });
    const [a, b] = await Promise.all([read(from), read(to)]);
    const label = v => (v === 'pending' ? `v${m.pending?.version} ${tr('待發布')}` : `v${v}`);
    res.json({ data: { id: f.id, from: { version: from, label: label(from) }, to: { version: to, label: label(to) }, table: csvDiff(a, b), lines: textDiff(a, b) } });
  });

  r.get('/files/:id/history', consumer, async (req, res) => {
    const f = F().getVisible(req.params.id, req.principal);
    const st = S();
    const log = await st.repo.logFile(path.posix.join(st.subdir, f.metaPath), { limit: Math.min(100, Number(req.query.limit) || 100), follow: false }).catch(() => []);
    const drafts = S().docs.canSeeDrafts(req.principal);
    res.json({ data: { id: f.id, versions: F().view(f, req.principal).versions, pending: drafts && f.meta.pending ? { version: f.meta.pending.version, uploadedAt: f.meta.pending.uploadedAt, uploadedBy: f.meta.pending.uploadedBy, forDoc: f.meta.pending.forDoc || null, note: f.meta.pending.note || null } : null, events: log.map(c => ({ hash: c.hash, date: c.date, author: c.author, subject: c.subject })) } });
  });

  r.post('/files/:id/versions', contributor, raw, async (req, res) => {
    S().assertCanContribute(req.principal);
    F().get(req.params.id);
    const p = prep(req);
    const out = await tx(req, fileMessages.version, t => F().uploadVersion(t, req.params.id, p, req.query, req.principal));
    json(res, out, out.result.duplicate ? 200 : 201);
  });

  r.delete('/files/:id/pending', contributor, async (req, res) => {
    const out = await tx(req, fileMessages.discard, t => F().discardPending(t, req.params.id, req.principal));
    json(res, out);
  });

  // 單獨發布：權限按引用它的已發布文檔（§5.4）；授權發布附附件的 etag；dryRun 只做檢查，返回會更新哪些文檔
  r.post('/files/:id/publish', contributor, async (req, res) => {
    const body = req.body || {};
    if (body.dryRun === true || req.query.dryRun === '1') return json(res, { result: F().publishDryRun(req.params.id, body, req.principal, { via: via(req) }) });
    const out = await tx(req, fileMessages.publish, t => F().publish(t, req.params.id, body, req.principal, { via: via(req) }));
    json(res, out);
  });

  r.patch('/files/:id', contributor, async (req, res) => {
    const out = await tx(req, fileMessages.organize, t => F().organize(t, req.params.id, req.body || {}, req.principal));
    json(res, out);
  });

  r.post('/files/:id/obsolete', contributor, async (req, res) => {
    const out = await tx(req, fileMessages.obsolete, t => F().obsolete(t, req.params.id, req.body || {}, req.principal));
    json(res, out);
  });

  r.delete('/files/:id', requireAdmin, async (req, res) => {
    const out = await tx(req, fileMessages.remove, t => F().remove(t, req.params.id, req.principal));
    json(res, out);
  });
}
