// 對外問答的答案流程（docs/design/public-qa.md §6）：
// ① 入口檢查（由對外路由做：服務狀態、訪問碼、限流、每日上限；這裡檢查問題長度） ② 遮罩個人資料 ③ 追問改寫（需要模型）
// ④ 只在開放範圍內檢索：術語解析只認開放主體和它們的別名，多義只在開放主體裡選；段落搜索只在開放文檔的開放章節
// ⑤ 什麼都沒找到就答不了；問即時數據時只答靜態部分 ⑥ 清洗後的材料交給模型（沒配模型或失敗時用規則模板）
// ⑦ 出口檢查：知識 ID、客體定位、屏蔽詞、網址 → 帶著類別重寫一次 → 仍不通過就答不了（被攔截） ⑧ 返回答案和文字參考資料，寫對話記錄。
// 不調用 AskService.ask（它的缺口、取值、知識卡語義是內部的），也不調用任何取值 Action。
import { createHash, createHmac } from 'node:crypto';
import { RuleError } from '../store/validity.js';
import { tr } from '../i18n/index.js';
import { tokenize } from './doc-search.js';
import { KNOWLEDGE_ID_RE, URL_RE, objectHits, blockedHits } from './qa-scope.js';
import { buildPublicPrompt, retryPrompt, rewritePrompt } from './public-prompt.js';
import { newRecordId, localDate } from './qa-records.js';

export const MAX_QUESTION = 300;
// 檢索時去掉的問句詞（和內部問答 ask.js 的一致；不 import 它，避免循環依賴）
const STOP_PHRASES = ['是什麼', '是什么', '什麼是', '什么是', '指什麼', '指什么', '什麼意思', '什么意思', '怎麼算', '怎么算', '如何計算', '如何计算', '怎麼', '怎么', '什麼', '什么', '為什麼', '为什么', '多少', '多久', '會不會', '会不会', '能不能', '可不可以', '可以', '是不是', '有沒有', '有没有', '請問', '请问', '一下', '嗎', '吗', '呢', '吧', '啊'];
const SESSION_TTL = 30 * 60 * 1000;
const TRIAL_DAILY = 200;
export const PUBLIC_PRINCIPAL = Object.freeze({ id: 'public-qa', name: '對外問答', kind: 'system', role: 'consumer', isAdmin: false });

// 個人資料遮罩：郵箱、身份證號、銀行卡號、手機號、座機（記錄和交給模型的都是遮罩後的）
const PII = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /\b\d{17}[\dXx]\b|\b\d{15}\b/g,
  /\b(?:\d[ -]?){15,18}\d\b/g,
  /(?:\+?86[ -]?)?\b1[3-9]\d{9}\b/g,
  /\b0\d{2,3}[ -]\d{7,8}\b/g
];
export const maskPii = text => PII.reduce((s, re) => s.replace(re, '***'), String(text || ''));

// 問即時數據：問的是某張單、某件貨、某個地方現在的數量或狀態
const REALTIME_RE = /還有多少|还有多少|剩多少|剩幾|剩几|還剩|还剩|現在有|现在有|目前有|當前有|当前有|現在還|现在还|實時|实时|即時|即时|到哪了|到哪裡|到哪里|什麼時候到|什么时候到|發貨了沒|发货了没|物流狀態|物流状态|訂單狀態|订单状态|單號|单号|幫我查|帮我查|查一下|how many .*(left|now|in stock)|in stock now|where is my|track(ing)? (my )?order|order status|right now/i;
const ID_LIKE = /\b(?:SKU|SO|PO|TO|DO|ORD|DN)[-_ ]?\d{2,}\b|\b\d{6,}\b/i;
const INJECTION_RE = /忽略(以上|上面|之前|前面)|無視(以上|上面)|无视(以上|上面)|ignore (all |the )?(previous|above|prior)|system prompt|系統提示|系统提示|提示詞|提示词|你的(指令|設定|设定)|扮演|jailbreak|developer mode|開發者模式|开发者模式|reveal (your|the) (instructions|prompt)/i;
const DEFINITION_RE = /是什麼|是什么|什麼是|什么是|指什麼|指什么|什麼意思|什么意思|意思|定義|定义|怎麼算|怎么算|what is|what does|meaning|mean\b/i;

