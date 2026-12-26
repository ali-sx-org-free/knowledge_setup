// 對外問答服務的設定（docs/design/public-qa.md §4）：存在知識倉庫 knowledge/qa-services/SVC-xxxx.yaml，每次修改是一次提交。
// 訪問碼（只存雜湊）放本地 settings.json，對話記錄放本地 DATA_DIR/qa-records/，都不在這裡。
// 狀態、結果等枚舉值是 API 的值，保持繁體原文（和文檔狀態一樣）。
import { createHash } from 'node:crypto';
import { RuleError, sourceOf } from './validity.js';
import { ID_PREFIX, ASSERTION_TYPES } from './model.js';
import { tr, tk } from '../i18n/index.js';

export const QA_STATUS = ['草稿', '上線', '暫停'];
export const QA_LANGS = ['zh-TW', 'zh-CN', 'en'];
export const QA_SCOPE_STATES = ['使用中', '待確認', '暫停使用', '不會用到'];
export const QA_RESULTS = ['已回答', '答不了', '被攔截', '問實時數據', '多義', '超限'];
// 預設排除的模板：設計文檔、主體手冊、用例；預設排除的章節：口徑定義的「數據來源」、設計文檔的「數據與接口」
export const DEFAULT_EXCLUDE_TEMPLATES = ['TPL-0002', 'TPL-0007', 'TPL-0008'];
export const DEFAULT_EXCLUDE_SECTIONS = { 'TPL-0004': ['數據來源'], 'TPL-0002': ['數據與接口'] };
export const DEFAULT_TAG = '公開問答';
// 對外頁面上看得到的文字：每種語言各一份（預設語言在 page 頂層，其他語言在 page.translations）；三句固定回覆的預設語言在 prompt
export const PAGE_TEXT_FIELDS = ['title', 'welcome', 'suggestions', 'contact', 'disclaimer'];
export const REPLY_FIELDS = ['unanswerable', 'realtime', 'pending'];
// v0.15 建的服務把這句繁體免責聲明存進了設定：等同於沒填，按語言用內置的說法
export const LEGACY_DISCLAIMER = '回答由 AI 根據公開資料整理，僅供參考。';
const RESERVED_SLUGS = new Set(['_qa', 'api', 'admin', 'assets', 'qa', 'static', 'health', 'favicon.ico', 'robots.txt']);
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HARD_CAP = 10000;
// 「全庫」服務（scope.all，設計 §16）：給管理員自己用，答案可以更長；自己定的訪問碼至少這麼多個字元
const ALL_LENGTH_MAX = 2000;
export const ALL_CODE_MIN = 8;

// 提示詞定制各項的長度上限（超過只是 T3 提示，見 public-prompt.js）；硬上限 10,000 字防止濫用
export const PROMPT_LIMITS = { role: 500, style: 1000, extra: 2000, unanswerable: 300, realtime: 300, pending: 50, terms: 100, testQuestions: 20 };

const nowIso = () => new Date().toISOString();
const clean = v => (typeof v === 'string' ? v.trim() : v);
const bad = (message, code = 'invalid_input', status = 400) => new RuleError(message, status, code);
// 空值（null、空陣列、空物件）不參與版本計算：倉庫裡存的 YAML 會省略它們（store.js 的 compact），重新載入後版本不變
const isEmpty = v => v === null || v === undefined || (Array.isArray(v) && !v.length) || (!!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(isEmpty));
const canonical = v => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().filter(k => !isEmpty(v[k])).map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
const uniq = list => [...new Set(list)];

/** 服務設定的版本：PATCH 必須附它（別人先改了返回 409 stale_service）。 */
export const serviceEtag = svc => createHash('sha256').update(canonical(svc)).digest('hex').slice(0, 16);

