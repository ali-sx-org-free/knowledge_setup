// 對外問答的開放範圍（docs/design/public-qa.md §5）：按服務的規則算出能用來回答的文檔、章節、主體、斷言和關係，
// 把它們清洗成「對外看到的樣子」（引用改寫、客體和網址刪去），並做對外體檢 P1～P7。
// 白名單：只有貼了指定標籤、放在指定文件夾或單獨加入的內容才是候選；排除優先；新進入範圍的內容要確認後才用。
// 結果按知識庫的寫入計數（store.gen）和服務設定的版本快取：任何寫入都會讓下次讀取重算。
import { createHash } from 'node:crypto';
import { parseSections, REF_RE } from '../../web/assets/markdown.js';
import { replaceCharts } from '../../web/assets/chart-core.js';
import { headingAliases, localizeTemplate } from '../store/doc-templates.js';
import { serviceEtag } from '../store/qa-services.js';
import { sourceOf, RuleError } from '../store/validity.js';
import { tr, tk } from '../i18n/index.js';
import { fold } from './qa-lang.js';

// 體檢結果按鍵和參數存（範圍計算有快取，跨請求共用），輸出時才按請求語言翻譯
const lm = (key, params = {}) => ({ msgKey: key, msgParams: params });
const tplName = (tpl, fallback) => (tpl ? localizeTemplate(tpl).label : fallback);
const lintOut = l => { const { msgKey, msgParams, tpl, ...rest } = l; return msgKey ? { ...rest, message: tr(msgKey, tpl ? { ...msgParams, template: tplName(tpl) } : msgParams) } : l; };

export const OPEN_RELATIONS = ['是一種', '組成', '後續', '計算自'];
// 知識 ID：主體 S-INV-0012、客體 O-0001、斷言 A-0001、關係 R-0001、文檔 DOC-0001 等
export const KNOWLEDGE_ID_RE = /\b(?:S-[A-Z][A-Z0-9]{1,5}-\d{2,}|(?:O|B|A|R|P|C|F|G)-\d{3,}|(?:DOC|TPL|FILE|ACT|SVC)-\d{2,})\b/g;
export const URL_RE = /(?:\b[a-z][a-z0-9+.-]{1,15}:\/\/|\bwww\.)[^\s<>()[\]{}「」『』，。；、！？"'`]+/gi;
const PRIVATE_HOST = /^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|[^.]+$)|\.(?:local|internal|corp|lan|intranet|intra|home|localdomain)$/i;
const CODE_LIKE = [
  /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/,                 // snake_case
  /(?:^|\s)(?:\/[\w.-]+){2,}/,                      // 路徑
  /\b(?:select|insert|update|delete)\b[\s\S]{1,80}\b(?:from|into|set|where)\b/i, // SQL
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/,                    // IP
  /\b[a-z]+[A-Z][A-Za-z]*\(\)/                      // 方法調用
];
const EXAMPLE_HEADINGS = new Set(['示例', '例子', '範例', '范例', 'examples', 'example']);
const lower = s => String(s ?? '').toLowerCase();
const sha = v => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');

const REMOVE_REASON = { O: tk('客體'), FILE: tk('附件'), ACT: tk('Action'), P: tk('管道'), B: tk('客體綁定') };
const R_IMG = tk('圖片');
const R_CHART = tk('圖表');
const R_URL = tk('網址');
const R_HTML = tk('HTML');
const R_ASSERT = tk('斷言不對外');
const R_REF = tk('內部引用');

