// 消費型問答：按「智能體使用規約」處理一個問題，返回結構化知識 + 自然語言答案。
// 1 解析術語（別名 → 規範主體，多義先消歧） 2 取值規劃與取值（docs/design/fetch-actions.md §7） 3 按層級作答
// 4 引用 ID 與層級 5 未收錄就說未收錄並記為知識缺口 6 接收反饋（見 feedback API）
import { LEVEL_INFO, LEVEL_RANK } from '../store/model.js';
import { RuleError } from '../store/validity.js';
import { tr, currentLocale } from '../i18n/index.js';
import { tokenize, snippet, plainDocText } from './doc-search.js';
import { callerDefs, resultSpec, needsObject, shortTime, shownInputs, inputErrorText } from './fetch.js';
import { hasContract, isNative, inputText, sealValue } from '../store/input-contract.js';
import { withoutPrivate } from '../store/fetch-spec.js';
import { newAskId } from './asks.js';
import { valueView, isBlock, fenced } from '../../web/assets/value-view.js';

export const DYNAMIC_RE = /多少|幾個|几个|幾件|几件|還有|还有|剩餘|剩余|當前|当前|目前|現在|现在|實時|实时|此刻|狀態|状态|在途|餘量|余量|how many|current|status/i;
// 較弱的動態信號：只有候選的取值 Action 有分數（找到參數、關鍵詞）時才取值（設計 fetch-actions.md §7.3）
const WEAK_DYNAMIC_RE = /到哪|進度|进度|有沒有|有没有|哪些|有哪幾|有哪几|是否存在|which|whether/i;
const HISTORY_RE = /以前|之前|過去|过去|曾經|曾经|原來|原来|舊|旧|改成|變更|变更|歷史|历史|是不是不|previous|used to/i;
const DEFINITION_RE = /是什麼|是什么|什麼是|什么是|指什麼|指什么|怎麼算|怎么算|如何計算|如何计算|怎麼計算|怎么计算|定義|定义|口徑|口径|含義|含义|意思|what is|how .*calculat/i;
const STOP_PHRASES = ['是什麼', '是什么', '什麼是', '什么是', '指什麼', '指什么', '怎麼算', '怎么算', '如何計算', '如何计算', '怎麼', '怎么', '什麼', '什么', '為什麼', '为什么', '多少', '多久', '會不會', '会不会', '能不能', '可不可以', '可以', '是不是', '有沒有', '有没有', '請問', '请问', '一下', '嗎', '吗', '呢', '吧', '啊'];
const STOP_CHARS = new Set([...'的了是在有和與与及或也都就還还會会能要把被從从到對对為为於于個个這这那哪些麼么樣样何請请問问一下幾几啥誰谁裡里時候嗎吗呢吧啊會出現']);

const LEVEL_LABEL = { L0: 'L0 可靠', L1: 'L1 參考，未經驗證', L2: 'L2 探索，僅供拓展思路，不作結論', E1: 'E1 已失效' };
// 答案用的語言名稱（模型無法從問題判斷語言時使用請求語言）。
const ANSWER_LANGUAGE = { 'zh-TW': '繁體中文', 'zh-CN': '簡體中文', en: '英文（English）' };
const named = (name, id) => (id ? tr('{name}（{id}）', { name, id }) : name);
/** 平鋪的參數（不是按 Action ID 分的那些）。 */
const flatInputs = inputs => Object.fromEntries(Object.entries(inputs || {}).filter(([k, v]) => !/^ACT-\d+$/.test(k) && (typeof v !== 'object' || v === null || Array.isArray(v))));
/** 問題裡出現了客體的名稱或定位（定位的最後一段，例如表名，也算）。 */
const objectInQuestion = (o, q) => q.includes(String(o.name || '').toLowerCase()) || (o.locator && (q.includes(o.locator.toLowerCase()) || (String(o.locator).split(/[./]/).pop().length >= 3 && q.includes(String(o.locator).split(/[./]/).pop().toLowerCase()))));

function residualOf(question, terms) {
  let r = String(question || '');
  for (const t of [...terms].sort((a, b) => b.length - a.length)) if (t) r = r.split(t).join(' ');
  for (const p of STOP_PHRASES) r = r.split(p).join(' ');
  r = r.replace(/SKU-\d+/gi, ' ');
  return r;
}

function tokensOf(text) {
  const t = String(text || '').toLowerCase();
  const chars = new Set([...t.replace(/[^\p{Script=Han}]/gu, '')].filter(c => !STOP_CHARS.has(c)));
  const bigrams = new Set();
  for (const seg of t.split(/[^\p{Script=Han}]+/u)) for (let i = 0; i + 1 < seg.length; i++) bigrams.add(seg.slice(i, i + 2));
  const words = new Set((t.match(/[a-z][a-z0-9_.]{1,}/g) || []));
  return { chars, bigrams, words };
}

function overlapScore(q, text) {
  const lower = String(text || '').toLowerCase();
  let score = 0;
  for (const b of q.bigrams) if (lower.includes(b)) score += 2;
  for (const c of q.chars) if (lower.includes(c)) score += 1;
  for (const w of q.words) if (lower.includes(w)) score += 2;
  return score;
}

export class AskService {
  constructor({ store, actions, llm, logger = console, fetcher = null, executions = null, asks = null, settings = null }) {
    this.store = store;
    this.actions = actions;
    this.llm = llm;
    this.logger = logger;
    this.fetcher = fetcher;
    this.executions = executions;
    this.asks = asks;
    this.settings = settings;
  }

  /** 沒有精確命中時：名稱前綴模糊匹配（例如「可售」→「可售庫存」）。 */
  fuzzyResolve(question, spans = []) {
    const q = String(question || '');
    const scored = [];
    const free = (start, end) => !spans.some(([s, e]) => start < e && end > s);
    for (const s of this.store.subjects.values()) {
      const name = s.name;
      if (!name || name.length < 3) continue;
      outer: for (let len = name.length - 1; len >= Math.max(2, Math.ceil(name.length / 2)); len--) {
        const prefix = name.slice(0, len);
        let from = 0;
        let idx;
        while ((idx = q.indexOf(prefix, from)) !== -1) {
          if (free(idx, idx + len)) { scored.push({ s, len }); break outer; }
          from = idx + 1;
        }
      }
    }
    if (!scored.length) return null;
    scored.sort((a, b) => b.len - a.len);
    const best = scored.filter(x => x.len === scored[0].len);
    const ids = [];
    const ambiguous = [];
    const resolveOne = s => (s.type === '別名' ? this.store.aliasTargets(s) : [s.id]);
    const all = [...new Set(best.flatMap(x => resolveOne(x.s)))];
    if (all.length === 1) ids.push(all[0]);
    else if (all.length > 1) ambiguous.push({ term: best[0].s.name.slice(0, best[0].len), aliasId: null, candidates: all.map(id => this.store.subjectSummary(this.store.subjects.get(id))) });
    return { canonical: ids, ambiguous, fuzzy: best.map(x => ({ term: x.s.name.slice(0, x.len), id: x.s.id })) };
  }