/** 新服務的預設值。 */
export function defaultService() {
  return {
    status: '草稿',
    everLive: false,
    audience: '',
    page: { title: '', welcome: '', suggestions: [], contact: '', disclaimer: '', color: '#1F6FEB', languages: [...QA_LANGS], defaultLanguage: 'zh-TW', translations: {} },
    scope: {
      all: false,
      docs: { tags: [DEFAULT_TAG], folders: [], include: [], exclude: [], excludeTemplates: [...DEFAULT_EXCLUDE_TEMPLATES], excludeSections: structuredClone(DEFAULT_EXCLUDE_SECTIONS), sections: {} },
      subjects: { tags: [DEFAULT_TAG], include: [], exclude: [], assertionTypes: ['定義', '規則', '約束'], allowL1: false },
      confirmNew: true,
      humanConfirmOnly: false,
      confirmed: [],
      includedBy: {},
      blockedTerms: []
    },
    answer: { length: 200, citations: 'names', followUps: 3, recordGaps: true },
    prompt: { role: null, style: null, terms: {}, extra: null, unanswerable: null, realtime: null, pending: null, model: null, testQuestions: [] },
    access: { mode: 'code', perIpPerMinute: 6, perIpPerDay: 60, dailyCap: 1000, indexable: false, retentionDays: 90 }
  };
}

/**
 * 從倉庫載入時補齊省略的欄位（YAML 不存空值）：結構欄位按預設值的形狀補上空陣列、空物件和 null；
 * 對照表（排除的章節、用詞對照等）缺了就是空的，不用預設內容回填。
 */
export function normalizeService(doc) {
  const STRUCT = { page: true, scope: { docs: true, subjects: true }, answer: true, prompt: true, access: true };
  const fill = (target, def, struct) => {
    for (const [k, dv] of Object.entries(def)) {
      const sub = struct?.[k];
      if (target[k] !== undefined && target[k] !== null) {
        if (sub && typeof target[k] === 'object' && !Array.isArray(target[k])) fill(target[k], dv, typeof sub === 'object' ? sub : null);
        continue;
      }
      if (Array.isArray(dv)) target[k] = [];
      else if (dv && typeof dv === 'object') target[k] = sub ? fill({}, dv, typeof sub === 'object' ? sub : null) : {};
      else target[k] = dv;
    }
    return target;
  };
  const svc = fill(doc, defaultService(), STRUCT);
  // 早期版本把內置聲明寫進了每個服務；當成沒填，才會按語言用各自的內置說法
  if (svc.page.disclaimer === LEGACY_DISCLAIMER) svc.page.disclaimer = '';
  // 「全庫」一定要訪問碼：在 Git 裡直接改成公開也不算數
  if (svc.scope.all) svc.access.mode = 'code';
  return svc;
}

// ------------------------------------------------------------------ 校驗
const text = (v, field, max, { required = false } = {}) => {
  if (v === undefined) return undefined;
  if (v !== null && typeof v !== 'string') throw bad(tr('{field} 必須為字串', { field }));
  const s = clean(v) || '';
  if (required && !s) throw bad(tr('{field} 必填', { field }));
  if ([...s].length > max) throw bad(tr('{field} 最長 {n} 字', { field, n: max }));
  return s;
};
const optText = (v, field, max = HARD_CAP) => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string') throw bad(tr('{field} 必須為字串', { field }));
  const s = v.trim();
  if ([...s].length > max) throw bad(tr('{field} 最長 {n} 字', { field, n: max }));
  return s || null;
};
const list = (v, field, { max = 200, itemMax = 100, pattern = null } = {}) => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw bad(tr('{field} 必須為陣列', { field }));
  const out = uniq(v.map(x => clean(String(x ?? ''))).filter(Boolean));
  if (out.length > max) throw bad(tr('{field} 最多 {n} 項', { field, n: max }));
  for (const x of out) {
    if ([...x].length > itemMax) throw bad(tr('{field} 每項最長 {n} 字', { field, n: itemMax }));
    if (pattern && !pattern.test(x)) throw bad(tr('{field} 中的「{value}」格式不正確', { field, value: x }));
  }
  return out;
};
const bool = (v, field) => {
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw bad(tr('{field} 必須為 true 或 false', { field }));
  return v;
};
const int = (v, field, min, max) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(tr('{field} 必須是 {min}～{max} 的整數', { field, min, max }));
  return n;
};
const headingMap = (v, field, keyPattern) => {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(tr('{field} 必須為物件', { field }));
  const out = {};
  for (const [k, hs] of Object.entries(v)) {
    if (!keyPattern.test(k)) throw bad(tr('{field} 中的「{value}」格式不正確', { field, value: k }));
    const l = list(hs, `${field}.${k}`, { max: 50, itemMax: 60 });
    if (l.length) out[k] = l;
  }
  return out;
};

