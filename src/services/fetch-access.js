// 誰能調用取值 Action（docs/api/fetch-grants.md）：原有的角色門檻，或管理員逐把金鑰、逐個 Action 的單獨授權。
// 目錄、直接調用、問答選取、派發前和返回結果前都問這裡（decide），不各自判斷。單獨授權不改金鑰的角色，也不改 Action 的門檻。
//   - 授權存在金鑰記錄裡（settings.json 的 apiKeys[].fetchGrants），刪除金鑰就一起刪掉；每次判斷都讀目前的記錄，沒有快取。
//   - 授權鎖定當時的查詢：場景版本、請求、入參、返回欄位和管道地址，任何一項變了就停用，等管理員重新確認。
//     機器分不出改動是擴大還是收窄，所以不去猜。
//   - Action 用到客體時，只對授權當時掛著的客體有效：貢獻者後來多掛的、改了定位的客體不在授權內。
import fs from 'node:fs';
import path from 'node:path';
import { RuleError } from '../store/validity.js';
import { WRITE_KIND, ROLE_RANK, canHoldFetchGrants } from '../store/model.js';
import { templateRefs, contractTerms } from '../store/rpa.js';
import { digestOf } from '../store/write-policy.js';
import { hasStructure, exact } from '../store/structure.js';
import { isContract, hasContract } from '../store/input-contract.js';
import { getPath } from './template.js';
import { callerDefs, needsObject, resultSpec } from './fetch.js';
import { tr } from '../i18n/index.js';

const bad = (message, status, code, extra = {}) => Object.assign(new RuleError(message, status, code), extra);
const thresholdOf = action => action.permission || 'consumer';
const MAX_CHANGES = 500;

export class FetchAccess {
  /** principalOf：按目前的金鑰重新算出身份（停用、刪除返回 null）；auditFile：授權變更記錄，每行一條 JSON，只追加。 */
  constructor({ settings, store, principalOf, auditFile, now = () => Date.now() }) {
    Object.assign(this, { settings, store, principalOf, auditFile, now });
  }

  // ------------------------------------------------------------ 授權鎖定的內容
  /** 查詢的定義：改名稱、說明、示例問題、快取和限流不影響它。 */
  definitionOf(action) {
    const { kind, pipelineId, objectKinds, rpa, locator, check, request, inputs, result, output } = action;
    const p = this.store.pipelines.get(pipelineId);
    // digestOf 不看空值；映射裡有陣列或對象、或限定了組合時，[]、{}、null 的變化也要算，所以另附一份原樣的（其他 Action 的摘要不變）
    const mapping = rpa?.combinations || hasStructure(rpa?.inputs) ? { mapping: exact({ inputs: rpa.inputs, combinations: rpa.combinations }) } : {};
    // 契約入參的 default: null、schema 裡的空列表也一樣：變了就是另一個查詢
    const contract = hasContract(inputs) ? { contract: exact(inputs.filter(isContract).map(contractTerms)) } : {};
    return digestOf({
      action: { kind, pipelineId, objectKinds, rpa, locator, check, request, inputs, result, output, ...mapping, ...contract },
      pipeline: p ? { type: p.type, baseUrl: p.baseUrl, headers: p.headers, routes: p.routes, target: p.rpa?.target, workerId: p.rpa?.workerId } : null
    });
  }

  /** 客體會進入查詢的那幾項（定位、模板引用到的欄位）；沒有用到客體時返回 null。 */
  objectsOf(action) {
    if (!needsObject(action)) return null;
    const used = new Set(templateRefs([action.rpa?.inputs, action.request, action.check]).filter(r => r.startsWith('object.')).map(r => r.slice(7)));
    used.add('locator');
    return this.store.attachedObjects(action.id).map(o => ({ id: o.id, name: o.name, locator: o.locator || null, digest: digestOf([...used].sort().map(k => [k, getPath(o, k) ?? null])) }));
  }

  /** 管理員審閱的版本：查詢的定義 + 目前掛著的客體。授權時附上，審閱後任何一邊變了就拒絕。 */
  versionOf(action) {
    return digestOf({ definition: this.definitionOf(action), objects: (this.objectsOf(action) || []).map(o => [o.id, o.digest]) });
  }