  async llmPickSubjects(question) {
    if (!this.llm?.enabled) return [];
    const catalog = [...this.store.subjects.values()].slice(0, 400).map(s => `${s.id}\t${s.name}\t${s.type}`).join('\n');
    try {
      const { json } = await this.llm.chatJson({
        messages: [
          { role: 'system', content: '你負責把問題中的術語對應到知識庫主體目錄。只能從目錄中選擇；沒有對應就返回空陣列。輸出 JSON：{"subjectIds": ["S-..."]}' },
          { role: 'user', content: `目錄（ID\t名稱\t類型）：\n${catalog}\n\n問題：${question}` }
        ],
        maxTokens: 200
      });
      const ids = Array.isArray(json?.subjectIds) ? json.subjectIds.filter(id => this.store.subjects.has(id)) : [];
      const out = new Set();
      for (const id of ids) {
        const s = this.store.subjects.get(id);
        if (s.type === '別名') this.store.aliasTargets(s).forEach(x => out.add(x));
        else out.add(id);
      }
      return [...out];
    } catch (err) {
      this.logger.warn?.(`[ask] ${tr('LLM 術語解析失敗：{error}', { error: err.message })}`);
      return [];
    }
  }

  // ------------------------------------------------------------ 取值規劃（docs/design/fetch-actions.md §7.2–7.4）
  /**
   * 調用者給的參數：按 Action 分（{ "ACT-0004": { … } }），或平鋪（對所有候選生效）。
   * 用了入參契約的 Action 不接受沒宣告的名稱，所以平鋪的只取它宣告過的（對象也算）；按 Action 分的照樣全部交給它檢查。
   */
  givenFor(action, inputs) {
    if (!inputs || typeof inputs !== 'object') return {};
    if (hasContract(action.inputs)) {
      const own = Object.hasOwn(inputs, action.id) && inputs[action.id] && typeof inputs[action.id] === 'object' ? inputs[action.id] : {};
      return { ...Object.fromEntries(['_object', ...callerDefs(action).map(d => d.name)].filter(k => Object.hasOwn(inputs, k)).map(k => [k, inputs[k]])), ...own };
    }
    if (inputs[action.id] && typeof inputs[action.id] === 'object') return { ...flatInputs(inputs), ...inputs[action.id] };
    return flatInputs(inputs);
  }

  /** 規則打分：每找到一個必填入參 +3（格式命中、客體、附件）；每個關鍵詞 +2；和示例問題每重合 3 個雙字詞 +1。 */
  scoreCandidate(c, question) {
    const reasons = [];
    let score = 0;
    const shown = shownInputs(c.action, c.prep.inputs);
    const q = question.toLowerCase();
    for (const d of callerDefs(c.action)) {
      const src = c.prep.sources[d.name];
      if (!d.required || !src || src.source === 'default') continue;
      score += 3;
      reasons.push({ type: c.format?.input === d.name ? 'format' : 'input', name: d.name, label: d.label || d.name, source: src.source, via: src.via || null, value: shown[d.name] });
    }
    if (needsObject(c.action) && c.prep.object && objectInQuestion(c.prep.object, q)) {
      score += 3;
      reasons.push({ type: 'object', id: c.prep.object.id, name: c.prep.object.name });
    }
    const kws = (c.action.answers?.keywords || []).filter(k => q.includes(String(k).toLowerCase()));
    if (kws.length) { score += kws.length * 2; reasons.push({ type: 'keyword', words: kws }); }
    const qs = c.action.answers?.questions || [];
    if (qs.length) {
      const mine = tokensOf(question).bigrams;
      const theirs = tokensOf(qs.join(' ')).bigrams;
      const n = [...mine].filter(b => theirs.has(b)).length;
      if (n >= 3) { score += Math.floor(n / 3); reasons.push({ type: 'question', overlap: n }); }
    }
    return { score, reasons };
  }

  /** 模型挑選：把候選目錄交給模型，返回 [{actionId, inputs, reason}]；參數照樣要過檢查（只認問題裡出現的或可選值裡的）。 */
  async llmPlan(question, candidates, model) {
    const catalog = [];
    for (const c of candidates) {
      const inputs = [];
      for (const d of callerDefs(c.action)) {
        if (isNative(d)) continue; // 對象、陣列和長文字只由調用者給，不讓模型拼
        const { options } = d.enum || d.from ? await this.fetcher.optionsFor(d) : { options: [] };
        inputs.push({ name: d.name, label: d.label || d.name, type: d.type, required: !!d.required, pattern: d.pattern || null, example: d.example || null, options: options.slice(0, 20).map(o => (o.label && o.label !== String(o.value) ? `${o.value}（${o.label}）` : String(o.value))) });
      }
      const spec = resultSpec(c.action);
      catalog.push({ actionId: c.action.id, name: c.action.name, description: c.action.description || null, answers: c.action.answers?.questions || [], keywords: c.action.answers?.keywords || [], inputs, fields: (spec.fields || []).filter(f => !f.private).map(f => f.label || f.name), object: c.prep.object ? `${c.prep.object.name}${c.prep.object.locator ? ` ${c.prep.object.locator}` : ''}` : null });
    }
    const { json } = await this.llm.chatJson({
      model,
      messages: [
        { role: 'system', content: '你負責決定回答問題需要調用哪些取值 Action（實時讀取動態數據）。只能從 catalog 中選；問題不需要實時數據（例如只問定義、口徑、規則）就返回空陣列。參數只能用問題中明確出現的信息，或 options 裡的值；不確定就留空。最多選 3 個。輸出 JSON：{"calls": [{"actionId": "ACT-...", "inputs": {"參數名": "值"}, "reason": "為什麼"}]}' },
        { role: 'user', content: JSON.stringify({ question, catalog }) }
      ],
      maxTokens: 400
    });
    if (!json || !Array.isArray(json.calls)) throw new Error(tr('模型未返回有效 JSON'));
    return json.calls.slice(0, 3);
  }

  /** 模型給的參數：只接受在問題裡出現的值，或可選值（值或名稱）。 */
  async acceptLlmInputs(action, question, raw) {
    const out = {};
    const q = question.toLowerCase();
    for (const d of callerDefs(action)) {
      const v = raw?.[d.name];
      if (isNative(d) || v === undefined || v === null || v === '') continue;
      const s = String(v).trim();
      if (q.includes(s.toLowerCase())) { out[d.name] = s; continue; }
      if (d.enum || d.from) {
        const { options } = await this.fetcher.optionsFor(d);
        const hit = options.find(o => String(o.value) === s || o.label === s);
        if (hit && (q.includes(String(hit.value).toLowerCase()) || (hit.label && q.includes(hit.label.toLowerCase())))) out[d.name] = hit.value;
      }
    }
    return out;
  }

