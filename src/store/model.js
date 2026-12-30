// 知識模型常量：6 個概念、6 種主體類型、11 種關係類型、2 種 Action、4 個層級。
// 對應設計文件《供應鏈技術知識體系 MVP 建模設計 v0.1》。

export const LEVELS = ['L0', 'L1', 'L2', 'E1'];

// 數值越大越可靠；E1 不參與排序（不計入有效知識）。
export const LEVEL_RANK = { L0: 3, L1: 2, L2: 1, E1: 0 };

export const LEVEL_INFO = {
  L0: { name: '可靠', condition: '有客體證據，已驗證，在有效期內', usage: '直接作為依據' },
  L1: { name: '參考', condition: '有客體證據或明確來源，但未驗證或驗證已過期', usage: '可以使用，但必須標註未驗證' },
  L2: { name: '探索', condition: '無客體證據，屬於推測、假設或經驗', usage: '只用於拓展思路，不作結論' },
  E1: { name: '失效', condition: '已被證偽、已過時，或客體已下線', usage: '不得作為依據，用於避坑和說明替代者' }
};

export const SUBJECT_TYPES = {
  系統: { en: 'system', desc: '服務、平台、子系統', example: '庫存中心、WMS、分倉服務' },
  業務對象: { en: 'business_object', desc: '在系統中流轉的業務實體', example: 'SKU、銷售訂單、調撥單、庫存' },
  流程: { en: 'process', desc: '跨系統的業務過程，或其中一步', example: '訂單履約、入庫上架、出庫揀貨' },
  規則: { en: 'rule', desc: '系統執行的業務規則或策略', example: '分倉規則、庫存預佔規則' },
  指標: { en: 'metric', desc: '有計算口徑的度量', example: '可售庫存、履約時效、缺貨率' },
  別名: { en: 'alias', desc: '某個主體的其他叫法', example: 'ATP、可用庫存' }
};

// 主體的重要性等級（docs/api/subject-importance.md）：A 最重要，B、C、D 依次降低；Other 是其他領域的主體，不參與 A–D 的比較。
// 沒有評過的主體不存這個欄位，也不顯示。只影響顯示、篩選和排序，不影響有效性層級、重驗優先級和問答。
export const IMPORTANCE = { A: '最重要', B: '次於 A', C: '次於 B', D: '次於 C', Other: '其他領域，不參與 A–D 的比較' };
export const IMPORTANCE_LEVELS = Object.keys(IMPORTANCE);
/** 輸入 → 等級：不分大小寫；null 和空字串是「不評級」；不認識的返回 undefined。 */
export function parseImportance(value) {
  const s = String(value ?? '').trim().toLowerCase();
  return s ? IMPORTANCE_LEVELS.find(k => k.toLowerCase() === s) : null;
}

export const OBJECT_CATEGORIES = {
  數字: { desc: '數據表與字段、API、消息主題、配置項、代碼模塊、監控指標', kinds: ['表字段', '數據表', 'API', '消息主題', '配置項', '代碼模塊', '代碼符號', '頁面', '定時任務', '監控指標'] },
  制度: { desc: '設計文檔、SOP、口徑定義文檔、SLA、評審記錄', kinds: ['設計文檔', 'SOP', '口徑定義', 'SLA', '評審記錄', '知識文檔', '用例'] },
  物理: { desc: '倉庫、庫區、庫位、設備（MVP 只登記，不接管道）', kinds: ['倉庫', '庫區', '庫位', '設備'] }
};

export const OBJECT_STATUS = ['在用', '下線'];

export const ASSERTION_TYPES = {
  定義: '是什麼、怎麼算',
  屬性: '具體取值或特徵',
  規則: '條件與結果',
  約束: '不能做什麼，邊界情況'
};

const NON_ALIAS = ['系統', '業務對象', '流程', '規則', '指標'];

