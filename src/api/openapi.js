// 精簡 OpenAPI 3.1 描述，方便三方智能體框架自動生成工具定義。說明文字按請求語言返回；枚舉值保持原文。
import { tr, tk, currentLocale } from '../i18n/index.js';
import { VERSION } from '../version.js';

const E = (method, path, summary, role, { body, query, tag, scopes, conflict, raw } = {}) => ({ method, path, summary, role, body, query, tag, scopes, conflict, raw });
// 確認端點：負責人，或持附加權限的 API 金鑰（按種類：斷言、關係、客體綁定各一項；必須附 reviewVersion）
const CONFIRM_SCOPES = ['assertions:confirm', 'relations:confirm', 'bindings:confirm'];
// 發布端點：人按模板規則；疊加了 docs:publish 的智能體金鑰代為發布（必須附審閱過的草稿 etag）
const PUBLISH_SCOPES = ['docs:publish'];
// 整理文檔庫：負責人；疊加了 docs:manage 的智能體金鑰也可以（刪除已發布的文檔仍只限管理員）
const MANAGE_SCOPES = ['docs:manage'];
// 註冊 Action（讀場景、預覽、審閱計劃、註冊、修改、採用新版本）：負責人；疊加了 actions:register 的智能體金鑰代為註冊（必須附 reviewVersion）
const REGISTER_SCOPES = ['actions:register'];
// 受控寫入：發布和執行各一項，負責人（人）也要另外授予
const PUBLISH_WRITE = ['actions:publish-write'];
const EXECUTE_WRITE = ['actions:execute-write'];
// 對外問答：讀與試問、管理、批准公開分開授予；人類負責人自帶 qa:read、qa:confirm
const QA_READ = ['qa:read'];
const QA_MANAGE = ['qa:manage'];
const QA_CONFIRM = ['qa:confirm'];
const REGISTER_CONFLICT = tk('Action 或場景在審閱後已變更（stale_action、revision_not_published、content_hash_mismatch、archived、not_published）');
const WRITE_CONFLICT = tk('目標表已提交過（write_target_used），或定義、策略、管道、場景在發布後變了（write_not_approved、write_policy_changed、write_pipeline_changed、write_scene_changed、write_policy_unavailable）');
// 用例的路徑和場景（POST /usecases、PUT /usecases/{id}/path 共用）
const PATHS_BODY = '[{id?,name?,from?,then?:"end"|integer,steps:[{system,text,via:{type,through,from},code,reads,writes,rules,config,notes,mark,markNote} | {usecase,text,via,notes,mark,markNote}]}]';
const SCENARIOS_BODY = '[{name,note?,requests:[{name,time?,via:{type,through,from},steps:["1","2a.1"],result,state,done?,note?}]}]';

