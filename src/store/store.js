// 知識庫存儲：以 Git 倉庫中的 YAML 檔案為唯一事實來源，記憶體中維護索引。
// 每個寫入操作 = 一個事務 = 一次 Git 提交（作者為提交知識的人、智能體或管道）。
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import YAML from 'yaml';
import {
  SUBJECT_TYPES, RELATION_TYPES, ASSERTION_TYPES, OBJECT_CATEGORIES, OBJECT_STATUS, ACTION_KINDS, PIPELINE_TYPES,
  DEFAULT_EXPIRY_DAYS, DEFAULT_DOMAINS, LEVEL_INFO, LEVEL_RANK, ID_PREFIX, kindOfId, maxLevel, hasScope, CONFIRM_SCOPES, confirmScopesOf,
  SCOPE_REGISTER_ACTIONS, canDelegateRegister, WRITE_KIND, SCOPE_PUBLISH_WRITE, canPublishWrite, parseImportance
} from './model.js';
import {
  RuleError, normalizeValidity, hasEvidence, sourceOf, capSubmittedLevel, transition, setPending, clearPending,
  demoteToL1, promoteToL0, invalidate, addDays, isExpired
} from './validity.js';
import { tr, tk } from '../i18n/index.js';
import { normalizeRpaBaseUrl, normalizePipelineRpa, normalizeRpaAction, actionHash, reviewScope, operationProblem, openInputs } from './rpa.js';
import { hasStructure } from './structure.js';
import { isContract, isLongText, hasContract } from './input-contract.js';
import { normalizeCallerInputs, normalizeResult, normalizeFetchExtras, inputRefs } from './fetch-spec.js';
import { WritePolicy } from './write-policy.js';
import { normalizeWriteAction, pipelineDigest } from './write-action.js';
import { looksLikeWriteSql } from './write-sql.js';
import { DocLibrary, DOCS_README } from './docs.js';
import { BUILTIN_TEMPLATES, upgradeTemplate } from './doc-templates.js';
import { normalizeCodeRepos } from '../services/usecase.js';
import { derived, querySubjects, subjectFacets, similarSubjects, importanceValue } from './subject-query.js';
import { normalizeService } from './qa-services.js';

const DIRS = {
  subject: 'subjects',
  object: 'objects',
  relation: 'relations',
  action: 'actions',
  pipeline: 'pipelines',
  conflict: 'governance/conflicts',
  feedback: 'governance/feedback',
  gap: 'governance/gaps',
  template: 'doc-templates',
  // 對外問答服務的設定（docs/design/public-qa.md §4）：訪問碼和對話記錄不在這裡（本地）
  qaService: 'qa-services'
};
const COLLECTION = { subject: 'subjects', object: 'objects', relation: 'relations', action: 'actions', pipeline: 'pipelines', conflict: 'conflicts', feedback: 'feedback', gap: 'gaps', template: 'docTemplates', qaService: 'qaServices' };

const nowIso = () => new Date().toISOString();
// 審閱版本：條目內容（含有效性與歷史）的 SHA-256。按寫入倉庫時的形態計算（去掉空值、鍵排序），
// 所以從磁碟重新載入（事務回滾、拉取遠端）後不變，只有內容真的變了才變。
const canonical = v => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));
const reviewVersion = item => createHash('sha256').update(canonical(compact(item))).digest('hex');
const clean = v => (typeof v === 'string' ? v.trim() : v);
/** 授權確認只疊加在「智能體 + 貢獻者」金鑰上，不新增類型或角色；持有任一確認權限（斷言、關係、綁定）就走授權路徑。 */
const canDelegateConfirm = p => p?.kind === 'agent' && p.role === 'contributor' && confirmScopesOf(p).length > 0;
const ITEM_KIND_LABEL = { assertion: tk('斷言'), relation: tk('關係'), binding: tk('綁定') };
/** Action 審閱版本裡算的部分：寫入後生效的設定（不含時間、審計欄位；只讀確認只看是否確認；新建時不含預計的 ID）。 */
const actionSpec = (a, creating) => {
  const { updatedAt, change, review, id, convertedFrom, ...rest } = a;
  return { ...rest, ...(creating ? {} : { id }), ...(review ? { review: { readOnly: review.readOnly === true, ...(review.controlledWrite !== undefined ? { controlledWrite: review.controlledWrite === true } : {}) } } : {}), ...(convertedFrom ? { convertedFrom: { kind: convertedFrom.kind } } : {}) };
};
const notFound = (what, id) => new RuleError(tr('找不到{what} {id}', { what: tr(what), id }), 404, 'not_found');

/** 去掉空值再存檔。例外：RPA Action 的映射裡有陣列或對象、或限定了組合時，映射和組合照原樣，[]、{} 和內層的 null 都有意思；
 *  用了契約欄位的調用者入參也照原樣（default: null、schema 裡的 [] 和 {}）。 */
function compact(value) {
  if (Array.isArray(value)) return value.map(compact);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined) continue;
      if (k === 'rpa' && (v.combinations || hasStructure(v.inputs))) {
        const { inputs, combinations, ...rest } = v;
        out[k] = { ...compact(rest), inputs, ...(combinations ? { combinations } : {}) };
        continue;
      }
      if (Array.isArray(v) && v.length === 0 && k !== 'history') continue;
      if (k === 'inputs' && hasContract(v)) {
        out[k] = v.map(d => (isContract(d) ? Object.fromEntries(Object.entries(d).filter(([f, x]) => x !== undefined && !(f === 'label' && x === null))) : compact(d)));
        continue;
      }
      const c = compact(v);
      if (c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).length === 0) continue;
      out[k] = c;
    }
    return out;
  }
  return value;
}