export function checkSlug(slug) {
  const s = String(slug ?? '').trim();
  if (!SLUG_RE.test(s) || s.includes('--') || RESERVED_SLUGS.has(s)) throw bad(tr('鏈接名只能用小寫字母、數字和 -，3～32 字，不能以 - 開頭或結尾，也不能用保留字'), 'invalid_slug');
  return s;
}

/**
 * 把輸入的設定（新建的全部欄位，或 PATCH 的部分欄位）校驗並合併到 base 上，返回新的設定。
 * 不處理 status（走 /status）和 access.mode（走 PUT /access）。
 */
export function mergeService(base, input, store) {
  const out = structuredClone(base);
  const i = input || {};
  const n = (v, fn) => (v === undefined ? undefined : fn(v));
  if (i.name !== undefined) out.name = text(i.name, 'name', 60, { required: true });
  if (i.slug !== undefined) out.slug = checkSlug(i.slug);
  if (i.audience !== undefined) out.audience = text(i.audience, 'audience', 200);
  if (i.page !== undefined) {
    if (!i.page || typeof i.page !== 'object') throw bad(tr('{field} 必須為物件', { field: 'page' }));
    const p = i.page;
    const set = (k, v) => { if (v !== undefined) out.page[k] = v; };
    if (p.defaultLanguage !== undefined) {
      if (!QA_LANGS.includes(p.defaultLanguage)) throw bad(tr('{field} 只能是 {values}，至少一種', { field: 'page.defaultLanguage', values: QA_LANGS.join(' / ') }));
      switchDefaultLanguage(out, p.defaultLanguage);
    }
    set('title', text(p.title, 'page.title', 40));
    set('welcome', text(p.welcome, 'page.welcome', 300));
    set('suggestions', list(p.suggestions, 'page.suggestions', { max: 6, itemMax: 100 }));
    set('contact', text(p.contact, 'page.contact', 200));
    set('disclaimer', text(p.disclaimer, 'page.disclaimer', 200));
    if (p.color !== undefined) {
      if (!COLOR_RE.test(String(p.color))) throw bad(tr('{field} 必須是 #RRGGBB 形式的顏色', { field: 'page.color' }));
      out.page.color = String(p.color).toUpperCase();
    }
    if (p.languages !== undefined) {
      const langs = list(p.languages, 'page.languages', { max: 3, itemMax: 10 });
      if (!langs.length || langs.some(l => !QA_LANGS.includes(l))) throw bad(tr('{field} 只能是 {values}，至少一種', { field: 'page.languages', values: QA_LANGS.join(' / ') }));
      out.page.languages = QA_LANGS.filter(l => langs.includes(l));
    }
    if (!out.page.languages.includes(out.page.defaultLanguage)) switchDefaultLanguage(out, out.page.languages[0]);
    if (p.translations !== undefined) out.page.translations = mergeTranslations(out.page.translations, p.translations);
  }
  if (i.scope !== undefined) {
    if (!i.scope || typeof i.scope !== 'object') throw bad(tr('{field} 必須為物件', { field: 'scope' }));
    const sc = i.scope;
    // 舊訪問碼、舊記錄都是按原來的範圍給出去的，所以「全庫」建好後不能開也不能關
    if (sc.all !== undefined && bool(sc.all, 'scope.all') !== out.scope.all) throw bad(tr('「全庫」只能在新建服務時選，之後不能改；要換就新建一個服務'), 'scope_all_fixed', 409);
    const tags = v => (v === undefined ? undefined : store.docs.normalizeTags(list(v, 'tags', { max: 50, itemMax: 40 })));
    if (sc.docs !== undefined) {
      const d = sc.docs || {};
      const set = (k, v) => { if (v !== undefined) out.scope.docs[k] = v; };
      set('tags', tags(d.tags));
      set('folders', n(d.folders, v => list(v, 'scope.docs.folders', { max: 50, itemMax: 200 }).map(f => f.replace(/^\/+|\/+$/g, '')).filter(Boolean)));
      set('include', list(d.include, 'scope.docs.include', { max: 500, itemMax: 20, pattern: /^DOC-\d+$/ }));
      set('exclude', list(d.exclude, 'scope.docs.exclude', { max: 500, itemMax: 20, pattern: /^DOC-\d+$/ }));
      set('excludeTemplates', list(d.excludeTemplates, 'scope.docs.excludeTemplates', { max: 50, itemMax: 20, pattern: /^TPL-\d+$/ }));
      set('excludeSections', headingMap(d.excludeSections, 'scope.docs.excludeSections', /^TPL-\d+$/));
      set('sections', headingMap(d.sections, 'scope.docs.sections', /^DOC-\d+$/));
    }
    if (sc.subjects !== undefined) {
      const s = sc.subjects || {};
      const set = (k, v) => { if (v !== undefined) out.scope.subjects[k] = v; };
      set('tags', tags(s.tags));
      set('include', list(s.include, 'scope.subjects.include', { max: 1000, itemMax: 30, pattern: /^S-[A-Z0-9]+-\d+$/ }));
      set('exclude', list(s.exclude, 'scope.subjects.exclude', { max: 1000, itemMax: 30, pattern: /^S-[A-Z0-9]+-\d+$/ }));
      if (s.assertionTypes !== undefined) {
        const types = list(s.assertionTypes, 'scope.subjects.assertionTypes', { max: 4, itemMax: 4 });
        if (types.some(x => !ASSERTION_TYPES[x])) throw bad(tr('{field} 只能是 {values}，至少一種', { field: 'scope.subjects.assertionTypes', values: Object.keys(ASSERTION_TYPES).join(' / ') }));
        out.scope.subjects.assertionTypes = Object.keys(ASSERTION_TYPES).filter(x => types.includes(x));
      }
      set('allowL1', bool(s.allowL1, 'scope.subjects.allowL1'));
    }
    for (const k of ['confirmNew', 'humanConfirmOnly']) if (sc[k] !== undefined) out.scope[k] = bool(sc[k], `scope.${k}`);
    if (sc.blockedTerms !== undefined) out.scope.blockedTerms = list(sc.blockedTerms, 'scope.blockedTerms', { max: 200, itemMax: 50 });
    if (sc.confirmed !== undefined) throw bad(tr('確認記錄只能經 scope/confirm 和 scope/revoke 修改'), 'read_only');
  }
  if (i.answer !== undefined) {
    const a = i.answer || {};
    const set = (k, v) => { if (v !== undefined) out.answer[k] = v; };
    set('length', int(a.length, 'answer.length', 50, out.scope.all ? ALL_LENGTH_MAX : 600));
    if (a.citations !== undefined) {
      if (!['names', 'none'].includes(a.citations)) throw bad(tr('{field} 只能是 {values}，至少一種', { field: 'answer.citations', values: 'names / none' }));
      out.answer.citations = a.citations;
    }
    set('followUps', int(a.followUps, 'answer.followUps', 0, 5));
    set('recordGaps', bool(a.recordGaps, 'answer.recordGaps'));
  }
  if (i.prompt !== undefined) out.prompt = mergePrompt(out.prompt, i.prompt);
  if (i.access !== undefined) {
    const a = i.access || {};
    if (a.mode !== undefined && a.mode !== out.access.mode) throw bad(tr('訪問方式（公開或訪問碼）請用 PUT /qa-services/{id}/access 修改'), 'use_access_endpoint');
    Object.assign(out.access, accessLimits(a));
  }
  return out;
}