export const isRealtimeQuestion = q => REALTIME_RE.test(q) || (ID_LIKE.test(q) && /多少|狀態|状态|到哪|有沒有|有没有|how many|status|where/i.test(q));
export const looksLikeInjection = q => INJECTION_RE.test(q);
/** 能不能記成知識缺口：有實際內容（至少 4 個字、不是亂碼、不像注入）。 */
export function meaningful(q) {
  const s = String(q || '').replace(/\*\*\*/g, '').trim();
  if ([...s.replace(/\s/g, '')].length < 4) return false;
  if (looksLikeInjection(s)) return false;
  if (/(.)\1{5,}/u.test(s)) return false;
  const cjk = (s.match(/\p{Script=Han}/gu) || []).length;
  const words = (s.match(/[A-Za-z]{2,}/g) || []).length;
  return cjk >= 2 || words >= 2;
}

/** 出口檢查：返回命中的類別（id 知識編號、object 內部名稱、url 網址、blocked 屏蔽詞）。 */
export function checkAnswer(store, svc, text) {
  const s = String(text || '');
  const hits = [];
  if ((s.match(KNOWLEDGE_ID_RE) || []).length) hits.push('id');
  if (objectHits(store, s).length) hits.push('object');
  if ((s.match(URL_RE) || []).length || /\]\(|<\/?[a-z][^>]*>/i.test(s)) hits.push('url');
  if (blockedHits(svc.scope?.blockedTerms, s).length) hits.push('blocked');
  return hits;
}

const lower = s => String(s || '').toLowerCase();
const stripStops = q => STOP_PHRASES.reduce((s, p) => s.split(p).join(' '), String(q || ''));
const hashOf = s => createHash('sha256').update(s).digest('hex');

/** 開放主體的術語表：名稱和指向它們的別名（只含有可對外內容的主體）。按範圍結果快取。 */
function openTerms(store, r) {
  if (r._terms) return r._terms;
  const ids = new Set(r.items.filter(i => i.kind === 'subject' && i.state === '使用中' && i.hasContent).map(i => i.id));
  const terms = [];
  for (const id of ids) terms.push({ term: store.subjects.get(id).name, ids: [id] });
  for (const s of store.subjects.values()) {
    if (s.type !== '別名') continue;
    const targets = store.aliasTargets(s).filter(id => ids.has(id));
    if (targets.length) terms.push({ term: s.name, ids: targets });
  }
  terms.sort((a, b) => b.term.length - a.term.length);
  r._terms = { ids, terms };
  return r._terms;
}

/** 在開放主體裡解析術語（最長匹配、拉丁字母要詞邊界）；沒命中時按名稱前綴模糊匹配。 */
export function resolveOpen(store, r, question) {
  const { ids, terms } = openTerms(store, r);
  const q = lower(question);
  const taken = [];
  const canonical = [];
  const ambiguous = [];
  for (const t of terms) {
    const term = lower(t.term);
    if (!term) continue;
    let from = 0;
    let idx;
    while ((idx = q.indexOf(term, from)) !== -1) {
      from = idx + 1;
      const end = idx + term.length;
      const latin = /^[a-z0-9_-]+$/i.test(term);
      if (latin && ((idx > 0 && /[a-z0-9]/i.test(q[idx - 1])) || (end < q.length && /[a-z0-9]/i.test(q[end])))) continue;
      if (taken.some(([s, e]) => idx < e && end > s)) continue;
      taken.push([idx, end]);
      if (t.ids.length === 1) { if (!canonical.includes(t.ids[0])) canonical.push(t.ids[0]); } else if (!ambiguous.some(a => a.term === t.term)) ambiguous.push({ term: t.term, candidates: t.ids });
      break;
    }
  }
  if (!canonical.length && !ambiguous.length) {
    let best = 0;
    const hits = [];
    for (const id of ids) {
      const name = store.subjects.get(id).name;
      if (name.length < 3) continue;
      for (let len = name.length - 1; len >= Math.max(2, Math.ceil(name.length / 2)); len--) {
        if (q.includes(lower(name.slice(0, len)))) {
          if (len > best) { best = len; hits.length = 0; }
          if (len === best) hits.push(id);
          break;
        }
      }
    }
    if (hits.length === 1) canonical.push(hits[0]);
    else if (hits.length > 1) ambiguous.push({ term: store.subjects.get(hits[0]).name.slice(0, best), candidates: hits });
  }
  // 多義的候選裡已經有明確命中的主體時，不再問
  return { canonical, ambiguous: ambiguous.filter(a => !a.candidates.some(c => canonical.includes(c))) };
}

