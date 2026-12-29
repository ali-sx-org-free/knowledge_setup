// 身份與權限：API 金鑰（三方智能體 / 人 / 管道）與後台會話。
import crypto from 'node:crypto';
import { tr } from '../i18n/index.js';
import { API_KEY_SCOPES, CONFIRM_SCOPE_LIST, SCOPE_REGISTER_ACTIONS, QA_SCOPES, QA_OWNER_BUILTIN, OWNER_KEY_SCOPES, confirmScopesOf, canDelegateRegister, canPublishWrite, canExecuteWrite } from '../store/model.js';

export const ROLE_ORDER = { consumer: 0, contributor: 1, owner: 2 };
const SESSION_TTL_MS = 12 * 3600 * 1000;
const COOKIE = 'kb_session';

export class HttpError extends Error {
  constructor(status, message, code = 'error', extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

export const ADMIN_PRINCIPAL = Object.freeze({ id: 'admin', name: '管理員', kind: 'human', role: 'owner', isAdmin: true });

function principalFromKey(k) {
  // scopes：管理員單獨授予的附加權限（見 model.js 的 API_KEY_SCOPES），只疊加在「智能體 + 貢獻者」金鑰上。
  // 對外問答的權限（qa:*）另外可以疊加在「人 + 負責人」金鑰上；人類負責人自帶 qa:read、qa:confirm（docs/design/public-qa.md §10.1）。
  // 寫入 Action 的發布、執行（actions:publish-write、actions:execute-write）也可以疊加在「人 + 負責人」金鑰上，負責人不自帶。
  const held = Array.isArray(k.scopes) ? k.scopes : [];
  let scopes = [];
  if (k.kind === 'agent' && k.role === 'contributor') scopes = held.filter(x => API_KEY_SCOPES.includes(x));
  else if (k.kind === 'human' && k.role === 'owner') scopes = [...new Set([...QA_OWNER_BUILTIN, ...held.filter(x => OWNER_KEY_SCOPES.includes(x))])];
  return { id: k.id, name: k.name, kind: k.kind, role: k.kind === 'pipeline' ? 'contributor' : k.role, isAdmin: false, scopes };
}

/**
 * 對外問答的權限（qa:read / qa:manage / qa:confirm）。管理員全部都有；後台登入的人類負責人（會話）自帶 qa:read、qa:confirm；
 * API 金鑰按 principalFromKey 算出的 scopes。
 */
export function qaScopesOf(p) {
  if (!p) return [];
  if (p.isAdmin) return [...QA_SCOPES];
  const held = new Set((p.scopes || []).filter(x => QA_SCOPES.includes(x)));
  if (p.kind === 'human' && p.role === 'owner') for (const s of QA_OWNER_BUILTIN) held.add(s);
  return QA_SCOPES.filter(s => held.has(s));
}

/** 對外問答管理 API 的入口：持任一所列權限即可（撤下：qa:manage 或 qa:confirm）。 */
export function requireQa(...scopes) {
  return (req, res, next) => {
    const p = req.principal;
    if (!p) return next(new HttpError(401, tr('需要身份驗證：請帶 Authorization: Bearer <API 金鑰>'), 'unauthorized'));
    const held = qaScopesOf(p);
    if (scopes.some(s => held.includes(s))) return next();
    next(new HttpError(403, tr('此操作需要對外問答權限 {scopes}（由管理員在「API 金鑰」頁授予）', { scopes: scopes.join(' / ') }), 'forbidden'));
  };
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export class Auth {
  constructor(ctx) {
    this.ctx = ctx;
    this.sessions = new Map();
  }

  login({ password, apiKey }) {
    let principal = null;
    let keyId = null;
    if (password && this.ctx.settings.checkAdminPassword(password)) principal = ADMIN_PRINCIPAL;
    else if (apiKey) {
      const k = this.ctx.settings.findApiKey(apiKey);
      if (k && k.kind === 'human') { principal = principalFromKey(k); keyId = k.id; }
      else if (k) throw new HttpError(403, tr('後台只允許人登入；智能體請直接使用 API'), 'forbidden');
    }
    if (!principal) throw new HttpError(401, tr('密碼或金鑰不正確'), 'unauthorized');
    const token = crypto.randomBytes(32).toString('base64url');
    this.sessions.set(token, { principal, keyId, expiresAt: Date.now() + SESSION_TTL_MS });
    return { token, principal };
  }

  logout(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) this.sessions.delete(token);
  }

  cookieFor(token, req) {
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure}`;
  }

  clearCookie() {
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
  }

  /**
   * 這個身份現在還有效嗎、現在有哪些權限：按目前的金鑰重新算，停用、刪除、收回權限都立即生效。
   * 用金鑰登入的後台會話，和排隊中還沒派發的寫入，都用它核對，不沿用登入或受理當時的快照。
   */
  livePrincipal(ref) {
    if (!ref) return null;
    if (ref.isAdmin || ref.id === ADMIN_PRINCIPAL.id) return ADMIN_PRINCIPAL;
    const k = this.ctx.settings.apiKeyById(ref.id);
    return k && !k.disabled ? principalFromKey(k) : null;
  }

  /** 解析請求身份；不拋錯，沒有身份時返回 null。 */
  identify(req) {
    const header = req.headers.authorization || '';
    const bearer = /^Bearer\s+(.+)$/i.exec(header)?.[1] || req.headers['x-api-key'];
    if (bearer) {
      const k = this.ctx.settings.findApiKey(String(bearer).trim());
      if (!k) throw new HttpError(401, tr('API 金鑰無效或已停用'), 'unauthorized');
      this.ctx.settings.touchApiKey(k.id);
      return { principal: principalFromKey(k), via: 'api_key' };
    }
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) {
      const s = this.sessions.get(token);
      const principal = s && s.expiresAt > Date.now() ? (s.keyId ? this.livePrincipal({ id: s.keyId }) : s.principal) : null;
      if (principal) {
        s.expiresAt = Date.now() + SESSION_TTL_MS;
        return { principal, via: 'session' };
      }
      this.sessions.delete(token);
    }
    return null;
  }

  middleware() {
    return (req, res, next) => {
      try {
        const id = this.identify(req);
        req.principal = id?.principal || null;
        req.authVia = id?.via || null;
        // 會話（瀏覽器）發起的寫請求：校驗 Origin，防跨站請求。
        if (id?.via === 'session' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
          const origin = req.headers.origin;
          if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, tr('跨站請求被拒絕'), 'csrf');
        }
        next();
      } catch (err) {
        next(err);
      }
    };
  }
}

export function requireRole(role) {
  return (req, res, next) => {
    const p = req.principal;
    if (!p) return next(new HttpError(401, tr('需要身份驗證：請帶 Authorization: Bearer <API 金鑰>'), 'unauthorized'));
    if (p.isAdmin) return next();
    const effective = p.kind === 'pipeline' ? 'contributor' : p.role;
    if ((ROLE_ORDER[effective] ?? -1) < ROLE_ORDER[role]) return next(new HttpError(403, tr('此操作需要 {role} 權限', { role }), 'forbidden'));
    next();
  };
}

/**
 * 確認端點的入口：負責人角色，或持任一確認權限（assertions:confirm、relations:confirm、bindings:confirm）的金鑰。這裡只放行；
 * 能確認哪些條目（金鑰只限它有權限的種類、指定負責人、層級與審閱版本）由 store.confirmMode / assertReviewed 逐條判斷。
 */
export function requireConfirm(req, res, next) {
  const p = req.principal;
  if (!p) return next(new HttpError(401, tr('需要身份驗證：請帶 Authorization: Bearer <API 金鑰>'), 'unauthorized'));
  if (p.isAdmin || (p.kind !== 'pipeline' && p.role === 'owner') || (p.kind === 'agent' && p.role === 'contributor' && confirmScopesOf(p).length)) return next();
  next(new HttpError(403, tr('此操作需要 owner 權限，或金鑰權限 {scopes}（每項只能確認對應種類的條目）', { scopes: CONFIRM_SCOPE_LIST.join(' / ') }), 'forbidden'));
}

/**
 * 註冊 Action 的入口（讀場景目錄與契約、預覽、審閱計劃、註冊、修改、採用新版本）：負責人角色，或持 actions:register 的金鑰。
 * 這裡只放行；授權金鑰必須附審閱版本、場景版本核對等由路由與 store.actionMode / upsertAction 判斷。
 * 管道本身的新建、修改、測試和試運行仍只限負責人。
 */
export function requireActionRegister(req, res, next) {
  const p = req.principal;
  if (!p) return next(new HttpError(401, tr('需要身份驗證：請帶 Authorization: Bearer <API 金鑰>'), 'unauthorized'));
  if (p.isAdmin || (p.kind !== 'pipeline' && p.role === 'owner') || canDelegateRegister(p)) return next();
  next(new HttpError(403, tr('此操作需要 owner 權限，或金鑰權限 {scope}（註冊和綁定 Action）', { scope: SCOPE_REGISTER_ACTIONS }), 'forbidden'));
}

/** 看寫入策略摘要：能註冊 Action 的，或持寫入發布、執行權限的。 */
export function requireWriteAccess(req, res, next) {
  const p = req.principal;
  if (p && (canPublishWrite(p) || canExecuteWrite(p))) return next();
  requireActionRegister(req, res, next);
}

export function requireAdmin(req, res, next) {
  if (!req.principal) return next(new HttpError(401, tr('需要登入'), 'unauthorized'));
  if (!req.principal.isAdmin) return next(new HttpError(403, tr('需要管理員權限'), 'forbidden'));
  next();
}