// 關係類型閉集。from/to 為允許的主體類型。
export const RELATION_TYPES = {
  別名: { direction: '別名主體 → 規範主體', from: ['別名'], to: NON_ALIAS, example: 'ATP → 可售庫存' },
  是一種: { direction: '子類 → 父類', from: NON_ALIAS, to: NON_ALIAS, example: '調撥單 → 庫存單據' },
  組成: { direction: '部分 → 整體', from: NON_ALIAS, to: NON_ALIAS, example: '揀貨 → 出庫流程' },
  關聯: { direction: '引用主體 → 被引用主體', from: NON_ALIAS, to: NON_ALIAS, example: 'SKU 映射 → 補貨申請明細' },
  後續: { direction: '前一步 → 後一步', from: NON_ALIAS, to: NON_ALIAS, example: '分倉 → 出庫' },
  擁有: { direction: '系統 → 業務對象或指標（權威數據源）', from: ['系統'], to: ['業務對象', '指標'], example: '庫存中心 → 可售庫存' },
  依賴: { direction: '系統 → 系統', from: ['系統'], to: ['系統'], example: '分倉服務 → 庫存中心' },
  產出: { direction: '系統或流程 → 業務對象', from: ['系統', '流程'], to: ['業務對象'], example: '訂單中心 → 銷售訂單' },
  消費: { direction: '系統或流程 → 業務對象', from: ['系統', '流程'], to: ['業務對象'], example: 'WMS → 出庫指令' },
  約束: { direction: '規則 → 業務對象或流程', from: ['規則'], to: ['業務對象', '流程', '指標'], example: '庫存預佔規則 → 可售庫存' },
  計算自: { direction: '指標 → 業務對象或指標', from: ['指標'], to: ['業務對象', '指標'], example: '可售庫存 → 實物庫存' }
};

export const ACTION_KINDS = {
  校驗: '檢查客體是否存在、內容是否與斷言一致，結果寫回有效性',
  取值: '實時讀取客體的當前值，供智能體回答',
  寫入: '受控寫入：按伺服器上的可信策略建一張新的臨時表；發布和執行各要單獨的權限，每次執行都要重新輸入表名確認，問答不會觸發'
};
/** 受控寫入（見 docs/api/action-write.md）：不能由校驗、取值改過來，也不能改成校驗、取值。 */
export const WRITE_KIND = '寫入';

export const PIPELINE_TYPES = {
  http: '通用 HTTP 管道（API 網關、配置中心、文檔庫等提供 HTTP 介面的數據源）',
  mock: '示意管道：按路由規則返回模板化結果，用於演示與聯調',
  rpa: 'RPA 管道：經瀏覽器 RPA 的 Agent API 執行審閱過的只讀場景（異步，結果按守衛判定）',
  docs: '文檔庫（內置）：讀本系統文檔庫中文檔的狀態，不訪問外部系統；由系統建立，不需配置'
};

// 有效期建議初值（天）：配置與規則類 30 天，系統依賴與數據流關係 90 天，定義與口徑類 180 天。
export const DEFAULT_EXPIRY_DAYS = {
  assertion: { 定義: 180, 屬性: 30, 規則: 30, 約束: 30 },
  relation: { 別名: 180, 是一種: 180, 組成: 180, 計算自: 180, 後續: 90, 擁有: 90, 依賴: 90, 產出: 90, 消費: 90, 關聯: 90 },
  binding: { 制度: 180, 數字: 90, 物理: 180 }
};

export const DEFAULT_DOMAINS = [
  { code: 'INV', name: '庫存' },
  { code: 'ORD', name: '訂單' },
  { code: 'WMS', name: '倉儲' },
  { code: 'TMS', name: '運輸' },
  { code: 'PLN', name: '計劃補貨' },
  { code: 'PUR', name: '採購' }
];

export const PENDING_REASONS = {
  expired: '有效期到期',
  mismatch: '校驗不符',
  conflict: '知識衝突',
  feedback: '使用反饋指出錯誤',
  object_offline: '證據客體已下線',
  object_changed: '客體已變化'
};

export const ID_PREFIX = {
  subject: 'S',
  object: 'O',
  binding: 'B',
  assertion: 'A',
  relation: 'R',
  action: 'ACT',
  pipeline: 'P',
  conflict: 'C',
  feedback: 'F',
  gap: 'G',
  doc: 'DOC',
  template: 'TPL',
  file: 'FILE',
  qaService: 'SVC'
};

