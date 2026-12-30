// RPA 管道與 Action 的配置規則（純函數，知識庫存儲與執行服務共用）。
// 設計見 docs/design/rpa-integration.md：一條管道 = RPA 部署上的一個 API 用戶端；
// 一個 Action = 一個場景的一個審閱過的發布版本 + 參數映射 + 判定守衛。
import crypto from 'node:crypto';
import { RuleError } from './validity.js';
import { tr, tk } from '../i18n/index.js';
import { normalizeCallerInputs, normalizeResult, normalizeFetchExtras, checkSqlTemplate, renderSql } from './fetch-spec.js';
import { writeActionHash } from './write-action.js';
import { at, isStructure, hasStructure, isDangerousKey, structureProblems, structureError, nestedSqlProblems, refsAt, copy, eachLeaf, renderStructure, typeOf, matchesType, wholeRef, normalizeCombinations, looseOperationInputs, sameValue as sameContent, exact } from './structure.js';
import { isContract, isNative, isStructured, hasContract, slowPatternProblems, sealInputs, holdsNative } from './input-contract.js';
import { looksLikeWriteSql } from './write-sql.js';
import { WRITE_KIND } from './model.js';

const clean = v => (typeof v === 'string' ? v.trim() : v);
const TARGETS = ['local', 'remote', 'any'];
const TEMPLATE = /\{([a-zA-Z_][\w.]*)\}/g;
const WHOLE_TEMPLATE = /^\{([a-zA-Z_][\w.]*)\}$/;

function intIn(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** 管道地址：可以填伺服器根地址或 Agent API 地址，統一成 …/agent-api/v1。 */
export function normalizeRpaBaseUrl(url) {
  const u = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+/i.test(u)) throw new RuleError(tr('RPA 管道需要 baseUrl（http/https），例如 {example}', { example: 'http://rpa.internal:8081/agent-api/v1' }), 400, 'invalid_input');
  return /\/agent-api\/v\d+$/.test(u) ? u : `${u}/agent-api/v1`;
}

/** 場景 ID 的列表：去掉重複；不是文字列表就拒絕。 */
function sceneIds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some(s => typeof s !== 'string' || !s.trim())) throw new RuleError(tr('rpa.sqlTableScenes 必須是場景 ID 的列表'), 400, 'invalid_input');
  return [...new Set(value.map(clean))];
}

/**
 * 決定「調用什麼」的入參：{ 場景 ID: [入參名] }。一個場景能調用很多個方法時（例如通用的服務調用），由負責人登記
 * 接口、版本、分組、方法、參數簽名是哪幾個入參；這些入參不能由調用者或客體自由決定（docs/api/structured-inputs.md §4）。
 */
function operationInputs(value) {
  if (value === undefined || value === null) return {};
  const names = v => Array.isArray(v) && v.length && v.every(n => typeof n === 'string' && n.trim());
  if (typeof value !== 'object' || Array.isArray(value) || Object.entries(value).some(([k, v]) => !k.trim() || !names(v))) throw new RuleError(tr('rpa.operationInputs 必須是 { 場景 ID: [入參名] }'), 400, 'invalid_input');
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.trim(), [...new Set(v.map(clean))]]));
}

/**
 * 管道的 rpa 區塊：輪詢、期限、並發、執行位置，哪些場景遵守 SQL 表格協議（store/table-protocol.js），
 * 以及通用調用場景裡決定「調用什麼」的入參。
 * 場景範圍、Worker 清單、權限範圍以 RPA 的 API 用戶端為準，不在這裡保存。
 */