  /** 這個 Action 為什麼不能單獨授權（授權時和每次調用都核對）；可以時返回 null。 */
  blockOf(action) {
    const no = (code, message) => ({ code, message });
    if (action.kind === WRITE_KIND) return no('write_action', tr('寫入 Action 不能單獨授權給消費者'));
    if (action.kind !== '取值') return no('not_fetch_action', tr('不是取值 Action'));
    if (action.enabled === false) return no('action_disabled', tr('Action 沒有啟用'));
    if (!['consumer', 'contributor'].includes(thresholdOf(action))) return no('owner_only', tr('只限負責人調用'));
    const pipeline = this.store.pipelines.get(action.pipelineId);
    if (!pipeline) return no('pipeline_missing', tr('管道不存在'));
    if (pipeline.type === 'rpa' && action.review?.readOnly !== true) return no('not_read_only', tr('場景還沒有確認只讀'));
    if (pipeline.type !== 'rpa' && !['GET', 'HEAD', 'POST'].includes(String(action.request?.method || 'GET').toUpperCase())) return no('not_read_only', tr('請求方法 {method} 不是只讀的', { method: action.request.method }));
    const write = this.store.writeSceneProblem(action);
    if (write) return no(write.code, write.message);
    if (!resultSpec(action).fields.length) return no('fields_required', tr('沒有宣告返回欄位：會返回整個響應，管不到給出了哪些數據'));
    if (this.objectsOf(action)?.length === 0) return no('no_object', tr('要用到客體，但還沒有掛在任何客體上'));
    return null;
  }

  // ------------------------------------------------------------ 判定
  /**
   * 現在能不能調用。返回 { ok, by: 'role' | 'grant', objects }；objects 是能用的客體 ID（null 表示不限）。
   * 不能時 { ok: false, code, message }。Action 啟用、種類等對所有人一樣的檢查仍由調用者做（services/fetch.js 的 prepare）。
   */
  decide(action, principal, { objectId = null } = {}) {
    const deny = (message = tr('無權調用此 Action'), code = 'forbidden') => ({ ok: false, by: null, code, message });
    const p = principal ? this.principalOf(principal) : null;
    if (!action || !p) return deny();
    if (p.isAdmin || (ROLE_RANK[p.kind === 'pipeline' ? 'contributor' : p.role] ?? -1) >= (ROLE_RANK[thresholdOf(action)] ?? Infinity)) return { ok: true, by: 'role', objects: null };
    const grant = this.grantsOf(p.id).find(g => g.actionId === action.id);
    if (!grant || !canHoldFetchGrants(p) || this.blockOf(action)) return deny();
    const review = () => deny(tr('{id} 在授權之後變了，這把金鑰的取值授權已暫停：請管理員重新確認', { id: action.id }), 'grant_review_required');
    if (grant.definition !== this.definitionOf(action)) return review();
    const objects = this.grantedObjects(action, grant);
    if (objects && !objects.length) return review();
    if (objects && objectId && !objects.includes(objectId)) return deny(tr('這把金鑰的取值授權不包含客體 {id}：請管理員重新確認 {action}', { id: objectId, action: action.id }), 'object_not_granted');
    return { ok: true, by: 'grant', objects, definition: grant.definition };
  }

  /** 不能調用時拋 403。 */
  require(action, principal, opts) {
    const d = this.decide(action, principal, opts);
    if (!d.ok) throw new RuleError(d.message, 403, d.code);
    return d;
  }

  /**
   * 已經受理的一次取值，現在還能派發、還能把結果給這個身份嗎：按 Action 目前的內容重新判斷。
   * 靠單獨授權的，取值時的定義還要和授權的一致（definition 是取值當時記下的）。
   */
  stillAllowed({ actionId, objectId = null, definition = null }, principal) {
    const d = this.decide(this.store.actions.get(actionId), principal, { objectId });
    return d.ok && (d.by !== 'grant' || d.definition === definition);
  }

