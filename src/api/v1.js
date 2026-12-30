// /api/v1：生產型 API（三方智能體生產與管理知識）+ 消費型 API（獲取結構化知識與自然語言答案）。
import path from 'node:path';
import express from 'express';
import { requireRole, requireAdmin, requireConfirm, requireActionRegister, requireWriteAccess, HttpError, ROLE_ORDER } from './auth.js';
import { buildPrompt, buildSchema } from '../services/prompt.js';
import { buildOpenApi } from './openapi.js';
import { VERSION } from '../version.js';
import { RuleError } from '../store/validity.js';
import { kindOfId, CONFIRM_SCOPES, confirmScopesOf, SCOPE_REGISTER_ACTIONS, canDelegateRegister, WRITE_KIND, canPublishWrite, canExecuteWrite } from '../store/model.js';
import { tr } from '../i18n/index.js';
import { RpaClient, RpaError, conformance, draftAction, draftFetchAction } from '../services/rpa.js';
import { reviewState, reviewPlan, adoptedAction, actionDrift, REVIEWABLE } from '../services/rpa-review.js';
import { executionView, calledBy } from '../services/executions.js';
import { writeView } from '../services/writes.js';
import { writeContractProblems } from '../store/write-action.js';
import { convertPlan } from '../services/fetch-convert.js';
import { parseLocator, renderSceneInputs, sealSceneInputs, renderValue } from '../store/rpa.js';
import { holdsNative, sealInputs } from '../store/input-contract.js';
import { docRoutes } from './docs.js';
import { fileRoutes } from './files.js';
import { usecaseRoutes, resolveCode } from './usecases.js';
import { qaServiceRoutes } from './qa-services.js';
import {
  planSubjectBatch, applySubjectBatch, planSubjectUndo, subjectsCsv, confirmableItems, confirmItemsMessage,
  planSubjectImport, applySubjectImport, planRelationBatch, renewInput, renewPlan, applyRenew, renewMessage
} from '../store/subject-query.js';
import { sourceOf } from '../store/validity.js';

const consumer = requireRole('consumer');
const contributor = requireRole('contributor');
const owner = requireRole('owner');
// 註冊 Action：負責人，或疊加了 actions:register 的智能體金鑰（必須附審閱版本，見 store.planAction）
const registrar = requireActionRegister;

const list = v => (v === undefined || v === '' ? undefined : String(v).split(',').map(s => s.trim()).filter(Boolean));

function ok(res, data, extra = {}, status = 200) {
  res.status(status).json({ data, ...extra });
}

function txOut(res, out, status = 200) {
  res.status(status).json({ data: out.result, commit: out.commit, warnings: out.warnings });
}

export function baseUrlOf(ctx, req) {
  const configured = ctx.settings.value('server.publicBaseUrl');
  if (configured) return configured.replace(/\/+$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}

/** 批量提交中的 "$ref:名字" 替換。 */
function resolveRefs(value, refs, index) {
  if (typeof value === 'string' && value.startsWith('$ref:')) {
    const name = value.slice(5);
    if (!refs.has(name)) throw new RuleError(tr('第 {index} 條引用了未定義的 ref「{name}」（ref 必須在前面的條目中定義）', { index, name }), 400, 'unknown_ref');
    return refs.get(name);
  }
  if (Array.isArray(value)) return value.map(v => resolveRefs(v, refs, index));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveRefs(v, refs, index)]));
  return value;
}

/** RPA 的錯誤轉成知識庫的 HTTP 錯誤：找不到照舊 404，其餘一律 502（上游問題），錯誤碼帶 rpa_ 前綴。 */
async function rpaCall(fn) {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof RpaError)) throw err;
    const code = err.code?.startsWith('rpa_') ? err.code : `rpa_${err.code}`;
    throw new HttpError(err.status === 404 ? 404 : 502, tr('RPA：{message}', { message: err.message }), code);
  }
}