/** 已登記的數字客體（表、字段、接口、代碼、配置項、監控指標）的定位和像代碼的名稱：出現在對外文字裡就是 P1。 */
export function objectTerms(store) {
  if (store._qaObjTerms?.gen === store.gen) return store._qaObjTerms.terms;
  const terms = new Map();
  const add = (s, o) => {
    const v = String(s || '').trim();
    if (v.length >= 4) terms.set(v.toLowerCase(), o);
  };
  for (const o of store.objects.values()) {
    if (o.category !== '數字') continue;
    if (o.locator) {
      add(o.locator, o);
      const last = String(o.locator).split(/[/.:#]/).filter(Boolean).pop();
      if (last && /[_\d-]/.test(last) && last.length >= 5) add(last, o);
    }
    for (const tok of String(o.name || '').split(/\s+/)) if (/[A-Za-z]/.test(tok) && /[._/\d-]/.test(tok) && tok.length >= 5 && !/[^\x20-\x7e]/.test(tok)) add(tok, o);
  }
  store._qaObjTerms = { gen: store.gen, terms };
  return terms;
}

/** 文字裡出現的客體定位或名稱。 */
export function objectHits(store, text) {
  const l = lower(text);
  const f = fold(text);
  const out = [];
  for (const [term, o] of objectTerms(store)) if (l.includes(term) || f.includes(fold(term))) out.push({ term, objectId: o.id });
  return out;
}

/** 文字裡出現的屏蔽詞。繁體和簡體當成同一個詞：填「內部系統」，答案裡的「内部系统」也攔得住。 */
export const blockedHits = (blocked, text) => {
  const f = fold(text);
  return (blocked || []).filter(b => b && f.includes(fold(b)));
};

export function urlInfo(url) {
  const u = String(url);
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(u)?.[1]?.toLowerCase() || (u.toLowerCase().startsWith('www.') ? 'http' : null);
  const host = (/^(?:[a-z][a-z0-9+.-]*:\/\/)?([^/:?#]+)/i.exec(u)?.[1] || '').toLowerCase();
  return { url: u, internal: !['http', 'https'].includes(scheme) || PRIVATE_HOST.test(host) };
}

/**
 * 清洗：把內部文字改寫成可以交給模型的對外文字（設計 §5.2）。
 *   [[S-…]] → 主體名稱；[[DOC-…]] → 《文檔標題》；[[A-…]] → 斷言內容（能對外時），否則刪去；
 *   [[O-…]]、[[FILE-…]]、[[ACT-…]] 等刪去；圖片、HTML、網址刪去，鏈接只留文字；代碼塊去掉圍欄。
 */
export function sanitize(store, raw, { assertionText = () => null } = {}) {
  const rewrites = [];
  const removed = [];
  const internalUrls = [];
  // 圖表整段去掉：配置裡是內部的列名、原碼和附件編號，數據也沒有開放
  let s = replaceCharts(raw, () => { removed.push({ ref: 'kb-chart', reason: R_CHART }); return ''; });
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, m => { removed.push({ ref: m.slice(0, 80), reason: R_IMG }); return ''; });
  s = s.replace(/\[([^\]\n]+)\]\(([^)\n]*)\)/g, (m, label, href) => {
    const info = urlInfo(href);
    if (info.internal) internalUrls.push(href);
    removed.push({ ref: href.slice(0, 120), reason: R_URL });
    return label;
  });
  s = s.replace(REF_RE, (m, id) => {
    const prefix = id.split('-')[0];
    if (prefix === 'S') {
      const name = store.subjects.get(id)?.name;
      if (name) { rewrites.push({ from: m, to: name }); return name; }
    } else if (prefix === 'DOC') {
      const title = store.docs.docs.get(id)?.pub?.meta.title;
      if (title) { rewrites.push({ from: m, to: `《${title}》` }); return `《${title}》`; }
    } else if (prefix === 'A') {
      const content = assertionText(id);
      if (content) { rewrites.push({ from: m, to: content }); return content; }
      removed.push({ ref: m, reason: R_ASSERT });
      return '';
    }
    removed.push({ ref: m, reason: REMOVE_REASON[prefix] || R_REF });
    return '';
  });
  s = s.replace(/<\/?[a-z][^>]*>/gi, m => { removed.push({ ref: m.slice(0, 60), reason: R_HTML }); return ''; });
  s = s.replace(URL_RE, m => {
    const info = urlInfo(m);
    if (info.internal) internalUrls.push(m);
    removed.push({ ref: m.slice(0, 120), reason: R_URL });
    return '';
  });
  s = s.split('\n').filter(l => !/^\s*(```|~~~)/.test(l)).join('\n');
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/（\s*見\s*）|\(\s*see\s*\)/gi, '').trim();
  return { text: s, rewrites, removed, internalUrls };
}

/** 對外體檢 P1～P4（一段已清洗的文字）。 */
function lintText(store, text, { blocked, internalUrls = [], systems, where = null }) {
  const out = [];
  const at = where ? { section: where } : {};
  for (const h of objectHits(store, text)) out.push({ code: 'P1', level: 'error', ...at, term: h.term, ...lm(tk('寫了內部的系統、表、字段或接口名稱「{term}」'), { term: h.term }) });
  const ids = [...new Set(String(text).match(KNOWLEDGE_ID_RE) || [])];
  for (const id of ids) out.push({ code: 'P2', level: 'error', ...at, term: id, ...lm(tk('寫了知識庫的內部編號 {id}'), { id }) });
  for (const u of [...new Set(internalUrls)]) out.push({ code: 'P2', level: 'error', ...at, term: u, ...lm(tk('引用了內部網址 {url}（網址會刪去，但周圍的文字可能也是內部資料）'), { url: u.slice(0, 80) }) });
  for (const b of blockedHits(blocked, text)) out.push({ code: 'P2', level: 'error', ...at, term: b, ...lm(tk('出現屏蔽詞「{term}」'), { term: b }) });
  for (const re of CODE_LIKE) {
    const m = re.exec(text);
    if (m) { out.push({ code: 'P3', level: 'hint', ...at, term: m[0].trim().slice(0, 60), ...lm(tk('有像代碼的文字「{term}」：看一下是不是內部資料'), { term: m[0].trim().slice(0, 60) }) }); break; }
  }
  for (const s of systems) {
    if (s.name.length >= 2 && String(text).includes(s.name) && !blockedHits(blocked, s.name).length) out.push({ code: 'P4', level: 'hint', ...at, term: s.name, ...lm(tk('提到系統「{name}」：外部的人可能看不懂。可以說就不用管，不想讓外部知道就加進屏蔽詞'), { name: s.name }) });
  }
  return out;
}

const dedupeLint = list => {
  const seen = new Set();
  return list.filter(l => {
    const k = `${l.code}|${l.term || ''}|${l.section || ''}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/** 關係寫成一句話（交給模型；知識內容本身是繁體原文）。 */
export function relationSentence(type, from, to) {
  if (type === '是一種') return `${from}是一種${to}`;
  if (type === '組成') return `${from}是${to}的一部分`;
  if (type === '後續') return `${from}之後是${to}`;
  if (type === '計算自') return `${from}由${to}計算得出`;
  return `${from} ${type} ${to}`;
}

const tagVia = (tags, wanted) => tags.filter(tg => wanted.has(lower(tg))).map(tg => `tag:${tg}`);

/** 客體，不含文檔庫自己登記的那些（文檔本身已經算過）。 */
export const ownObjects = store => [...store.objects.values()].filter(o => !store.docs.managedInfo(o));

/** 「全庫」服務能查的資料有多少份。 */
function librarySize(store) {
  const docs = store.docs.docs.size;
  const subjects = [...store.subjects.values()].filter(s => s.type !== '別名').length;
  return { docs, subjects, pending: 0, errors: 0, inUse: docs + subjects + ownObjects(store).length + store.docs.files.files.size };
}

export class QaScope {
  constructor(store) {
    this.store = store;
    this.cache = new Map();
  }

  /** 一個服務的開放範圍（快取）。 */
  compute(svc) {
    const key = `${this.store.gen}:${serviceEtag(svc)}`;
    const hit = this.cache.get(svc.id);
    if (hit?.key === key) return hit.value;
    const value = this.build(svc);
    this.cache.set(svc.id, { key, value });
    return value;
  }

  build(svc) {
    const st = this.store;
    const sc = svc.scope;
    // 「全庫」不挑也不批准：由 qa-library.js 直接讀，這裡只給數量
    if (sc.all) return { items: [], byId: new Map(), counts: librarySize(st), openSubjects: new Set(), openDocs: new Set(), assertionOpen: new Map() };
    const confirmed = new Map((sc.confirmed || []).map(c => [c.id, c]));
    const held = sc.held || {};
    const blocked = sc.blockedTerms || [];
    const now = Date.now();
    const items = [];
    const levelOk = l => l === 'L0' || (sc.subjects.allowL1 && l === 'L1');
    const stateOf = item => {
      if (item.excluded) return '不會用到';
      const errors = item.lint.some(l => l.level === 'error');
      const isConfirmed = confirmed.has(item.id) && !held[item.id];
      if (errors) return isConfirmed || (!sc.confirmNew && !held[item.id]) ? '暫停使用' : '待確認';
      if (held[item.id] || (sc.confirmNew && !isConfirmed)) return '待確認';
      return '使用中';
    };

    // ---- 主體
    const subjTags = new Set(sc.subjects.tags.map(lower));
    const subjInclude = new Set(sc.subjects.include);
    const subjExclude = new Set(sc.subjects.exclude);
    const subjects = [];
    for (const s of st.subjects.values()) {
      const via = [...tagVia(s.tags || [], subjTags), ...(subjInclude.has(s.id) ? ['include'] : [])];
      if (via.length) subjects.push({ s, via });
    }
    const candidateIds = new Set(subjects.map(x => x.s.id));
    // 沒有開放的系統類主體：文字裡提到時 P4 提示
    const systems = [...st.subjects.values()].filter(s => s.type === '系統' && !candidateIds.has(s.id));
    // 能對外的斷言（給文檔裡的 [[A-…]] 改寫用）：候選主體中、未排除、種類和層級符合的
    const assertionOpen = new Map();
    for (const { s } of subjects) {
      if (subjExclude.has(s.id) || s.type === '別名') continue;
      for (const a of s.assertions) if (sc.subjects.assertionTypes.includes(a.type) && levelOk(a.validity.level) && String(a.content || '').trim()) assertionOpen.set(a.id, a);
    }
    const san = textIn => sanitize(st, textIn, { assertionText: id => assertionOpen.get(id)?.content || null });

    for (const { s, via } of subjects) {
      const item = { id: s.id, kind: 'subject', name: s.name, type: s.type, via, lint: [], excluded: false, reason: null };
      if (subjExclude.has(s.id)) Object.assign(item, { excluded: true, by: 'self', reason: tk('你設為不公開') });
      else if (s.type === '別名') Object.assign(item, { excluded: true, reason: tk('別名只用來理解問題') });
      const level = st.subjectLevel(s);
      const def = s.definition ? san(s.definition) : null;
      const view = {
        level,
        definition: def ? { text: def.text, used: !item.excluded && levelOk(level) && !!def.text, reason: levelOk(level) ? null : tk('還沒有確認（不是 L0）'), pending: level === 'L1' } : null,
        assertions: s.assertions.map(a => {
          const c = san(a.content || '');
          const lv = a.validity.level;
          let reason = null;
          if (!sc.subjects.assertionTypes.includes(a.type)) reason = tk('這種知識不公開');
          else if (lv === 'L2' || lv === 'E1') reason = tk('還沒有確認（不是 L0）');
          else if (!levelOk(lv)) reason = tk('還沒有確認（不是 L0）');
          else if (!c.text) reason = tk('沒有文字');
          return { id: a.id, type: a.type, level: lv, used: !item.excluded && !reason, reason, text: c.text, pending: lv === 'L1', removed: c.removed, internalUrls: c.internalUrls };
        }),
        relations: []
      };
      if (!item.excluded) {
        const texts = [view.definition?.used ? view.definition.text : null, ...view.assertions.filter(a => a.used).map(a => a.text)].filter(Boolean);
        for (const tx of texts) item.lint.push(...lintText(st, tx, { blocked, systems }));
        for (const a of view.assertions) if (a.used) item.lint.push(...lintText(st, '', { blocked, internalUrls: a.internalUrls, systems: [] }));
        item.lint = dedupeLint(item.lint);
        item.hasContent = texts.length > 0;
        // 沒有能說的內容：批准了也答不出東西，所以不等批准，直接標明用不上；補了內容後會自己變成待確認
        if (!item.hasContent) {
          Object.assign(item, { excluded: true, empty: true, reason: tk('還沒有能公開的內容') });
          item.lint.push({ code: 'P6', level: 'hint', ...lm(tk('沒有已確認（L0）的定義、規則或約束：先在知識庫確認這條知識，確認後會自動出現在「待批准」')) });
        }
      }
      item.view = view;
      item.version = sha({ d: view.definition?.text || null, a: view.assertions.filter(a => a.used).map(a => [a.id, a.text]) }).slice(0, 12);
      item.reviewVersion = sha({ id: s.id, version: item.version, view: { d: view.definition, a: view.assertions.map(({ removed, internalUrls, reason, ...rest }) => rest) } });
      item.enteredBy = sc.includedBy?.[s.id] ? { ...sc.includedBy[s.id], via: 'include' } : s.tagsBy ? { ...s.tagsBy, at: s.tagsAt || null, via: 'tag' } : s.createdBy ? { ...s.createdBy, at: s.createdAt || null, via: 'tag' } : null;
      item.ownerIds = s.ownerIds || [];
      item.changedAt = [s.updatedAt, s.tagsAt].filter(Boolean).sort().pop() || null;
      items.push(item);
    }

    // ---- 文檔
    const docTags = new Set(sc.docs.tags.map(lower));
    const docInclude = new Set(sc.docs.include);
    const docExclude = new Set(sc.docs.exclude);
    const lib = st.docs;
    for (const doc of lib.docs.values()) {
      const head = lib.head(doc).meta;
      const folder = lib.folderOf(doc);
      const via = [
        ...tagVia(head.tags || [], docTags),
        ...sc.docs.folders.filter(f => folder === f || folder.startsWith(`${f}/`)).map(f => `folder:${f}`),
        ...(docInclude.has(doc.id) ? ['include'] : [])
      ];
      if (!via.length) continue;
      const m = doc.pub?.meta || head;
      const tpl = st.docTemplates.get(m.template);
      const item = { id: doc.id, kind: 'doc', title: m.title, template: m.template, templateName: tpl?.name || m.template, tpl, folder, via, lint: [], excluded: false, reason: null, version: doc.pub?.meta.version ?? null };
      if (docExclude.has(doc.id)) Object.assign(item, { excluded: true, by: 'self', reason: tk('你設為不公開') });
      else if (!doc.pub) Object.assign(item, { excluded: true, reason: tk('還沒有發布') });
      else if (doc.pub.meta.status === '已廢止') Object.assign(item, { excluded: true, reason: tk('已廢止') });
      else if (sc.docs.excludeTemplates.includes(m.template) || doc.pub.meta.generated) {
        Object.assign(item, { excluded: true, by: 'template', reason: tk('這類文檔不公開') });
        item.lint.push({ code: 'P5', level: 'hint', ...lm(tk('「{template}」這類文檔設為不公開'), { template: tpl?.name || m.template }), ...(tpl ? { tpl } : {}) });
      }
      const excludedHeadings = new Set();
      for (const h of sc.docs.excludeSections[m.template] || []) {
        const sec = tpl?.sections?.find(x => x.heading === h);
        for (const a of sec ? headingAliases(tpl, sec) : [lower(h)]) excludedHeadings.add(a);
      }
      const docOnly = new Set((sc.docs.sections?.[doc.id] || []).map(lower));
      const rewrites = [];
      const removed = [];
      const sections = doc.pub ? parseSections(doc.pub.body).map(sec => {
        const path = sec.path.map(lower);
        let reason = null;
        let by = null;
        if (path.some(p => excludedHeadings.has(p))) { reason = tk('這類章節不公開'); by = 'template'; }
        else if (path.some(p => docOnly.has(p))) { reason = tk('你設為不公開'); by = 'doc'; }
        // cause：是哪一節的設定（可能是上一級章節），恢復公開時改的是它
        if (reason) return { heading: sec.heading, path: sec.path, anchor: sec.anchor, used: false, reason, by, ...(by === 'doc' ? { cause: sec.path[path.findIndex(p => docOnly.has(p))] } : {}) };
        const c = san(sec.text);
        if (!c.text) return { heading: sec.heading, path: sec.path, anchor: sec.anchor, used: false, reason: tk('沒有文字'), by: 'blank' };
        rewrites.push(...c.rewrites);
        removed.push(...c.removed);
        const example = sec.path.some(p => EXAMPLE_HEADINGS.has(lower(p)));
        if (!item.excluded) item.lint.push(...lintText(st, c.text, { blocked, internalUrls: c.internalUrls, systems, where: sec.heading || null }));
        return { heading: sec.heading, path: sec.path, anchor: sec.anchor, used: true, text: c.text, ...(example ? { example: true } : {}) };
      }) : [];
      if (!item.excluded && !sections.some(x => x.used)) Object.assign(item, { excluded: true, empty: true, reason: tk('還沒有能公開的內容') });
      if (!item.excluded && tpl?.purpose === '管理' && doc.pub?.meta.review?.nextAt && Date.parse(doc.pub.meta.review.nextAt) < now) {
        item.lint.push({ code: 'P7', level: 'hint', ...lm(tk('已超過複審日期，內容可能過時：仍然會用來回答，請負責人複審')) });
      }
      item.lint = dedupeLint(item.lint);
      item.view = { sections, rewrites: dedupe(rewrites), removed: dedupe(removed) };
      item.reviewVersion = sha({ id: doc.id, version: item.version, sections: sections.map(x => [x.heading, x.used, x.text || x.by]) });
      const pubM = doc.pub?.meta;
      item.enteredBy = sc.includedBy?.[doc.id] ? { ...sc.includedBy[doc.id], via: 'include' } : head.updatedBy ? { ...head.updatedBy, at: head.updatedAt || null, via: via[0].split(':')[0] } : head.createdBy ? { ...head.createdBy, at: head.createdAt || null, via: via[0].split(':')[0] } : pubM?.change?.publishedBy ? { ...pubM.change.publishedBy, via: via[0].split(':')[0] } : null;
      item.ownerIds = doc.pub ? lib.reviewersOf(doc) : [];
      item.changedAt = [pubM?.change?.publishedAt, head.updatedAt].filter(Boolean).sort().pop() || null;
      items.push(item);
    }

    // ---- 狀態、確認記錄；關係只連使用中的主體
    for (const item of items) {
      item.state = stateOf(item);
      const c = confirmed.get(item.id);
      item.confirmed = c && !held[item.id] ? c : null;
      item.held = held[item.id] || null;
      item.errors = item.lint.filter(l => l.level === 'error').length;
    }
    const openSubjects = new Set(items.filter(i => i.kind === 'subject' && i.state === '使用中').map(i => i.id));
    for (const item of items) {
      if (item.kind !== 'subject' || item.state !== '使用中') continue;
      for (const r of st.relations.values()) {
        if (!OPEN_RELATIONS.includes(r.type) || !levelOk(r.validity.level)) continue;
        if (r.from !== item.id && r.to !== item.id) continue;
        if (!openSubjects.has(r.from) || !openSubjects.has(r.to)) continue;
        item.view.relations.push({ id: r.id, type: r.type, level: r.validity.level, text: relationSentence(r.type, st.subjects.get(r.from).name, st.subjects.get(r.to).name), pending: r.validity.level === 'L1' });
      }
    }
    const byId = new Map(items.map(i => [i.id, i]));
    const count = (kind, state) => items.filter(i => i.kind === kind && i.state === state).length;
    const counts = {
      docs: Object.fromEntries(['使用中', '待確認', '暫停使用', '不會用到'].map(s => [s, count('doc', s)])),
      subjects: Object.fromEntries(['使用中', '待確認', '暫停使用', '不會用到'].map(s => [s, count('subject', s)])),
      assertions: items.filter(i => i.kind === 'subject' && i.state === '使用中').reduce((n, i) => n + i.view.assertions.filter(a => a.used).length, 0),
      pending: items.filter(i => i.state === '待確認').length,
      errors: items.filter(i => !i.excluded && i.errors).length,
      inUse: items.filter(i => i.state === '使用中').length
    };
    return { items, byId, counts, openSubjects, openDocs: new Set(items.filter(i => i.kind === 'doc' && i.state === '使用中').map(i => i.id)), assertionOpen };
  }

  /**
   * 挑選內容用的候選：不看範圍規則，列出知識庫裡的文檔或主體，標明已在範圍裡、能不能公開和原因。
   * 只對這一頁的內容做體檢（清洗全文比較花時間）。
   */
  candidates(svc, { kind = 'doc', q = '', tag = '', folder = '', type = '', only = '', offset = 0, limit = 30 } = {}) {
    const st = this.store;
    const cur = this.compute(svc);
    const words = fold(q).split(/\s+/).filter(Boolean);
    const hit = (...texts) => { const f = fold(texts.flat().filter(Boolean).join(' ')); return words.every(w => f.includes(w)); };
    const hasTag = tags => !tag || (tags || []).some(x => lower(x) === lower(tag));
    let rows;
    if (kind === 'subject') {
      rows = [...st.subjects.values()].filter(s => s.type !== '別名' && hasTag(s.tags) && (!type || s.type === type) && hit(s.name, s.id, st.aliasesOf(s.id).map(a => a.name), s.tags || []))
        .map(s => ({ id: s.id, kind, label: s.name, type: s.type, tags: s.tags || [] }));
    } else {
      rows = [...st.docs.docs.values()].map(doc => ({ doc, m: (doc.pub || st.docs.head(doc)).meta, f: st.docs.folderOf(doc) }))
        .filter(({ doc, m, f }) => hasTag(st.docs.head(doc).meta.tags) && (!folder || f === folder || f.startsWith(`${folder}/`)) && (!type || m.template === type) && hit(m.title, doc.id, m.summary, f, m.tags || []))
        .map(({ doc, m, f }) => ({ id: doc.id, kind, label: m.title, template: m.template, templateName: tplName(st.docTemplates.get(m.template), m.template), folder: f, tags: st.docs.head(doc).meta.tags || [] }));
    }
    const inScope = id => { const i = cur.byId.get(id); return !!i && i.by !== 'self'; };
    if (only === 'out') rows = rows.filter(x => !inScope(x.id));
    // 現在就能用的排前面（粗略判斷，只影響順序）；能不能用、為什麼不能用，下面逐項算
    const { docs: dr, subjects: sr } = svc.scope;
    const likely = x => (kind === 'doc'
      ? !!st.docs.docs.get(x.id).pub && !dr.excludeTemplates.includes(x.template)
      : st.subjects.get(x.id).assertions.some(a => sr.assertionTypes.includes(a.type) && (a.validity.level === 'L0' || (sr.allowL1 && a.validity.level === 'L1'))));
    rows = rows.map(x => ({ x, first: likely(x) ? 0 : 1 })).sort((a, b) => a.first - b.first || a.x.label.localeCompare(b.x.label, 'zh-Hant') || a.x.id.localeCompare(b.x.id)).map(r => r.x);
    const total = rows.length;
    const page = rows.slice(offset, offset + limit);
    const ids = page.map(x => x.id);
    const probe = structuredClone(svc);
    Object.assign(probe.scope.docs, { tags: [], folders: [], include: kind === 'doc' ? ids : [], exclude: [] });
    Object.assign(probe.scope.subjects, { tags: [], include: kind === 'subject' ? ids : [], exclude: [] });
    probe.scope.confirmed = [];
    probe.scope.held = {};
    const checked = this.build(probe).byId;
    return {
      total, offset, limit,
      items: page.map(x => {
        const c = checked.get(x.id);
        const now = cur.byId.get(x.id);
        const pieces = kind === 'doc' ? c?.view.sections.filter(s => s.used).length || 0 : c?.view.assertions.filter(a => a.used).length || 0;
        return { ...x, inScope: inScope(x.id), state: now?.state || null, usable: !!c && !c.excluded, reason: c?.reason ? tr(c.reason) : null, errors: c?.errors || 0, lint: (c?.lint || []).map(lintOut), pieces };
      })
    };
  }

  /** 規則表單的選項：現有的標籤、文件夾、模板（帶章節）和主體類型，各帶數量。 */
  options() {
    const st = this.store;
    const count = list => [...list.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map())].map(([value, n]) => ({ value, count: n })).sort((a, b) => a.value.localeCompare(b.value, 'zh-Hant'));
    const docs = [...st.docs.docs.values()];
    const folders = docs.flatMap(d => { const parts = String(st.docs.folderOf(d) || '').split('/').filter(Boolean); return parts.map((_, i) => parts.slice(0, i + 1).join('/')); });
    const byTpl = new Map(count(docs.map(d => (d.pub || st.docs.head(d)).meta.template)).map(x => [x.value, x.count]));
    const subjects = [...st.subjects.values()].filter(s => s.type !== '別名');
    return {
      docTags: count(docs.flatMap(d => st.docs.head(d).meta.tags || [])),
      subjectTags: count(subjects.flatMap(s => s.tags || [])),
      folders: count(folders),
      templates: [...st.docTemplates.values()].map(x => { const l = localizeTemplate(x); return { id: x.id, name: tplName(x, x.id), count: byTpl.get(x.id) || 0, sections: (x.sections || []).map((s, i) => ({ heading: s.heading, label: l.sections[i]?.headingText || s.heading })) }; }).sort((a, b) => a.id.localeCompare(b.id)),
      subjectTypes: count(subjects.map(s => s.type))
    };
  }

  /** 一項的「對外看到的樣子」（API 和後台）。 */
  itemView(item) {
    const base = {
      id: item.id, kind: item.kind, ...(item.kind === 'doc' ? { title: item.title, template: item.template, templateName: tplName(item.tpl, item.templateName), folder: item.folder } : { name: item.name, type: item.type }),
      version: item.version, state: item.state, via: item.via, reason: item.reason ? tr(item.reason) : null, ...(item.by ? { by: item.by } : {}), errors: item.errors,
      lint: item.lint.map(lintOut), enteredBy: item.enteredBy, confirmed: item.confirmed, held: item.held, ownerIds: item.ownerIds, reviewVersion: item.reviewVersion
    };
    if (item.kind === 'doc') {
      return { ...base, sections: item.view.sections.map(s => ({ heading: s.heading, path: s.path, anchor: s.anchor, used: s.used, ...(s.used ? { text: s.text } : { reason: tr(s.reason), ...(s.by ? { by: s.by } : {}), ...(s.cause ? { cause: s.cause } : {}) }), ...(s.example ? { example: true } : {}) })), rewrites: item.view.rewrites, removed: item.view.removed.map(r => ({ ...r, reason: tr(r.reason) })) };
    }
    const v = item.view;
    return {
      ...base, level: v.level,
      definition: v.definition ? { text: v.definition.text, used: v.definition.used, reason: v.definition.reason ? tr(v.definition.reason) : null } : null,
      assertions: v.assertions.map(a => ({ id: a.id, type: a.type, level: a.level, used: a.used, reason: a.reason ? tr(a.reason) : null, text: a.text, ...(a.pending && a.used ? { pending: true } : {}) })),
      relations: v.relations
    };
  }

  /** 列表用的一行（不含全文）。 */
  itemRow(item) {
    return {
      id: item.id, kind: item.kind, label: item.kind === 'doc' ? item.title : item.name, version: item.version, state: item.state, via: item.via,
      reason: item.reason ? tr(item.reason) : null, ...(item.by ? { by: item.by } : {}), ...(item.empty ? { empty: true } : {}), errors: item.errors, hints: item.lint.length - item.errors, lint: item.lint.map(lintOut),
      enteredBy: item.enteredBy, confirmed: item.confirmed, held: item.held, changedAt: [item.changedAt, item.confirmed?.at, item.held?.at].filter(Boolean).sort().pop() || null, reviewVersion: item.reviewVersion,
      ...(item.kind === 'doc' ? { template: item.template, templateName: tplName(item.tpl, item.templateName), folder: item.folder, sections: item.view.sections.filter(s => s.used).length, excludedSections: item.view.sections.filter(s => !s.used && s.by !== 'blank').map(s => s.heading) } : { type: item.type, assertions: item.view.assertions.filter(a => a.used).length, relations: item.view.relations.length })
    };
  }

  /**
   * 批准公開（設計 §10.3）：每一項必須是待確認、沒有體檢錯誤、附上讀到的 reviewVersion；指定負責人限制；
   * 智能體金鑰（授權確認）另受四眼和「只接受人確認」限制。返回每一項的判斷；dryRun 時不拋錯。
   */
  checkConfirm(svc, list, principal) {
    const r = this.compute(svc);
    const delegated = principal?.kind === 'agent';
    const results = [];
    const seen = new Set();
    for (const entry of list) {
      const id = String(entry?.id || '').trim();
      const fail = (status, code, message) => results.push({ id, ok: false, status, code, message });
      if (!id || seen.has(id)) { fail(400, 'invalid_input', tr('請提供不重複的 ID 與審閱版本')); continue; }
      seen.add(id);
      const item = r.byId.get(id);
      if (!item) { fail(404, 'not_in_scope', tr('{id} 不在這個服務的開放範圍裡', { id })); continue; }
      if (delegated && svc.scope.humanConfirmOnly) { fail(403, 'human_confirm_required', tr('這個服務只接受人確認：請在後台確認，或用人類負責人的金鑰')); continue; }
      if (typeof entry.reviewVersion !== 'string' || !entry.reviewVersion) { fail(400, 'version_required', tr('確認必須附審閱版本 reviewVersion（讀取「對外看到的樣子」時返回）')); continue; }
      if (item.state === '使用中') { fail(409, 'already_confirmed', tr('{id} 已在使用中，不需要再確認', { id })); continue; }
      if (item.state === '不會用到') { fail(409, 'not_in_scope', tr('{id} 不會用到（{reason}），不能確認', { id, reason: tr(item.reason || '') })); continue; }
      if (item.errors) { fail(409, 'lint_error', tr('{id} 有對外體檢錯誤（P1、P2），修好後才能確認', { id })); continue; }
      if (entry.reviewVersion !== item.reviewVersion) { fail(409, 'stale_item', tr('{id} 對外看到的樣子在審閱後已變更，請重新讀取並審閱', { id })); continue; }
      if (!principal?.isAdmin && item.ownerIds?.length && !item.ownerIds.includes(principal.id)) { fail(403, 'forbidden', tr('你不是 {id} 的指定負責人', { id })); continue; }
      if (delegated && item.enteredBy?.id === principal.id) { fail(403, 'four_eyes', tr('不能確認自己帶進範圍的內容（{id}）：請由另一把金鑰或人確認', { id })); continue; }
      results.push({ id, ok: true, kind: item.kind, label: item.kind === 'doc' ? item.title : item.name, reviewVersion: item.reviewVersion });
    }
    return { results, method: delegated ? 'delegated' : 'manual' };
  }

  /** 在事務內寫入確認（整批通過才調用）。 */
  applyConfirm(svc, results, principal, { method, note }) {
    const at = new Date().toISOString();
    const keep = (svc.scope.confirmed || []).filter(c => !results.some(r => r.id === c.id));
    const by = sourceOf(principal);
    svc.scope.confirmed = [...keep, ...results.map(r => ({ id: r.id, kind: r.kind, by, at, method, reviewVersion: r.reviewVersion, ...(method === 'delegated' ? { scope: 'qa:confirm' } : {}), ...(note ? { note } : {}) }))];
    if (svc.scope.held) for (const r of results) delete svc.scope.held[r.id];
    if (svc.scope.held && !Object.keys(svc.scope.held).length) delete svc.scope.held;
  }

  /** 撤下：立即停止使用，回到待確認。 */
  applyRevoke(svc, ids, principal, note) {
    const r = this.compute(svc);
    for (const id of ids) if (!r.byId.has(id)) throw new RuleError(tr('{id} 不在這個服務的開放範圍裡', { id }), 404, 'not_in_scope');
    const at = new Date().toISOString();
    svc.scope.confirmed = (svc.scope.confirmed || []).filter(c => !ids.includes(c.id));
    svc.scope.held = { ...(svc.scope.held || {}) };
    for (const id of ids) svc.scope.held[id] = { ...sourceOf(principal), at, ...(note ? { note } : {}) };
  }
}

function dedupe(list) {
  const seen = new Set();
  return list.filter(x => {
    const k = JSON.stringify(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