  /**
   * 取值規劃：候選（命中主體的取值 Action + 格式命中）→ 挑選（模型，或規則打分）→ 參數。
   * 返回 { picks: [{ action, prep, score, reasons }], candidates: [...給人看的規劃], method, gate, available }。
   */
  async planFetch({ question, cards, formatHits, intents, given, principal, compose, model }) {
    if (!this.fetcher) return { picks: [], candidates: [], method: null, gate: false, available: 0, denied: false };
    const list = [];
    let denied = false; // 有對應的取值 Action，但調用者沒有權限：不列入候選，答案要如實說明
    const add = (action, objectId, extra = {}) => {
      if (action.kind !== '取值' || action.enabled === false) return;
      if (!this.fetcher.access.decide(action, principal, { objectId }).ok) { denied = true; return; }
      const prev = list.find(x => x.action.id === action.id && (x.objectId === objectId || !objectId || !x.objectId));
      if (prev) { Object.assign(prev, extra, { objectId: prev.objectId || objectId }); return; }
      list.push({ action, objectId, ...extra });
    };
    for (const card of cards) for (const c of this.store.fetchCandidatesFor(this.store.subjects.get(card.subject.id))) add(c.action, needsObject(c.action) ? c.objectId : null, { via: 'subject', subjectId: card.subject.id });
    for (const h of formatHits) add(h.action, null, { format: { input: h.input, value: h.value } });
    const available = list.length;
    const strong = intents.dynamic || formatHits.length > 0;
    if (!list.length || !(strong || intents.weakDynamic)) return { picks: [], candidates: [], method: null, gate: strong, available, denied };
    // 每個候選先解析參數（問題、客體、附件、預設值）
    const candidates = [];
    for (const c of list) {
      try {
        c.prep = await this.fetcher.prepare(c.action, { inputs: this.givenFor(c.action, given), objectId: c.objectId, question, principal });
      } catch (err) {
        this.logger.warn?.(`[ask] ${tr('取值 Action {id} 不能用：{error}', { id: c.action.id, error: err.message })}`);
        continue;
      }
      Object.assign(c, this.scoreCandidate(c, question));
      candidates.push(c);
    }
    candidates.sort((a, b) => b.score - a.score || a.action.id.localeCompare(b.action.id));
    let method = 'rule';
    let picks = null;
    if (compose !== 'template' && this.llm?.enabled && candidates.length) {
      try {
        const calls = await this.llmPlan(question, candidates, model);
        picks = [];
        for (const call of calls) {
          const c = candidates.find(x => x.action.id === call?.actionId);
          if (!c || picks.includes(c)) continue;
          const extra = await this.acceptLlmInputs(c.action, question, call.inputs);
          if (Object.keys(extra).length) c.prep = await this.fetcher.prepare(c.action, { inputs: { ...this.givenFor(c.action, given), ...extra }, objectId: c.objectId || c.prep.object?.id || null, question, principal });
          c.llmReason = typeof call.reason === 'string' ? call.reason.slice(0, 200) : null;
          picks.push(c);
        }
        method = 'llm';
      } catch (err) {
        this.logger.warn?.(`[ask] ${tr('模型挑選取值 Action 失敗，改用規則：{error}', { error: err.message })}`);
        picks = null;
      }
    }
    if (!picks) {
      const best = candidates[0];
      if (!strong && !(best && best.score > 0)) picks = [];
      else {
        picks = candidates.filter(c => c.score >= 4).slice(0, 3);
        if (!picks.length && best && (best.score > 0 || intents.dynamic || best.format)) picks = [best];
      }
    }
    // 每次問答最多 3 個取值，其中 RPA 最多 2 個
    const maxFetch = Math.max(1, Number(process.env.KNOWLEDGE_ASK_MAX_FETCH) || 3);
    const maxRpa = Math.max(0, Number(process.env.KNOWLEDGE_ASK_MAX_RPA) || 2);
    const limited = [];
    let rpa = 0;
    for (const c of picks) {
      if (limited.length >= maxFetch) break;
      const isRpa = this.fetcher.pipelineType(c.action) === 'rpa';
      if (isRpa && rpa >= maxRpa) continue;
      if (isRpa) rpa++;
      limited.push(c);
    }
    const summary = candidates.map(c => ({
      actionId: c.action.id, name: c.action.name, score: c.score, reasons: c.reasons, picked: limited.includes(c), llmReason: c.llmReason || null,
      objectId: c.prep.object?.id || null, objectName: c.prep.object?.name || null,
      inputs: shownInputs(c.action, c.prep.inputs), sources: c.prep.sources, missing: c.prep.missing.map(m => m.name), source: this.fetcher.pipelineType(c.action) === 'rpa' ? 'rpa' : 'http'
    }));
    return { picks: limited, candidates: summary, method, gate: strong, available, denied };
  }

  /**
   * 試問（編輯器，§8.2）：一個示例問題會不會選中這個 Action、抽出什麼參數。只規劃，不調用。
   * 只看這一個 Action（不和其他候選比較）；gate 是問題像不像動態問題。
   */
  async trialPlan(action, question, principal) {
    const q = String(question || '').trim();
    if (!q) throw new RuleError(tr('{field} 必填', { field: 'question' }), 400, 'invalid_input');
    const prep = await this.fetcher.prepare(action, { question: q, principal, dryRun: true });
    const format = callerDefs(action).find(d => d.required && d.pattern && prep.sources[d.name]?.source === 'question');
    const c = { action, prep, format: format ? { input: format.name } : null };
    const { score, reasons } = this.scoreCandidate(c, q);
    const dynamic = DYNAMIC_RE.test(q);
    const weak = WEAK_DYNAMIC_RE.test(q);
    const gate = dynamic || !!format || (weak && score > 0);
    return {
      picked: gate && (score > 0 || dynamic || !!format),
      gate, dynamic, score, reasons,
      inputs: shownInputs(action, prep.inputs), sources: prep.sources,
      missing: prep.missing.map(m => ({ name: m.name, label: m.label || m.name })),
      object: prep.object ? { id: prep.object.id, name: prep.object.name } : null
    };
  }

  /** 沒有權限取值時的說明：不說是哪個 Action，也不能讓人以為查無資料。 */
  deniedNote() {
    return tr('這是動態值。知識庫有對應的取值能力，但目前的身份沒有調用權限，所以沒有給出數值（不代表查無資料）；需要時請管理員授權。');
  }

  /**
   * 返回之前再核對一次：權限已收回、授權已暫停的，換成一條不帶數值的失敗結果。
   * 已經寫進答案的數值也要去掉，所以有被換掉的就要重新組織答案（見 ask、poll）。
   */
  withhold(realtime, principal) {
    let withheld = false;
    const list = realtime.map(v => {
      if (v.withheld || !v.executionId) return v;
      let exec = { actionId: v.actionId, target: { objectId: v.objectId } };
      try { exec = this.executions.get(v.executionId); } catch { /* 記錄已清理：只按角色判斷 */ }
      if (this.fetcher.canRead(exec, principal)) return v;
      withheld = true;
      return { actionId: v.actionId, name: v.name, inputs: v.inputs || {}, state: 'failed', stateName: tr('取值失敗'), terminal: true, withheld: true, error: tr('目前的身份已沒有調用這個取值 Action 的權限，結果不再返回'), reason: 'access_revoked' };
    });
    return { list, withheld };
  }