  grantsOf(keyId) {
    return this.settings.apiKeyById(keyId)?.fetchGrants || [];
  }

  /** 授權當時的客體裡，現在還掛著、內容沒變的；不用客體時返回 null。 */
  grantedObjects(action, grant) {
    const objects = this.objectsOf(action);
    return objects && objects.filter(o => (grant.objects || []).some(g => g.id === o.id && g.digest === o.digest)).map(o => o.id);
  }

  // ------------------------------------------------------------ 給管理員看的清單
  /**
   * 一個 Action 對一把消費者金鑰的狀態：
   *   role 角色已有；granted 已單獨授權；review 授權之後變了、要重新確認；available 可授權；blocked 不可授權（reason 寫原因）。
   * held 表示有授權記錄（blocked 時授權暫停，仍可以撤銷）。
   */
  describe(action, grant = null) {
    const block = this.blockOf(action);
    const objects = this.objectsOf(action);
    const covered = grant ? this.grantedObjects(action, grant) : null;
    const status = thresholdOf(action) === 'consumer' && action.kind === '取值' && action.enabled !== false ? 'role'
      : block ? 'blocked'
        : !grant ? 'available'
          : grant.definition !== this.definitionOf(action) || covered?.length === 0 ? 'review' : 'granted';
    const pipeline = this.store.pipelines.get(action.pipelineId);
    const rpa = pipeline?.type === 'rpa';
    const attention = [];
    if (action.kind === '取值' && !block) {
      if (rpa && action.review?.method === 'delegated') attention.push(tr('只讀是授權金鑰 {by} 確認的，不是人直接確認的', { by: action.review.by }));
      if (rpa && !this.store.writePolicy.current().configured) attention.push(tr('伺服器沒有寫入策略，認不出會建表的場景：請先確認這個場景不寫數據'));
      if (!rpa && String(action.request?.method).toUpperCase() === 'POST') attention.push(tr('用 POST 請求，沒有只讀確認的記錄：請先確認這個介面只查詢'));
    }
    return {
      id: action.id, name: action.name, kind: action.kind, description: action.description || null, permission: thresholdOf(action),
      status, held: !!grant, reasonCode: block?.code || null, reason: block?.message || null,
      grant: grant ? { at: grant.at, by: grant.by } : null,
      version: status === 'blocked' || status === 'role' ? null : this.versionOf(action),
      pipeline: { id: action.pipelineId, name: pipeline?.name || null, type: pipeline?.type || null },
      query: rpa ? { sceneId: action.rpa?.sceneId, revision: action.rpa?.revision, sql: action.rpa?.sqlInput ? action.rpa.inputs?.[action.rpa.sqlInput] ?? null : null } : { method: action.request?.method || 'GET', path: action.request?.path || '/' },
      inputs: action.kind === '取值' ? callerDefs(action).map(d => ({ name: d.name, label: d.label || d.name })) : [],
      fields: action.kind === '取值' ? resultSpec(action).fields.map(f => ({ name: f.name, label: f.label || null, private: !!f.private })) : [],
      objects: objects && objects.map(o => ({ id: o.id, name: o.name, locator: o.locator, granted: !!covered?.includes(o.id) })),
      review: action.review?.readOnly ? { by: action.review.by || null, at: action.review.at || null } : null,
      attention
    };
  }

  /** 全部 Action 對這把金鑰的狀態；key 為 null 時是還沒發放的新金鑰。Action 已不存在的授權也列出來，才能撤銷。 */
  overview(key = null) {
    const grants = key?.fetchGrants || [];
    const items = [...this.store.actions.values()].map(a => this.describe(a, grants.find(g => g.actionId === a.id)));
    for (const g of grants) if (!this.store.actions.has(g.actionId)) items.push({ id: g.actionId, name: g.actionId, status: 'blocked', held: true, reasonCode: 'not_found', reason: tr('Action 不存在'), grant: { at: g.at, by: g.by }, version: null, inputs: [], fields: [], objects: null, attention: [] });
    return { eligible: !key || canHoldFetchGrants(key), etag: this.etagOf(key), items: items.sort((a, b) => a.id.localeCompare(b.id)) };
  }

