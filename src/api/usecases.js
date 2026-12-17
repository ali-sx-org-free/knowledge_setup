// 用例與代碼反查 API（docs/design/code-knowledge-usecases.md §14、docs/design/usecase-nesting.md §10），掛在 /api/v1 下。
// 用例是文檔庫的文檔：讀寫權限沿用文檔庫（讀已發布：consumer；讀草稿、寫：contributor；發布按模板判定）。
import { HttpError } from './auth.js';
import { docMessages } from '../store/docs.js';
import { lintDoc } from '../services/doc-lint.js';
import { parseSections } from '../../web/assets/markdown.js';
import { isUsecaseTemplate } from '../store/doc-templates.js';
import {
  parseUsecase, pathStats, normalizePathInput, bodyWithPath, pathJson, traceCard, traceMarkdown, lookupCode, codeRepos, codeUrl,
  settleCandidates, resolvedPaths, usecaseIndex, findCodeObject, isUsecaseDoc, subjectsOfPath, includeCheck, includeTree
} from '../services/usecase.js';
import { tr, currentLocale } from '../i18n/index.js';

const json = (res, out, status = 200) => {
  const { problems, ...data } = out.result && typeof out.result === 'object' ? out.result : { value: out.result };
  res.status(status).json({ data, commit: out.commit, warnings: out.warnings, ...(problems ? { problems } : {}) });
};

/** 兩個正文的章節差異：[{ heading, change: modified|added|removed }]。 */
function changedSections(before, after) {
  const a = new Map(parseSections(before).filter(s => s.level).map(s => [s.heading.toLowerCase(), s]));
  const b = new Map(parseSections(after).filter(s => s.level).map(s => [s.heading.toLowerCase(), s]));
  const out = [];
  for (const [k, s] of a) if (!b.has(k)) out.push({ heading: s.heading, change: 'removed' }); else if (b.get(k).text !== s.text) out.push({ heading: s.heading, change: 'modified' });
  for (const [k, s] of b) if (!a.has(k)) out.push({ heading: s.heading, change: 'added' });
  return out;
}

