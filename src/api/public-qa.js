// 對外問答的對外端口（docs/design/public-qa.md §7、§8）：只有對外頁面和它自己的四個接口（頁面設定、提問、反饋、訪問碼）。
// 後台 /、/api/v1、/admin/api 在這裡都不存在（404）；頁面不載入後台的任何文件，答案只按純文字渲染。
// 響應頭：嚴格的 CSP（只允許本端口的腳本和樣式）、Referrer-Policy: no-referrer、預設 X-Robots-Tag: noindex、不允許被嵌入。
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { serviceBySlug, QA_LANGS } from '../store/qa-services.js';
import { maskPii, MAX_QUESTION, accessToken, verifyAccessToken } from '../services/public-ask.js';
import { newRecordId } from '../services/qa-records.js';
import { RuleError } from '../store/validity.js';
import { pageTexts, readyLanguages, contactFor } from '../services/qa-page.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = path.join(here, '..', '..', 'web', 'public-qa');
const ASSETS = { 'qa.js': 'text/javascript; charset=utf-8', 'qa.css': 'text/css; charset=utf-8' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const COOKIE_DAYS = 30;
const FEEDBACK_REASONS = ['not_answered', 'unclear', 'wrong', 'other'];

class PublicError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

// 同一主機上其他網站的 Cookie 可能不是合法的百分號編碼：解不開就原樣用，不要讓整個請求失敗
const decode = v => { try { return decodeURIComponent(v); } catch { return v; } };
const parseCookies = header => Object.fromEntries(String(header || '').split(';').map(p => p.trim().split('=')).filter(([k, v]) => k && v !== undefined).map(([k, ...v]) => [k, decode(v.join('='))]));

const NOT_FOUND = { 'zh-TW': ['zh-Hant', '服務不存在', '請向提供鏈接的人確認地址。'], 'zh-CN': ['zh-Hans', '服务不存在', '请向提供链接的人确认地址。'], en: ['en', 'Service not found', 'Please check the address with the person who gave you the link.'] };
/** 瀏覽器的語言（沒有就英文）：服務不存在時沒有服務設定可看，只能按瀏覽器選一種。 */
function browserLang(req) {
  for (const part of String(req.headers['accept-language'] || '').split(',')) {
    const s = part.split(';')[0].trim().toLowerCase();
    if (s.startsWith('zh')) return /^zh-(tw|hk|mo|hant)/.test(s) ? 'zh-TW' : 'zh-CN';
    if (s.startsWith('en')) return 'en';
  }
  return 'en';
}

function notFoundPage(req, res, mount = '') {
  const [html, title, text] = NOT_FOUND[browserLang(req)];
  res.status(404).type('html').send(`<!DOCTYPE html><html lang="${html}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="stylesheet" href="${mount}/_qa/qa.css"></head><body class="qa-missing"><main><h1>${title}</h1><p>${text}</p></main></body></html>`);
}

/** 對外端口的路由。mount：在主端口下的掛載點（PUBLIC_QA_MODE=path 時是 /qa；獨立端口時為空）。 */
export function publicQaRouter(ctx, { mount = '' } = {}) {
  const r = express.Router();
  const S = () => ctx.store;
  const page = fs.readFileSync(path.join(PAGE_DIR, 'qa.html'), 'utf8').replaceAll('/_qa/', `${mount}/_qa/`);
  // 獨立端口時在這裡解析請求體（上限 16 KB）；掛在主端口下時主應用已經解析過，這裡會跳過
  r.use(express.json({ limit: '16kb' }));

  r.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    next();
  });

  r.get('/_qa/:file', (req, res, next) => {
    const type = ASSETS[req.params.file];
    if (!type) return next();
    res.setHeader('Cache-Control', 'public, max-age=300');
    // 用 root 傳目錄：send 只檢查 root 之後的路徑段是不是點開頭。傳絕對路徑時整條路徑都會檢查，
    // 安裝在 ~/.knowledge_setup 這種點開頭的目錄下就會被當成隱藏文件拒絕（NotFoundError → 500）。
    res.type(type).sendFile(req.params.file, { root: PAGE_DIR });
  });

  const svcOf = slug => {
    const svc = serviceBySlug(S(), String(slug || ''));
    if (!svc) throw new PublicError(404, 'not_found');
    return svc;
  };
  const cookieName = svc => `qa_${svc.id.replace(/[^A-Za-z0-9]/g, '')}`;
  const cookiePath = (req, svc) => `${mount}/${svc.slug}`;
  const codeVersion = svc => ctx.settings.qaAccessOf(svc.id)?.updatedAt || '';
  const hasAccess = (req, svc) => svc.access.mode !== 'code' || (!!ctx.settings.qaAccessOf(svc.id) && verifyAccessToken(ctx.settings.qaSecret(), svc.id, codeVersion(svc), parseCookies(req.headers.cookie)[cookieName(svc)]));
  const open = (req, svc) => {
    if (svc.status === '草稿') throw new PublicError(403, 'not_open');
    if (svc.status === '暫停') throw new PublicError(403, 'paused');
    if (!hasAccess(req, svc)) throw new PublicError(401, 'code_required');
  };

  r.get('/', (req, res) => {
    const slug = ctx.publicQa?.defaultSlug;
    if (slug && serviceBySlug(S(), slug)) return res.redirect(302, `${mount}/${slug}`);
    notFoundPage(req, res, mount);
  });

  r.get('/:slug', (req, res) => {
    const svc = serviceBySlug(S(), req.params.slug);
    if (!svc) return notFoundPage(req, res, mount);
    if (svc.access.indexable && svc.access.mode === 'public' && svc.status === '上線') res.setHeader('X-Robots-Tag', 'all');
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(page);
  });
  r.get('/:slug/', (req, res) => res.redirect(301, `${mount}/${req.params.slug}`));

  r.get('/:slug/config', (req, res) => {
    const svc = svcOf(req.params.slug);
    res.setHeader('Cache-Control', 'no-store');
    const p = svc.page;
    const languages = readyLanguages(svc);
    if (svc.status === '草稿') return res.json({ data: { status: 'draft', color: p.color, languages, defaultLanguage: p.defaultLanguage } });
    const access = hasAccess(req, svc);
    const open = svc.status === '上線' && access;
    // 每種語言各給一份：頁面切換語言時整頁一起換，不混用。沒輸入訪問碼之前不給歡迎語和建議問題
    const texts = Object.fromEntries(languages.map(l => {
      const x = pageTexts(svc, l);
      return [l, { title: x.title, contact: x.contact || null, disclaimer: x.disclaimer, ...(open ? { welcome: x.welcome, suggestions: x.suggestions } : {}) }];
    }));
    const def = texts[p.defaultLanguage] || texts[languages[0]];
    const base = { title: def.title, contact: def.contact, color: p.color, languages, defaultLanguage: p.defaultLanguage, texts };
    if (svc.status === '暫停') return res.json({ data: { status: 'paused', ...base } });
    res.json({ data: { status: 'open', ...base, needCode: !access, maxLength: MAX_QUESTION, followUps: svc.answer.followUps } });
  });

  r.post('/:slug/code', async (req, res) => {
    const svc = svcOf(req.params.slug);
    res.setHeader('Cache-Control', 'no-store');
    if (svc.status !== '上線') throw new PublicError(403, svc.status === '暫停' ? 'paused' : 'not_open');
    if (svc.access.mode !== 'code') return res.json({ data: { ok: true } });
    const key = `${svc.id}|${ctx.publicAsk.ipHash(req.ip)}`;
    const lim = ctx.publicAsk.limiter;
    if (lim.codeLocked(key)) throw new PublicError(429, 'code_locked');
    if (!ctx.settings.checkQaAccessCode(svc.id, String(req.body?.code ?? '').trim())) {
      lim.codeFail(key);
      throw new PublicError(403, lim.codeLocked(key) ? 'code_locked' : 'code_wrong');
    }
    lim.codeOk(key);
    const expires = Date.now() + COOKIE_DAYS * 86400000;
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${cookieName(svc)}=${accessToken(ctx.settings.qaSecret(), svc.id, codeVersion(svc), expires)}; Path=${cookiePath(req, svc)}; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_DAYS * 86400}${secure}`);
    res.json({ data: { ok: true } });
  });

  r.post('/:slug/ask', async (req, res) => {
    const svc = svcOf(req.params.slug);
    res.setHeader('Cache-Control', 'no-store');
    open(req, svc);
    const b = req.body || {};
    const question = String(b.question ?? '').trim();
    if (!question) throw new PublicError(400, 'empty');
    if ([...question].length > MAX_QUESTION) throw new PublicError(400, 'too_long', { max: MAX_QUESTION });
    const ipHash = ctx.publicAsk.ipHash(req.ip);
    const limited = ctx.publicAsk.limiter.check(svc, ipHash);
    if (limited) {
      await ctx.qaRecords.append({ id: newRecordId(), serviceId: svc.id, at: new Date().toISOString(), session: typeof b.session === 'string' ? b.session.slice(0, 64) : null, lang: QA_LANGS.includes(b.lang) ? b.lang : null, question: maskPii(question), result: '超限', answered: false, answer: null, sources: [], realtime: false, used: [], limit: limited, ipHash, feedback: null });
      throw new PublicError(429, limited, { contact: contactFor(svc, b.lang) });
    }
    ctx.publicAsk.limiter.hit(svc, ipHash);
    const out = await ctx.publicAsk.ask(svc, { question, session: b.session, lang: b.lang, choice: b.choice }, { ipHash });
    res.json({ data: { ...out.public, contact: contactFor(svc, b.lang) } });
  });

  r.post('/:slug/feedback', async (req, res) => {
    const svc = svcOf(req.params.slug);
    res.setHeader('Cache-Control', 'no-store');
    open(req, svc);
    const b = req.body || {};
    const rec = await ctx.qaRecords.get(svc.id, String(b.recordId || ''));
    if (!rec || rec.result === '超限') throw new PublicError(404, 'not_found');
    if (Date.now() - Date.parse(rec.at) > 7 * 86400000) throw new PublicError(409, 'expired');
    if (typeof b.helpful !== 'boolean') throw new PublicError(400, 'invalid');
    const reason = b.helpful ? null : FEEDBACK_REASONS.includes(b.reason) ? b.reason : null;
    const comment = typeof b.comment === 'string' && b.comment.trim() ? maskPii(b.comment.trim().slice(0, 200)) : null;
    await ctx.qaRecords.patch(svc.id, rec.id, { feedback: { helpful: b.helpful, reason, comment, at: new Date().toISOString() } });
    res.json({ data: { ok: true } });
  });

  r.use((req, res) => {
    if (req.method === 'GET' && req.accepts(['html', 'json']) === 'html') return notFoundPage(req, res, mount);
    res.status(404).json({ error: { code: 'not_found' } });
  });

  // 對外的錯誤只給代碼（頁面按代碼顯示三語文字），不帶內部訊息
  // eslint-disable-next-line no-unused-vars
  r.use((err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    let code = err instanceof PublicError ? err.code : null;
    if (err.type === 'entity.parse.failed') { status = 400; code = 'invalid_json'; }
    if (err.type === 'entity.too.large') { status = 413; code = 'too_large'; }
    if (!code && err instanceof RuleError && status < 500) code = err.code === 'invalid_input' ? 'invalid' : err.code;
    if (!code) {
      ctx.logger?.error?.(`[qa] ${req.method} ${req.originalUrl}`, err);
      status = 500;
      code = 'error';
    }
    res.status(status).json({ error: { code, ...(err.contact !== undefined ? { contact: err.contact } : {}), ...(err.max ? { max: err.max } : {}) } });
  });
  return r;
}

/** 獨立端口的 Express 應用：只掛對外路由。 */
export function trustProxy(v) {
  const s = String(v ?? '').trim();
  if (!s) return 'loopback, linklocal, uniquelocal';
  if (s === 'true' || s === 'false') return s === 'true';
  if (/^\d+$/.test(s)) return Number(s);
  return s;
}

export function publicQaApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  // 客戶端 IP（限流用）：預設只信任本機和內網的反向代理，直接暴露在公網時忽略偽造的 X-Forwarded-For；
  // 代理不在內網時用 PUBLIC_QA_TRUST_PROXY 指定（跳數、網段，或 true / false，見 Express 的 trust proxy）。
  app.set('trust proxy', trustProxy(ctx.env?.PUBLIC_QA_TRUST_PROXY));
  app.use(publicQaRouter(ctx));
  return app;
}