  etagOf(key) {
    return digestOf((key?.fetchGrants || []).map(g => [g.actionId, g.definition, g.objects, g.at]));
  }

  /** 金鑰列表用的計數：active 現在能調用的；review 要重新確認的（含多掛了客體、只對原來的客體有效的）；paused 不可授權而暫停的。 */
  counts(key) {
    const items = this.overview(key).items.filter(x => x.held);
    const paused = items.filter(x => x.status === 'blocked').length;
    const changed = items.filter(x => x.status === 'review').length;
    const partial = items.filter(x => x.status === 'granted' && x.objects?.some(o => !o.granted)).length;
    return { total: items.length, active: items.length - paused - changed, review: changed + partial, paused };
  }

  /** 改了這些 Action 之後，有幾把金鑰的授權因此停用（提醒改的人請管理員重新確認）。 */
  suspendedBy(actionIds) {
    const ids = new Set(actionIds);
    return this.settings.data.apiKeys.filter(k => !k.disabled && (k.fetchGrants || []).some(g => { const a = this.store.actions.get(g.actionId); return ids.has(g.actionId) && a && ['review', 'blocked'].includes(this.describe(a, g).status); })).length;
  }

  // ------------------------------------------------------------ 授予和撤銷
  /**
   * 一次差量變更的計劃（不寫入）：{ grant: [ID 或 { id, version }], revoke: [ID], confirmReadOnly, etag }。
   * 只改列出的項目；有任何一項不合規就整批拒絕，problems 逐項寫原因。返回 { next, added, reconfirmed, revoked, unchanged }。
   *   confirmReadOnly  授予時必須為 true：管理員確認這些查詢只讀、返回的欄位可以給這把金鑰看
   *   version          審閱時讀到的版本；附了就核對，之後變了是 409 stale_action
   *   etag             讀到的授權清單；附了就核對，別人先改過是 409 stale_grants
   */
  plan(key, input, principal) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad(tr('fetchActionGrants 必須是對象：{ grant, revoke, confirmReadOnly }'), 400, 'invalid_input');
    const unknown = Object.keys(input).filter(k => !['grant', 'revoke', 'confirmReadOnly', 'etag'].includes(k));
    if (unknown.length) throw bad(tr('fetchActionGrants 不認識的欄位：{list}', { list: unknown.join(', ') }), 400, 'invalid_input');
    const listOf = name => {
      const list = input[name] ?? [];
      const out = new Map();
      if (!Array.isArray(list) || list.length > MAX_CHANGES) throw bad(tr('{name} 必須是 Action ID 的列表，最多 {n} 個', { name, n: MAX_CHANGES }), 400, 'invalid_input');
      for (const x of list) {
        const id = typeof x === 'string' ? x : x?.id;
        const version = typeof x === 'string' ? null : x?.version ?? null;
        if (typeof id !== 'string' || !id.trim() || (version !== null && typeof version !== 'string')) throw bad(tr('{name} 必須是 Action ID 的列表，最多 {n} 個', { name, n: MAX_CHANGES }), 400, 'invalid_input');
        out.set(id.trim(), version ?? out.get(id.trim()) ?? null);
      }
      return out;
    };
    const grant = listOf('grant');
    const revoke = listOf('revoke');
    if (!grant.size && !revoke.size) throw bad(tr('請在 grant 或 revoke 列出要改的 Action'), 400, 'invalid_input');
    const both = [...grant.keys()].filter(id => revoke.has(id));
    if (both.length) throw bad(tr('同一個 Action 不能同時授予和撤銷：{list}', { list: both.join(', ') }), 400, 'invalid_input');
    if (grant.size && !canHoldFetchGrants(key)) throw bad(tr('取值授權只能加在「智能體 + 消費者」金鑰上'), 400, 'invalid_key');
    if (input.etag != null && input.etag !== this.etagOf(key)) throw bad(tr('這把金鑰的取值授權剛剛被改過：請核對目前的清單再保存'), 409, 'stale_grants', { current: { etag: this.etagOf(key) } });
    if (grant.size && input.confirmReadOnly !== true) throw bad(tr('授予前要確認這些查詢只讀、返回的欄位可以給這把金鑰看（confirmReadOnly: true）'), 400, 'review_required');
    const policy = this.store.writePolicy.current();
    if (grant.size && policy.blind) throw bad(tr('伺服器的寫入策略不能用，現在分不清哪些場景會寫入數據，暫時不能授權：{error}', { error: policy.error }), 409, 'write_policy_unavailable');