// API 金鑰的附加權限（scopes）：角色之外、由管理員逐把金鑰授予的單項能力。值是 API 的值，不翻譯。
// 三項確認權限按條目種類分開授予，規則相同（必須附審閱版本、受指定負責人限制；見 docs/api/assertion-confirm.md）：
//   assertions:confirm  確認斷言 L1 / L2 → L0
//   relations:confirm   確認關係 L1 / L2 → L0
//   bindings:confirm    確認客體綁定 L1 / L2 → L0
// 發布權限與確認權限規則相同（必須附審閱版本 = 草稿的 etag、受指定審閱人與四眼限制；見 docs/api/doc-publish.md）：
//   docs:publish        發布文檔（草稿或修訂成為新版本）
// 整理權限（見 docs/api/doc-publish.md §3.5）：文檔庫裡原本只有人能做的其他操作，做起來和負責人一樣；不包含發布和刪除已發布的文檔：
//   docs:manage         退回、廢止、確認複審、改審閱人、移動文檔、文件夾、標籤、模板、登記檔案和代碼倉庫
// 註冊權限與確認權限規則相同（必須附審閱版本 = dryRun 或審閱計劃返回的 reviewVersion；見 docs/api/action-register.md）：
//   actions:register    註冊 Action（綁到管道、鎖定場景版本並確認只讀）、修改 Action、採用場景的新發布版本
// 受控寫入（見 docs/api/action-write.md）：登記、發布、執行分開授予，互不包含；已有的金鑰不會自動得到：
//   actions:publish-write  發布寫入 Action（另外還要有註冊權限）
//   actions:execute-write  執行寫入 Action（另外還受該 Action 的角色限制）
export const SCOPE_CONFIRM_ASSERTIONS = 'assertions:confirm';
export const SCOPE_CONFIRM_RELATIONS = 'relations:confirm';
export const SCOPE_CONFIRM_BINDINGS = 'bindings:confirm';
export const SCOPE_PUBLISH_DOCS = 'docs:publish';
export const SCOPE_MANAGE_DOCS = 'docs:manage';
export const SCOPE_REGISTER_ACTIONS = 'actions:register';
export const SCOPE_PUBLISH_WRITE = 'actions:publish-write';
export const SCOPE_EXECUTE_WRITE = 'actions:execute-write';
export const WRITE_SCOPES = [SCOPE_PUBLISH_WRITE, SCOPE_EXECUTE_WRITE];
// 對外問答的管理權限（見 docs/design/public-qa.md §10.1）：可以疊加在「智能體 + 貢獻者」金鑰上，也可以疊加在「人 + 負責人」金鑰上
// （對外問答的管理在後台只有管理員能做，負責人也不能，所以 qa:manage 也要單獨授予）。人類負責人自帶 qa:read、qa:confirm。
//   qa:read     讀服務設定、開放範圍、對外看到的樣子、統計、對話記錄；試問
//   qa:manage   新建、修改、上線、暫停服務；改訪問方式；撤下內容；把對話記錄記為缺口
//   qa:confirm  批准公開：把待確認的內容改為使用中（授權確認，必須附審閱版本）
export const SCOPE_QA_READ = 'qa:read';
export const SCOPE_QA_MANAGE = 'qa:manage';
export const SCOPE_QA_CONFIRM = 'qa:confirm';
export const QA_SCOPES = [SCOPE_QA_READ, SCOPE_QA_MANAGE, SCOPE_QA_CONFIRM];
/** 人類負責人金鑰自帶的對外問答權限（和後台一致：負責人能看、能試問、能確認）。 */
export const QA_OWNER_BUILTIN = [SCOPE_QA_READ, SCOPE_QA_CONFIRM];
/** 可以疊加在「人 + 負責人」金鑰上的附加權限：對外問答，以及寫入 Action 的發布和執行（負責人不自帶這兩項）。 */
export const OWNER_KEY_SCOPES = [...QA_SCOPES, ...WRITE_SCOPES];
/** 條目種類 → 確認它需要的權限。 */
export const CONFIRM_SCOPES = { assertion: SCOPE_CONFIRM_ASSERTIONS, relation: SCOPE_CONFIRM_RELATIONS, binding: SCOPE_CONFIRM_BINDINGS };
export const CONFIRM_SCOPE_LIST = Object.values(CONFIRM_SCOPES);
export const API_KEY_SCOPES = [...CONFIRM_SCOPE_LIST, SCOPE_PUBLISH_DOCS, SCOPE_MANAGE_DOCS, SCOPE_REGISTER_ACTIONS, ...WRITE_SCOPES, ...QA_SCOPES];
export const hasScope = (principal, scope) => Array.isArray(principal?.scopes) && principal.scopes.includes(scope);
/** 金鑰持有的確認權限（按 API_KEY_SCOPES 的順序）。 */
export const confirmScopesOf = principal => CONFIRM_SCOPE_LIST.filter(s => hasScope(principal, s));
/** 疊加了發布權限的「智能體 + 貢獻者」金鑰（授權發布）。 */
export const canDelegatePublish = principal => principal?.kind === 'agent' && principal.role === 'contributor' && hasScope(principal, SCOPE_PUBLISH_DOCS);
/** 疊加了整理權限的「智能體 + 貢獻者」金鑰：在文檔庫裡和負責人一樣，審閱人名單、四眼照常。 */
export const canManageDocs = principal => principal?.kind === 'agent' && principal.role === 'contributor' && hasScope(principal, SCOPE_MANAGE_DOCS);
/** 文檔庫的負責人：管理員、人類負責人，或持整理權限的智能體金鑰。 */
export const isDocOwner = principal => !!principal && ((principal.kind === 'human' && (principal.isAdmin || principal.role === 'owner')) || canManageDocs(principal));
/** 疊加了註冊權限的「智能體 + 貢獻者」金鑰（授權註冊 Action）。 */
export const canDelegateRegister = principal => principal?.kind === 'agent' && principal.role === 'contributor' && hasScope(principal, SCOPE_REGISTER_ACTIONS);
/** 角色的高低：Action 的調用門檻（permission）按它比較。 */
export const ROLE_RANK = { consumer: 0, contributor: 1, owner: 2 };
/** 能單獨授權調用取值 Action 的金鑰（docs/api/fetch-grants.md）：「智能體 + 消費者」。其他角色按 Action 的門檻，不用授權。 */
export const canHoldFetchGrants = key => key?.kind === 'agent' && key.role === 'consumer';
/** 寫入 Action 的發布、執行：管理員，或單獨授予了這一項的「智能體 + 貢獻者」「人 + 負責人」金鑰。人類負責人不自帶。 */
const holdsWrite = (p, scope) => !!p && (p.isAdmin === true || (hasScope(p, scope) && ((p.kind === 'agent' && p.role === 'contributor') || (p.kind === 'human' && p.role === 'owner'))));
export const canPublishWrite = principal => holdsWrite(principal, SCOPE_PUBLISH_WRITE);
export const canExecuteWrite = principal => holdsWrite(principal, SCOPE_EXECUTE_WRITE);

