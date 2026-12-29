// 寫入 Action 的定義（docs/api/action-write.md）：鎖定一個獲批准的場景版本、照抄策略的入參映射，加上審閱過的查詢模板。
// 目標專案、表名規則、生命週期、逾時、來源表都以伺服器的策略為準；定義裡只留策略摘要，用來發現策略在發布後變了。
import crypto from 'node:crypto';
import { RuleError } from './validity.js';
import { tr } from '../i18n/index.js';
import { normalizeCallerInputs, coerceInput, renderSql, inputRefs } from './fetch-spec.js';
import { checkWriteSelect } from './write-sql.js';
import { TABLE_RE, digestOf, sha256 } from './write-policy.js';

const clean = v => (typeof v === 'string' ? v.trim() : v);
const bad = (message, code = 'invalid_input', status = 400, extra = {}) => Object.assign(new RuleError(message, status, code), extra);
/** 執行請求裡固定的鍵：查詢模板的參數不能和它們同名。 */
export const RESERVED_INPUTS = ['tableName', 'project', 'sql', 'lifecycleDays'];
const TEMPLATE = /\{(write\.[A-Za-z]+)\}/g;

const sqlDigest = sql => sha256(String(sql).trim());
function sqlProblems(sql, policy, opts) {
  const { problems, ...rest } = checkWriteSelect(sql, policy.query, opts);
  return { problems, ...rest };
}

/** 管道裡會影響「寫到哪裡」的設定：地址、執行位置、Worker、標頭名。發布後改了就要重新發布。 */
export const pipelineDigest = p => digestOf({ id: p.id, type: p.type, baseUrl: p.baseUrl, headers: p.headers || {}, target: p.rpa?.target || null, workerId: p.rpa?.workerId || null });

/**
 * 規範化寫入 Action 的專屬欄位。policy 是伺服器策略裡批准這個場景版本的那一項。
 * 調用者能定的只有：查詢模板（write.sql）和它的參數（inputs）；其他一律照策略，傳了不同的就拒絕。
 */
export function normalizeWriteAction(input, policy) {
  for (const k of ['check', 'evidence', 'result', 'answers', 'locator', 'request', 'cacheSec', 'schedule', 'output']) {
    const v = input[k];
    if (v === undefined || v === null || (Array.isArray(v) && !v.length)) continue;
    throw bad(tr('寫入 Action 沒有 {name}：判定規則、快取和目標都由伺服器的策略決定', { name: k }));
  }
  const write = input.write ?? {};
  if (typeof write !== 'object' || Array.isArray(write)) throw bad(tr('write 必須是對象'));
  // policyId、policyHash 是伺服器記下的，帶回來不出錯，但不採用
  const extra = Object.keys(write).filter(k => !['sql', 'policyId', 'policyHash'].includes(k));
  if (extra.length) throw bad(tr('不接受調用者提交的寫入策略：{list}。目標專案、表名規則、生命週期、來源表和逾時只能由伺服器的策略決定', { list: extra.join(', ') }), 'write_policy_not_accepted');
  if (input.policy !== undefined || input.writePolicy !== undefined) throw bad(tr('不接受調用者提交的寫入策略：{list}。目標專案、表名規則、生命週期、來源表和逾時只能由伺服器的策略決定', { list: input.policy !== undefined ? 'policy' : 'writePolicy' }), 'write_policy_not_accepted');
  const r = input.rpa || {};
  if (r.inputs !== undefined && digestOf(r.inputs) !== digestOf(policy.inputs)) throw bad(tr('入參映射與寫入策略不同：寫入 Action 的映射必須照策略，不能修改'), 'write_mapping_changed', 409);
  const caller = normalizeCallerInputs(input.inputs);
  if (caller.problems.length) throw bad(caller.problems.map(p => p.message).join(tr('；')), 'input_unchecked');
  const inputs = caller.inputs;
  for (const d of inputs) {
    if (RESERVED_INPUTS.includes(d.name)) throw bad(tr('查詢參數不能叫 {name}：這個名字保留給執行請求', { name: d.name }));
    if (d.from) throw bad(tr('寫入 Action 的參數 {name} 不能從客體或附件取值：要用 pattern 或 enum 限定', { name: d.name }));
    if (d.type === 'list') throw bad(tr('寫入 Action 的參數 {name} 不支持列表', { name: d.name }));
  }
  let sql = clean(write.sql) || null;
  if (policy.query.callerSql) {
    if (sql || inputs.length) throw bad(tr('這個策略由調用者在執行時提交查詢（callerSql）：定義裡不能再寫 write.sql 或參數'));
    sql = null;
  } else {
    if (!sql) throw bad(tr('write.sql 必填：審閱過的單條 SELECT，參數寫 {input.名稱}'));
    if (policy.query.sha256 && !policy.query.sha256.includes(sqlDigest(sql))) throw bad(tr('查詢的 SHA-256 不在策略批准的清單內：{hash}', { hash: sqlDigest(sql) }), 'write_sql_rejected');
    const { problems } = sqlProblems(sql, policy, { template: true });
    if (problems.length) throw bad(tr('查詢不符合寫入策略：{list}', { list: problems.join(tr('；')) }), 'write_sql_rejected', 400, { problems });
    const used = inputRefs(sql);
    for (const name of used) {
      const def = inputs.find(d => d.name === name);
      if (!def) throw bad(tr('引用了 {ref}，但 inputs 裡沒有宣告調用者入參「{name}」', { ref: `{input.${name}}`, name }));
      if (def.default === undefined) def.required = true;
    }
    const unused = inputs.filter(d => !used.includes(d.name));
    if (unused.length) throw bad(tr('調用者入參 {list} 沒有在查詢裡用到', { list: unused.map(d => d.name).join(tr('、')) }));
  }
  return {
    rpa: { sceneId: policy.sceneId, revision: policy.revision, contentHash: policy.contentHash, loginRole: null, inputs: { ...policy.inputs } },
    inputs,
    write: { sql, policyId: policy.id, policyHash: policy.hash }
  };
}