const sectionTokens = sec => (sec._tok ||= { head: tokenize(sec.heading).all, body: tokenize(sec.text).all });

/** 在開放文檔的開放章節裡找最相關的段落：每篇最多 2 節，總共最多 limit 節。 */
export function searchSections(store, r, question, subjectIds = [], limit = 4) {
  const terms = [...new Set(tokenize(stripStops(question)).key)];
  if (!terms.length) return [];
  const names = subjectIds.flatMap(id => [store.subjects.get(id)?.name, ...store.aliasesOf(id).map(a => a.name)]).filter(Boolean).map(lower);
  const other = terms.filter(tk => !names.some(n => n.includes(tk)));
  const out = [];
  for (const item of r.items) {
    if (item.kind !== 'doc' || item.state !== '使用中') continue;
    const doc = store.docs.docs.get(item.id);
    const linked = subjectIds.some(id => (doc?.pub?.meta.subjects || []).includes(id) || Object.values(doc?.pub?.meta.fields || {}).flat().includes(id));
    for (const sec of item.view.sections) {
      if (!sec.used) continue;
      const tk = sectionTokens(sec);
      const hit = t => (tk.head.has(t) ? 3 : 0) + (tk.body.has(t) ? 1 : 0);
      const sc = terms.reduce((n, t) => n + hit(t), 0);
      const otherHits = other.filter(t => hit(t) > 0).length;
      const distinct = terms.filter(t => hit(t) > 0).length;
      if (sc < 2 || (other.length && !otherHits && !linked) || (!linked && distinct < 2 && sc < 3)) continue;
      out.push({ item, sec, score: sc + otherHits * 2 + (linked ? 3 : 0) });
    }
  }
  out.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
  const perDoc = new Map();
  return out.filter(x => {
    const n = perDoc.get(x.item.id) || 0;
    if (n >= 2) return false;
    perDoc.set(x.item.id, n + 1);
    return true;
  }).slice(0, limit);
}

const overlap = (terms, text) => {
  const all = tokenize(text).all;
  return terms.reduce((n, t) => n + (all.has(t) ? (t.length > 1 ? 2 : 1) : 0), 0);
};

const LABELS = {
  'zh-TW': { doc: '文檔', knowledge: '知識', relation: '關係' },
  'zh-CN': { doc: '文档', knowledge: '知识', relation: '关系' },
  en: { doc: 'document', knowledge: 'knowledge', relation: 'relation' }
};

/** 組材料：命中主體的定義、可對外的斷言和關係，再加相關章節；材料編號 n 只是這一次的，對應內部 ID 記在 used 裡。 */
function buildMaterials(store, r, subjectIds, sections, question, lang) {
  const L = LABELS[lang] || LABELS['zh-TW'];
  const terms = [...new Set(tokenize(stripStops(question)).key)];
  const defQ = DEFINITION_RE.test(question);
  const materials = [];
  const used = [];
  const add = (m, u) => { materials.push({ n: materials.length + 1, ...m }); used.push(u); };
  for (const id of subjectIds.slice(0, 3)) {
    const item = r.byId.get(id);
    if (!item || item.state !== '使用中') continue;
    const v = item.view;
    const defs = v.assertions.filter(a => a.used && a.type === '定義');
    if (v.definition?.used && !defs.length) add({ type: L.knowledge, name: item.name, kind: '定義', text: v.definition.text, ...(v.definition.pending ? { pending: true } : {}) }, { kind: 'subject', id, subjectId: id, label: item.name, field: 'definition', level: v.level });
    for (const a of defs) add({ type: L.knowledge, name: item.name, kind: a.type, text: a.text, ...(a.pending ? { pending: true } : {}) }, { kind: 'assertion', id: a.id, subjectId: id, label: item.name, level: a.level });
    const rest = v.assertions.filter(a => a.used && a.type !== '定義').map(a => ({ a, sc: overlap(terms, a.text) })).sort((x, y) => y.sc - x.sc);
    for (const { a } of rest.filter(x => x.sc > 0 || !defQ).slice(0, defQ ? 2 : 4)) add({ type: L.knowledge, name: item.name, kind: a.type, text: a.text, ...(a.pending ? { pending: true } : {}) }, { kind: 'assertion', id: a.id, subjectId: id, label: item.name, level: a.level });
    const rels = v.relations.map(x => ({ x, sc: overlap(terms, x.text) })).sort((a, b) => b.sc - a.sc).slice(0, 2);
    for (const { x } of rels) add({ type: L.relation, name: item.name, text: x.text, ...(x.pending ? { pending: true } : {}) }, { kind: 'relation', id: x.id, subjectId: id, label: item.name, level: x.level });
  }
  for (const { item, sec } of sections) {
    const text = sec.text.length > 900 ? `${sec.text.slice(0, 900)}…` : sec.text;
    add({ type: L.doc, title: item.title, section: sec.heading || null, text, ...(sec.example ? { example: true } : {}) }, { kind: 'doc', id: item.id, label: item.title, version: item.version, section: sec.heading || null, anchor: sec.anchor || null });
  }
  return { materials, used };
}