/** 代碼標識符 → 升格的代碼符號、表字段、數據表客體，以及綁定它們的主體（/resolve 的 code）。 */
export function resolveCode(store, text) {
  const tokens = [...new Set(String(text || '').match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g) || [])].filter(x => x.length >= 3).slice(0, 50);
  const out = [];
  for (const o of store.objects.values()) {
    if (o.category !== '數字' || o.status === '下線' || !['代碼符號', '表字段', '數據表'].includes(o.kind) || !o.locator) continue;
    const tail = o.locator.split(/[#/]/).pop();
    const last = tail.split('.').pop().replace(/\(.*$/, '');
    const token = tokens.find(tk => tk === tail || tk === last || o.locator.endsWith(`.${tk}`) || o.locator.endsWith(`#${tk}`));
    if (!token) continue;
    const subjects = store.bindingsOfObject(o.id).filter(b => b.binding.validity.level !== 'E1').map(b => ({ ...store.subjectSummary(b.subject), bindingId: b.binding.id, bindingLevel: b.binding.validity.level }));
    out.push({ token, object: { id: o.id, name: o.name, kind: o.kind, locator: o.locator }, subjects });
  }
  return out;
}

export function usecaseRoutes(r, ctx, { consumer, contributor }) {
  const S = () => ctx.store;
  const L = () => ctx.store.docs;
  const tx = (req, message, fn) => S().tx(req.principal, message, fn);
  const needDrafts = req => {
    if (!L().canSeeDrafts(req.principal)) throw new HttpError(403, tr('讀草稿和修訂需要 contributor 權限'), 'forbidden');
  };
  const usecaseDoc = id => {
    const doc = L().get(id);
    if (!isUsecaseDoc(L(), doc)) throw new HttpError(422, tr('{id} 不是用例文檔', { id }), 'not_usecase');
    return doc;
  };
  const usecaseTemplateId = () => [...L().templates.values()].find(t => isUsecaseTemplate(t))?.id || null;

  // ------------------------------------------------------------ 列表、建立候選
  r.get('/usecases', consumer, (req, res) => {
    const tplId = usecaseTemplateId();
    if (!tplId) return res.json({ data: [], total: 0, next: null });
    const q = { ...req.query, template: tplId, drafts: L().canSeeDrafts(req.principal) ? '1' : '' };
    let state = String(req.query.state || '');
    // 嵌套的狀態篩選：子用例已變更、沒有被包含的子流程（同名的智能視圖）
    const VIEW_OF = { untraced: 'untraced', 'includes-changed': 'includes-changed', 子用例已變更: 'includes-changed', 子用例已变更: 'includes-changed', 'orphan-subflows': 'orphan-subflows', 沒有被包含的子流程: 'orphan-subflows', 没有被包含的子流程: 'orphan-subflows' };
    if (VIEW_OF[state]) { q.view = VIEW_OF[state]; state = 'view'; }
    const out = L().list(q, req.principal);
    let items = out.items;
    if (['草稿', '待審', '已發布'].includes(state)) items = items.filter(x => x.status === state || x.draftStatus === state);
    res.json({ data: items, total: state && state !== 'view' ? items.length : out.total, next: out.next });
  });

  r.post('/usecases', contributor, async (req, res) => {
    const body = req.body || {};
    const out = await tx(req, docMessages.usecaseCreate, t => {
      const lib = L();
      const tpl = lib.usecaseTemplate(t);
      // 文件夾：給了就用；給了領域就放在領域文件夾下的「用例」；都沒有用模板的預設文件夾
      let folder = String(body.folder || '').trim();
      if (!folder && body.domain) {
        let top = [...lib.folders.entries()].find(([p, f]) => !p.includes('/') && f?.domain === body.domain)?.[0];
        // 領域還沒有文件夾（例如新加的 PUR 採購）：按規則參數裡的領域名稱建立頂層文件夾
        const domain = (S().config.domains || []).find(d => d.code === body.domain);
        if (!top && domain) {
          top = lib.findFolder(domain.name);
          if (!top) { lib.createFolderEntry(t, domain.name, { domain: domain.code }); top = domain.name; }
        }
        if (!top) throw new HttpError(422, tr('沒有領域 {code}：在規則參數裡加上這個領域，或直接給 folder', { code: body.domain }), 'invalid_input');
        folder = `${top}/用例`;
      }
      folder ||= tpl.defaultFolder || '通用';
      // 「某文件夾/用例」：上層存在時，智能體也可以建立（預設模板是用例）
      const parts = folder.split('/');
      if (!lib.findFolder(folder) && parts.length > 1 && parts[parts.length - 1] === '用例' && lib.findFolder(parts.slice(0, -1).join('/'))) lib.createFolderEntry(t, `${lib.findFolder(parts.slice(0, -1).join('/'))}/用例`, { defaultTemplate: tpl.id });
      return lib.create(t, { ...body, template: tpl.id, folder: lib.findFolder(folder) || folder }, req.principal);
    });
    json(res, out, 201);
  });

  // ------------------------------------------------------------ 用例卡、路徑
  r.get('/usecases/:id/trace', consumer, (req, res) => {
    const doc = usecaseDoc(req.params.id);
    const draft = req.query.draft === '1';
    if (draft) needDrafts(req);
    const depth = ['summary', 'path', 'full'].includes(req.query.depth) ? req.query.depth : 'full';
    const expand = ['0', '1', 'all'].includes(String(req.query.expand || '0')) ? String(req.query.expand || '0') : null;
    if (expand === null) throw new HttpError(400, tr('{field} 必須為 {values}', { field: 'expand', values: '0 / 1 / all' }), 'invalid_input');
    const card = traceCard(L(), doc, { depth, side: draft ? 'draft' : 'pub', expand });
    if (req.query.format === 'md') return res.type('text/markdown; charset=utf-8').send(traceMarkdown(card));
    const repos = codeRepos(S());
    const links = paths => { for (const p of paths || []) for (const s of p.steps) { for (const c of s.code) c.url ||= codeUrl(S(), c.locator, repos); if (s.expanded?.paths) links(s.expanded.paths); } };
    links(card.paths);
    res.json({ data: { ...card, etag: draft ? doc.draft?.etag || null : doc.pub?.etag || null } });
  });

  r.get('/usecases/:id/path', consumer, (req, res) => {
    const doc = usecaseDoc(req.params.id);
    const draft = req.query.draft === '1' || (!doc.pub && L().canSeeDrafts(req.principal));
    if (draft) needDrafts(req);
    const e = draft ? doc.draft || doc.pub : doc.pub;
    if (!e) throw new HttpError(404, tr('{id} 還沒有發布：加 draft=1 讀草稿', { id: doc.id }), 'not_found');
    const parsed = parseUsecase(e.body);
    res.json({ data: { id: doc.id, side: e === doc.draft ? 'draft' : 'published', etag: e.etag, ...pathJson(parsed), stats: pathStats(L(), parsed, { docId: doc.id }) } });
  });

  // JSON → 草稿的主路徑、分支（和給了的規則與約束、已知未知）；必須帶讀到的 etag；dryRun 只返回生成的 Markdown、體檢和差異
  r.put('/usecases/:id/path', contributor, async (req, res) => {
    const body = req.body || {};
    const lib = L();
    const doc = usecaseDoc(req.params.id);
    if (doc.pub?.meta.status === '已廢止') throw new HttpError(409, tr('{id} 已廢止，不能修改', { id: doc.id }), 'doc_obsolete');
    const base = doc.draft || doc.pub;
    const etag = body.etag == null || body.etag === '' ? null : String(body.etag);
    if (!etag) throw new HttpError(400, tr('寫入路徑必須附讀到的 etag（GET /usecases/{id}/path 或 GET /docs/{id}?draft=1 返回的 etag）', { id: doc.id }), 'etag_required');
    if (etag !== base.etag) {
      throw new HttpError(409, tr('{id} 的內容在讀取後已變更（目前 etag {etag}）：請重新讀取再寫入', { id: doc.id, etag: base.etag }), 'stale_draft', { current: { etag: base.etag, updatedAt: base.meta.updatedAt || null, updatedBy: base.meta.updatedBy || null } });
    }
    const norm = normalizePathInput(body);
    const markdown = bodyWithPath(base.body, norm, currentLocale());
    const parsed = parseUsecase(markdown);
    const stats = pathStats(lib, parsed, { docId: doc.id });
    const changes = changedSections(base.body, markdown);
    const folder = lib.folderOf(doc);
    if (body.dryRun === true || req.query.dryRun === '1') {
      // 和寫入時一樣，路徑上的主體算作已關聯，執行系統寫進「經過的系統」
      const { subjects, systems } = subjectsOfPath(parsed);
      const known = id => S().subjects.has(id);
      const meta = { ...base.meta, id: doc.id, subjects: [...new Set([...(base.meta.subjects || []), ...subjects.filter(known)])], fields: { ...(base.meta.fields || {}), systems: systems.filter(id => S().subjects.get(id)?.type === '系統') } };
      const problems = lintDoc(lib, { id: doc.id, meta, body: markdown, folder }, { phase: 'submit' });
      return res.json({ data: { dryRun: true, id: doc.id, etag: base.etag, markdown, stats, changedSections: changes, paths: resolvedPaths(lib, parsed, { records: doc.pub?.meta.includes || null, drafts: true }), nesting: includeCheck(lib, doc.id, parsed) }, problems });
    }
    const out = await tx(req, docMessages.usecasePath, t => {
      const r0 = lib.saveDraft(t, doc.id, { etag: doc.draft ? doc.draft.etag : doc.pub.etag, body: markdown }, req.principal);
      // 片段複用：包含了幾個已有用例、它們覆蓋了多少步（和代碼引用的複用率一起看是否越積越快）
      return { ...r0, stats, changedSections: changes, reuse: { includes: stats.includes, usecases: stats.usecases, coveredSteps: stats.coveredSteps, codeReuseRate: stats.reuseRate } };
    });
    json(res, out);
  });

  // ------------------------------------------------------------ 嵌套：包含樹、確認仍適用、抽出為子用例
  r.get('/usecases/:id/includes', consumer, (req, res) => {
    const doc = usecaseDoc(req.params.id);
    const direction = ['down', 'up', 'both'].includes(req.query.direction) ? req.query.direction : 'both';
    res.json({ data: includeTree(L(), doc.id, { direction, depth: req.query.depth, drafts: L().canSeeDrafts(req.principal) }) });
  });

  // 子用例變了，父用例的假設仍然成立：人或智能體（貢獻者）確認，不改版本號
  r.post('/usecases/:id/includes/confirm', contributor, async (req, res) => {
    usecaseDoc(req.params.id);
    const out = await tx(req, docMessages.usecaseConfirm, t => L().confirmIncludes(t, req.params.id, req.body || {}, req.principal));
    json(res, out);
  });

  // 選中連續的幾步抽成子用例：一次提交裡新建子用例的草稿，父用例的草稿改為包含它
  r.post('/usecases/:id/extract', contributor, async (req, res) => {
    usecaseDoc(req.params.id);
    const out = await tx(req, docMessages.usecaseExtract, t => L().extractUsecase(t, req.params.id, req.body || {}, req.principal));
    json(res, out, 201);
  });

  // 發布時可以沉澱的知識（不寫入）：發布時把要沉澱的 key 放在 POST /docs/{id}/publish 的 settle
  r.get('/usecases/:id/settle', contributor, (req, res) => {
    const doc = usecaseDoc(req.params.id);
    const side = req.query.side === 'pub' ? 'pub' : req.query.side === 'draft' ? 'draft' : undefined;
    res.json({ data: { id: doc.id, objectId: doc.pub?.meta.objectId || null, candidates: settleCandidates(L(), doc, { side }) } });
  });

  // 編輯器的「路徑解析」：正文 → 解析好的步驟和概況（不寫入）
  r.post('/usecases/preview', contributor, (req, res) => {
    const b = req.body || {};
    const parsed = parseUsecase(String(b.body || ''));
    const doc = b.id ? L().docs.get(String(b.id)) : null;
    res.json({ data: { paths: resolvedPaths(L(), parsed, { records: doc?.pub?.meta.includes || null, drafts: true }), stats: pathStats(L(), parsed, { docId: b.id || null }), constraints: parsed.constraints, unknowns: parsed.unknowns, nesting: includeCheck(L(), doc ? doc.id : null, parsed) } });
  });

  // ------------------------------------------------------------ 代碼
  r.get('/code/lookup', consumer, (req, res) => {
    const drafts = req.query.drafts === '1';
    if (drafts) needDrafts(req);
    res.json({ data: lookupCode(L(), { locator: req.query.locator, repo: req.query.repo, path: req.query.path, q: req.query.q, drafts, limit: req.query.limit }) });
  });

  r.get('/code/repos', consumer, (req, res) => {
    const index = usecaseIndex(L());
    const repos = codeRepos(S()).map(x => {
      const refs = index.entries.filter(e => e.repo === x.name && e.side === 'pub');
      return { ...x, url: x.url && /:\/\/[^/\s:@]+:[^@\s]+@/.test(x.url) ? null : x.url, systemName: x.system ? S().subjects.get(x.system)?.name || null : null, usecases: new Set(refs.map(e => e.docId)).size, refs: new Set(refs.map(e => e.locator)).size };
    });
    // 引用了、但沒有登記的倉庫：方便管理員補登記
    const known = new Set(repos.map(x => x.name));
    const unknown = [...new Set(index.entries.filter(e => e.repo && ['code', 'job'].includes(e.scheme) && !known.has(e.repo)).map(e => e.repo))].sort();
    res.json({ data: { repos, codeWeb: S().config.codeWeb || null, unregistered: unknown, objects: [...S().objects.values()].filter(o => o.kind === '代碼符號' && o.status !== '下線').length } });
  });

  r.get('/code/object', consumer, (req, res) => {
    const o = findCodeObject(S(), String(req.query.locator || '').trim());
    res.json({ data: o ? { id: o.id, name: o.name, kind: o.kind, locator: o.locator } : null });
  });
}
