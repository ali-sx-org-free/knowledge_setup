// 對外問答的答案流程（docs/design/public-qa.md §6）：
// ① 入口檢查（由對外路由做：服務狀態、訪問碼、限流、每日上限；這裡檢查問題長度） ② 遮罩個人資料 ③ 追問改寫（需要模型）
// ④ 只在開放範圍內檢索：術語解析只認開放主體和它們的別名，多義只在開放主體裡選；段落搜索只在開放文檔的開放章節
//   按字面找不到、又有模型時，請模型從開放內容的名稱清單裡挑（換了說法、用英文問中文資料都靠這一步）
// ⑤ 什麼都沒找到就答不了；問即時數據時只答靜態部分 ⑥ 清洗後的材料交給模型（沒配模型或失敗時用規則模板，並記下原因）
// ⑦ 出口檢查：知識 ID、客體定位、屏蔽詞、網址、語言不對 → 帶著類別重寫一次 → 仍不通過就答不了（被攔截） ⑧ 返回答案和文字參考資料，寫對話記錄。
// 語言：答案、來源名稱、選項、固定回覆都只用提問頁面選的語言（qa-lang.js、qa-page.js）。
// 「全庫」服務（§16，只給管理員）在改寫追問之後走 askLibrary：模型看目錄挑資料、讀全文、不夠再挑，不用 ④～⑦。
// 不調用 AskService.ask（它的缺口、取值、知識卡語義是內部的），也不調用任何取值 Action。
import { createHash, createHmac } from 'node:crypto';
import { RuleError } from '../store/validity.js';
import { tr } from '../i18n/index.js';
import { tokenize } from './doc-search.js';
import { KNOWLEDGE_ID_RE, URL_RE, objectHits, blockedHits } from './qa-scope.js';
import { buildPublicPrompt, retryPrompt, rewritePrompt, searchPrompt, translatePrompt, jsonOnlyPrompt, promptDefaults } from './public-prompt.js';
import { fold, hasHan, isZh, toScript, languageOk } from './qa-lang.js';
import { fieldText, builtinTexts, visitorLang } from './qa-page.js';
import { newRecordId, localDate } from './qa-records.js';
import { directory, readItem, hideSecrets, markCode, placeCode, withoutCode, unknownNames, itemIds, STATUS_EN } from './qa-library.js';

export const MAX_QUESTION = 300;
// 檢索時去掉的問句詞（和內部問答 ask.js 的一致；不 import 它，避免循環依賴）
const STOP_PHRASES = ['是什麼', '是什么', '什麼是', '什么是', '指什麼', '指什么', '什麼意思', '什么意思', '怎麼算', '怎么算', '如何計算', '如何计算', '怎麼', '怎么', '什麼', '什么', '為什麼', '为什么', '多少', '多久', '會不會', '会不会', '能不能', '可不可以', '可以', '是不是', '有沒有', '有没有', '請問', '请问', '一下', '嗎', '吗', '呢', '吧', '啊'];
const SESSION_TTL = 30 * 60 * 1000;
const TRIAL_DAILY = 200;
// 「全庫」：最多挑三輪，一輪最多 6 份；讀進來的原文總共不超過這麼多字，免得超出模型一次能讀的長度
const READ_ROUNDS = 3;
const READ_PER_ROUND = 6;
const READ_CHARS = 100000;
// 一次要讀幾萬字，比平常慢：每次調用至少等兩分鐘
const READ_TIMEOUT = 120000;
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
// 打招呼和道謝：整句只有這些字才算，後面帶了問題就照常回答
const GREETING_RE = /^(你好|您好|哈囉|哈喽|嗨|在嗎|在吗|有人嗎|有人吗|早安|早上好|下午好|晚上好|hi|hello|hey|good (morning|afternoon|evening))[\s!！.。?？~～呀啊]*$/i;
const THANKS_RE = /^(謝謝|谢谢|多謝|多谢|感謝|感谢|好的謝謝|好的谢谢|thanks|thank you|thx)[\s!！.。~～你您]*$/i;
const smallTalk = q => (GREETING_RE.test(q.trim()) ? 'hello' : THANKS_RE.test(q.trim()) ? 'thanks' : null);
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

