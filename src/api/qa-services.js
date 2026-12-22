// 對外問答的管理 API（docs/design/public-qa.md §10）：掛在 /api/v1/qa-services 下，後台頁面也調用這組接口，
// 兩邊的規則、檢查和審計完全一樣。權限：qa:read（讀、試問）、qa:manage（建、改、上線暫停、訪問方式、撤下、記為缺口）、
// qa:confirm（批准公開）；見 auth.js 的 qaScopesOf。這組接口只在後台的端口上有，對外端口上是 404。
import crypto from 'node:crypto';
import { HttpError, requireQa, requireRole, qaScopesOf } from './auth.js';
import { RuleError } from '../store/validity.js';
import { tr } from '../i18n/index.js';
import {
  getService, createService, updateService, publicService, serviceEtag, changedText, viaText, accessLimits, mergePrompt,
  QA_STATUS, QA_SCOPE_STATES
} from '../store/qa-services.js';
import { buildPublicPrompt, lintPrompt, defaultPromptTexts, CUSTOM_FIELDS } from '../services/public-prompt.js';
import { resolveOpen, searchSections, PUBLIC_PRINCIPAL } from '../services/public-ask.js';
import { PROMPT_LIMITS } from '../store/qa-services.js';

const READ = requireQa('qa:read');
const MANAGE = requireQa('qa:manage');
const CONFIRM = requireQa('qa:confirm');
const REVOKE = requireQa('qa:manage', 'qa:confirm');
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const ok = (res, data, extra = {}, status = 200) => res.status(status).json({ data, ...extra });
const newCode = () => Array.from(crypto.randomBytes(8), b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');

/** 對外鏈接的根地址：PUBLIC_QA_BASE_URL；否則按模式推算（獨立端口：同一主機 + 對外端口；同端口：/qa）。 */
export function publicBase(ctx, req) {
  const pq = ctx.publicQa || {};
  if (pq.baseUrl) return pq.baseUrl.replace(/\/+$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost');
  if (pq.mode === 'path') return `${proto}://${host}/qa`;
  if (pq.port) return `${proto}://${host.replace(/:\d+$/, '')}:${pq.port}`;
  return null;
}

export function qaServiceRoutes(r, ctx) {
  const S = () => ctx.store;
  const scopeOf = svc => ctx.qaScope.compute(svc);
  const urlOf = (req, svc) => {
    const b = publicBase(ctx, req);
    return b ? `${b}/${svc.slug}` : null;
  };
  const commitMsg = (svc, what, req) => `對外問答 ${svc.id}：${what}${viaText(req.principal, req.authVia)}`;
  const view = (req, svc) => {
    const access = ctx.settings.qaAccessOf(svc.id);
    return { ...publicService(svc), etag: serviceEtag(svc), url: urlOf(req, svc), access: { ...svc.access, codeSet: !!access, codeUpdatedAt: access?.updatedAt || null } };
  };

  /** 上線前檢查（設計 §9.2）：必須項不通過不能上線；建議項只提示。 */
  const launchCheck = async svc => {
    const r = scopeOf(svc);
    const problems = [];
    const hints = [];
    if (!r.counts.inUse) problems.push({ code: 'empty_scope', message: tr('開放範圍裡沒有使用中的內容') });
    const errored = r.items.filter(i => !i.excluded && i.errors);
    if (errored.length) problems.push({ code: 'lint_error', message: tr('{n} 項有對外體檢錯誤（P1、P2）', { n: errored.length }), ids: errored.map(i => i.id) });
    if (!svc.page.contact) problems.push({ code: 'contact_missing', message: tr('還沒有填聯繫方式') });
    if (!ctx.publicQa?.enabled) problems.push({ code: 'port_disabled', message: tr('對外端口沒有啟用：伺服器要設定環境變數 PUBLIC_QA_PORT（或 PUBLIC_QA_MODE=path）') });
    if (svc.access.mode === 'code' && !ctx.settings.qaAccessOf(svc.id)) problems.push({ code: 'code_missing', message: tr('訪問方式是訪問碼，但還沒有設定訪問碼') });
    const trial = await ctx.qaRecords.trialInfo(svc.id);
    if (!trial.count) problems.push({ code: 'not_tried', message: tr('還沒有試問過') });
    if (!ctx.llm.enabled) hints.push({ code: 'llm_missing', message: tr('建議配置模型：沒有模型時用規則模板，答案生硬，也不支持追問') });
    const pl = lintPrompt(S(), svc).filter(x => x.level === 'error');
    if (pl.length) problems.push({ code: 'prompt_lint', message: tr('提示詞有 {n} 項體檢錯誤（T1）', { n: pl.length }) });
    const unanswerable = svc.page.suggestions.filter(q => {
      const res = resolveOpen(S(), r, q);
      return !res.canonical.length && !res.ambiguous.length && !searchSections(S(), r, q, []).length;
    });
    if (unanswerable.length) hints.push({ code: 'suggestion_unanswerable', message: tr('這些建議問題在開放範圍裡找不到材料：{list}', { list: unanswerable.join(tr('、')) }) });
    return { ok: !problems.length, problems, hints, trial };
  };

  const listRow = async (req, svc) => {
    const r = scopeOf(svc);
    const stats = await ctx.qaRecords.stats(svc.id, { days: 7 });
    return {
      id: svc.id, name: svc.name, slug: svc.slug, status: svc.status, url: urlOf(req, svc), accessMode: svc.access.mode,
      today: stats.today.asks, week: stats.totals.asks, answerRate: stats.totals.answerRate, helpfulRate: stats.totals.helpfulRate, lastAt: stats.lastAt,
      inUse: r.counts.inUse, pending: r.counts.pending, errors: r.counts.errors, updatedAt: svc.updatedAt
    };
  };

  // ---- 文檔頁、主體頁的標記：哪些服務在用、待確認（作者要知道內容會公開）
  r.get('/qa-services/membership', requireRole('contributor'), (req, res) => {
    const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 200);
    const out = Object.fromEntries(ids.map(id => [id, []]));
    for (const svc of S().qaServices.values()) {
      const r = scopeOf(svc);
      for (const id of ids) {
        const item = r.byId.get(id);
        if (!item || item.state === '不會用到') continue;
        out[id].push({ id: svc.id, name: svc.name, status: svc.status, state: item.state, excludedSections: item.kind === 'doc' ? item.view.sections.filter(s => !s.used && s.reason !== '空章節').map(s => s.heading) : [] });
      }
    }
    ok(res, out);
  });

  // ---- 權限一覽：調用者在對外問答上能做什麼（後台按它顯示按鈕）
  r.get('/qa-services/me', READ, (req, res) => ok(res, { scopes: qaScopesOf(req.principal), isAdmin: !!req.principal.isAdmin, publicQa: { enabled: !!ctx.publicQa?.enabled, mode: ctx.publicQa?.mode || null, base: publicBase(ctx, req) }, llm: ctx.llm.enabled }));

  r.get('/qa-services', READ, async (req, res) => {
    const rows = [];
    for (const svc of [...S().qaServices.values()].sort((a, b) => a.id.localeCompare(b.id))) rows.push(await listRow(req, svc));
    ok(res, rows, { publicQa: { enabled: !!ctx.publicQa?.enabled, mode: ctx.publicQa?.mode || null, base: publicBase(ctx, req) } });
  });

  r.post('/qa-services', MANAGE, async (req, res) => {
    const out = await S().tx(req.principal, svc => commitMsg(svc, `新建「${svc.name}」（鏈接 ${svc.slug}）`, req), t => createService(S(), t, req.body || {}, req.principal));
    const svc = out.result;
    if (svc.access.mode === 'code' && req.body?.access?.code) ctx.settings.setQaAccessCode(svc.id, String(req.body.access.code));
    res.status(201).json({ data: view(req, svc), commit: out.commit, warnings: out.warnings });
  });

  r.get('/qa-services/:id', READ, (req, res) => ok(res, view(req, getService(S(), req.params.id))));

  r.patch('/qa-services/:id', MANAGE, async (req, res) => {
    const body = { ...(req.body || {}) };
    const { etag, confirmSlug } = body;
    delete body.etag;
    delete body.confirmSlug;
    if (body.status !== undefined) throw new HttpError(400, tr('狀態請用 POST /qa-services/{id}/status 修改'), 'use_status_endpoint');
    if (body.prompt !== undefined) {
      const svc = getService(S(), req.params.id);
      const draft = mergePrompt(svc.prompt, body.prompt);
      const errors = lintPrompt(S(), svc, draft).filter(x => x.level === 'error');
      if (errors.length) throw Object.assign(new RuleError(tr('提示詞有體檢錯誤（T1），不能保存'), 422, 'prompt_lint'), { problems: errors });
    }
    const out = await S().tx(req.principal, x => commitMsg(x.svc, x.changed.length ? `修改${changedText(x.changed)}` : '沒有變化', req), t => updateService(S(), t, req.params.id, body, req.principal, { etag, confirmSlug: confirmSlug === true }));
    ok(res, view(req, out.result.svc), { changed: out.result.changed, commit: out.commit, warnings: out.warnings });
  });

  r.post('/qa-services/:id/status', MANAGE, async (req, res) => {
    const svc = getService(S(), req.params.id);
    const status = req.body?.status;
    if (!QA_STATUS.includes(status)) throw new HttpError(400, tr('{field} 只能是 {values}，至少一種', { field: 'status', values: QA_STATUS.join(' / ') }), 'invalid_input');
    const check = status === '上線' ? await launchCheck(svc) : { ok: true, problems: [], hints: [] };
    if (req.body?.dryRun) return ok(res, { dryRun: true, status, from: svc.status, ...check });
    if (!check.ok) throw Object.assign(new RuleError(tr('還不能上線：{list}', { list: check.problems.map(p => p.message).join(tr('；')) }), 422, 'launch_check_failed'), { problems: check.problems });
    if (status === svc.status) return ok(res, { ...view(req, svc), hints: check.hints });
    // 提交訊息在寫入之後才生成，那時 svc 已經是新狀態：先記下原來的
    const msg = commitMsg(svc, `狀態 ${svc.status} → ${status}`, req);
    const out = await S().tx(req.principal, () => msg, t => {
      const cur = getService(S(), svc.id);
      cur.status = status;
      if (status === '上線') cur.everLive = true;
      cur.updatedAt = new Date().toISOString();
      t.touch('qaService', cur.id);
      return cur;
    });
    ok(res, { ...view(req, out.result), hints: check.hints }, { commit: out.commit });
  });

  r.put('/qa-services/:id/access', MANAGE, async (req, res) => {
    const svc = getService(S(), req.params.id);
    const b = req.body || {};
    if (b.mode !== undefined && !['public', 'code'].includes(b.mode)) throw new HttpError(400, tr('{field} 只能是 {values}，至少一種', { field: 'mode', values: 'public / code' }), 'invalid_input');
    const limits = accessLimits(b);
    const mode = b.mode ?? svc.access.mode;
    let code = null;
    if (b.code !== undefined && b.code !== null) {
      code = String(b.code).trim();
      if (code.length < 4 || code.length > 32 || /\s/.test(code)) throw new HttpError(400, tr('訪問碼要 4～32 個字元，不能有空白'), 'invalid_input');
    } else if (mode === 'code' && (b.regenerate === true || !ctx.settings.qaAccessOf(svc.id))) code = newCode();
    const msg = commitMsg(svc, [b.mode && b.mode !== svc.access.mode ? `訪問方式改為${mode === 'code' ? '訪問碼' : '公開'}` : null, code ? '重設訪問碼' : null, Object.keys(limits).length ? '修改限流' : null].filter(Boolean).join('、') || '訪問設定', req);
    const out = await S().tx(req.principal, () => msg, t => {
      const cur = getService(S(), svc.id);
      cur.access = { ...cur.access, ...limits, mode, ...(code ? { codeSetAt: new Date().toISOString() } : {}) };
      cur.updatedAt = new Date().toISOString();
      t.touch('qaService', cur.id);
      return cur;
    });
    if (code) ctx.settings.setQaAccessCode(svc.id, code);
    ok(res, { ...view(req, out.result), ...(code ? { code } : {}) }, { commit: out.commit });
  });

  r.delete('/qa-services/:id', MANAGE, async (req, res) => {
    const svc = getService(S(), req.params.id);
    if (svc.everLive) throw new RuleError(tr('{id} 上線過，不能刪除，只能暫停', { id: svc.id }), 409, 'ever_live');
    const out = await S().tx(req.principal, () => commitMsg(svc, `刪除草稿「${svc.name}」`, req), t => {
      S().qaServices.delete(svc.id);
      t.remove('qaService', svc.id);
      return { id: svc.id, deleted: true };
    });
    ctx.settings.setQaAccessCode(svc.id, null);
    await ctx.qaRecords.remove(svc.id);
    ok(res, out.result, { commit: out.commit });
  });

  // ---- 開放範圍
  r.get('/qa-services/:id/scope', READ, (req, res) => {
    const svc = getService(S(), req.params.id);
    const r = scopeOf(svc);
    const states = req.query.state ? String(req.query.state).split(',') : null;
    if (states?.some(s => !QA_SCOPE_STATES.includes(s))) throw new HttpError(400, tr('{field} 只能是 {values}，至少一種', { field: 'state', values: QA_SCOPE_STATES.join(' / ') }), 'invalid_input');
    const kind = req.query.kind ? String(req.query.kind) : null;
    const since = req.query.since ? String(req.query.since) : null;
    const rows = r.items.map(i => ctx.qaScope.itemRow(i)).filter(i => (!states || states.includes(i.state)) && (!kind || i.kind === kind) && (!since || (i.changedAt && i.changedAt > since)));
    rows.sort((a, b) => QA_SCOPE_STATES.indexOf(a.state) - QA_SCOPE_STATES.indexOf(b.state) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
    ok(res, { counts: r.counts, items: rows, confirmNew: svc.scope.confirmNew, humanConfirmOnly: svc.scope.humanConfirmOnly, at: new Date().toISOString() });
  });

  r.get('/qa-services/:id/scope/:itemId', READ, (req, res) => {
    const svc = getService(S(), req.params.id);
    const item = scopeOf(svc).byId.get(req.params.itemId);
    if (!item) throw new HttpError(404, tr('{id} 不在這個服務的開放範圍裡', { id: req.params.itemId }), 'not_in_scope');
    ok(res, ctx.qaScope.itemView(item));
  });

  r.post('/qa-services/:id/scope/confirm', CONFIRM, async (req, res) => {
    const svc = getService(S(), req.params.id);
    const items = Array.isArray(req.body?.items) ? req.body.items : null;
    if (!items?.length) throw new HttpError(400, tr('{field} 必填', { field: 'items' }), 'invalid_input');
    if (items.length > 200) throw new HttpError(400, tr('單批最多 {n} 條', { n: 200 }), 'invalid_input');
    const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 500) : null;
    const { results, method } = ctx.qaScope.checkConfirm(svc, items, req.principal);
    if (req.body.dryRun) return ok(res, { dryRun: true, method, ok: results.every(x => x.ok), results });
    const failed = results.filter(x => !x.ok);
    if (failed.length) throw Object.assign(new RuleError(failed[0].message, failed[0].status, failed[0].code), { problems: failed });
    const label = results.map(x => `${x.id}《${x.label}》`).join('、');
    const out = await S().tx(req.principal, () => commitMsg(svc, `批准公開 ${label}${method === 'delegated' ? `（授權確認，qa:confirm）` : ''}`, req), t => {
      const cur = getService(S(), svc.id);
      // 事務內重新核對（讀取後又有人改了）
      const again = ctx.qaScope.checkConfirm(cur, items, req.principal).results.filter(x => !x.ok);
      if (again.length) throw Object.assign(new RuleError(again[0].message, again[0].status, again[0].code), { problems: again });
      ctx.qaScope.applyConfirm(cur, results, req.principal, { method, note });
      cur.updatedAt = new Date().toISOString();
      t.touch('qaService', cur.id);
      return { confirmed: results.map(x => x.id), method };
    });
    ok(res, out.result, { commit: out.commit });
  });

  r.post('/qa-services/:id/scope/revoke', REVOKE, async (req, res) => {
    const svc = getService(S(), req.params.id);
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(String))] : [];
    if (!ids.length) throw new HttpError(400, tr('{field} 必填', { field: 'ids' }), 'invalid_input');
    const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 500) : null;
    const out = await S().tx(req.principal, () => commitMsg(svc, `撤下 ${ids.join('、')}`, req), t => {
      const cur = getService(S(), svc.id);
      ctx.qaScope.applyRevoke(cur, ids, req.principal, note);
      cur.updatedAt = new Date().toISOString();
      t.touch('qaService', cur.id);
      return { revoked: ids };
    });
    ok(res, out.result, { commit: out.commit });
  });

  // ---- 提示詞
  const promptView = (svc, draft = null) => {
    const effective = buildPublicPrompt(svc, draft || svc.prompt);
    return {
      language: effective.language,
      defaults: defaultPromptTexts(effective.language),
      custom: draft || svc.prompt,
      effective: { system: effective.system, sections: effective.sections, rewrite: effective.rewrite, retry: effective.retry, phrases: effective.phrases, version: effective.version, model: effective.model || ctx.llm.model },
      lint: lintPrompt(S(), svc, draft || svc.prompt),
      limits: PROMPT_LIMITS,
      fields: CUSTOM_FIELDS
    };
  };
  r.get('/qa-services/:id/prompt', READ, (req, res) => ok(res, promptView(getService(S(), req.params.id))));
  r.post('/qa-services/:id/prompt/preview', READ, (req, res) => {
    const svc = getService(S(), req.params.id);
    const draft = mergePrompt(svc.prompt, req.body?.prompt || {});
    ok(res, promptView(svc, draft));
  });

  // ---- 試問：不計入統計、不記缺口；可以用草稿定制，compare 時同一個問題兩版各答一次
  r.post('/qa-services/:id/trial', READ, async (req, res) => {
    const svc = getService(S(), req.params.id);
    const b = req.body || {};
    const questions = Array.isArray(b.questions) ? b.questions.map(String).filter(q => q.trim()) : b.question ? [String(b.question)] : [];
    if (!questions.length) throw new HttpError(400, tr('{field} 必填', { field: 'question' }), 'invalid_input');
    if (questions.length > 20) throw new HttpError(400, tr('單批最多 {n} 條', { n: 20 }), 'invalid_input');
    const draft = b.prompt ? mergePrompt(svc.prompt, b.prompt) : null;
    const compare = !!(b.compare && draft);
    ctx.publicAsk.limiter.trial(svc.id, questions.length * (compare ? 2 : 1));
    const results = [];
    for (const q of questions) {
      const input = { question: q, lang: b.lang, session: b.session, choice: b.choice };
      const current = await ctx.publicAsk.ask(svc, input, { trial: true, prompt: compare ? null : draft });
      const entry = { question: q, current: { public: current.public, internal: current.internal } };
      if (compare) {
        const next = await ctx.publicAsk.ask(svc, { ...input, session: undefined }, { trial: true, prompt: draft });
        entry.draft = { public: next.public, internal: next.internal };
      }
      results.push(entry);
    }
    await ctx.qaRecords.markTrial(svc.id, questions.length);
    ok(res, { results, compare });
  });

  // ---- 統計、對話記錄
  r.get('/qa-services/:id/stats', READ, async (req, res) => {
    const svc = getService(S(), req.params.id);
    ok(res, await ctx.qaRecords.stats(svc.id, { days: req.query.days }));
  });
  r.get('/qa-services/:id/records', READ, async (req, res) => {
    const svc = getService(S(), req.params.id);
    const q = req.query;
    const out = await ctx.qaRecords.list(svc.id, { result: q.result, feedback: q.feedback, q: q.q, from: q.from, to: q.to, session: q.session, offset: q.offset, limit: q.limit });
    ok(res, out.rows, { page: { total: out.total, offset: out.offset, limit: out.limit } });
  });
  r.get('/qa-services/:id/records/:recordId', READ, async (req, res) => {
    const svc = getService(S(), req.params.id);
    const rec = await ctx.qaRecords.get(svc.id, req.params.recordId);
    if (!rec) throw new HttpError(404, tr('找不到對話記錄 {id}', { id: req.params.recordId }), 'not_found');
    const turns = rec.session ? (await ctx.qaRecords.list(svc.id, { session: rec.session, limit: 50 })).rows.reverse() : [rec];
    ok(res, { ...rec, turns: turns.map(t => ({ id: t.id, at: t.at, question: t.question, answer: t.answer, result: t.result, sources: t.sources })) });
  });
  r.post('/qa-services/:id/records/:recordId/gap', MANAGE, async (req, res) => {
    const svc = getService(S(), req.params.id);
    const rec = await ctx.qaRecords.get(svc.id, req.params.recordId);
    if (!rec) throw new HttpError(404, tr('找不到對話記錄 {id}', { id: req.params.recordId }), 'not_found');
    if (rec.gapId && S().gaps.get(rec.gapId)?.status === 'open') return ok(res, { gapId: rec.gapId, existing: true });
    const g = S().recordGap({ question: rec.rewritten || rec.question, subjectIds: rec.resolution?.subjects || [], principal: PUBLIC_PRINCIPAL, reason: '對外問答：後台記為缺口', source: '對外', serviceId: svc.id });
    if (!g) throw new HttpError(400, tr('這個問題沒有內容，不能記為缺口'), 'invalid_input');
    await ctx.qaRecords.patch(svc.id, rec.id, { gapId: g.id });
    await S().flushLazy('記錄知識缺口（對外問答）').catch(() => {});
    ok(res, { gapId: g.id });
  });

  // ---- 上線前檢查（後台按「上線」時先列出；也可以用 POST /status 的 dryRun）
  r.get('/qa-services/:id/launch-check', READ, async (req, res) => ok(res, await launchCheck(getService(S(), req.params.id))));
}
