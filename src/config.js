// 本地設定（含機密）：存放在 DATA_DIR/settings.json，不進入知識倉庫。
// 環境變數優先於設定檔，後台中顯示為「由環境變數提供」。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tr, LOCALES } from './i18n/index.js';
import { API_KEY_SCOPES, OWNER_KEY_SCOPES } from './store/model.js';

const ENV_MAP = {
  'git.url': 'KNOWLEDGE_GIT_URL',
  'git.branch': 'KNOWLEDGE_GIT_BRANCH',
  'git.token': 'KNOWLEDGE_GIT_TOKEN',
  'git.username': 'KNOWLEDGE_GIT_USERNAME',
  'git.subdir': 'KNOWLEDGE_GIT_SUBDIR',
  'llm.apiKey': 'OPENROUTER_API_KEY',
  'llm.model': 'OPENROUTER_MODEL',
  'llm.baseUrl': 'OPENROUTER_BASE_URL',
  'server.publicBaseUrl': 'PUBLIC_BASE_URL'
};

const SECRET_KEYS = new Set(['git.token', 'llm.apiKey']);

/** 機密的遮罩顯示（按請求語言）；後台原樣提交遮罩時視為「不修改」，所以要認得每種語言的遮罩。 */
export const maskSecret = v => tr('已設定（…{tail}）', { tail: String(v).slice(-4) });
export const isMaskedSecret = v => {
  const s = String(v ?? '');
  return LOCALES.some(l => {
    const [head, tail] = tr('已設定（…{tail}）', null, l).split('{tail}');
    return s.startsWith(head) && s.endsWith(tail) && s.length - head.length - tail.length <= 4;
  });
};

export const DEFAULT_SETTINGS = {
  server: { publicBaseUrl: '' },
  git: {
    url: '',
    branch: 'main',
    token: '',
    username: 'x-access-token',
    subdir: 'knowledge',
    authorName: 'Knowledge Bot',
    authorEmail: 'knowledge-bot@localhost',
    autoPush: true,
    pullIntervalSec: 60
  },
  llm: {
    provider: 'openrouter',
    apiKey: '',
    model: 'anthropic/claude-sonnet-4.5',
    baseUrl: 'https://openrouter.ai/api/v1',
    temperature: 0.1,
    timeoutMs: 45000,
    appTitle: 'Supply Chain Knowledge MVP',
    // 實時取值的數據交給模型組織答案（設計 fetch-actions.md §12）；關掉時有實時值的問答一律用模板組織
    shareRealtime: true
  },
  admin: { passwordHash: '', salt: '' },
  apiKeys: []
};