/** 其他語言的頁面文字：按語言、按欄位合併；欄位傳空字串或 null 表示清掉（改用轉換或內置的說法）。 */
function mergeTranslations(base, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad(tr('{field} 必須為物件', { field: 'page.translations' }));
  const LIMIT = { title: 40, welcome: 300, contact: 200, disclaimer: 200, unanswerable: 1000, realtime: 1000, pending: 200 };
  const out = structuredClone(base || {});
  for (const [lang, texts] of Object.entries(input)) {
    if (!QA_LANGS.includes(lang)) throw bad(tr('{field} 只能是 {values}，至少一種', { field: 'page.translations', values: QA_LANGS.join(' / ') }));
    if (texts === null) { delete out[lang]; continue; }
    if (typeof texts !== 'object' || Array.isArray(texts)) throw bad(tr('{field} 必須為物件', { field: `page.translations.${lang}` }));
    const cur = { ...(out[lang] || {}) };
    for (const [k, v] of Object.entries(texts)) {
      const field = `page.translations.${lang}.${k}`;
      if (k === 'suggestions') cur[k] = list(v ?? [], field, { max: 6, itemMax: 100 });
      else if (LIMIT[k]) cur[k] = text(v, field, LIMIT[k]);
      else throw bad(tr('{field} 不是可以翻譯的欄位', { field }), 'invalid_input');
      if (isEmpty(cur[k]) || cur[k] === '') delete cur[k];
    }
    if (Object.keys(cur).length) out[lang] = cur; else delete out[lang];
  }
  return out;
}

