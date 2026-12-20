// 現有 RPA 校驗 Action 直接改種類成取值（設計 fetch-actions.md §9）。
// 同一個 ID；保留場景、定位、固定值和「等於」守衛；去掉證據、排程和數據欄位上的「非空」守衛；只讀確認要重新做。
// 沒有調用者入參、又能直接列出返回欄位的（例如查詢表結構）可以批量轉換並確認只讀；其餘打開編輯器逐個補。
import { detectSqlInput, sqlLimit, DEFAULT_MAX_ROWS, MAX_ROWS, DEFAULT_CACHE_SEC } from '../store/fetch-spec.js';
import { actionDrift } from './rpa-review.js';
import { tr } from '../i18n/index.js';

/** 名稱或固定值是預發、灰度環境的：批量時預設不勾，問答不該讀預發環境。 */
const PREPROD_RE = /预发|預發|灰度|staging|pre-?prod/i;
const TEXTY_RE = /sql|ddl|create|text|content|detail/i;
const root = p => String(p).split('.')[0];

export function isPreprod(action) {
  const fixed = Object.values(action.rpa?.inputs || {}).filter(v => typeof v === 'string' && !/^\s*(SELECT|WITH)\b/i.test(v) && !/\{[^}]+\}/.test(v));
  return [action.name, ...fixed].some(v => PREPROD_RE.test(String(v || '')));
}

function fieldType(name, spec) {
  if (TEXTY_RE.test(name)) return 'text';
  if (spec?.type === 'integer') return 'integer';
  if (spec?.type === 'number') return 'number';
  return 'string';
}

/**
 * 轉成取值後的 Action（還沒寫入）：target 是要鎖定的場景版本 { to, contentHash, contract }。
 * 返回 { action, notes }；notes 是給負責人看的說明（例如守衛出參改名、返回欄位怎麼選的）。
 */
export function convertedAction(action, { to, contentHash, contract } = {}) {
  const notes = [];
  const inputs = { ...(action.rpa?.inputs || {}) };
  const sqlInput = detectSqlInput(inputs, contract);
  const expect = action.check?.expect || [];
  const equals = expect.filter(e => !e.nonEmpty && e.equals !== undefined && e.equals !== null).map(e => ({ output: e.output, equals: e.equals }));
  const dropped = expect.filter(e => e.nonEmpty).map(e => e.output);
  if (dropped.length) notes.push(tr('去掉數據欄位上的「非空」守衛 {list}：查無資料也是有效的結果', { list: dropped.join(tr('、')) }));
  const outputs = contract?.outputs || {};
  let result;
  if (sqlInput) {
    const limit = sqlLimit(inputs[sqlInput]);
    result = { shape: 'table', maxRows: Math.min(MAX_ROWS, limit || DEFAULT_MAX_ROWS), table: { columns: 'columns', rows: 'rows' }, fields: [], primary: null };
    notes.push(tr('SQL 場景：要改寫查詢條件（WHERE）和返回的列，試取值一次後再挑欄位'));
  } else {
    const guarded = new Set(equals.map(e => root(e.output)));
    let names = [...new Set(dropped.map(root))].filter(n => !contract || n in outputs);
    if (!names.length && contract) {
      const rest = Object.keys(outputs).filter(n => !guarded.has(n));
      const texty = rest.filter(n => TEXTY_RE.test(n));
      names = texty.length ? texty : rest;
      const gone = dropped.filter(n => !(root(n) in outputs));
      if (gone.length && names.length) notes.push(tr('v{n} 沒有出參 {old}：返回欄位改用 {list}', { n: to, old: gone.join(tr('、')), list: names.join(tr('、')) }));
    }
    const fields = names.map(n => ({ name: n, label: outputs[n]?.description ? String(outputs[n].description).slice(0, 40) : null, type: fieldType(n, outputs[n]) }));
    result = { shape: 'record', maxRows: DEFAULT_MAX_ROWS, fields, primary: fields[0]?.name || null };
  }
  const converted = {
    id: action.id,
    name: action.name,
    kind: '取值',
    description: action.description || null,
    objectKinds: action.objectKinds || [],
    pipelineId: action.pipelineId,
    rpa: {
      sceneId: action.rpa.sceneId,
      revision: to ?? action.rpa.revision,
      contentHash: contentHash ?? action.rpa.contentHash,
      loginRole: (contract ? contract.loginRole : action.rpa.loginRole) || null,
      inputs,
      ...(sqlInput ? { sqlInput } : {})
    },
    locator: action.locator || null,
    check: { mode: 'exists', expect: equals },
    inputs: [],
    result,
    answers: { questions: [], keywords: [] },
    cacheSec: DEFAULT_CACHE_SEC,
    permission: 'consumer',
    review: { readOnly: false },
    enabled: false
  };
  return { action: converted, sqlInput, notes };
}

