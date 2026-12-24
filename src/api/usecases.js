// 用例與代碼反查 API（docs/design/code-knowledge-usecases.md §14、docs/design/usecase-nesting.md §10），掛在 /api/v1 下。
// 用例是文檔庫的文檔：讀寫權限沿用文檔庫（讀已發布：consumer；讀草稿、寫：contributor；發布按模板判定）。
import { HttpError } from './auth.js';
import { docMessages } from '../store/docs.js';
import { lintDoc } from '../services/doc-lint.js';
import { parseSections } from '../../web/assets/markdown.js';
import { isUsecaseTemplate, USECASE_TEMPLATE, skeleton } from '../store/doc-templates.js';
import {
  parseUsecase, pathStats, normalizePathInput, bodyWithPath, pathJson, traceCard, traceMarkdown, lookupCode, codeRepos, codeUrl,
  settleCandidates, resolvedPaths, resolvedScenarios, usecaseIndex, findCodeObject, isUsecaseDoc, subjectsOfPath, includeCheck, includeTree, usecaseView
} from '../services/usecase.js';
import { waysOf, eventsOf, lanesOf, mermaidOf } from '../../web/assets/usecase-model.js';
import { sequenceFile, wayLabel, mermaidWords, fromName, viaText } from '../../web/assets/usecase-diagram.js';
import { webT } from '../i18n/web.js';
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