const FOLDED_STOPS = [...new Set(STOP_PHRASES.map(fold))];
// 比較用的寫法：小寫、繁體和簡體統一（用簡體提問也能找到繁體寫的資料）
const stripStops = q => FOLDED_STOPS.reduce((s, p) => s.split(p).join(' '), fold(q));
const words = text => tokenize(fold(text));
const EN_STOPS = new Set('a an the is are was were be do does did what whats which who how why when where can could should would will i you we it its my your of to in on at for from with about and or not me us our if that this these those there please tell explain mean means meaning'.split(' '));
/** 問句裡用來檢索的詞：去掉問句詞和英文虛詞。 */
const queryTerms = q => { const all = [...new Set(tokenize(stripStops(q)).key)]; const kept = all.filter(x => !EN_STOPS.has(x)); return kept; };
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
  const q = fold(question);
  const taken = [];
  const canonical = [];
  const ambiguous = [];
  for (const t of terms) {
    const term = fold(t.term);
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
        if (q.includes(fold(name.slice(0, len)))) {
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

const sectionTokens = sec => (sec._tok ||= { head: words(sec.heading).all, body: words(sec.text).all });

/** 在開放文檔的開放章節裡找最相關的段落：每篇最多 2 節，總共最多 limit 節。 */
export function searchSections(store, r, question, subjectIds = [], limit = 4) {
  const terms = queryTerms(question);
  if (!terms.length) return [];
  const names = subjectIds.flatMap(id => [store.subjects.get(id)?.name, ...store.aliasesOf(id).map(a => a.name)]).filter(Boolean).map(fold);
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

/** 問題沒點名任何主體時，按開放主體裡寫的內容找：至少對上兩個詞，最多 2 個主體（「預佔多久會釋放」→ 可售庫存的規則）。 */
export function searchFacts(store, r, question, limit = 2) {
  const terms = queryTerms(question);
  if (terms.length < 2) return [];
  const out = [];
  for (const item of r.items) {
    if (item.kind !== 'subject' || item.state !== '使用中') continue;
    const v = item.view;
    const tk = (item._tok ||= words([item.name, v.definition?.used ? v.definition.text : '', ...v.assertions.filter(a => a.used).map(a => a.text)].join('\n')).all);
    const n = terms.filter(t => t.length > 1 && tk.has(t)).length;
    if (n >= 2) out.push({ id: item.id, n });
  }
  return out.sort((a, b) => b.n - a.n || a.id.localeCompare(b.id)).slice(0, limit).map(x => x.id);
}

const overlap = (terms, text) => {
  const all = words(text).all;
  return terms.reduce((n, t) => n + (all.has(t) ? (t.length > 1 ? 2 : 1) : 0), 0);
};

const LABELS = {
  'zh-TW': { doc: '文檔', knowledge: '知識', relation: '關係', kinds: { 定義: '定義', 規則: '規則', 約束: '約束', 屬性: '屬性' } },
  'zh-CN': { doc: '文档', knowledge: '知识', relation: '关系', kinds: { 定義: '定义', 規則: '规则', 約束: '约束', 屬性: '属性' } },
  en: { doc: 'document', knowledge: 'knowledge', relation: 'relation', kinds: { 定義: 'definition', 規則: 'rule', 約束: 'constraint', 屬性: 'attribute' } }
};

/** 組材料：命中主體的定義、可對外的斷言和關係，再加相關章節；材料編號 n 只是這一次的，對應內部 ID 記在 used 裡。 */
function buildMaterials(store, r, subjectIds, sections, question, lang) {
  const L = LABELS[lang] || LABELS['zh-TW'];
  const terms = queryTerms(question);
  const defQ = DEFINITION_RE.test(question);
  const materials = [];
  const used = [];
  // 中文材料先轉成所選的寫法，模型照抄時就不會夾帶另一種
  const conv = v => (typeof v === 'string' && isZh(lang) ? toScript(v, lang) : v);
  const add = (m, u) => { materials.push({ n: materials.length + 1, ...m, ...(m.name ? { name: conv(m.name) } : {}), ...(m.title ? { title: conv(m.title), section: conv(m.section) } : {}), text: conv(m.text) }); used.push(u); };
  for (const id of subjectIds.slice(0, 3)) {
    const item = r.byId.get(id);
    if (!item || item.state !== '使用中') continue;
    const v = item.view;
    const defs = v.assertions.filter(a => a.used && a.type === '定義');
    if (v.definition?.used && !defs.length) add({ type: L.knowledge, name: item.name, kind: L.kinds.定義, text: v.definition.text, ...(v.definition.pending ? { pending: true } : {}) }, { kind: 'subject', id, subjectId: id, label: item.name, field: 'definition', type: '定義', level: v.level });
    for (const a of defs) add({ type: L.knowledge, name: item.name, kind: L.kinds[a.type] || a.type, text: a.text, ...(a.pending ? { pending: true } : {}) }, { kind: 'assertion', id: a.id, subjectId: id, label: item.name, type: a.type, level: a.level });
    const rest = v.assertions.filter(a => a.used && a.type !== '定義').map(a => ({ a, sc: overlap(terms, a.text) })).sort((x, y) => y.sc - x.sc);
    for (const { a } of rest.filter(x => x.sc > 0 || !defQ).slice(0, defQ ? 2 : 4)) add({ type: L.knowledge, name: item.name, kind: L.kinds[a.type] || a.type, text: a.text, ...(a.pending ? { pending: true } : {}) }, { kind: 'assertion', id: a.id, subjectId: id, label: item.name, type: a.type, level: a.level });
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
function templateAnswer(materials, phrases, { realtime, allowL1, lang }) {
  const defKind = (LABELS[lang] || LABELS['zh-TW']).kinds.定義;
  const en = !isZh(lang);
  const lines = [];
  const subjects = new Map();
  for (const m of materials) if (m.name && m.kind) { if (!subjects.has(m.name)) subjects.set(m.name, []); subjects.get(m.name).push(m); }
  for (const [name, ms] of [...subjects].slice(0, 2)) {
    const def = ms.find(m => m.kind === defKind) || ms[0];
    lines.push(`**${name}**${en ? ': ' : '：'}${def.text}`);
    for (const m of ms.filter(x => x !== def).slice(0, 2)) lines.push(`- ${m.text}`);
  }
  // 問「還剩多少」時不照抄示例裡的數字：外部的人會當成現在的數量
  for (const m of materials.filter(x => x.title && !(realtime && x.example)).slice(0, subjects.size ? 1 : 2)) {
    const t = m.text.length > 220 ? `${m.text.slice(0, 220)}…` : m.text;
    lines.push(en ? `${m.title}${m.section ? ` – ${m.section}` : ''}\n${t}` : `《${m.title}》${m.section ? `${m.section}：` : ''}\n${t}`);
  }
  if (allowL1 && materials.some(m => m.pending)) lines.push(phrases.pending);
  if (realtime) lines.push(phrases.realtime);
  const used = materials.filter(m => lines.some(l => l.includes(m.text.slice(0, 30)))).map(m => m.n);
  // 引用去掉方括號後會在中文之間留下空格
  const answer = lines.join('\n\n').replace(/(\p{Script=Han}) +(?=\p{Script=Han})/gu, '$1');
  return { answer, sources: used.length || realtime ? used : materials.slice(0, 2).map(m => m.n) };
}

const usageSum = list => {
  const out = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  for (const u of list.filter(Boolean)) for (const k of Object.keys(out)) out[k] += Number(u[k]) || 0;
  return out.total_tokens ? out : null;
};

/** 參考資料名稱後面的狀態，例如「（草稿）」；只有「全庫」服務的材料帶狀態。 */
const statusNote = (status, lang) => (!status ? '' : isZh(lang) ? `（${toScript(status, lang)}）` : ` (${STATUS_EN[status] || status})`);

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
    this.names = new Map();    // 來源名稱的譯文：語言|原文 → 譯文
    this.engines = new Map();  // 服務 → 最近一次調用模型的結果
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

  /**
   * 調用模型並取回合格的 JSON。返回不合格時再要一次：被截斷就放寬長度，格式不對就說明只輸出 JSON。
   * 兩次都不是 JSON、但有完整的文字，就把文字當答案（asText 時）；否則拋出寫明原因的錯誤。
   */
  async callJson(prompt, messages, { maxTokens, valid, usages, asText = false, timeoutMs }) {
    const model = prompt.model || undefined;
    const first = await this.llm.chatJson({ model, messages, maxTokens, think: false, timeoutMs });
    usages.push(first.usage);
    if (valid(first.json)) return first;
    const cut = first.finishReason === 'length';
    const again = await this.llm.chatJson(cut
      ? { model, messages, maxTokens: maxTokens * 3, think: false, timeoutMs }
      : { model, messages: [...messages, { role: 'assistant', content: first.content || '…' }, { role: 'user', content: jsonOnlyPrompt(prompt.language) }], maxTokens, think: false, timeoutMs });
    usages.push(again.usage);
    if (valid(again.json)) return again;
    const text = String(again.content || '').trim();
    if (asText && text && again.finishReason !== 'length' && !/^[[{`]/.test(text)) return { ...again, json: { answered: true, answer: text, sources: [] } };
    throw new Error(again.finishReason === 'length' ? tr('模型的輸出太長，被截斷了') : text ? tr('模型沒有按要求的格式回答') : tr('模型返回了空內容'));
  }

  async rewrite(question, turns, prompt, usages) {
    const { json } = await this.callJson(prompt, [{ role: 'system', content: rewritePrompt(prompt.language) }, { role: 'user', content: JSON.stringify({ history: turns.map(t => ({ q: t.q, a: t.a })), question }) }],
      { maxTokens: 600, usages, valid: j => typeof j?.question === 'string' });
    return json.question.trim().slice(0, MAX_QUESTION) || question;
  }

  /**
   * 按字面沒找到時，請模型從開放內容的名稱裡挑出和問題有關的（只給名稱，都是已經公開的內容）。
   * 返回 { subjectIds, sections, names }；模型認為都沒關係時是空的。
   */
  async widen(r, question, prompt, usages) {
    const st = this.store;
    const names = new Map();
    for (const id of openTerms(st, r).ids) names.set(st.subjects.get(id).name, { subjectId: id });
    for (const item of r.items) {
      if (item.kind !== 'doc' || item.state !== '使用中') continue;
      for (const sec of item.view.sections) if (sec.used) names.set(sec.heading ? `${item.title} › ${sec.heading}` : item.title, { item, sec });
    }
    if (!names.size) return null;
    const list = [];
    let size = 0;
    for (const n of names.keys()) { if (list.length >= 300 || size > 8000) break; list.push(n); size += n.length; }
    const { json } = await this.callJson(prompt, [{ role: 'system', content: searchPrompt(prompt.language) }, { role: 'user', content: JSON.stringify({ names: list, question }) }],
      { maxTokens: 600, usages, valid: j => Array.isArray(j?.names) });
    const byFold = new Map([...names.keys()].map(n => [fold(n), n]));
    const picked = [...new Set(json.names.map(n => byFold.get(fold(String(n)).trim())).filter(Boolean))].slice(0, 3).map(n => ({ name: n, ...names.get(n) }));
    const subjectIds = picked.filter(x => x.subjectId).map(x => x.subjectId);
    const sections = picked.filter(x => x.sec).map(x => ({ item: x.item, sec: x.sec, score: 1 }));
    // 清單放不下時，用模型改寫成資料語言的問題再按字面找一次
    if (!picked.length && names.size > list.length && typeof json.question === 'string') sections.push(...searchSections(st, r, json.question, []));
    return { subjectIds, sections, names: picked.map(x => x.name) };
  }

  /**
   * 把幾段短文字（來源名稱、多義選項）變成所選的語言。中文只轉換寫法；英文用模型翻譯並記住，譯不出來的返回 null。
   */
  async localize(texts, prompt, usages) {
    const lang = prompt.language;
    const key = t => `${lang}|${t}`;
    const todo = isZh(lang) ? [] : [...new Set(texts.filter(t => hasHan(t) && !this.names.has(key(t))))];
    if (todo.length && this.llm?.enabled) {
      try {
        const out = await this.translate(todo, lang, { model: prompt.model, usages });
        todo.forEach((t, i) => { if (out[i] && !hasHan(out[i])) this.names.set(key(t), out[i]); });
        while (this.names.size > 2000) this.names.delete(this.names.keys().next().value);
      } catch (err) {
        this.logger.warn?.(`[qa] ${tr('翻譯來源名稱失敗：{error}', { error: err.message })}`);
      }
    }
    return texts.map(t => (isZh(lang) ? toScript(t, lang) : hasHan(t) ? this.names.get(key(t)) || null : t));
  }

  /** 用模型把幾段文字翻譯成 lang，按原來的順序返回。 */
  async translate(texts, lang, { model = null, usages = [] } = {}) {
    const chars = texts.reduce((n, t) => n + t.length, 0);
    const { json } = await this.callJson({ model, language: lang }, [{ role: 'system', content: translatePrompt(lang) }, { role: 'user', content: JSON.stringify({ texts }) }],
      { maxTokens: 800 + chars * 3, usages, valid: j => Array.isArray(j?.texts) && j.texts.length === texts.length });
    return json.texts.map(t => toScript(String(t ?? '').trim(), lang));
  }

  /** 記下這個服務最近一次調用模型的結果，後台直接顯示（重啟後從對話記錄看）。 */
  noteEngine(svcId, entry) { this.engines.set(svcId, { at: new Date().toISOString(), ...entry }); }

  /** 用服務現在的設定真的調用一次模型：返回用了哪個模型、多久、失敗的原因。 */
  async testEngine(svc, model = undefined) {
    const prompt = { ...buildPublicPrompt(svc), ...(model !== undefined ? { model: model || null } : {}) };
    const started = Date.now();
    try {
      const { json, model: used } = await this.callJson(prompt, [{ role: 'system', content: prompt.system }, { role: 'user', content: JSON.stringify({ question: '測試', history: [], ...(svc.scope.all ? { left: 0 } : {}), materials: [{ n: 1, type: '知識', name: '測試', kind: '定義', text: '測試是確認東西能不能用。' }] }) }],
        { maxTokens: 1200, usages: [], valid: j => typeof j?.answer === 'string', asText: true });
      const entry = { ok: true, model: used, ms: Date.now() - started, reply: json.answer.slice(0, 200) };
      if (model === undefined) this.noteEngine(svc.id, { ok: true, model: used, test: true });
      return entry;
    } catch (err) {
      if (model === undefined) this.noteEngine(svc.id, { ok: false, model: prompt.model || this.llm.model, error: err.message.slice(0, 300), test: true });
      return { ok: false, model: prompt.model || this.llm.model, ms: Date.now() - started, error: err.message.slice(0, 300) };
    }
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
    // 試問可以選還沒準備好的語言（看看效果）；對外只用準備好的
    const lang = trial && svc.page.languages.includes(input?.lang) ? input.lang : visitorLang(svc, input?.lang);
    const prompt = buildPublicPrompt(svc, draft || svc.prompt, lang);
    // 「全庫」是管理員自己查：單號、電話照原樣用，只去掉疑似密碼
    const clean = svc.scope.all ? hideSecrets : maskPii;
    const question = clean(raw);
    const r = this.scope.compute(svc);
    const st = this.store;
    const usages = [];
    const llmOn = !!this.llm?.enabled;
    const sess = trial && !input?.session ? null : this.session(svc, input?.session);
    const followUps = svc.answer.followUps;
    const turns = sess && followUps ? sess.turns.slice(-followUps) : [];
    const base = { trial, svc, question, rewritten: null, lang, prompt, started, sess, sessionId: sess ? input.session : null, ipHash, usages, realtime: false, resolution: { canonical: [], ambiguous: [] } };

    // 打招呼、道謝：不檢索
    const small = smallTalk(question);
    if (small) return this.finish(base, { result: '已回答', answered: true, answer: small === 'thanks' ? builtinTexts(lang).thanks : fieldText(svc, 'welcome', lang).value, materials: [], used: [], composer: { type: 'rule', reason: 'greeting' } });

    // 多義後的選擇：選項只帶不透明的 key，對應的主體記在會話裡
    let forced = null;
    let asked = question;
    if (input?.choice && sess?.choice && sess.choice.question === question) {
      const opt = sess.choice.options.find(o => o.key === input.choice);
      if (opt) forced = opt.subjectId;
    }
    if (sess) sess.choice = null;

    // ③ 追問改寫
    let modelError = null;
    if (turns.length && llmOn && !forced) {
      try {
        const out = await this.rewrite(question, turns, prompt, usages);
        if (out !== question) base.rewritten = clean(out);
      } catch (err) {
        modelError = err.message;
        this.logger.warn?.(`[qa] ${tr('追問改寫失敗：{error}', { error: err.message })}`);
      }
    }
    asked = base.rewritten || question;
    if (svc.scope.all) return this.askLibrary(base, turns);

    // ④ 檢索
    const resolution = forced ? { canonical: [forced], ambiguous: [] } : resolveOpen(st, r, asked);
    const realtime = isRealtimeQuestion(asked);
    base.realtime = realtime;
    base.resolution = resolution;
    if (resolution.ambiguous.length && !forced) {
      const a = resolution.ambiguous[0];
      const cands = a.candidates.map(id => {
        const item = r.byId.get(id);
        const def = item.view.definition?.used ? item.view.definition.text : item.view.assertions.find(x => x.used && x.type === '定義')?.text || '';
        return { id, name: item.name, hint: def.length > 60 ? `${def.slice(0, 60)}…` : def };
      });
      const texts = await this.localize([a.term, ...cands.flatMap(c => [c.name, c.hint])], prompt, usages);
      // 選項的名稱要能用所選的語言顯示；不能時（英文提問、沒有模型）當作答不了
      if (cands.every((c, i) => texts[1 + i * 2])) {
        const options = cands.map((c, i) => ({ key: `o${i + 1}`, subjectId: c.id, name: texts[1 + i * 2], hint: texts[2 + i * 2] || '' }));
        if (sess) sess.choice = { question, options };
        return this.finish(base, { result: '多義', answered: false, answer: null, term: texts[0] || question, options, materials: [], used: [], composer: { type: 'rule', reason: 'ambiguous' } });
      }
      resolution.canonical.push(...a.candidates.slice(0, 2));
    }
    let subjectIds = resolution.canonical.length ? resolution.canonical : searchFacts(st, r, asked);
    let { materials, used } = buildMaterials(st, r, subjectIds, searchSections(st, r, asked, resolution.canonical), asked, lang);
    if (!materials.length && llmOn && !realtime && meaningful(asked)) {
      try {
        const w = await this.widen(r, asked, prompt, usages);
        if (w) {
          base.resolution = { ...resolution, byModel: w.names };
          subjectIds = w.subjectIds;
          ({ materials, used } = buildMaterials(st, r, subjectIds, w.sections, asked, lang));
          base.resolution.canonical = subjectIds;
        }
      } catch (err) {
        modelError = err.message;
        this.logger.warn?.(`[qa] ${tr('請模型找相關內容失敗：{error}', { error: err.message })}`);
      }
    }

    // ⑤ 判斷
    if (!materials.length) {
      const composer = { type: 'rule', reason: realtime && !modelError ? 'realtime' : r.counts.inUse ? 'no_material' : 'empty_scope', ...(modelError ? { error: modelError.slice(0, 200) } : {}) };
      if (modelError) this.noteEngine(svc.id, { ok: false, model: prompt.model || this.llm.model, error: modelError.slice(0, 300) });
      if (realtime) return this.finish(base, { result: '問實時數據', answered: false, answer: prompt.phrases.realtime, materials, used: [], composer });
      return this.finish(base, { result: '答不了', answered: false, answer: prompt.phrases.unanswerable, materials, used: [], composer });
    }

    // ⑥ 組織答案；⑦ 出口檢查
    let composer = { type: 'template', reason: 'not_configured' };
    let out = null;
    let check = { passed: true, hits: [], retried: false };
    // 來源名稱要翻譯時（英文頁面、中文資料），和組織答案同時做，少等一輪
    const labels = [...new Set(used.map(u => u.label))];
    const named = svc.answer.citations === 'names' ? this.localize(labels, prompt, usages) : Promise.resolve([]);
    if (llmOn) {
      const payload = { question, ...(base.rewritten ? { rewritten: base.rewritten } : {}), history: turns.map(t => ({ q: t.q, a: t.a })), materials };
      const messages = [{ role: 'system', content: prompt.system }, { role: 'user', content: JSON.stringify(payload) }];
      // 長度上限按答案長度放寬：JSON 外殼、英文和會先思考的模型都要多一些，太緊會被截斷
      const maxTokens = Math.max(1500, 900 + Number(svc.answer.length || 200) * 4);
      const opts = { maxTokens, usages, valid: j => typeof j?.answer === 'string', asText: true };
      const inspect = (j, strict) => (j.answered === false ? [] : [...checkAnswer(st, svc, j.answer), ...(languageOk(j.answer, lang, { strict }) ? [] : ['lang'])]);
      try {
        const first = await this.callJson(prompt, messages, opts);
        out = { ...first.json, answer: toScript(first.json.answer, lang) };
        composer = { type: 'openrouter', model: first.model };
        let hits = inspect(out, true);
        if (hits.length) {
          check = { passed: false, hits, retried: true };
          const second = await this.llm.chatJson({ model: prompt.model || undefined, messages: [...messages, { role: 'assistant', content: first.content }, { role: 'user', content: retryPrompt(prompt.language, hits) }], maxTokens, think: false });
          usages.push(second.usage);
          out = second.json && typeof second.json.answer === 'string' ? { ...second.json, answer: toScript(second.json.answer, lang) } : { answered: false, answer: '' };
          hits = inspect(out, false);
          check = { passed: !hits.length, hits: [...new Set([...check.hits, ...hits])], retried: true, secondHits: hits };
        }
        this.noteEngine(svc.id, { ok: true, model: first.model });
        if (hits.length) return this.finish(base, { result: '被攔截', answered: false, answer: prompt.phrases.unanswerable, materials, used, composer, check });
      } catch (err) {
        this.logger.warn?.(`[qa] ${tr('模型組織答案失敗，改用規則模板：{error}', { error: err.message })}`);
        composer = { type: 'template', reason: 'model_error', fallback: true, error: err.message.slice(0, 200), model: prompt.model || this.llm.model };
        this.noteEngine(svc.id, { ok: false, model: composer.model, error: err.message.slice(0, 300) });
        out = null;
      }
    }
    if (!out) {
      const t = templateAnswer(materials, prompt.phrases, { realtime, allowL1: svc.scope.subjects.allowL1, lang });
      // 規則模板只能照抄資料：資料不是所選的語言時（英文提問、中文資料）不照抄，告訴對方答不了，後台寫明原因
      if (!languageOk(t.answer, lang, { strict: false })) return this.finish(base, { result: '答不了', answered: false, answer: prompt.phrases.unanswerable, materials, used, composer: { ...composer, language: true } });
      out = { answered: true, answer: t.answer, sources: t.sources, realtime };
      const hits = checkAnswer(st, svc, out.answer);
      if (hits.length) return this.finish(base, { result: '被攔截', answered: false, answer: prompt.phrases.unanswerable, materials, used, composer, check: { passed: false, hits, retried: false } });
    }
    const answered = out.answered !== false;
    const isRealtime = out.realtime === true || realtime;
    let answer = String(out.answer || '').trim().slice(0, 2000);
    // 答不了和問實時數據時說的話：模型寫錯語言就用固定的說法
    if (!answered && (!answer || !languageOk(answer, lang) || checkAnswer(st, svc, answer).length)) answer = isRealtime ? prompt.phrases.realtime : prompt.phrases.unanswerable;
    const srcN = (Array.isArray(out.sources) ? out.sources : []).map(Number).filter(n => n >= 1 && n <= materials.length);
    const usedRefs = answered ? (srcN.length || isRealtime ? srcN : materials.slice(0, 2).map(m => m.n)).map(n => used[n - 1]) : [];
    const result = !answered ? (isRealtime ? '問實時數據' : '答不了') : isRealtime ? '問實時數據' : '已回答';
    const names = await named;
    const nameOf = new Map(labels.map((l, i) => [l, names[i]]).filter(([, v]) => v && !checkAnswer(st, svc, v).length));
    return this.finish(base, { result, answered, answer, materials, used, usedRefs, nameOf, composer, check });
  }

  /**
   * 「全庫」服務怎麼回答：把目錄給模型，它挑編號，讀出全文再給它，不夠就再挑（最多三輪），最後回答。
   * 答案裡的 SQL 和代碼由系統換成原文；編號、表名在讀過的內容裡找不到時讓模型改一次，還有就在答案後面寫明。
   */
  async askLibrary(base, turns) {
    const { svc, question, rewritten, lang, prompt, usages } = base;
    const st = this.store;
    const text = promptDefaults(lang, true);
    const inLang = v => (isZh(lang) ? toScript(v, lang) : v);
    const read = [];
    const codes = [];
    const maxTokens = Math.max(4000, 900 + Number(svc.answer.length) * 4);
    const fail = error => {
      this.logger.warn?.(`[qa] ${tr('「全庫」回答失敗：{error}', { error })}`);
      this.noteEngine(svc.id, { ok: false, model: prompt.model || this.llm.model, error: error.slice(0, 300) });
      return this.finish(base, { result: '答不了', answered: false, answer: text.failed(error), materials: [], used: read.map(x => x.ref), composer: { type: 'rule', reason: 'model_error', fallback: true, error: error.slice(0, 200), model: prompt.model || this.llm.model } });
    };
    if (!this.llm?.enabled) return fail(tr('還沒有填模型的 API Key：請管理員到 設定 › 自然語言 填寫'));
    const dir = directory(st);
    const history = turns.map(t => ({ q: t.q, a: t.a, ...(t.used?.length ? { used: t.used } : {}) }));
    let out;
    let model;
    let check = { passed: true, hits: [], retried: false };
    let missing = [];
    try {
      let size = 0;
      let left = READ_ROUNDS;
      let messages;
      for (;;) {
        messages = [{ role: 'system', content: `${prompt.system}\n\n${dir}` }, { role: 'user', content: JSON.stringify({ question, ...(rewritten ? { rewritten } : {}), history, materials: read.map(x => x.material), left }) }];
        const r = await this.callJson(prompt, messages, { maxTokens, usages, asText: true, timeoutMs: READ_TIMEOUT, valid: j => typeof j?.answer === 'string' || (left > 0 && Array.isArray(j?.read)) });
        model = r.model;
        const had = new Set(read.map(x => x.ref.id));
        const want = left > 0 ? itemIds(r.json.read || []).filter(id => !had.has(id)).slice(0, READ_PER_ROUND) : [];
        if (!want.length && typeof r.json.answer === 'string') { out = r.json; break; }
        for (const id of want) {
          for (const x of await readItem(st, id, { question: rewritten || question, codes })) {
            const room = Math.max(0, READ_CHARS - size);
            const full = x.material.text;
            if (full.length > room) x.material.text = `${full.slice(0, room)}\n（內容太多，後面 ${full.length - room} 字沒有放進來）`;
            size += x.material.text.length;
            read.push(x);
          }
        }
        // 沒有挑到新的資料，就不再給挑的機會，直接要求回答
        left = want.length ? left - 1 : 0;
      }
      const known = [dir, JSON.stringify(history), question, rewritten || '', ...read.map(x => `${x.material.name}\n${x.material.text}`)].join('\n');
      const tidy = j => { const a = markCode(hideSecrets(j.answer), codes, text.notOriginal); missing = unknownNames(a, known); return { ...j, answer: a }; };
      out = tidy(out);
      if (missing.length) {
        const again = await this.llm.chatJson({ model: prompt.model || undefined, messages: [...messages, { role: 'assistant', content: JSON.stringify({ answer: out.answer }) }, { role: 'user', content: text.unknownRetry(missing.join(text.sep)) }], maxTokens, think: false, timeoutMs: READ_TIMEOUT });
        usages.push(again.usage);
        if (typeof again.json?.answer === 'string') out = tidy({ ...out, ...again.json });
        check = { passed: !missing.length, hits: ['unknown'], retried: true };
      }
    } catch (err) {
      return fail(err.message);
    }
    this.noteEngine(svc.id, { ok: true, model });
    const answered = out.answered !== false;
    const body = inLang(out.answer.trim().slice(0, 8000)) || prompt.phrases.unanswerable;
    const answer = [placeCode(body, codes, inLang), ...(missing.length ? [text.unknownNote(missing.join(text.sep))] : [])].join('\n\n');
    // 參考資料：模型說用到的；沒寫或寫錯時，就是這次讀過的全部
    const ids = new Set(read.map(x => x.material.id));
    const cited = new Set((Array.isArray(out.sources) ? out.sources : []).flatMap(x => (ids.has(x) ? [x] : itemIds(x))));
    const mine = read.filter(x => cited.has(x.material.id));
    const usedRefs = answered ? (mine.length ? mine : read).map(x => x.ref) : [];
    const result = out.realtime === true ? '問實時數據' : answered ? '已回答' : '答不了';
    return this.finish(base, {
      result, answered, answer, materials: read.map(x => ({ ...x.material, text: x.material.text.slice(0, 500) })), used: read.map(x => x.ref), usedRefs,
      nameOf: new Map(usedRefs.map(u => [u.label, inLang(u.label)])), memo: withoutCode(answer).slice(0, 4000), composer: { type: 'openrouter', model }, check
    });
  }

  /** ⑧ 返回答案、寫記錄、記缺口、更新會話。 */
  async finish(base, res) {
    const { trial, svc, question, rewritten, lang, prompt, started, sess, ipHash, realtime } = base;
    const st = this.store;
    const usedRefs = res.usedRefs || [];
    // 名稱沒有所選語言的寫法時不列（不夾帶別的語言）
    const nameOf = res.nameOf || new Map();
    const sources = svc.answer.citations === 'names' ? [...new Set(usedRefs.map(u => { const n = nameOf.get(u.label); return n ? `${u.kind === 'doc' && isZh(lang) ? `《${n}》` : n}${statusNote(u.status, lang)}` : null; }).filter(Boolean))].slice(0, svc.scope.all ? 8 : 3) : [];
    const composer = { ...(res.composer || { type: 'rule' }), usage: usageSum(base.usages) };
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
      used: usedRefs, resolution: { subjects: base.resolution.canonical, ambiguous: base.resolution.ambiguous.map(a => ({ term: a.term, candidates: a.candidates })), ...(base.resolution.byModel ? { byModel: base.resolution.byModel } : {}) },
      check: res.check || null, composer, promptVersion: prompt.version, ms: Date.now() - started, ipHash: ipHash || null, feedback: null, gapId: null
    };
    if (!trial) {
      // 資料有、只是沒有模型翻譯的，或模型調用失敗的，不算知識缺口
      if (res.result === '答不了' && svc.answer.recordGaps && meaningful(question) && !composer.language && !(svc.scope.all && composer.error)) {
        const g = st.recordGap({ question, subjectIds: base.resolution.canonical, principal: PUBLIC_PRINCIPAL, reason: '對外問答答不了', source: '對外', serviceId: svc.id });
        if (g) record.gapId = g.id;
      }
      await this.records.append(record);
      pub.recordId = record.id;
    }
    if (sess && res.result !== '多義' && svc.answer.followUps) {
      sess.turns.push({ q: rewritten || question, a: res.memo ?? String(res.answer || '').slice(0, 300), ...(svc.scope.all ? { used: usedRefs.map(u => u.id) } : {}) });
      sess.turns = sess.turns.slice(-svc.answer.followUps);
    }
    const internal = {
      rewritten, result: res.result, answered: !!res.answered, realtime: record.realtime,
      resolution: record.resolution,
      names: Object.fromEntries([...record.resolution.subjects, ...record.resolution.ambiguous.flatMap(a => a.candidates)].map(id => [id, st.subjects.get(id)?.name || id])),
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