export function v1Router(ctx) {
  const r = express.Router();
  const S = () => ctx.store;
  const rpaPipeline = id => {
    const p = S().pipelines.get(id);
    if (!p) throw new HttpError(404, tr('找不到管道 {id}', { id }), 'not_found');
    if (p.type !== 'rpa') throw new HttpError(400, tr('管道 {id} 不是 RPA 管道', { id }), 'not_rpa_pipeline');
    return p;
  };
  const rpaAction = id => {
    const a = S().actions.get(id);
    if (!a) throw new HttpError(404, tr('找不到 Action {id}', { id }), 'not_found');
    const p = S().pipelines.get(a.pipelineId);
    if (p?.type !== 'rpa') throw new HttpError(400, tr('Action {id} 不是 RPA Action', { id }), 'not_rpa_action');
    return { action: a, pipeline: p };
  };
  const clientOf = p => new RpaClient(p, { env: ctx.env, fetchImpl: ctx.fetch });
  const listOf = (data, key) => (Array.isArray(data) ? data : Array.isArray(data?.[key]) ? data[key] : []);
  /** 取值最多等幾秒（0–60，預設 20）：RPA 沒在這段時間內結束時返回 202。 */
  const waitOf = v => (v === undefined || v === null || v === '' ? 20 : Math.max(0, Math.min(60, Number(v) || 0)));

  // ------------------------------------------------------------ 公開：教程、Schema、OpenAPI
  r.get('/prompt', (req, res) => {
    const role = ['consumer', 'tracer', 'qa'].includes(req.query.role) ? req.query.role : 'producer';
    const markdown = buildPrompt({ store: S(), baseUrl: baseUrlOf(ctx, req), role });
    if (req.query.format === 'json') return ok(res, { role, format: 'markdown', prompt: markdown, version: '0.1' });
    res.type('text/markdown; charset=utf-8').send(markdown);
  });
  r.get('/prompt/:role', (req, res) => {
    if (!['producer', 'consumer', 'tracer', 'qa'].includes(req.params.role)) throw new HttpError(404, tr('{field} 必須為 {values}', { field: 'role', values: 'producer / consumer / tracer / qa' }), 'not_found');
    const markdown = buildPrompt({ store: S(), baseUrl: baseUrlOf(ctx, req), role: req.params.role });
    if (req.query.format === 'json') return ok(res, { role: req.params.role, format: 'markdown', prompt: markdown, version: '0.1' });
    res.type('text/markdown; charset=utf-8').send(markdown);
  });
  r.get('/schema', (req, res) => ok(res, buildSchema(S())));
  r.get('/openapi.json', (req, res) => res.json(buildOpenApi(baseUrlOf(ctx, req))));
  r.get('/status', (req, res) => ok(res, { ok: true, version: VERSION, llm: ctx.llm.enabled ? { provider: 'openrouter', model: ctx.llm.model } : null, git: req.principal ? { remote: S().repo.status.remote, branch: S().repo.status.branch } : undefined }));

  // ------------------------------------------------------------ 消費：讀取
  r.get('/resolve', consumer, (req, res) => {
    const text = String(req.query.text || '');
    if (!text) throw new HttpError(400, tr('{field} 必填', { field: 'text' }), 'invalid_input');
    const out = S().resolveTerms(text);
    // 代碼標識符：升格的代碼符號、已登記的表字段（例如 available_qty → 可售庫存）
    ok(res, { ...out, canonical: out.canonical.map(id => S().subjectSummary(S().subjects.get(id))), code: resolveCode(S(), text) });
  });
  // 主體工作台：多值篩選（逗號分隔，! 開頭為排除）、狀態、視圖、排序、分頁；回應帶 page.total（不再靜默截斷）
  const meOf = req => (req.principal ? { id: req.principal.id, name: ctx.prefs.ownerName(req.principal) } : null);
  r.get('/subjects', consumer, (req, res) => {
    const out = S().querySubjects(req.query, { me: meOf(req) });
    ok(res, out.rows, { page: { total: out.total, offset: out.offset, limit: out.limit } });
  });
  r.get('/subjects/facets', consumer, (req, res) => ok(res, S().subjectFacets(req.query, { me: meOf(req) })));
  r.get('/subjects/export', consumer, (req, res) => {
    if ((req.query.format || 'csv') !== 'csv') throw new HttpError(400, tr('{field} 必須為 {values}', { field: 'format', values: 'csv' }), 'invalid_input');
    const { format, limit, offset, ...query } = req.query;
    const rows = S().querySubjects(query, { me: meOf(req), all: true }).rows;
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="subjects-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(subjectsCsv(rows, list(req.query.columns)));
  });
  r.get('/subjects/similar', consumer, (req, res) => {
    const name = String(req.query.name || '').trim();
    if (!name) throw new HttpError(400, tr('{field} 必填', { field: 'name' }), 'invalid_input');
    ok(res, S().similarSubjects(name, { limit: Math.min(20, Number(req.query.limit) || 8) }));
  });
  // 批量整理：負責人、指定負責人、重要性、出錯代價、有效期、標籤；或用 items 逐個指定重要性。dryRun 只返回計畫；提交後記下撤銷記錄
  r.post('/subjects/batch', contributor, async (req, res) => {
    const body = req.body || {};
    const opts = { me: meOf(req) };
    const preview = planSubjectBatch(S(), body, req.principal, opts);
    if (body.dryRun) return ok(res, { updated: preview.updated, skipped: preview.skipped, message: preview.message });
    const out = await S().tx(req.principal, x => x.message, t => {
      const plan = planSubjectBatch(S(), body, req.principal, opts);
      return { ...applySubjectBatch(S(), t, plan, req.principal), message: plan.message };
    });
    if (out.commit && out.result.updated.length) {
      ctx.batches.save({ commit: out.commit, message: out.result.message, at: new Date().toISOString(), by: sourceOf(req.principal), items: out.result.updated });
    }
    res.json({ data: out.result, commit: out.commit, undoable: !!out.commit, warnings: out.warnings });
  });
  r.post('/subjects/batch/undo', contributor, async (req, res) => {
    const commit = String(req.body?.commit || '').trim();
    const record = ctx.batches.get(commit);
    if (!record) throw new HttpError(404, tr('找不到提交 {commit} 的批量記錄：只有批量整理（負責人、標籤、重要性、出錯代價、有效期）可以撤銷', { commit: commit || '—' }), 'not_found');
    if (record.undoneBy) throw new HttpError(409, tr('提交 {commit} 已撤銷（{undo}）', { commit: record.commit, undo: record.undoneBy.commit }), 'already_undone');
    planSubjectUndo(S(), record, req.principal);
    const out = await S().tx(req.principal, x => x.message, t => {
      const plan = planSubjectUndo(S(), record, req.principal);
      return { ...applySubjectBatch(S(), t, plan, req.principal), message: plan.message };
    });
    if (out.commit) ctx.batches.save({ ...record, undoneBy: { commit: out.commit, at: new Date().toISOString(), by: sourceOf(req.principal) } });
    txOut(res, out);
  });
  // 批量導入：貼上表格或 CSV 解析後的行；dryRun 返回每行的查重與校驗結果，提交時一次提交
  r.post('/subjects/import', contributor, async (req, res) => {
    const rows = req.body?.rows;
    const plan = planSubjectImport(S(), rows, req.principal);
    if (req.body?.dryRun) return ok(res, { rows: plan });
    if (!plan.some(x => x.status === 'create')) throw new HttpError(400, tr('沒有可以新增的行'), 'nothing_to_import');
    const out = await S().tx(req.principal, x => `[批量] 導入主體 ${x.created.length} 個（別名 ${x.created.reduce((n, c) => n + c.aliases.length, 0)} 個）`, t => {
      const fresh = planSubjectImport(S(), rows, req.principal);
      return { rows: fresh, created: applySubjectImport(S(), t, fresh, req.principal) };
    });
    txOut(res, out, 201);
  });
  r.get('/subjects/:id', consumer, (req, res) => ok(res, S().card(req.params.id, { includeHistory: req.query.history === '1', indirect: req.query.indirect === '1' })));
  r.get('/subjects/:id/context', consumer, (req, res) => {
    const card = S().card(req.params.id, { indirect: req.query.indirect === '1' });
    const neighborIds = new Set();
    for (const rel of [...(card.relations?.outgoing || []), ...(card.relations?.incoming || [])]) for (const s of [rel.from, rel.to]) if (s && s.id !== req.params.id) neighborIds.add(s.id);
    const neighbors = [...neighborIds].map(id => {
      const s = S().subjects.get(id);
      return { ...S().subjectSummary(s), definition: s.definition, l0Assertions: s.assertions.filter(a => a.validity.level === 'L0').map(a => ({ id: a.id, type: a.type, content: a.content })) };
    });
    ok(res, { ...card, neighbors });
  });
  r.get('/subjects/:id/history', consumer, async (req, res) => {
    S().getSubject(req.params.id);
    ok(res, await S().repo.log({ limit: 50, file: path.join(S().subdir, 'subjects', `${req.params.id}.yaml`) }));
  });
  r.get('/objects', consumer, (req, res) => ok(res, S().listObjects({ category: req.query.category, status: req.query.status, q: req.query.q })));
  r.get('/objects/:id', consumer, (req, res) => {
    const o = S().getObject(req.params.id);
    ok(res, { ...o, boundSubjects: S().bindingsOfObject(o.id).map(({ subject, binding }) => ({ ...S().subjectSummary(subject), bindingId: binding.id, bindingLevel: binding.validity.level })), actions: (o.actionIds || []).map(id => S().actions.get(id)).filter(Boolean), managedBy: S().docs.managedInfo(o), documents: S().docs.documentsForObject(o.id) });
  });
  r.get('/assertions', consumer, (req, res) => ok(res, S().listAssertions({ level: req.query.level, type: req.query.type, subjectId: req.query.subjectId, q: req.query.q, pending: req.query.pending === '1' })));
  r.get('/relations', consumer, (req, res) => ok(res, S().listRelations({ type: req.query.type, level: req.query.level, subjectId: req.query.subjectId })));
  r.get('/items/:id', consumer, (req, res) => {
    const ref = S().getItem(req.params.id);
    ok(res, { kind: ref.kind, subject: S().subjectSummary(ref.subject), ...(ref.kind === 'relation' ? S().relationView(ref.item) : ref.item), reviewVersion: S().reviewVersion(ref.item) });
  });
  r.get('/graph', consumer, (req, res) => ok(res, S().graph({
    domain: req.query.domain, types: list(req.query.types), relationTypes: list(req.query.relationTypes), levels: list(req.query.levels),
    focus: req.query.focus, depth: Math.min(4, Number(req.query.depth) || 2), includeAliases: req.query.aliases !== '0', includeE1: req.query.e1 === '1'
  })));
  r.get('/actions', consumer, (req, res) => ok(res, [...S().actions.values()]));
  r.get('/pipelines', consumer, (req, res) => ok(res, [...S().pipelines.values()]));

  // ------------------------------------------------------------ 消費：問答、取值、反饋
  r.post('/ask', consumer, async (req, res) => {
    const out = await ctx.ask.ask(req.body || {}, req.principal);
    ok(res, out);
  });
  // 讀取值進行中的問答（只限提問的金鑰；管理員看全部）
  r.get('/asks/:id', consumer, async (req, res) => ok(res, await ctx.ask.poll(req.params.id, req.principal)));
  // 調用者能用的取值 Action（不含 SQL 和場景細節）
  r.get('/actions/catalog', consumer, async (req, res) => ok(res, await ctx.fetcher.catalog(req.principal)));
  // 取值：完成時 200 + 結果；RPA 在 wait 秒內沒結束時 202 + 執行記錄地址；取值失敗 502 action_failed（不給數字）
  r.post('/actions/:id/invoke', consumer, async (req, res) => {
    const body = req.body || {};
    const out = await ctx.fetcher.invoke(req.params.id, { inputs: body.inputs && typeof body.inputs === 'object' ? body.inputs : {}, objectId: body.objectId || null, wait: waitOf(body.wait) }, req.principal);
    if (!out.done) return ok(res, { executionId: out.view.executionId, state: out.view.state, stateName: out.view.stateName, deduped: !!out.deduped, statusUrl: `/api/v1/action-executions/${out.view.executionId}`, realtime: out.view }, {}, 202);
    if (out.view.error) throw new HttpError(502, out.view.error, 'action_failed', { realtime: out.view });
    ok(res, { ...out.view, note: tr('實時取值，未使用任何存儲值') });
  });
  r.post('/feedback', consumer, async (req, res) => {
    const out = await S().tx(req.principal, o => `[反饋] ${o.id} → ${o.targetId}`, t => S().submitFeedback(t, req.body || {}, req.principal));
    txOut(res, out, 201);
  });

  // ------------------------------------------------------------ 生產：主體、客體、綁定、斷言、關係
  r.post('/subjects', contributor, async (req, res) => {
    const out = await S().tx(req.principal, s => `[生產] 新增主體 ${s.id} ${s.name}（${s.type}）`, t => S().createSubject(t, req.body || {}, req.principal));
    txOut(res, out, 201);
  });
  r.patch('/subjects/:id', contributor, async (req, res) => {
    const out = await S().tx(req.principal, `[生產] 修改主體 ${req.params.id}`, t => S().updateSubject(t, req.params.id, req.body || {}, req.principal));
    txOut(res, out);
  });
  r.delete('/subjects/:id', requireAdmin, async (req, res) => {
    const out = await S().tx(req.principal, `[管理] 刪除主體 ${req.params.id}`, t => S().deleteSubject(t, req.params.id, req.principal));
    txOut(res, out);
  });
  r.post('/objects', contributor, async (req, res) => {
    const out = await S().tx(req.principal, o => `[生產] 登記客體 ${o.id} ${o.name}`, t => S().createObject(t, req.body || {}, req.principal));
    txOut(res, out, 201);
  });
  r.patch('/objects/:id', contributor, async (req, res) => {
    const out = await S().tx(req.principal, `[生產] 修改客體 ${req.params.id}${req.body?.status === '下線' ? '（下線）' : ''}`, t => S().updateObject(t, req.params.id, req.body || {}, req.principal));
    txOut(res, out);
  });
  r.delete('/objects/:id', requireAdmin, async (req, res) => {
    const out = await S().tx(req.principal, `[管理] 刪除客體 ${req.params.id}`, t => S().deleteObject(t, req.params.id, req.principal));
    txOut(res, out);
  });
  r.post('/subjects/:id/bindings', contributor, async (req, res) => {
    const out = await S().tx(req.principal, b => `[生產] 綁定 ${b.id}：${req.params.id} ← ${b.objectId}（${b.validity.level}）`, t => S().createBinding(t, req.params.id, req.body || {}, req.principal));
    txOut(res, out, 201);
  });
  r.post('/subjects/:id/assertions', contributor, async (req, res) => {
    const out = await S().tx(req.principal, a => `[生產] 新增斷言 ${a.id} → ${req.params.id}（${a.type}，${a.validity.level}）`, t => S().createAssertion(t, req.params.id, req.body || {}, req.principal));
    txOut(res, out, 201);
  });
  r.patch('/assertions/:id', contributor, async (req, res) => {
    const out = await S().tx(req.principal, `[生產] 修改斷言 ${req.params.id}`, t => S().updateAssertion(t, req.params.id, req.body || {}, req.principal));
    txOut(res, out);
  });
  r.post('/relations', contributor, async (req, res) => {
    const out = await S().tx(req.principal, x => `[生產] 新增關係 ${x.id}：${x.from} –${x.type}→ ${x.to}（${x.validity.level}）`, t => S().createRelation(t, req.body || {}, req.principal));
    txOut(res, out, 201);
  });
  // 批量新增關係：所選主體逐個與目標主體建立同一種關係；不合規的跳過並說明，其餘一次提交
  r.post('/relations/batch', contributor, async (req, res) => {
    const body = req.body || {};
    const plan = planRelationBatch(S(), body, req.principal);
    if (body.dryRun) return ok(res, plan);
    if (!plan.ok.length) throw new HttpError(400, tr('所選主體都不能建立這條關係'), 'nothing_to_create', { problems: plan.skipped });
    const out = await S().tx(req.principal, x => x.message, t => {
      const p = planRelationBatch(S(), body, req.principal);
      const created = p.ok.map(x => S().createRelation(t, { from: x.from, to: x.to, type: p.type, level: body.level, evidence: body.evidence }, req.principal));
      return { created: created.map(x => ({ id: x.id, from: x.from, to: x.to, level: x.validity.level })), skipped: p.skipped, message: p.message };
    });
    txOut(res, out, 201);
  });
  r.delete('/relations/:id', requireAdmin, async (req, res) => {
    const out = await S().tx(req.principal, `[管理] 刪除關係 ${req.params.id}`, t => S().deleteRelation(t, req.params.id, req.principal));
    txOut(res, out);
  });

  r.post('/batch', contributor, async (req, res) => {
    const items = req.body?.items;
    if (!Array.isArray(items) || !items.length) throw new HttpError(400, tr('items 必須為非空陣列'), 'invalid_input');
    if (items.length > 500) throw new HttpError(400, tr('單批最多 {n} 條', { n: 500 }), 'invalid_input');
    const message = `[批量] ${String(req.body.message || '批量提交').slice(0, 100)}（${items.length} 條）`;
    const st = S();
    const out = await st.tx(req.principal, message, t => {
      const refs = new Map();
      const results = [];
      items.forEach((it, i) => {
        try {
          const d = resolveRefs(it.data || {}, refs, i);
          let r2;
          switch (it.op) {
            case 'subject.create': r2 = st.createSubject(t, d, req.principal); break;
            case 'subject.update': r2 = st.updateSubject(t, d.id, d, req.principal); break;
            case 'object.create': r2 = st.createObject(t, d, req.principal); break;
            case 'object.update': r2 = st.updateObject(t, d.id, d, req.principal); break;
            case 'binding.create': r2 = st.createBinding(t, d.subjectId, d, req.principal); break;
            case 'assertion.create': r2 = st.createAssertion(t, d.subjectId, d, req.principal); break;
            case 'assertion.update': r2 = st.updateAssertion(t, d.id, d, req.principal); break;
            case 'relation.create': r2 = st.createRelation(t, d, req.principal); break;
            case 'evidence.add': r2 = st.addEvidence(t, d.id, d, req.principal); break;
            case 'conflict.create': r2 = st.reportConflict(t, d, req.principal); break;
            case 'feedback.create': r2 = st.submitFeedback(t, d, req.principal); break;
            case 'doc.create': r2 = st.docs.create(t, d, req.principal); break;
            case 'doc.link': r2 = st.docs.organize(t, d.id, { subjects: d.subjects, objects: d.objects, related: d.related, tags: d.tags, addSubjects: d.addSubjects, addTags: d.addTags }, req.principal); break;
            default: throw new RuleError(tr('未知 op「{op}」', { op: it.op }), 400, 'unknown_op');
          }
          if (it.ref) refs.set(String(it.ref), r2.id);
          results.push({ index: i, op: it.op, ref: it.ref || null, id: r2.id, level: r2.validity?.level ?? r2.level ?? null });
        } catch (err) {
          err.message = tr('第 {index} 條（{op}）：{message}；整批已回滾', { index: i, op: `${it.op}${it.ref ? ` ref=${it.ref}` : ''}`, message: err.message });
          err.index = i;
          throw err;
        }
      });
      return { results, refs: Object.fromEntries(refs) };
    });
    txOut(res, out, 201);
  });

  // ------------------------------------------------------------ 有效性：證據、校驗、確認、失效
  r.post('/items/:id/evidence', contributor, async (req, res) => {
    const out = await S().tx(req.principal, x => `[證據] ${req.params.id} 補充證據（${x.level}）`, t => S().addEvidence(t, req.params.id, req.body || {}, req.principal));
    txOut(res, out);
  });
  r.post('/validate/:id', contributor, async (req, res) => {
    const out = await ctx.actions.validateItem(req.params.id, req.principal, { actionId: req.body?.actionId });
    if (!out.async) return ok(res, out);
    // RPA：受理後異步執行，202 + 執行記錄地址；同一個（條目, Action）已有未結束的執行時返回那個
    const e = out.execution;
    ok(res, { executionId: e.id, state: e.state, deduped: out.deduped, statusUrl: `/api/v1/action-executions/${e.id}`, execution: executionView(e) }, {}, 202);
  });
  // 執行記錄：貢獻者以上看全部；消費者只看自己發起的取值記錄，且不含場景入參和 SQL
  const seesAll = p => p.isAdmin || ROLE_ORDER[p.role] >= ROLE_ORDER.contributor;
  const execOut = (e, p) => {
    if (e.kind === 'write') return writeView(e);
    const v = executionView(e);
    if (e.kind === 'fetch') v.realtime = ctx.fetcher.view(e);
    if (seesAll(p)) return v;
    // 別的金鑰也調用過同一個取值時，不透露是誰
    const { inputs, sql, spec, rpa, groups, request, tableProtocol, access, sharedWith, requestedBy, askId, ...rest } = v;
    return { ...rest, requestedBy: { kind: p.kind, id: p.id, name: p.name }, askId: requestedBy?.id === p.id ? askId : null, rpa: rpa ? { runId: rpa.runId || null, portalUrl: rpa.portalUrl || null } : null };
  };
  // 消費者讀自己的取值記錄也按現在的權限核對：授權收回後，已經取到的數據不再返回，只留這次調用的狀態
  const withheldView = ({ id, kind, actionId, actionName, state, stateName, createdAt, finishedAt }) => ({ id, kind, actionId, actionName, state, stateName, createdAt, finishedAt, withheld: true });
  r.get('/action-executions', consumer, (req, res) => {
    const p = req.principal;
    const q = { itemId: req.query.itemId, actionId: req.query.actionId, state: req.query.state, runId: req.query.runId, pipelineId: req.query.pipelineId, kind: req.query.kind, askId: req.query.askId, requestedBy: req.query.requestedBy, limit: req.query.limit };
    if (!seesAll(p)) Object.assign(q, { kind: 'fetch', requestedBy: p.id });
    // 受控寫入的記錄在另一個服務裡，合在一起按時間排
    const rows = [...ctx.executions.list(q), ...(seesAll(p) ? ctx.writes.list(q) : [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    ok(res, rows.slice(0, Math.min(500, Math.max(1, Number(q.limit) || 50))).map(e => (seesAll(p) || ctx.fetcher.canRead(e, p) ? execOut(e, p) : withheldView(execOut(e, p)))));
  });
  const execOf = id => (ctx.writes.has(id) ? ctx.writes.get(id) : ctx.executions.get(id));
  r.get('/action-executions/:id', consumer, (req, res) => {
    const e = execOf(req.params.id);
    if (!seesAll(req.principal)) {
      if (e.kind !== 'fetch' || !calledBy(e, req.principal.id)) throw new HttpError(404, tr('找不到執行記錄 {id}', { id: req.params.id }), 'not_found');
      if (!ctx.fetcher.canRead(e, req.principal)) throw new HttpError(403, tr('目前的身份已沒有調用這個取值 Action 的權限，結果不再返回'), 'forbidden');
    }
    ok(res, execOut(e, req.principal));
  });
  r.post('/action-executions/:id/refresh', contributor, (req, res) => {
    if (ctx.writes.has(req.params.id)) return ok(res, writeView(ctx.writes.refresh(req.params.id)), {}, 202);
    const e = ctx.executions.get(req.params.id);
    const action = S().actions.get(e.actionId);
    if (action && !ctx.actions.canInvoke(action, req.principal)) throw new HttpError(403, tr('無權調用 Action {id}（需要 {role}）', { id: action.id, role: action.permission }), 'forbidden');
    ok(res, executionView(ctx.executions.refresh(req.params.id)), {}, 202);
  });
  // 人工核對「提交結果不明」的寫入：用原來的冪等鍵再問 RPA，不會變成兩次；要重新輸入表名（confirmWrite）
  r.post('/action-executions/:id/recover', contributor, async (req, res) => ok(res, writeView(await ctx.writes.recover(req.params.id, req.body || {}, req.principal)), {}, 202));
  r.post('/validate-all', owner, async (req, res) => ok(res, await ctx.actions.validateAll(req.principal, { onlyPending: req.body?.onlyPending === true })));
  r.post('/validate-batch', contributor, async (req, res) => {
    const ids = req.body?.subjectIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 500) throw new HttpError(400, tr('subjectIds 必須為 1–{n} 個主體 ID', { n: 500 }), 'invalid_input');
    ok(res, await ctx.actions.validateSubjects(ids, req.principal));
  });
  // 確認為 L0（單條與批量共用同一套權限與核對）：
  //   負責人（人）照舊；疊加了確認權限的智能體金鑰只能確認它有權限的種類（assertions:confirm 斷言、relations:confirm 關係、
  //   bindings:confirm 客體綁定），且必須附讀取時拿到的審閱版本（reviewVersion）。
  //   L1、L2 都可以確認為 L0；L0 必須有證據，沒有時在每條的 evidence 中一併提供。
  //   批量在一個事務裡：任何一條不符（已變更、已是 L0、沒有證據、越權…）整批回滾，不會部分成功。note 只寫入審計。
  const badEvidence = e => e != null && (typeof e !== 'object' || Array.isArray(e));
  const confirmBody = (body, what) => {
    const { items, note } = body || {};
    if (!Array.isArray(items) || !items.length || items.length > 1000 || items.some(x => !x || typeof x.id !== 'string' || typeof x.version !== 'string' || badEvidence(x.evidence)) ||
        new Set(items.map(x => x.id)).size !== items.length || (note != null && typeof note !== 'string')) {
      throw new HttpError(400, what === 'assertion' ? tr('請提供不重複的斷言 ID 與審閱版本') : tr('請提供不重複的條目 ID 與審閱版本'), 'invalid_input');
    }
    return { items, note };
  };
  // 提交說明：負責人寫名稱；授權金鑰寫名稱、金鑰 ID 和這次用到的權限（按條目種類）
  const isDelegated = p => !p.isAdmin && p.role !== 'owner' && confirmScopesOf(p).length > 0;
  const confirmedBy = (p, ids) => {
    if (!isDelegated(p)) return `負責人 ${p.name}`;
    const used = [...new Set(ids.map(id => CONFIRM_SCOPES[kindOfId(id)]).filter(Boolean))];
    return `授權金鑰 ${p.name}（${p.id}，${(used.length ? used : confirmScopesOf(p)).join('、')}）`;
  };
  r.post('/items/confirmable', contributor, (req, res) => ok(res, confirmableItems(S(), req.body?.subjectIds, req.principal)));
  r.post('/items/confirm-batch', requireConfirm, async (req, res) => {
    const { items, note } = confirmBody(req.body, 'item');
    const out = await S().tx(req.principal, `${confirmItemsMessage(S(), items)}（${confirmedBy(req.principal, items.map(x => x.id))}）`, t => S().confirmItems(t, items, note, req.principal));
    txOut(res, out);
  });
  r.post('/items/:id/confirm', requireConfirm, async (req, res) => {
    const body = req.body || {};
    if ((body.version != null && typeof body.version !== 'string') || (body.note != null && typeof body.note !== 'string')) throw new HttpError(400, tr('version 與 note 必須為字串'), 'invalid_input');
    if (badEvidence(body.evidence)) throw new HttpError(400, tr('evidence 必須為物件：{ objectIds, sourceRef }'), 'invalid_input');
    const out = await S().tx(req.principal, `[確認] ${req.params.id} → L0（${confirmedBy(req.principal, [req.params.id])}）`, t => S().confirm(t, req.params.id, body, req.principal));
    txOut(res, out);
  });
  r.post('/assertions/confirm-batch', requireConfirm, async (req, res) => {
    const { items, note } = confirmBody(req.body, 'assertion');
    const out = await S().tx(req.principal, `[批量審批] ${items.length} 條斷言 → L0（${confirmedBy(req.principal, items.map(x => x.id))}）`, t => S().confirmAssertions(t, items, note, req.principal));
    txOut(res, out);
  });
  // 主體續期：所選主體下的 L0 條目有效期從現在重新起算（L0 → L0）。權限同確認；dryRun 只返回計畫（含每條的審閱版本）。
  //   不指定 items：負責人續期全部能續期的條目，其餘列在 skipped；指定 items：只續期它們，任何一條不符整批回滾。
  //   授權金鑰只能續期它有確認權限的種類，必須先 dryRun 讀取版本、再用 items 指定。
  r.post('/subjects/renew', requireConfirm, async (req, res) => {
    const input = renewInput(req.body);
    const p = req.principal;
    if (input.dryRun) return ok(res, renewPlan(S(), input, p));
    if (isDelegated(p) && !input.items) throw new HttpError(400, tr('授權續期必須逐條附審閱版本：先用 dryRun 讀取每條的 version，再在 items 中指定要續期的條目'), 'version_required');
    const out = await S().tx(p, x => `${renewMessage(S(), x.renewed.map(r => r.id))}（${confirmedBy(p, x.renewed.map(r => r.id))}）`, t => applyRenew(S(), t, input, p));
    txOut(res, out);
  });
  r.post('/items/:id/invalidate', owner, async (req, res) => {
    const out = await S().tx(req.principal, `[失效] ${req.params.id} → E1：${String(req.body?.reason || '').slice(0, 60)}`, t => S().invalidateItem(t, req.params.id, req.body || {}, req.principal));
    txOut(res, out);
  });

  // ------------------------------------------------------------ 治理：衝突、反饋、缺口、重驗隊列、指標
  r.get('/conflicts', contributor, (req, res) => ok(res, [...S().conflicts.values()].filter(c => !req.query.status || c.status === req.query.status).sort((a, b) => b.id.localeCompare(a.id))));
  r.post('/conflicts', contributor, async (req, res) => {
    const out = await S().tx(req.principal, c => `[衝突] ${c.id}：${c.a} ↔ ${c.b}（雙方降為 L1）`, t => S().reportConflict(t, req.body || {}, req.principal));
    txOut(res, out, 201);
  });
  r.post('/conflicts/:id/resolve', owner, async (req, res) => {
    const out = await S().tx(req.principal, c => `[裁決] ${c.id}：${c.winner} → L0，${c.loser} → E1`, t => S().resolveConflict(t, req.params.id, req.body || {}, req.principal));
    txOut(res, out);
  });
  r.get('/feedback', contributor, (req, res) => ok(res, [...S().feedback.values()].filter(f => !req.query.status || f.status === req.query.status).sort((a, b) => b.id.localeCompare(a.id))));
  r.post('/feedback/:id/close', owner, async (req, res) => {
    const out = await S().tx(req.principal, `[反饋] 關閉 ${req.params.id}`, t => S().closeFeedback(t, req.params.id, req.body || {}, req.principal));
    txOut(res, out);
  });
  r.get('/gaps', contributor, (req, res) => ok(res, [...S().gaps.values()].filter(g => (!req.query.status || g.status === req.query.status) && (!req.query.source || (req.query.source === '內部' ? !(g.sources || []).length || (g.occurrences || []).some(o => !o.source) : (g.sources || []).includes(req.query.source))) && (!req.query.serviceId || (g.services || []).includes(req.query.serviceId))).sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt))));
  r.post('/gaps/:id/close', owner, async (req, res) => {
    const out = await S().tx(req.principal, `[缺口] 關閉 ${req.params.id}`, t => S().closeGap(t, req.params.id, req.body || {}));
    txOut(res, out);
  });
  r.get('/queue', contributor, (req, res) => ok(res, S().revalidationQueue()));
  r.get('/metrics', contributor, (req, res) => ok(res, S().health({ windowDays: Number(req.query.days) || 7 })));

  // ------------------------------------------------------------ 動力層配置（負責人）
  r.post('/pipelines', owner, async (req, res) => {
    const out = await S().tx(req.principal, p => `[動力層] 管道 ${p.id} ${p.name}`, t => S().upsertPipeline(t, req.body || {}, req.principal));
    txOut(res, out, 201);
  });
  r.put('/pipelines/:id', owner, async (req, res) => {
    if (!S().pipelines.has(req.params.id)) throw new HttpError(404, tr('找不到管道 {id}', { id: req.params.id }), 'not_found');
    const out = await S().tx(req.principal, `[動力層] 更新管道 ${req.params.id}`, t => S().upsertPipeline(t, { ...req.body, id: req.params.id }, req.principal));
    txOut(res, out);
  });
  r.post('/pipelines/:id/test', owner, async (req, res) => ok(res, await ctx.actions.testPipeline(req.params.id)));

  // RPA 場景目錄：已發布、未歸檔的場景（?all=1 含未發布與已歸檔），標出登入角色狀態與已登記的 Action
  //   writeScene：null 沒有寫入；approved 策略批准的寫入場景；blocked 會寫入但沒有獲批准
  const writeSceneOf = (pipelineId, scene, contract = null, contentHash = null) => {
    if (S().writePolicy.current().entries.some(e => e.sceneId === scene.id && e.pipelineId === pipelineId)) return 'approved';
    return S().writeSceneProblem({ rpa: { sceneId: scene.id, contentHash }, contract }) ? 'blocked' : null;
  };
  r.get('/pipelines/:id/scenes', registrar, async (req, res) => {
    const p = rpaPipeline(req.params.id);
    const client = clientOf(p);
    const scenes = listOf(await rpaCall(() => client.scenes({ q: req.query.q, domain: req.query.domain, category: req.query.category })), 'scenes');
    const roles = await client.roles().then(x => listOf(x, 'roles')).catch(() => null);
    const registered = [...S().actions.values()].filter(a => a.pipelineId === p.id && a.rpa);
    const all = req.query.all === '1';
    ok(res, scenes.filter(sc => all || (sc.publishedRevision && !sc.archived)).map(sc => ({
      id: sc.id, name: sc.name, category: sc.category || null, description: sc.description || null, domainId: sc.domainId || null,
      publishedRevision: sc.publishedRevision || null, latestRevision: sc.latestRevision || null, archived: !!sc.archived, writeScene: writeSceneOf(p.id, sc),
      actions: registered.filter(a => a.rpa.sceneId === sc.id).map(a => ({ id: a.id, name: a.name, revision: a.rpa.revision, enabled: a.enabled !== false, needsReview: !!sc.publishedRevision && sc.publishedRevision !== a.rpa.revision, state: reviewState(a, sc) }))
    })), { roles });
  });
  // 一個場景的契約：發布版本（或 ?revision=n）的入參、出參、登入角色、期限；按 §5 檢查；
  // 生成 Action 草稿（?objectKind=；預設是校驗，?kind=取值 是取值）
  r.get('/pipelines/:id/scenes/:sceneId', registrar, async (req, res) => {
    const p = rpaPipeline(req.params.id);
    const client = clientOf(p);
    const scene = await rpaCall(() => client.scene(req.params.sceneId));
    const number = Number(req.query.revision) || scene.publishedRevision;
    const roles = await client.roles().then(x => listOf(x, 'roles')).catch(() => null);
    const registered = [...S().actions.values()].filter(a => a.pipelineId === p.id && a.rpa?.sceneId === scene.id).map(a => ({ ...a, state: reviewState(a, scene) }));
    if (!number) return ok(res, { scene, revision: null, contract: null, conformance: [{ rule: 'R2', level: 'error', text: tr('沒有發布的版本，不能註冊') }], draft: null, actions: registered });
    const { revision, contract } = await rpaCall(() => client.contract(scene.id, number));
    const { files, ...revisionMeta } = revision;
    const writeScene = writeSceneOf(p.id, scene, contract, revision.contentHash);
    const operationInputs = p.rpa?.operationInputs?.[scene.id] || [];
    const draft = writeScene ? null : draftAction({ pipelineId: p.id, scene, revision, contract, objectKind: req.query.objectKind || null, operation: operationInputs });
    ok(res, {
      writeScene,
      operationInputs,
      scene: { ...scene, revisions: undefined },
      revision: revisionMeta,
      scenario: req.query.source === '1' ? files?.['scenario.yaml'] ?? null : undefined,
      contract,
      conformance: conformance(scene, contract, roles),
      // 會寫入的場景不給只讀草稿：從「寫入」編輯器按策略登記
      draft: draft && req.query.kind === '取值' ? draftFetchAction(draft) : draft,
      actions: registered
    });
  });
  // 預覽：用一個客體（或一個定位字串）算出定位分組、提交給 RPA 的入參與守衛期望值，不派發運行。
  //   body.action 是編輯器裡還沒保存的取值配置（按保存時的規則檢查），和試取值相同
  r.post('/actions/:id/preview', registrar, async (req, res) => {
    const { action, pipeline } = req.body?.action && typeof req.body.action === 'object' ? unsavedFetch(req) : rpaAction(req.params.id);
    if (action.kind === WRITE_KIND) return ok(res, ctx.writes.preview(action, req.body?.inputs));
    const object = req.body?.objectId ? S().getObject(req.body.objectId) : { id: null, name: null, locator: String(req.body?.locator || '') };
    const out = { objectId: object.id, locator: object.locator, groups: null, inputs: null, expect: null, problems: [], warnings: [] };
    if (object.id) {
      if (!(object.actionIds || []).includes(action.id)) out.warnings.push(tr('Action {id} 還沒有掛在客體 {object} 上', { id: action.id, object: object.id }));
      if (action.objectKinds?.length && !action.objectKinds.includes(object.kind)) out.warnings.push(tr('客體種類 {kind} 不在 Action 適用的 {kinds} 內', { kind: object.kind || tr('未標種類'), kinds: action.objectKinds.join(tr('、')) }));
    }
    try {
      out.groups = parseLocator(action, object.locator);
    } catch (err) {
      out.problems.push({ name: 'locator', code: err.code, message: err.message });
      return ok(res, out);
    }
    const contract = await ctx.executions.contractFor(pipeline, action).then(x => x.contract).catch(err => { out.warnings.push(tr('讀不到場景契約，未按場景宣告檢查：{message}', { message: err.message })); return null; });
    // 取值：調用者入參按宣告檢查、轉換後代入（SQL 入參轉成字面量），預覽渲染後的 SQL
    let input = {};
    if (action.kind === '取值') {
      const resolved = await ctx.fetcher.resolveInputs(action, { given: req.body?.inputs && typeof req.body.inputs === 'object' ? req.body.inputs : {} });
      input = resolved.inputs;
      out.callerInputs = resolved.inputs;
      out.missing = resolved.missing.map(d => ({ name: d.name, label: d.label || d.name }));
      out.problems.push(...resolved.errors.map(e => ({ ...e, code: e.code || 'invalid_input' })));
    }
    const write = S().writeSceneProblem({ ...action, contract });
    if (write) out.problems.push({ name: 'rpa', code: write.code, message: write.message });
    const rendered = renderSceneInputs(action, { object, groups: out.groups, input }, contract);
    out.inputs = rendered.inputs;
    // 預覽把完整的場景入參還給剛剛給出它們的人；後台預設顯示的是 masked（對象、陣列、長文字換成摘要）
    if (holdsNative(action.inputs, input)) out.masked = { callerInputs: sealInputs(action.inputs, input), inputs: sealSceneInputs(action, { object, groups: out.groups, input }, rendered.inputs) };
    if (action.rpa?.sqlInput) out.sql = rendered.inputs?.[action.rpa.sqlInput] ?? null;
    // 給錯的契約入參上面已經說明原因，不再重複說「沒有值」
    const refused = new Set(out.problems.filter(p => p.path).map(p => `input.${p.name}`));
    out.problems.push(...rendered.problems.filter(p => !refused.has(p.ref)).map(({ ref, ...p }) => p));
    out.expect = (action.check?.expect || []).map(e => (e.nonEmpty ? { output: e.output, nonEmpty: true } : { output: e.output, equals: renderValue(e.equals, { locator: out.groups, object, input }) }));
    ok(res, out);
  });
  // 寫入 Action 另外看發布審核：定義、策略或管道在發布後變了，或不是經這個服務發布的，都不能執行
  const writeState = (a, state) => (a.kind === WRITE_KIND && state === 'current' && ctx.writes.approvalProblem(a) ? 'write_unapproved' : state);
  // 版本狀態：每個 RPA Action 鎖定的版本對比場景目前的發布版本（每條管道只讀一次場景清單）
  r.get('/actions/status', registrar, async (req, res) => {
    const byPipe = new Map();
    for (const a of S().actions.values()) {
      if (!a.rpa || S().pipelines.get(a.pipelineId)?.type !== 'rpa') continue;
      if (!byPipe.has(a.pipelineId)) byPipe.set(a.pipelineId, []);
      byPipe.get(a.pipelineId).push(a);
    }
    const data = [];
    const pipelines = [];
    for (const [id, actions] of byPipe) {
      const p = S().pipelines.get(id);
      let scenes = null;
      let error = null;
      try { scenes = listOf(await clientOf(p).scenes(), 'scenes'); } catch (err) { error = tr('RPA：{message}', { message: err.message }); }
      pipelines.push({ id, name: p.name, ok: !!scenes, error });
      for (const a of actions) {
        const sc = scenes ? scenes.find(x => x.id === a.rpa.sceneId) ?? null : undefined;
        data.push({ id: a.id, pipelineId: id, sceneId: a.rpa.sceneId, sceneName: sc?.name || null, revision: a.rpa.revision, publishedRevision: sc?.publishedRevision ?? null, state: writeState(a, reviewState(a, sc)), enabled: a.enabled !== false, review: a.review || null });
      }
    }
    ok(res, data, { pipelines });
  });
  // 要審閱的 Action：ids，或 items（[{ id, version }]，授權金鑰用它附上審閱計劃返回的每個 reviewVersion）
  const reviewIds = body => {
    const raw = Array.isArray(body?.items) ? body.items.map(x => x?.id) : Array.isArray(body?.ids) ? body.ids : [];
    const ids = [...new Set(raw.map(x => String(x ?? '').trim()).filter(Boolean))];
    if (!ids.length) throw new HttpError(400, tr('ids 必填：要審閱的 Action ID 列表'), 'invalid_input');
    if (ids.length > 500) throw new HttpError(400, tr('一次最多審閱 {n} 個 Action', { n: 500 }), 'invalid_input');
    return ids;
  };
  const planFor = async ids => {
    const found = ids.map(id => S().actions.get(id)).filter(Boolean);
    const plan = await reviewPlan({ actions: found, pipelines: S().pipelines, clientOf, writeProblem: spec => S().writeSceneProblem(spec) });
    plan.skipped.unshift(...ids.filter(id => !S().actions.has(id)).map(id => ({ id, code: 'not_found', reason: tr('找不到 Action {id}', { id }) })));
    // 每個能採用的 Action 帶審閱版本（Action 目前的內容 + 要採用的版本），授權金鑰採用時逐個附上
    for (const g of plan.groups) if (g.to) for (const e of g.actions) e.reviewVersion = S().adoptionVersion(S().actions.get(e.id), g);
    return plan;
  };
  /** 審閱計劃裡哪些 Action 可以採用；其餘說明原因。 */
  const adoptable = plan => {
    const adopt = [];
    const skipped = [...plan.skipped];
    for (const g of plan.groups) {
      for (const e of g.actions) {
        if (g.error) skipped.push({ id: e.id, code: g.errorCode, reason: g.error });
        else if (e.state === 'current') skipped.push({ id: e.id, code: 'already_current', reason: tr('{id} 已是最新版本 v{n}', { id: e.id, n: g.to }) });
        else if (!REVIEWABLE.has(e.state)) skipped.push({ id: e.id, code: e.state, reason: tr('{id} 現在不能審閱', { id: e.id }) });
        else if (e.blocked) skipped.push({ id: e.id, code: 'review_blocked', reason: e.problems.filter(p => p.level === 'error').map(p => p.text).join(tr('；')), problems: e.problems });
        else adopt.push({ action: S().actions.get(e.id), group: g, entry: e });
      }
    }
    return { adopt, skipped };
  };
  /**
   * 授權採用：每個 Action 都要附審閱計劃返回的 reviewVersion（400 version_required）；
   * Action 或場景的發布版本在審閱後變了時整批拒絕（409 stale_action），不會部分採用。
   */
  const assertAdoptionReviewed = (p, plan, versions) => {
    if (!canDelegateRegister(p)) return;
    for (const g of plan.groups) {
      for (const e of g.actions) {
        const v = versions.get(e.id);
        if (typeof v !== 'string' || !v) throw new HttpError(400, tr('授權採用必須逐個附審閱版本：先用 POST /actions/review-plan 讀取每個 Action 的 reviewVersion，把計劃交給用戶審閱，同意後在 items 中附上'), 'version_required');
        if (e.reviewVersion && v !== e.reviewVersion) throw new HttpError(409, tr('{id} 或場景的發布版本在審閱後變了：請重新讀取審閱計劃並請用戶再審', { id: e.id }), 'stale_action', { current: { id: e.id, reviewVersion: e.reviewVersion, to: g.to } });
      }
    }
  };
  // 提交說明：授權金鑰寫名稱、金鑰 ID 和所用權限；負責人保持原樣
  const registeredBy = p => (canDelegateRegister(p) ? `（授權金鑰 ${p.name}（${p.id}，${SCOPE_REGISTER_ACTIONS}））` : '');
  /** 改了 Action 之後，有金鑰的單獨授權因此停用時提醒一聲（docs/api/fetch-grants.md）。 */
  const grantWarnings = ids => {
    const n = ctx.access.suspendedBy(ids);
    return n ? [tr('有 {n} 把金鑰對這些 Action 的取值授權已暫停：請管理員在「API 金鑰」頁重新確認', { n })] : [];
  };
  const adoptTx = (req, adopt, message, patch = () => ({})) => S().tx(req.principal, `${message}${registeredBy(req.principal)}`, t => {
    for (const { action, group, entry } of adopt) {
      entry.problems.filter(p => p.level === 'warn').forEach(p => t.warn(`${entry.id}：${p.text}`));
      S().upsertAction(t, { ...adoptedAction(action, group), ...patch(action) }, req.principal, { verified: canDelegateRegister(req.principal) ? entry.reviewVersion : null });
    }
    return adopt.map(({ group, entry }) => ({ id: entry.id, from: entry.from, to: group.to, sceneId: group.sceneId }));
  });
  // 審閱計劃：按場景分組，給出版本差異與每個 Action 的映射檢查和審閱版本（只讀，不寫）
  r.post('/actions/review-plan', registrar, async (req, res) => ok(res, await planFor(reviewIds(req.body))));
  // 批量審閱：負責人（或授權金鑰代為）確認這些場景的新版本仍然只讀，一次把 Action 鎖到目前的發布版本（一次 Git 提交）
  r.post('/actions/review', registrar, async (req, res) => {
    if (req.body?.readOnly !== true) throw new HttpError(400, tr('審閱需要確認場景只讀、沒有業務副作用（readOnly: true）'), 'review_required');
    const plan = await planFor(reviewIds(req.body));
    assertAdoptionReviewed(req.principal, plan, new Map((Array.isArray(req.body?.items) ? req.body.items : []).map(x => [String(x?.id ?? '').trim(), x?.version])));
    const { adopt, skipped } = adoptable(plan);
    if (!adopt.length) return ok(res, { updated: [], skipped }, { commit: null, warnings: [] });
    const scenes = new Map();
    for (const { group } of adopt) scenes.set(group.sceneId, { to: group.to, n: (scenes.get(group.sceneId)?.n || 0) + 1 });
    const out = await adoptTx(req, adopt, `[動力層] 審閱 ${adopt.length} 個 Action：${[...scenes].map(([id, x]) => `${id} → v${x.to}（${x.n}）`).join('、')}`);
    res.json({ data: { updated: out.result, skipped }, commit: out.commit, warnings: [...out.warnings, ...grantWarnings(out.result.map(x => x.id))] });
  });
  // 審閱新版本（單個）：負責人（或授權金鑰代為）確認只讀後，把 Action 鎖到場景目前的發布版本；授權金鑰附審閱計劃返回的 version
  r.post('/actions/:id/review', registrar, async (req, res) => {
    const { action } = rpaAction(req.params.id);
    if (req.body?.readOnly !== true) throw new HttpError(400, tr('審閱需要確認場景只讀、沒有業務副作用（readOnly: true）'), 'review_required');
    const plan = await planFor([action.id]);
    const group = plan.groups[0];
    if (group.error) throw new HttpError({ scene_missing: 404, not_published: 409, archived: 409 }[group.errorCode] || 502, group.error, group.errorCode);
    const number = Number(req.body?.revision) || group.to;
    if (number !== group.to) throw new HttpError(409, tr('只能審閱目前的發布版本 v{n}', { n: group.to }), 'revision_not_published');
    assertAdoptionReviewed(req.principal, plan, new Map([[action.id, req.body?.version]]));
    const entry = group.actions[0];
    if (entry.blocked) throw new HttpError(422, entry.problems.filter(p => p.level === 'error').map(p => p.text).join(tr('；')), 'review_blocked', { problems: entry.problems });
    const out = await adoptTx(req, [{ action, group, entry }], `[動力層] 審閱 Action ${action.id}：${group.sceneId} v${entry.from} → v${group.to}`, a => (req.body?.enabled === undefined ? {} : { enabled: req.body.enabled !== false }));
    res.json({ data: S().actions.get(action.id), commit: out.commit, warnings: [...out.warnings, ...grantWarnings([action.id])] });
  });
  // 試運行：用一個客體走完整執行流程，但不寫回有效性
  r.post('/actions/:id/trial', owner, async (req, res) => {
    const { action } = rpaAction(req.params.id);
    const object = S().getObject(req.body?.objectId);
    const { execution } = ctx.executions.start({ ref: null, action, object, principal: req.principal, dryRun: true });
    ok(res, { executionId: execution.id, state: execution.state, statusUrl: `/api/v1/action-executions/${execution.id}`, execution: executionView(execution) }, {}, 202);
  });
  /** 編輯器裡還沒保存的取值配置：按保存時的規則檢查（權限也是），當作草稿；已登記的沿用它的 ID。 */
  const unsavedFetch = req => {
    const saved = S().actions.has(req.params.id) ? req.params.id : undefined;
    const plan = S().planAction({ ...req.body.action, id: saved, kind: '取值', enabled: false, review: { readOnly: false } }, req.principal);
    const pipeline = S().pipelines.get(plan.action.pipelineId);
    if (pipeline.type !== 'rpa') throw new HttpError(400, tr('Action {id} 不是 RPA Action', { id: plan.id }), 'not_rpa_action');
    return { action: { ...plan.action, id: saved || plan.id }, pipeline };
  };
  // 試取值（負責人）：用示例參數走一遍完整流程，記錄標 dryRun，不進快取、不計限流。
  //   body.action 是編輯器裡還沒保存的配置（按保存時的規則檢查，存為草稿的形狀）；沒給時用已保存的 Action。
  r.post('/actions/:id/trial-fetch', owner, async (req, res) => {
    const body = req.body || {};
    let adhoc = null;
    if (body.action && typeof body.action === 'object') {
      const saved = S().actions.has(req.params.id) ? req.params.id : undefined;
      const plan = S().planAction({ ...body.action, id: saved, kind: '取值', enabled: false, review: { readOnly: false } }, req.principal);
      adhoc = { ...plan.action, id: saved || plan.id };
    } else if (!S().actions.has(req.params.id)) throw new HttpError(404, tr('找不到 Action {id}', { id: req.params.id }), 'not_found');
    const out = await ctx.fetcher.invoke(req.params.id, { inputs: body.inputs && typeof body.inputs === 'object' ? body.inputs : {}, objectId: body.objectId || null, wait: waitOf(body.wait), dryRun: true, adhoc }, req.principal);
    const exec = out.execution ? ctx.executions.get(out.execution.id) : null;
    const extra = exec ? { sql: exec.sql ?? null, sceneInputs: exec.inputs ?? null, durationMs: exec.finishedAt && exec.createdAt ? Date.parse(exec.finishedAt) - Date.parse(exec.createdAt) : null } : {};
    if (!out.done) return ok(res, { executionId: out.view.executionId, state: out.view.state, statusUrl: `/api/v1/action-executions/${out.view.executionId}`, realtime: out.view, ...extra }, {}, 202);
    ok(res, { ...out.view, ...extra });
  });

  // 試問（負責人）：示例問題會不會選中這個 Action、抽出什麼參數；只規劃，不派發運行
  r.post('/actions/:id/trial-ask', owner, async (req, res) => {
    const body = req.body || {};
    let action = S().actions.get(req.params.id) || null;
    if (body.action && typeof body.action === 'object') {
      const saved = action ? action.id : undefined;
      const plan = S().planAction({ ...body.action, id: saved, kind: '取值', enabled: false, review: { readOnly: false } }, req.principal);
      action = { ...plan.action, id: saved || plan.id };
    }
    if (!action) throw new HttpError(404, tr('找不到 Action {id}', { id: req.params.id }), 'not_found');
    ok(res, await ctx.ask.trialPlan(action, body.question, req.principal));
  });

  // 現有校驗 Action 直接改種類成取值（設計 fetch-actions.md §9）：計劃只讀；批量轉換一次 Git 提交
  const convertIds = body => {
    const raw = Array.isArray(body?.items) ? body.items.map(x => x?.id) : Array.isArray(body?.ids) ? body.ids : [];
    const ids = [...new Set(raw.map(x => String(x ?? '').trim()).filter(Boolean))];
    if (!ids.length) throw new HttpError(400, tr('ids 必填：要轉成取值的 Action ID 列表'), 'invalid_input');
    if (ids.length > 200) throw new HttpError(400, tr('一次最多轉換 {n} 個 Action', { n: 200 }), 'invalid_input');
    return ids;
  };
  const convertPlanFor = async (ids, principal) => {
    const found = ids.map(id => S().actions.get(id)).filter(Boolean);
    const review = await reviewPlan({ actions: found, pipelines: S().pipelines, clientOf, writeProblem: spec => S().writeSceneProblem(spec) });
    review.skipped.unshift(...ids.filter(id => !S().actions.has(id)).map(id => ({ id, code: 'not_found', reason: tr('找不到 Action {id}', { id }) })));
    return convertPlan({
      review,
      actionOf: id => S().actions.get(id),
      impactOf: id => S().actionImpact(id),
      activeOf: id => ctx.executions.activeOf(id),
      versionOf: write => {
        try { return S().planAction(write, principal).reviewVersion; } catch (err) { return { error: err.message, code: err.code }; }
      }
    });
  };
  r.post('/actions/convert-plan', registrar, async (req, res) => ok(res, await convertPlanFor(convertIds(req.body), req.principal)));
  // 批量轉換：只限沒有調用者入參、能直接列出返回欄位的（mode = batch），要確認只讀（readOnly: true）；
  //   授權金鑰逐個附計劃返回的 reviewVersion，任何一個變了整批拒絕（409 stale_action）。其餘用 PUT /actions/{id} 逐個保存。
  r.post('/actions/convert', registrar, async (req, res) => {
    if (req.body?.readOnly !== true) throw new HttpError(400, tr('轉成取值需要重新確認場景只讀、返回的欄位可以給能調用的人看（readOnly: true）'), 'review_required');
    const ids = convertIds(req.body);
    const versions = new Map((Array.isArray(req.body?.items) ? req.body.items : []).map(x => [String(x?.id ?? '').trim(), x?.version]));
    const plan = await convertPlanFor(ids, req.principal);
    const entries = plan.groups.flatMap(g => g.actions.map(e => ({ ...e, sceneId: g.sceneId })));
    const delegated = canDelegateRegister(req.principal);
    const convert = [];
    const skipped = [...plan.skipped];
    for (const e of entries) {
      const v = versions.get(e.id);
      if (delegated && (typeof v !== 'string' || !v)) throw new HttpError(400, tr('授權轉換必須逐個附審閱版本：先用 POST /actions/convert-plan 讀取每個 Action 的 reviewVersion，把計劃交給用戶審閱，同意後在 items 中附上'), 'version_required');
      if (typeof v === 'string' && v && e.reviewVersion && v !== e.reviewVersion) throw new HttpError(409, tr('{id} 或場景的發布版本在審閱後變了：請重新讀取轉換計劃並請用戶再審', { id: e.id }), 'stale_action', { current: { id: e.id, reviewVersion: e.reviewVersion } });
      if (e.mode === 'batch') convert.push(e);
      else if (e.mode === 'editor') skipped.push({ id: e.id, code: 'needs_editor', reason: tr('{id} 要補查詢條件或返回欄位：請打開編輯器逐個保存', { id: e.id }) });
      else {
        const err = e.problems.find(p => p.level === 'error');
        skipped.push({ id: e.id, code: err?.code || 'convert_blocked', reason: e.problems.filter(p => p.level === 'error').map(p => p.text).join(tr('；')), problems: e.problems });
      }
    }
    if (!convert.length) return ok(res, { converted: [], skipped }, { commit: null, warnings: [] });
    const message = convert.length === 1 ? `[動力層] ${convert[0].id} 校驗 → 取值` : `[動力層] ${convert.length} 個 Action 校驗 → 取值：${convert.map(e => e.id).join('、')}`;
    const out = await S().tx(req.principal, `${message}${registeredBy(req.principal)}`, t => {
      for (const e of convert) {
        if (ctx.executions.activeOf(e.id).length) throw new HttpError(409, tr('{id} 還有沒結束的執行：等它們結束再轉', { id: e.id }), 'executions_active');
        e.problems.filter(p => p.level === 'warn').forEach(p => t.warn(`${e.id}：${p.text}`));
        S().upsertAction(t, e.action, req.principal, { verified: delegated ? e.reviewVersion : null });
      }
      return convert.map(e => ({ id: e.id, from: e.from, to: e.to, sceneId: e.sceneId, enabled: e.action.enabled }));
    });
    res.json({ data: { converted: out.result, skipped }, commit: out.commit, warnings: out.warnings });
  });

  /**
   * 授權註冊時向 RPA 核對要鎖定的場景版本：必須是場景目前的發布版本，內容雜湊與讀到的一致（用戶審閱的就是它）；
   * 映射按這個版本的契約檢查（與審閱計劃相同），對不上的不能啟用（422 review_blocked），提醒返回給調用者。
   * 只在這次寫入會新記只讀確認時核對；存為草稿（不啟用）、沿用上次確認的版本時不核對。
   */
  const assertSceneReviewed = async plan => {
    if (plan.publishWrite) return assertWriteScene(plan);
    if (plan.mode !== 'delegated' || !plan.newReview) return [];
    const { sceneId, revision, contentHash } = plan.action.rpa;
    const client = clientOf(S().pipelines.get(plan.action.pipelineId));
    const scene = await rpaCall(() => client.scene(sceneId));
    if (scene.archived) throw new HttpError(409, tr('場景 {id} 已歸檔，不能採用', { id: sceneId }), 'archived');
    if (!scene.publishedRevision) throw new HttpError(409, tr('場景 {id} 沒有發布的版本', { id: sceneId }), 'not_published');
    if (scene.publishedRevision !== revision) throw new HttpError(409, tr('授權註冊只能鎖定場景目前的發布版本 v{n}（請求是 v{m}）：請重新讀取場景並請用戶再審', { n: scene.publishedRevision, m: revision }), 'revision_not_published', { current: { revision: scene.publishedRevision } });
    const { revision: rev, contract } = await rpaCall(() => client.contract(sceneId, revision));
    if (rev.contentHash !== contentHash) throw new HttpError(409, tr('場景 {id} v{n} 的內容雜湊與請求不同：請重新讀取場景並請用戶再審', { id: sceneId, n: revision }), 'content_hash_mismatch', { current: { revision, contentHash: rev.contentHash } });
    const write = S().writeSceneProblem({ rpa: { sceneId, contentHash }, contract });
    if (write) throw new HttpError(409, write.message, write.code);
    const problems = actionDrift(plan.action, contract, revision);
    if (problems.some(x => x.level === 'error')) throw new HttpError(422, problems.filter(x => x.level === 'error').map(x => x.text).join(tr('；')), 'review_blocked', { problems });
    return problems.map(x => x.text);
  };
  /** 發布寫入 Action（不論誰發布）：場景目前發布的必須就是策略批准的版本和內容，入參與回顯的出參都對得上。 */
  const assertWriteScene = async plan => {
    const { sceneId, revision, contentHash } = plan.action.rpa;
    const client = clientOf(S().pipelines.get(plan.action.pipelineId));
    const scene = await rpaCall(() => client.scene(sceneId));
    if (scene.archived) throw new HttpError(409, tr('場景 {id} 已歸檔，不能採用', { id: sceneId }), 'archived');
    if (scene.publishedRevision !== revision) throw new HttpError(409, tr('場景 {id} 目前發布的是 v{actual}，寫入策略批准的是 v{expected}：請先由運維更新策略', { id: sceneId, actual: scene.publishedRevision || '—', expected: revision }), 'write_scene_changed', { current: { revision: scene.publishedRevision || null } });
    const { revision: rev, contract } = await rpaCall(() => client.contract(sceneId, revision));
    if (rev.contentHash !== contentHash) throw new HttpError(409, tr('場景 {id} v{n} 的內容雜湊和寫入策略批准的不同', { id: sceneId, n: revision }), 'write_scene_changed', { current: { revision, contentHash: rev.contentHash } });
    const problems = writeContractProblems(plan.policy, contract);
    if (problems.length) throw new HttpError(422, problems.map(x => x.text).join(tr('；')), 'review_blocked', { problems });
    return [];
  };
  /**
   * 註冊、修改 Action：dryRun 只做全部檢查，返回寫入後的 Action、修改前的 Action 和審閱版本（reviewVersion），不寫入。
   * 疊加了 actions:register 的金鑰必須先 dryRun，把計劃交給用戶審閱，同意後附 version（即 reviewVersion）寫入。
   */
  const saveAction = async (req, res, input, { status = 200, message }) => {
    const p = req.principal;
    // dryRun 寫成字串時不能當作正式保存
    if (req.body?.dryRun !== undefined && typeof req.body.dryRun !== 'boolean') throw new HttpError(400, tr('{name} 必須是 true 或 false', { name: 'dryRun' }), 'invalid_input');
    const plan = S().planAction(input, p);
    if (plan.previous && plan.action.kind === WRITE_KIND && ctx.writes.activeOf(plan.previous.id).length) throw new HttpError(409, tr('{id} 還有沒結束的執行：等它們結束再改', { id: plan.previous.id }), 'executions_active');
    // 直接改種類（校驗 ↔ 取值）：還有沒結束的執行時不能改，結果會作廢（設計 fetch-actions.md §9.1）
    if (plan.previous && plan.previous.kind !== plan.action.kind) {
      const active = ctx.executions.activeOf(plan.previous.id);
      if (active.length) throw new HttpError(409, tr('{id} 還有 {n} 個沒結束的執行：等它們結束再轉', { id: plan.previous.id, n: active.length }), 'executions_active', { current: { executions: active.map(e => e.id) } });
    }
    const drift = await assertSceneReviewed(plan);
    if (req.body?.dryRun === true) {
      const { mode, id, action, previous, reviewVersion: version, newReview, warnings } = plan;
      return ok(res, { dryRun: true, id, created: !previous, action, before: previous, reviewVersion: version, newReview: !!newReview, ...(plan.policy ? { publish: !!plan.publishWrite, scopes: action.change.scopes, policy: plan.policy } : {}), ...(mode === 'delegated' ? { method: 'delegated', scope: SCOPE_REGISTER_ACTIONS } : {}) }, { warnings: [...warnings, ...drift] });
    }
    const version = req.body?.version == null || req.body.version === '' ? null : String(req.body.version);
    const published = plan.publishWrite ? `（受控寫入發布，權限 ${plan.action.change.scopes.join(' + ')}）` : '';
    const out = await S().tx(p, a => `${message(a)}${published || registeredBy(p)}`, t => {
      drift.forEach(w => t.warn(w));
      return S().upsertAction(t, input, p, { version });
    });
    if (plan.action.kind === WRITE_KIND) {
      // 發布審核記在本地：沒有這條記錄，光有知識倉庫裡的「已啟用」不能執行；存回草稿就撤掉
      try { await (plan.publishWrite ? ctx.writes.approve(out.result, p) : ctx.writes.approvals.remove(out.result.id)); } catch (err) {
        throw new HttpError(503, tr('{id} 已保存，但發布審核記錄存不下來，現在不能執行：請重新預檢並發布（{message}）', { id: out.result.id, message: err.message }), 'write_approval_failed');
      }
      ctx.logger?.log?.(`[write] ${plan.publishWrite ? 'published' : 'draft_saved'} action=${out.result.id} by=${p.kind}:${p.id} version=${plan.reviewVersion.slice(0, 12)} policy=${plan.policy.id}`);
    }
    txOut(res, { ...out, warnings: [...(out.warnings || []), ...grantWarnings([out.result.id])] }, status);
  };
  r.post('/actions', registrar, (req, res) => saveAction(req, res, req.body || {}, { status: 201, message: a => `[動力層] Action ${a.id} ${a.name}（${a.kind}）` }));
  r.put('/actions/:id', registrar, (req, res) => {
    if (!S().actions.has(req.params.id)) throw new HttpError(404, tr('找不到 Action {id}', { id: req.params.id }), 'not_found');
    const before = S().actions.get(req.params.id);
    return saveAction(req, res, { ...req.body, id: req.params.id }, { message: a => (before.kind !== a.kind ? `[動力層] ${a.id} ${before.kind} → ${a.kind}` : `[動力層] 更新 Action ${req.params.id}`) });
  });

  // ------------------------------------------------------------ 受控寫入（docs/api/action-write.md）
  // 伺服器策略的摘要（只讀，沒有憑據，也沒有接口能改）
  r.get('/write-policy', requireWriteAccess, (req, res) => ok(res, { ...S().writePolicy.summary(), can: { publish: canPublishWrite(req.principal), execute: canExecuteWrite(req.principal) } }));
  const writeAction = id => {
    const a = S().actions.get(id);
    if (!a) throw new HttpError(404, tr('找不到 Action {id}', { id }), 'not_found');
    return a;
  };
  const runWrite = trial => async (req, res) => {
    const e = await ctx.writes.request({ action: writeAction(req.params.id), trial, body: req.body, principal: req.principal, via: req.authVia });
    ok(res, { executionId: e.id, state: e.state, target: { project: e.write.project, tableName: e.write.tableName, lifecycleDays: e.write.lifecycleDays }, statusUrl: `/api/v1/action-executions/${e.id}`, execution: writeView(e) }, {}, 202);
  };
  // 正式執行（只限已發布的）；試跑已保存的草稿（會真的寫入，除了執行權限還要寫入發布權限）。都要 confirmWrite = inputs.tableName
  r.post('/actions/:id/execute', contributor, runWrite(false));
  r.post('/actions/:id/trial-write', contributor, runWrite(true));

  // ------------------------------------------------------------ 規則參數（管理員）
  r.get('/config', consumer, (req, res) => ok(res, S().config));
  r.put('/config', requireAdmin, async (req, res) => {
    const out = await S().tx(req.principal, '[規則] 更新規則參數', t => S().updateConfig(t, req.body || {}, req.principal));
    txOut(res, out);
  });

  // ------------------------------------------------------------ 文檔庫
  docRoutes(r, ctx, { consumer, contributor, owner, baseUrlOf });
  fileRoutes(r, ctx, { consumer, contributor });
  usecaseRoutes(r, ctx, { consumer, contributor });
  // 對外問答的管理 API（docs/design/public-qa.md §10）
  qaServiceRoutes(r, ctx);

  r.use((req, res, next) => next(new HttpError(404, tr('未知端點 {endpoint}', { endpoint: `${req.method} ${req.baseUrl}${req.path}` }), 'not_found')));
  return r;
}

export { kindOfId };