/** 寫入 Action 仍然和策略一致嗎；不一致時拋錯（發布前、受理時、派發前都核對）。 */
export function assertPolicyMatches(action, policy) {
  if (action.write?.policyHash !== policy.hash) throw bad(tr('{id} 發布之後，伺服器的寫入策略變了：請重新預檢並發布', { id: action.id }), 'write_policy_changed', 409);
  if (digestOf(action.rpa?.inputs || {}) !== digestOf(policy.inputs)) throw bad(tr('入參映射與寫入策略不同：寫入 Action 的映射必須照策略，不能修改'), 'write_mapping_changed', 409);
}

/**
 * 一次執行請求 → 要寫的內容。body 只認 inputs 和 confirmWrite；inputs 只認 tableName、project（要與策略相同）、
 * sql（策略允許時）和查詢模板宣告的參數。返回 { target, sql, callerInputs, scene } ，scene 是交給 RPA 的入參。
 */
export function resolveWriteRequest(action, policy, body, { now = Date.now(), confirm = true } = {}) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const unknownTop = Object.keys(b).filter(k => !['inputs', 'confirmWrite'].includes(k));
  if (unknownTop.length) throw bad(tr('執行寫入只接受 inputs 和 confirmWrite；不認識：{list}', { list: unknownTop.join(', ') }));
  const given = b.inputs && typeof b.inputs === 'object' && !Array.isArray(b.inputs) ? b.inputs : {};
  const names = (action.inputs || []).map(d => d.name);
  const known = ['tableName', 'project', ...(policy.query.callerSql ? ['sql'] : []), ...names];
  const unknown = Object.keys(given).filter(k => !known.includes(k));
  if (unknown.length) throw bad(tr('這個寫入 Action 不接受參數 {list}；可用：{known}', { list: unknown.join(', '), known: known.join(', ') }));
  const tableName = given.tableName;
  if (typeof tableName !== 'string' || !tableName) throw bad(tr('inputs.tableName 必填：要新建的目標表名'), 'missing_inputs');
  if (confirm) {
    if (b.confirmWrite === undefined || b.confirmWrite === null || b.confirmWrite === '') throw bad(tr('要在頂層的 confirmWrite 重新輸入目標表名，才會執行寫入'), 'confirm_write_required');
    if (b.confirmWrite !== tableName) throw bad(tr('confirmWrite 必須和 inputs.tableName 完全相同'), 'confirm_write_mismatch');
  }
  if (given.project !== undefined && given.project !== policy.target.project) throw bad(tr('目標專案只能是 {project}', { project: policy.target.project }), 'write_target_not_allowed');
  if (!TABLE_RE.test(tableName) || !new RegExp(policy.target.tablePattern, 'u').test(tableName)) throw bad(tr('目標表名「{name}」不符合策略的規則 {pattern}', { name: tableName.slice(0, 80), pattern: policy.target.tablePattern }), 'write_target_not_allowed');
  if (policy.query.sources.some(s => s.table === tableName || s.table === `${policy.target.project}.${tableName}`)) throw bad(tr('目標表不能是來源表'), 'write_target_not_allowed');
  const callerInputs = {};
  let sql;
  if (policy.query.callerSql) {
    if (typeof given.sql !== 'string' || !given.sql.trim()) throw bad(tr('inputs.sql 必填：單條 SELECT'), 'missing_inputs');
    sql = given.sql.trim();
    if (policy.query.sha256 && !policy.query.sha256.includes(sqlDigest(sql))) throw bad(tr('查詢的 SHA-256 不在策略批准的清單內：{hash}', { hash: sqlDigest(sql) }), 'write_sql_rejected');
  } else {
    for (const d of action.inputs || []) {
      const raw = given[d.name] ?? d.default;
      if (raw === undefined || raw === null || raw === '') throw bad(tr('缺少參數：{list}', { list: d.label || d.name }), 'missing_inputs');
      callerInputs[d.name] = coerceInput(d, raw, { now });
    }
    sql = renderSql(action.write.sql, { input: callerInputs }, action.inputs || []);
  }
  // 代入參數之後再完整檢查一次：分區的值、長度、LIMIT 都以真正要執行的這一條為準
  const checked = sqlProblems(sql, policy);
  if (checked.problems.length) throw bad(tr('查詢不符合寫入策略：{list}', { list: checked.problems.join(tr('；')) }), 'write_sql_rejected', 400, { problems: checked.problems });
  const target = { project: policy.target.project, tableName, lifecycleDays: policy.target.lifecycleDays };
  return { target, sql, sqlSha256: sqlDigest(sql), source: checked.source, partition: checked.partitionValue, limit: checked.limit, callerInputs, scene: renderWriteInputs(policy, { ...target, sql }) };
}

