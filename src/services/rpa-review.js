// RPA Action 的版本狀態與批量審閱（docs/design/rpa-integration.md §9）。
// 一個場景常登記多個 Action（例如每張表一個），RPA 發布新版本後它們一起落後；
// 審閱的是「場景的新版本仍然只讀」，所以按場景分組：同一組只看一次版本差異，一次採用。
import { conformance } from './rpa.js';
import { templateRefs, coerce } from '../store/rpa.js';
import { isStructure, matchesType, typeOf, wholeRef } from '../store/structure.js';
import { isNative } from '../store/input-contract.js';
import { WRITE_KIND } from '../store/model.js';
import { tr } from '../i18n/index.js';

/**
 * Action 相對場景目前發布版本的狀態：
 *   current 已審閱、鎖定的就是發布版本；outdated 場景發布了新版本，等審閱；draft 還沒確認只讀；
 *   unpublished / archived / scene_missing 場景不能用；unknown 讀不到 RPA；none 不是 RPA Action。
 * scene 為 undefined 表示讀不到 RPA，null 表示 RPA 上沒有這個場景。
 */
export function reviewState(action, scene) {
  if (!action?.rpa) return 'none';
  if (scene === undefined) return 'unknown';
  if (scene === null) return 'scene_missing';
  if (scene.archived) return 'archived';
  if (!scene.publishedRevision) return 'unpublished';
  // 寫入 Action 不走只讀審閱：狀態另外命名，批量審閱（REVIEWABLE）不會列入
  if (action.kind === WRITE_KIND) {
    if (action.enabled === false || action.review?.controlledWrite !== true) return 'write_draft';
    return scene.publishedRevision === action.rpa.revision ? 'current' : 'write_outdated';
  }
  if (action.review?.readOnly !== true) return 'draft';
  return scene.publishedRevision === action.rpa.revision ? 'current' : 'outdated';
}

/** 可以審閱（採用目前發布版本）的狀態。 */
export const REVIEWABLE = new Set(['outdated', 'draft']);

const specFields = ['type', 'enum', 'default', 'pattern'];
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function diffFields(before, after, fields) {
  return fields.filter(f => !same(before[f], after[f])).map(f => ({ field: f, before: before[f] ?? null, after: after[f] ?? null }));
}

function diffMap(before = {}, after = {}, fields) {
  const added = Object.keys(after).filter(k => !(k in before)).map(name => ({ name, ...after[name] }));
  const removed = Object.keys(before).filter(k => !(k in after)).map(name => ({ name, ...before[name] }));
  const changed = Object.keys(after).filter(k => k in before).map(name => ({ name, changes: diffFields(before[name], after[name], fields) })).filter(x => x.changes.length);
  return { added, removed, changed };
}

/**
 * 兩個版本的場景契約差異：入參、出參、登入角色、期限、獨立斷言條數、腳本、Secrets。
 * same 為 true 表示契約沒變（步驟仍可能變了：內容雜湊不同時，人還是要看一眼）。
 */
export function contractDiff(before, after) {
  const pair = (a, b) => (same(a, b) ? null : { before: a ?? null, after: b ?? null });
  const secretsBefore = before.secrets || [];
  const secretsAfter = after.secrets || [];
  const diff = {
    inputs: diffMap(before.inputs, after.inputs, specFields),
    outputs: diffMap(before.outputs, after.outputs, ['type']),
    loginRole: pair(before.loginRole, after.loginRole),
    deadlineMs: pair(before.deadlineMs, after.deadlineMs),
    verifyCount: pair(before.verifyCount, after.verifyCount),
    script: pair(!!before.script, !!after.script),
    secrets: same([...secretsBefore].sort(), [...secretsAfter].sort()) ? null : { added: secretsAfter.filter(s => !secretsBefore.includes(s)), removed: secretsBefore.filter(s => !secretsAfter.includes(s)) }
  };
  const empty = m => !m.added.length && !m.removed.length && !m.changed.length;
  diff.same = empty(diff.inputs) && empty(diff.outputs) && !diff.loginRole && !diff.deadlineMs && !diff.verifyCount && !diff.script && !diff.secrets;
  return diff;
}

/**
 * 一個入參的映射代入後會是什麼型別，和契約對不對得上；代入之前就看得出來的才報。返回對不上的型別，沒問題返回 null。
 * 單個值照渲染時的規則先轉型；整個值是一個調用者入參時看它宣告的型別，清單可以交給陣列；
 * 原生的對象、陣列和長文字不轉型，型別要一樣。
 */