  /** 取值失敗或參數錯誤時的一條實時結果（不帶任何數值）。 */
  failedRealtime(c, err) {
    return { actionId: c.action.id, name: c.action.name, inputs: shownInputs(c.action, c.prep?.inputs), state: 'failed', stateName: tr('取值失敗'), terminal: true, error: err.message, reason: err.code || null };
  }
  /** 為作答挑選條目：按相關度與層級排序。 */
  selectItems(card, qTokens, intents) {
    const items = [];
    for (const a of card.assertions) items.push({ id: a.id, kind: 'assertion', type: a.type, level: a.level, text: a.content, structured: a.structured, replacedBy: a.replacedBy, invalidReason: a.invalidReason, score: overlapScore(qTokens, `${a.type} ${a.content} ${a.structured ? a.structured.key + ' ' + a.structured.value : ''}`) });
    for (const r of [...card.relations.outgoing, ...card.relations.incoming]) {
      const text = `${r.from?.name} –${r.type}→ ${r.to?.name}`;
      items.push({ id: r.id, kind: 'relation', type: r.type, level: r.level, text, score: overlapScore(qTokens, `${r.type} ${r.from?.name} ${r.to?.name}`) });
    }
    for (const b of card.bindings) items.push({ id: b.id, kind: 'binding', type: b.object?.category, level: b.level, text: tr('客體：{name}', { name: named(b.object?.name, b.object?.locator) }), score: overlapScore(qTokens, `${b.object?.name} ${b.object?.locator || ''} ${b.object?.kind || ''}`) });
    const hasResidual = qTokens.chars.size + qTokens.bigrams.size + qTokens.words.size > 0;
    let selected;
    if (!hasResidual || (intents.definition && !intents.history)) {
      selected = items.filter(i => i.kind === 'assertion' && i.type === '定義' && i.level !== 'E1');
      if (hasResidual) selected = [...selected, ...items.filter(i => i.score > 0 && i.level !== 'E1' && !selected.includes(i))];
    } else {
      selected = items.filter(i => i.score > 0 && (i.level !== 'E1' || intents.history));
    }
    if (intents.history) {
      for (const e of items.filter(i => i.level === 'E1' && i.kind === 'assertion' && (i.score > 0 || !hasResidual))) if (!selected.includes(e)) selected.push(e);
    }
    const best = Math.max(0, ...items.map(i => i.score));
    selected.sort((a, b) => b.score - a.score || LEVEL_RANK[b.level] - LEVEL_RANK[a.level]);
    return { selected: selected.slice(0, 8), best, hasResidual };
  }