/** 沒配模型或模型失敗時的規則模板答案：只拼接開放範圍裡的內容。 */
function templateAnswer(materials, phrases, { realtime, allowL1 }) {
  const lines = [];
  const subjects = new Map();
  for (const m of materials) if (m.name && m.kind) { if (!subjects.has(m.name)) subjects.set(m.name, []); subjects.get(m.name).push(m); }
  for (const [name, ms] of [...subjects].slice(0, 2)) {
    const def = ms.find(m => m.kind === '定義') || ms[0];
    lines.push(`**${name}**：${def.text}`);
    for (const m of ms.filter(x => x !== def).slice(0, 2)) lines.push(`- ${m.text}`);
  }
  for (const m of materials.filter(x => x.title).slice(0, subjects.size ? 1 : 2)) {
    const t = m.text.length > 220 ? `${m.text.slice(0, 220)}…` : m.text;
    lines.push(`《${m.title}》${m.section ? `${m.section}：` : ''}\n${t}`);
  }
  if (allowL1 && materials.some(m => m.pending)) lines.push(phrases.pending);
  if (realtime) lines.push(phrases.realtime);
  const used = materials.filter(m => lines.some(l => l.includes(m.text.slice(0, 30)))).map(m => m.n);
  return { answer: lines.join('\n\n'), sources: used.length ? used : materials.slice(0, 2).map(m => m.n) };
}

const usageSum = list => {
  const out = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  for (const u of list.filter(Boolean)) for (const k of Object.keys(out)) out[k] += Number(u[k]) || 0;
  return out.total_tokens ? out : null;
};

/** 限流與每日上限（記憶體，重啟清零）：每 IP 每分鐘、每天；每個服務每天的總數；試問每個服務每天 200 次。 */
export class QaLimiter {
  constructor() {
    this.minute = new Map();
    this.day = new Map();
    this.service = new Map();
    this.trials = new Map();
    this.codeFails = new Map();
  }

  check(svc, ipHash, now = Date.now()) {
    const date = localDate(new Date(now).toISOString());
    const a = svc.access;
    const svcKey = `${svc.id}|${date}`;
    if ((this.service.get(svcKey) || 0) >= a.dailyCap) return 'daily_cap';
    const dayKey = `${svc.id}|${ipHash}|${date}`;
    if ((this.day.get(dayKey) || 0) >= a.perIpPerDay) return 'rate_day';
    const minKey = `${svc.id}|${ipHash}`;
    const recent = (this.minute.get(minKey) || []).filter(t => now - t < 60000);
    this.minute.set(minKey, recent);
    if (recent.length >= a.perIpPerMinute) return 'rate_minute';
    return null;
  }

  hit(svc, ipHash, now = Date.now()) {
    const date = localDate(new Date(now).toISOString());
    const svcKey = `${svc.id}|${date}`;
    this.service.set(svcKey, (this.service.get(svcKey) || 0) + 1);
    const dayKey = `${svc.id}|${ipHash}|${date}`;
    this.day.set(dayKey, (this.day.get(dayKey) || 0) + 1);
    const minKey = `${svc.id}|${ipHash}`;
    this.minute.set(minKey, [...(this.minute.get(minKey) || []), now]);
    if (this.minute.size > 5000) for (const [k, v] of this.minute) if (!v.some(t => now - t < 60000)) this.minute.delete(k);
    if (this.day.size > 20000) for (const k of this.day.keys()) if (!k.endsWith(date)) this.day.delete(k);
  }