function wrongType(value, spec, callerInputs) {
  if (isStructure(value)) return matchesType(value, spec.type) ? null : typeOf(value);
  const nested = spec.type === 'array' || spec.type === 'object';
  const ref = wholeRef(value);
  if (ref) {
    const def = ref.startsWith('input.') ? callerInputs.find(d => `input.${d.name}` === ref) : null;
    const type = def?.type || 'string';
    if (isNative(def)) return [undefined, null, type].includes(spec.type) ? null : type;
    return nested && !(type === 'list' && spec.type === 'array') ? type : null;
  }
  if (templateRefs(value).length) return nested ? 'string' : null;
  return matchesType(coerce(value, spec), spec.type) ? null : typeOf(value);
}

/**
 * 用新版本的契約檢查 Action 的入參映射、固定值和守衛還對不對得上。
 * error：照原樣採用會出錯（RPA 拒收，或守衛永遠不通過、把有效的知識判成不符），要先修改；warn：可以採用，但要知道。
 */
export function actionDrift(action, contract, number) {
  const out = [];
  const add = (level, code, name, text) => out.push({ level, code, name, text });
  const mapped = action.rpa?.inputs || {};
  for (const [name, value] of Object.entries(mapped)) {
    const spec = contract.inputs[name];
    if (!spec) {
      add('error', 'input_removed', name, tr('v{n} 沒有入參 {name}：要從入參映射裡刪掉', { n: number, name }));
      continue;
    }
    const got = wrongType(value, spec, action.inputs || []);
    if (got) {
      add('error', 'input_type', name, tr('v{n} 的入參 {name} 是 {want}，現在的映射給的是 {got}：要先修改映射', { n: number, name, want: spec.type, got }));
      continue;
    }
    if (isStructure(value) || templateRefs(value).length) continue; // 從客體定位、調用者取值：具體值要用客體或示例預覽
    if (spec.enum && !spec.enum.some(e => String(e) === String(value))) add('error', 'fixed_enum', name, tr('入參 {name} 的固定值「{value}」不在 v{n} 的可選值 {values} 內', { name, value, n: number, values: spec.enum.join(' / ') }));
    else if (spec.pattern && typeof value === 'string') {
      let re = null;
      try { re = new RegExp(spec.pattern, 'u'); } catch { re = null; }
      if (re && !re.test(value)) add('error', 'fixed_pattern', name, tr('入參 {name} 的固定值「{value}」不符合 v{n} 的格式 {pattern}', { name, value, n: number, pattern: spec.pattern }));
    }
  }
  for (const [name, spec] of Object.entries(contract.inputs)) {
    if (!(name in mapped) && spec.default === undefined) add('error', 'input_unmapped', name, tr('v{n} 新增的入參 {name} 沒有預設值：要在入參映射裡填上', { n: number, name }));
  }
  const root = path => String(path).split('.')[0];
  for (const e of action.check?.expect || []) {
    if (!(root(e.output) in contract.outputs)) add('error', 'guard_output_removed', e.output, tr('v{n} 沒有出參 {name}：這項判定規則會永遠不通過，要改掉或刪掉', { n: number, name: e.output }));
  }
  if (action.kind === '取值') {
    // 取值：返回欄位引用的出參（SQL 場景的列名在 rows 裡，不在契約裡，不檢查；SQL 入參被刪時上面的 input_removed 已報）
    if (!action.result?.table) {
      // 設了 result.path 時欄位是那個出參裡面的鍵，只查出參本身
      const names = action.result?.path ? [action.result.path] : (action.result?.fields || []).map(f => f.name);
      for (const f of names.map(name => ({ name }))) {
        if (!(root(f.name) in contract.outputs)) add('error', 'field_output_removed', f.name, tr('v{n} 沒有出參 {name}：返回欄位要改掉或刪掉', { n: number, name: f.name }));
      }
    }
  }
  const ev = action.evidence || {};
  for (const name of new Set([...(ev.keep || []), ...(ev.digest || [])])) {
    if (!(root(name) in contract.outputs) && !out.some(p => p.name === name)) add('warn', 'evidence_output_removed', name, tr('v{n} 沒有出參 {name}：證據裡不會再有這一項', { n: number, name }));
  }
  return out;
}

/**
 * 審閱計劃：把要審閱的 Action 按（管道, 場景）分組，每組讀一次場景與目前發布版本的契約，
 * 對每個舊版本給出差異，對每個 Action 檢查映射。只讀 RPA，不寫知識庫。
 *   clientOf(pipeline) → RpaClient；writeProblem(spec) → 會寫入數據的場景（store.writeSceneProblem），不能走只讀審閱
 */