/** 批量轉換時寫入的內容：原來啟用且確認過只讀的，確認只讀後照舊啟用；草稿轉完仍是草稿。 */
export function batchWrite(original, converted) {
  const enabled = original.enabled !== false && original.review?.readOnly === true;
  return { ...converted, enabled, review: { readOnly: enabled } };
}

/**
 * 轉換計劃（只讀，不寫）：沿用審閱計劃按場景分組、讀場景目前的發布版本，每個 Action 給出轉換後的內容、
 * 影響（引用它的知識條數、靠它校驗的條目）、問題、模式（batch 可以批量轉換並確認只讀 / editor 要打開編輯器補 / blocked 不能轉）
 * 和審閱版本（授權金鑰批量轉換時逐個附上）。
 *   review     reviewPlan 的結果
 *   impactOf   id → { references, validatedBy }
 *   activeOf   id → 還沒結束的執行
 *   versionOf  (writeInput) → reviewVersion（planAction 拋錯時返回 { error }）
 */
export function convertPlan({ review, impactOf, activeOf, versionOf, actionOf }) {
  const groups = [];
  const skipped = [...review.skipped];
  for (const g of review.groups) {
    const out = { pipelineId: g.pipelineId, pipelineName: g.pipelineName, sceneId: g.sceneId, sceneName: g.sceneName, description: g.description, to: g.to, contentHash: g.contentHash, error: g.error, errorCode: g.errorCode, conformance: g.conformance, changes: g.changes, contract: g.contract, actions: [] };
    groups.push(out);
    for (const e of g.actions) {
      const original = actionOf(e.id);
      const impact = impactOf(e.id);
      const active = activeOf(e.id);
      const entry = { id: e.id, name: original.name, from: original.rpa.revision, to: g.to, enabled: original.enabled !== false, reviewed: original.review?.readOnly === true, state: e.state, impact: { references: impact.references.length, validatedBy: impact.validatedBy.length, referenceIds: impact.references.slice(0, 20), validatedIds: impact.validatedBy.slice(0, 20) }, preprod: isPreprod(original), problems: [], notes: [], mode: 'blocked', defaultChecked: false, action: null, reviewVersion: null };
      out.actions.push(entry);
      if (original.kind === '取值') { entry.problems.push({ level: 'error', code: 'already_fetch', text: tr('{id} 已經是取值 Action', { id: e.id }) }); continue; }
      if (g.error) { entry.problems.push({ level: 'error', code: g.errorCode, text: g.error }); continue; }
      const { action, sqlInput, notes } = convertedAction(original, { to: g.to, contentHash: g.contentHash, contract: g.contract });
      entry.notes = notes;
      entry.problems.push(...actionDrift(action, g.contract, g.to));
      if (active.length) entry.problems.push({ level: 'error', code: 'executions_active', text: tr('{id} 還有 {n} 個沒結束的執行：等它們結束再轉', { id: e.id, n: active.length }) });
      if (impact.validatedBy.length) entry.problems.push({ level: 'warn', code: 'validation_lost', text: tr('{n} 條知識靠它校驗：轉成取值後這些條目到期時，要另配校驗 Action，或由負責人確認續期', { n: impact.validatedBy.length }) });
      if (entry.preprod) entry.problems.push({ level: 'warn', code: 'preprod', text: tr('名稱或固定值是預發環境：問答不該讀預發環境，預設不勾') });
      const blocked = entry.problems.some(p => p.level === 'error');
      const needsEditor = !!sqlInput || !action.result.fields.length;
      entry.mode = blocked ? 'blocked' : needsEditor ? 'editor' : 'batch';
      entry.defaultChecked = entry.mode === 'batch' && !entry.preprod;
      const write = entry.mode === 'batch' ? batchWrite(original, action) : action;
      entry.action = write;
      if (!blocked) {
        const v = versionOf(write);
        if (v?.error) {
          entry.problems.push({ level: 'error', code: v.code || 'invalid_input', text: v.error });
          entry.mode = 'blocked';
          entry.defaultChecked = false;
        } else entry.reviewVersion = v;
      }
    }
  }
  return { groups, skipped };
}