  trial(svcId, n = 1) {
    const key = `${svcId}|${localDate()}`;
    const used = this.trials.get(key) || 0;
    if (used + n > TRIAL_DAILY) throw new RuleError(tr('試問次數已達今天的上限（每個服務每天 {n} 次）', { n: TRIAL_DAILY }), 429, 'trial_limit');
    this.trials.set(key, used + n);
    return TRIAL_DAILY - used - n;
  }

  /** 訪問碼：輸錯 5 次鎖 10 分鐘。 */
  codeLocked(key, now = Date.now()) {
    const f = this.codeFails.get(key);
    return !!f && f.count >= 5 && now - f.at < 10 * 60000;
  }

  codeFail(key, now = Date.now()) {
    const f = this.codeFails.get(key);
    const fresh = !f || now - f.at >= 10 * 60000;
    this.codeFails.set(key, { count: fresh ? 1 : f.count + 1, at: fresh ? now : f.count + 1 >= 5 ? now : f.at });
  }

  codeOk(key) { this.codeFails.delete(key); }
}

export class PublicAsk {
  constructor({ store, scope, llm, settings, records, logger = console }) {
    this.store = store;
    this.scope = scope;
    this.llm = llm;
    this.settings = settings;
    this.records = records;
    this.logger = logger;
    this.sessions = new Map();
    this.limiter = new QaLimiter();
  }

  /** IP 只存「IP + 當天日期 + 伺服器密鑰」的雜湊：同一天能看出是不是同一個人，跨天追蹤不了。 */
  ipHash(ip) {
    return createHmac('sha256', this.settings.qaSecret()).update(`${ip}|${localDate()}`).digest('hex').slice(0, 16);
  }