/** 策略的映射 → 交給 RPA 的入參；整個值就是一個變量時保留原型別。 */
export function renderWriteInputs(policy, values) {
  const get = ref => values[ref.slice(6)];
  return Object.fromEntries(Object.entries(policy.inputs).map(([k, v]) => {
    if (typeof v !== 'string') return [k, v];
    const whole = /^\{(write\.[A-Za-z]+)\}$/.exec(v);
    return [k, whole ? get(whole[1]) : v.replace(TEMPLATE, (m, ref) => String(get(ref)))];
  }));
}

/** 用場景目前的契約核對入參和回顯的出參；返回給人看的問題列表，空的才可以發布或派發。 */
export function writeContractProblems(policy, contract, scene = null) {
  const out = [];
  const add = (code, name, text) => out.push({ level: 'error', code, name, text });
  for (const name of Object.keys(policy.inputs)) if (!(name in contract.inputs)) add('input_removed', name, tr('場景沒有入參 {name}', { name }));
  for (const [name, spec] of Object.entries(contract.inputs)) if (!(name in policy.inputs) && spec.default === undefined) add('input_unmapped', name, tr('場景的入參 {name} 沒有預設值，策略也沒有給', { name }));
  const root = p => String(p).split('.')[0];
  const o = policy.outputs;
  for (const name of new Set([o.project, o.tableName, o.lifecycleDays, o.instanceId, o.accepted.output].map(root))) if (!(name in contract.outputs)) add('output_removed', name, tr('場景沒有出參 {name}：無法核對寫到了哪裡', { name }));
  if (scene) {
    for (const [name, v] of Object.entries(scene)) {
      const spec = contract.inputs[name];
      if (!spec) continue;
      if (spec.enum && !spec.enum.some(e => String(e) === String(v))) add('input_enum', name, tr('入參 {name} 的值不在場景的可選值內', { name }));
      if (spec.pattern && typeof v === 'string') {
        let re = null;
        try { re = new RegExp(spec.pattern, 'u'); } catch { re = null; }
        if (re && !re.test(v)) add('input_pattern', name, tr('入參 {name} 的值不符合場景要求的格式', { name }));
      }
    }
  }
  return out;
}

const at = (obj, path) => String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
/** 核對 RPA 返回的結果：專案、表名、生命週期、受理標記逐項相等，任務實例 ID 非空。 */
export function checkWriteOutput(policy, target, output) {
  const o = policy.outputs;
  const failures = [];
  const want = (name, expected, same) => { const actual = at(output, name); if (!same(actual)) failures.push({ output: name, expected, actual: actual === undefined ? null : actual }); };
  want(o.project, target.project, v => v === target.project);
  want(o.tableName, target.tableName, v => v === target.tableName);
  want(o.lifecycleDays, target.lifecycleDays, v => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) && Number(v) === target.lifecycleDays);
  want(o.accepted.output, o.accepted.equals, v => v === o.accepted.equals);
  const raw = at(output, o.instanceId);
  const instanceId = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
  if (!/^[\x21-\x7e]{1,200}$/.test(instanceId)) failures.push({ output: o.instanceId, expected: tr('非空'), actual: raw === undefined ? null : typeof raw === 'string' ? raw.slice(0, 80) : raw });
  return { ok: !failures.length, failures, instanceId: failures.length ? null : instanceId };
}

/** 寫入 Action 的配置雜湊：發布時記下，受理和派發前比對。 */
export function writeActionHash(action) {
  return crypto.createHash('sha256').update(digestOf({ kind: action.kind, pipelineId: action.pipelineId, rpa: action.rpa, inputs: action.inputs || [], write: action.write || null, permission: action.permission })).digest('hex');
}
