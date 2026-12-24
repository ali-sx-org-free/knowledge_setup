// 用例（代碼知識，見 docs/design/code-knowledge-usecases.md）：路徑的解析與生成、體檢 U1–U14、代碼引用索引、
// 用例卡、反查、主體上的「經過它的用例」、發布時「可以沉澱的知識」。
// 場景（docs/design/usecase-readability.md）：「## 場景」一節寫明一次次請求實際走了哪幾步，體檢 U13、U14。
// 用例嵌套（docs/design/usecase-nesting.md）：包含步驟「n. [[DOC-…]]：一句話」、包含圖、包含的狀態、循環與層數、展開。
// 用例是文檔庫裡模板 kind 為 usecase 的文檔；步驟寫在正文的「主路徑」「分支」裡，不是斷言。
// 代碼引用（code:// 等）只進記憶體索引，不帶有效性；知識依賴它時才升格為「代碼符號」客體。
import crypto from 'node:crypto';
import { RuleError } from '../store/validity.js';
import { isUsecaseTemplate } from '../store/doc-templates.js';
import { LEVEL_INFO, kindOfId } from '../store/model.js';
import { tr, tk, currentLocale } from '../i18n/index.js';
import { callStack, stepKey, stepIndex, isSync, nameLength, SCENARIO_LIMITS } from '../../web/assets/usecase-model.js';

// ---------------------------------------------------------------- 寫法
/** 章節：鍵 → 三種語言的標題（小寫比對）。順序就是模板的章節順序。 */
export const UC_SECTIONS = {
  overview: ['概述', '概述', 'Overview'],
  preconditions: ['前置條件', '前置条件', 'Preconditions'],
  main: ['主路徑', '主路径', 'Main path'],
  branches: ['分支', '分支', 'Branches'],
  scenarios: ['場景', '场景', 'Scenarios'],
  constraints: ['規則與約束', '规则与约束', 'Rules and constraints'],
  unknowns: ['已知未知', '已知未知', 'Known unknowns'],
  changes: ['變更說明', '变更说明', 'Change notes']
};
const LOCALE_INDEX = { 'zh-TW': 0, 'zh-CN': 1, en: 2 };
const sectionKeyOf = heading => {
  const h = String(heading || '').trim().toLowerCase();
  for (const [k, names] of Object.entries(UC_SECTIONS)) if (names.some(n => n.toLowerCase() === h)) return k;
  return null;
};

/** 步驟的子項：鍵 → 三種語言的寫法（第一個是繁體，用來生成）。 */
export const STEP_KEYS = {
  via: ['經', '经', 'via'],
  code: ['代碼', '代码', 'code'],
  reads: ['讀', '读', 'reads', 'read'],
  writes: ['寫', '写', 'writes', 'write'],
  rules: ['規則', '规则', 'rules', 'rule'],
  config: ['配置', '配置', 'config'],
  note: ['說明', '说明', 'note']
};
const STEP_KEY_OUT = { via: ['經', '经', 'via'], code: ['代碼', '代码', 'code'], reads: ['讀', '读', 'reads'], writes: ['寫', '写', 'writes'], rules: ['規則', '规则', 'rules'], config: ['配置', '配置', 'config'], note: ['說明', '说明', 'note'] };
const stepKeyOf = word => {
  const w = String(word || '').trim().toLowerCase();
  for (const [k, names] of Object.entries(STEP_KEYS)) if (names.includes(w)) return k;
  return null;
};

/** 場景裡一次請求的子項：鍵 → 三種語言的寫法（第一個是繁體，用來生成）。 */
export const REQUEST_KEYS = {
  time: ['時間', '时间', 'when', 'time'],
  via: ['經', '经', 'via'],
  steps: ['走', '走', 'steps', 'step'],
  result: ['返回', '返回', 'returns', 'return', 'result', '處理結果', '处理结果'],
  state: ['狀態', '状态', 'state', 'status'],
  note: ['說明', '说明', 'note']
};
const requestKeyOf = word => {
  const w = String(word || '').trim().toLowerCase();
  for (const [k, names] of Object.entries(REQUEST_KEYS)) if (names.includes(w)) return k;
  return null;
};
const DONE_RE = /\s*[（(]\s*(?:完結|完结|done)\s*[)）]\s*$/i;
const DONE_OUT = ['（完結）', '（完结）', ' (done)'];

/** 句末標記：〈未追蹤〉沒追下去；〈推測〉只憑經驗、沒有代碼引用。 */
export const MARKS = { untraced: ['未追蹤', '未追踪', 'untraced'], guess: ['推測', '推测', 'inferred'] };
const MARK_OUT = { untraced: ['未追蹤', '未追踪', 'untraced'], guess: ['推測', '推测', 'inferred'] };
const MARK_RE = /〈\s*([^〉:：]+?)\s*(?:[:：]\s*([^〉]*))?〉/g;
const markOf = word => {
  const w = String(word || '').trim().toLowerCase();
  for (const [k, names] of Object.entries(MARKS)) if (names.includes(w)) return k;
  return null;
};

export const VIA_TYPES = ['http', 'rpc', 'mq', 'job', 'call'];
const FROM_WORDS = /(?:[，,;；]\s*)?(?:從|从|from)\s*(\[\[[^\]]+\]\])/i;

// 代碼引用：code://倉庫/路徑#符號、job://倉庫/任務名、page://應用/頁面#操作、mq://主題
export const LOCATOR_SCHEMES = ['code', 'job', 'page', 'mq'];
const LOCATOR_FIND = /\b(code|job|page|mq):\/\/[^\s`，、,;；）)\]」]+/g;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SYMBOL_RE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$<][\w$<>]*)*(?:\([^()]*\))?$/;
const REF_G = /\[\[([A-Z]{1,4}-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)(?:#[^\]\n]+)?\]\]/g;

/**
 * 解析一個代碼引用。返回 { locator, scheme, repo, path, symbol, app, page, op, topic, name, error }；
 * error 是格式問題（U3），例如帶了行號。
 */
export function parseLocator(raw) {
  const locator = String(raw || '').trim().replace(/[。.]+$/, '');
  const m = /^([a-z]+):\/\/(.*)$/.exec(locator);
  if (!m || !LOCATOR_SCHEMES.includes(m[1])) return { locator, scheme: m?.[1] || null, error: tr('不認識的代碼引用 {locator}：只支持 code://、job://、page://、mq://', { locator }) };
  const scheme = m[1];
  const rest = m[2];
  const out = { locator, scheme };
  if (!rest) return { ...out, error: tr('代碼引用 {locator} 不完整', { locator }) };
  if (scheme === 'mq') {
    if (!/^[A-Za-z0-9][\w.\-:/]*$/.test(rest)) return { ...out, error: tr('消息主題 {locator} 格式不正確', { locator }) };
    return { ...out, topic: rest };
  }
  const [head, frag = null] = rest.split('#', 2);
  const slash = head.indexOf('/');
  const repo = slash < 0 ? head : head.slice(0, slash);
  const p = slash < 0 ? '' : head.slice(slash + 1);
  if (!REPO_RE.test(repo)) return { ...out, error: tr('代碼引用 {locator} 的倉庫名不正確', { locator }) };
  if (scheme === 'page') return { ...out, app: repo, page: p || null, op: frag, repo: null };
  if (scheme === 'job') {
    if (!p || frag !== null) return { ...out, repo, error: tr('定時任務寫成 job://倉庫/任務名：{locator}', { locator }) };
    return { ...out, repo, name: p };
  }
  // code://
  if (/:\d+$/.test(p) || /^L\d+(-L?\d+)?$/i.test(frag || '')) return { ...out, repo, path: p, error: tr('代碼引用不帶行號（行號會隨提交變動）：{locator}', { locator }) };
  if (!p && frag) return { ...out, repo, error: tr('代碼引用 {locator} 缺少文件路徑', { locator }) };
  if (/\s|\.\.|\/\//.test(p) || p.startsWith('/')) return { ...out, repo, path: p, error: tr('代碼引用 {locator} 的路徑不正確', { locator }) };
  if (frag !== null && !SYMBOL_RE.test(frag)) return { ...out, repo, path: p, error: tr('代碼引用 {locator} 的符號不正確：寫成 類名.方法名，重載時加參數類型', { locator }) };
  return { ...out, repo, path: p || null, symbol: frag };
}

/** 代碼引用的簡短顯示：倉庫 + 符號（或文件名）。 */
export function locatorLabel(loc) {
  const l = typeof loc === 'string' ? parseLocator(loc) : loc;
  if (l.scheme === 'mq') return l.topic || l.locator;
  if (l.scheme === 'page') return `${l.app}${l.page ? `/${l.page}` : ''}${l.op ? `#${l.op}` : ''}`;
  if (l.scheme === 'job') return `${l.repo} ${l.name}`;
  if (l.symbol) return `${l.repo} ${l.symbol}`;
  return `${l.repo} ${l.path ? l.path.split('/').filter(Boolean).pop() : ''}`.trim();
}

const refsIn = text => [...String(text || '').matchAll(REF_G)].map(m => m[1]);
const locatorsIn = text => [...String(text || '').matchAll(LOCATOR_FIND)].map(m => m[0].replace(/[。.]+$/, ''));
const plainOf = text => String(text || '').replace(/`/g, '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- 解析
/** 用例正文的解析結果：路徑（主路徑和分支）、規則與約束、已知未知，以及寫法問題（體檢用）。 */
export function parseUsecase(body) {
  const text = String(body || '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ''));
  const lines = text.split('\n');
  const out = { paths: [], scenarios: [], constraints: [], unknowns: [], sections: {}, issues: [], longCode: [] };
  let sec = null;
  let branch = null;
  let path = null;
  let step = null;
  let sub = null;
  let fence = null;
  const scn = scenarioReader();
  const issue = (rule, level, message, line) => out.issues.push({ rule, level, message, line });
  const newPath = p => { out.paths.push(p); path = p; step = null; sub = null; };
  lines.forEach((line, i) => {
    const no = i + 1;
    const f = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      if (f && f[1] === fence.mark) { if (no - fence.line - 1 > 10) out.longCode.push({ line: fence.line, lines: no - fence.line - 1 }); fence = null; }
      return;
    }
    if (f) { fence = { mark: f[1], line: no }; return; }
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h && h[1].length <= 2) {
      sec = sectionKeyOf(h[2]);
      if (sec) out.sections[sec] ||= { heading: h[2].trim(), line: no };
      branch = null; step = null; sub = null; path = null;
      if (sec === 'scenarios') { scn.section(no); return; }
      if (sec === 'main') newPath({ key: 'main', id: null, name: h[2].trim(), heading: h[2].trim(), from: null, line: no, steps: [] });
      return;
    }
    if (sec === 'scenarios') { scn.line(line, no, h); return; }
    if (h && h[1].length === 3 && sec === 'branches') {
      const b = parseBranchHeading(h[2]);
      branch = b;
      newPath({ key: b.id || `b${out.paths.length}`, id: b.id, name: b.name, heading: h[2].trim(), from: b.from, ...(b.then ? { then: b.then } : {}), line: no, steps: [] });
      if (!b.id || !b.from) issue('U2', 'error', tr('分支標題寫成「2a 名稱（從第 2 步）」：{heading}', { heading: h[2].trim() }), no);
      return;
    }
    if (h) { step = null; sub = null; return; }
    if (sec === 'main' || (sec === 'branches' && branch)) {
      const it = /^ {0,3}(\d+)[.)]\s+(.*)$/.exec(line);
      if (it) {
        step = parseStepHead(it[2], { n: Number(it[1]), line: no });
        path.steps.push(step);
        sub = null;
        return;
      }
      const si = /^\s{2,}[-*+]\s+(.*)$/.exec(line);
      if (si && step) {
        const kv = /^([^：:\s`[]{1,12})\s*[：:]\s*(.*)$/.exec(si[1]);
        const key = kv ? stepKeyOf(kv[1]) : null;
        if (!key) {
          issue('U2', 'error', kv ? tr('第 {n} 步的子項「{key}」不認識：只能是 經、代碼、讀、寫、規則、配置、說明', { n: step.n, key: kv[1] }) : tr('第 {n} 步的子項要寫成「鍵：值」，例如「代碼：`code://…`」', { n: step.n }), no);
          sub = null;
          return;
        }
        if (step.kind === 'include' && !['via', 'note'].includes(key)) {
          issue('U11', 'error', tr('第 {n} 步是包含步驟：子項只能是「經」「說明」；代碼、讀、寫、規則、配置寫在子用例 {id} 裡', { n: step.n, id: step.usecase }), no);
          sub = null;
          return;
        }
        sub = { key };
        addStepValue(step, key, kv[2], no, issue);
        return;
      }
      if (/^\s{2,}\S/.test(line) && step && sub) { addStepValue(step, sub.key, line.trim(), no, issue, true); return; }
      if (/^\s*[-*+]\s+/.test(line) && path && sec === 'main') issue('U1', 'error', tr('主路徑用有序列表：「1. [[S-…]]：一句話」'), no);
      return;
    }
    if (sec === 'constraints' || sec === 'unknowns') {
      const li = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (li) (sec === 'constraints' ? out.constraints : out.unknowns).push({ text: li[1].trim(), line: no, refs: refsIn(li[1]) });
      else if (/^\s{2,}\S/.test(line)) { const list = sec === 'constraints' ? out.constraints : out.unknowns; if (list.length) list[list.length - 1].text += ` ${line.trim()}`; }
    }
  });
  if (fence && lines.length - fence.line > 10) out.longCode.push({ line: fence.line, lines: lines.length - fence.line });
  const read = scn.finish(out.paths);
  out.scenarios = read.scenarios;
  if (read.text) out.scenarioText = read.text;
  out.issues.push(...read.issues);
  return out;
}

/**
 * 分支標題：「2a 無倉可用（從第 2 步）」→ { id: '2a', name: '無倉可用', from: 2 }。
 * 走完之後去哪裡可以寫明：「（從第 3 步，結束）」→ then: 'end'；「（從第 2 步，回到第 3 步）」→ then: 3；沒寫就沒有 then。
 */
export function parseBranchHeading(heading) {
  const h = String(heading || '').trim();
  const m = /^(\d+[a-z])\s+(.+?)\s*[（(]\s*(?:從第|从第|from step)\s*(\d+)\s*步?\s*(?:[，,；;]\s*(?:(結束|结束|ends?)|(?:回到第|back to step)\s*(\d+)\s*步?)\s*)?[)）]\s*$/i.exec(h);
  if (m) return { id: m[1].toLowerCase(), name: m[2].trim(), from: Number(m[3]), ...(m[4] ? { then: 'end' } : m[5] ? { then: Number(m[5]) } : {}) };
  const id = /^(\d+[a-z])\b\s*(.*)$/i.exec(h);
  return { id: id ? id[1].toLowerCase() : null, name: id ? id[2].trim() || h : h, from: id ? Number(id[1].replace(/[a-z]/i, '')) || null : null };
}