// 文檔庫（見 docs/design/document-library.md）：狀態、修訂狀態、模板類別、欄位類型。枚舉值是 API 的值，保持繁體原文。
export const DOC_STATUS = ['草稿', '待審', '已發布', '已廢止'];
export const DOC_REVISION = ['修訂中', '修訂待審'];
export const DOC_PURPOSE = { 知識: '人和智能體讀：解釋概念、說明設計、回答常見問題', 管理: '要遵守、要追溯的受控文件：必填欄位、負責人審閱、定期複審' };
// 文檔庫附件（見 docs/design/document-attachments.md）：這一版只收 CSV。狀態與文檔一致：從未發布是草稿。
export const FILE_STATUS = ['草稿', '已發布', '已廢止'];
export const FILE_TYPES = ['csv'];
export const DOC_FIELD_TYPES = ['text', 'longtext', 'number', 'date', 'enum', 'enums', 'subject', 'subjects', 'object', 'objects', 'doc', 'url', 'person'];

export function kindOfId(id) {
  if (typeof id !== 'string') return null;
  if (id.startsWith('ACT-')) return 'action';
  if (id.startsWith('DOC-')) return 'doc';
  if (id.startsWith('TPL-')) return 'template';
  if (id.startsWith('FILE-')) return 'file';
  if (id.startsWith('SVC-')) return 'qaService';
  const p = id.split('-')[0];
  return { S: 'subject', O: 'object', B: 'binding', A: 'assertion', R: 'relation', P: 'pipeline', C: 'conflict', F: 'feedback', G: 'gap' }[p] || null;
}

export function levelGte(a, b) {
  return (LEVEL_RANK[a] ?? -1) >= (LEVEL_RANK[b] ?? -1);
}

export function maxLevel(levels) {
  let best = null;
  for (const l of levels) {
    if (l === 'E1') continue;
    if (!best || LEVEL_RANK[l] > LEVEL_RANK[best]) best = l;
  }
  return best;
}