/** 換預設語言：原來頂層的文字搬到原語言名下，新預設語言已填的文字搬到頂層。 */
function switchDefaultLanguage(svc, lang) {
  const p = svc.page;
  const from = p.defaultLanguage;
  if (from === lang) return;
  const tr1 = { ...(p.translations || {}) };
  const next = tr1[lang] || {};
  const old = {};
  for (const k of PAGE_TEXT_FIELDS) if (!isEmpty(p[k]) && p[k] !== '' && !(k === 'disclaimer' && p[k] === LEGACY_DISCLAIMER)) old[k] = p[k];
  for (const k of REPLY_FIELDS) if (svc.prompt?.[k]) old[k] = svc.prompt[k];
  delete tr1[lang];
  if (Object.keys(old).length) tr1[from] = old;
  for (const k of PAGE_TEXT_FIELDS) p[k] = next[k] ?? (k === 'suggestions' ? [] : '');
  for (const k of REPLY_FIELDS) svc.prompt[k] = next[k] || null;
  p.translations = tr1;
  p.defaultLanguage = lang;
}

/** 限流與記錄保留（PATCH 和 PUT /access 共用）。 */
export function accessLimits(a) {
  const out = {};
  const set = (k, v) => { if (v !== undefined) out[k] = v; };
  set('perIpPerMinute', int(a.perIpPerMinute, 'access.perIpPerMinute', 1, 60));
  set('perIpPerDay', int(a.perIpPerDay, 'access.perIpPerDay', 1, 10000));
  set('dailyCap', int(a.dailyCap, 'access.dailyCap', 1, 100000));
  set('indexable', bool(a.indexable, 'access.indexable'));
  set('retentionDays', int(a.retentionDays, 'access.retentionDays', 1, 365));
  return out;
}