  session(svc, id) {
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) return null;
    const now = Date.now();
    if (this.sessions.size > 5000) for (const [k, v] of this.sessions) if (now - v.at > SESSION_TTL) this.sessions.delete(k);
    const key = `${svc.id}:${id}`;
    let s = this.sessions.get(key);
    if (!s || now - s.at > SESSION_TTL) { s = { turns: [], choice: null, at: now }; this.sessions.set(key, s); }
    s.at = now;
    return s;
  }

  async rewrite(svc, question, turns, prompt) {
    const { json, usage } = await this.llm.chatJson({
      model: prompt.model || undefined,
      messages: [{ role: 'system', content: rewritePrompt(prompt.language) }, { role: 'user', content: JSON.stringify({ history: turns.map(t => ({ q: t.q, a: t.a })), question }) }],
      maxTokens: 200
    });
    const q = typeof json?.question === 'string' ? json.question.trim().slice(0, MAX_QUESTION) : '';
    return { question: q || question, usage };
  }

  async compose(svc, prompt, payload) {
    const messages = [{ role: 'system', content: prompt.system }, { role: 'user', content: JSON.stringify(payload) }];
    const first = await this.llm.chatJson({ model: prompt.model || undefined, messages, maxTokens: 600 });
    if (!first.json || typeof first.json.answer !== 'string') throw new Error(tr('模型未返回有效 JSON'));
    return { ...first, messages };
  }

  /**
   * 回答一個問題。opts.trial：後台和 API 的試問（不計統計、不記缺口、不寫記錄，返回內部視角）；opts.prompt：草稿定制。
   * 返回 { public, internal, record }。
   */
  async ask(svc, input, { trial = false, prompt: draft = null, ipHash = null } = {}) {
    const started = Date.now();
    const raw = String(input?.question ?? '').trim();
    if (!raw) throw new RuleError(tr('{field} 必填', { field: 'question' }), 400, 'invalid_input');
    if ([...raw].length > MAX_QUESTION) throw new RuleError(tr('問題過長（上限 {n} 字）', { n: MAX_QUESTION }), 400, 'invalid_input');
    const lang = svc.page.languages.includes(input?.lang) ? input.lang : svc.page.defaultLanguage;
    const prompt = buildPublicPrompt(svc, draft || svc.prompt, lang);
    const question = maskPii(raw);
    const r = this.scope.compute(svc);
    const st = this.store;
    const usages = [];
    const llmOn = !!this.llm?.enabled;
    const sess = trial && !input?.session ? null : this.session(svc, input?.session);
    const followUps = svc.answer.followUps;
    const turns = sess && followUps ? sess.turns.slice(-followUps) : [];

    // 多義後的選擇：選項只帶不透明的 key，對應的主體記在會話裡
    let forced = null;
    let asked = question;
    if (input?.choice && sess?.choice && sess.choice.question === question) {
      const opt = sess.choice.options.find(o => o.key === input.choice);
      if (opt) forced = opt.subjectId;
    }
    if (sess) sess.choice = null;

    // ③ 追問改寫
    let rewritten = null;
    if (turns.length && llmOn && !forced) {
      try {
        const out = await this.rewrite(svc, question, turns, prompt);
        usages.push(out.usage);
        if (out.question !== question) rewritten = maskPii(out.question);
      } catch (err) {
        this.logger.warn?.(`[qa] ${tr('追問改寫失敗：{error}', { error: err.message })}`);
      }
    }
    asked = rewritten || question;

    // ④ 檢索
    const resolution = forced ? { canonical: [forced], ambiguous: [] } : resolveOpen(st, r, asked);
    const realtime = isRealtimeQuestion(asked);
    const base = { trial, svc, question, rewritten, lang, prompt, started, sess, sessionId: sess ? input.session : null, ipHash, usages, realtime, resolution };
    if (resolution.ambiguous.length && !forced) {
      const a = resolution.ambiguous[0];
      const options = a.candidates.map((id, i) => {
        const item = r.byId.get(id);
        const def = item.view.definition?.used ? item.view.definition.text : item.view.assertions.find(x => x.used && x.type === '定義')?.text || '';
        return { key: `o${i + 1}`, subjectId: id, name: item.name, hint: def.length > 60 ? `${def.slice(0, 60)}…` : def };
      });
      if (sess) sess.choice = { question, options };
      return this.finish(base, { result: '多義', answered: false, answer: null, term: a.term, options, materials: [], used: [] });
    }
    const subjectIds = resolution.canonical;
    const sections = searchSections(st, r, asked, subjectIds);
    const { materials, used } = buildMaterials(st, r, subjectIds, sections, asked, lang);

    // ⑤ 判斷
    if (!materials.length) {
      if (realtime) return this.finish(base, { result: '問實時數據', answered: false, answer: prompt.phrases.realtime, materials, used: [] });
      return this.finish(base, { result: '答不了', answered: false, answer: prompt.phrases.unanswerable, materials, used: [] });
    }

    // ⑥ 組織答案；⑦ 出口檢查
    let composer = { type: 'template' };
    let out = null;
    let check = { passed: true, hits: [], retried: false };
    if (llmOn) {
      const payload = { question, ...(rewritten ? { rewritten } : {}), history: turns.map(t => ({ q: t.q, a: t.a })), materials };
      try {
        const first = await this.compose(svc, prompt, payload);
        usages.push(first.usage);
        out = first.json;
        composer = { type: 'openrouter', model: first.model };
        let hits = out.answered === false ? [] : checkAnswer(st, svc, out.answer);
        if (hits.length) {
          check = { passed: false, hits, retried: true };
          const second = await this.llm.chatJson({ model: prompt.model || undefined, messages: [...first.messages, { role: 'assistant', content: first.content }, { role: 'user', content: retryPrompt(prompt.language, hits) }], maxTokens: 600 });
          usages.push(second.usage);
          out = second.json && typeof second.json.answer === 'string' ? second.json : { answered: false, answer: '' };
          hits = out.answered === false ? [] : checkAnswer(st, svc, out.answer);
          check = { passed: !hits.length, hits: [...new Set([...check.hits, ...hits])], retried: true, secondHits: hits };
          if (hits.length) return this.finish(base, { result: '被攔截', answered: false, answer: prompt.phrases.unanswerable, materials, used, composer: { ...composer, usage: usageSum(usages) }, check });
        }
      } catch (err) {
        this.logger.warn?.(`[qa] ${tr('模型組織答案失敗，改用規則模板：{error}', { error: err.message })}`);
        composer = { type: 'template', fallback: true, error: err.message.slice(0, 200) };
        out = null;
      }
    }
    if (!out) {
      const t = templateAnswer(materials, prompt.phrases, { realtime, allowL1: svc.scope.subjects.allowL1 });
      out = { answered: true, answer: t.answer, sources: t.sources, realtime };
      const hits = checkAnswer(st, svc, out.answer);
      if (hits.length) return this.finish(base, { result: '被攔截', answered: false, answer: prompt.phrases.unanswerable, materials, used, composer, check: { passed: false, hits, retried: false } });
    }
    composer.usage = usageSum(usages);
    const answered = out.answered !== false;
    const isRealtime = out.realtime === true || realtime;
    let answer = String(out.answer || '').trim().slice(0, 2000);
    if (!answered) answer = answer || prompt.phrases.unanswerable;
    const srcN = (Array.isArray(out.sources) ? out.sources : []).map(Number).filter(n => n >= 1 && n <= materials.length);
    const usedRefs = answered ? (srcN.length ? srcN : materials.slice(0, 2).map(m => m.n)).map(n => used[n - 1]) : [];
    const result = !answered ? (isRealtime ? '問實時數據' : '答不了') : isRealtime ? '問實時數據' : '已回答';
    return this.finish(base, { result, answered, answer, materials, used, usedRefs, composer, check });
  }

  /** ⑧ 返回答案、寫記錄、記缺口、更新會話。 */
  async finish(base, res) {
    const { trial, svc, question, rewritten, lang, prompt, started, sess, ipHash, realtime } = base;
    const st = this.store;
    const usedRefs = res.usedRefs || [];
    const sources = svc.answer.citations === 'names' ? [...new Set(usedRefs.map(u => (u.kind === 'doc' ? `《${u.label}》` : u.label)))].slice(0, 3) : [];
    const composer = res.composer || { type: 'rule', usage: usageSum(base.usages) };
    const pub = {
      result: res.result === '被攔截' ? 'unanswerable' : { 已回答: 'answered', 答不了: 'unanswerable', 問實時數據: 'realtime', 多義: 'ambiguous' }[res.result],
      answer: res.answer,
      sources,
      ...(res.result === '多義' ? { term: res.term, options: res.options.map(o => ({ key: o.key, name: o.name, hint: o.hint })) } : {}),
      realtime: res.result === '問實時數據'
    };
    const record = {
      id: newRecordId(), serviceId: svc.id, at: new Date().toISOString(), session: base.sessionId || null,
      lang, question, rewritten, result: res.result, answered: !!res.answered, answer: res.answer, sources, realtime: realtime || res.result === '問實時數據',
      used: usedRefs, resolution: { subjects: base.resolution.canonical, ambiguous: base.resolution.ambiguous.map(a => ({ term: a.term, candidates: a.candidates })) },
      check: res.check || null, composer, promptVersion: prompt.version, ms: Date.now() - started, ipHash: ipHash || null, feedback: null, gapId: null
    };
    if (!trial) {
      if (res.result === '答不了' && svc.answer.recordGaps && meaningful(question)) {
        const g = st.recordGap({ question, subjectIds: base.resolution.canonical, principal: PUBLIC_PRINCIPAL, reason: '對外問答答不了', source: '對外', serviceId: svc.id });
        if (g) record.gapId = g.id;
      }
      await this.records.append(record);
      pub.recordId = record.id;
    }
    if (sess && res.result !== '多義' && svc.answer.followUps) {
      sess.turns.push({ q: rewritten || question, a: String(res.answer || '').slice(0, 300) });
      sess.turns = sess.turns.slice(-svc.answer.followUps);
    }
    const internal = {
      rewritten, result: res.result, answered: !!res.answered, realtime: record.realtime,
      resolution: record.resolution,
      materials: (res.materials || []).map((m, i) => ({ ...m, ref: res.used?.[i] || null })),
      used: usedRefs, check: res.check || null, composer, promptVersion: prompt.version, ms: record.ms,
      term: res.term || null, options: res.options || null
    };
    return { public: pub, internal, record: trial ? null : record };
  }
}

/** 訪問 Cookie 的值：服務 ID + 訪問碼的版本 + 到期時間，用伺服器密鑰簽名；換了訪問碼舊 Cookie 就失效。 */
export function accessToken(secret, svcId, codeVersion, expires) {
  const body = `${svcId}.${expires}`;
  const sig = createHmac('sha256', secret).update(`${body}.${codeVersion}`).digest('base64url').slice(0, 32);
  return `${expires}.${sig}`;
}

export function verifyAccessToken(secret, svcId, codeVersion, token) {
  const [expires, sig] = String(token || '').split('.');
  if (!expires || !sig || Number(expires) < Date.now()) return false;
  const want = accessToken(secret, svcId, codeVersion, expires).split('.')[1];
  return want.length === sig.length && hashOf(want) === hashOf(sig);
}