const ENDPOINTS = [
  E('get', '/prompt', tk('拉取智能體教程（Markdown）；?role=producer|consumer|tracer&format=json（tracer 是代碼追蹤教程：怎麼寫用例）'), 'public', { tag: tk('教程'), query: ['role', 'format'] }),
  E('get', '/schema', tk('機器可讀的類型、關係方向、層級與寫入上限'), 'public', { tag: tk('教程') }),
  E('post', '/ask', tk('問答：返回自然語言答案、引用（含層級）、結構化知識卡，以及相關文檔章節的補充原文（documents，與知識引用分開）。動態問題會調用取值 Action：realtime[] 是實時值（照抄 cite）；RPA 在 wait 秒內沒取到時 status 為 fetching，按 retryAfterMs 讀 GET /asks/{askId}；缺參數時 status 為 need_inputs，needInputs 列出每個 Action 缺的參數和可選值，帶上 inputs（可以按 Action ID 分）重問'), 'consumer', { tag: tk('消費'), body: { question: 'string', subjectIds: 'string[]', inputs: 'object | {ACT-xxxx: object}', wait: 'integer 0-60（預設 20 秒）', compose: 'auto|llm|template', model: 'string', includeKnowledge: 'boolean', includeDocuments: 'boolean' } }),
  E('get', '/asks/{askId}', tk('讀取值進行中的問答：status 為 fetching 時繼續按 retryAfterMs 讀，answered 時是完整答案（只限提問的金鑰）'), 'consumer', { tag: tk('消費') }),
  E('get', '/actions/catalog', tk('調用者能用的取值 Action：名稱、說明、能回答的問題、入參（含可選值和格式）、返回欄位；不含 SQL 和場景細節'), 'consumer', { tag: tk('消費') }),
  E('get', '/resolve', tk('術語解析：別名 → 規範主體；code 列出文字中的類名、方法名、字段名對應的已登記客體和主體'), 'consumer', { tag: tk('消費'), query: ['text'] }),
  E('get', '/subjects', tk('主體列表：多值用逗號分隔，前綴 ! 表示排除；importance 可用 A、B、C、D、Other、none（還沒評級）；返回 page.total'), 'consumer', { tag: tk('消費'), query: ['q', 'type', 'domain', 'level', 'importance', 'state', 'owner', 'tag', 'mine', 'view', 'ids', 'updatedSince', 'sort', 'offset', 'limit'] }),
  E('get', '/subjects/facets', tk('主體各維度的計數（每組在其他篩選條件下計算）與領域 × 層級分佈'), 'consumer', { tag: tk('消費'), query: ['q', 'type', 'domain', 'level', 'importance', 'state', 'owner', 'tag', 'mine', 'view', 'ids'] }),
  E('get', '/subjects/export', tk('按篩選條件導出主體 CSV'), 'consumer', { tag: tk('消費'), query: ['q', 'type', 'domain', 'level', 'importance', 'state', 'owner', 'tag', 'view', 'ids', 'sort', 'columns'] }),
  E('get', '/subjects/similar', tk('名稱相似或同名的主體與別名（新增前查重）'), 'consumer', { tag: tk('消費'), query: ['name', 'limit'] }),
  E('get', '/subjects/{id}', tk('主體知識卡；indirect=1 時 usecases 加上經子用例間接經過它的用例（through 是經過的子用例）'), 'consumer', { tag: tk('消費'), query: ['history', 'indirect'] }),
  E('get', '/subjects/{id}/context', tk('知識卡 + 一跳鄰居'), 'consumer', { tag: tk('消費'), query: ['indirect'] }),
  E('get', '/subjects/{id}/history', tk('主體檔案的 Git 版本歷史'), 'consumer', { tag: tk('消費') }),
  E('get', '/graph', tk('圖譜子圖'), 'consumer', { tag: tk('消費'), query: ['focus', 'depth', 'domain', 'types', 'relationTypes', 'levels', 'aliases', 'e1'] }),
  E('get', '/objects', tk('客體列表'), 'consumer', { tag: tk('消費'), query: ['category', 'status', 'q'] }),
  E('get', '/assertions', tk('斷言列表（含 reviewVersion）'), 'consumer', { tag: tk('消費'), query: ['level', 'type', 'subjectId', 'q', 'pending'] }),
  E('post', '/assertions/confirm-batch', tk('批量確認所選 L1 / L2 斷言為 L0：每條附審閱版本，沒有證據時附 evidence，任何一條不符整批拒絕；note 只寫入審計'), 'owner', { tag: tk('負責人'), scopes: ['assertions:confirm'], body: { items: '[{id,version:reviewVersion,evidence?:{objectIds,sourceRef}}]', note: 'string' } }),
  E('get', '/relations', tk('關係列表（含 reviewVersion）'), 'consumer', { tag: tk('消費'), query: ['type', 'level', 'subjectId'] }),
  E('get', '/items/{id}', tk('帶有效性的條目（B-/A-/R-），含 reviewVersion'), 'consumer', { tag: tk('消費') }),
  E('post', '/actions/{id}/invoke', tk('調用取值 Action 獲取實時動態值（權限按 Action 的 permission，或管理員給這把金鑰的單獨授權；都沒有時 403）：完成時 200 返回結果與 cite；RPA 在 wait 秒內沒結束時 202 返回 executionId 與 statusUrl；取值失敗 502 action_failed（不要自己補數字）；參數不全 400 missing_inputs（附可選值）；太頻繁 429 rate_limited'), 'consumer', { tag: tk('消費'), body: { inputs: 'object', objectId: 'string', wait: 'integer 0-60（預設 20 秒）' } }),
  E('post', '/feedback', tk('反饋知識有誤（觸發降級與重驗）'), 'consumer', { tag: tk('消費'), body: { targetId: 'string', comment: 'string', question: 'string' } }),
  E('post', '/subjects', tk('新建主體'), 'contributor', { tag: tk('生產'), body: { name: 'string', type: '系統|業務對象|流程|規則|指標|別名', domain: 'string', definition: 'string', owner: 'string', importance: 'A|B|C|D|Other', errorCost: 'integer 1-5', aliasOf: 'string[]', tags: 'string[]' } }),
  E('patch', '/subjects/{id}', tk('修改主體'), 'contributor', { tag: tk('生產'), body: { name: 'string', definition: 'string', owner: 'string', importance: 'A|B|C|D|Other|null', errorCost: 'integer', expiryDays: 'integer', tags: 'string[]' } }),
  E('post', '/subjects/batch', tk('批量整理主體：負責人、指定負責人、重要性、出錯代價、有效期、標籤；要給每個主體不同的重要性時用 items（不能和其他欄位混用）；dryRun 只返回計畫；一個提交，可撤銷'), 'contributor', { tag: tk('生產'), body: { ids: 'string[]', query: 'object', set: '{owner, ownerIds, importance, errorCost, expiryDays}', addTags: 'string[]', removeTags: 'string[]', items: '[{id, importance: "A|B|C|D|Other|null"}]', dryRun: 'boolean' } }),
  E('post', '/subjects/batch/undo', tk('撤銷一次批量整理：寫反向提交，批量之後又被改過的主體跳過'), 'contributor', { tag: tk('生產'), body: { commit: 'string' } }),
  E('post', '/subjects/import', tk('批量導入主體與別名；dryRun 返回每行的查重與校驗結果'), 'contributor', { tag: tk('生產'), body: { rows: '[{name, type, domain, definition, owner, aliases, tags, importance, errorCost}]', dryRun: 'boolean' } }),
  E('post', '/relations/batch', tk('所選主體逐個與目標主體建立同一種關係；dryRun 返回計畫'), 'contributor', { tag: tk('生產'), body: { subjectIds: 'string[]', type: 'string', target: 'string', direction: 'out|in', evidence: '{objectIds,sourceRef}', level: 'L1|L2', dryRun: 'boolean' } }),
  E('post', '/validate-batch', tk('校驗所選主體下全部可校驗的條目'), 'contributor', { tag: tk('生產'), body: { subjectIds: 'string[]' } }),
  E('post', '/items/confirmable', tk('列出所選主體下可以確認為 L0 的條目（附證據的 L1 / L2，含審閱版本；canConfirm 按調用者的權限判斷）'), 'contributor', { tag: tk('負責人'), body: { subjectIds: 'string[]' } }),
  E('post', '/objects', tk('登記客體'), 'contributor', { tag: tk('生產'), body: { name: 'string', category: '數字|制度|物理', kind: 'string', locator: 'string', description: 'string', actionIds: 'string[]' } }),
  E('patch', '/objects/{id}', tk('修改客體（status=下線 觸發級聯）'), 'contributor', { tag: tk('生產'), body: { status: '在用|下線', reason: 'string' } }),
  E('post', '/subjects/{id}/bindings', tk('綁定客體'), 'contributor', { tag: tk('生產'), body: { objectId: 'string', note: 'string', level: 'L1|L2|E1' } }),
  E('post', '/subjects/{id}/assertions', tk('新增斷言'), 'contributor', { tag: tk('生產'), body: { type: '定義|屬性|規則|約束', content: 'string', structured: '{key,value}', evidence: '{objectIds,sourceRef}', level: 'L1|L2|E1', invalidReason: 'string', replacedBy: 'string' } }),
  E('patch', '/assertions/{id}', tk('修改斷言'), 'contributor', { tag: tk('生產'), body: { content: 'string', structured: '{key,value}' } }),
  E('post', '/relations', tk('新增關係'), 'contributor', { tag: tk('生產'), body: { from: 'string', type: 'string', to: 'string', evidence: '{objectIds,sourceRef}', level: 'L1|L2|E1' } }),
  E('post', '/batch', tk('批量提交（單個 Git 提交，失敗整批回滾）'), 'contributor', { tag: tk('生產'), body: { message: 'string', items: '[{op, ref?, data}]' } }),
  E('post', '/items/{id}/evidence', tk('補充證據 L2 → L1'), 'contributor', { tag: tk('生產'), body: { objectIds: 'string[]', sourceRef: 'string', actionId: 'string' } }),
  E('post', '/validate/{id}', tk('執行校驗 Action 並寫回有效性'), 'contributor', { tag: tk('生產'), body: { actionId: 'string' } }),
  E('get', '/action-executions', tk('執行記錄（RPA 校驗、取值與寫入；kind=validate|fetch|write）：貢獻者以上看全部，消費者只看自己發起的取值記錄'), 'consumer', { tag: tk('生產'), query: ['itemId', 'actionId', 'state', 'runId', 'pipelineId', 'kind', 'askId', 'limit'] }),
  E('get', '/action-executions/{id}', tk('一次執行的狀態、結論、證據與寫回效果（輪詢到 terminal 為 true）；取值記錄完成後帶 realtime（結果 24 小時內可讀）；消費者只能讀自己發起的取值記錄'), 'consumer', { tag: tk('生產') }),
  E('post', '/action-executions/{id}/refresh', tk('已逾時的執行：重新讀取原運行'), 'contributor', { tag: tk('生產') }),
  E('post', '/conflicts', tk('登記衝突（雙方降為 L1）'), 'contributor', { tag: tk('治理'), body: { a: 'string', b: 'string', note: 'string' } }),
  E('get', '/conflicts', tk('衝突列表'), 'contributor', { tag: tk('治理') }),
  E('get', '/feedback', tk('反饋列表'), 'contributor', { tag: tk('治理') }),
  E('get', '/gaps', tk('知識缺口（未收錄查詢）'), 'contributor', { tag: tk('治理') }),
  E('get', '/queue', tk('重驗隊列（按 使用頻率 × 出錯代價 排序）'), 'contributor', { tag: tk('治理') }),
  E('get', '/metrics', tk('健康指標'), 'contributor', { tag: tk('治理'), query: ['days'] }),
  E('post', '/items/{id}/confirm', tk('確認 L1 / L2 → L0：負責人，或疊加了確認權限的智能體金鑰（assertions:confirm 斷言、relations:confirm 關係、bindings:confirm 客體綁定；必須附 version）'), 'owner', { tag: tk('負責人'), scopes: CONFIRM_SCOPES, body: { version: 'reviewVersion', evidence: '{objectIds, sourceRef}', note: 'string', expiryDays: 'integer' } }),
  E('post', '/items/confirm-batch', tk('批量確認條目為 L0：每條附審閱版本，條目已變更時整批拒絕；授權金鑰只能包含它有確認權限的種類'), 'owner', { tag: tk('負責人'), scopes: CONFIRM_SCOPES, body: { items: '[{id,version:reviewVersion,evidence?:{objectIds,sourceRef}}]', note: 'string' } }),
  E('post', '/subjects/renew', tk('主體續期：所選主體下的 L0 條目有效期從現在重新起算；dryRun 返回計畫與每條的審閱版本；不指定 items 時續期全部能續期的（其餘列在 skipped），指定 items 時逐條核對、任何一條不符整批拒絕；授權金鑰只能續期它有確認權限的種類，必須用 items 附版本'), 'owner', { tag: tk('負責人'), scopes: CONFIRM_SCOPES, body: { subjectIds: 'string[]', kinds: '(assertion|binding|relation)[]', withinDays: 'number', items: '[{id,version:reviewVersion}]', note: 'string', expiryDays: 'integer', dryRun: 'boolean' } }),
  E('post', '/items/{id}/invalidate', tk('判定失效 → E1'), 'owner', { tag: tk('負責人'), body: { reason: 'string', replacedBy: 'string' } }),
  E('post', '/conflicts/{id}/resolve', tk('裁決衝突'), 'owner', { tag: tk('負責人'), body: { winner: 'string', reason: 'string' } }),
  E('post', '/validate-all', tk('對全部可校驗知識執行校驗'), 'owner', { tag: tk('負責人'), body: { onlyPending: 'boolean' } }),
  E('post', '/pipelines', tk('新增管道'), 'owner', { tag: tk('動力層') }),
  E('post', '/actions', tk('註冊 Action（綁到管道；RPA Action 鎖定場景版本，啟用時確認只讀）；dryRun 只做全部檢查，返回寫入後的 Action 和 reviewVersion，不寫入。疊加了 actions:register 的智能體金鑰必須附 version（dryRun 返回的 reviewVersion）。取值 Action 另有調用者入參（inputs）、SQL 入參（rpa.sqlInput，{input.x} 轉成字面量）、返回欄位（result）、能回答的問題（answers）；場景入參（rpa.inputs）可以是陣列和對象，rpa.combinations 限定允許的組合。dryRun 的 newReview 表示這次會重新記只讀確認。寫入 Action（kind 寫入）只能用伺服器寫入策略批准的場景：存草稿要註冊權限，預檢和發布另要 actions:publish-write 並帶 review.controlledWrite: true'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: REGISTER_CONFLICT, body: { name: 'string', kind: '校驗|取值|寫入', pipelineId: 'string', objectKinds: 'string[]', rpa: '{sceneId,revision,contentHash,inputs,sqlInput?,combinations?}', locator: '{pattern,example}', check: '{mode,expect}', evidence: '{keep,digest}', inputs: '[{name,label,type,required,pattern|enum,from?,example,default?,nullable?,maxLength?,schema?}]', result: '{shape,maxRows,primary,fields:[{name,label,type,unit,codes,lookup,private}]}', answers: '{questions,keywords}', cacheSec: 'integer', write: '{sql}', review: '{readOnly} | {controlledWrite:true,readOnly:false}', enabled: 'boolean', permission: 'consumer|contributor|owner', dryRun: 'boolean', version: 'reviewVersion' } }),
  E('put', '/actions/{id}', tk('修改 Action（欄位同註冊）；dryRun 返回修改前後與 reviewVersion，不寫入；授權金鑰必須附 version。kind 可以直接改（校驗 → 取值，或沒有調用者入參的取值 → 校驗），只讀確認要重做；還有沒結束的執行時 409 executions_active'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: REGISTER_CONFLICT, body: { name: 'string', kind: '校驗|取值|寫入', pipelineId: 'string', rpa: '{sceneId,revision,contentHash,inputs,combinations?}', write: '{sql}', review: '{readOnly} | {controlledWrite:true,readOnly:false}', enabled: 'boolean', dryRun: 'boolean', version: 'reviewVersion' } }),
  E('get', '/write-policy', tk('受控寫入：伺服器的寫入策略摘要（批准的場景、目標專案、表名規則、生命週期、來源表、查詢上限）和調用者能不能發布、執行；策略只能由運維改檔案，沒有接口能改'), 'owner', { tag: tk('動力層'), scopes: [...REGISTER_SCOPES, ...PUBLISH_WRITE, ...EXECUTE_WRITE], conflict: false }),
  E('post', '/actions/{id}/execute', tk('執行已發布的寫入 Action（真的建一張新表）：confirmWrite 必須和 inputs.tableName 一字不差；需要 actions:execute-write 和這個 Action 的角色。返回 202 和 executionId，不自動重送；同一張目標表重複提交 409 write_target_used'), 'contributor', { tag: tk('動力層'), scopes: EXECUTE_WRITE, conflict: WRITE_CONFLICT, body: { inputs: '{tableName, …Action 宣告的參數}', confirmWrite: 'string' } }),
  E('post', '/actions/{id}/trial-write', tk('試跑已保存、還沒發布的寫入草稿：同樣會真的建表，確認和檢查與正式執行相同；同時需要 actions:execute-write 和 actions:publish-write'), 'contributor', { tag: tk('動力層'), scopes: EXECUTE_WRITE, conflict: WRITE_CONFLICT, body: { inputs: '{tableName, …Action 宣告的參數}', confirmWrite: 'string' } }),
  E('post', '/action-executions/{id}/recover', tk('核對「提交結果不明」的寫入：用原來的冪等鍵向 RPA 再問一次，RPA 收到過就找回原來的運行；confirmWrite 填目標表名'), 'contributor', { tag: tk('動力層'), scopes: EXECUTE_WRITE, conflict: WRITE_CONFLICT, body: { confirmWrite: 'string' } }),
  E('post', '/actions/convert-plan', tk('校驗 Action 轉成取值的計劃（不寫入）：按場景分組，每個 Action 給出轉換後的內容、引用它的知識條數、問題、模式（batch 可批量轉換 / editor 要逐個補查詢條件或返回欄位 / blocked）和 reviewVersion'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: false, body: { ids: 'string[]' } }),
  E('post', '/actions/convert', tk('批量把校驗 Action 轉成取值並重新確認只讀：只轉 mode 為 batch 的，其餘列在 skipped；一次提交；授權金鑰用 items 逐個附計劃的 reviewVersion'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: REGISTER_CONFLICT, body: { ids: 'string[]', items: '[{id,version:reviewVersion}]', readOnly: 'true' } }),
  E('post', '/pipelines/{id}/test', tk('測試管道；RPA 管道另做最小權限體檢'), 'owner', { tag: tk('動力層') }),
  E('get', '/pipelines/{id}/scenes', tk('RPA 場景目錄（已發布、未歸檔；?all=1 全部）'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: false, query: ['q', 'domain', 'category', 'all'] }),
  E('get', '/pipelines/{id}/scenes/{sceneId}', tk('RPA 場景契約、可註冊規範檢查與 Action 草稿'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: false, query: ['revision', 'objectKind', 'source'] }),
  E('post', '/actions/{id}/preview', tk('RPA Action 預覽：定位分組、RPA 入參與守衛期望值（不派發）；取值 Action 可附 inputs，返回代入後的場景入參和 SQL；action 是還沒保存的取值配置；problems 逐項帶欄位路徑 path'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: false, body: { objectId: 'string', locator: 'string', inputs: 'object', action: 'object' } }),
  E('get', '/actions/status', tk('全部 Action 的版本狀態：current / outdated / draft / unpublished / archived / scene_missing / unknown，寫入 Action 另有 write_draft / write_outdated / write_unapproved；附各 RPA 管道是否連得上'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: false }),
  E('post', '/actions/review-plan', tk('批量審閱計劃（不寫入）：按管道和場景分組，給出每個舊版本到新發布版本的契約差異，以及每個 Action 的映射檢查（error 會擋住採用）和審閱版本 reviewVersion'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: false, body: { ids: 'string[]' } }),
  E('post', '/actions/review', tk('批量審閱並採用新發布版本：一次提交；檢查不通過或已是最新的列在 skipped；授權金鑰用 items 逐個附審閱計劃的 reviewVersion，任何一個已變更整批拒絕'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: REGISTER_CONFLICT, body: { ids: 'string[]', items: '[{id,version:reviewVersion}]', readOnly: 'true' } }),
  E('post', '/actions/{id}/review', tk('RPA Action 審閱新發布版本並鎖定；映射對不上時返回 422 review_blocked 和 problems；授權金鑰必須附審閱計劃的 version'), 'owner', { tag: tk('動力層'), scopes: REGISTER_SCOPES, conflict: REGISTER_CONFLICT, body: { readOnly: 'boolean', revision: 'integer', enabled: 'boolean', version: 'reviewVersion' } }),
  E('post', '/actions/{id}/trial', tk('RPA Action 試運行（走完整流程，不寫回）'), 'owner', { tag: tk('動力層'), body: { objectId: 'string' } }),
  E('post', '/actions/{id}/trial-ask', tk('試問（負責人）：示例問題會不會選中這個取值 Action、抽出什麼參數；只規劃，不派發運行'), 'owner', { tag: tk('動力層'), body: { question: 'string', action: 'object' } }),
  E('post', '/actions/{id}/trial-fetch', tk('試取值（負責人）：用示例參數走一遍完整流程（RPA 會真的派發一次運行），記錄標 dryRun；action 是編輯器裡還沒保存的配置'), 'owner', { tag: tk('動力層'), body: { inputs: 'object', objectId: 'string', wait: 'integer 0-60', action: 'object' } }),
  E('get', '/docs', tk('文檔列表與搜索；view 是智能視圖名；sort 可選 updated（預設，最新在前）、title、id、status、owner、submitted（等最久的在前）、review，前綴 - 反轉順序；名稱和編號按自然順序'), 'consumer', { tag: tk('文檔'), query: ['q', 'folder', 'tags', 'tagMode', 'template', 'status', 'subjectId', 'objectId', 'owner', 'view', 'drafts', 'obsolete', 'sort', 'limit', 'cursor'] }),
  E('get', '/doc-sections', tk('段級搜索：返回命中的章節、錨點、摘錄與引用寫法'), 'consumer', { tag: tk('文檔'), query: ['q', 'folder', 'limit', 'full'] }),
  E('get', '/docs/{id}', tk('讀文檔：預設當前已發布版本；version= 讀舊版本，draft=1 讀草稿或修訂（contributor），format=md 返回原文'), 'consumer', { tag: tk('文檔'), query: ['version', 'draft', 'format'] }),
  E('get', '/docs/{id}/sections', tk('按章節分段，每段帶錨點、標題路徑、正文、引用的 ID 與引用寫法'), 'consumer', { tag: tk('文檔'), query: ['draft'] }),
  E('get', '/docs/{id}/history', tk('版本與整理事件（來自 Git 歷史）'), 'consumer', { tag: tk('文檔') }),
  E('get', '/docs/{id}/diff', tk('版本差異：欄位、按章節的增刪改、逐行差異；to=draft 比較修訂'), 'contributor', { tag: tk('文檔'), query: ['from', 'to'] }),
  E('get', '/docs/{id}/impact', tk('以本文檔為依據的知識；有修訂時按改動的章節和 sourceRef 給出 suggested（預選）'), 'consumer', { tag: tk('文檔') }),
  E('get', '/docs/export', tk('導出：format=jsonl 段級 JSONL（可直接導入其他 RAG 系統）；format=zip Markdown 壓縮包（含圖片與索引）'), 'consumer', { tag: tk('文檔'), query: ['format', 'folder', 'tags', 'template', 'obsolete'] }),
  E('get', '/search', tk('全局搜索：主體和文檔一起搜'), 'consumer', { tag: tk('文檔'), query: ['q', 'limit'] }),
  E('post', '/docs/convert', tk('Word（.docx）、PDF 轉 Markdown，不寫入：請求體是檔案本身（20 MB 以內）'), 'contributor', { tag: tk('文檔'), query: ['name'] }),
  E('post', '/docs/import', tk('導入 Word、PDF：轉成 Markdown 後建立草稿'), 'contributor', { tag: tk('文檔'), query: ['name', 'title', 'folder', 'template', 'tags'] }),
  E('post', '/docs/ai-draft', tk('AI 起草：按模板與選中主體的 L0、L1 知識生成草稿，標記「AI 起草」，必須由人發布；preview=true 只返回內容'), 'contributor', { tag: tk('文檔'), body: { template: 'string', title: 'string', folder: 'string', instruction: 'string', subjectIds: 'string[]', compose: 'auto|llm|template', preview: 'boolean' } }),
  E('post', '/docs/generate', tk('從知識生成主體手冊（subjectId）或領域手冊（domain）；正文只讀，已有時重新生成。直接發布：限人，或同時持有 docs:manage 和 docs:publish 的金鑰'), 'contributor', { tag: tk('文檔'), scopes: [...MANAGE_SCOPES, ...PUBLISH_SCOPES], body: { subjectId: 'string', domain: 'string', folder: 'string' } }),
  E('post', '/docs/{id}/regenerate', tk('知識變化後重新生成手冊；沒有變化時不產生新版本'), 'contributor', { tag: tk('文檔'), scopes: [...MANAGE_SCOPES, ...PUBLISH_SCOPES] }),
  E('post', '/docs/{id}/extract', tk('從已發布的文檔提取斷言：證據是文檔客體，sourceRef 寫章節與版本，最高 L1'), 'contributor', { tag: tk('文檔'), body: { items: '[{ subjectId, type, content, anchor }]' } }),
  E('post', '/docs/{id}/extract-suggestions', tk('按章節建議可提取的斷言（不寫入）；compose=llm 用模型'), 'contributor', { tag: tk('文檔'), body: { anchor: 'string', compose: 'auto|llm|template' } }),
  E('post', '/docs/{id}/migrate-basis', tk('已廢止的文檔：把依據遷移到替代文檔（為受影響的主體綁定替代文檔的客體，L1）'), 'owner', { tag: tk('文檔'), scopes: MANAGE_SCOPES }),
  E('post', '/docs', tk('新建草稿；回應帶 problems（體檢結果）'), 'contributor', { tag: tk('文檔'), body: { template: 'string', title: 'string', folder: 'string', summary: 'string', fields: 'object', tags: 'string[]', subjects: 'string[]', objects: 'string[]', related: 'string[]', owner: 'string', body: 'string', takeOverObjectId: 'string', startVersion: 'integer' } }),
  E('put', '/docs/{id}/draft', tk('保存草稿（整篇），帶上次讀到的 etag；已發布文檔第一次保存即開始修訂'), 'contributor', { tag: tk('文檔'), body: { etag: 'string', title: 'string', summary: 'string', fields: 'object', tags: 'string[]', subjects: 'string[]', objects: 'string[]', owner: 'string', body: 'string' } }),
  E('delete', '/docs/{id}/draft', tk('放棄草稿或修訂'), 'contributor', { tag: tk('文檔') }),
  E('patch', '/docs/{id}', tk('整理：標籤、關聯、負責人、移動。改負責人、審閱人要負責人；移動限人；持 docs:manage 的金鑰都可以'), 'contributor', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { tags: 'string[]', subjects: 'string[]', objects: 'string[]', related: 'string[]', folder: 'string', owner: 'string', ownerIds: 'string[]' } }),
  E('post', '/docs/{id}/submit', tk('提交審閱（體檢有錯誤時返回 422 lint_failed）'), 'contributor', { tag: tk('文檔') }),
  E('post', '/docs/{id}/publish', tk('發布或審閱通過：人（後台或人員金鑰經 API）按模板規則發布（approval 為 contributor 時貢獻者即可；為 owner 時要負責人，文檔指定了審閱人時只限名單）；疊加了 docs:publish 的智能體金鑰可在用戶審閱並同意後代為發布，必須附審閱過的草稿 etag，同樣受指定審閱人限制；四眼模板不能發布自己參與編寫的版本；其他智能體和管道返回 403 agent_cannot_publish。經 API 發布記 change.via = api，授權發布另記 method = delegated；引用的從未發布的附件、在本文檔上傳的附件新版本同一提交一起發布（回應 attachments）；dryRun 只做全部檢查並返回會發生什麼（含 etag），不寫入'), 'contributor', { tag: tk('文檔'), scopes: PUBLISH_SCOPES, conflict: tk('草稿狀態不符或已變更（no_draft、stale_draft、stale_attachment、doc_obsolete、duplicate_title）'), body: { etag: 'draft.etag', major: 'boolean', note: 'string', affect: 'string[]', bindSubjects: 'string[]', settle: 'string[]', withUsecases: '[DOC-…] | [{id,etag}]', confirmGitEdit: 'boolean', dryRun: 'boolean' } }),
  E('post', '/docs/{id}/reject', tk('退回待審的文檔'), 'owner', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { note: 'string' } }),
  E('post', '/docs/{id}/obsolete', tk('廢止：文檔客體下線並級聯；migrate=true 時把依據遷移到替代文檔'), 'owner', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { reason: 'string', replacedBy: 'string', migrate: 'boolean' } }),
  E('post', '/docs/{id}/review', tk('確認複審（不改版本）'), 'owner', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { note: 'string' } }),
  E('post', '/docs/{id}/assets', tk('上傳圖片：請求體是圖片本身（PNG、JPEG、GIF、WebP，單張 2 MB）'), 'contributor', { tag: tk('文檔'), query: ['name'] }),
  E('post', '/docs/lint', tk('只體檢、不保存；正文裡的圖表（kb-chart）連同它讀的 CSV 一起檢查，問題寫明行號或列名（D15）'), 'contributor', { tag: tk('文檔'), body: { id: 'string', template: 'string', title: 'string', summary: 'string', fields: 'object', body: 'string', folder: 'string', phase: 'save|submit|publish' } }),
  E('post', '/docs/bulk', tk('批量整理：移動、加或去標籤、關聯主體、改負責人（一次提交）'), 'contributor', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { ids: 'string[]', folder: 'string', addTags: 'string[]', removeTags: 'string[]', addSubjects: 'string[]', owner: 'string' } }),
  E('get', '/files', tk('附件列表（CSV）：讀者只看到已發布的；view=pending 有待發布版本、view=unreferenced 沒被引用；docId= 某篇文檔引用的附件'), 'consumer', { tag: tk('附件'), query: ['q', 'folder', 'sub', 'status', 'tags', 'subjectId', 'docId', 'view', 'obsolete', 'sort', 'limit', 'cursor'] }),
  E('post', '/files', tk('上傳 CSV 附件：請求體是 CSV 檔案本身（預設 5 MB、10 萬行、500 列以內）；name 或請求頭 X-File-Name 給檔名；docId 表示在這篇文檔裡上傳（隨它發布）。存為 UTF-8 帶 BOM，GBK 自動轉換；同名同內容返回已有的附件（200，duplicate），同名不同內容返回 409 duplicate_name；回應帶 markdown 引用寫法 [[FILE-…]]'), 'contributor', { tag: tk('附件'), query: ['name', 'folder', 'docId', 'summary'], raw: 'text/csv' }),
  E('post', '/files/register', tk('登記在 Git 裡直接放進 docs/ 的 CSV（限人，或持 docs:manage 的金鑰）：轉成附件並改成帶編號的檔名'), 'contributor', { tag: tk('附件'), scopes: MANAGE_SCOPES, body: { path: 'string', name: 'string', folder: 'string', summary: 'string', tags: 'string[]', subjects: 'string[]' } }),
  E('get', '/files/{id}', tk('附件詳情：列名、行數、版本、待發布版本（contributor）、被哪些文檔引用（linkedBy）、etag'), 'consumer', { tag: tk('附件') }),
  E('get', '/files/{id}/download', tk('下載 CSV 原檔（UTF-8 帶 BOM）；version= 下載舊版本，pending=1 下載待發布版本（contributor）'), 'consumer', { tag: tk('附件'), query: ['version', 'pending'] }),
  E('get', '/files/{id}/rows', tk('按行讀取 CSV（解析後的儲存格）：offset、limit（最多 5000），header=0 不把第一行當表頭'), 'consumer', { tag: tk('附件'), query: ['offset', 'limit', 'header', 'version', 'pending'] }),
  E('get', '/files/{id}/diff', tk('兩個版本的差異：按表格（新增、刪除、修改的行與列）和按行；預設比較待發布版本與當前版本'), 'contributor', { tag: tk('附件'), query: ['from', 'to'] }),
  E('get', '/files/{id}/history', tk('版本記錄與整理事件（來自 Git 歷史）'), 'consumer', { tag: tk('附件') }),
  E('post', '/files/{id}/versions', tk('上傳新版本（待發布）：請求體是 CSV 本身；base 帶讀到的 etag 防止覆蓋別人的上傳（409 file_conflict）；docId 表示在這篇文檔裡上傳（隨它發布）'), 'contributor', { tag: tk('附件'), query: ['base', 'docId', 'note'], raw: 'text/csv' }),
  E('delete', '/files/{id}/pending', tk('丟棄待發布版本（上傳者本人或負責人）；從未發布的附件整個刪除'), 'contributor', { tag: tk('附件') }),
  E('post', '/files/{id}/publish', tk('單獨發布待發布版本：等於修改引用它的每一篇已發布文檔，需要能發布每一篇（模板審閱規則、指定審閱人、四眼）；沒有文檔引用時人類貢獻者即可。疊加了 docs:publish 的智能體金鑰必須附審閱過的附件 etag。dryRun 返回 alsoUpdates 與 etag'), 'contributor', { tag: tk('附件'), scopes: PUBLISH_SCOPES, conflict: tk('附件狀態不符或已變更（no_pending、stale_attachment、file_obsolete）'), body: { etag: 'string', note: 'string', confirmGitEdit: 'boolean', dryRun: 'boolean' } }),
  E('patch', '/files/{id}', tk('整理附件：說明、標籤、關聯主體；改名稱、移動文件夾限人，或持 docs:manage 的金鑰'), 'contributor', { tag: tk('附件'), scopes: MANAGE_SCOPES, body: { summary: 'string', tags: 'string[]', subjects: 'string[]', name: 'string', folder: 'string' } }),
  E('post', '/files/{id}/obsolete', tk('廢止附件（負責人）：仍可下載，引用它的文檔體檢給出提醒'), 'owner', { tag: tk('附件'), scopes: MANAGE_SCOPES, body: { reason: 'string', replacedBy: 'string' } }),
  E('get', '/doc-folders', tk('文件夾樹與數量、智能視圖數量'), 'consumer', { tag: tk('文檔') }),
  E('post', '/doc-folders', tk('新建文件夾（限人，或持 docs:manage 的金鑰）'), 'contributor', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { path: 'string', description: 'string', defaultTemplate: 'string', defaultTags: 'string[]', ownerIds: 'string[]' } }),
  E('patch', '/doc-folders', tk('文件夾設定，或重命名、移動（newPath；裡面的文檔一起移動）'), 'contributor', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { path: 'string', newPath: 'string', description: 'string', defaultTemplate: 'string', defaultTags: 'string[]', ownerIds: 'string[]' } }),
  E('delete', '/doc-folders', tk('刪除空文件夾'), 'owner', { tag: tk('文檔'), scopes: MANAGE_SCOPES, query: ['path'] }),
  E('get', '/doc-tags', tk('標籤字典與使用數'), 'consumer', { tag: tk('文檔') }),
  E('post', '/doc-tags/merge', tk('合併標籤（改寫所有文檔，一次提交）'), 'owner', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { from: 'string[]', to: 'string' } }),
  E('put', '/doc-tags/{name}', tk('標籤設定或改名（newName；改寫所有文檔，一次提交）'), 'owner', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { newName: 'string', group: 'string', color: 'string', description: 'string' } }),
  E('get', '/doc-templates', tk('文檔模板（欄位、章節、審閱與複審規則）'), 'consumer', { tag: tk('文檔') }),
  E('post', '/doc-templates/{id}/render', tk('按模板生成正文骨架與欄位說明'), 'contributor', { tag: tk('文檔'), body: { fields: 'object' } }),
  E('post', '/doc-templates', tk('新增模板；修改用 PUT /doc-templates/{id}'), 'owner', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { name: 'string', purpose: '知識|管理', approval: 'contributor|owner', fields: 'object[]', sections: '[{heading,required?,guidance?}]' } }),
  E('put', '/doc-templates/{id}', tk('修改模板：只改傳入的欄位'), 'owner', { tag: tk('文檔'), scopes: MANAGE_SCOPES, body: { name: 'string', description: 'string', approval: 'contributor|owner', fields: 'object[]', sections: '[{heading,required?,guidance?}]' } }),
  E('get', '/usecases', tk('用例列表：state=untraced 只列有〈未追蹤〉或還沒有步驟的，state=includes-changed（子用例已變更）、orphan-subflows（沒有被包含的子流程）；includes=DOC-… 列包含它的用例，includedBy=DOC-… 列它包含的用例；每項的 usecase 是步驟數、分支數、未追蹤和推測數、含幾個子用例、被幾個用例包含'), 'consumer', { tag: tk('代碼知識'), query: ['q', 'folder', 'subjectId', 'state', 'includes', 'includedBy', 'sort', 'limit', 'cursor'] }),
  E('post', '/usecases', tk('新建用例草稿（模板 kind 為 usecase）：給 domain 時放在該領域文件夾下的「用例」（沒有時自動建立）。可以一次寫完：帶 paths、scenarios、overview 等（格式同 PUT /usecases/{id}/path，和 body 二選一），寫法不對時不建立；dryRun 返回生成的 Markdown、體檢和頁面會有的走法（preview），不寫入'), 'contributor', { tag: tk('代碼知識'), body: { title: 'string', domain: 'string', folder: 'string', summary: 'string', fields: '{actor,entry,trigger,goal,result,process}', tags: 'string[]', owner: 'string', body: 'string', paths: PATHS_BODY, scenarios: SCENARIOS_BODY, overview: 'string', preconditions: 'string[]', constraints: 'string[]', unknowns: 'string[]', dryRun: 'boolean' } }),
  E('get', '/usecases/{id}/trace', tk('用例卡：概況與可信度、路徑（帶系統名、代碼鏈接、升格的客體）、規則與約束（帶層級）、詞彙、相關用例、用例層級、已知未知；depth=summary|path|full，format=md 返回 Markdown，draft=1 讀草稿（contributor）；expand=0|1|all 控制包含的子用例：0 只給摘要和讀卡地址（預設），1 內聯一層，all 展開到底（最多 5 層、200 步）'), 'consumer', { tag: tk('代碼知識'), query: ['depth', 'format', 'draft', 'expand'] }),
  E('get', '/usecases/{id}/path', tk('路徑和場景的 JSON（和寫入的格式一致，每步的 ref 是場景 steps 用的編號）、標題、摘要、欄位、etag 與概況；draft=1 讀草稿'), 'consumer', { tag: tk('代碼知識'), query: ['draft'] }),
  E('put', '/usecases/{id}/path', tk('用 JSON 修改用例草稿：只給要改的部分，沒給的不動（paths 是主路徑和分支整組替換，scenarios 是場景整組替換，[] 刪掉整節，fields 按鍵合併）；必須附讀到的 etag（400 etag_required、409 stale_draft 帶 current）；步驟寫 system（普通步驟）或 usecase（包含子用例，只收 text、via、notes、mark），二選一；場景的寫法不對返回 400 invalid_scenarios，problems 逐條帶 path；dryRun 返回生成的 Markdown、體檢、概況、改動的章節、包含檢查（nesting）和頁面會有的走法（preview），不寫入'), 'contributor', { tag: tk('代碼知識'), conflict: tk('草稿在讀取後已變更（stale_draft）'), body: { etag: 'string', paths: PATHS_BODY, scenarios: SCENARIOS_BODY, overview: 'string', preconditions: 'string[]', constraints: 'string[]', unknowns: 'string[]', changes: 'string[]', title: 'string', summary: 'string', fields: 'object', dryRun: 'boolean' } }),
  E('get', '/usecases/{id}/sequence', tk('時序圖，和頁面上同一張：format=json（預設；ways 可選的走法，requests 每次請求的調用、執行、寫入、返回，mermaid 文字）、mermaid、svg；way 選走法（寫了場景時是 s1、s2…，沒寫場景時是 main 和各個分支 2a，all 是全部路徑；不給時取第一種）；expand=1 展開子用例，ids=1 顯示步驟編號，width 是 SVG 寬度，draft=1 讀草稿（contributor）'), 'consumer', { tag: tk('代碼知識'), query: ['way', 'format', 'expand', 'ids', 'width', 'draft'] }),
  E('get', '/usecases/{id}/includes', tk('包含樹：down 本用例包含的子用例（每條在哪一步、狀態、記下的版本），up 包含本用例的用例（影響範圍）；direction=down|up|both，depth 最多 5'), 'consumer', { tag: tk('代碼知識'), query: ['direction', 'depth'] }),
  E('post', '/usecases/{id}/includes/confirm', tk('確認仍適用：子用例重大修訂或入口、結果變了以後，確認本用例對它的假設仍然成立；更新已發布版本記下的子用例版本，記下確認人，不改版本號；usecases 不給時確認全部已變更的。人和智能體（貢獻者）都可以確認，管道不行'), 'contributor', { tag: tk('代碼知識'), conflict: tk('沒有需要確認的子用例（nothing_to_confirm），或子用例已廢止、不存在、還沒有發布（include_broken）'), body: { usecases: 'string[]', note: 'string' } }),
  E('post', '/usecases/{id}/extract', tk('抽出為子用例：選中路徑上連續的幾步，一次提交裡新建子用例的草稿（入口種類「子流程」），本用例的草稿把這幾步換成包含它的一步（標〈未追蹤〉）；從這幾步分出的分支一起搬；必須附讀到的 etag'), 'contributor', { tag: tk('代碼知識'), conflict: tk('草稿在讀取後已變更（stale_draft）'), body: { etag: 'string', path: 'main|2a', from: 'integer', to: 'integer', title: 'string', text: 'string', summary: 'string', actor: 'string', trigger: 'string', goal: 'string', result: 'string' } }),
  E('get', '/usecases/{id}/settle', tk('發布時可以沉澱的知識（不寫入）：依賴、產出關係，規則的代碼證據，新的約束；發布時把選中的 key 放在 publish 的 settle'), 'contributor', { tag: tk('代碼知識'), query: ['side'] }),
  E('post', '/usecases/preview', tk('路徑解析（不寫入）：正文 → 解析好的步驟、概況、規則與約束、已知未知'), 'contributor', { tag: tk('代碼知識'), body: { id: 'string', body: 'string' } }),
  E('get', '/code/lookup', tk('代碼反查：locator 精確、repo + path 前綴或 q 關鍵詞；返回經過它的用例和步驟、經子用例間接經過它的用例（indirect，帶經過的鏈）、步驟執行的規則（帶層級）、綁定它的主體、以它為證據的知識'), 'consumer', { tag: tk('代碼知識'), query: ['locator', 'repo', 'path', 'q', 'drafts', 'limit'] }),
  E('get', '/code/repos', tk('登記的代碼倉庫與被引用的次數；unregistered 是引用了但沒有登記的倉庫'), 'consumer', { tag: tk('代碼知識') }),
  E('put', '/code/repos/{name}', tk('登記或修改一個代碼倉庫：只改傳入的欄位；沒登記的倉庫會讓用例的體檢報錯（U3）。web 是網頁鏈接模板，可用 {repo} {branch} {path}；地址不能帶密碼'), 'owner', { tag: tk('代碼知識'), scopes: MANAGE_SCOPES, body: { system: 'S-…', service: 'string', branch: 'string', web: 'string', url: 'string' } }),
  E('get', '/code/object', tk('代碼引用對應的已升格客體（代碼符號、定時任務、頁面）；沒有時返回 null'), 'consumer', { tag: tk('代碼知識'), query: ['locator'] }),
  // 對外問答（docs/design/public-qa.md §10）：管理員全部可用；人類負責人自帶 qa:read、qa:confirm；其他金鑰按附加權限
  E('get', '/qa-services', tk('對外問答服務列表：狀態、鏈接、今天和近 7 天的提問、回答率、有用率、範圍計數'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false }),
  E('post', '/qa-services', tk('新建對外問答服務（草稿）：name、slug 必填；預設開放貼了「公開問答」標籤的文檔和主體，新內容確認後才用；訪問方式預設訪問碼。scope.all=true 建成「全庫」服務（整個知識庫都能查），只限管理員，必須用訪問碼，建好後不能改'), 'admin', { tag: tk('對外問答'), scopes: QA_MANAGE, conflict: tk('鏈接名已被使用（duplicate_slug）'), body: { name: 'string', slug: 'string', audience: 'string', page: '{title,welcome,suggestions,contact,disclaimer,color,languages,defaultLanguage}', scope: 'object', answer: '{length,citations,followUps,recordGaps}', prompt: 'object', access: 'object' } }),
  E('get', '/qa-services/me', tk('調用者在對外問答上的權限、對外端口是否啟用、是否配置了模型'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false }),
  E('get', '/qa-services/options', tk('範圍規則的選項：現有的標籤、文件夾、主體類型和數量，文檔模板和它們的章節'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false }),
  E('get', '/qa-services/membership', tk('哪些服務用到這些文檔或主體（ids=DOC-…,S-…）：狀態和不對外的章節'), 'contributor', { tag: tk('對外問答'), query: ['ids'] }),
  E('get', '/qa-services/{id}', tk('服務設定（含 etag、對外鏈接、訪問碼是否已設定；不含訪問碼本身）；languageStatus 寫明每種語言缺什麼、外部選不選得到'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false }),
  E('patch', '/qa-services/{id}', tk('修改設定：只傳要改的欄位，必須附 etag（400 etag_required；409 stale_service 帶 current）；上線過的服務改 slug 要 confirmSlug；提示詞有 T1 錯誤返回 422 prompt_lint；關掉 confirmNew、humanConfirmOnly 只限管理員'), 'admin', { tag: tk('對外問答'), scopes: QA_MANAGE, conflict: tk('設定在讀取後已變更（stale_service），或上線過的服務改鏈接名需要確認（slug_change_needs_confirm）'), body: { etag: 'string', confirmSlug: 'boolean', name: 'string', slug: 'string', audience: 'string', page: 'object', scope: 'object', answer: 'object', prompt: 'object', access: '{perIpPerMinute,perIpPerDay,dailyCap,indexable,retentionDays}' } }),
  E('post', '/qa-services/{id}/status', tk('上線、暫停、恢復：status=上線|暫停|草稿；上線前檢查不通過返回 422 launch_check_failed 帶 problems；dryRun 只返回檢查結果'), 'admin', { tag: tk('對外問答'), scopes: QA_MANAGE, conflict: false, body: { status: '上線|暫停|草稿', dryRun: 'boolean' } }),
  E('put', '/qa-services/{id}/access', tk('訪問方式與限流：mode=public|code；code 自訂訪問碼，regenerate=true 生成新的（新訪問碼只在這次回應裡返回一次）'), 'admin', { tag: tk('對外問答'), scopes: QA_MANAGE, conflict: false, body: { mode: 'public|code', code: 'string', regenerate: 'boolean', perIpPerMinute: 'integer', perIpPerDay: 'integer', dailyCap: 'integer', indexable: 'boolean', retentionDays: 'integer' } }),
  E('delete', '/qa-services/{id}', tk('刪除從未上線的服務（上線過的只能暫停，409 ever_live）'), 'admin', { tag: tk('對外問答'), scopes: QA_MANAGE, conflict: tk('上線過的服務不能刪除（ever_live）') }),
  E('get', '/qa-services/{id}/scope', tk('開放範圍：每一項的狀態（使用中、待確認、暫停使用、不會用到）、對外體檢、確認記錄、reviewVersion；state、kind 篩選，since 只返回之後有變化的'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false, query: ['state', 'kind', 'since'] }),
  E('get', '/qa-services/{id}/scope/{itemId}', tk('對外看到的樣子：清洗後的全文、哪些章節和斷言不對外及原因、改寫和刪去了什麼、reviewVersion'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false }),
  E('get', '/qa-services/{id}/candidates', tk('挑內容：現有的文檔或主體（kind=doc|subject），每項寫明是不是已在清單、能不能用、為什麼不能用；q 不分繁簡，folder、tag、type 篩選，only=out 只看還沒在清單的'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false, query: ['kind', 'q', 'tag', 'folder', 'type', 'only', 'offset', 'limit'] }),
  E('post', '/qa-services/{id}/scope/confirm', tk('批准公開待確認的內容：每項附讀到的 reviewVersion；受指定負責人限制，智能體金鑰另受四眼和「只接受人確認」限制；一批全部成功或全部不寫入；dryRun 逐項返回能否確認'), 'owner', { tag: tk('對外問答'), scopes: QA_CONFIRM, conflict: tk('內容在審閱後已變更（stale_item）、已在使用中（already_confirmed）或有對外體檢錯誤（lint_error）'), body: { items: '[{id,reviewVersion}]', note: 'string', dryRun: 'boolean' } }),
  E('post', '/qa-services/{id}/scope/revoke', tk('撤下：立即停止使用，回到待確認（qa:manage 或 qa:confirm 都可以）'), 'owner', { tag: tk('對外問答'), scopes: [...QA_MANAGE, ...QA_CONFIRM], conflict: false, body: { ids: 'string[]', note: 'string' } }),
  E('get', '/qa-services/{id}/prompt', tk('提示詞：預設、定制、最終發給模型的全文（固定規則在最後）、版本和體檢'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false }),
  E('post', '/qa-services/{id}/prompt/preview', tk('用草稿定制預覽最終提示詞和體檢（不保存）'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false, body: { prompt: '{role,style,terms,extra,unanswerable,realtime,pending,model,testQuestions}' } }),
  E('post', '/qa-services/{id}/translate', tk('把預設語言的頁面文字變成另一種語言，只返回草稿、不保存：繁簡直接轉換，中英之間用模型翻譯；page、prompt 可以帶還沒保存的原文'), 'admin', { tag: tk('對外問答'), scopes: QA_MANAGE, conflict: tk('沒有填模型的 API Key（llm_not_configured）'), body: { lang: 'zh-TW|zh-CN|en', page: 'object', prompt: 'object' } }),
  E('get', '/qa-services/{id}/engine', tk('現在實際用什麼回答：state=ok|untested|failing|off、會用的模型和它來自哪裡、最近一次調用的結果和錯誤、近 7 天有多少問題由模型回答'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false }),
  E('post', '/qa-services/{id}/engine/test', tk('用這個服務的提示詞真的調用一次模型，返回能不能用、用了多久、失敗的原因；model 可以先測還沒保存的模型'), 'admin', { tag: tk('對外問答'), scopes: QA_MANAGE, conflict: tk('沒有填模型的 API Key（llm_not_configured）'), body: { model: 'string' } }),
  E('post', '/qa-services/{id}/trial', tk('試問：和對外頁面同一條流程，另返回內部資訊；不計入統計、不記缺口；prompt 用草稿定制，compare=true 時現行和草稿各答一次'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false, body: { question: 'string', questions: 'string[]', lang: 'zh-TW|zh-CN|en', session: 'string', choice: 'string', prompt: 'object', compare: 'boolean' } }),
  E('get', '/qa-services/{id}/stats', tk('統計：按天的提問、回答、答不了、被攔截、問實時數據、超限、反饋、模型用量；答不了最多的問題；用得最多的內容'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false, query: ['days'] }),
  E('get', '/qa-services/{id}/records', tk('對話記錄（個人資料已遮罩，不存 IP）：按結果、反饋、日期、問題、會話篩選，offset、limit 分頁'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false, query: ['result', 'feedback', 'q', 'from', 'to', 'session', 'offset', 'limit'] }),
  E('get', '/qa-services/{id}/records/{recordId}', tk('一條對話記錄：用到的內容、出口檢查、提示詞版本、反饋，以及同一會話的每一輪'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false }),
  E('post', '/qa-services/{id}/records/{recordId}/gap', tk('把這條記錄的問題記為知識缺口（來源「對外」）'), 'admin', { tag: tk('對外問答'), scopes: QA_MANAGE, conflict: false }),
  E('get', '/qa-services/{id}/launch-check', tk('上線前檢查：必須項（problems）和建議項（hints）'), 'owner', { tag: tk('對外問答'), scopes: QA_READ, conflict: false })
];