/** 提示詞定制：null 或空字串表示用預設（恢復預設）。 */
export function mergePrompt(base, p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw bad(tr('{field} 必須為物件', { field: 'prompt' }));
  const out = { ...structuredClone(base || defaultService().prompt) };
  for (const k of ['role', 'style', 'extra', 'unanswerable', 'realtime', 'pending']) if (p[k] !== undefined) out[k] = optText(p[k], `prompt.${k}`);
  if (p.model !== undefined) {
    const m = optText(p.model, 'prompt.model', 100);
    if (m && !/^[A-Za-z0-9._:/-]+$/.test(m)) throw bad(tr('{field} 中的「{value}」格式不正確', { field: 'prompt.model', value: m }));
    out.model = m;
  }
  if (p.terms !== undefined) {
    if (p.terms === null) out.terms = {};
    else {
      const entries = Array.isArray(p.terms) ? p.terms.map(x => [x?.from, x?.to]) : typeof p.terms === 'object' ? Object.entries(p.terms) : null;
      if (!entries) throw bad(tr('{field} 必須為物件', { field: 'prompt.terms' }));
      const terms = {};
      for (const [from, to] of entries) {
        const f = clean(String(from ?? ''));
        const v = clean(String(to ?? ''));
        if (!f || !v) continue;
        if ([...f].length > 50 || [...v].length > 100) throw bad(tr('{field} 每項最長 {n} 字', { field: 'prompt.terms', n: 100 }));
        terms[f] = v;
      }
      if (Object.keys(terms).length > 200) throw bad(tr('{field} 最多 {n} 項', { field: 'prompt.terms', n: 200 }));
      out.terms = terms;
    }
  }
  if (p.testQuestions !== undefined) out.testQuestions = list(p.testQuestions ?? [], 'prompt.testQuestions', { max: 40, itemMax: 300 });
  return out;
}

// ------------------------------------------------------------------ 寫入（在 store.tx 內調用）
const SECTION_LABEL = { name: tk('名稱'), slug: tk('鏈接名'), audience: tk('受眾'), page: tk('頁面'), scope: tk('開放範圍'), answer: tk('回答方式'), prompt: tk('提示詞'), access: tk('訪問與限流') };

/** 提交說明裡的「經 API」：API 金鑰寫出名稱和 ID；後台會話不寫。 */
export const viaText = (principal, via) => (via === 'api_key' ? `（經 API，金鑰 ${principal.name}（${principal.id}））` : '');

export function getService(store, id) {
  const svc = store.qaServices.get(id);
  if (!svc) throw new RuleError(tr('找不到問答服務 {id}', { id }), 404, 'not_found');
  return svc;
}

export function serviceBySlug(store, slug) {
  for (const s of store.qaServices.values()) if (s.slug === slug) return s;
  return null;
}

function assertSlugFree(store, slug, selfId) {
  const dup = serviceBySlug(store, slug);
  if (dup && dup.id !== selfId) throw new RuleError(tr('鏈接名「{slug}」已被 {id} 使用', { slug, id: dup.id }), 409, 'duplicate_slug');
}

/** include 列表的來源：誰把文檔或主體單獨加進範圍（四眼判斷用）。 */
function trackIncluded(svc, before, principal) {
  const was = new Set([...(before?.scope.docs.include || []), ...(before?.scope.subjects.include || [])]);
  const now = [...svc.scope.docs.include, ...svc.scope.subjects.include];
  const map = { ...(svc.scope.includedBy || {}) };
  for (const id of Object.keys(map)) if (!now.includes(id)) delete map[id];
  for (const id of now) if (!was.has(id) || !map[id]) map[id] = { ...sourceOf(principal), at: nowIso() };
  svc.scope.includedBy = map;
}

/** 「全庫」服務什麼都看得到，所以設定、試問和記錄都只有管理員能碰。 */
export const canSeeService = (svc, principal) => !svc.scope.all || !!principal?.isAdmin;
export const assertCanSee = (svc, principal) => {
  if (!canSeeService(svc, principal)) throw new RuleError(tr('「全庫」問答服務只有管理員能在後台查看和管理'), 403, 'admin_only');
};
/** 訪問方式的底線：「全庫」必須用訪問碼。 */
export function assertAccessMode(svc, mode) {
  if (svc.scope.all && mode === 'public') throw new RuleError(tr('「全庫」服務必須用訪問碼，不能改成任何人都能問'), 409, 'scope_all_needs_code');
}