export async function reviewPlan({ actions, pipelines, clientOf, writeProblem = () => null }) {
  const skipped = [];
  const byKey = new Map();
  for (const a of actions) {
    const p = pipelines.get(a.pipelineId);
    if (!a.rpa || p?.type !== 'rpa') { skipped.push({ id: a.id, code: 'not_rpa_action', reason: tr('Action {id} 不是 RPA Action', { id: a.id }) }); continue; }
    const write = writeProblem(a);
    if (write) { skipped.push({ id: a.id, code: write.code, reason: write.message }); continue; }
    const key = `${p.id}\u0000${a.rpa.sceneId}`;
    if (!byKey.has(key)) byKey.set(key, { pipeline: p, sceneId: a.rpa.sceneId, actions: [] });
    byKey.get(key).actions.push(a);
  }
  const roleCache = new Map();
  const groups = [];
  for (const { pipeline, sceneId, actions: list } of byKey.values()) {
    const client = clientOf(pipeline);
    const g = { pipelineId: pipeline.id, pipelineName: pipeline.name, sceneId, sceneName: null, description: null, to: null, contentHash: null, contract: null, conformance: [], changes: [], actions: [], error: null, errorCode: null };
    groups.push(g);
    const entry = (a, state, problems = []) => ({ id: a.id, name: a.name, from: a.rpa.revision, enabled: a.enabled !== false, reviewed: a.review?.readOnly === true, state, problems, blocked: problems.some(p => p.level === 'error') });
    let scene;
    try {
      scene = await client.scene(sceneId);
    } catch (err) {
      const missing = err.status === 404;
      g.errorCode = missing ? 'scene_missing' : 'rpa_unreachable';
      g.error = missing ? tr('RPA 上找不到場景 {id}', { id: sceneId }) : tr('讀不到場景 {id}：{message}', { id: sceneId, message: err.message });
      g.actions = list.map(a => entry(a, missing ? 'scene_missing' : 'unknown'));
      continue;
    }
    g.sceneName = scene.name || sceneId;
    g.description = scene.description || null;
    const state = a => reviewState(a, scene);
    if (scene.archived || !scene.publishedRevision) {
      g.errorCode = scene.archived ? 'archived' : 'not_published';
      g.error = scene.archived ? tr('場景 {id} 已歸檔，不能採用', { id: sceneId }) : tr('場景 {id} 沒有發布的版本', { id: sceneId });
      g.actions = list.map(a => entry(a, state(a)));
      continue;
    }
    g.to = scene.publishedRevision;
    let target;
    try {
      target = await client.contract(sceneId, g.to);
    } catch (err) {
      g.errorCode = 'rpa_unreachable';
      g.error = tr('讀不到場景 {id} v{n} 的契約：{message}', { id: sceneId, n: g.to, message: err.message });
      g.actions = list.map(a => entry(a, state(a)));
      continue;
    }
    g.contentHash = target.revision.contentHash;
    g.contract = target.contract;
    // 新版本的內容或契約和已知的寫入場景一樣：整組不能採用
    const write = writeProblem({ rpa: { sceneId, contentHash: g.contentHash }, contract: g.contract });
    if (write) {
      g.errorCode = write.code;
      g.error = write.message;
      g.actions = list.map(a => entry(a, state(a)));
      continue;
    }
    if (!roleCache.has(pipeline.id)) roleCache.set(pipeline.id, await client.roles().then(x => (Array.isArray(x) ? x : x?.roles || [])).catch(() => null));
    g.conformance = conformance(scene, target.contract, roleCache.get(pipeline.id));
    const froms = [...new Set(list.filter(a => a.rpa.revision !== g.to).map(a => a.rpa.revision))].sort((x, y) => x - y);
    for (const from of froms) {
      try {
        const old = await client.contract(sceneId, from);
        g.changes.push({ from, contentHash: old.revision.contentHash, diff: contractDiff(old.contract, target.contract) });
      } catch (err) {
        g.changes.push({ from, error: tr('讀不到 v{n} 的契約，無法比較：{message}', { n: from, message: err.message }) });
      }
    }
    g.actions = list.map(a => entry(a, state(a), REVIEWABLE.has(state(a)) ? actionDrift(a, target.contract, g.to) : []));
  }
  return { groups, skipped };
}

/** 審閱後要寫回的 Action：鎖到目前發布版本並記下只讀確認；還沒確認過只讀的草稿一併啟用。 */
export function adoptedAction(action, group) {
  return {
    ...action,
    rpa: { ...action.rpa, revision: group.to, contentHash: group.contentHash, loginRole: group.contract.loginRole },
    review: { readOnly: true },
    // 還沒列出返回欄位的取值草稿不能啟用（buildRpaAction 會拒絕），採用後仍是草稿
    enabled: action.review?.readOnly === true ? action.enabled !== false : !(action.kind === '取值' && !action.result?.fields?.length)
  };
}