/** 對外問答的端點一覽（智能體教程 role=qa 用）：說明按請求語言。 */
export function qaEndpoints() {
  return ENDPOINTS.filter(e => e.path.startsWith('/qa-services')).map(e => ({ method: e.method.toUpperCase(), path: e.path, summary: tr(e.summary), scopes: e.scopes || [], role: e.role }));
}

function schemaFor(spec) {
  const props = {};
  for (const [k, v] of Object.entries(spec || {})) {
    if (v.endsWith('[]')) props[k] = { type: 'array', items: { type: 'string' }, description: v };
    else if (v === 'object' || v.startsWith('{') || v.startsWith('[')) props[k] = { type: v.startsWith('[') ? 'array' : 'object', description: v };
    else if (v.startsWith('integer')) props[k] = { type: 'integer', description: v };
    else if (v === 'boolean') props[k] = { type: 'boolean' };
    else props[k] = { type: 'string', description: v === 'string' ? undefined : v };
  }
  return { type: 'object', properties: props };
}

export function buildOpenApi(baseUrl) {
  const paths = {};
  for (const e of ENDPOINTS) {
    const params = [...(e.path.match(/\{(\w+)\}/g) || [])].map(p => ({ name: p.slice(1, -1), in: 'path', required: true, schema: { type: 'string' } }));
    for (const q of e.query || []) params.push({ name: q, in: 'query', required: false, schema: { type: 'string' } });
    const op = {
      summary: tr(e.summary),
      tags: [tr(e.tag)],
      operationId: `${e.method}_${e.path.replace(/[{}]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
      description: e.scopes ? tr('所需角色：{role}；或 API 金鑰附加權限 {scope}', { role: e.role, scope: e.scopes.join(' / ') }) : tr('所需角色：{role}', { role: e.role }),
      'x-role': e.role,
      'x-scopes': e.scopes ? [...e.scopes] : undefined,
      parameters: params.length ? params : undefined,
      requestBody: e.body ? { required: true, content: { 'application/json': { schema: schemaFor(e.body) } } } : e.raw ? { required: true, content: { [e.raw]: { schema: { type: 'string', format: 'binary' } } } } : undefined,
      responses: { 200: { description: tr('成功：{shape}', { shape: '{ data, commit?, warnings? }' }) }, 202: { description: tr('已受理，異步執行：{shape}', { shape: '{ data: { executionId, state, statusUrl } }' }) }, 400: { description: tr('輸入錯誤') }, 401: { description: tr('未認證') }, 403: { description: tr('權限不足') }, ...(e.conflict ? { 409: { description: tr(e.conflict) } } : e.scopes && e.conflict !== false ? { 409: { description: tr('條目狀態不符或已變更（already_confirmed、invalid_transition、missing_evidence、stale_*）') } } : {}), 422: { description: tr('違反知識規則') } },
      security: e.role === 'public' ? [] : undefined
    };
    (paths[e.path] ||= {})[e.method] = op;
  }
  return {
    openapi: '3.1.0',
    info: { title: tr('供應鏈技術知識體系 API'), version: VERSION, description: tr('生產型 API 供三方智能體生產與管理知識；消費型 API 返回結構化知識與自然語言答案。先 GET /prompt 閱讀教程。'), 'x-locale': currentLocale() },
    servers: [{ url: `${baseUrl.replace(/\/+$/, '')}/api/v1` }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: tr('後台「接入 › API 金鑰」創建') } } },
    security: [{ bearer: [] }],
    paths
  };
}