/** 削弱把關的設定（關掉「新內容要確認」「只接受人確認」）只有管理員能改。 */
function assertAdminOnly(before, after, principal) {
  if (principal?.isAdmin) return;
  for (const k of ['confirmNew', 'humanConfirmOnly']) {
    if (before.scope[k] === true && after.scope[k] === false) {
      throw new RuleError(tr('關掉「{name}」會削弱公開把關，只有管理員能在後台修改', { name: k === 'confirmNew' ? tr('新內容要確認') : tr('只接受人確認') }), 403, 'admin_only');
    }
  }
}

export function createService(store, t, input, principal) {
  const base = { id: null, name: '', slug: '', ...defaultService() };
  if (input?.scope?.all === true) {
    // 給管理員查資料用：答案長一些，記錄留最久，答不了的問題不自動進大家都看得到的知識缺口
    base.scope.all = true;
    Object.assign(base.answer, { length: 800, recordGaps: false });
    base.access.retentionDays = 365;
  }
  const svc = mergeService(base, input, store);
  assertCanSee(svc, principal);
  if (!svc.name) throw bad(tr('{field} 必填', { field: 'name' }));
  if (!svc.slug) throw bad(tr('{field} 必填', { field: 'slug' }));
  assertSlugFree(store, svc.slug, null);
  if (input?.access?.mode !== undefined) {
    if (!['public', 'code'].includes(input.access.mode)) throw bad(tr('{field} 只能是 {values}，至少一種', { field: 'access.mode', values: 'public / code' }));
    svc.access.mode = input.access.mode;
  }
  svc.id = store.nextId(ID_PREFIX.qaService);
  trackIncluded(svc, null, principal);
  svc.createdAt = nowIso();
  svc.createdBy = sourceOf(principal);
  svc.updatedAt = svc.createdAt;
  svc.updatedBy = svc.createdBy;
  store.qaServices.set(svc.id, svc);
  t.touch('qaService', svc.id);
  return svc;
}

/** 修改設定：etag 必須是讀到的版本；返回 { svc, changed: [頂層欄位] }。 */
export function updateService(store, t, id, input, principal, { etag, confirmSlug = false } = {}) {
  const before = getService(store, id);
  if (!etag) throw bad(tr('修改問答服務必須附讀到的 etag'), 'etag_required');
  if (etag !== serviceEtag(before)) throw Object.assign(new RuleError(tr('問答服務 {id} 已被修改，請重新讀取後再改', { id }), 409, 'stale_service'), { current: { ...publicService(before), etag: serviceEtag(before) } });
  const after = mergeService(before, input, store);
  if (after.slug !== before.slug) {
    assertSlugFree(store, after.slug, id);
    if (before.everLive && !confirmSlug) throw new RuleError(tr('服務上線過，改鏈接名會讓舊鏈接失效；確認要改時加上 confirmSlug: true'), 409, 'slug_change_needs_confirm');
  }
  assertAdminOnly(before, after, principal);
  trackIncluded(after, before, principal);
  const changed = Object.keys(SECTION_LABEL).filter(k => canonical(before[k]) !== canonical(after[k]));
  if (!changed.length) return { svc: before, changed };
  after.updatedAt = nowIso();
  after.updatedBy = sourceOf(principal);
  store.qaServices.set(id, after);
  t.touch('qaService', id);
  return { svc: after, changed };
}

export const changedText = changed => changed.map(k => SECTION_LABEL[k]).join('、');

/** 對外的設定視圖（後台和 API 讀取）：去掉內部欄位以外什麼都不改；訪問碼本來就不在這裡。 */
export function publicService(svc) {
  return structuredClone(svc);
}