/** 場景的「走」：1、2、3a.1（也收 main.1）。返回 { steps: [編號], check: [待核對的編號], bad: [不認識的寫法] }。 */
export function parseStepRefs(value) {
  const out = { steps: [], check: [], bad: [] };
  const list = Array.isArray(value) ? value : String(value || '').replace(/`/g, '').split(/[、,，;；→\s]+/);
  for (const x of list) {
    const raw = String(x ?? '').trim();
    if (!raw) continue;
    const m = /^(?:main\.)?(\d+|\d+[a-z]\.\d+)(\?)?$/i.exec(raw);
    if (!m) { out.bad.push(raw); continue; }
    const key = m[1].toLowerCase();
    out.steps.push(key);
    if (m[2]) out.check.push(key);
  }
  return out;
}

/** 請求的「經」：和步驟的寫法相同，但發起方可以是純文字（參觀者、調度服務），不必是登記過的系統。 */
export function parseRequestVia(text) {
  const v = String(text || '').trim();
  const ref = FROM_WORDS.exec(v);
  if (ref) { const x = parseVia(v); return { type: x.type, through: x.through, from: x.from ? { id: x.from } : null }; }
  const m = /^(.*?)(?:[，,;；]\s*|\s+)(?:從|从|from\s)\s*([^，,;；]+)$/i.exec(v) || /^()(?:從|从|from\s)\s*([^，,;；]+)$/i.exec(v);
  const { type, through } = parseVia(m ? m[1] : v);
  return { type, through, from: m ? { name: plainOf(m[2]) } : null };
}

/** 逐行讀「## 場景」一節；沒有一處按寫法寫（老文檔的普通文字）時不當作場景，原樣顯示。 */
function scenarioReader() {
  const scenarios = [];
  const issues = [];
  let cur = null;
  let req = null;
  let sub = null;
  let start = null;
  let prose = false;
  let known = false;
  const where = () => (req ? tr('場景「{name}」第 {n} 次請求', { name: cur.name || '?', n: cur.requests.length }) : tr('場景「{name}」', { name: cur?.name || '?' }));
  const bad = (message, line, at = {}) => {
    const s = at.scenario ?? cur;
    issues.push({ rule: 'U13', level: 'error', message, line, ...(s ? { scenario: s.name || null } : {}), ...(at.request ?? (req ? cur.requests.length : null) ? { request: at.request ?? cur.requests.length } : {}) });
    if (s) s.problems.push(message);
  };
  const put = (key, value, no, more = false) => {
    const v = String(value || '').trim();
    if (key === 'steps') {
      const r = parseStepRefs(v);
      req.steps.push(...r.steps.map(k => (r.check.includes(k) ? `${k}?` : k)));
      for (const x of r.bad) bad(/^\d+[a-z]$/i.test(x) ? tr('{where}：「{ref}」要寫到分支裡的第幾步，例如 {ref}.1', { where: where(), ref: x }) : tr('{where}：「{ref}」不是步驟編號；主路徑寫 3，分支寫 3a.1', { where: where(), ref: x }), no);
      return;
    }
    if (key === 'via') { if (!more) req.via = parseRequestVia(v); return; }
    if (key === 'state') {
      const text = more && req.state ? `${req.state} ${v}` : v;
      req.done = DONE_RE.test(text);
      req.state = text.replace(DONE_RE, '').trim() || null;
      return;
    }
    req[key] = more && req[key] ? `${req[key]} ${v}` : v || null;
  };
  return {
    section(no) { start ??= no; cur = null; req = null; sub = null; },
    line(line, no, h) {
      if (h) {
        req = null; sub = null;
        if (h[1].length !== 3) { cur = null; return; }
        cur = { name: h[2].trim(), note: null, line: no, requests: [], problems: [] };
        scenarios.push(cur);
        return;
      }
      if (!line.trim()) return;
      if (!cur) { prose = true; return; }
      const it = /^ {0,3}(\d+)[.)]\s+(.*)$/.exec(line);
      if (it) {
        req = { name: it[2].trim(), line: no, time: null, via: null, steps: [], result: null, state: null, done: false, note: null };
        cur.requests.push(req);
        sub = null;
        return;
      }
      const si = /^\s{2,}[-*+]\s+(.*)$/.exec(line);
      if (si && req) {
        const kv = /^([^：:`[]{1,12}?)\s*[：:]\s*(.*)$/.exec(si[1]);
        const key = kv ? requestKeyOf(kv[1]) : null;
        if (!key) { sub = null; bad(tr('{where}的子項「{key}」不認識：只能是 時間、經、走、返回、狀態、說明', { where: where(), key: kv ? kv[1] : si[1].slice(0, 20) }), no); return; }
        if (key !== 'note') known = true;
        sub = key;
        put(key, kv[2], no);
        return;
      }
      if (/^\s{2,}\S/.test(line) && req && sub) { put(sub, line.trim(), no, true); return; }
      if (!req) cur.note = cur.note ? `${cur.note} ${line.trim()}` : line.trim();
    },
    /** 讀完以後才知道有哪些步驟：檢查必填項、引用、名稱和上限。 */
    finish(paths) {
      if (start === null) return { scenarios: [], issues: [] };
      if (!known) {
        const text = prose || scenarios.length > 0;
        return { scenarios: [], text, issues: text ? [{ rule: 'U13', level: 'info', message: tr('「場景」一節沒有按場景的寫法寫，當作普通文字顯示：### 場景名，下面是「1. 第一次請求」，子項寫 經、走、返回、狀態'), line: start }] : [] };
      }
      const ix = stepIndex(paths);
      const L0 = SCENARIO_LIMITS;
      const names = new Set();
      let refs = 0;
      if (scenarios.length > L0.scenarios) { cur = null; req = null; bad(tr('一個用例最多 {n} 個場景（現在 {now} 個）', { n: L0.scenarios, now: scenarios.length }), scenarios[L0.scenarios].line); }
      for (const s of scenarios) {
        cur = s; req = null;
        const at = { scenario: s };
        const key = s.name.toLowerCase();
        if (names.has(key)) bad(tr('場景名「{name}」重複：每個場景用不同的名稱', { name: s.name }), s.line, at);
        names.add(key);
        if (nameLength(s.name) > L0.name) bad(tr('場景名不超過 {n} 字（英文字母算半個字）：{name}', { n: L0.name, name: s.name }), s.line, at);
        if (!s.requests.length) bad(tr('場景「{name}」還沒有請求：寫「1. 第一次請求的名稱」', { name: s.name }), s.line, at);
        if (s.requests.length > L0.requests) bad(tr('場景「{name}」最多 {n} 次請求（現在 {now} 次）', { name: s.name, n: L0.requests, now: s.requests.length }), s.line, at);
        s.requests.forEach((r, i) => {
          const n = i + 1;
          const w = tr('場景「{name}」第 {n} 次請求', { name: s.name, n });
          const e = (message, line = r.line) => bad(message, line, { scenario: s, request: n });
          refs += r.steps.length;
          if (!r.name) e(tr('{where}缺少名稱', { where: w }));
          else if (nameLength(r.name) > L0.name) e(tr('{where}的名稱不超過 {n} 字（英文字母算半個字）', { where: w, n: L0.name }));
          if (!r.via) e(tr('{where}缺少「經」：寫明怎麼進來、誰發起，例如「經：http POST /orders，從 顧客」', { where: w }));
          else if (!r.via.type) e(tr('{where}的「經」要以 http、rpc、mq、job、call 開頭', { where: w }));
          if (!r.steps.length) e(tr('{where}缺少「走」：按順序列出步驟編號，例如「走：1、2、3a.1」', { where: w }));
          if (!r.result) e(isSync(r.via?.type) ? tr('{where}缺少「返回」：這次請求返回了什麼', { where: w }) : tr('{where}缺少「返回」：這次處理的結果是什麼', { where: w }));
          if (!r.state && s.requests.length > 1) e(tr('{where}缺少「狀態」：請求結束後業務停在哪裡；真的結束了加「（完結）」', { where: w }));
          for (const k of new Set(r.steps)) {
            const ref = k.replace(/\?$/, '');
            if (!ix.has(ref)) e(ref.includes('.') ? tr('{where}走的 {ref} 不存在：分支 {id} 沒有這一步', { where: w, ref, id: ref.split('.')[0] }) : tr('{where}走的 {ref} 不存在：主路徑只有 {total} 步', { where: w, ref, total: paths.find(p => p.key === 'main')?.steps.length || 0 }));
            else if (k.endsWith('?')) e(tr('{where}的 {ref} 要核對：抽出子用例前這裡只走了其中幾步。核對後去掉問號', { where: w, ref: k }));
          }
          if (r.done && n < s.requests.length) issues.push({ rule: 'U13', level: 'warning', message: tr('{where}已標「完結」，後面還有請求：確認業務是不是真的結束了', { where: w }), line: r.line, scenario: s.name, request: n });
        });
      }
      if (refs > L0.refs) { cur = null; req = null; bad(tr('一個用例的場景合計最多引用 {n} 步（現在 {now} 步）', { n: L0.refs, now: refs }), scenarios[0].line); }
      return { scenarios, issues };
    }
  };
}