    const held = key.fetchGrants || [];
    const problems = [];
    const stale = [];
    const add = (id, code, text) => problems.push({ id, code, level: 'error', text: `${id}：${text}` });
    const next = held.filter(g => !revoke.has(g.actionId));
    const out = { added: [], reconfirmed: [], revoked: held.filter(g => revoke.has(g.actionId)).map(g => g.actionId), unchanged: [] };
    for (const id of revoke.keys()) {
      if (out.revoked.includes(id)) continue;
      if (this.store.actions.has(id)) out.unchanged.push(id);
      else add(id, 'not_found', tr('Action 不存在'));
    }
    for (const [id, version] of grant) {
      const action = this.store.actions.get(id);
      if (!action) { add(id, 'not_found', tr('Action 不存在')); continue; }
      const block = this.blockOf(action);
      if (block) { add(id, block.code, block.message); continue; }
      if (thresholdOf(action) !== 'contributor') { add(id, 'already_by_role', tr('消費者本來就能調用，不用單獨授權')); continue; }
      if (version && version !== this.versionOf(action)) { stale.push(id); continue; }
      const g = { actionId: id, definition: this.definitionOf(action), objects: this.objectsOf(action)?.map(o => ({ id: o.id, digest: o.digest })) || null, at: new Date(this.now()).toISOString(), by: { id: principal.id, name: principal.name } };
      const i = next.findIndex(x => x.actionId === id);
      if (i === -1) { next.push(g); out.added.push(id); }
      else if (next[i].definition === g.definition && digestOf(next[i].objects) === digestOf(g.objects)) out.unchanged.push(id);
      else { next[i] = g; out.reconfirmed.push(id); }
    }
    if (problems.length) throw bad(tr('有 {n} 項不能處理，這次的變更都沒有保存：{list}', { n: problems.length, list: problems.map(p => p.text).join(tr('；')) }), 422, 'invalid_grant', { problems });
    if (stale.length) throw bad(tr('{list} 在審閱後變了，這次的變更都沒有保存：請重新核對再授權', { list: stale.join(', ') }), 409, 'stale_action', { current: stale.map(id => ({ id, version: this.versionOf(this.store.actions.get(id)) })) });
    return { next, ...out };
  }

  // ------------------------------------------------------------ 變更記錄
  /** 記下授權變更：誰、哪把金鑰（只寫內部 ID 和名稱）、哪些 Action、當時的定義。不含金鑰明文、查詢參數和結果。寫不下來就拋錯，不能改了沒有記錄。 */
  record(key, change, principal) {
    const at = new Date(this.now()).toISOString();
    const rows = Object.entries({ grant: change.added, reconfirm: change.reconfirmed, revoke: change.revoked, key_deleted: change.dropped })
      .flatMap(([event, ids]) => (ids || []).map(actionId => ({ at, event, by: { id: principal.id, name: principal.name }, keyId: key.id, keyName: key.name, actionId, actionName: this.store.actions.get(actionId)?.name || null, definition: change.next?.find(g => g.actionId === actionId)?.definition.slice(0, 16) || null })));
    if (!rows.length) return;
    fs.mkdirSync(path.dirname(this.auditFile), { recursive: true });
    fs.appendFileSync(this.auditFile, rows.map(r => `${JSON.stringify(r)}\n`).join(''), { mode: 0o600 });
  }

  /** 一把金鑰的授權變更記錄，新的在前；金鑰刪掉以後照樣查得到。 */
  history(keyId, { limit = 200 } = {}) {
    let text = '';
    try { text = fs.readFileSync(this.auditFile, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    const rows = text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(r => r?.keyId === keyId);
    return rows.reverse().slice(0, limit);
  }
}