function get(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
function set(obj, dotted, value) {
  const keys = dotted.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  o[keys.at(-1)] = value;
}

function deepMerge(base, extra) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) out[k] = deepMerge(out[k], v);
    else out[k] = v;
  }
  return out;
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password, hash, salt) {
  if (!hash || !salt) return false;
  const h = crypto.scryptSync(String(password), salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === h.length && crypto.timingSafeEqual(h, expected);
}

export function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

export class Settings {
  constructor(dataDir, env = process.env) {
    this.dataDir = dataDir;
    this.env = env;
    this.file = path.join(dataDir, 'settings.json');
    fs.mkdirSync(dataDir, { recursive: true });
    let stored = {};
    try {
      stored = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      stored = {};
    }
    this.data = deepMerge(DEFAULT_SETTINGS, stored);
    this.ensureAdmin();
  }

  ensureAdmin() {
    if (this.env.ADMIN_PASSWORD) return;
    if (this.data.admin.passwordHash) return;
    const password = crypto.randomBytes(9).toString('base64url');
    const { hash, salt } = hashPassword(password);
    this.data.admin = { passwordHash: hash, salt };
    this.save();
    const file = path.join(this.dataDir, 'initial-admin-password.txt');
    fs.writeFileSync(file, password + '\n', { mode: 0o600 });
    this.generatedAdminPassword = password;
    console.log(`[knowledge] ${tr('已生成初始管理員密碼，見 {file}（建議以 ADMIN_PASSWORD 環境變數設定）', { file })}`);
  }

  checkAdminPassword(password) {
    if (this.env.ADMIN_PASSWORD) {
      const a = Buffer.from(sha256(password));
      const b = Buffer.from(sha256(this.env.ADMIN_PASSWORD));
      return crypto.timingSafeEqual(a, b);
    }
    return verifyPassword(password, this.data.admin.passwordHash, this.data.admin.salt);
  }

  setAdminPassword(password) {
    if (this.env.ADMIN_PASSWORD) throw Object.assign(new Error(tr('管理員密碼由環境變數 ADMIN_PASSWORD 提供，無法在後台修改')), { status: 409, code: 'password_from_env' });
    if (!password || String(password).length < 8) throw Object.assign(new Error(tr('密碼至少 {n} 個字元', { n: 8 })), { status: 400, code: 'invalid_input' });
    const { hash, salt } = hashPassword(password);
    this.data.admin = { passwordHash: hash, salt };
    this.save();
  }

  /** 取得生效值（環境變數優先）。 */
  value(dotted) {
    const envName = ENV_MAP[dotted];
    if (envName && this.env[envName]) return this.env[envName];
    return get(this.data, dotted);
  }

  source(dotted) {
    const envName = ENV_MAP[dotted];
    return envName && this.env[envName] ? `env:${envName}` : 'settings';
  }

  section(name) {
    const out = {};
    for (const key of Object.keys(DEFAULT_SETTINGS[name] || {})) out[key] = this.value(`${name}.${key}`);
    return out;
  }

  /** 對外展示（機密遮罩）。 */
  publicSection(name) {
    const out = {};
    for (const key of Object.keys(DEFAULT_SETTINGS[name] || {})) {
      const dotted = `${name}.${key}`;
      const v = this.value(dotted);
      out[key] = SECRET_KEYS.has(dotted) ? (v ? maskSecret(v) : '') : v;
      if (this.source(dotted) !== 'settings') out[`${key}Source`] = this.source(dotted);
    }
    return out;
  }

  update(name, patch) {
    for (const [key, value] of Object.entries(patch || {})) {
      if (!(key in (DEFAULT_SETTINGS[name] || {}))) continue;
      const dotted = `${name}.${key}`;
      if (SECRET_KEYS.has(dotted) && (value === undefined || value === null || isMaskedSecret(value))) continue;
      const def = DEFAULT_SETTINGS[name][key];
      let v = value;
      if (typeof def === 'number') v = Number(value);
      if (typeof def === 'boolean') v = value === true || value === 'true' || value === 'on';
      set(this.data, dotted, v);
    }
    this.save();
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  // ---- API 金鑰 ----
  /**
   * 附加權限（scopes）的校驗：只認 API_KEY_SCOPES 中的值；只能疊加在「智能體 + 貢獻者」金鑰上（不新增類型或角色）。
   * 例外：對外問答的權限（qa:*，docs/design/public-qa.md §10.1）和寫入 Action 的發布、執行（docs/api/action-write.md）
   * 也可以疊加在「人 + 負責人」金鑰上。
   */
  normalizeScopes(scopes, kind, role) {
    if (scopes == null) return [];
    if (!Array.isArray(scopes) || scopes.some(x => typeof x !== 'string')) throw Object.assign(new Error(tr('scopes 必須為字串陣列')), { status: 400, code: 'invalid_input' });
    const out = [...new Set(scopes.map(x => x.trim()).filter(Boolean))];
    const unknown = out.filter(x => !API_KEY_SCOPES.includes(x));
    if (unknown.length) throw Object.assign(new Error(tr('未知的金鑰權限 {scopes}；可用：{values}', { scopes: unknown.join(', '), values: API_KEY_SCOPES.join(', ') })), { status: 400, code: 'invalid_scope' });
    if (kind === 'human' && role === 'owner') {
      if (out.some(x => !OWNER_KEY_SCOPES.includes(x))) throw Object.assign(new Error(tr('附加權限只能疊加在「智能體 + 貢獻者」金鑰上；人類負責人的金鑰只能另外授予 {scopes}', { scopes: OWNER_KEY_SCOPES.join(', ') })), { status: 400, code: 'invalid_scope' });
      return out;
    }
    if (out.length && !(kind === 'agent' && role === 'contributor')) throw Object.assign(new Error(tr('附加權限只能疊加在「智能體 + 貢獻者」金鑰上')), { status: 400, code: 'invalid_scope' });
    return out;
  }

  createApiKey({ name, kind, role, scopes, fetchGrants = [] }) {
    if (!['human', 'agent', 'pipeline'].includes(kind)) throw Object.assign(new Error(tr('{field} 必須為 {values}', { field: 'kind', values: 'human / agent / pipeline' })), { status: 400, code: 'invalid_input' });
    if (!['consumer', 'contributor', 'owner'].includes(role)) throw Object.assign(new Error(tr('{field} 必須為 {values}', { field: 'role', values: 'consumer / contributor / owner' })), { status: 400, code: 'invalid_input' });
    if (role === 'owner' && kind !== 'human') throw Object.assign(new Error(tr('負責人（owner）只能是人；智能體不能晉升知識')), { status: 400, code: 'owner_must_be_human' });
    if (!name || !String(name).trim()) throw Object.assign(new Error(tr('請填寫名稱')), { status: 400, code: 'invalid_input' });
    const granted = this.normalizeScopes(scopes, kind, role);
    const secret = 'kk_' + crypto.randomBytes(24).toString('base64url');
    const id = (kind === 'agent' ? 'agent-' : kind === 'pipeline' ? 'pipe-' : 'user-') + crypto.randomBytes(4).toString('hex');
    const record = { id, name: String(name).trim(), kind, role, hash: sha256(secret), prefix: secret.slice(0, 9), createdAt: new Date().toISOString(), lastUsedAt: null, disabled: false, scopes: granted, ...(granted.length ? { scopesUpdatedAt: new Date().toISOString() } : {}), ...(fetchGrants.length ? { fetchGrants } : {}) };
    this.data.apiKeys.push(record);
    this.save();
    return { ...this.publicKey(record), secret };
  }

  publicKey(k) {
    const { hash, fetchGrants, ...rest } = k;
    return { ...rest, scopes: Array.isArray(k.scopes) ? k.scopes : [], fetchGrants: (fetchGrants || []).map(g => ({ actionId: g.actionId, at: g.at, by: g.by })) };
  }

  listApiKeys() {
    return this.data.apiKeys.map(k => this.publicKey(k));
  }

  findApiKey(secret) {
    if (!secret) return null;
    const h = sha256(secret);
    return this.data.apiKeys.find(k => !k.disabled && k.hash === h) || null;
  }

  /** 按 ID 讀金鑰（含已停用的）；會話和排隊中的寫入按它重新核對目前的權限。 */
  apiKeyById(id) {
    return this.data.apiKeys.find(k => k.id === id) || null;
  }

  touchApiKey(id) {
    const k = this.data.apiKeys.find(x => x.id === id);
    if (!k) return;
    const now = Date.now();
    if (!k.lastUsedAt || now - Date.parse(k.lastUsedAt) > 60000) {
      k.lastUsedAt = new Date(now).toISOString();
      this.save();
    }
  }

  setApiKeyDisabled(id, disabled) {
    return this.updateApiKey(id, { disabled: !!disabled });
  }

  /**
   * 修改金鑰：只改傳入的欄位（disabled、scopes）。scopes 是完整列表，[] 表示收回全部附加權限；立即生效。
   * grant / revoke 只加、只減列出的權限，其他權限按保存當下的列表保留（兩個人同時改不會互相蓋掉）。
   * fetchGrants 是取值 Action 的單獨授權，和 scopes 分開存；由 services/fetch-access.js 的 plan 按差量算好，沒有傳就不動。
   */
  updateApiKey(id, { disabled, scopes, grant, revoke, fetchGrants } = {}) {
    const k = this.data.apiKeys.find(x => x.id === id);
    if (!k) throw Object.assign(new Error(tr('找不到該金鑰')), { status: 404, code: 'not_found' });
    if (scopes === undefined && (grant !== undefined || revoke !== undefined)) {
      const listOf = v => { if (v !== undefined && !Array.isArray(v)) throw Object.assign(new Error(tr('scopes 必須為字串陣列')), { status: 400, code: 'invalid_input' }); return v || []; };
      const drop = listOf(revoke);
      scopes = [...(k.scopes || []).filter(s => !drop.includes(s)), ...listOf(grant)];
    }
    const next = scopes === undefined ? null : this.normalizeScopes(scopes, k.kind, k.role);
    if (disabled !== undefined) k.disabled = !!disabled;
    if (next) {
      if (JSON.stringify(next) !== JSON.stringify(k.scopes || [])) k.scopesUpdatedAt = new Date().toISOString();
      k.scopes = next;
    }
    const before = k.fetchGrants;
    if (fetchGrants) k.fetchGrants = fetchGrants;
    // 存不下來就退回原樣：不能只在記憶體裡生效
    try { this.save(); } catch (err) { if (fetchGrants) k.fetchGrants = before; throw err; }
    return this.publicKey(k);
  }

  // ---- 對外問答（docs/design/public-qa.md §4、§11）：訪問碼只存雜湊；IP 雜湊和訪問 Cookie 用的伺服器密鑰 ----
  /** 伺服器密鑰：第一次用時生成，存在 settings.json，不進知識倉庫。 */
  qaSecret() {
    if (!this.data.qaSecret) {
      this.data.qaSecret = crypto.randomBytes(32).toString('base64url');
      this.save();
    }
    return this.data.qaSecret;
  }

  qaAccessOf(serviceId) {
    return (this.data.qaAccess || {})[serviceId] || null;
  }

  /** 設定或清除一個服務的訪問碼；code 為 null 時清除。返回 { updatedAt }。 */
  setQaAccessCode(serviceId, code) {
    this.data.qaAccess ||= {};
    if (code == null) delete this.data.qaAccess[serviceId];
    else {
      const { hash, salt } = hashPassword(code);
      this.data.qaAccess[serviceId] = { hash, salt, updatedAt: new Date().toISOString() };
    }
    this.save();
    return this.data.qaAccess[serviceId] || null;
  }

  /** 生成的訪問碼都是大寫：輸入小寫時再按大寫試一次（自訂的訪問碼仍區分大小寫）。 */
  checkQaAccessCode(serviceId, code) {
    const a = this.qaAccessOf(serviceId);
    if (!a) return false;
    const c = String(code ?? '').trim();
    return verifyPassword(c, a.hash, a.salt) || (c !== c.toUpperCase() && verifyPassword(c.toUpperCase(), a.hash, a.salt));
  }

  deleteApiKey(id) {
    const before = this.data.apiKeys.length;
    this.data.apiKeys = this.data.apiKeys.filter(k => k.id !== id);
    if (before === this.data.apiKeys.length) throw Object.assign(new Error(tr('找不到該金鑰')), { status: 404, code: 'not_found' });
    this.save();
  }
}