  /**
   * 問答引用文檔（設計 §9.4）：在結構化知識之外，取相關文檔的章節作補充原文。只取已發布、非生成的文檔；
   * 章節要真正講到問題中的詞，關聯了命中主體（或以文檔為依據）的文檔加權；每篇最多一節，最多 limit 篇。
   */
  documentSupplements(question, canonical = [], limit = 3) {
    const lib = this.store.docs;
    if (!lib) return [];
    let q = String(question || '');
    for (const p of STOP_PHRASES) q = q.split(p).join(' ');
    const terms = [...new Set(tokenize(q).key)];
    if (!terms.length) return [];
    // 問題中主體名稱以外的詞：有的話，章節必須講到其中之一（只講到主體名的章節，結構化知識已經回答了）
    const names = canonical.flatMap(id => [this.store.subjects.get(id)?.name, ...this.store.aliasesOf(id).map(a => a.name)]).filter(Boolean).map(n => n.toLowerCase());
    const other = terms.filter(tk => !names.some(n => n.includes(tk)));
    const bound = new Set();
    for (const id of canonical) for (const b of this.store.subjects.get(id)?.bindings || []) if (b.validity.level !== 'E1') bound.add(b.objectId);
    const best = new Map();
    for (const { doc, side } of lib.visibleEntries(null, { drafts: false, obsolete: false })) {
      const m = doc.pub?.meta;
      if (side !== 'pub' || m?.status !== '已發布' || m.generated) continue;
      const idx = lib.search.index(doc, 'pub');
      const linked = canonical.some(id => idx.subjects.has(id)) || !!(m.objectId && bound.has(m.objectId));
      for (const sec of idx.sections) {
        if (!sec.text) continue;
        const hit = tk => (sec.head.has(tk) ? 3 : 0) + (sec.body.has(tk) ? 1 : 0);
        const sc = terms.reduce((n, tk) => n + hit(tk), 0);
        const otherHits = other.filter(tk => hit(tk) > 0).length;
        if (sc < 2 || (other.length && !otherHits) || (!linked && sc < 3)) continue;
        const score = sc + otherHits * 2 + (linked ? 4 : 0);
        const prev = best.get(doc.id);
        if (!prev || prev.score < score) best.set(doc.id, { doc, sec, score, linked });
      }
    }
    return [...best.values()].sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id)).slice(0, limit).map(({ doc, sec, score, linked }) => {
      const m = doc.pub.meta;
      const text = sec.text.length > 600 ? `${sec.text.slice(0, 600)}…` : sec.text;
      return {
        docId: doc.id, title: m.title, version: m.version ?? null, anchor: sec.anchor, heading: sec.heading, path: sec.path,
        snippet: snippet(plainDocText(this.store, sec.text), other.length ? other : terms, 60), text, linked, score,
        cite: `〔${doc.id}${sec.anchor ? `§${sec.heading}` : ''}·v${m.version}〕`
      };
    });
  }

  /** 模板答案後面附上文檔原文（與知識的引用分開，沒有層級）。 */
  documentLines(documents) {
    if (!documents.length) return '';
    return `\n\n${tr('文檔原文（補充，不屬於結構化知識，沒有層級）：')}\n${documents.map(d => tr('· 《{title}》{section}：{snippet}{cite}', { title: d.title, section: d.anchor ? `§${d.heading}` : '', snippet: d.snippet, cite: d.cite })).join('\n')}`;
  }

  /** 實時取值的幾行（規則模板）：value 一句；record 一句加欄位；table 摘要加最多 10 行的表格；失敗只寫原因，不給數值。 */
  realtimeLines(realtime) {
    const lines = [];
    const citations = [];
    const text = (rt, f, row) => {
      const raw = row?.[f.name];
      const shownRaw = raw === null || raw === undefined || raw === '' ? '—' : typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
      const d = (Array.isArray(rt.display) ? null : rt.display)?.[f.name];
      return `${d && d !== shownRaw ? `${d}（${shownRaw}）` : shownRaw}${f.unit && shownRaw !== '—' ? f.unit : ''}`;
    };
    // 建表語句、JSON 這類長文字放進代碼塊，不接在句子後面
    const blockOf = value => (isBlock(valueView(value)) ? fenced(value) : null);
    for (const item of realtime) {
      const rt = this.withoutLongPrivate(item);
      const inputs = Object.entries(rt.inputs || {}).map(([k, v]) => `${k}=${inputText(v)}`).join(tr('，'));
      const args = inputs ? tr('（{inputs}）', { inputs }) : '';
      if (rt.error) {
        lines.push(tr('實時取值失敗：{name}{args}：{error}。沒有給出數值。', { name: rt.name, args, error: rt.error }));
        continue;
      }
      if (!rt.terminal) continue;
      citations.push({ id: rt.actionId, kind: 'action', level: null, content: rt.name, realtime: true, cite: rt.cite });
      const cite = rt.cite || '';
      if (rt.empty) lines.push(tr('實時取值：{name}{args}查無資料{cite}。', { name: rt.name, args, cite }));
      else if (rt.shape === 'table') {
        const fields = rt.fields || [];
        lines.push(tr('實時取值：{name}{args}共 {n} 行{cite}：', { name: rt.name, args, n: rt.rowCount, cite }));
        const shown = (rt.rows || []).slice(0, 10);
        lines.push(`| ${fields.map(f => f.label || f.name).join(' | ')} |`, `| ${fields.map(() => '---').join(' | ')} |`);
        shown.forEach((row, i) => lines.push(`| ${fields.map(f => text({ display: rt.display?.[i] }, f, row).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|')).join(' | ')} |`));
        if (rt.rowCount > shown.length) lines.push(tr('另有 {n} 行。', { n: rt.rowCount - shown.length }));
      } else if (rt.shape === 'record' && (rt.fields || []).length > 1) {
        const pf = rt.primary ? rt.fields.find(f => f.name === rt.primary.field) : null;
        const main = pf && blockOf(rt.record?.[pf.name]);
        if (main) lines.push(tr('實時取值：{name}{args}的{label}{cite}：', { name: rt.name, args, label: pf.label || pf.name, cite }), main);
        else lines.push(pf ? tr('實時取值：{name}{args}：{label}是 {value}{cite}。', { name: rt.name, args, label: pf.label || pf.name, value: text(rt, pf, rt.record), cite }) : tr('實時取值：{name}{args}{cite}：', { name: rt.name, args, cite }));
        for (const f of rt.fields) {
          if (f === pf) continue;
          const block = blockOf(rt.record?.[f.name]);
          lines.push(tr('· {label}：{value}', { label: f.label || f.name, value: block ? `\n${block}` : text(rt, f, rt.record) }));
        }
      } else {
        const f = (rt.fields || [])[0] || { name: 'value', unit: rt.unit };
        const value = rt.record ? text(rt, f, rt.record) : `${rt.value}${rt.unit || ''}`;
        const block = blockOf(rt.record ? rt.record[f.name] : rt.value);
        if (block) lines.push(tr('實時取值：{name}{args}的{label}{cite}：', { name: rt.name, args, label: rt.label || f.label || rt.name, cite }), block);
        else lines.push(tr('實時取值：{label}{args}＝ {value}{cite}。', { label: rt.label || f.label || rt.name, args, value, cite }));
      }
      const when = rt.cached ? tr('{sec} 秒內的取值結果，取於 {at}', { sec: rt.cacheSec || 60, at: shortTime(rt.fetchedAt) }) : tr('於 {at} 讀取', { at: shortTime(rt.fetchedAt) });
      const run = rt.source?.runId ? tr('（RPA 運行 {run}）', { run: rt.source.runId }) : '';
      lines.push(tr('來源：取值 Action {id}「{name}」，經管道「{pipeline}」{run}{when}；動態值不使用任何存儲值。', { id: rt.actionId, name: rt.name, pipeline: rt.source?.pipeline || rt.pipeline?.name || '', run, when }));
    }
    return { lines, citations };
  }

  templateAnswer({ cards, realtime, intents, qTokens }) {
    const { lines, citations } = this.realtimeLines(realtime);
    let covered = lines.length > 0;
    const okRealtime = realtime.some(r => !r.error && r.terminal);
    for (const card of cards) {
      const s = card.subject;
      const { selected, hasResidual } = this.selectItems(card, qTokens, intents);
      const useDefinitionField = !selected.some(i => i.kind === 'assertion' && i.type === '定義') && s.definition && (intents.definition || !hasResidual) && !okRealtime;
      if (!selected.length && !useDefinitionField) continue;
      covered = true;
      lines.push(`${lines.length ? '\n' : ''}${tr('根據知識庫中的「{name}」（{id}，{type}，綜合層級 {level}）：', { name: s.name, id: s.id, type: tr(s.type), level: s.level })}`);
      if (useDefinitionField) {
        const note = s.level === 'L0' ? tr('{level} 可靠', { level: 'L0' }) : s.level === 'L1' ? tr('{level} 參考，未經驗證', { level: s.level }) : tr('{level} 探索，僅供拓展思路，不作結論', { level: s.level });
        lines.push(tr('· 主體登記的定義：{definition}〔{id}·{note}；尚無定義類斷言〕', { definition: s.definition, id: s.id, note }));
        citations.push({ id: s.id, kind: 'subject', level: s.level, content: s.definition, subjectId: s.id });
      }
      for (const it of selected) {
        citations.push({ id: it.id, kind: it.kind, level: it.level, content: it.text, subjectId: s.id });
        if (it.level === 'E1') {
          const rep = it.replacedBy ? card.assertions.find(a => a.id === it.replacedBy) : null;
          lines.push(tr('· 已失效（不得作為依據）：{text}〔{id}·E1〕', { text: it.text, id: it.id }) + (it.invalidReason ? tr('；失效原因：{reason}', { reason: it.invalidReason }) : '') + (rep ? tr('；現行替代者：{content}〔{id}·{level}〕', { content: rep.content, id: rep.id, level: rep.level }) : ''));
          if (rep && !citations.some(c => c.id === rep.id)) citations.push({ id: rep.id, kind: 'assertion', level: rep.level, content: rep.content, subjectId: s.id });
        } else if (it.level === 'L0') lines.push(tr('· {text}〔{id}·L0 可靠〕', { text: it.text, id: it.id }));
        else if (it.level === 'L1') lines.push(tr('· {text}〔{id}·L1 參考，未經驗證〕', { text: it.text, id: it.id }));
        else lines.push(tr('· （探索性知識，僅供拓展思路，不作結論）{text}〔{id}·L2〕', { text: it.text, id: it.id }));
      }
    }
    return { covered, answer: lines.join('\n'), citations };
  }

  /** 用了入參契約的 Action（例如分頁）返回的游標：設為「不交給模型」的長欄位，答案文字裡只寫摘要；realtime 裡的結果不變，調用者照樣能拿去續傳。 */
  withoutLongPrivate(rt) {
    const long = new Set((rt.fields || []).filter(f => f.private).map(f => f.name));
    if (!long.size || !hasContract(this.store.actions.get(rt.actionId)?.inputs)) return rt;
    const brief = row => (row ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k, long.has(k) && isBlock(valueView(v)) ? inputText(sealValue(v)) : v])) : row);
    const record = brief(rt.record);
    return { ...rt, record, rows: rt.rows?.map(brief), value: rt.primary && long.has(rt.primary.field) && record ? record[rt.primary.field] : rt.value };
  }

  /** 交給模型的實時取值：去掉 private 欄位，表格最多 20 行。 */
  slimRealtime(realtime) {
    return realtime.filter(r => r.terminal || r.error).map(r => {
      if (r.error) return { actionId: r.actionId, name: r.name, inputs: r.inputs, error: r.error };
      const v = withoutPrivate(r);
      return { actionId: v.actionId, name: v.name, inputs: v.inputs, shape: v.shape, fields: v.fields, record: v.record, rows: v.rows ? v.rows.slice(0, 20) : undefined, display: Array.isArray(v.display) ? v.display.slice(0, 20) : v.display, primary: v.primary, value: v.value, unit: v.unit, label: v.label, rowCount: v.rowCount, truncated: v.truncated, empty: v.empty, fetchedAt: v.fetchedAt, observedAt: v.observedAt, cached: v.cached, source: { pipeline: v.source?.pipeline, runId: v.source?.runId || null }, cite: v.cite };
    });
  }

  async llmAnswer({ question, cards, realtime, resolution, model, documents = [] }) {
    const slim = cards.map(c => ({
      subject: { id: c.subject.id, name: c.subject.name, type: c.subject.type, definition: c.subject.definition, level: c.subject.level },
      aliases: c.aliases.map(a => a.name),
      assertions: c.assertions.map(a => ({ id: a.id, type: a.type, content: a.content, structured: a.structured, level: a.level, invalidReason: a.invalidReason || undefined, replacedBy: a.replacedBy || undefined })),
      relations: [...c.relations.outgoing, ...c.relations.incoming].map(r => ({ id: r.id, text: `${r.from?.name}（${r.from?.id}） –${r.type}→ ${r.to?.name}（${r.to?.id}）`, level: r.level })),
      bindings: c.bindings.map(b => ({ id: b.id, object: `${b.object?.category}/${b.object?.kind || ''}：${b.object?.name}${b.object?.locator ? ` ${b.object.locator}` : ''}`, level: b.level })),
      actions: c.actions.map(a => ({ id: a.id, name: a.name, kind: a.kind }))
    }));
    const system = [
      '你是「供應鏈技術知識體系」的知識組織器，為智能體和用戶組織自然語言答案。你只能依據用戶消息中 knowledge 與 realtime 的內容回答，嚴格遵守：',
      '1. 每個結論後標註依據，格式〔知識ID·層級〕，例如〔A-0001·L0〕。給不出依據的內容不要寫。',
      '2. L0 可直接作為依據；L1 可以使用但必須明確寫「未經驗證」；L2 只能作為思路參考，必須寫明「不作結論」；E1 已失效，不得作為依據，若問題涉及，說明已失效並給出替代者。',
      '3. 庫存數量、訂單狀態等動態值只能使用 realtime 中的實時取值結果，並說明是實時取值；沒有 realtime 時不得給出任何數值。',
      '4. knowledge 中沒有能回答問題的內容時：covered=false，answer 寫「知識庫未收錄：…」並簡述缺什麼；絕不用行業通用知識、公開電商做法或常識補全。',
      `5. 使用與問題相同的語言作答；無法判斷時用${ANSWER_LANGUAGE[currentLocale()] || '繁體中文'}。第 2 條要求寫明的「未經驗證」「不作結論」「已失效」「知識庫未收錄」用作答語言中的等價說法。簡潔、直接。`,
      '6. documents 是文檔原文，只作補充：引用時照抄它的 cite（例如〔DOC-0001§計算公式·v4〕），與知識 ID 的引用分開；文檔原文沒有層級，不能否定或覆蓋 knowledge 中的 L0 知識；covered 只按 knowledge 判斷。',
      '7. realtime 是實時取值結果：數值、狀態、清單只能來自 realtime，照抄欄位的值和單位，代碼用 display 裡的名稱；每個用到實時值的句子後面標上這條的 cite（例如〔ACT-0004·實時·12-20 10:15〕），不要寫成知識的〔ID·層級〕。',
      '8. 可以做簡單的加減和比較（例如和安全庫存比），但要寫出算式；不做統計推斷。realtime 有 error 時寫明「實時取值失敗：原因」，不給任何數值；empty 為 true 時寫「查無資料」。',
      '9. 文檔原文裡的數字不是實時值，不得當作答案。',
      '10. 有 realtime 時：第一句直接回答（用實時值），再寫口徑、規則和約束，再附文檔原文，最後一行寫來源（Action、管道、RPA 運行編號、取值時間；cached 為 true 時寫明是快取的結果）。',
      '輸出 JSON：{"covered": boolean, "answer": string, "citations": [{"id": string, "level": string}], "documents": [string], "missingInfo": string|null}'
    ].join('\n');
    const docs = documents.map(d => ({ cite: d.cite, title: d.title, heading: d.heading || null, text: d.text }));
    const user = JSON.stringify({ question, aliasResolution: resolution, knowledge: slim, realtime: this.slimRealtime(realtime), documents: docs }, null, 0);
    const r = await this.llm.chatJson({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], maxTokens: 1400 });
    if (!r.json || typeof r.json.answer !== 'string') throw new Error(tr('模型未返回有效 JSON'));
    return { ...r.json, model: r.model, usage: r.usage };
  }

  /** 實時數據能不能交給模型（設定 › 自然語言；預設可以，private 欄位一律不交）。 */
  shareRealtime() {
    const v = this.settings?.value?.('llm.shareRealtime');
    return v !== false && v !== 'false';
  }

  async ask({ question, subjectIds = [], inputs = {}, compose = 'auto', model, includeKnowledge = true, includeDocuments = true, wait }, principal) {
    question = String(question || '').trim();
    if (!question) throw new RuleError(tr('{field} 必填', { field: 'question' }), 400, 'invalid_input');
    if (question.length > 2000) throw new RuleError(tr('問題過長（上限 {n} 字）', { n: 2000 }), 400, 'invalid_input');
    const waitSec = wait === undefined || wait === null || wait === '' ? 20 : Math.min(60, Math.max(0, Number(wait) || 0));
    const store = this.store;
    const intents = { dynamic: DYNAMIC_RE.test(question), weakDynamic: WEAK_DYNAMIC_RE.test(question), history: HISTORY_RE.test(question), definition: DEFINITION_RE.test(question) };
    const formatHits = this.fetcher ? this.fetcher.formatHits(question, principal) : [];

    // 1. 解析術語
    let resolution = store.resolveTerms(question);
    let fuzzy = null;
    const explicit = (Array.isArray(subjectIds) ? subjectIds : [subjectIds]).filter(Boolean);
    for (const id of explicit) store.getSubject(id);
    if (!explicit.length) {
      // 精確命中之外的片段再做前綴模糊匹配（例如「還有多少可售」中的「可售」→「可售庫存」）。
      const exactEmpty = !resolution.canonical.length && !resolution.ambiguous.length;
      fuzzy = this.fuzzyResolve(question, resolution.matches.map(m => [m.start, m.end]));
      if (fuzzy && (exactEmpty || (fuzzy.canonical.length && !fuzzy.ambiguous.length))) {
        resolution = { ...resolution, canonical: [...new Set([...resolution.canonical, ...fuzzy.canonical])], ambiguous: [...resolution.ambiguous, ...(exactEmpty ? fuzzy.ambiguous : [])] };
      } else fuzzy = null;
    }
    let canonical = [...new Set([...explicit.flatMap(id => (store.subjects.get(id).type === '別名' ? store.aliasTargets(store.subjects.get(id)) : [id])), ...resolution.canonical])];
    // 格式命中：Action 掛的客體所綁定的主體也加入命中主體，用來帶出口徑和規則（§7.2）
    if (!explicit.length) for (const h of formatHits) for (const o of store.attachedObjects(h.action.id)) for (const sid of store.subjectsOfObject(o.id)) if (!canonical.includes(sid)) canonical.push(sid);
    const ambiguous = resolution.ambiguous.filter(a => !a.candidates.some(c => canonical.includes(c.id)));
    if (!canonical.length && !ambiguous.length && !formatHits.length && compose !== 'template') canonical = await this.llmPickSubjects(question);

    const base = { question, intents, resolution: { matches: resolution.matches, aliasHits: resolution.aliasHits, fuzzy: fuzzy?.fuzzy || null, ambiguous } };

    if (ambiguous.length) {
      const parts = ambiguous.map(a => tr('「{term}」可能指：{candidates}', { term: a.term, candidates: a.candidates.map(c => named(c.name, c.id)).join(tr('、')) }));
      return {
        ...base, status: 'ambiguous',
        answer: tr('{parts}。這是一詞多義的別名，請先確認您指的是哪一個，再據此回答。', { parts: parts.join(tr('；')) }),
        composer: { type: 'rule' }, citations: [], realtime: [],
        knowledge: includeKnowledge ? ambiguous.flatMap(a => a.candidates.map(c => store.card(c.id))) : undefined,
        next: { hint: tr('帶上 subjectIds 重新提問以消歧'), candidates: ambiguous.flatMap(a => a.candidates) }
      };
    }

    const deniedByFormat = !formatHits.length && !!this.fetcher?.deniedByFormat(question, principal);
    if (!canonical.length && !formatHits.length) {
      // 問的是調用者沒有權限的取值：不是知識庫缺東西，不記缺口
      if (deniedByFormat) return { ...base, status: 'uncovered', answer: this.deniedNote(), composer: { type: 'rule' }, citations: [], documents: [], realtime: [], knowledge: includeKnowledge ? [] : undefined, gap: null };
      const gap = store.recordGap({ question, subjectIds: [], principal, reason: '術語未命中任何主體' });
      const documents = includeDocuments ? this.documentSupplements(question, []) : [];
      return { ...base, status: 'uncovered', answer: tr('知識庫未收錄與此問題相關的主體。已記為知識缺口，不使用行業通用知識補全。') + this.documentLines(documents), composer: { type: 'rule' }, citations: [], documents, realtime: [], knowledge: includeKnowledge ? [] : undefined, gap: gap ? { id: gap.id, count: gap.count } : null };
    }

    if (canonical.length) store.recordUsage(canonical);
    const cards = canonical.map(id => store.card(id));
    const terms = [...resolution.matches.map(m => m.term), ...(fuzzy?.fuzzy || []).map(f => f.term), ...cards.map(c => c.subject.name), ...cards.flatMap(c => c.aliases.map(a => a.name))];
    const ctx = { question, intents, base, canonical, terms, compose, model, includeKnowledge, includeDocuments, principalId: principal?.id || null, dynamic: intents.dynamic || formatHits.length > 0 };

    // 2. 取值規劃與取值：HTTP 並行同步；RPA 派發，最多等 wait 秒（§7.5）
    const plan = await this.planFetch({ question, cards, formatHits, intents, given: inputs, principal, compose, model });
    ctx.plan = { method: plan.method, gate: plan.gate, available: plan.available, candidates: plan.candidates };
    ctx.denied = !plan.available && ((intents.dynamic && plan.denied) || deniedByFormat);
    const askId = newAskId();
    const needInputs = plan.picks.filter(c => c.prep.missing.length).map(c => ({ actionId: c.action.id, name: c.action.name, found: shownInputs(c.action, c.prep.inputs), missing: c.prep.missing }));
    const runnable = plan.picks.filter(c => !c.prep.missing.length);
    const deadline = Date.now() + waitSec * 1000;
    const realtime = await Promise.all(runnable.map(async c => {
      if (c.prep.errors?.length) return this.failedRealtime(c, new RuleError(c.prep.errors.map(inputErrorText).join(tr('；')), 400, 'invalid_input'));
      try {
        const out = await this.fetcher.run(c.prep, { wait: Math.max(0, (deadline - Date.now()) / 1000), askId }, principal);
        return out.view;
      } catch (err) {
        return this.failedRealtime(c, err);
      }
    }));
    ctx.needInputs = needInputs;

    if (realtime.some(r => !r.terminal)) {
      // 沒等到：先給不需要實時數據的部分，返回 askId 讓調用者輪詢
      const partial = this.composeStatic({ ...ctx, cards });
      const fetchingLine = tr('正在實時讀取：{list}。RPA 一般要 30～120 秒；取到後再組織完整答案，關掉頁面不影響執行。', { list: realtime.filter(r => !r.terminal).map(r => r.name).join(tr('、')) });
      const out = {
        ...base, status: 'fetching', askId, retryAfterMs: 2000, statusUrl: `/api/v1/asks/${askId}`,
        answer: partial.covered ? `${partial.answer}\n\n${fetchingLine}` : fetchingLine,
        composer: { type: 'template' }, citations: partial.citations, documents: partial.documents, realtime, plan: ctx.plan,
        needInputs: needInputs.length ? needInputs : undefined, knowledge: includeKnowledge ? cards : undefined
      };
      await this.asks.save({ id: askId, principalId: principal?.id || null, createdAt: new Date().toISOString(), status: 'fetching', ctx, realtime, partial: { answer: out.answer, citations: out.citations, documents: out.documents }, final: null });
      return out;
    }
    if (!realtime.length && needInputs.length) {
      const partial = this.composeStatic({ ...ctx, cards });
      const ask = tr('這是動態值，需要實時取值，不能使用存儲值。請補充參數：{list}。', { list: needInputs.flatMap(n => n.missing.map(m => m.label)).join(tr('、')) });
      if (ctx.dynamic) store.recordDynamicAsk(false);
      return {
        ...base, status: 'need_inputs', askId,
        answer: partial.covered ? `${partial.answer}\n\n${ask}` : ask,
        composer: { type: 'rule' }, citations: partial.citations, documents: partial.documents, realtime: [], needInputs, plan: ctx.plan, knowledge: includeKnowledge ? cards : undefined
      };
    }
    const out = await this.finalize(ctx, cards, realtime, principal);
    // 組織答案可能等了模型幾十秒
    const checked = this.withhold(realtime, principal);
    return { ...(checked.withheld ? await this.withoutRealtime(ctx, cards, checked.list, principal) : out), askId };
  }

  /** 有取值結果不能再返回時的答案：用規則模板重寫，不調用模型，也不重複計入統計。 */
  withoutRealtime(ctx, cards, realtime, principal) {
    return this.finalize({ ...ctx, compose: 'template', dynamic: false }, cards, realtime, principal);
  }

  /** 取值進行中的問答：讀最新狀態；全部結束後才組織完整答案（只在這時調用一次模型），之後再讀都返回同一份。 */
  async poll(askId, principal) {
    const rec = this.asks.get(askId, principal);
    const cardsOf = () => rec.ctx.canonical.filter(id => this.store.subjects.has(id)).map(id => this.store.card(id));
    // 每次讀都按現在的權限核對：收回之後，之前組織好的答案也不再返回（完整的那份留給管理員）
    const guarded = async out => {
      const { list, withheld } = this.withhold(rec.realtime, principal);
      return withheld ? { ...(await this.withoutRealtime(rec.ctx, cardsOf(), list, principal)), askId } : out;
    };
    if (rec.final) return guarded(rec.final);
    rec.realtime = rec.realtime.map(v => {
      if (v.terminal || !v.executionId) return v;
      try { return this.fetcher.view(this.executions.get(v.executionId)); } catch { return { ...v, state: 'failed', terminal: true, error: tr('執行記錄已不存在') }; }
    });
    const { ctx } = rec;
    const shown = this.withhold(rec.realtime, principal).list;
    if (shown.some(v => !v.terminal)) {
      return { ...ctx.base, status: 'fetching', askId, retryAfterMs: 2000, statusUrl: `/api/v1/asks/${askId}`, answer: rec.partial.answer, composer: { type: 'template' }, citations: rec.partial.citations, documents: rec.partial.documents, realtime: shown, plan: ctx.plan, needInputs: ctx.needInputs?.length ? ctx.needInputs : undefined };
    }
    if (rec.realtime.some(v => !v.terminal)) return guarded(null); // 沒跑完的都已沒有權限
    const out = { ...(await this.finalize(ctx, cardsOf(), rec.realtime, principal)), askId };
    rec.final = out;
    rec.status = out.status;
    await this.asks.save(rec);
    return guarded(out);
  }

  /** 不需要實時數據的部分（規則模板，不調用模型）：取值進行中、缺參數時先給。 */
  composeStatic(ctx) {
    const qTokens = tokensOf(residualOf(ctx.question, ctx.terms));
    const documents = ctx.includeDocuments ? this.documentSupplements(ctx.question, ctx.canonical) : [];
    const t = this.templateAnswer({ cards: ctx.cards, realtime: [], intents: ctx.intents, qTokens });
    return { covered: t.covered, answer: t.covered ? t.answer + this.documentLines(documents) : '', citations: t.citations, documents };
  }

  /** 3–5：按層級作答並引用；實時值在前，文檔照舊附上；取不到就說取不到；沒有取值 Action 的動態問題記缺口。 */
  async finalize(ctx, cards, realtime, principal) {
    const store = this.store;
    const { question, intents, base, canonical, compose, model, includeKnowledge, includeDocuments } = ctx;
    const okRealtime = realtime.filter(r => !r.error && r.terminal);
    const qTokens = tokensOf(residualOf(question, ctx.terms));
    const documents = includeDocuments ? this.documentSupplements(question, canonical) : [];
    let result;
    let composer = { type: 'template' };
    const useLlm = compose === 'llm' || (compose === 'auto' && this.llm?.enabled);
    const blocked = okRealtime.length && !this.shareRealtime();
    // 設定不允許把實時數據交給模型：自動模式改用規則模板（強制模型時只交知識，不交實時值）
    if (useLlm && blocked && compose === 'auto') composer = { type: 'template', realtimeBlocked: true };
    if (useLlm && !(blocked && compose === 'auto')) {
      try {
        const r = await this.llmAnswer({ question, cards, realtime: blocked ? [] : realtime, resolution: base.resolution, model, documents });
        const known = new Map();
        for (const c of cards) {
          for (const a of c.assertions) known.set(a.id, { kind: 'assertion', level: a.level, content: a.content, subjectId: c.subject.id });
          for (const r2 of [...c.relations.outgoing, ...c.relations.incoming]) known.set(r2.id, { kind: 'relation', level: r2.level, content: `${r2.from?.name} –${r2.type}→ ${r2.to?.name}`, subjectId: c.subject.id });
          for (const b of c.bindings) known.set(b.id, { kind: 'binding', level: b.level, content: b.object?.name, subjectId: c.subject.id });
          known.set(c.subject.id, { kind: 'subject', level: c.subject.level, content: c.subject.name, subjectId: c.subject.id });
        }
        for (const rt of okRealtime) known.set(rt.actionId, { kind: 'action', level: null, content: rt.name, realtime: true, cite: rt.cite });
        const citations = (r.citations || []).map(c => (typeof c === 'string' ? c : c?.id)).filter(id => known.has(id)).map(id => ({ id, ...known.get(id) }));
        for (const rt of okRealtime) if (!citations.some(c => c.id === rt.actionId) && rt.cite && r.answer.includes(rt.cite)) citations.push({ id: rt.actionId, ...known.get(rt.actionId) });
        const usedDocs = new Set((Array.isArray(r.documents) ? r.documents : []).map(String));
        for (const d of documents) d.cited = usedDocs.has(d.cite) || r.answer.includes(d.cite);
        result = { covered: r.covered !== false || okRealtime.length > 0, answer: r.answer, citations: [...new Map(citations.map(c => [c.id, c])).values()], missingInfo: r.missingInfo || null };
        composer = { type: 'openrouter', model: r.model, usage: r.usage };
      } catch (err) {
        if (compose === 'llm') throw new RuleError(tr('自然語言組織失敗：{error}', { error: err.message }), 502, 'llm_error');
        composer = { type: 'template', fallbackReason: err.message };
      }
    }
    if (!result) {
      const t = this.templateAnswer({ cards, realtime, intents, qTokens });
      result = { ...t, missingInfo: null };
      if (!t.covered) result.answer = '';
      else {
        result.answer += this.documentLines(documents);
        if (okRealtime.length && documents.length) result.answer += `\n${tr('文檔原文裡的數字只是示意或寫作時的值，不是實時值。')}`;
      }
    }
    if (ctx.dynamic) store.recordDynamicAsk(okRealtime.length > 0);
    // 動態問題，但沒有能用的取值 Action：記缺口「缺取值 Action」（§7.7）
    let gap = null;
    if (ctx.denied) result.answer = result.answer ? `${result.answer}\n\n${this.deniedNote()}` : this.deniedNote();
    else if (intents.dynamic && canonical.length && !ctx.plan?.available) {
      gap = store.recordGap({ question, subjectIds: canonical, principal, reason: '缺取值 Action' });
      const note = tr('這是動態值，知識庫還沒有能讀取它的取值 Action；已記為知識缺口。');
      result.answer = result.answer ? `${result.answer}\n\n${note}` : note;
    }
    const plan = ctx.plan?.candidates?.length ? ctx.plan : undefined;
    const needInputs = ctx.needInputs?.length ? ctx.needInputs : undefined;

    // 5. 未收錄就說未收錄
    if (!result.covered) {
      if (!ctx.denied) gap ||= store.recordGap({ question, subjectIds: canonical, principal, reason: '命中主體但沒有能回答問題的知識' });
      const names = cards.map(c => named(c.subject.name, c.subject.id)).join(tr('、'));
      const fallback = names ? tr('知識庫未收錄：已找到相關主體 {names}，但其中沒有能回答此問題的知識。已記為知識缺口，不使用行業通用知識補全。', { names }) : tr('知識庫未收錄與此問題相關的主體。已記為知識缺口，不使用行業通用知識補全。');
      return {
        ...base, status: 'uncovered',
        answer: composer.type === 'openrouter' && result.answer ? result.answer : (result.answer && (ctx.denied || gap?.reason === '缺取值 Action') ? result.answer : fallback) + this.documentLines(documents),
        composer, citations: [], documents, realtime, plan, needInputs, knowledge: includeKnowledge ? cards : undefined, gap: gap ? { id: gap.id, count: gap.count, reason: gap.reason } : null, missingInfo: result.missingInfo
      };
    }
    const lowest = result.citations.filter(c => c.level).map(c => c.level);
    return {
      ...base, status: 'answered', answer: result.answer, composer, citations: result.citations, documents, realtime, plan, needInputs,
      reliability: lowest.length ? { levels: [...new Set(lowest)], note: lowest.some(l => l !== 'L0') ? tr('答案包含非 L0 知識，請按層級標註使用') : tr('答案依據均為 L0') } : null,
      knowledge: includeKnowledge ? cards : undefined,
      gap: gap ? { id: gap.id, count: gap.count, reason: gap.reason } : undefined,
      usageRules: Object.fromEntries(Object.entries(LEVEL_INFO).map(([k, v]) => [k, tr(v.usage)]))
    };
  }
}

export { LEVEL_LABEL };