const INCLUDE_HEAD = /^\[\[(DOC-[A-Za-z0-9]+)\]\]\s*[：:]?\s*/;
function parseStepHead(raw, { n, line }) {
  let rest = raw.trim();
  let system = null;
  let usecase = null;
  const sm = /^\[\[(S-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\]\]\s*[：:]?\s*/.exec(rest);
  const um = sm ? null : INCLUDE_HEAD.exec(rest);
  if (sm) { system = sm[1]; rest = rest.slice(sm[0].length); }
  // 包含步驟：執行者的位置寫用例的 ID，這一步走子用例的整條主路徑（設計 usecase-nesting.md §5.1）
  if (um) { usecase = um[1]; rest = rest.slice(um[0].length); }
  let mark = null;
  let markNote = null;
  rest = rest.replace(MARK_RE, (all, word, note) => {
    const k = markOf(word);
    if (!k) return all;
    mark = k;
    markNote = note?.trim() || null;
    return '';
  }).trim();
  return { kind: usecase ? 'include' : 'step', n, line, system, usecase, text: rest, mark, markNote, via: null, code: [], reads: [], writes: [], rules: [], config: [], notes: [], badCode: [] };
}

function addStepValue(step, key, value, line, issue, continued = false) {
  const v = String(value || '').trim();
  if (key === 'note') {
    if (continued && step.notes.length) step.notes[step.notes.length - 1] += ` ${v}`;
    else if (v) step.notes.push(v);
    return;
  }
  if (key === 'via') {
    if (continued) return;
    step.via = parseVia(v);
    return;
  }
  const locs = locatorsIn(v);
  const refs = refsIn(v);
  if (key === 'code') {
    for (const l of locs) if (!step.code.includes(l)) step.code.push(l);
    if (!locs.length && v && !continued) issue('U3', 'error', tr('第 {n} 步的「代碼」要寫代碼引用，例如 `code://倉庫/路徑#類名.方法名`', { n: step.n }), line);
    return;
  }
  if (key === 'rules') {
    for (const id of refs) if (!step.rules.includes(id)) step.rules.push(id);
    return;
  }
  const list = step[key];
  for (const id of refs) if (!list.some(x => x.id === id)) list.push({ id });
  for (const l of locs) if (!list.some(x => x.locator === l)) list.push({ locator: l });
}

/** 「經」：http POST /inventory/v1/reservations，從 [[S-ORD-0001]] → { type, through, from }。 */
export function parseVia(text) {
  let v = String(text || '').trim();
  let from = null;
  const fm = FROM_WORDS.exec(v);
  if (fm) { from = refsIn(fm[1])[0] || null; v = (v.slice(0, fm.index) + v.slice(fm.index + fm[0].length)).trim(); }
  const tm = /^([A-Za-z]+)\b\s*(.*)$/.exec(v);
  let type = null;
  if (tm && VIA_TYPES.includes(tm[1].toLowerCase())) { type = tm[1].toLowerCase(); v = tm[2]; }
  const throughRef = refsIn(v).find(id => kindOfId(id) === 'object') || null;
  const through = plainOf(v.replace(/[，,;；。]+$/, '')) || null;
  return { type, through, from, throughRef };
}

// ---------------------------------------------------------------- 生成（JSON → Markdown）
const L = locale => LOCALE_INDEX[locale] ?? 0;
const itemMd = x => {
  const s = typeof x === 'string' ? x : x?.id || x?.locator || '';
  if (!s) return '';
  if (/^[a-z]+:\/\//.test(s)) return `\`${s}\``;
  if (kindOfId(s)) return `[[${s}]]`;
  return s;
};

/** 一步 → Markdown 行（不含序號）。step 可以是 API 的 JSON，也可以是解析結果。 */
function stepMd(step, n, locale) {
  const li = L(locale);
  const sep = li === 2 ? ', ' : '、';
  const colon = li === 2 ? ': ' : '：';
  const markWord = step.mark ? MARK_OUT[step.mark]?.[li] || step.mark : null;
  const actor = step.usecase ? step.usecase : step.system;
  const head = `${n}. ${actor ? `[[${actor}]]${colon}` : ''}${String(step.text || '').trim()}${markWord ? `〈${markWord}${step.markNote ? `${colon}${step.markNote}` : ''}〉` : ''}`;
  const out = [head];
  const sub = (key, value) => { if (value) out.push(`   - ${STEP_KEY_OUT[key][li]}${colon}${value}`); };
  if (step.via && (step.via.type || step.via.through || step.via.from)) {
    const fromWord = ['從', '从', 'from'][li];
    const through = step.via.through ? (/^[A-Za-z0-9._:/-]+$/.test(step.via.through) && step.via.type === 'mq' ? `\`${step.via.through}\`` : step.via.through) : '';
    sub('via', [step.via.type, through].filter(Boolean).join(' ') + (step.via.from ? `${li === 2 ? ', ' : '，'}${fromWord} [[${step.via.from}]]` : ''));
  }
  const list = (key, arr) => { const items = (arr || []).map(itemMd).filter(Boolean); if (items.length) sub(key, items.join(sep)); };
  list('code', step.code);
  list('reads', step.reads);
  list('writes', step.writes);
  list('rules', step.rules);
  list('config', step.config);
  for (const note of [].concat(step.notes || step.note || [])) if (note) sub('note', String(note).trim());
  return out.join('\n');
}

/** 場景 JSON → 「場景」一節的內容（不含 ## 標題）。 */
export function renderScenarios(scenarios, locale = currentLocale()) {
  const li = L(locale);
  const colon = li === 2 ? ': ' : '：';
  const comma = li === 2 ? ', ' : '，';
  return scenarios.map(s => {
    const reqs = s.requests.map((r, i) => {
      const out = [`${i + 1}. ${r.name}`];
      const sub = (key, value) => { if (value) out.push(`   - ${REQUEST_KEYS[key][li]}${colon}${value}`); };
      const from = r.via?.from ? `${comma}${['從', '从', 'from'][li]} ${r.via.from.id ? `[[${r.via.from.id}]]` : r.via.from.name}` : '';
      sub('time', r.time);
      sub('via', `${[r.via?.type, r.via?.through].filter(Boolean).join(' ')}${from}`);
      sub('steps', r.steps.join(li === 2 ? ', ' : '、'));
      sub('result', r.result);
      sub('state', r.state ? `${r.state}${r.done ? DONE_OUT[li] : ''}` : null);
      sub('note', r.note);
      return out.join('\n');
    });
    return `### ${s.name}\n\n${s.note ? `${s.note}\n\n` : ''}${reqs.join('\n')}`;
  }).join('\n\n');
}

/** 路徑 JSON（PUT /usecases/{id}/path 的 paths）→ 主路徑、分支兩節的內容（不含 ## 標題）。 */
export function renderPaths(paths, locale = currentLocale()) {
  const li = L(locale);
  const main = paths.find(p => p.key === 'main') || paths[0];
  const mainMd = (main?.steps || []).map((s, i) => stepMd(s, i + 1, locale)).join('\n');
  const branches = paths.filter(p => p !== main).map(p => {
    const then = p.then === 'end' ? [li === 2 ? ', end' : li === 1 ? '，结束' : '，結束'] : p.then ? [li === 2 ? `, back to step ${p.then}` : `，回到第 ${p.then} 步`] : [''];
    const from = li === 2 ? `(from step ${p.from}${then[0]})` : li === 1 ? `（从第 ${p.from} 步${then[0]}）` : `（從第 ${p.from} 步${then[0]}）`;
    return `### ${p.id} ${p.name}${li === 2 ? ' ' : ''}${from}\n\n${(p.steps || []).map((s, i) => stepMd(s, i + 1, locale)).join('\n')}`;
  }).join('\n\n');
  return { main: mainMd, branches };
}

/** 替換正文裡的章節內容（找不到就按模板順序插入）。updates：{ main, branches, scenarios, constraints, unknowns } 的 Markdown；null 是整節刪掉。 */
export function replaceSections(body, updates, locale = currentLocale()) {
  const lines = String(body || '').replace(/\r\n?/g, '\n').split('\n');
  const found = [];
  let fence = null;
  lines.forEach((line, i) => {
    const f = /^\s*(```|~~~)/.exec(line);
    if (fence) { if (f && f[1] === fence) fence = null; return; }
    if (f) { fence = f[1]; return; }
    const h = /^(#{1,2})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) found.push({ line: i, key: sectionKeyOf(h[2]) });
  });
  const order = Object.keys(UC_SECTIONS);
  let out = lines.slice();
  // 從後往前替換，行號不受影響
  const targets = Object.entries(updates).filter(([, v]) => typeof v === 'string' || v === null);
  const existing = targets.map(([k, v]) => ({ k, v, at: found.findIndex(x => x.key === k) })).filter(x => x.at >= 0).sort((a, b) => found[b.at].line - found[a.at].line);
  for (const { v, at } of existing) {
    const start = found[at].line + (v === null ? 0 : 1);
    const end = at + 1 < found.length ? found[at + 1].line : out.length;
    if (v === null) { out.splice(start, end - start); continue; }
    out.splice(start, end - start, '', ...(v ? [v, ''] : []));
  }
  // 缺少的章節：插在模板順序中下一個已有章節之前，沒有就接在最後
  for (const [k, v] of targets) {
    if (found.some(x => x.key === k) || !v) continue;
    const heading = `## ${UC_SECTIONS[k][L(locale)]}`;
    const block = [heading, '', ...(v ? [v, ''] : [])];
    const text = out.join('\n');
    const now = [];
    let fz = null;
    text.split('\n').forEach((line, i) => {
      const f = /^\s*(```|~~~)/.exec(line);
      if (fz) { if (f && f[1] === fz) fz = null; return; }
      if (f) { fz = f[1]; return; }
      const h = /^(#{1,2})\s+(.+?)\s*#*\s*$/.exec(line);
      if (h) now.push({ line: i, key: sectionKeyOf(h[2]) });
    });
    const next = now.find(x => x.key && order.indexOf(x.key) > order.indexOf(k));
    if (next) out.splice(next.line, 0, ...block);
    else {
      while (out.length && out[out.length - 1] === '') out.pop();
      out.push('', ...block);
    }
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').trimEnd()}\n`;
}

// ---------------------------------------------------------------- 代碼倉庫（config.yaml 的 codeRepos）
/** 已登記的代碼倉庫。config：codeRepos [{ name, url, branch, system, service, web }]，codeWeb 是共用的網頁鏈接模板。 */
export function codeRepos(store) {
  const list = Array.isArray(store.config?.codeRepos) ? store.config.codeRepos : [];
  return list.filter(r => r && typeof r === 'object' && r.name).map(r => ({
    name: String(r.name), url: r.url ? String(r.url) : null, branch: r.branch ? String(r.branch) : 'main',
    system: r.system ? String(r.system) : null, service: r.service ? String(r.service) : null, web: r.web ? String(r.web) : null
  }));
}

/** 規範化 codeRepos（PUT /config 用）：名稱唯一、格式正確，鏈接模板必須是 http(s)。 */
export function normalizeCodeRepos(input, store) {
  if (!Array.isArray(input)) throw new RuleError(tr('codeRepos 必須是數組'), 400, 'invalid_input');
  if (input.length > 500) throw new RuleError(tr('codeRepos 最多 500 個倉庫'), 400, 'invalid_input');
  const seen = new Set();
  return input.map((r, i) => {
    const name = String(r?.name || '').trim();
    if (!REPO_RE.test(name)) throw new RuleError(tr('第 {n} 個代碼倉庫的名稱不正確：字母、數字、點、底線、連字號', { n: i + 1 }), 400, 'invalid_input');
    if (seen.has(name.toLowerCase())) throw new RuleError(tr('代碼倉庫 {name} 重複', { name }), 400, 'invalid_input');
    seen.add(name.toLowerCase());
    const out = { name };
    for (const k of ['url', 'branch', 'system', 'service', 'web']) if (r[k] !== undefined && r[k] !== null && String(r[k]).trim()) out[k] = String(r[k]).trim();
    if (out.web && !/^https?:\/\/\S+$/i.test(out.web)) throw new RuleError(tr('代碼倉庫 {name} 的網頁鏈接模板必須是 http 或 https', { name }), 400, 'invalid_input');
    if (out.url && /:\/\/[^/\s:@]+:[^@\s]+@/.test(out.url)) throw new RuleError(tr('代碼倉庫 {name} 的地址不能帶密碼；憑證放在服務的環境變數或 DATA_DIR', { name }), 400, 'secret_detected');
    if (out.system) {
      const s = store.subjects.get(out.system);
      if (!s) throw new RuleError(tr('代碼倉庫 {name}：主體 {id} 不存在', { name, id: out.system }), 422, 'unknown_subject');
      if (s.type !== '系統') throw new RuleError(tr('代碼倉庫 {name}：{id} 不是系統類主體', { name, id: out.system }), 422, 'invalid_input');
    }
    return out;
  });
}

/** 代碼引用的網頁鏈接：倉庫的 web，沒有時用共用的 codeWeb。{repo} {branch} {path} 會被替換；第一期沒有行號。 */
export function codeUrl(store, loc, repos = codeRepos(store)) {
  const l = typeof loc === 'string' ? parseLocator(loc) : loc;
  if (l.error || !l.repo || !['code', 'job'].includes(l.scheme)) return null;
  const repo = repos.find(r => r.name === l.repo);
  const tpl = repo?.web || store.config?.codeWeb || null;
  if (!tpl || !/^https?:\/\//i.test(tpl)) return null;
  const enc = s => String(s || '').split('/').map(encodeURIComponent).join('/');
  return tpl.replace(/#L\{line\}/g, '').replace(/\{line\}/g, '')
    .replace(/\{repo\}/g, encodeURIComponent(l.repo)).replace(/\{branch\}/g, encodeURIComponent(repo?.branch || 'main'))
    .replace(/\{path\}/g, l.scheme === 'code' ? enc(l.path || '') : '');
}

// ---------------------------------------------------------------- 體檢 U1–U14
/**
 * 用例體檢。parsed 不給時現場解析。返回的問題格式同 lintDoc。
 * id、meta：正在體檢的文檔（循環、層數、U12 要用）；coPublish：發布時一併發布的子用例（當作已發布）。
 */
export function lintUsecase(lib, { body, parsed = parseUsecase(body), phase = 'save', id = null, meta = null, coPublish = [] }) {
  const st = lib.store;
  const strict = phase !== 'save';
  const problems = [...parsed.issues];
  const add = (rule, level, message, line) => problems.push({ rule, level, message, line });
  const main = parsed.paths.find(p => p.key === 'main');
  const repos = codeRepos(st);
  const known = new Set(repos.map(r => r.name));
  const co = new Set(coPublish || []);
  if (!main || !main.steps.length) add('U1', strict ? 'error' : 'warning', tr('主路徑還沒有步驟：至少寫一步「1. [[S-…]]：一句話」'), main?.line);
  if (main && main.steps.length > 15) add('U5', 'warning', tr('主路徑有 {n} 步，超過 15 步：考慮拆成幾個用例，或把一段「抽出為子用例」', { n: main.steps.length }), main.line);
  const reported = new Set();
  const sysName = sid => st.subjects.get(sid)?.name || sid;
  // U6：按調用棧看「換了系統」。被調用方做完、回到調用方不用寫「經」（時序圖會補一條返回線）
  const after = new Map();
  for (const p of parsed.paths) {
    const label = p.key === 'main' ? '' : `${p.id || p.name} `;
    if (p.key !== 'main' && main && p.from && p.from > main.steps.length) add('U2', 'error', tr('分支 {id} 寫「從第 {n} 步」，主路徑只有 {total} 步', { id: p.id || p.name, n: p.from, total: main.steps.length }), p.line);
    if (p.key !== 'main' && !p.steps.length) add('U1', strict ? 'error' : 'warning', tr('分支 {id} 還沒有步驟', { id: p.id || p.name }), p.line);
    if (typeof p.then === 'number' && main && (p.then < 1 || p.then > main.steps.length)) add('U2', 'error', tr('分支 {id} 寫「回到第 {n} 步」，主路徑只有 {total} 步', { id: p.id || p.name, n: p.then, total: main.steps.length }), p.line);
    // 分支接在分出它的那一步後面
    let stack = p.key === 'main' ? null : after.get(p.from)?.clone() || null;
    const reach = (system, via) => {
      if (!stack) { stack = callStack(system); return null; }
      const from = stack.top();
      return stack.reach(system, via).some(e => e.t === 'call' && !e.known) ? from : null;
    };
    p.steps.forEach(s => {
      const where = `${label}${s.n}`;
      if (!s.text) add('U1', 'error', tr('第 {n} 步缺少一句話說明', { n: where }), s.line);
      if (s.kind === 'include') {
        // U6：進入包含步驟時看子用例第一步的執行系統；子用例第一步自己寫了「經」時不用再寫
        const first = edgeStepOf(lib, s.usecase, 'first');
        const lost = first?.system ? reach(first.system, s.via || first.via) : null;
        if (lost) add('U6', 'warning', tr('第 {n} 步進入子用例時換了系統（{from} → {to}），子用例第一步和這一步都沒寫「經」：怎麼到達子用例？', { n: where, from: sysName(lost), to: sysName(first.system) }), s.line);
        if (s.via && s.via.type === null && s.via.through) add('U2', 'warning', tr('第 {n} 步的「經」要以 http、rpc、mq、job、call 開頭', { n: where }), s.line);
        if (stack) { stack.covers(mainSystemsOf(lib, s.usecase)); if (p.key === 'main') after.set(s.n, stack.clone()); }
        return;
      }
      if (!s.system) add('U1', 'error', tr('第 {n} 步缺少執行系統：寫成「{n}. [[S-…]]：一句話」；走另一個用例時寫「{n}. [[DOC-…]]：一句話」', { n: where }), s.line);
      else {
        const sub = st.subjects.get(s.system);
        if (sub && sub.type !== '系統') add('U1', 'error', tr('第 {n} 步的執行系統 {id} 是{type}，要用系統類主體', { n: where, id: s.system, type: tr(sub.type) }), s.line);
      }
      for (const raw of s.code) {
        const l = parseLocator(raw);
        if (l.error) { add('U3', 'error', l.error, s.line); continue; }
        if (l.repo && !known.has(l.repo) && !reported.has(repos.length ? l.repo : '*')) {
          reported.add(repos.length ? l.repo : '*');
          if (repos.length) add('U3', 'error', tr('代碼倉庫 {repo} 沒有在 codeRepos 登記：先在「規則參數」登記，或改正倉庫名', { repo: l.repo }), s.line);
          else add('U3', 'warning', tr('還沒有登記代碼倉庫（codeRepos）：登記後代碼引用才能檢查倉庫名、生成鏈接'), s.line);
        }
      }
      for (const x of [...s.reads, ...s.writes, ...s.config]) if (x.locator) { const l = parseLocator(x.locator); if (l.error) add('U3', 'error', l.error, s.line); }
      if (!s.code.length && !s.mark) add('U4', 'warning', tr('第 {n} 步沒有代碼引用，也沒有標〈推測〉或〈未追蹤〉', { n: where }), s.line);
      if (s.via && s.via.type === null && s.via.through) add('U2', 'warning', tr('第 {n} 步的「經」要以 http、rpc、mq、job、call 開頭', { n: where }), s.line);
      const lost = s.system ? reach(s.system, s.via) : null;
      if (lost) add('U6', 'warning', tr('第 {n} 步換了系統（{from} → {to}），沒寫「經」：怎麼到達這一步？', { n: where, from: sysName(lost), to: sysName(s.system) }), s.line);
      if (stack && p.key === 'main') after.set(s.n, stack.clone());
    });
  }
  problems.push(...staleScenarioRefs(lib, { parsed, id }));
  for (const c of parsed.longCode) add('U7', 'warning', tr('正文裡貼了 {n} 行代碼：代碼看引用，不複述', { n: c.lines }), c.line);
  problems.push(...lintNesting(lib, { parsed, strict, id, meta, co }));
  return problems;
}

const bigrams = s => { const t = normText(s); const out = new Set(); for (let i = 0; i + 1 < t.length; i++) out.add(t.slice(i, i + 2)); return out; };
/** 兩句話像不像（0–1）：改了幾個字還是同一步，換了內容就不是。 */
function similar(a, b) {
  if (normText(a) === normText(b)) return 1;
  const x = bigrams(a);
  const y = bigrams(b);
  if (!x.size || !y.size) return 0;
  return (2 * [...x].filter(k => y.has(k)).length) / (x.size + y.size);
}
/**
 * U14：編號還在、內容變了。對照已發布的版本，場景裡沒跟著改的編號現在指向另一件事時提醒核對；
 * 原來那一步搬到別的編號時一併寫明（moved），由作者或智能體確認後再改，不自動改寫場景。
 */
function staleScenarioRefs(lib, { parsed, id }) {
  const pub = id ? lib.docs.get(id)?.pub : null;
  if (!pub || !parsed.scenarios.length) return [];
  const old = parsedOf(pub);
  if (!old.scenarios.length) return [];
  const was = stepIndex(old.paths);
  const now = stepIndex(parsed.paths);
  const actor = x => x.s.usecase || x.s.system;
  const same = (a, b) => actor(a) === actor(b) && similar(a.s.text, b.s.text) >= 0.5;
  const out = [];
  for (const s of parsed.scenarios) {
    const before = old.scenarios.find(x => x.name === s.name);
    if (!before) continue;
    s.requests.forEach((r, i) => {
      const b = before.requests.find(x => x.name === r.name) || before.requests[i];
      if (!b) return;
      const moved = {};
      const changed = [];
      for (const ref of new Set(r.steps)) {
        const x = was.get(ref);
        const y = now.get(ref);
        if (!b.steps.includes(ref) || !x || !y || same(x, y)) continue;
        const to = [...now.values()].find(z => normText(z.s.text) === normText(x.s.text) && actor(z) === actor(x))?.key;
        // 場景已經改走新的編號：作者核對過了
        if (to && r.steps.includes(to) && !b.steps.includes(to)) continue;
        if (to) moved[ref] = to;
        changed.push(to ? tr('{ref} 原來是「{was}」（現在是第 {to} 步），現在是「{now}」', { ref, was: x.s.text, to, now: y.s.text }) : tr('{ref} 原來是「{was}」，現在是「{now}」', { ref, was: x.s.text, now: y.s.text }));
      }
      if (changed.length) out.push({ rule: 'U14', level: 'warning', message: tr('場景「{name}」第 {n} 次請求走的步驟編號沒變、內容變了，請核對：{list}', { name: s.name, n: i + 1, list: changed.join(tr('；')) }), line: r.line, scenario: s.name, request: i + 1, ...(Object.keys(moved).length ? { moved } : {}) });
    });
  }
  return out;
}

/** U8 循環、U9 子用例、U10 層數、U12 沒有被包含的子流程。 */
function lintNesting(lib, { parsed, strict, id, meta, co }) {
  const out = [];
  const add = (rule, level, message, line) => out.push({ rule, level, message, line });
  const incs = includesOf(parsed);
  const g = usecaseGraph(lib);
  const pubMeta = id ? lib.docs.get(id)?.pub?.meta : null;
  const where = inc => (inc.path === 'main' ? String(inc.n) : `${inc.branch || inc.path} ${inc.n}`);
  // 草稿代替已發布的包含；一併發布的子用例也按草稿算
  const overlay = new Map();
  for (const cid of co) { const cd = lib.docs.get(cid); if (cd?.draft) overlay.set(cid, [...new Set(includesOf(parsedOf(cd.draft)).map(x => x.usecase))]); }
  if (id) overlay.set(id, [...new Set(incs.map(x => x.usecase))]);
  for (const inc of incs) {
    const n = where(inc);
    if (id && inc.usecase === id) { add('U8', strict ? 'error' : 'warning', tr('第 {n} 步包含了本用例自己', { n }), inc.line); continue; }
    const d = lib.docs.get(inc.usecase);
    if (!d) { add('U9', 'error', tr('第 {n} 步包含的 {id} 不存在', { n, id: inc.usecase }), inc.line); continue; }
    if (!isUsecaseDoc(lib, d)) { add('U9', 'error', tr('第 {n} 步包含的 {id} 不是用例文檔：只能包含用例', { n, id: inc.usecase }), inc.line); continue; }
    if (d.pub?.meta.status === '已廢止') {
      const rb = d.pub.meta.replacedBy;
      add('U9', strict ? 'error' : 'warning', rb ? tr('第 {n} 步包含的 {id} 已廢止，替代者是 {replacedBy}：換成替代者或改寫這一步', { n, id: inc.usecase, replacedBy: rb }) : tr('第 {n} 步包含的 {id} 已廢止：換掉或改寫這一步', { n, id: inc.usecase }), inc.line);
      continue;
    }
    if (!d.pub) {
      if (co.has(inc.usecase)) continue;
      if (inc.mark !== 'untraced') add('U9', strict ? 'error' : 'warning', tr('第 {n} 步包含的 {id} 還沒有發布：標〈未追蹤〉，或先發布它（也可以發布本用例時一併發布）', { n, id: inc.usecase }), inc.line);
      else add('U9', 'info', tr('第 {n} 步包含的 {id} 還是候選：已標〈未追蹤〉，它發布後本用例會提示複核', { n, id: inc.usecase }), inc.line);
      continue;
    }
    const stt = includeState(lib, inc.usecase, recordOf(pubMeta, inc.usecase));
    if (stt.state === 'changed') add('U9', 'warning', stt.recorded?.version ? tr('第 {n} 步包含的 {id} 從 v{from} 起有重大修訂，或入口、結果變了（現在 v{to}）：發布本版即表示按 v{to} 審閱過', { n, id: inc.usecase, from: stt.recorded.version, to: stt.version }) : tr('第 {n} 步包含的 {id} 已經發布（v{to}）：發布本版即表示按 v{to} 審閱過；它不再是候選時可以去掉〈未追蹤〉', { n, id: inc.usecase, to: stt.version }), inc.line);
  }
  // U8：從本用例沿包含走下去又回到本用例（別人的草稿不算）
  if (id && incs.length) {
    const cyc = findCycle(g, id, overlay);
    if (cyc && cyc.length > 2) {
      const inc = incs.find(x => x.usecase === cyc[1]);
      add('U8', strict ? 'error' : 'warning', tr('包含會形成循環：{chain}', { chain: cyc.join(' → ') }), inc?.line);
    }
  }
  // U10：經過本用例的最長包含鏈
  const chain = id ? chainThrough(g, id, overlay) : [null, ...[...new Set(incs.map(x => x.usecase))].map(c => longestDown(g, c, overlay)).sort((a, b) => b.length - a.length)[0] || []];
  if (chain.length > NEST_MAX) add('U10', 'error', tr('包含鏈有 {n} 層，超過 {max} 層：{chain}', { n: chain.length, max: NEST_MAX, chain: chain.map(x => x || tr('本用例')).join(' → ') }));
  else if (chain.length > NEST_WARN) add('U10', 'warning', tr('包含鏈有 {n} 層（超過 {warn} 層提醒，超過 {max} 層不能發布）：{chain}', { n: chain.length, warn: NEST_WARN, max: NEST_MAX, chain: chain.map(x => x || tr('本用例')).join(' → ') }));
  // U12：入口種類是「子流程」，卻沒有被任何用例包含（已發布的，或草稿）
  if (id && meta?.fields?.entry === SUBFLOW && !(g.pubParents.get(id) || []).length && !g.edges.some(e => e.to === id && e.from !== id)) add('U12', 'warning', tr('入口種類是「子流程」，還沒有被任何用例包含：可能是抽出後忘了引用，或上層用例已經不用它'));
  return out;
}
/** 入口種類「子流程」：只能從其他用例進入、自己沒有接口或頁面的用例。 */
export const SUBFLOW = '子流程';

// ---------------------------------------------------------------- 文檔層面
export const isUsecaseDoc = (lib, doc, entry = lib.head(doc)) => isUsecaseTemplate(lib.templates.get(entry?.meta.template));

/**
 * 路徑上出現的主體（保存時加入文檔關聯）；systems 是各步的執行系統（按出現順序）；usecases 是包含的子用例。
 * 子用例經過的主體不收進來（設計 usecase-nesting.md §6.1）：父用例的關聯只表示「這篇文檔講到了」。
 */
export function subjectsOfPath(parsed) {
  const subjects = [];
  const systems = [];
  const usecases = [];
  const add = (list, id) => { if (id && kindOfId(id) === 'subject' && !list.includes(id)) list.push(id); };
  for (const p of parsed.paths) for (const s of p.steps) {
    if (s.kind === 'include') {
      if (s.usecase && !usecases.includes(s.usecase)) usecases.push(s.usecase);
      add(subjects, s.via?.from);
      continue;
    }
    add(systems, s.system);
    for (const id of [s.system, s.via?.from, ...s.reads.map(x => x.id), ...s.writes.map(x => x.id), ...s.rules]) add(subjects, id);
  }
  for (const c of parsed.constraints) for (const id of c.refs) add(subjects, id);
  return { subjects, systems, usecases };
}

const countMarks = parsed => {
  const all = parsed.paths.flatMap(p => p.steps);
  return { untraced: all.filter(s => s.mark === 'untraced').length, guess: all.filter(s => s.mark === 'guess').length };
};

/** 路徑概況：步數、分支、標記、代碼引用（新的、已被其他用例引用的）、複用率、經過的系統。 */
export function pathStats(lib, parsed, { docId = null } = {}) {
  const main = parsed.paths.find(p => p.key === 'main');
  const branches = parsed.paths.filter(p => p.key !== 'main');
  const locs = [...new Set(parsed.paths.flatMap(p => p.steps.flatMap(s => s.code)))];
  const index = usecaseIndex(lib);
  const reused = locs.filter(l => (index.byLocator.get(l) || []).some(e => e.docId !== docId));
  const objects = locs.filter(l => findCodeObject(lib.store, l));
  const { systems } = subjectsOfPath(parsed);
  // 包含：幾步是子用例；展開後主路徑幾步；子用例覆蓋了多少步（片段複用）
  const incSteps = parsed.paths.flatMap(p => p.steps.filter(s => s.kind === 'include'));
  const childSteps = id => { const e = readableEntry(lib, id); return e ? (parsedOf(e).paths.find(p => p.key === 'main')?.steps.length || 0) : 0; };
  const expanded = (main?.steps || []).reduce((n, s) => n + (s.kind === 'include' ? Math.max(1, childSteps(s.usecase)) : 1), 0);
  return {
    steps: main?.steps.length || 0, branches: branches.length, scenarios: parsed.scenarios.length, requests: parsed.scenarios.reduce((n, s) => n + s.requests.length, 0), branchSteps: branches.reduce((n, p) => n + p.steps.length, 0),
    ...countMarks(parsed), codeRefs: locs.length, reused: reused.length, fresh: locs.length - reused.length,
    reuseRate: locs.length ? Math.round((reused.length / locs.length) * 100) / 100 : null, registered: objects.length, systems,
    includes: incSteps.length, usecases: [...new Set(incSteps.map(s => s.usecase))].length, expandedSteps: expanded, coveredSteps: incSteps.reduce((n, s) => n + childSteps(s.usecase), 0)
  };
}

/** 已登記為客體的代碼引用（升格的代碼符號、頁面、定時任務；同一定位只取在用的）。 */
export function findCodeObject(store, locator) {
  for (const o of store.objects.values()) if (o.locator === locator && o.category === '數字' && o.status !== '下線') return o;
  return null;
}

// ---------------------------------------------------------------- 代碼引用索引（記憶體，從文檔重建）
const INDEX = new WeakMap();
/**
 * 所有用例（已發布版本和草稿）的代碼引用：[{ locator, scheme, repo, path, symbol, docId, title, side, status, version, pathKey, pathName, n, role, text, system }]。
 * 按用例文檔的 etag 做快取：文檔沒變就不重建。
 */
export function usecaseIndex(lib) {
  const docs = [...lib.docs.values()].filter(d => isUsecaseDoc(lib, d));
  const sig = docs.map(d => `${d.id}:${d.pub?.etag || ''}:${d.draft?.etag || ''}`).join('|');
  const hit = INDEX.get(lib);
  if (hit && hit.sig === sig) return hit;
  const entries = [];
  for (const d of docs) {
    for (const side of ['pub', 'draft']) {
      const e = d[side];
      if (!e || (side === 'pub' && e.meta.status === '已廢止')) continue;
      const parsed = parsedOf(e);
      const base = { docId: d.id, title: e.meta.title, side, status: side === 'pub' ? e.meta.status : e.meta.status, version: side === 'pub' ? e.meta.version ?? null : null };
      const push = (raw, role, p, s) => {
        const l = parseLocator(raw);
        if (l.error) return;
        entries.push({ ...base, locator: l.locator, scheme: l.scheme, repo: l.repo || l.app || null, path: l.path || null, symbol: l.symbol || l.name || l.topic || null, pathKey: p?.key || null, pathName: p?.name || null, branchId: p?.id || null, n: s?.n ?? null, role, text: s?.text || null, system: s?.system || null });
      };
      for (const p of parsed.paths) for (const s of p.steps) {
        for (const l of s.code) push(l, 'code', p, s);
        for (const x of s.reads) if (x.locator) push(x.locator, 'reads', p, s);
        for (const x of s.writes) if (x.locator) push(x.locator, 'writes', p, s);
        for (const x of s.config) if (x.locator) push(x.locator, 'config', p, s);
        if (s.via?.type === 'mq' && s.via.through && /^[A-Za-z0-9][\w.\-:/]*$/.test(s.via.through)) push(`mq://${s.via.through}`, 'via', p, s);
      }
      for (const l of locatorsIn(e.meta.fields?.trigger)) push(l, 'entry', null, null);
    }
  }
  const byLocator = new Map();
  for (const x of entries) { if (!byLocator.has(x.locator)) byLocator.set(x.locator, []); byLocator.get(x.locator).push(x); }
  const out = { sig, entries, byLocator };
  INDEX.set(lib, out);
  return out;
}

// ---------------------------------------------------------------- 嵌套：包含圖、包含的狀態（usecase-nesting.md §6、§7）
const PARSED = new WeakMap();
/** 解析一個版本（已發布或草稿）的正文；同一個版本對象、正文沒變時不重複解析。 */
export function parsedOf(entry) {
  const hit = PARSED.get(entry);
  if (hit && hit.body === entry.body) return hit.parsed;
  const parsed = parseUsecase(entry.body);
  PARSED.set(entry, { body: entry.body, parsed });
  return parsed;
}

/** 用例的「當前」版本：已發布且沒廢止的版本；從未發布時是草稿（候選，drafts 為 false 時不給）。 */
export function readableEntry(lib, id, { drafts = true } = {}) {
  const d = lib.docs.get(id);
  if (!d || !isUsecaseDoc(lib, d)) return null;
  if (d.pub) return d.pub.meta.status === '已廢止' ? null : d.pub;
  return drafts ? d.draft : null;
}

/** 包含步驟在路徑上的位置：主路徑·2、分支·2a·1（章節名用文檔自己的寫法，和沉澱的 sourceRef 一致）。 */
export function includeAt(parsed, p, s) {
  const mainHeading = parsed.sections.main?.heading || UC_SECTIONS.main[0];
  const branchHeading = parsed.sections.branches?.heading || UC_SECTIONS.branches[0];
  return p.key === 'main' ? `${mainHeading}·${s.n}` : `${branchHeading}·${p.id || p.key}·${s.n}`;
}

/** 一篇用例的包含步驟：[{ usecase, path, branch, n, at, text, mark, via, line }]。 */
export function includesOf(parsed) {
  const out = [];
  for (const p of parsed.paths) for (const s of p.steps) if (s.kind === 'include') out.push({ usecase: s.usecase, path: p.key, branch: p.id, n: s.n, at: includeAt(parsed, p, s), text: s.text, mark: s.mark, via: s.via, line: s.line });
  return out;
}

const GRAPH = new WeakMap();
/**
 * 包含圖（記憶體，從文檔重建）：edges 是所有已發布版本（不含已廢止）和草稿的包含；
 * pubChildren / pubParents 只算已發布版本（生效的包含）。按用例文檔的 etag 快取。
 */
export function usecaseGraph(lib) {
  const docs = [...lib.docs.values()].filter(d => isUsecaseDoc(lib, d));
  const sig = docs.map(d => `${d.id}:${d.pub?.etag || ''}:${d.draft?.etag || ''}`).join('|');
  const hit = GRAPH.get(lib);
  if (hit && hit.sig === sig) return hit;
  const edges = [];
  const pubChildren = new Map();
  const pubParents = new Map();
  const draftChildren = new Map();
  const push = (map, k, e) => { if (!map.has(k)) map.set(k, []); map.get(k).push(e); };
  for (const d of docs) {
    for (const side of ['pub', 'draft']) {
      const e = d[side];
      if (!e || (side === 'pub' && e.meta.status === '已廢止')) continue;
      for (const inc of includesOf(parsedOf(e))) {
        const edge = { from: d.id, to: inc.usecase, side, ...inc };
        edges.push(edge);
        if (side === 'pub') { push(pubChildren, d.id, edge); push(pubParents, inc.usecase, edge); } else push(draftChildren, d.id, edge);
      }
    }
  }
  const out = { sig, edges, pubChildren, pubParents, draftChildren };
  GRAPH.set(lib, out);
  return out;
}

/** 直接的子用例 ID。overlay：Map<文檔 ID, 子用例 ID[]>，用正在保存或發布的草稿代替它已發布的包含。 */
export function childIdsOf(g, id, overlay = null) {
  if (overlay?.has(id)) return overlay.get(id);
  return [...new Set((g.pubChildren.get(id) || []).map(e => e.to))];
}
/** 直接的父用例 ID（生效的包含，加上 overlay 裡的草稿）。 */
export function parentIdsOf(g, id, overlay = null) {
  const out = new Set((g.pubParents.get(id) || []).map(e => e.from).filter(f => !overlay?.has(f)));
  if (overlay) for (const [from, kids] of overlay) if (kids.includes(id)) out.add(from);
  return [...out];
}

/** 從 start 沿包含走下去又回到 start 時，返回那條鏈 [start, …, start]；沒有循環返回 null。 */
export function findCycle(g, start, overlay = null) {
  const seen = new Set();
  const dfs = (node, chain) => {
    for (const c of childIdsOf(g, node, overlay)) {
      if (c === start) return [...chain, c];
      if (seen.has(c)) continue;
      seen.add(c);
      const r = dfs(c, [...chain, c]);
      if (r) return r;
    }
    return null;
  };
  return dfs(start, [start]);
}

/** 從 id 往下的最長鏈 [id, 子, 孫, …]；碰到環就停。 */
export function longestDown(g, id, overlay = null, memo = new Map(), onStack = new Set()) {
  if (memo.has(id)) return memo.get(id);
  onStack.add(id);
  let best = [];
  for (const c of childIdsOf(g, id, overlay)) {
    if (onStack.has(c)) continue;
    const p = longestDown(g, c, overlay, memo, onStack);
    if (p.length > best.length) best = p;
  }
  onStack.delete(id);
  const out = [id, ...best];
  memo.set(id, out);
  return out;
}
/** 從最上層走到 id 的最長鏈 [祖, 父, id]。 */
export function longestUp(g, id, overlay = null, memo = new Map(), onStack = new Set()) {
  if (memo.has(id)) return memo.get(id);
  onStack.add(id);
  let best = [];
  for (const pid of parentIdsOf(g, id, overlay)) {
    if (onStack.has(pid)) continue;
    const p = longestUp(g, pid, overlay, memo, onStack);
    if (p.length > best.length) best = p;
  }
  onStack.delete(id);
  const out = [...best, id];
  memo.set(id, out);
  return out;
}
/** 經過 id 的最長包含鏈（上面最高幾層 + 下面最深幾層）；層數就是鏈上的用例數。 */
export function chainThrough(g, id, overlay = null) {
  const up = longestUp(g, id, overlay);
  const down = longestDown(g, id, overlay);
  return [...up.slice(0, -1), ...down];
}
export const NEST_WARN = 3;
export const NEST_MAX = 5;
export const EXPAND_STEPS = 200;

/** 間接包含 id 的用例（往上，按層），每個帶經過的鏈 through（從它的子用例到 id）和它包含那一層的步驟。 */
export function ancestorsOf(lib, id, { max = NEST_MAX } = {}) {
  const g = usecaseGraph(lib);
  const out = [];
  const seen = new Set([id]);
  let level = [{ id, through: [] }];
  for (let depth = 1; depth <= max && level.length; depth++) {
    const next = [];
    for (const cur of level) {
      const byParent = new Map();
      for (const e of g.pubParents.get(cur.id) || []) { if (!byParent.has(e.from)) byParent.set(e.from, []); byParent.get(e.from).push(e); }
      for (const [from, list] of byParent) {
        if (seen.has(from)) continue;
        seen.add(from);
        const through = [cur.id, ...cur.through];
        out.push({ id: from, depth, through, edges: list });
        next.push({ id: from, through });
      }
    }
    level = next;
  }
  return out;
}

/** 介面雜湊：入口種類、入口、結果三個欄位規範化後的 SHA-1 前 8 位（§5.3）。 */
export function contractOf(meta) {
  const f = meta?.fields || {};
  const norm = v => String(v ?? '').replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha1').update([f.entry, f.trigger, f.result].map(norm).join('\n')).digest('hex').slice(0, 8);
}
/** 最近一次重大修訂的版本號；從未重大修訂時為 null（老文檔沒有這個欄位，按從未重大修訂處理）。 */
export const lastMajorOf = meta => { const n = Number(meta?.lastMajor); return Number.isInteger(n) && n > 0 ? n : null; };
/** 已發布版本 includes 裡記下的某個子用例（同一子用例出現多次時取第一條）。 */
export const recordOf = (meta, id) => (Array.isArray(meta?.includes) ? meta.includes.find(x => x && x.id === id) : null) || null;

export const INCLUDE_STATES = ['ok', 'followed', 'changed', 'unrecorded', 'unpublished', 'obsolete', 'missing', 'not_usecase', 'cycle'];
const STATE_TEXT = { ok: tk('正常'), followed: tk('已跟隨'), changed: tk('子用例已變更'), unrecorded: tk('未記錄審閱版本'), unpublished: tk('候選（未發布）'), obsolete: tk('已廢止'), missing: tk('不存在'), not_usecase: tk('不是用例'), cycle: tk('循環') };
export const includeStateText = state => tr(STATE_TEXT[state] || state);

/**
 * 一條包含的狀態（§6.3）：比較父用例已發布版本 includes 裡記下的（record）和子用例現在的。
 * 返回 { id, state, title, version, status, recorded, lastMajor, contractChanged, replacedBy }。
 */
export function includeState(lib, childId, record = null) {
  const d = lib.docs.get(childId);
  if (!d) return { id: childId, state: 'missing', title: null, version: null };
  const head = lib.head(d);
  if (!isUsecaseDoc(lib, d, head)) return { id: childId, state: 'not_usecase', title: head.meta.title, version: null };
  const recorded = record ? { version: record.version ?? null, contract: record.contract || null, ...(record.confirmedBy ? { confirmedBy: record.confirmedBy, confirmedAt: record.confirmedAt || null } : {}) } : null;
  if (!d.pub) return { id: childId, state: 'unpublished', title: d.draft?.meta.title || null, version: null, status: d.draft?.meta.status || null, recorded };
  const m = d.pub.meta;
  const version = Number(m.version) || null;
  const base = { id: childId, title: m.title, version, status: m.status, recorded, lastMajor: lastMajorOf(m) };
  if (m.status === '已廢止') return { ...base, state: 'obsolete', replacedBy: m.replacedBy || null };
  if (!recorded) return { ...base, state: 'unrecorded' };
  // 記下時還是候選：子用例發布後，父用例要確認它的假設
  if (recorded.version === null) return { ...base, state: 'changed', contractChanged: false, wasCandidate: true };
  if (recorded.version === version) return { ...base, state: 'ok' };
  const contractChanged = !!recorded.contract && recorded.contract !== contractOf(m);
  const majorSince = base.lastMajor !== null && base.lastMajor > recorded.version;
  return { ...base, state: contractChanged || majorSince ? 'changed' : 'followed', contractChanged, majorSince };
}

/** 發布時寫進 includes 的記錄：每個包含步驟的子用例、當前版本和介面雜湊（候選的版本為 null）。 */
export function includeRecords(lib, parsed) {
  const out = [];
  const seen = new Set();
  for (const inc of includesOf(parsed)) {
    const key = `${inc.usecase}|${inc.at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const d = lib.docs.get(inc.usecase);
    const pub = d?.pub && d.pub.meta.status !== '已廢止' ? d.pub.meta : null;
    out.push({ id: inc.usecase, at: inc.at, version: pub ? Number(pub.version) || null : null, ...(pub ? { contract: contractOf(pub) } : {}) });
  }
  return out;
}

/** 用例主路徑經過的系統（按出現順序；包含步驟展開子用例的主路徑，最多 5 層）：ref 框跨過的泳道。 */
export function mainSystemsOf(lib, id, depth = 0, seen = new Set()) {
  if (depth > NEST_MAX || seen.has(id)) return [];
  seen.add(id);
  const e = readableEntry(lib, id);
  if (!e) return [];
  const out = [];
  for (const s of parsedOf(e).paths.find(p => p.key === 'main')?.steps || []) {
    for (const sid of s.kind === 'include' ? mainSystemsOf(lib, s.usecase, depth + 1, new Set(seen)) : [s.system]) if (sid && !out.includes(sid)) out.push(sid);
  }
  return out;
}

/** 子用例主路徑的第一步、最後一步（是包含步驟時往下找，最多 5 層）：U6 連續性、時序圖和沉澱用。 */
export function edgeStepOf(lib, id, which = 'first', depth = 0, seen = new Set()) {
  if (depth > NEST_MAX || seen.has(id)) return null;
  seen.add(id);
  const e = readableEntry(lib, id);
  if (!e) return null;
  const main = parsedOf(e).paths.find(p => p.key === 'main');
  const s = which === 'first' ? main?.steps[0] : main?.steps[main.steps.length - 1];
  if (!s) return null;
  if (s.kind === 'include') return edgeStepOf(lib, s.usecase, which, depth + 1, seen);
  return s;
}

// ---------------------------------------------------------------- 讀：文檔頁、用例卡
const subjectBrief = (st, id) => { const s = st.subjects.get(id); return s ? { id, name: s.name, type: s.type, level: s.type === '別名' ? null : st.subjectLevel(s) } : { id, missing: true }; };
const objectBrief = (st, id) => { const o = st.objects.get(id); return o ? { id, name: o.name, kind: o.kind, locator: o.locator || null, status: o.status } : { id, missing: true }; };
const itemBrief = (st, x) => (x.id ? (kindOfId(x.id) === 'object' ? { ...objectBrief(st, x.id), ref: 'object' } : { ...subjectBrief(st, x.id), ref: kindOfId(x.id) }) : { locator: x.locator, label: locatorLabel(x.locator) });

/** 代碼引用的詳情：倉庫、路徑、符號、網頁鏈接、升格的客體。 */
export function codeRefInfo(store, raw, repos = codeRepos(store)) {
  const l = parseLocator(raw);
  const o = l.error ? null : findCodeObject(store, l.locator);
  return { locator: l.locator, scheme: l.scheme, repo: l.repo || l.app || null, path: l.path || null, symbol: l.symbol || l.name || l.topic || null, label: l.error ? l.locator : locatorLabel(l), url: l.error ? null : codeUrl(store, l, repos), object: o ? { id: o.id, name: o.name, kind: o.kind } : null, error: l.error || null, registered: !l.repo || repos.some(r => r.name === l.repo) };
}

/**
 * 包含步驟的子用例摘要：名稱、版本、狀態（對照 records）、結果、經過的系統、步數、分支、標記、讀卡地址。
 * drafts 為 false 時不給候選子用例的草稿內容（讀者看不到草稿）。
 */
export function childBrief(lib, id, { records = null, drafts = false } = {}) {
  const st = lib.store;
  const state = includeState(lib, id, Array.isArray(records) ? records.find(x => x && x.id === id) || null : null);
  const d = lib.docs.get(id);
  const e = !d || !isUsecaseDoc(lib, d) ? null : d.pub && d.pub.meta.status !== '已廢止' ? d.pub : !d.pub && drafts ? d.draft : null;
  const out = { ...state, side: e ? (e === d.pub ? 'published' : 'draft') : null, trace: `/api/v1/usecases/${id}/trace` };
  if (!e) return out;
  const parsed = parsedOf(e);
  const main = parsed.paths.find(p => p.key === 'main');
  const f = e.meta.fields || {};
  const systems = mainSystemsOf(lib, id);
  return {
    ...out, title: e.meta.title, summary: e.meta.summary || null, entry: f.entry || null, trigger: f.trigger || null, result: f.result || null,
    systems: systems.map(sid => subjectBrief(st, sid)), steps: main?.steps.length || 0, branches: parsed.paths.length - (main ? 1 : 0),
    branchList: parsed.paths.filter(p => p.key !== 'main').map(p => ({ id: p.id, name: p.name, from: p.from, untraced: p.steps.filter(x => x.mark === 'untraced').length })),
    marks: countMarks(parsed), includes: includesOf(parsed).length
  };
}

/** 解析好的路徑，主體、客體帶名稱，代碼引用帶詳情：文檔頁渲染步驟和時序圖用。包含步驟帶子用例摘要（records 是父用例記下的 includes）。 */
export function resolvedPaths(lib, parsed, { records = null, drafts = false } = {}) {
  const st = lib.store;
  const repos = codeRepos(st);
  return parsed.paths.map(p => ({
    key: p.key, id: p.id, name: p.name, heading: p.heading, from: p.from, ...(p.then ? { then: p.then } : {}),
    steps: p.steps.map(s => (s.kind === 'include' ? {
      kind: 'include', n: s.n, line: s.line, text: s.text, mark: s.mark, markNote: s.markNote, system: null,
      via: s.via ? { type: s.via.type, through: s.via.through, from: s.via.from ? subjectBrief(st, s.via.from) : null, throughRef: s.via.throughRef ? objectBrief(st, s.via.throughRef) : null } : null,
      usecase: childBrief(lib, s.usecase, { records, drafts }), code: [], reads: [], writes: [], rules: [], config: [], notes: s.notes
    } : {
      kind: 'step', n: s.n, line: s.line, text: s.text, mark: s.mark, markNote: s.markNote,
      system: s.system ? subjectBrief(st, s.system) : null,
      via: s.via ? { type: s.via.type, through: s.via.through, from: s.via.from ? subjectBrief(st, s.via.from) : null, throughRef: s.via.throughRef ? objectBrief(st, s.via.throughRef) : null } : null,
      code: s.code.map(l => codeRefInfo(st, l, repos)),
      reads: s.reads.map(x => itemBrief(st, x)), writes: s.writes.map(x => itemBrief(st, x)),
      rules: s.rules.map(id => (kindOfId(id) === 'subject' ? subjectBrief(st, id) : { id, ref: kindOfId(id) })),
      config: s.config.map(x => itemBrief(st, x)), notes: s.notes
    }))
  }));
}

/** 場景：發起方帶名稱，步驟仍是編號（對照 paths）；problems 是這個場景寫法上的錯誤，頁面據此提示、改看步驟。 */
export function resolvedScenarios(lib, parsed) {
  return parsed.scenarios.map(s => ({
    name: s.name, note: s.note, line: s.line, problems: s.problems,
    requests: s.requests.map(r => ({ ...r, via: r.via ? { type: r.via.type, through: r.via.through, from: r.via.from ? (r.via.from.id ? subjectBrief(lib.store, r.via.from.id) : { name: r.via.from.name }) : null } : null }))
  }));
}

/**
 * 文檔頁的用例部分（GET /docs/:id 的 usecase）。drafts：讀者能不能看草稿（候選子用例的內容）。
 * records：包含步驟對照的審閱記錄，預設是已發布版本 front matter 的 includes；讀歷史版本時傳該版本的記錄（沒有記錄時傳 null）。
 * historical：讀歷史版本時給 { version, current }——路徑、規則、已知未知、步數和包含步驟按 entry；
 * 被誰包含、間接父用例、包含鏈、子用例展開仍是當前狀態（docs/design/usecase-review.md §5）。
 */
export function usecaseView(lib, doc, entry, { drafts = false, records, historical = null } = {}) {
  const parsed = parsedOf(entry);
  const recs = records !== undefined ? records : doc.pub?.meta.includes || null;
  return { paths: resolvedPaths(lib, parsed, { records: recs, drafts }), scenarios: resolvedScenarios(lib, parsed), ...(parsed.scenarioText ? { scenarioText: true } : {}), stats: pathStats(lib, parsed, { docId: doc.id }), constraints: parsed.constraints, unknowns: parsed.unknowns, sections: parsed.sections, ...nestingView(lib, doc, parsed, { drafts, records: recs }), ...(historical ? { historical } : {}) };
}

/** 包含本用例的已發布用例（直接），每個帶在哪一步、按哪一版審閱、狀態（從父用例看）。 */
export function parentsOf(lib, id) {
  const g = usecaseGraph(lib);
  const byParent = new Map();
  for (const e of g.pubParents.get(id) || []) { if (!byParent.has(e.from)) byParent.set(e.from, []); byParent.get(e.from).push(e); }
  return [...byParent].map(([pid, edges]) => {
    const pm = lib.docs.get(pid)?.pub?.meta;
    const stt = includeState(lib, id, recordOf(pm, id));
    return { id: pid, title: pm?.title || pid, version: pm?.version ?? null, at: edges.map(e => e.at), path: edges[0].path, branch: edges[0].branch, n: edges[0].n, state: stt.state, recorded: stt.recorded, contractChanged: !!stt.contractChanged };
  });
}

/**
 * 嵌套部分（文檔頁和 GET /usecases/{id}/includes 共用）：includes 下層（本版本的包含步驟和狀態）、includedBy 上層、
 * indirectParents 間接包含本用例的、chain 經過本用例的最長包含鏈、children 展開用的子用例路徑（最多 5 層、合計 200 步）。
 */
export function nestingView(lib, doc, parsed, { drafts = false, records } = {}) {
  const g = usecaseGraph(lib);
  const src = records !== undefined ? records : doc.pub?.meta.includes;
  const recs = Array.isArray(src) ? src : null;
  const includes = includesOf(parsed).map(inc => ({ at: inc.at, path: inc.path, branch: inc.branch, n: inc.n, mark: inc.mark, ...includeState(lib, inc.usecase, recs ? recs.find(x => x && x.id === inc.usecase && x.at === inc.at) || recordOf({ includes: recs }, inc.usecase) : null) }));
  const includedBy = parentsOf(lib, doc.id);
  const indirectParents = ancestorsOf(lib, doc.id).filter(a => a.depth > 1).map(a => ({ id: a.id, title: lib.docs.get(a.id)?.pub?.meta.title || a.id, version: lib.docs.get(a.id)?.pub?.meta.version ?? null, through: a.through.slice(0, -1) }));
  const overlay = new Map([[doc.id, [...new Set(includes.map(x => x.id))]]]);
  const up = longestUp(g, doc.id, overlay);
  const down = longestDown(g, doc.id, overlay);
  const children = {};
  let total = 0;
  let truncated = false;
  let level = [...new Set(includes.map(x => x.id))];
  const seen = new Set([doc.id]);
  for (let depth = 1; depth <= NEST_MAX && level.length; depth++) {
    const next = [];
    for (const cid of level) {
      if (seen.has(cid)) continue;
      seen.add(cid);
      const d = lib.docs.get(cid);
      const e = d && isUsecaseDoc(lib, d) ? (d.pub && d.pub.meta.status !== '已廢止' ? d.pub : !d.pub && drafts ? d.draft : null) : null;
      if (!e) continue;
      const cp = parsedOf(e);
      const n = cp.paths.reduce((acc, p) => acc + p.steps.length, 0);
      if (total + n > EXPAND_STEPS) { truncated = true; continue; }
      total += n;
      children[cid] = { id: cid, title: e.meta.title, side: e === d.pub ? 'published' : 'draft', version: e === d.pub ? e.meta.version ?? null : null, depth, paths: resolvedPaths(lib, cp, { records: e === d.pub ? e.meta.includes || null : null, drafts }), sections: cp.sections };
      for (const inc of includesOf(cp)) next.push(inc.usecase);
    }
    level = next;
  }
  return { includes, includedBy, indirectParents, chain: { levels: up.length + down.length - 1, above: up.length - 1, below: down.length - 1, ids: [...up.slice(0, -1), ...down] }, children, ...(truncated ? { truncated: true } : {}) };
}

const levelText = lvl => (lvl === 'L0' ? 'L0' : lvl === 'L1' ? tr('L1 未驗證') : lvl === 'L2' ? tr('L2 只作線索') : lvl || '');

/** 用例卡裡的子用例摘要（JSON 的 usecase）：§10.1。 */
function cardChild(b) {
  return {
    id: b.id, title: b.title, version: b.version ?? null, status: b.status || null, state: b.state,
    reviewed: b.recorded ? { version: b.recorded.version, contractChanged: !!b.contractChanged, lastMajor: b.lastMajor ?? null, ...(b.recorded.confirmedBy ? { confirmedBy: b.recorded.confirmedBy, confirmedAt: b.recorded.confirmedAt } : {}) } : null,
    ...(b.replacedBy ? { replacedBy: b.replacedBy } : {}),
    result: b.result || null, systems: (b.systems || []).map(x => ({ id: x.id, name: x.name || null })), steps: b.steps ?? null, branches: b.branches ?? null, marks: b.marks || null, trace: b.trace
  };
}

/** 展開一個子用例（用例卡）：主路徑的步驟帶顯示編號 2.1、2.2；子用例的分支只列名稱。碰到環、超過預算就停。 */
function expandForCard(lib, id, { prefix, level, maxLevel, budget, stack }) {
  if (stack.includes(id)) return { cycle: true, chain: [...stack, id] };
  const e = readableEntry(lib, id, { drafts: false });
  if (!e) return null;
  const parsed = parsedOf(e);
  const main = parsed.paths.find(p => p.key === 'main');
  const n = main?.steps.length || 0;
  if (budget.steps + n > EXPAND_STEPS) { budget.truncated = true; return { truncated: true, trace: `/api/v1/usecases/${id}/trace` }; }
  budget.steps += n;
  const [rp] = resolvedPaths(lib, { ...parsed, paths: main ? [main] : [] }, { records: e.meta.includes || null });
  const path = rp || { key: 'main', steps: [] };
  path.steps = path.steps.map(st => ({ ...st, label: `${prefix}.${st.n}`, ...(st.kind === 'include' ? { usecase: cardChild(st.usecase) } : {}) }));
  for (const st of path.steps) if (st.kind === 'include' && level < maxLevel) { const x = expandForCard(lib, st.usecase.id, { prefix: st.label, level: level + 1, maxLevel, budget, stack: [...stack, id] }); if (x) st.expanded = x; }
  return { id, version: e.meta.version ?? null, cite: `〔${id}§${parsed.sections.main?.heading || UC_SECTIONS.main[0]}·n·v${e.meta.version}〕`, paths: [path], branches: parsed.paths.filter(p => p.key !== 'main').map(p => ({ id: p.id, name: p.name, from: p.from, untraced: p.steps.filter(x => x.mark === 'untraced').length })) };
}

/** 展開了的子用例裡的步驟（遞歸），每個帶來自哪個子用例：合併規則和詞彙用。 */
function expandedSteps(paths, out = []) {
  for (const p of paths || []) for (const s of p.steps) if (s.expanded?.paths) {
    for (const cs of s.expanded.paths.flatMap(x => x.steps)) out.push({ step: cs, from: s.expanded.id });
    expandedSteps(s.expanded.paths, out);
  }
  return out;
}

/**
 * 用例卡（GET /usecases/{id}/trace）：服務端解析文檔，再加上引用到的知識（名稱、定義、規則的斷言和層級）。
 * depth：summary 概況；path 加主路徑；full 加分支、規則與約束、詞彙、相關用例、用例層級、已知未知。
 * expand：包含步驟給什麼（§10.1）。0 只給子用例摘要和讀卡地址；1 內聯子用例的主路徑；all 遞歸展開，最多 5 層、200 步。
 */
export function traceCard(lib, doc, { depth = 'full', side = 'pub', expand = '0' } = {}) {
  const st = lib.store;
  const e = side === 'draft' ? doc.draft : doc.pub;
  if (!e) throw new RuleError(side === 'draft' ? tr('{id} 沒有草稿或修訂', { id: doc.id }) : tr('{id} 還沒有發布：加 draft=1 讀草稿', { id: doc.id }), 404, 'not_found');
  const m = e.meta;
  const parsed = parsedOf(e);
  const records = doc.pub?.meta.includes || null;
  const paths = resolvedPaths(lib, parsed, { records, drafts: false });
  const main = paths.find(p => p.key === 'main');
  const marks = countMarks(parsed);
  const mainMarks = countMarks({ paths: parsed.paths.filter(p => p.key === 'main') });
  const branchMarks = countMarks({ paths: parsed.paths.filter(p => p.key !== 'main') });
  const f = m.fields || {};
  const pub = doc.pub?.meta;
  // 子用例：每個只算一次（同一個子用例可以出現在好幾步）
  const childMap = new Map();
  for (const p of paths) for (const s of p.steps) if (s.kind === 'include' && !childMap.has(s.usecase.id)) childMap.set(s.usecase.id, s.usecase);
  const children = [...childMap.values()];
  const card = {
    id: doc.id, title: m.title, side: side === 'draft' ? 'draft' : 'published', status: lib.statusOf(doc), version: side === 'draft' ? null : m.version ?? null,
    summary: m.summary || null, folder: lib.folderOf(doc),
    actor: f.actor || null, entry: f.entry || null, trigger: f.trigger || null, goal: f.goal || null, result: f.result || null,
    process: f.process ? subjectBrief(st, f.process) : null,
    trust: {
      reviewed: side !== 'draft' && !!pub, version: pub?.version ?? null, publishedBy: pub?.change?.publishedBy?.name || pub?.change?.publishedBy?.id || null, publishedAt: pub?.change?.publishedAt || null,
      nextReview: pub?.review?.nextAt || null, steps: main?.steps.length || 0, branches: paths.length - (main ? 1 : 0), scenarios: parsed.scenarios.length, untraced: marks.untraced, guess: marks.guess,
      mainUntraced: mainMarks.untraced, mainGuess: mainMarks.guess, branchUntraced: branchMarks.untraced, branchGuess: branchMarks.guess,
      includes: children.length ? { total: children.length, changed: children.filter(c => c.state === 'changed').length, unpublished: children.filter(c => c.state === 'unpublished').length, broken: children.filter(c => ['obsolete', 'missing', 'not_usecase'].includes(c.state)).length, items: children.map(cardChild) } : null
    },
    cite: side === 'draft' ? null : `〔${doc.id}§${parsed.sections.main?.heading || UC_SECTIONS.main[0]}·n·v${m.version}〕`,
    expand: ['1', 'all'].includes(String(expand)) ? String(expand) : '0'
  };
  if (depth === 'summary') return card;
  // 包含步驟：子用例摘要；expand 時內聯子用例的主路徑
  const budget = { steps: 0, truncated: false };
  const maxLevel = card.expand === 'all' ? NEST_MAX : 1;
  const withChildren = list => list.map(p => ({
    ...p,
    steps: p.steps.map(s => {
      if (s.kind !== 'include') return s;
      const out = { ...s, usecase: cardChild(s.usecase) };
      if (card.expand !== '0' && !['unpublished', 'obsolete', 'missing', 'not_usecase'].includes(s.usecase.state)) {
        const x = expandForCard(lib, s.usecase.id, { prefix: p.key === 'main' ? String(s.n) : `${p.id || p.key}·${s.n}`, level: 1, maxLevel, budget, stack: [doc.id] });
        if (x) out.expanded = x;
      }
      return out;
    })
  }));
  card.paths = withChildren(depth === 'path' ? (main ? [main] : []) : paths);
  // 場景：每次請求實際走了哪幾步（步驟帶系統和一句話，不用回頭對照編號）；分支是備選，不是先後順序
  const ix = stepIndex(paths);
  card.scenarios = resolvedScenarios(lib, parsed).map(({ line, ...x }) => ({
    ...x,
    requests: x.requests.map(({ line: _, ...r }) => ({ ...r, steps: r.steps.map(k => { const hit = ix.get(k.replace(/\?$/, '')); return hit ? { ref: k, system: hit.s.kind === 'include' ? null : hit.s.system ? { id: hit.s.system.id, name: hit.s.system.name || null } : null, ...(hit.s.kind === 'include' ? { usecase: { id: hit.s.usecase.id, title: hit.s.usecase.title } } : {}), text: hit.s.text } : { ref: k, missing: true }; }) }))
  }));
  if (budget.truncated) card.truncated = true;
  if (depth === 'path') return card;
  const fromChildren = expandedSteps(card.paths);
  // 規則與約束：步驟引用的規則主體的斷言（帶層級），加上本用例「規則與約束」章節；展開時合併子用例的，標來自哪個子用例
  const ruleFrom = new Map();
  for (const id of parsed.paths.flatMap(p => p.steps.flatMap(s => s.rules)).filter(x => kindOfId(x) === 'subject')) if (!ruleFrom.has(id)) ruleFrom.set(id, null);
  for (const { step, from } of fromChildren) for (const r of step.rules || []) if (r.id && kindOfId(r.id) === 'subject' && !ruleFrom.has(r.id)) ruleFrom.set(r.id, from);
  card.rules = [...ruleFrom].map(([id, from]) => {
    const s = st.subjects.get(id);
    if (!s) return { subject: { id, missing: true }, assertions: [], ...(from ? { from } : {}) };
    return { subject: subjectBrief(st, id), assertions: s.assertions.filter(a => a.validity.level !== 'E1').map(a => ({ id: a.id, type: a.type, content: a.content, level: a.validity.level, usage: LEVEL_INFO[a.validity.level]?.usage || null })), ...(from ? { from } : {}) };
  });
  card.constraints = parsed.constraints.map(c => ({
    text: c.text.replace(REF_G, (all, id) => (st.subjects.get(id)?.name ? `${st.subjects.get(id).name}（${id}）` : id)),
    refs: c.refs.map(id => {
      const k = kindOfId(id);
      if (k === 'assertion') { try { const r = st.getItem(id); return { id, kind: k, content: r.item.content, level: r.item.validity.level, subject: subjectBrief(st, r.subject.id) }; } catch { return { id, kind: k, missing: true }; } }
      return k === 'subject' ? { ...subjectBrief(st, id), kind: k } : { id, kind: k };
    })
  }));
  // 本用例沉澱的斷言（證據是本用例的客體、sourceRef 指向本文檔）
  const objectId = pub?.objectId || null;
  card.settled = objectId ? lib.impactOf(objectId).filter(x => x.kind === 'assertion').map(x => ({ id: x.id, content: x.content, level: x.level, subject: x.subject, sourceRef: x.sourceRef })) : [];
  // 章節裡的約束已經沉澱為斷言時，標上那條斷言（讀者按它的層級判斷）
  for (const c of card.constraints) {
    const same = card.settled.find(a => normText(a.content) === normText(c.text));
    if (same) c.assertion = { id: same.id, level: same.level };
  }
  // 詞彙：讀寫的業務對象和指標，帶定義和綁定的代碼符號、表字段；展開時合併子用例的
  const termFrom = new Map();
  for (const id of parsed.paths.flatMap(p => p.steps.flatMap(s => [...s.reads, ...s.writes].map(x => x.id).filter(x => x && kindOfId(x) === 'subject')))) if (!termFrom.has(id)) termFrom.set(id, null);
  for (const { step, from } of fromChildren) for (const x of [...(step.reads || []), ...(step.writes || [])]) if (x.id && kindOfId(x.id) === 'subject' && !termFrom.has(x.id)) termFrom.set(x.id, from);
  card.glossary = [...termFrom].map(([id, from]) => {
    const s = st.subjects.get(id);
    if (!s) return { id, missing: true };
    const code = s.bindings.filter(b => b.validity.level !== 'E1').map(b => st.objects.get(b.objectId)).filter(o => o && o.category === '數字' && ['表字段', '代碼符號', '數據表'].includes(o.kind)).map(o => ({ id: o.id, name: o.name, kind: o.kind, locator: o.locator }));
    return { id, name: s.name, type: s.type, definition: s.definition || null, code, ...(from ? { from } : {}) };
  });
  // 相關用例：related 裡的用例（子用例在「用例層級」裡，不重複），加上和本用例共用代碼引用的已發布用例
  const index = usecaseIndex(lib);
  const mine = new Set(index.entries.filter(x => x.docId === doc.id && x.side === (side === 'draft' ? 'draft' : 'pub')).map(x => x.locator));
  const related = new Map();
  const nested = new Set([...childMap.keys(), ...parentsOf(lib, doc.id).map(x => x.id)]);
  for (const rid of m.related || []) { const d = lib.docs.get(rid); if (d?.pub && isUsecaseDoc(lib, d) && !nested.has(rid)) related.set(rid, { id: rid, title: d.pub.meta.title, why: 'related' }); }
  for (const x of index.entries) if (x.docId !== doc.id && x.side === 'pub' && mine.has(x.locator) && !related.has(x.docId) && !nested.has(x.docId)) related.set(x.docId, { id: x.docId, title: x.title, why: 'code', locator: x.locator });
  card.related = [...related.values()].slice(0, 20);
  // 用例層級：上層（包含本用例的）、下層（本用例包含的）
  card.hierarchy = {
    up: parentsOf(lib, doc.id).map(x => ({ id: x.id, title: x.title, version: x.version, at: x.at })),
    down: includesOf(parsed).map(inc => ({ id: inc.usecase, title: childMap.get(inc.usecase)?.title || null, at: inc.at, version: childMap.get(inc.usecase)?.version ?? null, state: childMap.get(inc.usecase)?.state || null }))
  };
  card.unknowns = parsed.unknowns.map(u => u.text);
  return card;
}

const STATE_NOTE = {
  changed: c => (c.reviewed?.version ? tr('〈子用例已變更：本用例按 v{from} 審閱，現在是 v{to}；這一步前後的假設以子用例卡為準〉', { from: c.reviewed.version, to: c.version }) : tr('〈子用例已變更：本用例發布時它還是候選；這一步前後的假設以子用例卡為準〉')),
  unpublished: () => tr('〈候選：子用例還沒有發布，按〈未追蹤〉處理〉'),
  obsolete: c => (c.replacedBy ? tr('〈子用例已廢止，替代者是 {id}〉', { id: c.replacedBy }) : tr('〈子用例已廢止〉')),
  missing: () => tr('〈子用例不存在〉'),
  not_usecase: () => tr('〈引用的不是用例〉')
};

/** 場景的文字版：用例卡和試寫的 preview 共用。 */
export function scenarioLines(scenarios) {
  const sep = tr('、');
  const out = [];
  for (const s of scenarios) {
    out.push(`### ${s.name}`);
    if (s.note) out.push(s.note);
    s.requests.forEach((r, i) => {
      const via = [r.via?.type, r.via?.through].filter(Boolean).join(' ');
      out.push(`${i + 1}. ${r.name}${r.time ? `（${r.time}）` : ''} [${r.via?.from ? `${r.via.from.name || r.via.from.id} → ` : ''}${via || '?'}]`);
      out.push(`   ${tr('走：{v}', { v: r.steps.map(x => (x.missing ? tr('{ref}（不存在）', { ref: x.ref }) : `${x.ref} ${x.system ? `${x.system.name || x.system.id}：` : ''}${x.text}`)).join(' → ') || '—' })}`);
      out.push(`   ${[isSync(r.via?.type) ? tr('返回：{v}', { v: r.result || '—' }) : tr('處理結果：{v}', { v: r.result || '—' }), r.state ? (r.done ? tr('業務已完結：{v}', { v: r.state }) : tr('請求結束，業務還沒完結：{v}', { v: r.state })) : null].filter(Boolean).join('｜')}`);
      if (r.note) out.push(`   ${tr('說明：{v}', { v: r.note })}`);
    });
    if (s.problems?.length) out.push(tr('這個場景的寫法有問題，只作參考：{v}', { v: s.problems.join(sep) }));
  }
  return out;
}

/** 用例卡的 Markdown（格式見設計稿 §11.2；包含步驟見 usecase-nesting.md §10.1）。 */
export function traceMarkdown(card) {
  const L1 = [];
  const nm = x => (!x ? '' : x.missing ? x.id : `${x.name}（${x.id}）`);
  const sep = tr('、');
  L1.push(`# ${tr('用例：{title}（{id}）', { title: card.title, id: card.id })}`);
  L1.push('');
  L1.push([card.actor ? tr('參與者：{v}', { v: card.actor }) : null, card.trigger ? tr('入口：{v}', { v: card.trigger }) : null, card.process ? tr('所屬流程：{v}', { v: nm(card.process) }) : null].filter(Boolean).join('｜'));
  if (card.goal) L1.push(tr('目標：{v}', { v: card.goal }));
  if (card.result) L1.push(tr('結果：{v}', { v: card.result }));
  const tr0 = card.trust;
  const reviewed = tr0.reviewed ? tr('已發布 v{v}，{who}審閱（{date}）', { v: tr0.version, who: tr0.publishedBy || '—', date: String(tr0.publishedAt || '').slice(0, 10) }) + (tr0.nextReview ? tr('，下次複審 {date}', { date: tr0.nextReview }) : '') : tr('草稿，未經審閱：只作參考');
  const marksText = (u, g) => (u || g ? [u ? tr('未追蹤 {n}', { n: u }) : null, g ? tr('推測 {n}', { n: g }) : null].filter(Boolean).join(sep) : tr('無推測、無未追蹤'));
  L1.push(tr('可信度：{reviewed}；主路徑 {steps} 步（{marks}）；分支 {branches} 條（{bmarks}）', { reviewed, steps: tr0.steps, marks: marksText(tr0.mainUntraced, tr0.mainGuess), branches: tr0.branches, bmarks: marksText(tr0.branchUntraced, tr0.branchGuess) }) + (tr0.scenarios ? tr('；場景 {n} 個', { n: tr0.scenarios }) : ''));
  const childShort = c => {
    const v = c.state === 'unpublished' ? tr('草稿') : c.version ? `v${c.version}` : '';
    const note = c.state === 'changed' ? (c.reviewed?.version ? tr('〈已變更：本用例按 v{v} 審閱〉', { v: c.reviewed.version }) : tr('〈已變更：本用例發布時它還是候選〉')) : c.state === 'unpublished' ? tr('〈未追蹤〉') : ['obsolete', 'missing', 'not_usecase'].includes(c.state) ? STATE_NOTE[c.state](c) : '';
    const by = c.reviewed?.confirmedBy ? tr('（{who}確認仍適用）', { who: confirmerText(c.reviewed.confirmedBy) }) : '';
    return `${c.id} ${v}${note}${by}`.replace(/\s+〈/, '〈');
  };
  if (tr0.includes) L1.push(tr('子用例：{list}', { list: tr0.includes.items.map(childShort).join(sep) }));
  if (!card.paths) return `${L1.join('\n')}\n`;
  const markText = s => (s.mark === 'untraced' ? tr('〈未追蹤〉') : s.mark === 'guess' ? tr('〈推測：只作線索〉') : '');
  const stepLines = (s, indent = '') => {
    const num = s.label || s.n;
    if (s.kind === 'include') {
      const c = s.usecase;
      const head = `${indent}${num}. [${tr('子用例 ▸ {title}（{id} {v}）', { title: c.title || c.id, id: c.id, v: c.state === 'unpublished' ? tr('草稿') : c.version ? `v${c.version}` : '—' })}] ${s.text}${markText(s)}`;
      const out = [head];
      const pad = `${indent}   `;
      if (STATE_NOTE[c.state]) out.push(`${pad}${STATE_NOTE[c.state](c)}`);
      if (c.reviewed?.confirmedBy) out.push(`${pad}${tr('已確認仍適用：{who}（{date}）', { who: confirmerText(c.reviewed.confirmedBy), date: String(c.reviewed.confirmedAt || '').slice(0, 10) })}`);
      if (s.via && (s.via.type || s.via.from)) out.push(`${pad}${tr('經：{v}', { v: `${s.via.from ? `${s.via.from.name || s.via.from.id} → ` : ''}${[s.via.type, s.via.through].filter(Boolean).join(' ')}` })}`);
      if (c.result) out.push(`${pad}${tr('結果：{v}', { v: c.result })}`);
      for (const n of s.notes || []) out.push(`${pad}${tr('說明：{v}', { v: n })}`);
      const x = s.expanded;
      if (x?.paths) {
        for (const cs of x.paths.flatMap(p => p.steps)) out.push(stepLines(cs, pad));
        if (x.branches.length) out.push(`${pad}${tr('子用例的分支：{list}', { list: x.branches.map(b => `${b.id} ${b.name}${b.untraced ? tr('〈未追蹤〉') : ''}`).join(tr('；')) })}`);
        out.push(`${pad}${tr('引用子用例的步驟寫{cite}', { cite: x.cite })}`);
      } else {
        if (x?.cycle) out.push(`${pad}${tr('〈循環：{id} 已在上層展開〉', { id: c.id })}`);
        if (x?.truncated) out.push(`${pad}${tr('已截斷：用 GET /usecases/{id}/trace 單獨讀', { id: c.id })}`);
        if (c.state !== 'missing' && c.state !== 'not_usecase') {
          const parts = [c.systems?.length ? tr('經過：{v}', { v: c.systems.map(y => y.name || y.id).join(sep) }) : null, c.steps !== null && c.steps !== undefined ? tr('{n} 步，分支 {b} 條', { n: c.steps, b: c.branches ?? 0 }) + (c.marks?.untraced || c.marks?.guess ? `（${marksText(c.marks.untraced, c.marks.guess)}）` : '') : null, tr('讀卡：GET /usecases/{id}/trace', { id: c.id })].filter(Boolean);
          out.push(`${pad}${parts.join('｜')}`);
        }
      }
      return out.join('\n');
    }
    const head = `${indent}${num}. [${s.system ? s.system.name || s.system.id : '?'}${s.via?.from ? ` ← ${s.via.from.name || s.via.from.id}` : ''}${s.via?.type ? ` · ${s.via.type}${s.via.through ? ` ${s.via.through}` : ''}` : ''}] ${s.text}${markText(s)}`;
    const out = [head];
    const code = s.code.length ? tr('代碼：{v}', { v: s.code.map(c => `${c.label}${c.object ? `（${c.object.id}）` : ''}`).join(sep) }) : null;
    const io = x => (x.locator ? x.locator : nm(x));
    const parts = [s.reads.length ? tr('讀：{v}', { v: s.reads.map(io).join(sep) }) : null, s.writes.length ? tr('寫：{v}', { v: s.writes.map(io).join(sep) }) : null, s.rules.length ? tr('規則：{v}', { v: s.rules.map(nm).join(sep) }) : null, s.config.length ? tr('配置：{v}', { v: s.config.map(x => (x.locator || x.name ? `${x.name || x.locator}${x.id ? `（${x.id}）` : ''}` : x.id)).join(sep) }) : null].filter(Boolean);
    if (code) out.push(`${indent}   ${code}`);
    if (parts.length) out.push(`${indent}   ${parts.join('｜')}`);
    for (const n of s.notes || []) out.push(`${indent}   ${tr('說明：{v}', { v: n })}`);
    return out.join('\n');
  };
  const main = card.paths.find(p => p.key === 'main');
  L1.push('', `## ${tr('主路徑')}`);
  for (const s of main?.steps || []) L1.push(stepLines(s));
  const branches = card.paths.filter(p => p.key !== 'main');
  if (branches.length) {
    L1.push('', `## ${tr('分支')}`, tr('（從同一步分出的分支互斥，按情況只走一條，不是先後順序）'));
    for (const b of branches) {
      L1.push(b.then === 'end' ? tr('{id} {name}（從第 {n} 步，走完結束）', { id: b.id || '', name: b.name, n: b.from ?? '?' }) : b.then ? tr('{id} {name}（從第 {n} 步，走完回到第 {to} 步）', { id: b.id || '', name: b.name, n: b.from ?? '?', to: b.then }) : tr('{id} {name}（從第 {n} 步）', { id: b.id || '', name: b.name, n: b.from ?? '?' }));
      for (const s of b.steps) L1.push(stepLines(s, '   '));
    }
  }
  if (card.scenarios?.length) L1.push('', `## ${tr('場景')}`, tr('（每一條是一次獨立的請求，按這個順序發生；兩次之間沒有請求在執行）'), ...scenarioLines(card.scenarios));
  const fromTag = x => (x.from ? ` ${tr('〔來自 {id}〕', { id: x.from })}` : '');
  if (card.rules) {
    const rows = [];
    for (const r of card.rules) for (const a of r.assertions) rows.push(`- ${nm(r.subject)}：${a.content}（${a.id} ‹${levelText(a.level)}›）${fromTag(r)}`);
    const levelOf = x => `${x.id} ‹${levelText(x.level)}›`;
    for (const c of card.constraints) {
      const cited = [c.assertion, ...c.refs.filter(x => x.kind === 'assertion' && !x.missing)].filter(Boolean);
      rows.push(`- ${tr('本用例：{text}', { text: c.text })}${cited.length ? `（${cited.map(levelOf).join(sep)}）` : ''}`);
    }
    const shown = new Set(card.constraints.map(c => c.assertion?.id).filter(Boolean));
    for (const a of card.settled || []) if (!shown.has(a.id) && !rows.some(r => r.includes(a.id))) rows.push(`- ${tr('本用例：{text}', { text: a.content })}（${levelOf(a)}）`);
    if (rows.length) L1.push('', `## ${tr('規則與約束')}`, ...rows);
  }
  if (card.glossary?.length) {
    L1.push('', `## ${tr('詞彙')}`);
    for (const g of card.glossary) if (!g.missing) L1.push(`- ${g.name}（${g.id}）${g.definition ? `：${g.definition}` : ''}${g.code.length ? tr('。代碼裡：{v}', { v: g.code.map(c => `${c.locator || c.name}（${c.id}）`).join(sep) }) : ''}${fromTag(g)}`);
  }
  if (card.hierarchy && (card.hierarchy.up.length || card.hierarchy.down.length)) {
    L1.push('', `## ${tr('用例層級')}`);
    const atText = at => (Array.isArray(at) ? at : [at]).filter(Boolean).join(sep);
    if (card.hierarchy.up.length) L1.push(`- ${tr('上層：{list}', { list: card.hierarchy.up.map(x => `${x.title}（${x.id}）${atText(x.at)}`).join(tr('；')) })}`);
    if (card.hierarchy.down.length) L1.push(`- ${tr('下層：{list}', { list: card.hierarchy.down.map(x => `${x.title || x.id}（${x.id}${x.state === 'unpublished' ? `，${tr('草稿')}` : ''}）${atText(x.at)}`).join(tr('；')) })}`);
  }
  if (card.related?.length) {
    L1.push('', `## ${tr('相關用例')}`);
    for (const r of card.related) L1.push(`- ${r.title}（${r.id}）${r.why === 'code' ? tr('：共用代碼 {v}', { v: r.locator }) : ''}`);
  }
  const candidates = (card.hierarchy?.down || []).filter(x => x.state === 'unpublished');
  if (card.unknowns?.length || card.trust.untraced || card.trust.guess || candidates.length) {
    L1.push('', `## ${tr('已知未知')}`);
    for (const u of card.unknowns || []) L1.push(`- ${u}`);
    for (const x of candidates) L1.push(`- ${tr('{at} 的子用例 {id} 還是候選，沒有追蹤', { at: x.at, id: x.id })}`);
  }
  return `${L1.join('\n')}\n`;
}

/** 確認人：智能體確認的寫明。 */
export const confirmerText = by => (!by ? '—' : by.kind === 'agent' ? tr('智能體 {name}', { name: by.name || by.id }) : by.name || by.id);

// ---------------------------------------------------------------- 讀：反查、主體上的用例
/**
 * 反查（GET /code/lookup）：按定位、倉庫 + 路徑前綴或關鍵詞查代碼引用索引。
 * 每個命中：經過它的用例和步驟、這些步驟執行的規則（帶層級）、綁定它的主體、以它為證據的知識。
 */
export function lookupCode(lib, { locator, repo, path, q, drafts = false, limit = 50 } = {}) {
  const st = lib.store;
  const index = usecaseIndex(lib);
  const repos = codeRepos(st);
  let hits;
  const ql = String(q || '').trim().toLowerCase();
  if (locator) hits = index.entries.filter(x => x.locator === String(locator).trim());
  else if (repo) hits = index.entries.filter(x => x.repo === repo && (!path || (x.path || '').startsWith(String(path).replace(/^\/+/, ''))));
  else if (ql.length >= 2) hits = index.entries.filter(x => x.locator.toLowerCase().includes(ql) || (x.symbol || '').toLowerCase().includes(ql));
  else throw new RuleError(tr('給 locator、repo（可加 path）或 q（至少 2 個字）'), 400, 'invalid_input');
  if (!drafts) hits = hits.filter(x => x.side === 'pub');
  const groups = new Map();
  for (const x of hits) { if (!groups.has(x.locator)) groups.set(x.locator, []); groups.get(x.locator).push(x); }
  const items = [...groups.entries()].slice(0, Math.min(200, Math.max(1, Number(limit) || 50))).map(([loc, list]) => {
    const info = codeRefInfo(st, loc, repos);
    const usecases = list.map(x => {
      const d = lib.docs.get(x.docId);
      const e = x.side === 'pub' ? d?.pub : d?.draft;
      const parsed = e ? parseUsecase(e.body) : { paths: [] };
      const p = parsed.paths.find(pp => pp.key === x.pathKey);
      const s = p?.steps.find(ss => ss.n === x.n);
      const rules = (s?.rules || []).filter(id => kindOfId(id) === 'subject').map(id => {
        const sub = st.subjects.get(id);
        return { subject: subjectBrief(st, id), assertions: (sub?.assertions || []).filter(a => a.validity.level !== 'E1').map(a => ({ id: a.id, content: a.content, level: a.validity.level })) };
      });
      return { docId: x.docId, title: x.title, side: x.side === 'pub' ? 'published' : 'draft', status: x.status, version: x.version, path: x.pathKey, pathName: x.pathName, branch: x.branchId, n: x.n, role: x.role, text: x.text, system: x.system ? subjectBrief(st, x.system) : null, rules };
    });
    // 間接經過（usecase-nesting.md §8.5）：經子用例包含了直接經過它的用例；through 是經過的鏈
    const indirect = [];
    const seenInd = new Set();
    for (const direct of [...new Set(list.filter(x => x.side === 'pub').map(x => x.docId))]) {
      for (const a of ancestorsOf(lib, direct)) {
        const key = `${a.id}|${a.through.join('>')}`;
        if (seenInd.has(key) || list.some(x => x.docId === a.id && x.side === 'pub')) continue;
        seenInd.add(key);
        const pm = lib.docs.get(a.id)?.pub?.meta;
        indirect.push({ docId: a.id, title: pm?.title || a.id, version: pm?.version ?? null, through: a.through, steps: a.edges.map(e => ({ path: e.path, branch: e.branch, n: e.n, at: e.at, text: e.text })) });
      }
    }
    const obj = info.object ? st.objects.get(info.object.id) : null;
    const bound = obj ? st.bindingsOfObject(obj.id).filter(b => b.binding.validity.level !== 'E1').map(b => ({ bindingId: b.binding.id, subject: st.subjectSummary(b.subject), level: b.binding.validity.level })) : [];
    const evidenceOf = obj ? [...st.allValidityItems()].filter(r => r.kind !== 'binding' && r.item.validity.level !== 'E1' && r.item.validity.evidence.objectIds.includes(obj.id)).map(r => ({ id: r.item.id, kind: r.kind, content: r.kind === 'assertion' ? r.item.content : null, level: r.item.validity.level, subject: st.subjectSummary(r.subject) })) : [];
    return { ...info, usecases, indirect, boundSubjects: bound, evidenceOf };
  });
  return { total: groups.size, items, repo: repo ? repos.find(r => r.name === repo) || null : null };
}

/**
 * 主體上的「經過它的用例」：已發布用例中，哪一步以什麼角色用到它。
 * indirect：再加上經子用例間接經過它的用例（through 是經過的子用例鏈，usecase-nesting.md §10.2）。
 */
export function usecasesForSubject(lib, subjectId, { indirect = false } = {}) {
  const out = [];
  for (const d of lib.docs.values()) {
    if (!d.pub || d.pub.meta.status !== '已發布' || !isUsecaseDoc(lib, d, d.pub)) continue;
    const parsed = parsedOf(d.pub);
    const base = { docId: d.id, title: d.pub.meta.title, version: d.pub.meta.version ?? null, status: d.pub.meta.status };
    if (d.pub.meta.fields?.process === subjectId) out.push({ ...base, path: null, n: null, role: 'process', text: null, system: null });
    for (const p of parsed.paths) for (const s of p.steps) {
      const roles = [];
      if (s.system === subjectId) roles.push('system');
      if (s.via?.from === subjectId) roles.push('caller');
      if (s.reads.some(x => x.id === subjectId)) roles.push('reads');
      if (s.writes.some(x => x.id === subjectId)) roles.push('writes');
      if (s.rules.includes(subjectId)) roles.push('rules');
      for (const role of roles) out.push({ ...base, path: p.key, pathName: p.name, branch: p.id, n: s.n, role, text: s.text, system: s.system ? subjectBrief(lib.store, s.system) : null });
    }
  }
  if (!indirect) return out;
  const direct = new Set(out.map(x => x.docId));
  const seen = new Set();
  for (const row of [...out]) {
    for (const a of ancestorsOf(lib, row.docId)) {
      const key = `${a.id}|${a.through.join('>')}|${row.role}`;
      if (direct.has(a.id) || seen.has(key)) continue;
      seen.add(key);
      const pm = lib.docs.get(a.id)?.pub?.meta;
      if (!pm || pm.status !== '已發布') continue;
      const e = a.edges[0];
      out.push({ docId: a.id, title: pm.title, version: pm.version ?? null, status: pm.status, path: e.path, pathName: null, branch: e.branch, n: e.n, role: row.role, text: e.text, system: row.system, through: a.through, indirect: true });
    }
  }
  return out;
}

// ---------------------------------------------------------------- 沉澱：發布時「可以沉澱的知識」
const shortHash = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 10);
const normText = s => String(s || '').replace(/[\s，。、；：,.;:！!？?（）()「」『』"'“”‘’]/g, '').toLowerCase();

/**
 * 從用例（預設是草稿或修訂，沒有時是已發布版本）找出可以沉澱的知識：已有的只補證據，沒有的才建議新增。
 * 返回 [{ key, kind, action: create|evidence, checked, ... }]；key 在發布時的 settle 裡引用。
 */
export function settleCandidates(lib, doc, { side } = {}) {
  const st = lib.store;
  const e = side === 'pub' ? doc.pub : side === 'draft' ? doc.draft : doc.draft || doc.pub;
  if (!e) return [];
  const parsed = parsedOf(e);
  const objectId = doc.pub?.meta.objectId || null;
  const mainHeading = parsed.sections.main?.heading || UC_SECTIONS.main[0];
  const branchHeading = parsed.sections.branches?.heading || UC_SECTIONS.branches[0];
  const conHeading = parsed.sections.constraints?.heading || UC_SECTIONS.constraints[0];
  const at = (p, s) => (p.key === 'main' ? `${mainHeading}·${s.n}` : `${branchHeading}·${p.id || p.key}·${s.n}`);
  const out = [];
  const seen = new Set();
  const push = c => { if (!seen.has(c.key)) { seen.add(c.key); out.push(c); } };
  const sys = id => { const s = st.subjects.get(id); return s && s.type === '系統' ? s : null; };
  const relCandidate = (type, from, to, where, why, checked) => {
    const existing = [...st.relations.values()].find(r => r.from === from && r.to === to && r.type === type && r.validity.level !== 'E1');
    if (existing && objectId && existing.validity.evidence.objectIds.includes(objectId)) return;
    if (!existing) { try { st.checkRelation({ from, type, to }); } catch { return; } }
    push({ key: `rel:${type}:${from}:${to}`, kind: 'relation', action: existing ? 'evidence' : 'create', itemId: existing?.id || null, level: existing?.validity.level || null, type, from: subjectBrief(st, from), to: subjectBrief(st, to), at: where, why, checked });
  };
  for (const p of parsed.paths) for (const s of p.steps) {
    const where = at(p, s);
    // 包含步驟：子用例裡面的步驟在子用例發布時沉澱，這裡不重複；寫了「經」和「從」時，從的系統依賴子用例第一步的執行系統
    if (s.kind === 'include') {
      const first = edgeStepOf(lib, s.usecase, 'first');
      if (s.via?.from && first?.system && s.via.from !== first.system && sys(s.via.from) && sys(first.system) && s.via.type !== 'job') {
        const [from, to] = s.via.type === 'mq' ? [first.system, s.via.from] : [s.via.from, first.system];
        relCandidate('依賴', from, to, where, s.via.type ? `${s.via.type}${s.via.through ? ` ${s.via.through}` : ''}` : null, true);
      }
      continue;
    }
    // 經：A 經 http / rpc / call 到 B → A 依賴 B；B 經 mq 收到 A 的消息 → B 依賴 A
    if (s.via?.from && s.system && s.via.from !== s.system && sys(s.via.from) && sys(s.system) && s.via.type !== 'job') {
      const [from, to] = s.via.type === 'mq' ? [s.system, s.via.from] : [s.via.from, s.system];
      relCandidate('依賴', from, to, where, s.via.type ? `${s.via.type}${s.via.through ? ` ${s.via.through}` : ''}` : null, true);
    }
    // 寫：系統 S 寫業務對象 X → S 產出 X（只在 S 是 X 的建立者時勾，預設不勾）
    if (sys(s.system)) for (const x of s.writes) {
      const target = x.id && st.subjects.get(x.id);
      if (target?.type === '業務對象') relCandidate('產出', s.system, x.id, where, null, false);
    }
    // 規則 + 代碼：規則主體的斷言以這一步的代碼符號為證據（升格客體）
    const loc = s.code.map(parseLocator).find(l => !l.error && l.scheme === 'code' && l.symbol);
    if (loc) for (const rid of s.rules) {
      const r = st.subjects.get(rid);
      if (!r) continue;
      const codeObj = findCodeObject(st, loc.locator);
      for (const a of r.assertions) {
        if (a.validity.level === 'E1' || (codeObj && a.validity.evidence.objectIds.includes(codeObj.id))) continue;
        push({ key: `ev:${a.id}:${loc.locator}`, kind: 'evidence', action: 'evidence', itemId: a.id, level: a.validity.level, content: a.content, subject: subjectBrief(st, rid), locator: loc.locator, label: locatorLabel(loc), object: codeObj ? { id: codeObj.id, name: codeObj.name } : null, promote: !codeObj, at: where, checked: true });
      }
    }
  }
  // 規則與約束章節裡的新句子 → 約束斷言（掛在所屬流程上，沒有流程時掛在主路徑第一步的系統上）；已有相同內容時補證據
  const main = parsed.paths.find(p => p.key === 'main');
  const home = e.meta.fields?.process || main?.steps.find(s => s.system)?.system || null;
  for (const c of parsed.constraints) {
    if (c.refs.some(id => kindOfId(id) === 'assertion')) continue;
    const content = c.text.replace(REF_G, (all, id) => st.subjects.get(id)?.name || id).replace(/\s+/g, ' ').trim();
    if (!content || !home) continue;
    const s = st.subjects.get(home);
    if (!s || s.type === '別名') continue;
    const same = s.assertions.find(a => a.validity.level !== 'E1' && normText(a.content) === normText(content));
    if (same && objectId && same.validity.evidence.objectIds.includes(objectId)) continue;
    push({ key: `con:${shortHash(normText(content))}`, kind: 'assertion', action: same ? 'evidence' : 'create', itemId: same?.id || null, level: same?.validity.level || null, type: '約束', content, subject: subjectBrief(st, home), at: conHeading, checked: true });
  }
  return out;
}

/** 發布時沉澱勾選的候選（在 publish 的事務內，客體已登記）。返回 [{ key, kind, action, id, level }]。 */
export function applySettle(t, lib, doc, candidates, keys, principal, { objectId, version }) {
  const st = lib.store;
  const byKey = new Map(candidates.map(c => [c.key, c]));
  const out = [];
  const sourceRef = at => `${doc.id}§${at} v${version}`;
  for (const key of keys) {
    const c = byKey.get(key);
    if (!c) continue;
    if (c.kind === 'relation') {
      if (c.action === 'create') {
        const r = st.createRelation(t, { from: c.from.id, type: c.type, to: c.to.id, evidence: { objectIds: [objectId], sourceRef: sourceRef(c.at) }, note: tr('用例 {id} 發布時沉澱', { id: doc.id }) }, principal);
        out.push({ key, kind: 'relation', action: 'create', id: r.id, level: r.validity.level });
      } else {
        const r = st.addEvidence(t, c.itemId, { objectIds: [objectId] }, principal);
        out.push({ key, kind: 'relation', action: 'evidence', id: c.itemId, level: r.level });
      }
    } else if (c.kind === 'evidence') {
      let o = findCodeObject(st, c.locator);
      let promoted = null;
      if (!o) {
        const l = parseLocator(c.locator);
        o = st.createObject(t, { name: l.symbol || c.label, category: '數字', kind: '代碼符號', locator: c.locator, description: tr('{repo} 倉庫 {path}；用例 {id} 發布時登記', { repo: l.repo, path: l.path || '', id: doc.id }) }, principal);
        promoted = o.id;
      }
      const r = st.addEvidence(t, c.itemId, { objectIds: [o.id] }, principal);
      out.push({ key, kind: 'evidence', action: 'evidence', id: c.itemId, level: r.level, objectId: o.id, ...(promoted ? { promoted } : {}) });
    } else if (c.kind === 'assertion') {
      if (c.action === 'create') {
        const a = st.createAssertion(t, c.subject.id, { type: c.type || '約束', content: c.content, evidence: { objectIds: [objectId], sourceRef: sourceRef(c.at) } }, principal);
        out.push({ key, kind: 'assertion', action: 'create', id: a.id, level: a.validity.level });
      } else {
        const r = st.addEvidence(t, c.itemId, { objectIds: [objectId] }, principal);
        out.push({ key, kind: 'assertion', action: 'evidence', id: c.itemId, level: r.level });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- 寫：JSON 路徑 → 草稿
const MAX_STEPS = 200;
// 包含步驟不收的子項：代碼、讀寫、規則、配置寫在子用例裡（U11）
const INCLUDE_FORBIDDEN = ['code', 'reads', 'writes', 'rules', 'config'];
const strList = (v, field, n) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new RuleError(tr('第 {n} 步的 {field} 必須是數組', { n, field }), 400, 'invalid_input');
  return v.map(x => String(x?.id || x?.locator || x || '').trim()).filter(Boolean);
};

const SCENARIO_FIELDS = ['name', 'note', 'requests'];
const REQUEST_FIELDS = ['name', 'time', 'via', 'steps', 'result', 'state', 'done', 'note'];
const VIA_FIELDS = ['type', 'through', 'from'];
const oneLine = v => String(v ?? '').replace(/\s+/g, ' ').trim() || null;
/**
 * 規範化 JSON 的 scenarios。寫法問題（欄位名寫錯、類型不對、編號格式）一次列全，每條帶 path；
 * 內容問題（引用的步驟不存在、缺狀態）不在這裡攔，寫入後由體檢 U13 指出，草稿照樣能保存。
 */
export function normalizeScenarios(input) {
  const problems = [];
  const bad = (path, message) => problems.push({ rule: 'U13', level: 'error', path, message: `${path}：${message}` });
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const unknown = (o, allowed, path) => { for (const k of Object.keys(o)) if (!allowed.includes(k)) bad(`${path}.${k}`, tr('不認識的欄位；只收 {list}', { list: allowed.join(', ') })); };
  if (!Array.isArray(input)) throw new RuleError(tr('scenarios 必須是數組；清除場景時傳 []'), 400, 'invalid_input');
  const out = input.map((s, i) => {
    const at = `scenarios[${i}]`;
    if (!isObj(s)) { bad(at, tr('要寫成 {"name": "…", "requests": […]}')); return null; }
    unknown(s, SCENARIO_FIELDS, at);
    const name = oneLine(s.name);
    if (!name) bad(`${at}.name`, tr('必填：這個場景叫什麼，例如「複核逾時，自動取消」'));
    if (!Array.isArray(s.requests) || !s.requests.length) { bad(`${at}.requests`, tr('必須是非空數組：每一項是一次請求')); return null; }
    return {
      name, note: oneLine(s.note),
      requests: s.requests.map((r, j) => {
        const p = `${at}.requests[${j}]`;
        if (!isObj(r)) { bad(p, tr('要寫成 {"name", "via", "steps", "result", "state"}')); return null; }
        unknown(r, REQUEST_FIELDS, p);
        if (!oneLine(r.name)) bad(`${p}.name`, tr('必填：這次請求做什麼'));
        let via = null;
        if (typeof r.via === 'string') via = parseRequestVia(r.via);
        else if (isObj(r.via)) {
          unknown(r.via, VIA_FIELDS, `${p}.via`);
          const f = isObj(r.via.from) ? r.via.from.id || r.via.from.name : r.via.from;
          const from = oneLine(f)?.replace(/^\[\[(.+)\]\]$/, '$1') || null;
          via = { type: r.via.type ? String(r.via.type).toLowerCase() : null, through: oneLine(r.via.through), from: from ? (kindOfId(from) === 'subject' ? { id: from } : { name: from }) : null };
        } else bad(`${p}.via`, tr('必填：{"type": "http|rpc|mq|job|call", "through": "POST /orders", "from": "顧客"}'));
        if (via && !VIA_TYPES.includes(via.type)) bad(`${p}.via.type`, tr('必須為 {list}', { list: VIA_TYPES.join(' / ') }));
        const refs = parseStepRefs(Array.isArray(r.steps) || typeof r.steps === 'string' ? r.steps : []);
        if (!refs.steps.length && !refs.bad.length) bad(`${p}.steps`, tr('必填：按順序列出步驟編號，例如 ["1", "2", "3a.1"]'));
        const steps = refs.steps.map(k => (refs.check.includes(k) ? `${k}?` : k));
        for (const x of refs.bad) bad(`${p}.steps`, /^\d+[a-z]$/i.test(x) ? tr('「{ref}」要寫到分支裡的第幾步，例如 {ref}.1', { ref: x }) : tr('「{ref}」不是步驟編號；主路徑寫 3，分支寫 3a.1', { ref: x }));
        const state = oneLine(r.state);
        return { name: oneLine(r.name), time: oneLine(r.time), via, steps, result: oneLine(r.result), state: state?.replace(DONE_RE, '') || null, done: r.done === true || DONE_RE.test(state || ''), note: oneLine(r.note) };
      })
    };
  });
  if (problems.length) throw Object.assign(new RuleError(tr('scenarios 有 {n} 處寫法不對：{detail}', { n: problems.length, detail: problems.slice(0, 5).map(p => p.message).join(tr('；')) }), 400, 'invalid_scenarios'), { problems });
  return out;
}

/** 規範化 PUT /usecases/{id}/path 的 JSON。只給要改的部分：沒給的（undefined）不動；paths、scenarios、constraints 等至少給一項。 */
export function normalizePathInput(input) {
  const PARTS = ['scenarios', 'overview', 'preconditions', 'constraints', 'unknowns', 'changes'];
  const partial = input?.paths === undefined && PARTS.some(k => input?.[k] !== undefined);
  const paths = Array.isArray(input?.paths) ? input.paths : partial ? [] : null;
  if (!paths || (!paths.length && !partial)) throw new RuleError(tr('paths 必須是非空數組：第一條是主路徑；只改場景時不傳 paths，只傳 scenarios'), 400, 'invalid_input');
  let total = 0;
  const used = new Set();
  const out = paths.map((p, pi) => {
    const isMain = pi === 0;
    const steps = Array.isArray(p?.steps) ? p.steps : [];
    total += steps.length;
    let id = null;
    let name = String(p?.name || '').trim();
    let from = p?.from === undefined || p?.from === null ? null : Number(p.from);
    const then = isMain || p?.then === undefined || p?.then === null || p.then === '' ? null : p.then === 'end' ? 'end' : Number(p.then);
    if (then !== null && then !== 'end' && (!Number.isInteger(then) || then < 1)) throw new RuleError(tr('第 {n} 條路徑的 then 寫 "end"（走完結束）或主路徑的步號（走完回到第幾步）', { n: pi + 1 }), 400, 'invalid_input');
    if (!isMain) {
      id = String(p.id || '').trim().toLowerCase() || null;
      const m = /^(\d+[a-z])\s+(.+)$/i.exec(name);
      if (m) { id ||= m[1].toLowerCase(); name = m[2].trim(); }
      if (!Number.isInteger(from) || from < 1) throw new RuleError(tr('第 {n} 條路徑是分支，要寫 from（從主路徑第幾步分出）', { n: pi + 1 }), 400, 'invalid_input');
      if (!id) { let c = 97; while (used.has(`${from}${String.fromCharCode(c)}`)) c++; id = `${from}${String.fromCharCode(c)}`; }
      if (!/^\d+[a-z]$/.test(id) || used.has(id)) throw new RuleError(tr('分支編號 {id} 不正確或重複：寫成 2a、3b', { id }), 400, 'invalid_input');
      used.add(id);
      if (!name) throw new RuleError(tr('分支 {id} 缺少名稱', { id }), 400, 'invalid_input');
    }
    return {
      key: isMain ? 'main' : id, id, name, from, ...(then ? { then } : {}),
      steps: steps.map((s, si) => {
        const n = isMain ? `${si + 1}` : `${id} ${si + 1}`;
        const system = String(s?.system || '').trim();
        const usecase = String(s?.usecase || '').trim();
        const text = String(s?.text || '').replace(/\s+/g, ' ').trim();
        if (system && usecase) throw new RuleError(tr('第 {n} 步的 system 和 usecase 只能給一個：普通步驟寫 system，包含子用例寫 usecase', { n }), 400, 'invalid_input');
        if (usecase) {
          if (kindOfId(usecase) !== 'doc') throw new RuleError(tr('第 {n} 步的 usecase 必須是用例文檔的 ID（DOC-…）', { n }), 400, 'invalid_input');
          const extra = INCLUDE_FORBIDDEN.filter(k => (Array.isArray(s[k]) ? s[k].length : s[k] !== undefined && s[k] !== null && s[k] !== ''));
          if (extra.length) throw new RuleError(tr('第 {n} 步包含子用例 {id}：不能帶 {keys}；代碼、讀、寫、規則、配置寫在子用例裡', { n, id: usecase, keys: extra.join(', ') }), 400, 'invalid_input');
        } else if (!system || kindOfId(system) !== 'subject') throw new RuleError(tr('第 {n} 步的 system 必須是系統主體的 ID', { n }), 400, 'invalid_input');
        if (!text) throw new RuleError(tr('第 {n} 步缺少 text', { n }), 400, 'invalid_input');
        if (text.length > 300) throw new RuleError(tr('第 {n} 步的 text 不超過 300 字：一步一件事', { n }), 400, 'invalid_input');
        let mark = s.mark ? markOf(s.mark) || (MARKS[s.mark] ? s.mark : null) : null;
        if (s.mark && !mark) throw new RuleError(tr('第 {n} 步的 mark 只能是 未追蹤 或 推測', { n }), 400, 'invalid_input');
        mark ||= null;
        const via = s.via && typeof s.via === 'object' ? { type: s.via.type ? String(s.via.type).toLowerCase() : null, through: s.via.through ? String(s.via.through).trim() : null, from: s.via.from ? String(s.via.from).trim() : null } : null;
        if (via?.type && !VIA_TYPES.includes(via.type)) throw new RuleError(tr('第 {n} 步的 via.type 必須為 {list}', { n, list: VIA_TYPES.join(' / ') }), 400, 'invalid_input');
        const notes = [].concat(s.notes || s.note || []).map(x => String(x).trim()).filter(Boolean);
        const markNote = s.markNote ? String(s.markNote).trim() : null;
        if (usecase) return { kind: 'include', usecase, system: null, text, mark, markNote, via, code: [], reads: [], writes: [], rules: [], config: [], notes };
        const code = strList(s.code, 'code', n);
        for (const c of code) { const l = parseLocator(c); if (l.error) throw new RuleError(l.error, 400, 'invalid_locator'); }
        return { kind: 'step', system, text, mark, markNote, via, code, reads: strList(s.reads, 'reads', n), writes: strList(s.writes, 'writes', n), rules: strList(s.rules, 'rules', n), config: strList(s.config, 'config', n), notes };
      })
    };
  });
  if (total > MAX_STEPS) throw new RuleError(tr('一個用例最多 {n} 步', { n: MAX_STEPS }), 400, 'invalid_input');
  const lines = key => (input[key] === undefined ? undefined : (Array.isArray(input[key]) ? input[key] : [input[key]]).map(x => String(x || '').replace(/\s+/g, ' ').trim()).filter(Boolean));
  const overview = input.overview === undefined ? undefined : String(input.overview || '').trim();
  return { paths: partial ? null : out, scenarios: input.scenarios === undefined ? undefined : normalizeScenarios(input.scenarios), overview, preconditions: lines('preconditions'), constraints: lines('constraints'), unknowns: lines('unknowns'), changes: lines('changes') };
}

/** 章節在，但只有標題和模板提示（<!-- 提示：… -->），沒有內容。 */
function isBlankSection(body, key) {
  const lines = String(body || '').replace(/\r\n?/g, '\n').split('\n');
  const heading = line => /^#{1,2}\s+(.+?)\s*#*\s*$/.exec(line);
  const at = lines.findIndex(line => { const h = heading(line); return h && sectionKeyOf(h[1]) === key; });
  if (at < 0) return false;
  const next = lines.findIndex((line, i) => i > at && heading(line));
  return !lines.slice(at + 1, next < 0 ? undefined : next).join('\n').replace(/<!--[\s\S]*?-->/g, '').trim();
}

/** JSON → 正文：替換主路徑、分支，以及給了的場景、概述、前置條件、規則與約束、已知未知、變更說明；沒給的和其他章節不動。 */
export function bodyWithPath(body, norm, locale = currentLocale()) {
  const updates = norm.paths ? renderPaths(norm.paths, locale) : {};
  // 場景：沒給就保留，空數組是整節清除；一次請求就走完的用例不寫場景，模板留下的空章節一併去掉，免得體檢要人刪
  if (norm.scenarios !== undefined) updates.scenarios = norm.scenarios.length ? renderScenarios(norm.scenarios, locale) : null;
  else if (norm.paths && isBlankSection(body, 'scenarios')) updates.scenarios = null;
  if (norm.overview !== undefined) updates.overview = norm.overview;
  for (const k of ['preconditions', 'constraints', 'unknowns', 'changes']) if (norm[k] !== undefined) updates[k] = norm[k].map(x => `- ${x}`).join('\n');
  return replaceSections(body, updates, locale);
}

/** 解析結果 → JSON（和 PUT 的格式一致，人改過的 Markdown 也能取回 JSON）。 */
export function pathJson(parsed) {
  const item = x => x.id || x.locator;
  return {
    paths: parsed.paths.map(p => ({
      ...(p.key === 'main' ? { name: p.name } : { id: p.id, name: p.name, from: p.from, ...(p.then ? { then: p.then } : {}) }),
      steps: p.steps.map(s => {
        const common = { ref: stepKey(p, s.n), text: s.text, ...(s.mark ? { mark: MARK_OUT[s.mark][0] } : {}), ...(s.markNote ? { markNote: s.markNote } : {}), ...(s.via ? { via: { type: s.via.type, through: s.via.through, from: s.via.from } } : {}) };
        if (s.kind === 'include') return { usecase: s.usecase, ...common, ...(s.notes.length ? { notes: s.notes } : {}) };
        return { system: s.system, ...common, code: s.code, reads: s.reads.map(item), writes: s.writes.map(item), rules: s.rules, config: s.config.map(item), ...(s.notes.length ? { notes: s.notes } : {}) };
      })
    })),
    // 「場景」一節是普通文字時不給 scenarios：原樣寫回也不會把它清掉
    ...(parsed.scenarioText ? {} : { scenarios: parsed.scenarios.map(scenarioJson) }),
    constraints: parsed.constraints.map(c => c.text),
    unknowns: parsed.unknowns.map(u => u.text)
  };
}
const scenarioJson = s => ({
  name: s.name, ...(s.note ? { note: s.note } : {}),
  requests: s.requests.map(r => ({ name: r.name, ...(r.time ? { time: r.time } : {}), via: r.via ? { type: r.via.type, through: r.via.through, from: r.via.from ? r.via.from.id || r.via.from.name : null } : null, steps: r.steps, result: r.result, state: r.state, done: r.done, ...(r.note ? { note: r.note } : {}) }))
});

/**
 * 寫入前的包含檢查（PUT /usecases/{id}/path 的 dryRun、編輯器的路徑解析）：每個子用例的狀態、會不會成環、包含鏈幾層。
 * docId 為 null 時（還沒有建立的用例）只算往下的層數。
 */
export function includeCheck(lib, docId, parsed) {
  const g = usecaseGraph(lib);
  const incs = includesOf(parsed);
  const pubMeta = docId ? lib.docs.get(docId)?.pub?.meta : null;
  const overlay = docId ? new Map([[docId, [...new Set(incs.map(x => x.usecase))]]]) : null;
  const cycle = docId && incs.length ? findCycle(g, docId, overlay) : null;
  const chain = docId ? chainThrough(g, docId, overlay) : [null, ...([...new Set(incs.map(x => x.usecase))].map(c => longestDown(g, c)).sort((a, b) => b.length - a.length)[0] || [])];
  return {
    includes: incs.map(inc => ({ at: inc.at, path: inc.path, branch: inc.branch, n: inc.n, mark: inc.mark, ...includeState(lib, inc.usecase, recordOf(pubMeta, inc.usecase)), self: inc.usecase === docId })),
    cycle: cycle && cycle.length > 2 ? cycle : incs.some(x => x.usecase === docId) ? [docId, docId] : null,
    levels: incs.length || docId ? chain.length : 1, chain, warnAt: NEST_WARN, maxLevels: NEST_MAX
  };
}

/** 包含樹（GET /usecases/{id}/includes）：down 本用例包含的（生效的版本），up 包含本用例的；每層最多 depth 層。 */
export function includeTree(lib, id, { direction = 'both', depth = NEST_MAX, drafts = false } = {}) {
  const max = Math.min(NEST_MAX, Math.max(1, Number(depth) || NEST_MAX));
  const g = usecaseGraph(lib);
  const title = cid => { const d = lib.docs.get(cid); return d ? lib.head(d).meta.title : null; };
  const down = (cid, level, stack) => {
    const d = lib.docs.get(cid);
    const e = d && isUsecaseDoc(lib, d) ? (d.pub && d.pub.meta.status !== '已廢止' ? d.pub : !d.pub && drafts ? d.draft : null) : null;
    if (!e) return [];
    return includesOf(parsedOf(e)).map(inc => {
      const stt = includeState(lib, inc.usecase, e === d.pub ? recordOf(e.meta, inc.usecase) : null);
      const node = { id: inc.usecase, title: stt.title || title(inc.usecase), version: stt.version ?? null, state: stt.state, recorded: stt.recorded || null, at: inc.at, path: inc.path, branch: inc.branch, n: inc.n };
      if (stack.includes(inc.usecase)) return { ...node, state: 'cycle', children: [] };
      return { ...node, children: level < max ? down(inc.usecase, level + 1, [...stack, inc.usecase]) : [] };
    });
  };
  const up = (cid, level, stack) => parentsOf(lib, cid).map(p => (stack.includes(p.id) ? { ...p, state: 'cycle', parents: [] } : { ...p, parents: level < max ? up(p.id, level + 1, [...stack, p.id]) : [] }));
  const chain = chainThrough(g, id);
  return {
    id, title: title(id),
    ...(direction !== 'up' ? { down: down(id, 1, [id]) } : {}),
    ...(direction !== 'down' ? { up: up(id, 1, [id]) } : {}),
    levels: chain.length, chain, warnAt: NEST_WARN, maxLevels: NEST_MAX
  };
}

/** 一併發布子用例時，去掉包含它們的步驟上的〈未追蹤〉（它們不再是候選）。返回 { body, unmarked: [步號] }。 */
export function unmarkIncludes(body, ids) {
  const set = new Set(ids);
  const text = String(body || '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const unmarked = [];
  for (const inc of includesOf(parseUsecase(text))) {
    if (!set.has(inc.usecase) || inc.mark !== 'untraced') continue;
    const i = inc.line - 1;
    const next = lines[i].replace(/〈\s*(?:未追蹤|未追踪|untraced)\s*(?:[:：][^〉]*)?〉/i, '').replace(/\s+$/, '');
    if (next !== lines[i]) { lines[i] = next; unmarked.push(inc.at); }
  }
  return { body: lines.join('\n'), unmarked };
}

// ---------------------------------------------------------------- 抽出為子用例（usecase-nesting.md §9）
/** 分支編號跟著「從第 n 步」改：3a → 2a；同名時換下一個字母。 */
const renumberBranch = (id, from, used) => {
  let c = (/[a-z]$/.exec(id || '')?.[0] || 'a').charCodeAt(0);
  let out = `${from}${String.fromCharCode(c)}`;
  while (used.has(out) && c < 122) out = `${from}${String.fromCharCode(++c)}`;
  used.add(out);
  return out;
};

/**
 * 抽出以後，場景裡的步驟編號跟著改。走了整段的換成包含步驟；只走了其中幾步（或搬走的分支）的，子用例的主路徑和它實際走的不一樣，
 * 換成帶問號的編號（2?）：體檢 U13 報錯，作者核對並去掉問號以後才能發布。review 列出這些地方。
 */
function remapScenarios(scenarios, { pathId, from, to, moved, renamed }) {
  const review = [];
  const inc = pathId ? `${pathId}.${from}` : String(from);
  const whole = Array.from({ length: to - from + 1 }, (_, i) => (pathId ? `${pathId}.${from + i}` : String(from + i)));
  const at = ref => { const m = /^(?:(\d+[a-z])\.)?(\d+)$/.exec(ref); return { branch: m?.[1] || null, n: Number(m?.[2]) }; };
  const taken = ref => { const { branch, n } = at(ref); return branch === pathId ? n >= from && n <= to : !pathId && moved.has(branch); };
  const keep = ref => {
    const { branch, n } = at(ref);
    if (branch === pathId) return n > to ? (pathId ? `${pathId}.${n - (to - from)}` : String(n - (to - from))) : ref;
    return branch && renamed.has(branch) ? `${renamed.get(branch)}.${n}` : ref;
  };
  const out = scenarios.map(s => ({
    ...s,
    requests: s.requests.map((r, ri) => {
      const refs = r.steps.map(x => x.replace(/\?$/, ''));
      const steps = [];
      for (let i = 0; i < refs.length;) {
        if (!taken(refs[i])) { steps.push(keep(refs[i]) + (r.steps[i].endsWith('?') ? '?' : '')); i++; continue; }
        // 一段裡可能把抽出的步驟完整走了好幾遍
        if (whole.every((k, j) => refs[i + j] === k)) { steps.push(inc); i += whole.length; continue; }
        const run = [];
        while (i < refs.length && taken(refs[i]) && !(run.length && whole.every((k, j) => refs[i + j] === k))) run.push(refs[i++]);
        steps.push(`${inc}?`);
        review.push({ scenario: s.name, request: ri + 1, was: run, now: `${inc}?` });
      }
      return { ...r, steps };
    })
  }));
  return { scenarios: out, review };
}

/**
 * 抽出計劃：選中路徑上連續的幾步（sel：{ path: 'main' | 分支編號, from, to }）。
 * 返回 { picked, moved, child(…)：子用例的路徑 JSON 和欄位，parent(childId, text)：父用例的新路徑 JSON }。
 * 從選中的主路徑步驟分出的分支一起搬到子用例，「從第 n 步」改成新編號；父用例後面的分支跟著改編號。
 */
export function extractPlan(lib, doc, entry, sel = {}) {
  const st = lib.store;
  const parsed = parsedOf(entry);
  const json = pathJson(parsed);
  const pathKey = String(sel.path || 'main');
  const pi = pathKey === 'main' ? 0 : json.paths.findIndex((p, i) => i > 0 && p.id === pathKey.toLowerCase());
  if (pi < 0 || !json.paths[pi]) throw new RuleError(tr('沒有路徑 {path}：寫 main 或分支編號（例如 2a）', { path: pathKey }), 400, 'invalid_input');
  const steps = json.paths[pi].steps;
  const from = Number(sel.from);
  const to = Number(sel.to ?? sel.from);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > steps.length) throw new RuleError(tr('選中的步驟不正確：from、to 是這條路徑上的步號（1–{n}），from 不大於 to', { n: steps.length }), 400, 'invalid_input');
  if (pi === 0 && from === 1 && to === steps.length && json.paths.length === 1) throw new RuleError(tr('不能把整條主路徑抽出來：那就是本用例自己；需要時另建用例'), 400, 'invalid_input');
  const picked = steps.slice(from - 1, to);
  const branches = json.paths.slice(1);
  const moved = pi === 0 ? branches.filter(b => b.from >= from && b.from <= to) : [];
  const usedChild = new Set();
  // 分支走完回到第幾步：還在抽出的範圍內就換成新編號，不在的話子用例裡沒有那一步，不寫
  const childThen = t => (t === 'end' ? { then: 'end' } : t >= from && t <= to ? { then: t - from + 1 } : {});
  const childBranches = moved.map(({ then, ...b }) => ({ ...b, ...childThen(then), from: b.from - from + 1, id: renumberBranch(b.id, b.from - from + 1, usedChild) }));
  // 調用方：選中的第一步之前那一步的執行系統；從分支第一步抽時，是分出這條分支的主路徑步驟
  const before = from > 1 ? steps[from - 2] : pi > 0 ? json.paths[0].steps[(json.paths[pi].from || 1) - 1] : null;
  const callerId = before ? (before.usecase ? edgeStepOf(lib, before.usecase, 'last')?.system : before.system) : null;
  const caller = callerId ? st.subjects.get(callerId)?.name || callerId : null;
  const firstCode = picked.find(x => x.code?.length)?.code[0] || '';
  const where = pi === 0 ? tr('主路徑第 {from}–{to} 步', { from, to }) : tr('分支 {id} 第 {from}–{to} 步', { id: json.paths[pi].id, from, to });
  const f = entry.meta.fields || {};
  return {
    picked: picked.length, where, moved: moved.map(b => b.id),
    defaultTitle: String(picked[0].text || '').replace(/[，,；;。].*$/, '').slice(0, 40) || tr('子流程'),
    child: (input = {}) => ({
      paths: [{ name: json.paths[0].name, steps: picked }, ...childBranches],
      // 不寫成 [[引用]]：父用例可能還沒有發布（引用草稿會被 D6 當作不存在）；相關文檔裡已經有它
      overview: tr('從《{title}》（{id}）抽出的子流程（原來的{where}）：被其他用例包含時，從入口走到結果。', { title: entry.meta.title, id: doc.id, where }),
      fields: {
        actor: String(input.actor || '').trim() || (caller ? tr('上層用例（{name}）', { name: caller }) : f.actor || tr('上層用例')),
        entry: SUBFLOW,
        trigger: String(input.trigger || '').trim() || firstCode,
        goal: String(input.goal || '').trim() || picked[0].text,
        result: String(input.result || '').trim(),
        ...(f.process ? { process: f.process } : {})
      }
    }),
    parent: (childId, text) => {
      const shift = to - from;
      const include = { usecase: childId, text, mark: MARK_OUT.untraced[0] };
      const used = new Set();
      // 主路徑步號的新編號：抽出範圍內的都落在包含步驟上
      const shifted = n => (pi !== 0 || n < from ? n : n <= to ? from : n - shift);
      const renamed = new Map();
      const newPaths = json.paths.map((p, i) => {
        if (i === pi) return { ...p, steps: [...steps.slice(0, from - 1), include, ...steps.slice(to)] };
        return p;
      }).filter(p => !moved.includes(p)).map((p, i) => {
        const then = typeof p.then === 'number' ? { then: shifted(p.then) } : {};
        if (i === 0 || pi !== 0 || p.from <= to) { if (i > 0) used.add(p.id); return { ...p, ...then }; }
        return { ...p, ...then, from: p.from - shift, _renumber: true };
      }).map(p => {
        if (!p._renumber) return p;
        const { _renumber, ...rest } = p;
        const id = renumberBranch(rest.id, rest.from, used);
        renamed.set(rest.id, id);
        return { ...rest, id };
      });
      if (!json.scenarios?.length) return { paths: newPaths, review: [] };
      const r = remapScenarios(json.scenarios, { pathId: pi === 0 ? null : json.paths[pi].id, from, to, moved: new Set(moved.map(b => b.id)), renamed });
      return { paths: newPaths, scenarios: r.scenarios, review: r.review };
    }
  };
}

export const ROLE_TEXT = { system: tk('執行'), caller: tk('調用方'), reads: tk('讀'), writes: tk('寫'), rules: tk('規則'), process: tk('所屬流程'), code: tk('代碼'), via: tk('經'), config: tk('配置'), entry: tk('入口') };