function normalizeText(s) {
  return String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

class Mutex {
  constructor() { this.p = Promise.resolve(); }
  run(fn) {
    const next = this.p.then(fn, fn);
    this.p = next.catch(() => {});
    return next;
  }
}

export class KnowledgeStore {
  constructor({ repo, subdir = 'knowledge', autoPush = true, logger = console, writePolicy = null }) {
    this.repo = repo;
    this.subdir = subdir.replace(/^\/+|\/+$/g, '') || 'knowledge';
    this.autoPush = autoPush;
    this.logger = logger;
    // 受控寫入的可信策略（伺服器上的檔案，不在知識倉庫裡）；沒有設定時沒有任何場景獲批准寫入
    this.writePolicy = writePolicy || new WritePolicy({ logger });
    this.mutex = new Mutex();
    this.lazyDirty = new Set();
    this.pushTimer = null;
    this.pushing = Promise.resolve();
    this.docs = new DocLibrary(this);
    // 寫入計數：每次 t.touch()、事務結束、重新載入時遞增；派生索引（別名、狀態標記）按它快取
    this.gen = 0;
    this.resetMemory();
  }

  get root() {
    return path.join(this.repo.dir, this.subdir);
  }

  resetMemory() {
    this.gen = (this.gen || 0) + 1;
    for (const c of Object.values(COLLECTION)) this[c] = new Map();
    this.assertionIndex = new Map();
    this.bindingIndex = new Map();
    this.counters = new Map();
    this.config = { domains: DEFAULT_DOMAINS, expiryDays: structuredClone(DEFAULT_EXPIRY_DAYS), highFrequencyRatio: 0.2, validationIntervalHours: 24 };
    this.usage = { subjects: {} };
    this.loadErrors = [];
    this.docs?.reset();
  }

  // ---------------------------------------------------------------- 載入與持久化
  async init() {
    await this.repo.init();
    if (this.repo.url) {
      try {
        await this.repo.pull();
      } catch (err) {
        this.logger.warn?.(`[knowledge] ${tr('拉取遠端失敗：{error}', { error: err.message })}`);
      }
    }
    await fs.mkdir(this.root, { recursive: true });
    const readme = path.join(this.root, 'README.md');
    const configFile = path.join(this.root, 'config.yaml');
    let created = false;
    try { await fs.access(readme); } catch { await fs.writeFile(readme, KNOWLEDGE_README); created = true; }
    try { await fs.access(configFile); } catch { await fs.writeFile(configFile, YAML.stringify(this.config, { lineWidth: 0 })); created = true; }
    if (created) {
      const hash = await this.repo.commit('初始化知識倉庫結構', { paths: [this.subdir] });
      if (hash && this.autoPush) this.schedulePush();
    }
    // 文檔庫：倉庫裡還沒有模板目錄時寫入 6 個內置模板、docs/README.md 與「通用」文件夾（一次提交）
    let templatesDir = true;
    try { await fs.access(path.join(this.root, DIRS.template)); } catch { templatesDir = false; }
    if (!templatesDir) {
      for (const tpl of BUILTIN_TEMPLATES) await this.writeFileRel(this.fileOf('template', tpl.id), this.serialize('template', tpl));
      try { await fs.access(path.join(this.root, 'docs', 'README.md')); } catch { await this.writeFileRel('docs/README.md', DOCS_README); }
      try { await fs.access(path.join(this.root, 'docs', '通用')); } catch { await this.writeFileRel('docs/通用/_folder.yaml', YAML.stringify({ description: '不屬於特定領域的文檔：指南、規範、跨域說明' }, { lineWidth: 0 })); }
      const hash = await this.repo.commit('初始化文檔模板', { paths: [this.subdir] });
      if (hash && this.autoPush) this.schedulePush();
    }
    await this.load();
    return this;
  }

  async readYamlDir(dir) {
    const full = path.join(this.root, dir);
    let names = [];
    try { names = await fs.readdir(full); } catch { return []; }
    const out = [];
    for (const name of names.filter(n => n.endsWith('.yaml') || n.endsWith('.yml')).sort()) {
      const file = path.join(dir, name);
      try {
        const doc = YAML.parse(await fs.readFile(path.join(this.root, file), 'utf8'));
        if (doc && typeof doc === 'object' && doc.id) out.push(doc);
        else this.loadErrors.push({ file, error: tr('缺少 id 欄位') });
      } catch (err) {
        this.loadErrors.push({ file, error: err.message });
      }
    }
    return out;
  }

  async load() {
    this.resetMemory();
    try {
      const cfg = YAML.parse(await fs.readFile(path.join(this.root, 'config.yaml'), 'utf8')) || {};
      this.config = {
        ...this.config,
        ...cfg,
        expiryDays: {
          assertion: { ...DEFAULT_EXPIRY_DAYS.assertion, ...(cfg.expiryDays?.assertion || {}) },
          relation: { ...DEFAULT_EXPIRY_DAYS.relation, ...(cfg.expiryDays?.relation || {}) },
          binding: { ...DEFAULT_EXPIRY_DAYS.binding, ...(cfg.expiryDays?.binding || {}) }
        },
        domains: Array.isArray(cfg.domains) && cfg.domains.length ? cfg.domains : DEFAULT_DOMAINS
      };
    } catch { /* 使用預設 */ }
    try {
      this.usage = YAML.parse(await fs.readFile(path.join(this.root, 'stats/usage.yaml'), 'utf8')) || { subjects: {} };
      this.usage.subjects ||= {};
    } catch { this.usage = { subjects: {} }; }

    for (const [kind, dir] of Object.entries(DIRS)) {
      for (const doc of await this.readYamlDir(dir)) {
        if (kind === 'subject') {
          doc.assertions = (doc.assertions || []).map(a => ({ ...a, validity: normalizeValidity(a.validity) }));
          doc.bindings = (doc.bindings || []).map(b => ({ ...b, validity: normalizeValidity(b.validity) }));
          doc.tags ||= [];
          doc.ownerIds ||= [];
          if (doc.importance !== undefined) doc.importance = parseImportance(doc.importance) || null; // 直接改 Git 檔案寫錯的等級當作沒有評級
          for (const a of doc.assertions) this.assertionIndex.set(a.id, doc.id);
          for (const b of doc.bindings) this.bindingIndex.set(b.id, doc.id);
        }
        if (kind === 'relation') doc.validity = normalizeValidity(doc.validity);
        if (kind === 'object') doc.actionIds ||= [];
        if (kind === 'template') { doc.fields ||= []; doc.sections ||= []; upgradeTemplate(doc); }
        if (kind === 'qaService') normalizeService(doc);
        this[COLLECTION[kind]].set(doc.id, doc);
        this.bumpCounter(doc.id);
        if (kind === 'subject') {
          for (const a of doc.assertions) this.bumpCounter(a.id);
          for (const b of doc.bindings) this.bumpCounter(b.id);
        }
      }
    }
    await this.docs.load();
  }

  bumpCounter(id) {
    const m = /^(.*)-(\d+)$/.exec(id || '');
    if (!m) return;
    const n = Number(m[2]);
    if (n > (this.counters.get(m[1]) || 0)) this.counters.set(m[1], n);
  }

  nextId(prefix) {
    const n = (this.counters.get(prefix) || 0) + 1;
    this.counters.set(prefix, n);
    return `${prefix}-${String(n).padStart(4, '0')}`;
  }

  /** 下一個 ID（不佔用）：dryRun 預告用。 */
  peekId(prefix) {
    return `${prefix}-${String((this.counters.get(prefix) || 0) + 1).padStart(4, '0')}`;
  }

  fileOf(kind, id) {
    return path.join(DIRS[kind], `${id}.yaml`);
  }

  serialize(kind, doc) {
    let body = doc;
    if (kind === 'subject') {
      const { level, ...rest } = doc;
      body = rest;
    }
    return YAML.stringify(compact(body), { lineWidth: 0 });
  }

  async writeFileRel(rel, content) {
    const full = path.join(this.root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }

  /** 刪除倉庫內的檔案，並清掉因此變空的上層目錄（不越過 docs/）。 */
  async removeFileRel(rel) {
    const full = path.join(this.root, rel);
    await fs.rm(full, { force: true });
    let dir = path.dirname(full);
    const stop = path.join(this.root, 'docs');
    while (dir.startsWith(stop + path.sep)) {
      try { await fs.rmdir(dir); } catch { break; }
      dir = path.dirname(dir);
    }
  }

  async persist(t) {
    for (const key of t.touched) {
      const [kind, id] = key.split(':');
      const doc = this[COLLECTION[kind]].get(id);
      if (doc) await this.writeFileRel(this.fileOf(kind, id), this.serialize(kind, doc));
    }
    for (const key of t.removed) {
      const [kind, id] = key.split(':');
      await fs.rm(path.join(this.root, this.fileOf(kind, id)), { force: true });
    }
    // 文檔庫的動態路徑：先寫後刪（同一事務內的移動在一次提交中完成，Git 識別為重命名）
    for (const [rel, content] of t.rawWrites) await this.writeFileRel(rel, content);
    for (const rel of t.rawRemoves) await this.removeFileRel(rel);
    if (t.configChanged) await this.writeFileRel('config.yaml', YAML.stringify(this.config, { lineWidth: 0 }));
    await this.writeLazy();
  }

  async writeLazy() {
    for (const key of this.lazyDirty) {
      if (key === 'usage') await this.writeFileRel('stats/usage.yaml', YAML.stringify(this.usage, { lineWidth: 0 }));
      else {
        const [kind, id] = key.split(':');
        const doc = this[COLLECTION[kind]].get(id);
        if (doc) await this.writeFileRel(this.fileOf(kind, id), this.serialize(kind, doc));
      }
    }
    this.lazyDirty.clear();
  }

  /** 還沒寫進檔案的統計和缺口（每 30 秒寫一次）。 */
  snapshotLazy() {
    const out = [];
    for (const key of this.lazyDirty) {
      const [kind, id] = key.split(':');
      const doc = key === 'usage' ? this.usage : this[COLLECTION[kind]].get(id);
      if (doc) out.push([key, structuredClone(doc)]);
    }
    return out;
  }

  /** 事務失敗後重新載入，放回還沒寫進檔案的統計和缺口：它們和這次修改無關，丟了編號還會給別的缺口用。 */
  restoreLazy(snapshot) {
    for (const [key, doc] of snapshot) {
      if (key === 'usage') this.usage = doc;
      else {
        this[COLLECTION[key.split(':')[0]]].set(doc.id, doc);
        this.bumpCounter(doc.id);
      }
      this.lazyDirty.add(key);
    }
  }

  /**
   * 執行一個寫入事務。fn 只修改記憶體並以 t.touch() 標記；成功後寫檔並提交。
   * 任何錯誤都會丟棄記憶體修改並從磁碟重新載入。
   */
  tx(principal, message, fn) {
    return this.mutex.run(async () => {
      const t = {
        touched: new Set(),
        removed: new Set(),
        warnings: [],
        configChanged: false,
        rawWrites: new Map(),
        rawRemoves: new Set(),
        touch: (kind, id) => { t.touched.add(`${kind}:${id}`); this.gen++; },
        remove: (kind, id) => { t.removed.add(`${kind}:${id}`); t.touched.delete(`${kind}:${id}`); this.gen++; },
        writeRaw: (rel, content) => { t.rawWrites.set(rel, content); t.rawRemoves.delete(rel); },
        removeRaw: rel => { t.rawRemoves.add(rel); t.rawWrites.delete(rel); },
        warn: w => t.warnings.push(w)
      };
      let result;
      const lazy = this.snapshotLazy();
      this.gen++;
      try {
        result = await fn(t);
      } catch (err) {
        await this.load();
        this.restoreLazy(lazy);
        throw err;
      } finally {
        this.gen++;
      }
      try {
        await this.persist(t);
      } catch (err) {
        await this.revertWorkingTree();
        this.restoreLazy(lazy);
        throw err;
      }
      const src = sourceOf(principal);
      const commit = await this.repo.commit(typeof message === 'function' ? message(result) : message, {
        authorName: src.name || src.id,
        authorEmail: `${src.id}@${src.kind}.knowledge`,
        paths: [this.subdir]
      });
      if (commit && this.autoPush) this.schedulePush();
      return { result, commit, warnings: t.warnings };
    });
  }

  async revertWorkingTree() {
    if (await this.repo.hasCommits()) {
      await this.repo.git(['checkout', 'HEAD', '--', this.subdir]).catch(() => {});
      await this.repo.git(['clean', '-fdq', '--', this.subdir]).catch(() => {});
    }
    await this.load();
  }

  schedulePush() {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => {
      this.pushing = this.pushing.then(() => this.repo.push()).catch(err => this.logger.warn?.(`[knowledge] ${tr('推送失敗：{error}', { error: err.message })}`));
    }, 300);
  }

  async flushPush() {
    clearTimeout(this.pushTimer);
    if (!this.repo.url) return;
    this.pushing = this.pushing.then(() => this.repo.push());
    return this.pushing;
  }

  /** 提交使用統計、知識缺口等低頻但頻繁累積的變更。 */
  flushLazy(message = '更新使用統計與知識缺口') {
    return this.mutex.run(async () => {
      if (!this.lazyDirty.size) return null;
      await this.writeLazy();
      const hash = await this.repo.commit(message, { paths: [this.subdir] });
      if (hash && this.autoPush) this.schedulePush();
      return hash;
    });
  }

  /** 從遠端拉取（例如有人直接在 Git 中編輯了知識），有變化則重新載入。 */
  sync() {
    return this.mutex.run(async () => {
      await this.writeLazy();
      await this.repo.commit('更新使用統計與知識缺口', { paths: [this.subdir] });
      const changed = await this.repo.pull();
      if (changed) await this.load();
      if (this.repo.url) await this.repo.push().catch(() => {});
      return { changed, status: this.repo.status };
    });
  }

  // ---------------------------------------------------------------- 查詢
  subjectLevel(subject) {
    const levels = (subject.bindings || []).filter(b => b.validity.level !== 'E1').map(b => b.validity.level);
    return maxLevel(levels) || 'L2';
  }

  getSubject(id) {
    const s = this.subjects.get(id);
    if (!s) throw notFound(tk('主體'), id);
    return s;
  }

  getObject(id) {
    const o = this.objects.get(id);
    if (!o) throw notFound(tk('客體'), id);
    return o;
  }

  /** 按 ID 取得帶有效性的條目（綁定、斷言、關係）。 */
  getItem(id) {
    const kind = kindOfId(id);
    if (kind === 'assertion') {
      const sid = this.assertionIndex.get(id);
      const subject = sid && this.subjects.get(sid);
      const item = subject?.assertions.find(a => a.id === id);
      if (!item) throw notFound(tk('斷言'), id);
      return { kind, item, subject };
    }
    if (kind === 'binding') {
      const sid = this.bindingIndex.get(id);
      const subject = sid && this.subjects.get(sid);
      const item = subject?.bindings.find(b => b.id === id);
      if (!item) throw notFound(tk('綁定'), id);
      return { kind, item, subject };
    }
    if (kind === 'relation') {
      const item = this.relations.get(id);
      if (!item) throw notFound(tk('關係'), id);
      return { kind, item, subject: this.subjects.get(item.from) };
    }
    throw new RuleError(tr('{id} 不是帶有效性的條目（只有綁定 B-、斷言 A-、關係 R- 帶有效性）', { id }), 400, 'not_validity_item');
  }

  touchItem(t, ref) {
    if (ref.kind === 'relation') t.touch('relation', ref.item.id);
    else t.touch('subject', ref.subject.id);
  }

  subjectSummary(s) {
    if (!s) return null;
    return { id: s.id, name: s.name, type: s.type, domain: s.domain, level: s.type === '別名' ? null : this.subjectLevel(s) };
  }

  /** 別名指向的規範主體（走派生索引，不再每次掃描全部關係）。 */
  aliasTargets(aliasSubject) {
    return [...(derived(this).aliasTargets.get(aliasSubject.id) || [])];
  }

  aliasesOf(subjectId) {
    const d = derived(this);
    return (d.aliasesOf.get(subjectId) || []).map(x => {
      const targets = d.aliasTargets.get(x.id) || [];
      return { id: x.id, name: this.subjects.get(x.id)?.name, relationId: x.relationId, level: x.level, ambiguous: targets.length > 1, targets: [...targets] };
    });
  }

  actionsForSubject(subject) {
    const ids = new Set();
    for (const b of subject.bindings || []) {
      if (b.validity.level === 'E1') continue;
      const obj = this.objects.get(b.objectId);
      if (!obj || obj.status === '下線') continue;
      for (const aid of obj.actionIds || []) ids.add(aid);
    }
    return [...ids].map(id => this.actions.get(id)).filter(Boolean);
  }

  /** 寫入 Action 不掛在客體上：掛了會出現在問答的知識卡和校驗候選裡。 */
  assertAttachable(actionIds) {
    const id = (actionIds || []).find(a => this.actions.get(a)?.kind === WRITE_KIND);
    if (id) throw new RuleError(tr('寫入 Action {id} 不能掛到客體上：它只能經執行接口使用', { id }), 422, 'write_action');
  }

  /** 掛了這個 Action、在用的客體（取值時用來確定 {locator.x} 從哪個客體取）。 */
  attachedObjects(actionId) {
    return [...this.objects.values()].filter(o => o.status !== '下線' && (o.actionIds || []).includes(actionId));
  }

  /** 主體經有效綁定能用的取值 Action：[{ action, objectId }]（同一個 Action 掛在多個客體上時各一項）。 */
  fetchCandidatesFor(subject) {
    const out = [];
    for (const b of subject.bindings || []) {
      if (b.validity.level === 'E1') continue;
      const obj = this.objects.get(b.objectId);
      if (!obj || obj.status === '下線') continue;
      for (const aid of obj.actionIds || []) {
        const a = this.actions.get(aid);
        if (a?.kind === '取值' && a.enabled !== false && !out.some(x => x.action.id === aid && x.objectId === obj.id)) out.push({ action: a, objectId: obj.id, subjectId: subject.id });
      }
    }
    return out;
  }

  /** 客體綁定的規範主體（格式命中時用來帶出口徑和規則）。 */
  subjectsOfObject(objectId) {
    const out = [];
    for (const s of this.subjects.values()) if (s.type !== '別名' && (s.bindings || []).some(b => b.objectId === objectId && b.validity.level !== 'E1')) out.push(s.id);
    return out;
  }

  /**
   * 轉換種類前的影響（設計 §9.1）：references 是校驗記錄裡記著這個 Action 的條目（evidence.actionId、lastCheck.actionId，記錄不改）；
   * validatedBy 是目前靠它校驗的條目（轉成取值後要另配校驗 Action，或由負責人確認續期）。
   */
  actionImpact(actionId) {
    const references = [];
    const validatedBy = [];
    for (const ref of this.allValidityItems()) {
      const v = ref.item.validity;
      if (v.evidence?.actionId === actionId || v.lastCheck?.actionId === actionId) references.push(ref.item.id);
      if (v.level !== 'E1' && this.findValidateAction(ref)?.action.id === actionId) validatedBy.push(ref.item.id);
    }
    return { references, validatedBy };
  }

  /** 舊接口：按單值條件列出主體（只返回當前頁的行）。新的多值篩選、聯動計數見 querySubjects / subjectFacets。 */
  listSubjects({ q, type, domain, level, limit = 500 } = {}) {
    return querySubjects(this, { q, type, domain, level, limit }).rows;
  }

  /** 主體工作台的列表：多值篩選、狀態標記、視圖、排序與分頁；返回 { rows, total, offset, limit }。 */
  querySubjects(params, opts) {
    return querySubjects(this, params, opts);
  }

  subjectFacets(params, opts) {
    return subjectFacets(this, params, opts);
  }

  similarSubjects(name, opts) {
    return similarSubjects(this, name, opts);
  }

  /** 條目的審閱版本：審閱後內容有變（例如被改寫或重新定級）時批量確認會被拒絕。 */
  reviewVersion(item) {
    return reviewVersion(item);
  }

  listAssertions({ level, type, subjectId, q, pending } = {}) {
    const out = [];
    const nq = q ? String(q).toLowerCase() : '';
    for (const s of this.subjects.values()) {
      if (subjectId && s.id !== subjectId) continue;
      for (const a of s.assertions) {
        if (level && a.validity.level !== level) continue;
        if (type && a.type !== type) continue;
        if (pending && !a.validity.pending) continue;
        if (nq && !`${a.id} ${a.content} ${s.name}`.toLowerCase().includes(nq)) continue;
        out.push({ ...a, subject: this.subjectSummary(s), reviewVersion: reviewVersion(a) });
      }
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  listRelations({ type, level, subjectId } = {}) {
    return [...this.relations.values()]
      .filter(r => (!type || r.type === type) && (!level || r.validity.level === level) && (!subjectId || r.from === subjectId || r.to === subjectId))
      .map(r => ({ ...this.relationView(r), reviewVersion: reviewVersion(r) }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  relationView(r) {
    return { ...r, fromSubject: this.subjectSummary(this.subjects.get(r.from)), toSubject: this.subjectSummary(this.subjects.get(r.to)) };
  }

  listObjects({ category, status, q } = {}) {
    const nq = q ? String(q).toLowerCase() : '';
    return [...this.objects.values()]
      .filter(o => (!category || o.category === category) && (!status || o.status === status) && (!nq || `${o.id} ${o.name} ${o.locator || ''}`.toLowerCase().includes(nq)))
      .map(o => ({ ...o, boundSubjects: this.bindingsOfObject(o.id).map(({ subject, binding }) => ({ ...this.subjectSummary(subject), bindingId: binding.id, bindingLevel: binding.validity.level })) }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  bindingsOfObject(objectId) {
    const out = [];
    for (const s of this.subjects.values()) for (const b of s.bindings) if (b.objectId === objectId) out.push({ subject: s, binding: b });
    return out;
  }

  /** 結構化知識卡：智能體消費的核心數據結構。 */
  card(subjectId, { includeHistory = false, indirect = false } = {}) {
    const s = this.getSubject(subjectId);
    const strip = v => (includeHistory ? v : { ...v, history: undefined });
    const levelUsage = lvl => LEVEL_INFO[lvl]?.usage;
    if (s.type === '別名') {
      const targets = this.aliasTargets(s).map(id => this.subjectSummary(this.subjects.get(id)));
      return {
        subject: { id: s.id, name: s.name, type: s.type, domain: s.domain, definition: s.definition || null },
        alias: { targets, ambiguous: targets.length > 1, guidance: targets.length > 1 ? tr('別名多義：必須先消歧或向用戶確認指哪一個規範主體') : tr('請改用規範主體取知識') }
      };
    }
    const bindings = s.bindings.map(b => ({ id: b.id, level: b.validity.level, usage: levelUsage(b.validity.level), object: this.objects.get(b.objectId) || { id: b.objectId, missing: true }, note: b.note, validity: strip(b.validity) }));
    const assertions = s.assertions.map(a => ({ id: a.id, type: a.type, content: a.content, structured: a.structured || null, level: a.validity.level, usage: levelUsage(a.validity.level), replacedBy: a.validity.replacedBy || null, invalidReason: a.validity.invalidReason || null, validity: strip(a.validity) }));
    const rel = r => ({ id: r.id, type: r.type, note: r.note ?? null, level: r.validity.level, usage: levelUsage(r.validity.level), from: this.subjectSummary(this.subjects.get(r.from)), to: this.subjectSummary(this.subjects.get(r.to)), validity: strip(r.validity) });
    const actions = this.actionsForSubject(s).map(a => ({ id: a.id, name: a.name, kind: a.kind, inputs: a.inputs || [], output: a.output || null, description: a.description || null, ...(a.kind === '取值' ? { enabled: a.enabled !== false, rpa: !!a.rpa, answers: a.answers || null, result: a.result ? { shape: a.result.shape, fields: (a.result.fields || []).map(f => ({ name: f.name, label: f.label, unit: f.unit })) } : null } : {}) }));
    return {
      subject: { id: s.id, name: s.name, type: s.type, domain: s.domain, definition: s.definition, owner: s.owner, ownerIds: s.ownerIds || [], level: this.subjectLevel(s), levelNote: tr('綜合層級 = 所有有效客體綁定中的最高層級；沒有有效綁定時為 L2'), importance: s.importance || null, errorCost: s.errorCost ?? 3, expiryDays: s.expiryDays ?? null, tags: s.tags || [], updatedAt: s.updatedAt },
      aliases: this.aliasesOf(s.id),
      bindings,
      assertions,
      relations: {
        outgoing: [...this.relations.values()].filter(r => r.from === s.id).map(rel),
        incoming: [...this.relations.values()].filter(r => r.to === s.id && r.type !== '別名').map(rel)
      },
      actions,
      documents: this.docs.documentsFor(s.id),
      usecases: this.docs.usecasesFor(s.id, { indirect }),
      dynamicValueNote: actions.some(a => a.kind === '取值') ? tr('動態值不作為知識存儲；回答數量、狀態等動態值時必須調用取值 Action') : null,
      levels: LEVEL_INFO
    };
  }

  graph({ domain, types, relationTypes, levels, focus, depth = 2, includeAliases = true, includeE1 = false } = {}) {
    let subjectIds;
    const relOk = r => (!relationTypes?.length || relationTypes.includes(r.type)) && (!levels?.length || levels.includes(r.validity.level)) && (includeE1 || r.validity.level !== 'E1') && (includeAliases || r.type !== '別名');
    if (focus) {
      this.getSubject(focus);
      subjectIds = new Set([focus]);
      let frontier = [focus];
      for (let d = 0; d < depth; d++) {
        const next = [];
        for (const r of this.relations.values()) {
          if (!relOk(r)) continue;
          for (const [a, b] of [[r.from, r.to], [r.to, r.from]]) if (frontier.includes(a) && !subjectIds.has(b)) { subjectIds.add(b); next.push(b); }
        }
        frontier = next;
      }
    } else subjectIds = new Set(this.subjects.keys());
    const nodes = [...subjectIds]
      .map(id => this.subjects.get(id))
      .filter(s => s && (!domain || s.domain === domain || s.id === focus) && (!types?.length || types.includes(s.type)) && (includeAliases || s.type !== '別名'))
      .map(s => ({ id: s.id, name: s.name, type: s.type, domain: s.domain, level: s.type === '別名' ? null : this.subjectLevel(s), usage: this.usage.subjects[s.id]?.count || 0, assertions: s.assertions.length }));
    const ids = new Set(nodes.map(n => n.id));
    const edges = [...this.relations.values()].filter(r => relOk(r) && ids.has(r.from) && ids.has(r.to)).map(r => ({ id: r.id, from: r.from, to: r.to, type: r.type, note: r.note ?? null, level: r.validity.level }));
    return { nodes, edges };
  }

  /** 術語解析：在文本中找出主體名稱或別名（最長匹配），別名解析為規範主體。 */
  resolveTerms(text) {
    const lower = String(text || '').toLowerCase();
    const hits = [];
    for (const s of this.subjects.values()) {
      for (const term of [s.name, s.id]) {
        if (!term) continue;
        const t = term.toLowerCase();
        let from = 0;
        let idx;
        while ((idx = lower.indexOf(t, from)) !== -1) {
          // 拉丁字母術語需要詞邊界，避免 "ATP" 命中 "ATPX"。
          const before = lower[idx - 1];
          const after = lower[idx + t.length];
          const latin = /^[a-z0-9_-]+$/i.test(t);
          if (!latin || ((!before || !/[a-z0-9]/i.test(before)) && (!after || !/[a-z0-9]/i.test(after)))) hits.push({ start: idx, end: idx + t.length, term: text.substr(idx, t.length), subject: s });
          from = idx + 1;
        }
      }
    }
    hits.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
    const taken = [];
    const kept = [];
    for (const h of hits) {
      if (taken.some(([s, e]) => h.start < e && h.end > s)) continue;
      taken.push([h.start, h.end]);
      kept.push(h);
    }
    kept.sort((a, b) => a.start - b.start);
    const canonical = [];
    const ambiguous = [];
    const aliasHits = [];
    for (const h of kept) {
      if (h.subject.type === '別名') {
        const targets = this.aliasTargets(h.subject);
        aliasHits.push({ term: h.term, aliasId: h.subject.id, targets });
        if (targets.length > 1) ambiguous.push({ term: h.term, aliasId: h.subject.id, candidates: targets.map(id => this.subjectSummary(this.subjects.get(id))) });
        else if (targets.length === 1 && !canonical.includes(targets[0])) canonical.push(targets[0]);
      } else if (!canonical.includes(h.subject.id)) canonical.push(h.subject.id);
    }
    return { canonical, ambiguous, aliasHits, matches: kept.map(h => ({ term: h.term, id: h.subject.id, type: h.subject.type, start: h.start, end: h.end })) };
  }

  // ---------------------------------------------------------------- 有效期
  expiryDaysFor(kind, item, subject) {
    if (subject?.expiryDays) return Number(subject.expiryDays);
    const cfg = this.config.expiryDays;
    if (kind === 'assertion') return cfg.assertion[item.type] ?? 90;
    if (kind === 'relation') return cfg.relation[item.type] ?? 90;
    if (kind === 'binding') return cfg.binding[this.objects.get(item.objectId)?.category] ?? 90;
    return 90;
  }

  allValidityItems() {
    const out = [];
    for (const s of this.subjects.values()) {
      for (const a of s.assertions) out.push({ kind: 'assertion', item: a, subject: s });
      for (const b of s.bindings) out.push({ kind: 'binding', item: b, subject: s });
    }
    for (const r of this.relations.values()) out.push({ kind: 'relation', item: r, subject: this.subjects.get(r.from) });
    return out;
  }

  // ---------------------------------------------------------------- 權限輔助
  assertCanContribute(principal) {
    if (!principal) throw new RuleError(tr('需要身份驗證'), 401, 'unauthorized');
    if (!principal.isAdmin && !['contributor', 'owner'].includes(principal.role) && principal.kind !== 'pipeline') throw new RuleError(tr('此身份只有消費權限，不能提交知識'), 403, 'forbidden');
  }

  /**
   * 誰能把條目確認為 L0。返回確認方式：
   *   manual     管理員、負責人（人）：原有規則不變（智能體、管道不能晉升；有指定負責人時只有他們能確認）。
   *   delegated  疊加了確認權限的「智能體 + 貢獻者」金鑰，代為執行用戶已授權的確認。權限按種類分開：
   *              assertions:confirm 確認斷言、relations:confirm 確認關係、bindings:confirm 確認客體綁定；
   *              沒有對應權限的種類仍需負責人（403 scope_mismatch），同樣受指定負責人限制。不新增類型或角色。
   *              關係的指定負責人看起點主體（與負責人確認相同）。
   * 請求中的說明（note）只寫入審計，從不參與這裡的判斷。
   */
  confirmMode(principal, ref) {
    if (!principal) throw new RuleError(tr('需要身份驗證'), 401, 'unauthorized');
    if (canDelegateConfirm(principal)) {
      const scope = CONFIRM_SCOPES[ref.kind];
      if (!hasScope(principal, scope)) {
        const held = confirmScopesOf(principal);
        const kinds = Object.keys(CONFIRM_SCOPES).filter(k => held.includes(CONFIRM_SCOPES[k])).map(k => tr(ITEM_KIND_LABEL[k])).join(tr('、'));
        throw new RuleError(tr('這把金鑰只能確認{kinds}（{held}）；{id} 是{kind}，需要負責人確認，或請管理員授予 {scope}', { kinds, held: held.join(', '), id: ref.item.id, kind: tr(ITEM_KIND_LABEL[ref.kind]), scope }), 403, 'scope_mismatch');
      }
      if (ref.subject?.ownerIds?.length && !ref.subject.ownerIds.includes(principal.id)) throw new RuleError(tr('你不是 {id} 的指定負責人', { id: ref.subject.id }), 403, 'forbidden');
      return 'delegated';
    }
    this.assertOwner(principal, ref.subject);
    return 'manual';
  }

  /**
   * 確認前核對（單條與批量共用）：L1、L2 能晉升（E1 不能），且內容必須仍是審閱時的版本（reviewVersion）。
   *   授權確認（delegated）必須附版本；負責人附了版本就核對，沒附時保持原行為。
   *   renew：負責人單條確認、未附版本時，可對 L0 續期（原有行為）。
   * 證據要求在 promoteToL0：L2 通常沒有證據，確認時可在 evidence 中一併提供。
   */
  assertReviewed(ref, version, { mode, renew = false, staleCode = 'stale_item' } = {}) {
    const { id, validity: v } = ref.item;
    if (mode === 'delegated' && (typeof version !== 'string' || !version)) throw new RuleError(tr('授權確認必須附審閱版本 version（讀取接口返回的 reviewVersion）'), 400, 'version_required');
    if (v.level === 'L0' && !(renew && version == null)) throw new RuleError(tr('{id} 已是 L0，不需要再確認', { id }), 409, 'already_confirmed');
    if (v.level === 'E1') throw new RuleError(tr('E1（失效）知識不能晉升；請提交新的知識並指向替代關係'), 409, 'invalid_transition');
    this.assertVersion(ref, version, staleCode);
  }

  assertVersion(ref, version, staleCode = 'stale_item') {
    const { id } = ref.item;
    if (version != null && reviewVersion(ref.item) !== version) {
      throw new RuleError(staleCode === 'stale_assertion' ? tr('斷言 {id} 已變更，請重新整理並核對後再審批', { id }) : tr('{id} 已變更，請重新整理並核對後再確認', { id }), 409, staleCode);
    }
  }

  /**
   * 能否成為（或繼續作為）L0：與誰確認無關的條目本身條件，確認、續期、可確認列表共用。
   *   綁定的客體已下線不能晉升；斷言內容為空不能晉升（沒有陳述就無從驗證）。
   */
  assertPromotable(ref) {
    if (ref.kind === 'binding' && this.objects.get(ref.item.objectId)?.status === '下線') throw new RuleError(tr('客體已下線，綁定不能晉升'), 409, 'object_offline');
    if (ref.kind === 'assertion' && !String(ref.item.content ?? '').trim()) throw new RuleError(tr('斷言 {id} 的內容為空，不能確認為 L0；請先補上內容', { id: ref.item.id }), 409, 'empty_content');
  }

  assertOwner(principal, subject) {
    if (!principal) throw new RuleError(tr('需要身份驗證'), 401, 'unauthorized');
    if (principal.kind === 'agent') throw new RuleError(tr('智能體不能晉升、裁決或判定失效；請由負責人確認或通過 Action 校驗'), 403, 'agent_cannot_promote');
    if (principal.kind === 'pipeline') throw new RuleError(tr('管道只能按校驗結果定級自己同步的知識'), 403, 'forbidden');
    if (!principal.isAdmin && principal.role !== 'owner') throw new RuleError(tr('只有負責人可以執行此操作'), 403, 'forbidden');
    if (!principal.isAdmin && subject?.ownerIds?.length && !subject.ownerIds.includes(principal.id)) throw new RuleError(tr('你不是 {id} 的指定負責人', { id: subject.id }), 403, 'forbidden');
  }

  // ---------------------------------------------------------------- 驗證輔助
  validateEvidence(evidence, t) {
    const e = { objectIds: [], actionId: null, sourceRef: null, ...(evidence || {}) };
    e.objectIds = (Array.isArray(e.objectIds) ? e.objectIds : [e.objectIds]).filter(Boolean).map(String);
    for (const oid of e.objectIds) if (!this.objects.has(oid)) throw new RuleError(tr('證據客體 {id} 不存在；請先登記客體', { id: oid }), 422, 'unknown_object');
    if (e.actionId && !this.actions.has(e.actionId)) throw new RuleError(tr('Action {id} 不存在', { id: e.actionId }), 422, 'unknown_action');
    e.sourceRef = clean(e.sourceRef) || null;
    for (const oid of e.objectIds) if (this.objects.get(oid).status === '下線') t?.warn(tr('證據客體 {id} 已下線', { id: oid }));
    return e;
  }

  buildValidity(input, principal, t) {
    const v = normalizeValidity({});
    v.evidence = this.validateEvidence(input.evidence, t);
    v.invalidReason = clean(input.invalidReason) || null;
    v.replacedBy = clean(input.replacedBy) || null;
    const { level, warnings, method } = capSubmittedLevel({ requested: input.level, principal, validity: v });
    warnings.forEach(w => t.warn(w));
    v.level = level;
    v.method = method;
    v.source = sourceOf(principal);
    v.history = [{ at: nowIso(), from: null, to: level, reason: '提交', by: v.source.id }];
    if (level === 'E1') v.expiresAt = null;
    return v;
  }

  finalizePipelineL0(v, kind, item, subject, principal) {
    if (v.level === 'L0') {
      v.verifiedBy = principal.id;
      v.verifiedAt = nowIso();
      v.expiresAt = addDays(v.verifiedAt, this.expiryDaysFor(kind, item, subject));
    }
  }

  // ---------------------------------------------------------------- 寫操作（在事務內調用）
  createSubject(t, input, principal) {
    this.assertCanContribute(principal);
    const name = clean(input.name);
    if (!name) throw new RuleError(tr('主體名稱必填'), 400, 'invalid_input');
    if (!SUBJECT_TYPES[input.type]) throw new RuleError(tr('主體類型必須為：{list}', { list: Object.keys(SUBJECT_TYPES).join(tr('、')) }), 400, 'invalid_type');
    const dup = [...this.subjects.values()].find(s => s.name.toLowerCase() === name.toLowerCase());
    if (dup) throw new RuleError(tr('名稱「{name}」已被 {id}（{type}）使用；同名概念請用別名或更精確的規範名', { name, id: dup.id, type: dup.type }), 409, 'duplicate_name');
    const domainCode = clean(input.domain) || this.config.domains[0]?.code || 'GEN';
    if (!this.config.domains.some(d => d.code === domainCode)) throw new RuleError(tr('未知領域 {domain}；可用：{list}', { domain: domainCode, list: this.config.domains.map(d => d.code).join(', ') }), 400, 'invalid_domain');
    const importance = importanceValue(input.importance);
    if (importance && input.type === '別名') throw new RuleError(tr('別名不設重要性：請設在它指向的規範主體上'), 400, 'invalid_input');
    if (input.type !== '別名' && !clean(input.definition)) t.warn(tr('建議填寫定義：一句話說明它是什麼、不是什麼'));
    const id = this.nextId(`${ID_PREFIX.subject}-${domainCode}`);
    const s = {
      id, name, type: input.type, domain: domainCode,
      definition: clean(input.definition) || null,
      owner: clean(input.owner) || null,
      ownerIds: Array.isArray(input.ownerIds) ? input.ownerIds : [],
      importance,
      errorCost: input.errorCost ? Math.min(5, Math.max(1, Number(input.errorCost))) : 3,
      expiryDays: input.expiryDays ? Number(input.expiryDays) : null,
      tags: this.docs.normalizeTags(Array.isArray(input.tags) ? input.tags : []),
      createdAt: nowIso(), updatedAt: nowIso(), createdBy: sourceOf(principal),
      bindings: [], assertions: []
    };
    if (s.tags.length) this.docs.ensureTags(t, s.tags);
    this.subjects.set(id, s);
    t.touch('subject', id);
    if (s.type === '別名') {
      const targets = Array.isArray(input.aliasOf) ? input.aliasOf : input.aliasOf ? [input.aliasOf] : [];
      if (!targets.length) t.warn(tr('別名主體應通過「別名」關係指向至少一個規範主體（aliasOf）'));
      for (const to of targets) this.createRelation(t, { from: id, type: '別名', to, level: input.aliasLevel, evidence: input.evidence }, principal);
    }
    return s;
  }

  updateSubject(t, id, patch, principal) {
    this.assertCanContribute(principal);
    const s = this.getSubject(id);
    if (patch.type && patch.type !== s.type) throw new RuleError(tr('主體類型不可修改；請新建主體並把舊主體相關知識轉為 E1'), 409, 'immutable_type');
    if (patch.name !== undefined) {
      const name = clean(patch.name);
      if (!name) throw new RuleError(tr('名稱不可為空'), 400);
      const dup = [...this.subjects.values()].find(x => x.id !== id && x.name.toLowerCase() === name.toLowerCase());
      if (dup) throw new RuleError(tr('名稱「{name}」已被 {id} 使用', { name, id: dup.id }), 409, 'duplicate_name');
      s.name = name;
    }
    for (const k of ['definition', 'owner']) if (patch[k] !== undefined) s[k] = clean(patch[k]) || null;
    if (patch.importance !== undefined) {
      const next = importanceValue(patch.importance);
      if (next && s.type === '別名') throw new RuleError(tr('別名不設重要性：請設在它指向的規範主體上'), 400, 'invalid_input');
      s.importance = next;
    }
    if (patch.errorCost !== undefined) s.errorCost = Math.min(5, Math.max(1, Number(patch.errorCost) || 3));
    if (patch.expiryDays !== undefined && Number(patch.expiryDays || 0) !== Number(s.expiryDays || 0)) {
      this.assertOwner(principal, s);
      s.expiryDays = patch.expiryDays ? Number(patch.expiryDays) : null;
    }
    if (patch.ownerIds !== undefined) {
      this.assertOwner(principal, s);
      s.ownerIds = Array.isArray(patch.ownerIds) ? patch.ownerIds : [];
    }
    if (patch.tags !== undefined) {
      // 主體標籤與文檔共用一份標籤字典（docs/_tags.yaml）：按字典規範名保存，新標籤自動加入字典
      const next = this.docs.normalizeTags(Array.isArray(patch.tags) ? patch.tags : []);
      // 誰最後改了標籤：對外問答確認時判斷「是不是自己帶進範圍的」（四眼，docs/design/public-qa.md §10.3）
      if (JSON.stringify(next) !== JSON.stringify(s.tags || [])) { s.tagsBy = sourceOf(principal); s.tagsAt = nowIso(); }
      s.tags = next;
      this.docs.ensureTags(t, s.tags);
    }
    s.updatedAt = nowIso();
    t.touch('subject', id);
    return s;
  }

  deleteSubject(t, id, principal) {
    if (!principal?.isAdmin) throw new RuleError(tr('只有管理員可以刪除主體（正常情況請將知識轉為 E1，E1 不刪除）'), 403, 'forbidden');
    this.getSubject(id);
    for (const r of [...this.relations.values()]) if (r.from === id || r.to === id) { this.relations.delete(r.id); t.remove('relation', r.id); }
    const s = this.subjects.get(id);
    for (const a of s.assertions) this.assertionIndex.delete(a.id);
    for (const b of s.bindings) this.bindingIndex.delete(b.id);
    this.subjects.delete(id);
    t.remove('subject', id);
  }

  createObject(t, input, principal) {
    this.assertCanContribute(principal);
    const name = clean(input.name);
    if (!name) throw new RuleError(tr('客體名稱必填'), 400, 'invalid_input');
    if (!OBJECT_CATEGORIES[input.category]) throw new RuleError(tr('客體類別必須為：{list}', { list: Object.keys(OBJECT_CATEGORIES).join(tr('、')) }), 400, 'invalid_category');
    const locator = clean(input.locator) || null;
    if (locator) {
      const dup = [...this.objects.values()].find(o => o.category === input.category && o.locator === locator && o.status !== '下線');
      if (dup) throw new RuleError(tr('定位 {locator} 已登記為 {id}', { locator, id: dup.id }), 409, 'duplicate_object');
    }
    const actionIds = (input.actionIds || []).map(String);
    for (const a of actionIds) if (!this.actions.has(a)) throw new RuleError(tr('Action {id} 不存在', { id: a }), 422, 'unknown_action');
    this.assertAttachable(actionIds);
    if (input.category === '物理' && actionIds.length) t.warn(tr('物理客體在 MVP 只登記，不接管道'));
    const id = this.nextId(ID_PREFIX.object);
    const o = {
      id, name, category: input.category, kind: clean(input.kind) || null, locator,
      description: clean(input.description) || null,
      actionIds, status: OBJECT_STATUS.includes(input.status) ? input.status : '在用',
      createdAt: nowIso(), updatedAt: nowIso(), createdBy: sourceOf(principal)
    };
    this.objects.set(id, o);
    t.touch('object', id);
    return o;
  }

  updateObject(t, id, patch, principal) {
    this.assertCanContribute(principal);
    const o = this.getObject(id);
    const locatorChanged = patch.locator !== undefined && (clean(patch.locator) || null) !== o.locator;
    if (o.docId && (locatorChanged || (patch.status !== undefined && patch.status !== o.status))) throw new RuleError(tr('客體 {id} 由文檔庫管理（文檔 {doc}）：定位和狀態請在文檔上操作（發布、廢止）', { id: o.id, doc: o.docId }), 409, 'object_managed_by_doc');
    for (const k of ['name', 'kind', 'locator', 'description']) if (patch[k] !== undefined) o[k] = clean(patch[k]) || null;
    if (locatorChanged) {
      const by = sourceOf(principal).id;
      for (const ref of this.allValidityItems()) {
        const v = ref.item.validity;
        const uses = ref.kind === 'binding' ? ref.item.objectId === o.id : v.evidence.objectIds.includes(o.id);
        if (uses && v.level !== 'E1' && demoteToL1(v, 'object_changed', { by, note: `客體 ${o.id} 定位變更` })) this.touchItem(t, ref);
      }
      t.warn(tr('客體 {id} 定位已變更：相關綁定與證據知識已降為 L1，需重新校驗或確認', { id: o.id }));
    }
    if (patch.actionIds !== undefined) {
      for (const a of patch.actionIds) if (!this.actions.has(a)) throw new RuleError(tr('Action {id} 不存在', { id: a }), 422, 'unknown_action');
      this.assertAttachable(patch.actionIds);
      o.actionIds = patch.actionIds;
    }
    if (patch.status !== undefined && patch.status !== o.status) {
      if (!OBJECT_STATUS.includes(patch.status)) throw new RuleError(tr('狀態必須為 在用 / 下線'), 400);
      if (patch.status === '下線') this.takeObjectOffline(t, o, patch.reason || '客體下線', principal);
      else { o.status = '在用'; t.warn(tr('客體恢復在用；已轉為 E1 的綁定不會自動恢復，請重新提交綁定')); }
    }
    o.updatedAt = nowIso();
    t.touch('object', id);
    return o;
  }

  /** 客體下線：相關綁定轉為 E1；以它為證據的斷言和關係降為 L1，等待負責人處理。 */
  takeObjectOffline(t, o, reason, principal) {
    o.status = '下線';
    o.offlineAt = nowIso();
    o.offlineReason = reason;
    t.touch('object', o.id);
    const by = sourceOf(principal).id;
    const affected = { bindings: [], demoted: [] };
    for (const ref of this.allValidityItems()) {
      const v = ref.item.validity;
      if (ref.kind === 'binding' && ref.item.objectId === o.id) {
        if (v.level !== 'E1') {
          invalidate(v, { reason: `客體 ${o.id} 已下線：${reason}`, by });
          affected.bindings.push(ref.item.id);
          this.touchItem(t, ref);
        }
      } else if (v.evidence.objectIds.includes(o.id) && v.level !== 'E1') {
        demoteToL1(v, 'object_offline', { by, note: `證據客體 ${o.id} 已下線` });
        affected.demoted.push(ref.item.id);
        this.touchItem(t, ref);
      }
    }
    return affected;
  }

  deleteObject(t, id, principal) {
    if (!principal?.isAdmin) throw new RuleError(tr('只有管理員可以刪除客體（正常情況請標記下線）'), 403, 'forbidden');
    const o = this.getObject(id);
    if (o.docId && this.docs.has(o.docId)) throw new RuleError(tr('客體 {id} 由文檔庫管理（文檔 {doc}）：定位和狀態請在文檔上操作（發布、廢止）', { id: o.id, doc: o.docId }), 409, 'object_managed_by_doc');
    if (this.bindingsOfObject(id).length) throw new RuleError(tr('客體仍被綁定，不能刪除；請改為標記下線'), 409, 'in_use');
    this.objects.delete(id);
    t.remove('object', id);
  }

  createBinding(t, subjectId, input, principal) {
    this.assertCanContribute(principal);
    const s = this.getSubject(subjectId);
    if (s.type === '別名') throw new RuleError(tr('別名主體自身不掛客體、斷言或其他關係；知識只掛在規範主體上'), 422, 'alias_rule');
    const o = this.getObject(input.objectId);
    if (s.bindings.some(b => b.objectId === o.id && b.validity.level !== 'E1')) throw new RuleError(tr('{subject} 已綁定客體 {object}', { subject: s.id, object: o.id }), 409, 'duplicate_binding');
    const evidence = { ...(input.evidence || {}), objectIds: [o.id, ...((input.evidence?.objectIds) || []).filter(x => x !== o.id)] };
    const b = { id: this.nextId(ID_PREFIX.binding), objectId: o.id, note: clean(input.note) || null, createdAt: nowIso() };
    b.validity = this.buildValidity({ ...input, evidence }, principal, t);
    if (o.status === '下線' && b.validity.level !== 'E1') invalidate(b.validity, { reason: `客體 ${o.id} 已下線`, by: sourceOf(principal).id });
    this.finalizePipelineL0(b.validity, 'binding', b, s, principal);
    s.bindings.push(b);
    this.bindingIndex.set(b.id, s.id);
    s.updatedAt = nowIso();
    t.touch('subject', s.id);
    return b;
  }

  createAssertion(t, subjectId, input, principal) {
    this.assertCanContribute(principal);
    const s = this.getSubject(subjectId);
    if (s.type === '別名') throw new RuleError(tr('別名主體自身不掛客體、斷言或其他關係；請把斷言掛在規範主體上'), 422, 'alias_rule');
    if (!ASSERTION_TYPES[input.type]) throw new RuleError(tr('斷言類型必須為：{list}', { list: Object.keys(ASSERTION_TYPES).join(tr('、')) }), 400, 'invalid_type');
    const content = clean(input.content);
    if (!content) throw new RuleError(tr('斷言內容必填（自然語言一句話）'), 400, 'invalid_input');
    if ((content.match(/[。；;]/g) || []).length > 1) t.warn(tr('一條斷言只說一件事；內容看起來包含多個陳述，建議拆分以便單獨驗證、單獨失效'));
    const dup = s.assertions.find(a => a.content === content && a.validity.level !== 'E1');
    if (dup) throw new RuleError(tr('相同內容的斷言已存在：{id}', { id: dup.id }), 409, 'duplicate_assertion');
    if (input.replacedBy && !this.assertionIndex.has(input.replacedBy)) throw new RuleError(tr('替代者 {id} 不存在', { id: input.replacedBy }), 422, 'unknown_replacement');
    const a = { id: this.nextId(ID_PREFIX.assertion), type: input.type, content, structured: input.structured && input.structured.key ? { key: String(input.structured.key), value: input.structured.value } : null, createdAt: nowIso() };
    a.validity = this.buildValidity(input, principal, t);
    const bound = new Set(s.bindings.map(b => b.objectId));
    for (const oid of a.validity.evidence.objectIds) if (!bound.has(oid)) t.warn(tr('證據客體 {object} 尚未綁定到 {subject}；斷言的證據通常是主體已綁定的客體', { object: oid, subject: s.id }));
    this.finalizePipelineL0(a.validity, 'assertion', a, s, principal);
    s.assertions.push(a);
    this.assertionIndex.set(a.id, s.id);
    s.updatedAt = nowIso();
    t.touch('subject', s.id);
    return a;
  }

  updateAssertion(t, id, patch, principal) {
    this.assertCanContribute(principal);
    const ref = this.getItem(id);
    if (ref.kind !== 'assertion') throw new RuleError(tr('{id} 不是斷言', { id }), 400);
    const a = ref.item;
    if (a.validity.level === 'E1') throw new RuleError(tr('E1 知識不修改；請提交新斷言作為替代者'), 409, 'invalid_transition');
    let changed = false;
    if (patch.content !== undefined) {
      // 內容必填（同新增）：空字串、null 不會把已有內容清掉，否則會留下沒有陳述的斷言
      const content = clean(patch.content);
      if (typeof content !== 'string' || !content) throw new RuleError(tr('斷言內容必填（自然語言一句話）'), 400, 'invalid_input');
      if (content !== a.content) { a.content = content; changed = true; }
    }
    if (patch.structured !== undefined) { a.structured = patch.structured?.key ? { key: String(patch.structured.key), value: patch.structured.value } : null; changed = true; }
    if (patch.type !== undefined && patch.type !== a.type) {
      if (!ASSERTION_TYPES[patch.type]) throw new RuleError(tr('未知斷言類型'), 400);
      a.type = patch.type; changed = true;
    }
    if (changed && principal.kind !== 'pipeline') {
      const ceiling = hasEvidence(a.validity) ? 'L1' : 'L2';
      if (a.validity.level === 'L0' || a.validity.level === 'L1') {
        if (a.validity.level !== ceiling) transition(a.validity, ceiling, { reason: '內容修改，需重新驗證', by: sourceOf(principal).id });
        if (a.validity.level === 'L1') setPending(a.validity, 'object_changed', '內容修改，需重新驗證');
        t.warn(tr('內容已修改，層級調整為 {level}，需重新校驗或確認', { level: a.validity.level }));
      }
    }
    a.updatedAt = nowIso();
    ref.subject.updatedAt = nowIso();
    t.touch('subject', ref.subject.id);
    return a;
  }

  /** 新增關係前的規則檢查（類型閉集、方向、別名規則、重複）；不修改數據。批量新增關係用它算出跳過原因。 */
  checkRelation(input) {
    const def = RELATION_TYPES[input.type];
    if (!def) throw new RuleError(tr('關係類型必須為閉集之一：{list}；新增類型須經負責人評審', { list: Object.keys(RELATION_TYPES).join(tr('、')) }), 400, 'invalid_relation_type');
    const from = this.getSubject(input.from);
    const to = this.getSubject(input.to);
    if (from.id === to.id) throw new RuleError(tr('關係的起點與終點不能相同'), 422, 'self_relation');
    if (from.type === '別名' && input.type !== '別名') throw new RuleError(tr('別名主體只通過「別名」關係指向規範主體'), 422, 'alias_rule');
    if (!def.from.includes(from.type) || !def.to.includes(to.type)) {
      throw new RuleError(tr('「{type}」的方向為 {direction}；{from}（{fromType}）→ {to}（{toType}）不符合', { type: input.type, direction: tr(def.direction), from: from.name, fromType: from.type, to: to.name, toType: to.type }), 422, 'relation_direction');
    }
    const dup = [...this.relations.values()].find(r => r.from === from.id && r.to === to.id && r.type === input.type && r.validity.level !== 'E1');
    if (dup) throw new RuleError(tr('關係已存在：{id}', { id: dup.id }), 409, 'duplicate_relation');
    return { def, from, to };
  }

  createRelation(t, input, principal) {
    this.assertCanContribute(principal);
    const { from, to } = this.checkRelation(input);
    const r = { id: this.nextId(ID_PREFIX.relation), from: from.id, type: input.type, to: to.id, note: clean(input.note) || null, createdAt: nowIso() };
    r.validity = this.buildValidity(input, principal, t);
    if (r.type === '擁有' && r.validity.level === 'L0') this.assertSingleOwner(r);
    this.finalizePipelineL0(r.validity, 'relation', r, from, principal);
    this.relations.set(r.id, r);
    t.touch('relation', r.id);
    return r;
  }

  deleteRelation(t, id, principal) {
    if (!principal?.isAdmin) throw new RuleError(tr('只有管理員可以刪除關係（正常情況請轉為 E1）'), 403, 'forbidden');
    if (!this.relations.has(id)) throw notFound(tk('關係'), id);
    this.relations.delete(id);
    t.remove('relation', id);
  }

  assertSingleOwner(r) {
    const other = [...this.relations.values()].find(x => x.id !== r.id && x.type === '擁有' && x.to === r.to && x.validity.level === 'L0');
    if (other) throw new RuleError(tr('每個業務對象或指標原則上只有一條 L0「擁有」關係；{to} 已有 {other}。請先登記衝突並裁決', { to: r.to, other: other.id }), 409, 'single_owner');
  }

  /** 補充證據：L2 → L1。 */
  addEvidence(t, id, input, principal) {
    this.assertCanContribute(principal);
    const ref = this.getItem(id);
    const v = ref.item.validity;
    if (v.level === 'E1') throw new RuleError(tr('E1 知識不再補充證據'), 409, 'invalid_transition');
    const extra = this.validateEvidence(input, t);
    v.evidence.objectIds = [...new Set([...v.evidence.objectIds, ...extra.objectIds])];
    if (extra.sourceRef) v.evidence.sourceRef = extra.sourceRef;
    if (extra.actionId) v.evidence.actionId = extra.actionId;
    if (v.level === 'L2' && hasEvidence(v)) transition(v, 'L1', { reason: '補充客體證據', by: sourceOf(principal).id });
    this.touchItem(t, ref);
    return { id, level: v.level, evidence: v.evidence };
  }

  /** 批量確認斷言：每條都必須是斷言、仍是 L1 且與審閱時的版本一致，否則整批回滾。 */
  confirmAssertions(t, items, note, principal) {
    return items.map(({ id, version, evidence }) => {
      const ref = this.getItem(id);
      if (ref.kind !== 'assertion') {
        this.confirmMode(principal, ref); // 沒有這個種類確認權限的金鑰在這裡就被拒絕（403）
        throw new RuleError(tr('{id} 不是斷言；確認綁定、關係請用 POST /items/confirm-batch', { id }), 400, 'not_assertion');
      }
      return this.confirm(t, id, { note, version, evidence }, principal, { staleCode: 'stale_assertion' });
    });
  }

  /** 批量確認（斷言、綁定、關係）：每條都必須仍是 L1 / L2 且與審閱時的版本一致，否則整批回滾。 */
  confirmItems(t, items, note, principal) {
    return items.map(({ id, version, evidence }) => this.confirm(t, id, { note, version, evidence }, principal));
  }

  /**
   * 確認：L1 / L2 → L0（負責人單條確認、未附版本時也可對 L0 續期）。權限見 confirmMode，核對見 assertReviewed。
   * input：{ note?, version?, evidence?, expiryDays? }
   *   evidence：{ objectIds?, sourceRef? }，在核對版本之後、晉升之前併入（同 addEvidence）；L2 因此先記一條 L2 → L1。
   *   授權確認不接受 expiryDays，有效期按規則參數計算。
   */
  confirm(t, id, input, principal, { staleCode = 'stale_item' } = {}) {
    const ref = this.getItem(id);
    const mode = this.confirmMode(principal, ref);
    const version = input?.version || null;
    this.assertReviewed(ref, version, { mode, renew: mode === 'manual', staleCode });
    const v = ref.item.validity;
    this.assertPromotable(ref);
    if (ref.kind === 'relation' && ref.item.type === '擁有') this.assertSingleOwner(ref.item);
    if (input?.evidence) {
      const extra = this.validateEvidence(input.evidence, t);
      v.evidence.objectIds = [...new Set([...v.evidence.objectIds, ...extra.objectIds])];
      if (extra.sourceRef) v.evidence.sourceRef = extra.sourceRef;
      if (extra.actionId) v.evidence.actionId = extra.actionId;
      if (v.level === 'L2' && hasEvidence(v)) transition(v, 'L1', { reason: '補充客體證據', by: principal.id });
    }
    const at = nowIso();
    const days = this.confirmDays(t, ref, input, mode);
    const audit = mode === 'delegated' ? { version, scope: CONFIRM_SCOPES[ref.kind] } : version ? { version } : null;
    promoteToL0(v, { method: mode, by: principal.id, expiresAt: addDays(at, days), note: clean(input?.note), audit, at });
    this.touchItem(t, ref);
    this.resolveFeedbackFor(t, id, mode === 'delegated' ? `授權金鑰 ${principal.name || principal.id}（${principal.id}）已確認` : `負責人 ${principal.name || principal.id} 已確認`);
    return { id, level: v.level, expiresAt: v.expiresAt, method: v.method, verifiedBy: v.verifiedBy };
  }

  /** 確認、續期的有效期（天）：按規則參數；負責人可用 expiryDays 自訂，授權金鑰的 expiryDays 被忽略並提示。 */
  confirmDays(t, ref, input, mode) {
    const days = this.expiryDaysFor(ref.kind, ref.item, ref.subject);
    if (input?.expiryDays == null || input.expiryDays === '') return days;
    if (mode === 'delegated') {
      t?.warn(tr('授權確認的有效期按規則參數計算，已忽略 expiryDays'));
      return days;
    }
    return Number(input.expiryDays) || days;
  }

  /**
   * 續期：L0 → L0，有效期從現在重新起算（層級歷史記一條「重新驗證，延長有效期」）。
   * 權限與確認相同（confirmMode）：負責人、管理員可續期斷言、綁定、關係；授權金鑰只能續期它有確認權限的種類，且必須附審閱版本。
   * 只接受 L0：L1、L2 要先確認（confirm），到期已降為 L1 的也一樣。
   * input：{ version?, note?, expiryDays? }
   */
  renew(t, id, input, principal) {
    const ref = this.getItem(id);
    const mode = this.confirmMode(principal, ref);
    const version = input?.version || null;
    const v = ref.item.validity;
    if (mode === 'delegated' && !version) throw new RuleError(tr('授權續期必須附審閱版本 version（讀取接口返回的 reviewVersion）'), 400, 'version_required');
    if (v.level !== 'L0') throw new RuleError(tr('{id} 是 {level}，只有 L0 能續期；L1、L2 請先確認為 L0', { id, level: v.level }), 409, 'not_l0');
    this.assertVersion(ref, version);
    this.assertPromotable(ref);
    if (!hasEvidence(v)) throw new RuleError(tr('{id} 沒有客體證據或來源，不能續期；請先補充證據', { id }), 409, 'missing_evidence');
    const at = nowIso();
    const previousExpiresAt = v.expiresAt || null;
    const audit = mode === 'delegated' ? { version, scope: CONFIRM_SCOPES[ref.kind] } : version ? { version } : null;
    promoteToL0(v, { method: mode, by: principal.id, expiresAt: addDays(at, this.confirmDays(t, ref, input, mode)), note: clean(input?.note), audit, at });
    this.touchItem(t, ref);
    return { id, kind: ref.kind, level: v.level, previousExpiresAt, expiresAt: v.expiresAt, method: v.method, verifiedBy: v.verifiedBy };
  }

  /** 判定失效：→ E1，保留並指向替代者。 */
  invalidateItem(t, id, input, principal) {
    const ref = this.getItem(id);
    this.assertOwner(principal, ref.subject);
    if (input?.replacedBy) this.getItem(input.replacedBy);
    invalidate(ref.item.validity, { reason: clean(input?.reason), replacedBy: clean(input?.replacedBy), by: principal.id });
    this.touchItem(t, ref);
    this.resolveFeedbackFor(t, id, `負責人判定失效：${input?.reason}`);
    return { id, level: 'E1', replacedBy: ref.item.validity.replacedBy };
  }

  /** Action 校驗結果寫回有效性。 */
  applyValidationResult(t, id, { outcome, actionId, detail, objectId, check = null, note = null }, principal) {
    const ref = this.getItem(id);
    const v = ref.item.validity;
    const by = actionId || sourceOf(principal).id;
    let effect = 'none';
    if (outcome === 'pass') {
      if (v.level === 'E1') effect = 'skipped_e1';
      else {
        if (objectId && !v.evidence.objectIds.includes(objectId)) v.evidence.objectIds.push(objectId);
        const at = nowIso();
        const wasL0 = v.level === 'L0';
        promoteToL0(v, { method: 'auto', by, actionId, note, expiresAt: addDays(at, this.expiryDaysFor(ref.kind, ref.item, ref.subject)), at });
        effect = check ? (wasL0 ? 'renewed_L0' : 'promoted_L0') : 'promoted_L0';
      }
    } else if (outcome === 'mismatch') {
      if (demoteToL1(v, 'mismatch', { by, note: detail })) effect = 'demoted_L1';
    } else if (outcome === 'missing' && objectId) {
      const res = this.takeObjectOffline(t, this.getObject(objectId), `校驗發現客體不存在：${detail || ''}`, principal);
      effect = 'object_offline';
      this.touchItem(t, ref);
      return { id, effect, level: v.level, affected: res };
    }
    v.lastCheck = { at: nowIso(), actionId, outcome, detail: detail || null, ...(check || {}) };
    this.touchItem(t, ref);
    return { id, effect, level: v.level };
  }

  /**
   * 異步執行（RPA）的結果寫回。先確認執行期間目標沒有變：條目仍在、綁定的客體與定位相同、
   * Action 配置相同、沒有更晚開始的執行已經寫回；冪等錨點是 lastCheck.executionId。
   * 返回 { effect, level, reason? }；effect 為 stale / already_applied 時不修改任何知識。
   */
  applyExecutionResult(t, exec, principal) {
    let ref;
    try { ref = this.getItem(exec.target.itemId); } catch { return { effect: 'stale', reason: 'item_missing' }; }
    const v = ref.item.validity;
    if (v.lastCheck?.executionId === exec.id) return { effect: 'already_applied', level: v.level };
    // 原因的說明見 rpa.js 的 STALE_REASONS（執行記錄按請求語言顯示）
    const stale = reason => ({ effect: 'stale', reason, level: v.level });
    if (ref.kind === 'binding' && ref.item.objectId !== exec.target.objectId) return stale('item_changed');
    const object = this.objects.get(exec.target.objectId);
    if (!object || object.locator !== exec.target.locator) return stale('object_changed');
    if (object.status === '下線') return stale('object_offline');
    const action = this.actions.get(exec.actionId);
    if (!action || actionHash(action) !== exec.actionHash) return stale('action_changed');
    if (v.lastCheck?.startedAt && Date.parse(v.lastCheck.startedAt) > Date.parse(exec.createdAt)) return stale('newer_result');
    const check = {
      executionId: exec.id,
      startedAt: exec.createdAt,
      ...(exec.rpa ? { rpa: { runId: exec.rpa.runId, sceneId: exec.rpa.sceneId, revision: exec.rpa.revision, scenarioHash: exec.rpa.scenarioHash || null, workerId: exec.rpa.workerId || null, finishedAt: exec.rpa.finishedAt || null, portalUrl: exec.rpa.portalUrl || null, outputs: exec.evidence?.outputs || {}, digests: exec.evidence?.digests || {} } } : {})
    };
    const note = exec.rpa?.runId ? `RPA 運行 ${exec.rpa.runId}（${exec.id}）` : exec.id;
    const out = this.applyValidationResult(t, ref.item.id, { outcome: exec.verdict, actionId: exec.actionId, detail: exec.detail, objectId: exec.target.objectId, check, note }, principal);
    return { effect: out.effect, level: out.level };
  }

  // ---------------------------------------------------------------- 衝突、反饋、缺口
  reportConflict(t, input, principal) {
    this.assertCanContribute(principal);
    const a = this.getItem(input.a);
    const b = this.getItem(input.b);
    if (a.item.id === b.item.id) throw new RuleError(tr('衝突的兩條知識不能相同'), 400);
    const by = sourceOf(principal).id;
    const id = this.nextId(ID_PREFIX.conflict);
    for (const ref of [a, b]) {
      if (ref.item.validity.level === 'E1') throw new RuleError(tr('{id} 已是 E1，不參與衝突', { id: ref.item.id }), 409);
      demoteToL1(ref.item.validity, 'conflict', { by, note: `與 ${(ref === a ? b : a).item.id} 矛盾（${id}）` });
      this.touchItem(t, ref);
    }
    const c = { id, a: a.item.id, b: b.item.id, note: clean(input.note) || null, status: 'open', createdAt: nowIso(), reportedBy: sourceOf(principal), subjects: [...new Set([a.subject?.id, b.subject?.id].filter(Boolean))] };
    this.conflicts.set(id, c);
    t.touch('conflict', id);
    return c;
  }

  /** 裁決衝突：一方回到 L0，另一方轉為 E1。 */
  resolveConflict(t, id, input, principal) {
    const c = this.conflicts.get(id);
    if (!c) throw notFound(tk('衝突'), id);
    if (c.status !== 'open') throw new RuleError(tr('衝突已裁決'), 409);
    const winnerId = input.winner;
    if (![c.a, c.b].includes(winnerId)) throw new RuleError(tr('winner 必須是衝突雙方之一'), 400);
    const loserId = winnerId === c.a ? c.b : c.a;
    const winner = this.getItem(winnerId);
    const loser = this.getItem(loserId);
    this.assertOwner(principal, winner.subject);
    const at = nowIso();
    promoteToL0(winner.item.validity, { method: 'manual', by: principal.id, expiresAt: addDays(at, this.expiryDaysFor(winner.kind, winner.item, winner.subject)), note: `裁決 ${id}`, at });
    invalidate(loser.item.validity, { reason: clean(input.reason) || `衝突裁決 ${id}：以 ${winnerId} 為準`, replacedBy: winnerId, by: principal.id });
    this.touchItem(t, winner);
    this.touchItem(t, loser);
    Object.assign(c, { status: 'resolved', winner: winnerId, loser: loserId, resolvedAt: at, resolvedBy: sourceOf(principal), reason: clean(input.reason) || null });
    t.touch('conflict', id);
    return c;
  }

  submitFeedback(t, input, principal) {
    if (!principal) throw new RuleError(tr('需要身份驗證'), 401, 'unauthorized');
    const targetId = clean(input.targetId);
    const comment = clean(input.comment);
    if (!targetId || !comment) throw new RuleError(tr('targetId 與 comment 必填'), 400, 'invalid_input');
    let wasLevel = null;
    let subjectId = null;
    const kind = kindOfId(targetId);
    if (kind === 'subject') { this.getSubject(targetId); subjectId = targetId; }
    else {
      const ref = this.getItem(targetId);
      wasLevel = ref.item.validity.level;
      subjectId = ref.subject?.id || null;
      if (wasLevel !== 'E1') {
        demoteToL1(ref.item.validity, 'feedback', { by: sourceOf(principal).id, note: comment });
        this.touchItem(t, ref);
      }
    }
    const f = { id: this.nextId(ID_PREFIX.feedback), targetId, subjectId, comment, question: clean(input.question) || null, wasLevel, status: 'open', createdAt: nowIso(), source: sourceOf(principal) };
    this.feedback.set(f.id, f);
    t.touch('feedback', f.id);
    return f;
  }

  resolveFeedbackFor(t, targetId, resolution) {
    for (const f of this.feedback.values()) {
      if (f.targetId === targetId && f.status === 'open') {
        f.status = 'resolved';
        f.resolution = resolution;
        f.resolvedAt = nowIso();
        t.touch('feedback', f.id);
      }
    }
  }

  closeFeedback(t, id, input, principal) {
    const f = this.feedback.get(id);
    if (!f) throw notFound(tk('反饋'), id);
    if (principal.kind === 'agent') throw new RuleError(tr('智能體不能關閉反饋'), 403, 'forbidden');
    f.status = 'resolved';
    f.resolution = clean(input?.resolution) || '已處理';
    f.resolvedAt = nowIso();
    t.touch('feedback', id);
    return f;
  }

  /**
   * 未收錄：記為知識缺口（延遲提交，避免每次查詢一個提交）。
   * source：來源，'對外' 表示來自對外問答（serviceId 是問答服務）；內部問答不帶。同一問題合併計數，來源和服務累加。
   */
  recordGap({ question, subjectIds = [], principal, reason, source = null, serviceId = null }) {
    const norm = normalizeText(question).slice(0, 200);
    if (!norm) return null;
    let g = [...this.gaps.values()].find(x => x.normalized === norm && x.status === 'open');
    const at = nowIso();
    if (!g) {
      g = { id: this.nextId(ID_PREFIX.gap), question: String(question).slice(0, 500), normalized: norm, subjectIds, reason: reason || null, status: 'open', count: 0, occurrences: [], firstAt: at, lastAt: at };
      this.gaps.set(g.id, g);
    }
    g.count += 1;
    g.lastAt = at;
    g.occurrences = [...(g.occurrences || []), { at, by: sourceOf(principal).id, ...(source ? { source } : {}), ...(serviceId ? { serviceId } : {}) }].slice(-50);
    g.subjectIds = [...new Set([...(g.subjectIds || []), ...subjectIds])];
    if (source) g.sources = [...new Set([...(g.sources || []), source])];
    if (serviceId) g.services = [...new Set([...(g.services || []), serviceId])];
    this.lazyDirty.add(`gap:${g.id}`);
    return g;
  }

  closeGap(t, id, input) {
    const g = this.gaps.get(id);
    if (!g) throw notFound(tk('知識缺口'), id);
    g.status = 'resolved';
    g.resolution = clean(input?.resolution) || '已補充知識';
    g.resolvedAt = nowIso();
    t.touch('gap', id);
    return g;
  }

  recordUsage(subjectIds) {
    const at = nowIso();
    for (const id of new Set(subjectIds)) {
      if (!this.subjects.has(id)) continue;
      const u = (this.usage.subjects[id] ||= { count: 0, lastAt: null, recent: [] });
      u.count += 1;
      u.lastAt = at;
      u.recent = [...(u.recent || []), at].slice(-100);
    }
    this.lazyDirty.add('usage');
  }

  /** 動態問題有沒有取到實時值（總覽的「動態問題取值率」）；延遲寫入 stats/usage.yaml。 */
  recordDynamicAsk(fetched) {
    const d = (this.usage.dynamic ||= { recent: [] });
    d.recent = [...(d.recent || []), { at: nowIso(), ok: fetched ? 1 : 0 }].slice(-1000);
    this.lazyDirty.add('usage');
  }

  // ---------------------------------------------------------------- Action 與管道
  upsertPipeline(t, input, principal) {
    this.assertOwner(principal);
    if (!PIPELINE_TYPES[input.type]) throw new RuleError(tr('管道類型必須為：{list}', { list: Object.keys(PIPELINE_TYPES).join(tr('、')) }), 400);
    if (input.type === 'docs' || this.pipelines.get(input.id)?.builtin) throw new RuleError(tr('文檔庫管道由系統建立和維護，不能手動新增或修改'), 400, 'builtin');
    if (!clean(input.name)) throw new RuleError(tr('管道名稱必填'), 400);
    if (input.type === 'http' && !/^https?:\/\//.test(input.baseUrl || '')) throw new RuleError(tr('http 管道需要 baseUrl（http/https）'), 400);
    for (const v of Object.values(input.headers || {})) if (/^(bearer|basic)\s+[a-z0-9._-]{12,}/i.test(String(v)) && !String(v).includes('${env:')) throw new RuleError(tr('請勿把憑證明文寫入知識倉庫；使用 ${env:變數名} 引用環境變數'), 400, 'secret_in_repo');
    const id = input.id && this.pipelines.has(input.id) ? input.id : this.nextId(ID_PREFIX.pipeline);
    const p = { id, name: clean(input.name), type: input.type, description: clean(input.description) || null, baseUrl: clean(input.baseUrl) || null, headers: input.headers || {}, timeoutMs: Number(input.timeoutMs) || 8000, routes: Array.isArray(input.routes) ? input.routes : [], updatedAt: nowIso() };
    if (input.type === 'rpa') {
      p.baseUrl = normalizeRpaBaseUrl(input.baseUrl);
      p.timeoutMs = Number(input.timeoutMs) || 10000;
      p.routes = [];
      p.rpa = normalizePipelineRpa(input.rpa || {});
      if (!Object.keys(p.headers).some(k => k.toLowerCase() === 'authorization')) t.warn(tr('RPA 管道沒有 authorization 標頭：Agent API 需要 Authorization: Bearer ${env:變數名}'));
    }
    this.pipelines.set(id, p);
    t.touch('pipeline', id);
    return p;
  }

  /**
   * 誰能註冊、修改 Action（含採用場景的新發布版本）。返回方式：
   *   manual     管理員、負責人（人）：原有規則不變。
   *   delegated  疊加了 actions:register 的「智能體 + 貢獻者」金鑰，代為執行用戶已審閱並同意的註冊（與授權確認 L0 同一套規則）：
   *              必須附審閱版本（dryRun 或審閱計劃返回的 reviewVersion），內容在審閱後變了就拒絕；審計記為這把金鑰。
   *              不新增類型或角色；管道本身的新建和修改、內置（文檔庫）Action 仍只限負責人。
   * 其他智能體和管道：403 agent_cannot_register。
   */
  actionMode(principal) {
    if (!principal) throw new RuleError(tr('需要身份驗證'), 401, 'unauthorized');
    if (canDelegateRegister(principal)) return 'delegated';
    if (principal.kind === 'agent' || principal.kind === 'pipeline') throw new RuleError(tr('智能體和管道不能註冊或修改 Action：請由負責人註冊；或請管理員在「智能體 + 貢獻者」金鑰上授予附加權限 {scope}', { scope: SCOPE_REGISTER_ACTIONS }), 403, 'agent_cannot_register');
    this.assertOwner(principal);
    return 'manual';
  }

  /**
   * 這個只讀 Action 會不會其實在寫：場景是已知的寫入場景（策略批准或列出的、已有寫入 Action 用的），
   * 按場景 ID 或內容雜湊認，契約和批准的寫入場景一樣（改了 ID 重新發布）也算；固定入參是寫入語句、
   * HTTP 請求直接打到寫入場景的運行接口也算。返回 null 或 { code, message }。
   * 通用調用場景裡決定「調用什麼」的入參沒有寫死，也在這裡擋下（operationProblem）：調用者可能因此調用到寫入的方法。
   * 登記、審閱、轉換、受理、派發都核對；策略更新或直接推送知識倉庫之後，已登記的只讀 Action 也會被擋下。
   */
  writeSceneProblem({ kind = null, pipelineId = null, rpa = null, request = null, contract = null } = {}) {
    if (kind === WRITE_KIND) return { code: 'write_action', message: tr('寫入 Action 只能經執行接口並逐次確認表名執行，不能校驗、取值或試問') };
    const known = (sceneId, contentHash) => this.writePolicy.knows({ sceneId, contentHash }) || [...this.actions.values()].some(a => a.kind === WRITE_KIND && a.rpa && (a.rpa.sceneId === sceneId || (contentHash && a.rpa.contentHash === contentHash)));
    const blocked = id => ({ code: 'write_scene', message: tr('場景 {id} 會寫入數據，不能當作只讀：校驗、取值、批量審閱和問答都不能用它；請用「寫入」Action，並由有寫入發布權限的人審核', { id }) });
    if (rpa?.sceneId && (known(rpa.sceneId, rpa.contentHash) || this.writePolicy.resembles(contract))) return blocked(rpa.sceneId);
    for (const [name, v] of Object.entries(rpa?.inputs || {})) if (looksLikeWriteSql(v)) return { code: 'write_sql', message: tr('入參 {name} 是寫入語句，不能登記成只讀的 Action', { name }) };
    const loose = operationProblem(rpa, this.pipelines.get(pipelineId));
    if (loose) return loose;
    const run = /\/scenes\/([^/?#]+)\/runs(?:[/?#]|$)/.exec(String(request?.path || ''));
    if (run) {
      let id = run[1];
      try { id = decodeURIComponent(id); } catch { /* 保持原樣 */ }
      if (known(id, null)) return blocked(id);
    }
    return null;
  }

  assertNotWriteScene(spec) {
    const p = this.writeSceneProblem(spec);
    if (p) throw new RuleError(p.message, 409, p.code);
  }

  /**
   * 註冊或修改 Action 的計劃（不寫入）：權限、校驗與規範化，返回寫入後的 Action、修改前的 Action 和審閱版本。
   * upsertAction 與 dryRun 共用，所以兩者的判斷完全一致。
   *   reviewVersion  修改前的 Action（新建時為空）+ 寫入後生效的設定 的 SHA-256：任何一邊變了都會不同。
   *   newReview      這次寫入會新記一次只讀確認（RPA Action 啟用，且場景、版本、內容雜湊與上次確認的不同）。
   *   reviewed       採用新版本時調用者已核對過的審閱版本（審閱計劃的 reviewVersion），只用於審計。
   */
  planAction(input, principal, { reviewed = null } = {}) {
    const mode = this.actionMode(principal);
    if (!ACTION_KINDS[input.kind]) throw new RuleError(tr('Action 種類必須為 {list}', { list: Object.keys(ACTION_KINDS).join(' / ') }), 400);
    if (!clean(input.name)) throw new RuleError(tr('Action 名稱必填'), 400);
    if (!this.pipelines.has(input.pipelineId)) throw new RuleError(tr('管道 {id} 不存在', { id: input.pipelineId }), 422);
    if (this.pipelines.get(input.pipelineId).type === 'docs' || this.actions.get(input.id)?.builtin) throw new RuleError(tr('內置 Action 由系統建立和維護，不能手動新增或修改'), 400, 'builtin');
    const previous = input.id && this.actions.has(input.id) ? this.actions.get(input.id) : null;
    const id = previous ? previous.id : this.peekId(ID_PREFIX.action);
    const warnings = [];
    const by = sourceOf(principal);
    let a;
    let newReview = false;
    if ((previous?.kind === WRITE_KIND) !== (input.kind === WRITE_KIND) && previous) throw new RuleError(tr('寫入 Action 不能由校驗、取值改過來，也不能改成校驗、取值：請另外新建'), 409, 'write_kind_fixed');
    if (input.kind === WRITE_KIND) return this.planWriteAction(input, { mode, id, previous, by, principal });
    if (this.pipelines.get(input.pipelineId).type === 'rpa') {
      ({ action: a, newReview } = this.buildRpaAction(input, id, previous, by, warnings));
      if (!previous || a.enabled !== false) this.assertNotWriteScene(a); // 停用已登記的照常可以
      // 策略檔讀不到、或認不全它提到的寫入場景：先不接受新的只讀確認（已確認的照常使用）
      if (newReview && this.writePolicy.current().blind) throw new RuleError(tr('伺服器的寫入策略不能用，現在分不清哪些場景會寫入數據，暫時不能確認只讀：{error}', { error: this.writePolicy.current().error }), 409, 'write_policy_unavailable');
    } else {
      if (input.request?.method && !['GET', 'HEAD', 'POST'].includes(String(input.request.method).toUpperCase())) throw new RuleError(tr('MVP 只讀：請求方法限 GET / HEAD / POST（查詢類）'), 400);
      const request = { method: (input.request?.method || 'GET').toUpperCase(), path: input.request?.path || '/', query: input.request?.query || {}, body: input.request?.body ?? null };
      this.assertNotWriteScene({ request });
      a = {
        id, name: clean(input.name), kind: input.kind, description: clean(input.description) || null,
        objectKinds: Array.isArray(input.objectKinds) ? input.objectKinds : [],
        pipelineId: input.pipelineId,
        request,
        inputs: Array.isArray(input.inputs) ? input.inputs : [],
        output: input.output || null,
        check: input.kind === '校驗' ? { mode: input.check?.mode || 'exists' } : null,
        permission: ['consumer', 'contributor', 'owner'].includes(input.permission) ? input.permission : 'consumer',
        updatedAt: nowIso()
      };
      if (input.kind === '取值') {
        // 取值（設計 fetch-actions.md §6）：入參沿用舊欄位再擴充；舊的 output 照常讀取，等於只有一個欄位的 result
        const caller = normalizeCallerInputs(input.inputs);
        caller.problems.forEach(p => warnings.push(p.message));
        const used = inputRefs(request);
        const unused = caller.inputs.filter(d => !used.includes(d.name));
        if (unused.length) warnings.push(tr('調用者入參 {list} 沒有在請求模板裡用到', { list: unused.map(d => d.name).join(tr('、')) }));
        for (const name of used) if (!caller.inputs.some(d => d.name === name)) throw new RuleError(tr('引用了 {ref}，但 inputs 裡沒有宣告調用者入參「{name}」', { ref: `{input.${name}}`, name }), 400, 'invalid_input');
        a.inputs = caller.inputs;
        if (input.result) a.result = normalizeResult(input.result);
        Object.assign(a, normalizeFetchExtras(input));
        if (input.enabled === false) a.enabled = false;
        if (!a.answers.questions.length && !a.answers.keywords.length) warnings.push(tr('沒有寫能回答的問題（answers）：問答只能靠格式命中或客體選中它'));
      }
    }
    if (previous && previous.kind !== a.kind) {
      // 直接改種類（設計 §9.1）：同一個 ID，記下從哪個種類轉來；只讀確認要重新做（buildRpaAction 按種類判斷）
      a.convertedFrom = { kind: previous.kind, at: nowIso(), by: by.id };
    } else if (previous?.convertedFrom) a.convertedFrom = previous.convertedFrom;
    const version = reviewVersion({ before: previous || null, after: actionSpec(a, !previous) });
    if (mode === 'delegated') {
      // 審計：這次寫入用的權限和用戶審閱過的版本；新記的只讀確認同樣標出授權金鑰
      const audit = { method: 'delegated', scope: SCOPE_REGISTER_ACTIONS, reviewedVersion: reviewed || version };
      a.change = { by, ...audit };
      if (newReview) a.review = { ...a.review, ...audit };
    } else a.change = { by };
    return { mode, id, action: a, previous, reviewVersion: version, newReview, warnings };
  }

  /**
   * 寫入種類的 Action（docs/api/action-write.md）。存草稿只要註冊權限；發布（enabled）另外要寫入發布權限，
   * 並明確確認這是受控寫入（review.controlledWrite: true、readOnly: false）。場景、映射、查詢都要符合伺服器的策略。
   * 審閱版本另外算上策略和管道設定：審閱後任何一個變了，保存時都是 409 stale_action。
   */
  planWriteAction(input, { mode, id, previous, by, principal }) {
    const pipeline = this.pipelines.get(input.pipelineId);
    if (pipeline.type !== 'rpa') throw new RuleError(tr('寫入 Action 只支持 RPA 管道'), 400, 'invalid_input');
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new RuleError(tr('{name} 必須是 true 或 false', { name: 'enabled' }), 400, 'invalid_input');
    const publish = input.enabled !== false;
    if (publish) {
      if (!canPublishWrite(principal)) throw new RuleError(tr('發布寫入 Action 需要單獨的寫入發布權限 {scope}（由管理員在「API 金鑰」頁授予）；沒有它可以先存為草稿（enabled: false）', { scope: SCOPE_PUBLISH_WRITE }), 403, 'write_publish_required');
      if (input.review?.controlledWrite !== true || input.review.readOnly !== false) throw new RuleError(tr('發布寫入 Action 要明確確認：review.controlledWrite 為 true、review.readOnly 為 false'), 400, 'write_review_required');
    } else if (input.review?.readOnly === true) throw new RuleError(tr('寫入 Action 不能確認為只讀'), 400, 'write_review_required');
    if (input.permission !== undefined && input.permission !== null && !['contributor', 'owner'].includes(input.permission)) throw new RuleError(tr('寫入 Action 的角色限制必須為 contributor 或 owner'), 400, 'invalid_input');
    const r = input.rpa || {};
    const sceneId = clean(r.sceneId);
    if (!sceneId) throw new RuleError(tr('rpa.sceneId 必填：RPA 場景 ID'), 400, 'invalid_input');
    const policy = this.writePolicy.require({ pipelineId: pipeline.id, sceneId, revision: r.revision, contentHash: clean(r.contentHash) });
    const spec = normalizeWriteAction(input, policy);
    const a = {
      id, name: clean(input.name), kind: WRITE_KIND, description: clean(input.description) || null, objectKinds: [], pipelineId: pipeline.id,
      ...spec,
      review: { readOnly: false, controlledWrite: publish },
      enabled: publish,
      permission: input.permission || 'contributor',
      updatedAt: nowIso()
    };
    const version = reviewVersion({ before: previous || null, after: actionSpec(a, !previous), policy: policy.hash, pipeline: pipelineDigest(pipeline) });
    const scopes = principal.isAdmin ? ['admin'] : [mode === 'delegated' ? SCOPE_REGISTER_ACTIONS : 'owner', ...(publish ? [SCOPE_PUBLISH_WRITE] : [])];
    const audit = { method: mode, scopes, reviewedVersion: version };
    a.change = { by, ...audit };
    if (publish) a.review = { ...a.review, by: by.id, at: nowIso(), ...audit };
    return { mode, id, action: a, previous, reviewVersion: version, newReview: publish, publishWrite: publish, warnings: [], policy };
  }

  /**
   * 寫入 Action（權限、校驗見 planAction）。授權金鑰必須附審閱版本：
   *   version   dryRun 返回的 reviewVersion，這裡重新計算並核對（不符 409 stale_action）；
   *   verified  採用新版本時，路由已對審閱計劃核對過的 reviewVersion。
   * 負責人附了 version 就核對，沒附時保持原行為。
   */
  upsertAction(t, input, principal, { version = null, verified = null } = {}) {
    const plan = this.planAction(input, principal, { reviewed: verified });
    if (plan.mode === 'delegated' && !verified && (typeof version !== 'string' || !version)) throw new RuleError(tr('授權註冊必須附審閱版本 version：先帶 dryRun: true 調用，把返回的計劃交給用戶審閱，同意後附上返回的 reviewVersion'), 400, 'version_required');
    if (plan.publishWrite && (typeof version !== 'string' || !version)) throw new RuleError(tr('發布寫入 Action 必須附審閱版本 version：先帶 dryRun: true 預檢，核對後附上返回的 reviewVersion'), 400, 'version_required');
    if (version != null && (!verified || plan.publishWrite) && version !== plan.reviewVersion) throw Object.assign(new RuleError(plan.previous ? tr('Action {id} 或這次的修改在審閱後變了：請重新 dryRun 並請用戶再審', { id: plan.previous.id }) : tr('要註冊的 Action 在審閱後變了：請重新 dryRun 並請用戶再審'), 409, 'stale_action'), { current: { reviewVersion: plan.reviewVersion } });
    const a = plan.action;
    if (!plan.previous) a.id = this.nextId(ID_PREFIX.action);
    plan.warnings.forEach(w => t.warn(w));
    this.actions.set(a.id, a);
    t.touch('action', a.id);
    return a;
  }

  /** 採用場景新版本前的審閱版本：Action 目前的內容 + 要採用的版本號與內容雜湊。審閱計劃返回它，授權金鑰採用時附上。 */
  adoptionVersion(action, group) {
    return reviewVersion({ action, to: group.to, contentHash: group.contentHash });
  }

  /** RPA Action：鎖定審閱過的場景版本；啟用前負責人（或授權金鑰）必須確認只讀（沒有業務副作用）。 */
  buildRpaAction(input, id, previous, by, warnings) {
    const spec = normalizeRpaAction(input);
    const fetch = input.kind === '取值';
    const enabled = input.enabled !== false;
    const readOnly = input.review?.readOnly === true;
    if (enabled && !readOnly) throw new RuleError(tr('啟用 RPA Action 前，負責人需要審閱場景並確認只讀（review.readOnly: true）：場景不能有下單、審批、修改數據等業務副作用'), 400, 'review_required');
    // 取值只返回宣告的欄位（白名單）：啟用前要列出返回欄位；SELECT * 時先試取值，再從返回的列名挑
    if (fetch && enabled && !spec.result.fields.length) throw new RuleError(tr('啟用取值 Action 前要列出返回欄位（result.fields）：只返回宣告的欄位；可以先存為草稿，試取值後再挑欄位'), 400, 'fields_required');
    const objectKinds = Array.isArray(input.objectKinds) ? input.objectKinds.map(String).filter(Boolean) : [];
    if (!objectKinds.length) warnings.push(tr('沒有限定適用的客體種類（objectKinds）：任何客體都能掛這個 Action'));
    // 種類變了（校驗 ↔ 取值）也要重新確認：風險不一樣（取值接受調用者入參，結果給更多人看）
    const pipeline = this.pipelines.get(input.pipelineId);
    const sameReview = previous?.review?.readOnly && previous.kind === input.kind && previous.rpa?.revision === spec.rpa.revision && previous.rpa?.contentHash === spec.rpa.contentHash && previous.rpa?.sceneId === spec.rpa.sceneId
      && reviewScope(previous, pipeline) === reviewScope({ inputs: [], ...spec, pipelineId: input.pipelineId }, pipeline);
    const review = readOnly ? (sameReview ? previous.review : { readOnly: true, by: by.id, at: nowIso() }) : { readOnly: false };
    const action = {
      id, name: clean(input.name), kind: input.kind, description: clean(input.description) || null,
      objectKinds, pipelineId: input.pipelineId,
      inputs: [],
      ...spec,
      review,
      enabled,
      permission: ['consumer', 'contributor', 'owner'].includes(input.permission) ? input.permission : fetch ? 'consumer' : 'contributor',
      updatedAt: nowIso()
    };
    if (!fetch && action.permission === 'consumer') warnings.push(tr('RPA 校驗會真實派發運行，建議調用權限至少為 contributor'));
    if (fetch && !action.answers.questions.length && !action.answers.keywords.length) warnings.push(tr('沒有寫能回答的問題（answers）：問答只能靠格式命中或客體選中它'));
    const open = openInputs(action, pipeline);
    if (open.length) warnings.push(tr('場景入參 {list} 整個由調用者決定。如果它決定調用哪個接口或方法，請在管道的 rpa.operationInputs 登記這個場景，並用 rpa.combinations 列出審閱過的組合', { list: open.join(tr('、')) }));
    const long = action.cacheSec > 0 ? (action.inputs || []).filter(isLongText) : [];
    if (long.length) warnings.push(tr('長文字入參 {list} 如果是分頁游標，請把 cacheSec 設為 0：現在 {n} 秒內同樣的參數會返回快取的結果，不會再派發', { list: long.map(d => d.name).join(tr('、')), n: action.cacheSec }));
    return { action, newReview: readOnly && !sameReview };
  }

  /** RPA Action 的配置雜湊（執行開始時快照，寫回前比對）。 */
  actionHash(action) {
    return actionHash(action);
  }

  // ---------------------------------------------------------------- 保鮮觸發器
  /** 時間觸發：L0 有效期到期 → L1，排入重驗隊列。 */
  expirySweep(t, now = Date.now()) {
    const expired = [];
    for (const ref of this.allValidityItems()) {
      if (isExpired(ref.item.validity, now)) {
        demoteToL1(ref.item.validity, 'expired', { by: 'system', note: `有效期至 ${ref.item.validity.expiresAt}` });
        this.touchItem(t, ref);
        expired.push(ref.item.id);
      }
    }
    return expired;
  }

  updateConfig(t, patch, principal) {
    if (!principal?.isAdmin) throw new RuleError(tr('只有管理員可以修改規則參數'), 403, 'forbidden');
    if (patch.domains) {
      if (!Array.isArray(patch.domains) || patch.domains.some(d => !/^[A-Z]{2,6}$/.test(d.code) || !d.name)) throw new RuleError(tr('領域代碼須為 2–6 個大寫字母，並有名稱'), 400);
      this.config.domains = patch.domains;
    }
    if (patch.expiryDays) {
      for (const k of ['assertion', 'relation', 'binding']) Object.assign(this.config.expiryDays[k], patch.expiryDays[k] || {});
    }
    if (patch.highFrequencyRatio !== undefined) this.config.highFrequencyRatio = Math.min(1, Math.max(0.01, Number(patch.highFrequencyRatio)));
    if (patch.validationIntervalHours !== undefined) this.config.validationIntervalHours = Math.max(0, Number(patch.validationIntervalHours));
    // 代碼倉庫（用例的代碼引用）：codeRepos 登記倉庫，codeWeb 是共用的網頁鏈接模板（{repo} {branch} {path}）
    if (patch.codeRepos !== undefined) this.config.codeRepos = normalizeCodeRepos(patch.codeRepos || [], this);
    if (patch.codeWeb !== undefined) {
      const web = clean(patch.codeWeb) || null;
      if (web && !/^https?:\/\/\S+$/i.test(web)) throw new RuleError(tr('代碼網頁鏈接模板必須是 http 或 https'), 400, 'invalid_input');
      if (web) this.config.codeWeb = web; else delete this.config.codeWeb;
    }
    t.configChanged = true;
    return this.config;
  }

  // ---------------------------------------------------------------- 治理視圖
  revalidationQueue() {
    const out = [];
    for (const ref of this.allValidityItems()) {
      const v = ref.item.validity;
      if (!v.pending || v.level === 'E1') continue;
      const usage = this.usage.subjects[ref.subject?.id]?.count || 0;
      const cost = ref.subject?.errorCost ?? 3;
      out.push({
        id: ref.item.id, kind: ref.kind, level: v.level, pending: v.pending,
        subject: this.subjectSummary(ref.subject),
        summary: ref.kind === 'assertion' ? ref.item.content : ref.kind === 'binding' ? tr('綁定客體 {id}（{name}）', { id: ref.item.objectId, name: this.objects.get(ref.item.objectId)?.name || '?' }) : `${this.subjects.get(ref.item.from)?.name} –${ref.item.type}→ ${this.subjects.get(ref.item.to)?.name}`,
        owner: ref.subject?.owner || null,
        usage, errorCost: cost, priority: (usage + 1) * cost,
        hasValidateAction: !!(v.evidence.actionId || this.findValidateAction(ref))
      });
    }
    return out.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  }

  /**
   * 校驗 Action 是否足以證明該條目：
   *  - 綁定：客體存在即可（exists）。
   *  - 斷言：必須比對內容（equals + 斷言帶結構化值）；客體存在不代表陳述正確。
   *  - 關係：exists 且請求模板引用了關係本身（{item.from} / {item.to} 等）。
   */
  actionSuits(action, ref) {
    if (action?.kind !== '校驗' || action.enabled === false) return false;
    const mode = action.check?.mode || 'exists';
    if (ref.kind === 'binding') return mode === 'exists';
    if (ref.kind === 'assertion') return mode === 'equals' && !!ref.item.structured;
    if (ref.kind === 'relation') return mode === 'exists' && JSON.stringify(action.request || {}).includes('{item.');
    return false;
  }

  findValidateAction(ref) {
    const v = ref.item.validity;
    const objectIds = ref.kind === 'binding' ? [ref.item.objectId] : v.evidence.objectIds;
    const preferred = v.evidence.actionId && this.actions.get(v.evidence.actionId);
    if (preferred && this.actionSuits(preferred, ref)) {
      const oid = objectIds.find(id => this.objects.get(id)?.actionIds?.includes(preferred.id)) || objectIds[0];
      if (oid) return { action: preferred, objectId: oid };
    }
    for (const oid of objectIds) {
      const o = this.objects.get(oid);
      if (!o || o.status === '下線') continue;
      for (const aid of o.actionIds || []) {
        const a = this.actions.get(aid);
        if (this.actionSuits(a, ref)) return { action: a, objectId: oid };
      }
    }
    return null;
  }

  levelDistribution() {
    const dist = { binding: {}, assertion: {}, relation: {} };
    for (const k of Object.keys(dist)) for (const l of Object.keys(LEVEL_RANK)) dist[k][l] = 0;
    for (const ref of this.allValidityItems()) dist[ref.kind][ref.item.validity.level] += 1;
    const subjects = { L0: 0, L1: 0, L2: 0 };
    for (const s of this.subjects.values()) if (s.type !== '別名') subjects[this.subjectLevel(s)] += 1;
    return { ...dist, subject: subjects };
  }

  /** 健康指標（試點期每週查看）。 */
  health({ windowDays = 7 } = {}) {
    const since = Date.now() - windowDays * 86400000;
    const canonical = [...this.subjects.values()].filter(s => s.type !== '別名');
    const used = canonical.map(s => ({ s, count: this.usage.subjects[s.id]?.count || 0 })).filter(x => x.count > 0).sort((a, b) => b.count - a.count);
    const ratio = this.config.highFrequencyRatio || 0.2;
    const hot = used.length ? used.slice(0, Math.max(1, Math.ceil(used.length * ratio))).map(x => x.s) : canonical;
    const hasL0 = s => this.subjectLevel(s) === 'L0' || s.assertions.some(a => a.validity.level === 'L0');
    const covered = hot.filter(hasL0).length;
    const gaps = [...this.gaps.values()];
    const fb = [...this.feedback.values()];
    const queue = this.revalidationQueue();
    return {
      l0Coverage: { value: hot.length ? covered / hot.length : null, covered, total: hot.length, basis: used.length ? tr('被高頻問到的前 {pct}% 主體', { pct: Math.round(ratio * 100) }) : tr('尚無使用數據，按全部規範主體計算') },
      pendingRevalidation: { value: queue.length, byReason: queue.reduce((m, q) => ({ ...m, [q.pending.reason]: (m[q.pending.reason] || 0) + 1 }), {}) },
      uncoveredQueries: { value: gaps.reduce((n, g) => n + (g.occurrences || []).filter(o => Date.parse(o.at) >= since).length, 0), total: gaps.reduce((n, g) => n + (g.count || 0), 0), openGaps: gaps.filter(g => g.status === 'open').length },
      l0ErrorFeedback: { value: fb.filter(f => f.wasLevel === 'L0' && Date.parse(f.createdAt) >= since).length, total: fb.filter(f => f.wasLevel === 'L0').length },
      dynamicFetch: (() => {
        const recent = (this.usage.dynamic?.recent || []).filter(x => Date.parse(x.at) >= since);
        const fetched = recent.filter(x => x.ok).length;
        return { value: recent.length ? fetched / recent.length : null, fetched, total: recent.length };
      })(),
      windowDays,
      totals: { subjects: canonical.length, aliases: this.subjects.size - canonical.length, objects: this.objects.size, relations: this.relations.size, assertions: canonical.reduce((n, s) => n + s.assertions.length, 0), actions: this.actions.size, pipelines: this.pipelines.size, openConflicts: [...this.conflicts.values()].filter(c => c.status === 'open').length, openFeedback: fb.filter(f => f.status === 'open').length },
      levels: this.levelDistribution(),
      documents: this.docs.health(),
      topSubjects: used.slice(0, 10).map(x => ({ ...this.subjectSummary(x.s), usage: x.count, hasL0: hasL0(x.s) }))
    };
  }
}

const KNOWLEDGE_README = `# 私有領域知識庫

本目錄由「供應鏈技術知識體系」服務自動維護，也可以直接在 Git 中審閱與編輯（服務會定期拉取並重新載入）。

| 路徑 | 內容 |
| --- | --- |
| \`config.yaml\` | 領域代碼、有效期初值等規則參數 |
| \`subjects/S-*.yaml\` | 主體；其下掛「客體綁定 bindings」與「斷言 assertions」 |
| \`objects/O-*.yaml\` | 客體（數字 / 制度 / 物理） |
| \`relations/R-*.yaml\` | 主體之間的關係（11 種閉集），帶有效性 |
| \`actions/ACT-*.yaml\` | Action（校驗 / 取值，只讀） |
| \`pipelines/P-*.yaml\` | 管道（數據源連接；憑證以 \`\${env:變數}\` 引用，不入庫） |
| \`governance/\` | 衝突、反饋、知識缺口 |
| \`docs/\` | 文檔庫：文件夾就是目錄，已發布文檔 \`DOC-*.md\`，草稿在 \`docs/_drafts/\`（見 \`docs/README.md\`） |
| \`doc-templates/TPL-*.yaml\` | 文檔模板：欄位、章節、審閱與複審規則 |
| \`stats/usage.yaml\` | 主體被使用次數（用於重驗優先級與 L0 覆蓋率） |

有效性層級：L0 可靠 / L1 參考 / L2 探索 / E1 失效。人或智能體提交的知識最高 L1；
L0 只能通過 Action 校驗或負責人確認晉升。E1 不刪除。
`;