/** 場景的文字版：試寫時不用開頁面也能核對每次請求走到哪、停在什麼狀態。 */
function previewText(view, fields, t) {
  const ways = waysOf(view, fields).filter(w => w.kind === 'scenario');
  return ways.map(w => [`${w.name}`, ...w.segs.map((g, i) => `${i + 1}. ${g.time ? `${g.time}｜` : ''}${fromName(g.via, t)} → ${viaText(g.via) || '?'}｜${g.items.map(it => (it.missing ? `${it.key}?` : `${it.key} ${it.s.text}`)).join(' → ')}｜${g.result || '—'}｜${g.state || '—'}${g.done ? ` (${t('業務已完結')})` : ''}`)].join('\n')).join('\n\n') || null;
}
/** 時序圖事件的 JSON：去掉步驟的整份內容，只留編號和一句話（詳情在 /path）。 */
function eventJson({ s, list, uid, incKey, depth, can, branch, silent, open, ...e }) {
  return { ...e, ...(s ? { text: s.text, ...(s.mark ? { mark: s.mark } : {}), ...(s.kind === 'include' ? { usecase: s.usecase.id } : {}) } : {}), ...(e.t === 'ret' && silent ? { silent: true } : {}), ...(e.t === 'end' && open ? { open: true } : {}), ...(list ? { branches: list.map(x => ({ key: x.key, name: x.b.name, events: x.events.filter(y => !y.hidden).map(eventJson) })) } : {}) };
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

/** 寫路徑的 JSON 可以帶的正文部分（POST /usecases 一次寫完時用）。 */
const PATH_PARTS = ['paths', 'scenarios', 'overview', 'preconditions', 'constraints', 'unknowns', 'changes'];
const hasPathParts = b => PATH_PARTS.some(k => b[k] !== undefined);
const isDryRun = req => req.body?.dryRun === true || req.query.dryRun === '1';

/** 人在頁面上看到的時序圖的文字版：每種走法一段 Mermaid 和名稱。 */
function waysJson(view, fields, t) {
  return waysOf(view, fields).map(w => ({ key: w.key, kind: w.kind, ...wayLabel(w, t), ...(w.problems?.length ? { problems: w.problems } : {}) }));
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

  /** 放在哪個文件夾：給了就用；給了領域就放在領域文件夾下的「用例」；都沒有用模板的預設文件夾。t 是寫入中的事務，試寫時沒有，不建立文件夾。 */
  const targetFolder = (body, t = null) => {
    const lib = L();
    const folder = String(body.folder || '').trim();
    if (folder) return folder;
    if (body.domain) {
      let top = [...lib.folders.entries()].find(([p, f]) => !p.includes('/') && f?.domain === body.domain)?.[0];
      // 領域還沒有文件夾（例如新加的 PUR 採購）：按規則參數裡的領域名稱建立頂層文件夾
      const domain = (S().config.domains || []).find(d => d.code === body.domain);
      if (!top && domain) {
        top = lib.findFolder(domain.name) || domain.name;
        if (t && !lib.findFolder(top)) lib.createFolderEntry(t, top, { domain: domain.code });
      }
      if (!top) throw new HttpError(422, tr('沒有領域 {code}：在規則參數裡加上這個領域，或直接給 folder', { code: body.domain }), 'invalid_input');
      return `${top}/用例`;
    }
    return lib.templates.get(usecaseTemplateId())?.defaultFolder || USECASE_TEMPLATE.defaultFolder || '通用';
  };

  /** 寫入前看一眼：體檢、概況、解析好的路徑和場景，以及「頁面會怎麼顯示」（走法清單、場景的文字版）。 */
  const dryRunOf = (doc, meta, markdown, { folder, before = '' }) => {
    // 舊倉庫還沒有用例模板時，試寫不建立模板，只在這次計算裡用內置的
    const lib = L().templates.has(meta.template) ? L() : Object.assign(Object.create(L()), { templates: new Map([...L().templates, [USECASE_TEMPLATE.id, USECASE_TEMPLATE]]) });
    const id = doc?.id || null;
    const parsed = parseUsecase(markdown);
    const stats = pathStats(lib, parsed, { docId: id });
    // 和寫入時一樣，路徑上的主體算作已關聯，執行系統寫進「經過的系統」
    const { subjects, systems } = subjectsOfPath(parsed);
    const known = x => S().subjects.has(x);
    const full = { ...meta, ...(id ? { id } : {}), subjects: [...new Set([...(meta.subjects || []), ...subjects.filter(known)])], fields: { ...(meta.fields || {}), systems: systems.filter(x => S().subjects.get(x)?.type === '系統') } };
    const problems = lintDoc(lib, { id, meta: full, body: markdown, folder }, { phase: 'submit' });
    const view = usecaseView(lib, doc || { id: null }, { meta: full, body: markdown }, { drafts: true, records: doc?.pub?.meta.includes || null });
    const t = webT(currentLocale());
    return {
      problems,
      data: {
        dryRun: true, ...(id ? { id } : {}), markdown, stats, changedSections: changedSections(before, markdown),
        paths: resolvedPaths(lib, parsed, { records: doc?.pub?.meta.includes || null, drafts: true }), scenarios: resolvedScenarios(lib, parsed), nesting: includeCheck(lib, id, parsed),
        preview: { ways: waysJson(view, full.fields, t), text: previewText(view, full.fields, t) }
      }
    };
  };

  r.post('/usecases', contributor, async (req, res) => {
    const body = req.body || {};
    // 一次寫完：帶了 paths、scenarios 等就直接生成正文；寫法不對時不建立任何東西
    if (body.body !== undefined && hasPathParts(body)) throw new HttpError(400, tr('body 和 paths、scenarios 等只能給一種'), 'invalid_input');
    const norm = hasPathParts(body) ? normalizePathInput(body) : null;
    // 只留給了內容的章節，和模板裡必填的（還沒給時留空標題，體檢會指出）
    const composed = () => {
      const tpl = L().templates.get(usecaseTemplateId()) || USECASE_TEMPLATE;
      return bodyWithPath(skeleton({ ...tpl, sections: tpl.sections.filter(s => s.required) }, currentLocale()).replace(/<!--[\s\S]*?-->\n?/g, ''), norm, currentLocale());
    };
    if (isDryRun(req)) {
      const { fields = {}, title = null, summary = null, owner = null, tags = [] } = body;
      const folder = L().findFolder(targetFolder(body)) || null;
      if (folder && title) L().assertUniqueTitle(folder, L().checkTitle(title), null);
      const { data, problems } = dryRunOf(null, { template: usecaseTemplateId() || USECASE_TEMPLATE.id, title, summary, owner, tags, fields, subjects: [], objects: [], related: [], status: '草稿' }, norm ? composed() : String(body.body || ''), { folder });
      return res.json({ data: { ...data, folder: targetFolder(body) }, problems });
    }
    const out = await tx(req, docMessages.usecaseCreate, t => {
      const lib = L();
      const tpl = lib.usecaseTemplate(t);
      const folder = targetFolder(body, t);
      // 「某文件夾/用例」：上層存在時，智能體也可以建立（預設模板是用例）
      const parts = folder.split('/');
      if (!lib.findFolder(folder) && parts.length > 1 && parts[parts.length - 1] === '用例' && lib.findFolder(parts.slice(0, -1).join('/'))) lib.createFolderEntry(t, `${lib.findFolder(parts.slice(0, -1).join('/'))}/用例`, { defaultTemplate: tpl.id });
      const text = norm ? composed() : body.body;
      const made = lib.create(t, { ...body, body: text, template: tpl.id, folder: lib.findFolder(folder) || folder }, req.principal);
      return norm ? { ...made, stats: pathStats(lib, parseUsecase(text), { docId: made.id }) } : made;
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
    res.json({ data: { id: doc.id, side: e === doc.draft ? 'draft' : 'published', etag: e.etag, title: e.meta.title, summary: e.meta.summary || null, fields: e.meta.fields || {}, ...pathJson(parsed), stats: pathStats(L(), parsed, { docId: doc.id }) } });
  });

  // 時序圖：和頁面上同一張。format=svg|mermaid|json；way 是走法的 key（s1、main、2a、all），不給時取第一種
  r.get('/usecases/:id/sequence', consumer, (req, res) => {
    const doc = usecaseDoc(req.params.id);
    const draft = req.query.draft === '1' || (!doc.pub && L().canSeeDrafts(req.principal));
    if (draft) needDrafts(req);
    const e = draft ? doc.draft || doc.pub : doc.pub;
    if (!e) throw new HttpError(404, tr('{id} 還沒有發布：加 draft=1 讀草稿', { id: doc.id }), 'not_found');
    const format = String(req.query.format || 'json');
    if (!['svg', 'mermaid', 'json'].includes(format)) throw new HttpError(400, tr('{field} 必須為 {values}', { field: 'format', values: 'svg / mermaid / json' }), 'invalid_input');
    const view = usecaseView(L(), doc, e, { drafts: L().canSeeDrafts(req.principal) });
    const fields = e.meta.fields || {};
    const t = webT(currentLocale());
    const ways = waysOf(view, fields);
    const way = req.query.way ? ways.find(w => w.key === String(req.query.way)) : ways[0];
    if (!way) throw new HttpError(404, tr('沒有走法 {way}；可用：{list}', { way: req.query.way, list: ways.map(w => w.key).join(', ') }), 'not_found');
    // 子用例預設收起成一框，expand=1 展開到底；分支總是展開
    const isOpen = () => req.query.expand === '1';
    if (format === 'svg') {
      const width = Math.min(2400, Math.max(480, Number(req.query.width) || 960));
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      return res.type('image/svg+xml; charset=utf-8').send(sequenceFile(view, way, { t, title: e.meta.title, width, ids: req.query.ids === '1', isOpen }));
    }
    const mermaid = mermaidOf(view, way, mermaidWords(t), { isOpen });
    if (format === 'mermaid') return res.type('text/plain; charset=utf-8').send(mermaid);
    res.json({ data: { id: doc.id, side: e === doc.draft ? 'draft' : 'published', etag: e.etag, ways: waysJson(view, fields, t), way: way.key, lanes: lanesOf(way, view).lanes, requests: way.segs.map((g, i) => ({ n: i + 1, name: g.name || null, time: g.time || null, events: eventsOf(view, way, i, { isOpen, altOpen: () => true }).filter(x => !x.hidden).map(eventJson) })), mermaid } });
  });

  // JSON → 草稿：只改給了的部分（主路徑和分支、場景、規則與約束、已知未知、標題、摘要、欄位），其他不動；必須帶讀到的 etag；
  // dryRun 只返回生成的 Markdown、體檢、差異和頁面會怎麼顯示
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
    // 欄位按鍵合併：只給 result 就只改結果。標題、摘要、欄位可以和路徑一起改，也可以單獨改
    const metaPatch = {};
    for (const k of ['title', 'summary']) if (body[k] !== undefined) metaPatch[k] = body[k];
    if (body.fields !== undefined) {
      if (!body.fields || typeof body.fields !== 'object' || Array.isArray(body.fields)) throw new HttpError(400, tr('fields 必須是對象'), 'invalid_input');
      metaPatch.fields = { ...(base.meta.fields || {}), ...body.fields };
    }
    const markdown = Object.keys(metaPatch).length && !hasPathParts(body) ? base.body : bodyWithPath(base.body, normalizePathInput(body), currentLocale());
    if (isDryRun(req)) {
      const { data, problems } = dryRunOf(doc, { ...base.meta, ...metaPatch }, markdown, { folder: lib.folderOf(doc), before: base.body });
      return res.json({ data: { ...data, etag: base.etag }, problems });
    }
    const stats = pathStats(lib, parseUsecase(markdown), { docId: doc.id });
    const changes = changedSections(base.body, markdown);
    const out = await tx(req, docMessages.usecasePath, t => {
      const r0 = lib.saveDraft(t, doc.id, { ...metaPatch, etag: doc.draft ? doc.draft.etag : doc.pub.etag, body: markdown }, req.principal);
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
    const view = usecaseView(L(), doc || { id: null }, { meta: { fields: {}, includes: null }, body: String(b.body || '') }, { drafts: true, records: doc?.pub?.meta.includes || null });
    res.json({ data: { paths: view.paths, scenarios: view.scenarios, scenarioText: !!parsed.scenarioText, children: view.children, sections: view.sections, stats: pathStats(L(), parsed, { docId: b.id || null }), constraints: parsed.constraints, unknowns: parsed.unknowns, nesting: includeCheck(L(), doc ? doc.id : null, parsed) } });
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

  // 登記或修改一個代碼倉庫：沒登記的倉庫會讓用例發布不了（U3），所以負責人和持 docs:manage 的智能體金鑰也能登記
  r.put('/code/repos/:name', contributor, async (req, res) => {
    const out = await tx(req, docMessages.codeRepo, t => L().upsertCodeRepo(t, req.params.name, req.body || {}, req.principal));
    res.status(out.result.created ? 201 : 200).json({ data: out.result, warnings: out.warnings, commit: out.commit });
  });

  r.get('/code/object', consumer, (req, res) => {
    const o = findCodeObject(S(), String(req.query.locator || '').trim());
    res.json({ data: o ? { id: o.id, name: o.name, kind: o.kind, locator: o.locator } : null });
  });
}