export function normalizePipelineRpa(input = {}) {
  const portalUrl = clean(input.portalUrl) || null;
  if (portalUrl && !/^https?:\/\//i.test(portalUrl)) throw new RuleError(tr('rpa.portalUrl 必須是 http/https 地址'), 400, 'invalid_input');
  if (input.target && !TARGETS.includes(input.target)) throw new RuleError(tr('rpa.target 必須為 {list}', { list: TARGETS.join(' / ') }), 400, 'invalid_input');
  const pollIntervalMs = intIn(input.pollIntervalMs, 3000, 10, 60000);
  return {
    portalUrl: portalUrl ? portalUrl.replace(/\/+$/, '') : null,
    target: input.target || null,
    workerId: clean(input.workerId) || null,
    pollIntervalMs,
    maxPollIntervalMs: Math.max(pollIntervalMs, intIn(input.maxPollIntervalMs, 15000, 10, 300000)),
    queueTimeoutSec: intIn(input.queueTimeoutSec, 300, 1, 86400),
    deadlineSec: input.deadlineSec === undefined || input.deadlineSec === null || input.deadlineSec === '' ? null : intIn(input.deadlineSec, 900, 1, 86400),
    maxConcurrent: intIn(input.maxConcurrent, 2, 1, 50),
    sqlTableScenes: sceneIds(input.sqlTableScenes),
    operationInputs: operationInputs(input.operationInputs)
  };
}

/** 模板中引用的變量（{locator.x}、{input.x}、{object.locator}…）。 */
export function templateRefs(value) {
  const out = [];
  const walk = v => {
    if (typeof v === 'string') for (const m of v.matchAll(TEMPLATE)) out.push(m[1]);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(value);
  return out;
}

function compileLocator(pattern) {
  try {
    return new RegExp(pattern, 'u');
  } catch (err) {
    throw new RuleError(tr('locator.pattern 不是合法的正則：{message}', { message: err.message }), 400, 'invalid_input');
  }
}

function groupNames(pattern) {
  return [...String(pattern).matchAll(/\(\?<([A-Za-z_]\w*)>/g)].map(m => m[1]);
}

/** 寫回時發現目標在執行期間變了（store.applyExecutionResult 返回的 reason）。 */
export const STALE_REASONS = {
  item_missing: tk('條目 {id} 已不存在'),
  item_changed: tk('綁定的客體已改變'),
  object_changed: tk('客體定位在執行期間被修改'),
  object_offline: tk('客體已下線'),
  action_changed: tk('Action 配置在執行期間被修改'),
  newer_result: tk('有更晚開始的執行已經寫回')
};

const isScalar = v => ['string', 'number', 'boolean'].includes(typeof v);

/**
 * 校驗並規範化 RPA Action 的專屬欄位。
 *  - 校驗 · exists：參數全部來自客體定位與固定值，調用者不能傳入參；成功要滿足全部守衛（expect）。
 *  - 取值（docs/design/fetch-actions.md §6）：另外接受調用者入參 {input.x}（inputs[] 宣告格式或可選值）、
 *    SQL 模板（rpa.sqlInput 指出哪個場景入參是 SQL）和返回結果（result）；守衛可以為空，對不上就不返回數據。
 *    場景入參可以是陣列和對象（store/structure.js），也可以限定允許的組合（rpa.combinations）；
 *    調用者入參可以是按 schema 檢查的對象、陣列和有上限的長文字（store/input-contract.js）。
 */
export function normalizeRpaAction(input) {
  if (input.kind !== '校驗' && input.kind !== '取值') throw new RuleError(tr('RPA Action 的種類必須為 校驗 / 取值'), 400, 'invalid_input');
  const fetch = input.kind === '取值';
  const mode = input.check?.mode || 'exists';
  if (!fetch && mode !== 'exists') throw new RuleError(tr('RPA 校驗 Action 第一期只支持 exists（存在性校驗）；斷言內容比對在第二期支持'), 400, 'not_supported');
  const r = input.rpa || {};
  const sceneId = clean(r.sceneId);
  if (!sceneId) throw new RuleError(tr('rpa.sceneId 必填：RPA 場景 ID'), 400, 'invalid_input');
  const revision = Number(r.revision);
  if (!Number.isInteger(revision) || revision < 1) throw new RuleError(tr('rpa.revision 必填：審閱過的發布版本號'), 400, 'invalid_input');
  const contentHash = clean(r.contentHash);
  if (!contentHash) throw new RuleError(tr('rpa.contentHash 必填：審閱時該版本的內容雜湊（從場景目錄讀取）'), 400, 'invalid_input');
  const inputs = r.inputs && typeof r.inputs === 'object' && !Array.isArray(r.inputs) ? r.inputs : null;
  if (!inputs) throw new RuleError(tr('rpa.inputs 必填：場景入參 → 來源（{locator.分組}、{object.locator} 或固定值）'), 400, 'invalid_input');
  for (const [k, v] of Object.entries(inputs)) {
    if (isDangerousKey(k)) throw structureError([{ path: at('rpa.inputs', k), code: 'invalid_input', message: tr('不能用「{key}」當鍵', { key: k }) }]);
    if (isScalar(v)) continue;
    if (!fetch) throw new RuleError(tr('rpa.inputs.{name} 必須是字串、數字或布林值', { name: k }), 400, 'invalid_input');
    if (!isStructure(v)) throw structureError([{ path: at('rpa.inputs', k), code: 'invalid_input', message: tr('不能是 null：要用場景的預設值就不要寫這個入參') }]);
  }
  const structured = hasStructure(inputs);
  if (structured) {
    let problems = structureProblems(inputs);
    if (!problems.length) problems = nestedSqlProblems(inputs);
    if (problems.length) throw structureError(problems);
  }

  const pattern = clean(input.locator?.pattern) || null;
  const example = clean(input.locator?.example) || null;
  const groups = pattern ? groupNames(pattern) : [];
  if (pattern) {
    const re = compileLocator(pattern);
    if (!groups.length) throw new RuleError(tr('locator.pattern 至少要有一個命名分組，例如 {example}', { example: '(?<table>[a-z_]+)' }), 400, 'invalid_input');
    if (example && !re.test(example)) throw new RuleError(tr('locator.example「{example}」不符合 locator.pattern', { example }), 400, 'invalid_input');
  }

  const expect = Array.isArray(input.check?.expect) ? input.check.expect : [];
  if (!expect.length && !fetch) throw new RuleError(tr('check.expect 至少要有一項守衛：出參要回顯定位用的欄位，逐項精確比對，確認場景查的就是這個客體'), 400, 'invalid_input');
  const cleanExpect = expect.map((e, i) => {
    const output = clean(e?.output);
    if (!output) throw new RuleError(tr('check.expect[{i}].output 必填', { i }), 400, 'invalid_input');
    const hasEquals = e.equals !== undefined && e.equals !== null;
    if (!hasEquals && e.nonEmpty !== true) throw new RuleError(tr('check.expect[{i}] 需要 equals 或 nonEmpty: true', { i }), 400, 'invalid_input');
    if (hasEquals && !isScalar(e.equals)) throw new RuleError(tr('check.expect[{i}].equals 必須是字串、數字或布林值', { i }), 400, 'invalid_input');
    return hasEquals ? { output, equals: e.equals } : { output, nonEmpty: true };
  });

  // 取值：調用者入參與 SQL 模板
  let callerInputs = [];
  let sqlInput = null;
  if (fetch) {
    const caller = normalizeCallerInputs(input.inputs, { contract: true });
    if (caller.problems.length) throw new RuleError(caller.problems.map(p => p.message).join(tr('；')), 400, 'input_unchecked');
    callerInputs = caller.inputs;
    sqlInput = clean(r.sqlInput) || null;
    if (sqlInput && typeof inputs[sqlInput] !== 'string') throw new RuleError(tr('rpa.sqlInput「{name}」必須是 rpa.inputs 裡的一個文字入參', { name: sqlInput }), 400, 'invalid_input');
  }
  const result = fetch ? normalizeResult(input.result, { sql: !!sqlInput }) : null;
  if (sqlInput) {
    const problems = checkSqlTemplate(inputs[sqlInput], { maxRows: result.maxRows });
    if (problems.length) throw Object.assign(new RuleError(tr('SQL 模板不符合要求：{list}', { list: problems.join(tr('；')) }), 400, 'sql_invalid'), { problems });
  }

  const refs = templateRefs([inputs, cleanExpect]);
  // 結構化映射的變量逐個帶位置檢查；其餘照原來的說明
  const placed = structured ? refsAt(inputs) : [];
  for (const ref of refs) {
    const [root, name, ...rest] = ref.split('.');
    const nested = placed.find(p => p.ref === ref);
    if (nested) {
      const fail = message => { throw structureError([{ path: nested.path, code: 'invalid_input', message }]); };
      if (rest.length) fail(tr('不支持的模板變量 {ref}', { ref: `{${ref}}` }));
      if (root === 'input' && !callerInputs.some(d => d.name === name)) fail(tr('引用了 {ref}，但 inputs 裡沒有宣告調用者入參「{name}」', { ref: `{${ref}}`, name }));
      if (root === 'locator' ? !groups.includes(name) : root !== 'input' && !['object.locator', 'object.id', 'object.name'].includes(ref)) fail(tr('不支持的模板變量 {ref}：可用 {locator.分組}、{object.locator}、{object.id}、{object.name}', { ref: `{${ref}}` }));
    }
    if (root === 'input') {
      if (!fetch) throw new RuleError(tr('校驗 Action 不接受調用者入參（{input.x}）：參數只能來自客體定位與固定值，避免被引導去查別的對象'), 400, 'invalid_input');
      const def = callerInputs.find(d => d.name === name);
      if (!def) throw new RuleError(tr('引用了 {ref}，但 inputs 裡沒有宣告調用者入參「{name}」', { ref: `{${ref}}`, name }), 400, 'invalid_input');
      // 模板引用的入參都要有值：沒有預設值的一律必填
      if (def.default === undefined) def.required = true;
      continue;
    }
    if (root === 'locator') {
      if (!pattern) throw new RuleError(tr('引用了 {ref}，但沒有設定 locator.pattern', { ref: `{${ref}}` }), 400, 'invalid_input');
      if (!groups.includes(name)) throw new RuleError(tr('引用了 {ref}，但 locator.pattern 沒有分組「{name}」（現有：{groups}）', { ref: `{${ref}}`, name, groups: groups.join(tr('、')) }), 400, 'invalid_input');
    } else if (!['object.locator', 'object.id', 'object.name'].includes(ref)) {
      throw new RuleError(tr('不支持的模板變量 {ref}：可用 {locator.分組}、{object.locator}、{object.id}、{object.name}', { ref: `{${ref}}` }), 400, 'invalid_input');
    }
  }

  if (hasContract(callerInputs)) {
    const contractProblems = [...contractRefProblems({ inputs, combinations: r.combinations, sqlInput, expect: cleanExpect }, callerInputs), ...slowPatternProblems(callerInputs.filter(isNative))];
    if (contractProblems.length) throw structureError(contractProblems);
  }

  const list = v => (Array.isArray(v) ? [...new Set(v.map(x => clean(String(x))).filter(Boolean))] : []);
  if (fetch) {
    const unused = callerInputs.filter(d => !refs.includes(`input.${d.name}`));
    if (unused.length) throw new RuleError(tr('調用者入參 {list} 沒有在場景入參裡用到', { list: unused.map(d => d.name).join(tr('、')) }), 400, 'invalid_input');
    const combinations = normalizeCombinations(r.combinations, inputs, callerInputs);
    return {
      rpa: { sceneId, revision, contentHash, loginRole: clean(r.loginRole) || null, inputs: structured ? copy(inputs) : inputs, ...(sqlInput ? { sqlInput } : {}), ...(combinations ? { combinations } : {}) },
      locator: pattern ? { pattern, example } : null,
      check: { mode: 'exists', expect: cleanExpect },
      inputs: callerInputs,
      result,
      ...normalizeFetchExtras(input)
    };
  }
  if (r.combinations !== undefined && r.combinations !== null) throw new RuleError(tr('校驗 Action 沒有 rpa.combinations：參數都來自客體定位和固定值'), 400, 'invalid_input');
  const schedule = input.schedule || 'manual';
  if (schedule !== 'manual') throw new RuleError(tr('RPA Action 第一期只支持手動發起（schedule: manual）；定期複驗在第二期支持'), 400, 'not_supported');
  return {
    rpa: { sceneId, revision, contentHash, loginRole: clean(r.loginRole) || null, inputs },
    locator: pattern ? { pattern, example } : null,
    check: { mode: 'exists', expect: cleanExpect },
    evidence: { keep: list(input.evidence?.keep), digest: list(input.evidence?.digest) },
    schedule
  };
}

/**
 * 用了契約欄位的入參能放在哪裡：對象、陣列、長文字只能整個作為一個值代入（不夾在文字、SQL 或守衛裡，也就不會再被解析）；
 * 可以是 null 的只能放在陣列或對象裡面，頂層的場景入參不能是 null。
 */
function contractRefProblems({ inputs, combinations, sqlInput, expect }, defs) {
  const out = [];
  const add = (path, message) => out.push({ path, code: 'invalid_input', message });
  const byRef = new Map(defs.filter(isContract).map(d => [`input.${d.name}`, d]));
  const check = (value, path, nested, only = null) => eachLeaf(value, path, (x, p) => {
    for (const ref of templateRefs(x)) {
      const def = byRef.get(ref);
      if (!def) continue;
      const params = { ref: `{${ref}}` };
      if (only) add(p, tr(only, params));
      else if (wholeRef(x) !== ref) add(p, tr('{ref} 只能整個作為一個值，不能夾在文字裡', params));
      else if (def.nullable && !nested) add(p, tr('{ref} 可以是 null，要放在陣列或對象裡面：頂層的場景入參不能是 null', params));
    }
  });
  for (const [k, v] of Object.entries(inputs)) check(v, at('rpa.inputs', k), isStructure(v), k === sqlInput ? tk('{ref} 不能放進 SQL：對象、陣列、長文字和可以是 null 的入參只能傳給場景') : null);
  (Array.isArray(combinations) ? combinations : []).forEach((c, i) => { if (c && typeof c === 'object') for (const [k, v] of Object.entries(c)) check(v, at(at('rpa.combinations', i), k), isStructure(v)); });
  expect.forEach((e, i) => check(e.equals, `check.expect[${i}].equals`, false, tk('{ref} 不能用在守衛裡')));
  return out;
}

/** Action 的配置雜湊：只算會影響判定的欄位，用於寫回前確認配置沒有改過。取值另外算上調用者入參與返回結果。 */
export function actionHash(action) {
  if (action.kind === WRITE_KIND) return writeActionHash(action);
  const { pipelineId, kind, objectKinds, rpa, locator, check, evidence, request } = action;
  const canon = v => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
  const extra = kind === '取值' ? { inputs: action.inputs || [], result: action.result || null, output: action.output || null, request: request || null } : {};
  return crypto.createHash('sha256').update(JSON.stringify(canon({ pipelineId, kind, objectKinds: objectKinds || [], rpa, locator, check, evidence, ...extra }))).digest('hex').slice(0, 16);
}

/** 解析客體定位；格式不符時 400 locator_invalid（提交前提示更正）。 */
export function parseLocator(action, locator) {
  if (!action.locator?.pattern) return {};
  const value = String(locator || '');
  const m = compileLocator(action.locator.pattern).exec(value);
  if (!m) {
    const params = { locator: value || tr('（空）'), id: action.id || 'Action', pattern: action.locator.pattern, example: action.locator.example };
    throw new RuleError(action.locator.example ? tr('客體定位「{locator}」不符合 {id} 要求的格式 {pattern}，例如 {example}；請先更正客體定位', params) : tr('客體定位「{locator}」不符合 {id} 要求的格式 {pattern}；請先更正客體定位', params), 400, 'locator_invalid');
  }
  return { ...(m.groups || {}) };
}

function lookup(ctx, ref) {
  return ref.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
}

/** 模板渲染：整個值只有一個 {…} 時保留原型別。 */
export function renderValue(value, ctx) {
  if (typeof value !== 'string') return value;
  const whole = WHOLE_TEMPLATE.exec(value);
  if (whole) return lookup(ctx, whole[1]);
  return value.replace(TEMPLATE, (m, ref) => {
    const v = lookup(ctx, ref);
    return v === undefined || v === null ? '' : String(v);
  });
}

/** 按場景入參的宣告轉型（宣告缺失時原樣保留）。只用於頂層的單個值；陣列和對象不轉型，只核對。 */
export function coerce(value, spec) {
  if (value === undefined || value === null || !spec?.type) return value;
  if (spec.type === 'integer' || spec.type === 'number') {
    const n = Number(value);
    return Number.isFinite(n) ? n : value;
  }
  if (spec.type === 'boolean' && typeof value === 'string') return value === 'true' ? true : value === 'false' ? false : value;
  if (spec.type === 'string' && typeof value !== 'string') return String(value);
  return value;
}

/**
 * 由 Action 的映射算出提交給 RPA 的入參；contract 有時按場景入參宣告轉型並做本地檢查。
 * 取值的 SQL 入參（rpa.sqlInput）按 SQL 模板渲染：{input.x} 轉成字面量，{locator.x} 只能是標識符（fetch-spec.renderSql）。
 * 映射裡有陣列或對象、或限定了組合時（store/structure.js）：缺值、超限、型別不符都帶欄位路徑（problems[].path）；
 * 有 rpa.combinations 時，代入後的入參要整組等於其中一組。預覽、試取值、正式調用和問答都用這一個函數。
 */
export function renderSceneInputs(action, { object, groups, input = {} }, contract = null) {
  const ctx = { locator: groups, object: object || {}, input };
  const get = ref => lookup(ctx, ref);
  const mapping = action.rpa?.inputs || {};
  // 對象、陣列和長文字整個代入：不轉型（避免變成 "[object Object]"），型別不合就擋下
  const native = new Set((action.inputs || []).filter(isNative).map(d => `input.${d.name}`));
  const nullable = nullableRefs(action);
  const structured = hasStructure(mapping) || !!action.rpa?.combinations || hasContract(action.inputs);
  const out = {};
  const problems = [];
  const add = (name, message, extra = {}) => problems.push({ name, ...(structured ? { path: at('rpa.inputs', name) } : {}), message, ...extra });
  // 直接推送到知識倉庫的配置沒有經過保存時的檢查：這裡再查一次，免得往下遞歸
  const broken = structured ? structureProblems(mapping) : [];
  if (broken.length) return { inputs: {}, problems: broken.map(p => ({ name: p.path, ...p })) };
  for (const [name, tpl] of Object.entries(mapping)) {
    const spec = contract?.inputs?.[name];
    let v;
    if (name === action.rpa?.sqlInput) {
      try { v = renderSql(tpl, { input, locator: groups || {}, object: object || {} }, action.inputs || []); } catch (err) {
        add(name, err.message);
        continue;
      }
    } else if (structured && (isStructure(tpl) || typeof tpl === 'string')) {
      const r = renderStructure(tpl, at('rpa.inputs', name), get, nullable);
      if (r.problems.length) {
        problems.push(...r.problems.map(p => ({ name, ...p })));
        continue;
      }
      const verbatim = isStructure(tpl) || native.has(wholeRef(tpl));
      v = verbatim ? r.value : coerce(r.value, spec);
      if (verbatim) eachLeaf(v, at('rpa.inputs', name), (x, path) => { if (looksLikeWriteSql(x)) problems.push({ name, path, code: 'write_sql', message: tr('代入後是寫入語句') }); });
    } else v = coerce(renderValue(tpl, ctx), spec);
    if (v === undefined || (v === '' && !native.has(wholeRef(tpl)))) {
      add(name, tr('映射結果為空'));
      continue;
    }
    if (!matchesType(v, spec?.type)) {
      add(name, tr('場景要的是 {want}，得到的是 {got}', { want: spec.type, got: typeOf(v) }), { code: 'type_mismatch' });
      continue;
    }
    if (spec?.enum && !spec.enum.some(e => e === v)) add(name, tr('不在可選值 {values} 內', { values: spec.enum.join(' / ') }));
    if (spec?.pattern && typeof v === 'string' && !new RegExp(spec.pattern, 'u').test(v)) add(name, tr('不符合格式 {pattern}', { pattern: spec.pattern }));
    out[name] = v;
  }
  if (contract?.inputs) {
    for (const [name, spec] of Object.entries(contract.inputs)) {
      if (!(name in out) && spec?.default === undefined && !problems.some(p => p.name === name) && spec?.required !== false) add(name, tr('場景入參沒有映射，也沒有預設值'));
    }
    for (const name of Object.keys(out)) if (!(name in contract.inputs)) add(name, tr('場景沒有這個入參'));
  }
  if (structured && !problems.length) problems.push(...structureProblems(out).map(p => ({ name: p.path, ...p })));
  const combinations = action.rpa?.combinations;
  if (combinations && !problems.length) {
    const matches = c => Object.entries(c).every(([k, tpl]) => {
      const r = renderStructure(tpl, k, get, nullable);
      return !r.problems.length && sameContent(isStructure(tpl) || native.has(wholeRef(tpl)) ? r.value : coerce(r.value, contract?.inputs?.[k]), out[k]);
    });
    if (!Array.isArray(combinations) || !combinations.some(matches)) {
      const names = Object.keys(combinations[0] || {});
      problems.push({ name: names.join(tr('、')), path: 'rpa.combinations', code: 'combination_not_approved', message: tr('這個組合沒有審閱過，不能調用') });
    }
  }
  return { inputs: out, problems };
}

const nullableRefs = action => {
  const names = new Set((action.inputs || []).filter(d => d.nullable === true).map(d => `input.${d.name}`));
  return ref => names.has(ref);
};

/** 記錄裡留的場景入參：由對象、陣列、長文字代入的位置換成摘要，其餘照提交的樣子。 */
export function sealSceneInputs(action, { object, groups, input = {} }, rendered) {
  const defs = action.inputs || [];
  if (!holdsNative(defs, input)) return rendered;
  const ctx = { locator: groups, object: object || {}, input: sealInputs(defs, input) };
  const native = new Set(defs.filter(isNative).map(d => `input.${d.name}`));
  return Object.fromEntries(Object.entries(rendered).map(([k, v]) => {
    const tpl = action.rpa.inputs[k];
    return [k, templateRefs(tpl).some(ref => native.has(ref)) ? renderStructure(tpl, k, ref => lookup(ctx, ref), nullableRefs(action)).value : v];
  }));
}

/** 給人看的一條渲染問題：有欄位路徑時用路徑。 */
export const problemText = p => `${p.path && p.path !== 'rpa.combinations' ? p.path : p.name} ${p.message}`;

/**
 * 只讀確認還蓋不蓋得住這次的修改：場景、版本相同還不夠。映射裡有陣列或對象、限定了組合、或場景登記了
 * operationInputs，或調用者能給對象、陣列、長文字時，同一個場景能調用不同的東西，所以映射、組合、調用者能給的
 * 範圍（schema、上限、預設值）或管道一變就要重新確認。
 * 其餘 Action 返回 null（照原來的規則，只看場景和版本）。
 */
export function reviewScope(action, pipeline) {
  const { inputs, combinations, sceneId } = action.rpa || {};
  if (!hasStructure(inputs) && !combinations && !pipeline?.rpa?.operationInputs?.[sceneId] && !hasContract(action.inputs)) return null;
  return exact({ pipelineId: action.pipelineId, inputs, combinations, caller: (action.inputs || []).map(d => ({ name: d.name, type: d.type, pattern: d.pattern, enum: d.enum, default: d.default, from: d.from, ...(isContract(d) ? contractTerms(d) : {}) })) });
}

/** 契約入參裡決定「調用者能給什麼」的部分，不含標籤和示例；存檔重載後不變。 */
export const contractTerms = d => ({ name: d.name, type: d.type, required: d.required === true, nullable: d.nullable === true, maxLength: d.maxLength, pattern: d.pattern, enum: d.enum, schema: d.schema, default: d.default });

/** 場景有陣列或對象入參、又還沒登記 operationInputs 時，頂層整個由調用者決定、也沒有限定組合的入參：保存時提醒。 */
export function openInputs({ rpa, kind, inputs = [] }, pipeline) {
  if (kind !== '取值' || !(hasStructure(rpa?.inputs) || inputs.some(isStructured)) || pipeline?.rpa?.operationInputs?.[rpa.sceneId]) return [];
  return Object.entries(rpa.inputs).filter(([k, v]) => wholeRef(v)?.startsWith('input.') && !rpa.combinations?.some(c => Object.hasOwn(c, k))).map(([k]) => k);
}

/** 通用調用場景（管道的 rpa.operationInputs）裡，決定「調用什麼」的入參有沒有寫死。沒問題返回 null。 */
export function operationProblem(rpa, pipeline) {
  const names = pipeline?.rpa?.operationInputs?.[rpa?.sceneId];
  const loose = rpa?.inputs && names ? looseOperationInputs(rpa, names) : [];
  if (!loose.length) return null;
  return { code: 'operation_not_fixed', message: tr('場景 {id} 的入參 {list} 決定調用什麼，不能由調用者或客體決定：請寫成固定值，或在 rpa.combinations 裡逐組列出審閱過的值', { id: rpa.sceneId, list: loose.join(tr('、')) }) };
}

const sameValue = (a, b) => (typeof a === 'number' || typeof b === 'number' ? Number(a) === Number(b) && String(a).trim() !== '' : String(a) === String(b));

/** 守衛：每一項都要精確滿足。返回失敗項的實際值與期望值。 */
export function evaluateExpect(action, output, { object, groups, input = {} }) {
  const ctx = { locator: groups, object: object || {}, input };
  const failures = [];
  for (const e of action.check?.expect || []) {
    const actual = output ? lookup(output, e.output) : undefined;
    if (e.nonEmpty) {
      const empty = actual === undefined || actual === null || (typeof actual === 'string' && !actual.trim()) || (Array.isArray(actual) && !actual.length) || (typeof actual === 'object' && actual && !Array.isArray(actual) && !Object.keys(actual).length);
      if (empty) failures.push({ output: e.output, rule: 'nonEmpty', expected: tr('非空'), actual: actual ?? null });
    } else {
      const expected = renderValue(e.equals, ctx);
      if (actual === undefined || actual === null || !sameValue(actual, expected)) failures.push({ output: e.output, rule: 'equals', expected, actual: actual ?? null });
    }
  }
  return { ok: failures.length === 0, failures };
}

/** 證據摘要：keep 的欄位存原值；digest 的欄位只存 sha256 與長度。 */
export function evidenceOf(action, output) {
  const outputs = {};
  const digests = {};
  for (const k of action.evidence?.keep || []) if (output && output[k] !== undefined) outputs[k] = output[k];
  for (const k of action.evidence?.digest || []) {
    if (!output || output[k] === undefined || output[k] === null) continue;
    const text = typeof output[k] === 'string' ? output[k] : JSON.stringify(output[k]);
    digests[k] = { sha256: crypto.createHash('sha256').update(text).digest('hex'), length: text.length };
  }
  return { outputs, digests };
}
