// /admin/api：管理後台專用介面（登入、Git 倉庫設定、OpenRouter 設定、API 金鑰、同步、示例資料）。
import express from 'express';
import { requireAdmin, HttpError } from './auth.js';
import { GitRepo } from '../git/repo.js';
import { seedInventory, seedUsecaseSample, seedUsecaseNesting, seedUsecaseScenarios } from '../seed/inventory.js';
import { tr } from '../i18n/index.js';
import { isMaskedSecret } from '../config.js';

function requireLogin(req, res, next) {
  if (!req.principal || req.authVia !== 'session') return next(new HttpError(401, tr('請先登入後台'), 'unauthorized'));
  next();
}

export function adminRouter(ctx) {
  const r = express.Router();
  const S = () => ctx.store;

  r.post('/login', (req, res) => {
    const { token, principal } = ctx.auth.login(req.body || {});
    res.setHeader('Set-Cookie', ctx.auth.cookieFor(token, req));
    res.json({ data: principal });
  });
  r.post('/logout', (req, res) => {
    ctx.auth.logout(req);
    res.setHeader('Set-Cookie', ctx.auth.clearCookie());
    res.json({ data: { ok: true } });
  });
  r.get('/me', requireLogin, (req, res) => res.json({ data: req.principal }));

  r.get('/overview', requireLogin, async (req, res) => {
    const store = S();
    res.json({
      data: {
        health: store.health({ windowDays: Number(req.query.days) || 7 }),
        git: { ...store.repo.status, auth: store.repo.authMode(), head: await store.repo.head(), subdir: store.subdir, loadErrors: store.loadErrors },
        llm: { enabled: ctx.llm.enabled, model: ctx.llm.model },
        log: await store.repo.log({ limit: 8, paths: [`${store.subdir}/`] })
      }
    });
  });
  r.get('/log', requireLogin, async (req, res) => {
    const store = S();
    const log = await store.repo.log({ limit: Math.min(200, Number(req.query.limit) || 50), paths: [`${store.subdir}/`] });
    // 批量整理的提交標出能否撤銷（有撤銷記錄且尚未撤銷）
    const index = ctx.batches.index();
    res.json({ data: log.map(l => {
      const b = /^\[批量\]/.test(l.subject || '') ? ctx.batches.find(index, l.hash) : null;
      return b ? { ...l, batch: { undoable: !b.undoneBy, undoneBy: b.undoneBy?.commit || null } } : l;
    }) });
  });

  // ---- 每個登入身份的偏好與「我的視圖」（存在服務本地，按身份分開）
  r.get('/prefs', requireLogin, (req, res) => {
    const p = ctx.prefs.read(req.principal);
    res.json({ data: { prefs: p.prefs, views: p.views, ownerName: ctx.prefs.ownerName(req.principal) } });
  });
  r.put('/prefs', requireLogin, (req, res) => res.json({ data: ctx.prefs.updatePrefs(req.principal, req.body || {}) }));
  r.get('/views', requireLogin, (req, res) => res.json({ data: ctx.prefs.read(req.principal).views }));
  r.put('/views', requireLogin, (req, res) => res.json({ data: ctx.prefs.setViews(req.principal, req.body?.scope, req.body?.views) }));

  // ---- 設定
  r.get('/settings', requireAdmin, async (req, res) => {
    res.json({
      data: {
        git: ctx.settings.publicSection('git'),
        llm: ctx.settings.publicSection('llm'),
        server: ctx.settings.publicSection('server'),
        adminPasswordFromEnv: !!ctx.env.ADMIN_PASSWORD,
        gitStatus: { ...S().repo.status, auth: S().repo.authMode() },
        repoDir: S().repo.dir,
        ssh: await ctx.ssh.info(),
        rules: S().config
      }
    });
  });
  r.post('/settings/git/test', requireAdmin, async (req, res) => {
    const cur = ctx.settings.section('git');
    const url = req.body?.url || cur.url;
    if (!url) throw new HttpError(400, tr('請填寫倉庫地址'), 'invalid_input');
    const token = req.body?.token && !isMaskedSecret(req.body.token) ? req.body.token : cur.token;
    if (/^\s*-/.test(url)) throw new HttpError(400, tr('倉庫地址格式不正確'), 'invalid_input');
    try {
      res.json({ data: await GitRepo.test({ url, token, username: req.body?.username || cur.username, branch: req.body?.branch || cur.branch, ssh: ctx.ssh }) });
    } catch (err) {
      throw new HttpError(400, tr('無法連接：{error}', { error: err.message }), 'git_error');
    }
  });

  // ---- SSH 部署金鑰：私鑰只存本地 DATA_DIR/ssh/，接口只返回公鑰
  r.get('/settings/git/ssh-key', requireAdmin, async (req, res) => res.json({ data: await ctx.ssh.info() }));
  r.post('/settings/git/ssh-key', requireAdmin, async (req, res) => {
    const privateKey = req.body?.privateKey;
    if (privateKey) await ctx.ssh.import(privateKey);
    else await ctx.ssh.generate();
    res.status(201).json({ data: await ctx.ssh.info() });
  });
  r.delete('/settings/git/ssh-key', requireAdmin, async (req, res) => {
    await ctx.ssh.remove();
    res.json({ data: await ctx.ssh.info() });
  });
  r.delete('/settings/git/known-hosts', requireAdmin, async (req, res) => {
    await ctx.ssh.clearHostKeys();
    res.json({ data: await ctx.ssh.info() });
  });
  r.put('/settings/git', requireAdmin, async (req, res) => {
    if (/^\s*-/.test(req.body?.url || '')) throw new HttpError(400, tr('倉庫地址格式不正確'), 'invalid_input');
    const before = structuredClone(ctx.settings.data.git);
    ctx.settings.update('git', req.body || {});
    try {
      await ctx.reconfigure();
    } catch (err) {
      ctx.settings.data.git = before;
      ctx.settings.save();
      await ctx.reconfigure().catch(() => {});
      throw new HttpError(400, tr('無法使用該倉庫：{error}', { error: err.message }), 'git_error');
    }
    res.json({ data: { git: ctx.settings.publicSection('git'), status: { ...S().repo.status, auth: S().repo.authMode() }, repoDir: S().repo.dir } });
  });
  r.put('/settings/llm', requireAdmin, (req, res) => {
    ctx.settings.update('llm', req.body || {});
    // 換了 Key 或模型：以前的失敗不再代表現在的狀態
    if (ctx.publicAsk) { ctx.publicAsk.engines.clear(); ctx.publicAsk.engineSince = new Date().toISOString(); }
    res.json({ data: ctx.settings.publicSection('llm') });
  });
  r.post('/settings/llm/test', requireAdmin, async (req, res) => {
    const out = await ctx.llm.chat({ messages: [{ role: 'user', content: '只回答 JSON：{"ok": true}' }], json: true, maxTokens: 300 });
    // 只有連上還不夠：模型要真的有輸出（會先思考的模型在長度太緊時會返回空內容）
    if (!out.content.trim()) throw new HttpError(502, tr('連上了 {model}，但它返回了空內容：請換一個模型再試', { model: out.model }), 'llm_empty');
    res.json({ data: { ok: true, model: out.model, reply: out.content.slice(0, 200) } });
  });
  r.put('/settings/server', requireAdmin, (req, res) => {
    ctx.settings.update('server', req.body || {});
    res.json({ data: ctx.settings.publicSection('server') });
  });
  r.put('/password', requireAdmin, (req, res) => {
    ctx.settings.setAdminPassword(req.body?.password);
    res.json({ data: { ok: true } });
  });

  // ---- API 金鑰
  // 每把金鑰帶取值授權的計數（fetchGrantCounts）；清單和狀態見 GET /keys/{id}/fetch-grants
  const keyOf = id => {
    const k = ctx.settings.apiKeyById(id);
    if (!k) throw new HttpError(404, tr('找不到該金鑰'), 'not_found');
    return k;
  };
  const withCounts = k => ({ ...k, fetchGrantCounts: ctx.access.counts(keyOf(k.id)) });
  r.get('/keys', requireAdmin, (req, res) => res.json({ data: ctx.settings.listApiKeys().map(withCounts) }));
  r.post('/keys', requireAdmin, (req, res) => {
    const { name, kind, role, scopes, fetchActionGrants } = req.body || {};
    const change = fetchActionGrants === undefined ? null : ctx.access.plan({ kind, role }, fetchActionGrants, req.principal);
    const key = ctx.settings.createApiKey({ name, kind, role, scopes, fetchGrants: change?.next });
    try { if (change) ctx.access.record(key, change, req.principal); } catch (err) { ctx.settings.deleteApiKey(key.id); throw err; }
    res.status(201).json({ data: withCounts(key) });
  });
  // 取值 Action 的單獨授權（docs/api/fetch-grants.md）：每個 Action 對這把「智能體 + 消費者」金鑰的狀態；發放新金鑰時用不帶金鑰的那個
  r.get('/fetch-grants', requireAdmin, (req, res) => res.json({ data: ctx.access.overview() }));
  r.get('/keys/:id/fetch-grants', requireAdmin, (req, res) => res.json({ data: ctx.access.overview(keyOf(req.params.id)) }));
  // 變更記錄：金鑰刪掉以後照樣查得到
  r.get('/keys/:id/fetch-grants/history', requireAdmin, (req, res) => res.json({ data: ctx.access.history(req.params.id) }));
  // 只改傳入的欄位：{ disabled } 停用 / 啟用；{ scopes: ['assertions:confirm', 'docs:publish', 'actions:register', …] } 是完整的附加權限列表（授予、收回都傳完整列表），{ scopes: [] } 全部收回；{ grant: [], revoke: [] } 只加、只減列出的，其他保留
  // { fetchActionGrants: { grant, revoke, confirmReadOnly, etag } } 是取值 Action 的單獨授權，和 scopes 分開：改 scopes 不會動到它
  r.patch('/keys/:id', requireAdmin, (req, res) => {
    const { disabled, scopes, grant, revoke, fetchActionGrants } = req.body || {};
    if (fetchActionGrants !== undefined) {
      if ([disabled, scopes, grant, revoke].some(x => x !== undefined)) throw new HttpError(400, tr('fetchActionGrants 要單獨提交，不能和其他欄位一起改'), 'invalid_input');
      // 先算好整批再寫（中間沒有等待，不會和另一個請求交錯）；記錄寫不下來就不改
      const target = keyOf(req.params.id);
      const { next, ...changes } = ctx.access.plan(target, fetchActionGrants, req.principal);
      ctx.access.record(target, { next, ...changes }, req.principal);
      const saved = ctx.settings.updateApiKey(target.id, { fetchGrants: next });
      return res.json({ data: { ...withCounts(saved), fetchGrantChanges: changes } });
    }
    if ([disabled, scopes, grant, revoke].every(x => x === undefined)) throw new HttpError(400, tr('請提供 disabled 或 scopes'), 'invalid_input');
    const key = ctx.settings.updateApiKey(req.params.id, { disabled, scopes, grant, revoke });
    if (scopes !== undefined || grant !== undefined || revoke !== undefined) ctx.logger?.log?.(`[knowledge] ${tr('金鑰 {id} 的附加權限：{scopes}', { id: key.id, scopes: key.scopes.join(', ') || '—' })}`);
    res.json({ data: withCounts(key) });
  });
  r.delete('/keys/:id', requireAdmin, (req, res) => {
    const key = keyOf(req.params.id);
    ctx.access.record(key, { dropped: (key.fetchGrants || []).map(g => g.actionId) }, req.principal);
    ctx.settings.deleteApiKey(req.params.id);
    res.json({ data: { ok: true } });
  });

  // ---- 維護
  r.post('/sync', requireAdmin, async (req, res) => res.json({ data: await S().sync() }));
  r.post('/seed', requireAdmin, async (req, res) => res.status(201).json({ data: await seedInventory(ctx, req.principal) }));
  // 用例示例（代碼知識）：單獨載入，不改示例資料的 ID；要先載入示例資料
  r.post('/seed/usecases', requireAdmin, async (req, res) => {
    const data = await seedUsecaseSample(ctx, req.principal);
    res.status(data.created ? 201 : 200).json({ data });
  });
  // 用例嵌套示例：子用例和包含它的父用例；還沒有用例示例時先載入它
  r.post('/seed/usecases/nesting', requireAdmin, async (req, res) => {
    const data = await seedUsecaseNesting(ctx, req.principal);
    res.status(data.created ? 201 : 200).json({ data });
  });
  // 用例場景示例：一筆訂單好幾次請求才走完；還沒有用例示例時先載入它
  r.post('/seed/usecases/scenarios', requireAdmin, async (req, res) => {
    const data = await seedUsecaseScenarios(ctx, req.principal);
    res.status(data.created ? 201 : 200).json({ data });
  });
  r.post('/maintenance/expiry', requireAdmin, async (req, res) => res.json({ data: await ctx.runExpirySweep() }));
  r.post('/maintenance/flush', requireAdmin, async (req, res) => res.json({ data: { commit: await S().flushLazy() } }));

  r.use((req, res, next) => next(new HttpError(404, tr('未知端點 {endpoint}', { endpoint: `${req.method} ${req.originalUrl}` }), 'not_found')));
  return r;
}
