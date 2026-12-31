// 教程 Prompt：三方智能體拉取後即可學會如何使用本系統生產或消費知識。
// 教程與 Schema 的說明文字按請求語言返回（見 ../i18n/index.js）；枚舉值是 API 的值，表格中保留繁體原文並附譯名。
import { SUBJECT_TYPES, IMPORTANCE, RELATION_TYPES, ASSERTION_TYPES, OBJECT_CATEGORIES, LEVEL_INFO, ACTION_KINDS, DOC_STATUS, DOC_REVISION, DOC_PURPOSE, DOC_FIELD_TYPES, FILE_TYPES, FILE_STATUS } from '../store/model.js';
import { csvLimitBytes, CSV_MAX_ROWS, CSV_MAX_COLUMNS } from '../store/files.js';
import { localizeTemplate } from '../store/doc-templates.js';
import { tr, currentLocale } from '../i18n/index.js';
import { qaEndpoints } from '../api/openapi.js';

function table(headers, rows) {
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map(r => `| ${r.join(' | ')} |`)].join('\n');
}

/** 枚舉值在教程中的寫法：原文（API 的值）＋ 譯名；繁體或沒有譯名時只寫原文。 */
function enumCell(value, key = value) {
  const label = tr(key);
  return label === value ? value : tr('{value}（{label}）', { value, label });
}
const list = items => items.join(tr('、'));

export function buildPrompt({ store, baseUrl, role = 'producer' }) {
  const api = `${baseUrl.replace(/\/+$/, '')}/api/v1`;
  const domains = list(store.config.domains.map(d => tr('{value}（{label}）', { value: d.code, label: tr(d.name) })));
  const h = store.health();
  const exp = store.config.expiryDays;
  const enumNote = currentLocale() === 'zh-TW' ? '' : `\n${tr('**注意**：主體類型、客體類別與種類、斷言類型、關係類型、Action 種類、客體狀態等枚舉值是 API 的值，請求中一律使用表格裡的原文（例如 `"type": "指標"`），不要翻譯；知識內容本身可以使用任何語言。')}\n`;

  const concepts = `## ${tr('1. 知識模型：六個概念')}
${enumNote}
${tr('一句話模型：**主體是概念，通過客體在真實世界中得到證明，有效性說明證明到了什麼程度。** 主體之間的關係構成圖譜，斷言記錄主體的具體內容，Action 是客體與真實世界交互的接口。')}

${table([tr('概念'), tr('定義'), tr('在本系統中的位置')], [
  [tr('主體 Subject'), tr('一個概念的存在，例如「可售庫存」「庫存中心」'), tr('圖譜節點；ID 形如 {example}', { example: 'S-INV-0012' })],
  [tr('客體 Object'), tr('主體在真實世界中的對應物：數字 / 制度 / 物理'), tr('通過「綁定 B-」掛在主體下；ID 形如 {example}', { example: 'O-0001' })],
  [tr('有效性 Validity'), tr('知識被客體印證的程度：L0 / L1 / L2 / E1'), tr('附在綁定、斷言、關係三處')],
  [tr('關係 Relation'), tr('主體之間有類型的連接（11 種閉集）'), tr('圖譜的邊；ID 形如 {example}', { example: 'R-0001' })],
  [tr('斷言 Assertion'), tr('關於某個主體的一條具體陳述，一條只說一件事'), tr('主體的二級模型；ID 形如 {example}', { example: 'A-0001' })],
  ['Action', tr('對某類客體的一次管道交互：校驗、取值只讀；寫入要單獨授權，問答不會觸發'), tr('動力層接口；ID 形如 {example}', { example: 'ACT-0001' })]
])}

### ${tr('主體類型')}
${table([tr('類型'), tr('含義'), tr('示例')], Object.entries(SUBJECT_TYPES).map(([k, v]) => [enumCell(k), tr(v.desc), tr(v.example)]))}

${tr('別名規則：別名主體只通過「別名」關係指向規範主體，自身不掛客體、斷言或其他關係；一個別名可指向多個規範主體（一詞多義）；檢索時先把別名解析為規範主體。')}

### ${tr('客體類別')}
${table([tr('類別'), tr('典型種類')], Object.entries(OBJECT_CATEGORIES).map(([k, v]) => [enumCell(k), list(v.kinds.map(x => enumCell(x)))]))}

### ${tr('斷言類型')}
${table([tr('類型'), tr('用途')], Object.entries(ASSERTION_TYPES).map(([k, v]) => [enumCell(k), tr(v)]))}

${tr('**約束類斷言**記錄否定性知識和邊界情況，是最容易被行業常識補錯的部分，請優先收集。')}

### ${tr('關係類型（閉集，不可自創）')}
${table([tr('關係'), tr('方向'), tr('示例')], Object.entries(RELATION_TYPES).map(([k, v]) => [enumCell(k, `rel|${k}`), tr(v.direction), tr(v.example)]))}

${tr('每個業務對象或指標原則上只有一條 L0 的「擁有」關係，用來回答「這個數據以哪個系統為準」。')}

### ${tr('有效性層級')}
${table([tr('層級'), tr('條件'), tr('智能體用法')], Object.entries(LEVEL_INFO).map(([k, v]) => [`${k} ${tr(v.name)}`, tr(v.condition), tr(v.usage)]))}
`;

  const producerRules = `## ${tr('2. 你作為貢獻者必須遵守的寫入規則')}

1. ${tr('**寫入上限**：你提交的知識附客體證據（`evidence.objectIds` 或明確來源 `evidence.sourceRef`）最高 L1，無證據只能 L2。**你不能寫入 L0**，也不能晉升自己或其他智能體提交的知識；請求 L0 會被自動降為 L1 並返回 warning。')} ${tr('唯一的例外見「授權確認」：管理員在你的「智能體 + 貢獻者」金鑰上疊加確認權限（`assertions:confirm` 斷言、`relations:confirm` 關係、`bindings:confirm` 客體綁定）後，可以在用戶明確同意後代為確認對應種類的條目。')}
2. ${tr('L0 只能通過 **Action 校驗**（`POST /validate/{id}`，結果由管道決定）或**負責人確認**得到。綁定用「客體存在」校驗；斷言必須用「比對內容」校驗，所以可自動驗證的斷言請帶 `structured: {key, value}`（如 `reserve.ttl = 30m`）。')}
3. ${tr('**先登記客體，再引用證據**：證據必須是已登記的客體 ID。斷言的證據通常是主體已綁定的客體。')}
4. ${tr('**一條斷言只說一件事**，便於單獨驗證、單獨失效。')}
5. ${tr('**動態值不存儲**：庫存數量、訂單狀態、在途量等隨時變化的值，只記錄「它是什麼、以哪個系統為準、怎麼取（取值 Action）」。')}
6. ${tr('**不要重複**：提交前先 `GET /subjects?q=` 或 `GET /resolve?text=` 檢查主體是否已存在；同名會返回 409。')}
7. ${tr('**E1 不刪除**：發現知識過時或錯誤時，提交反饋（`POST /feedback`）或登記衝突（`POST /conflicts`），由負責人裁決；記錄歷史舊知識可直接提交 E1，但必須帶 `invalidReason`，並可用 `replacedBy` 指向替代者。')}
8. ${tr('**關係類型是閉集**，方向必須符合上表；別名只用「別名」關係。')}
9. ${tr('領域代碼（決定主體 ID 前綴）：{domains}。', { domains })}

${tr('有效期初值：定義類斷言 {definition} 天，屬性/規則/約束類 {rule} 天；依賴、產出、消費、擁有、後續關係 {dependency} 天；是一種、組成、計算自、別名關係 {isA} 天。到期 L0 自動降為 L1 並排入重驗。', { definition: exp.assertion.定義, rule: exp.assertion.規則, dependency: exp.relation.依賴, isA: exp.relation.是一種 })}
`;

  const producerApi = `## ${tr('3. 生產型 API')}

${tr('所有請求帶 `Authorization: Bearer <你的 API 金鑰>`，請求與回應均為 JSON。每次寫入都會成為知識 Git 倉庫中的一次提交，作者記為你的身份。回應中的 `warnings` 請認真處理。')}

### ${tr('推薦流程（冷啟動）')}
1. ${tr('`GET {api}/prompt` 讀本教程；`GET {api}/schema` 取得機器可讀的類型定義。', { api })}
2. ${tr('掃描設計文檔、表結構、接口定義和配置。')}
3. ${tr('用一次 `POST {api}/batch` 提交：先客體，再主體（含綁定與斷言），最後關係。批內可用 `ref` 給新條目起臨時名，後續用 `"$ref:名字"` 引用。', { api })}
4. ${tr('檢查回應中的 ID、層級與 warnings；對可自動校驗的知識調用 `POST {api}/validate/{id}`。', { api })}
5. ${tr('提交後由負責人確認高頻、高風險知識晉升為 L0。')}

### ${tr('端點')}
${table([tr('方法'), tr('路徑'), tr('用途')], [
  ['GET', '/schema', tr('類型、關係方向、層級、領域代碼')],
  ['GET', '/resolve?text=', tr('術語解析：別名 → 規範主體（多義會列出候選）')],
  ['GET', '/subjects?q=&type=&domain=&level=', tr('搜索主體')],
  ['GET', '/subjects?state=pending&importance=A,B&owner=none&tag=&sort=-priority&offset=&limit=', tr('按狀態、重要性、負責人、標籤篩選並排序；多值用逗號分隔，前綴 ! 表示排除；page.total 是符合條件的總數')],
  ['GET', '/subjects/similar?name=', tr('新增前查重：同名、名稱相似的主體與別名')],
  ['GET', '/subjects/{id}', tr('主體知識卡（含綁定、斷言、關係、Action）')],
  ['POST', '/subjects', tr('新建主體；別名類型可帶 aliasOf: [規範主體ID]')],
  ['PATCH', '/subjects/{id}', tr('修改定義、負責人等')],
  ['POST', '/objects', tr('登記客體')],
  ['PATCH', '/objects/{id}', tr('修改客體；status=下線 會觸發相關綁定轉 E1、證據降 L1')],
  ['POST', '/subjects/{id}/bindings', tr('綁定客體 {objectId}')],
  ['POST', '/subjects/{id}/assertions', tr('新增斷言 {type, content, structured?, evidence?}')],
  ['PATCH', '/assertions/{id}', tr('修改斷言（內容變化會降級並需重新驗證）')],
  ['POST', '/relations', tr('新增關係 {from, type, to, evidence?}')],
  ['POST', '/batch', tr('批量提交（單次提交，推薦）')],
  ['POST', '/subjects/batch', tr('批量整理已有主體：{ids 或 query, set: {owner, importance, errorCost, …}, addTags, removeTags}；先帶 dryRun: true 看計畫')],
  ['POST', '/items/{id}/evidence', tr('補充證據 L2 → L1')],
  ['POST', '/validate/{id}', tr('用校驗 Action 驗證（通過 → L0，不符 → L1，客體不存在 → 下線）')],
  ['GET', '/action-executions/{id}', tr('RPA 校驗是異步的：POST /validate 返回 202 和 executionId，輪詢這裡到 terminal 為 true；只有 verdict 為 pass 才寫回，「無法判定」不改有效性')],
  ['POST', '/conflicts', tr('登記衝突 {a, b, note}：雙方降為 L1 並通知負責人')],
  ['POST', '/feedback', tr('反饋知識有誤 {targetId, comment}')],
  ['GET', '/gaps', tr('知識缺口（智能體回答「未收錄」的問題），可據此補充知識')],
  ['GET', '/queue', tr('重驗隊列')]
])}

### ${tr('示例：批量提交')}
\`\`\`json
POST ${api}/batch
{
  "message": "冷啟動：庫存域可售庫存",
  "items": [
    {"op": "object.create", "ref": "doc", "data": {"name": "《庫存口徑定義 v3》", "category": "制度", "kind": "口徑定義", "locator": "https://wiki.example/inventory/metrics-v3"}},
    {"op": "object.create", "ref": "field", "data": {"name": "表字段 sku_stock.available_qty", "category": "數字", "kind": "表字段", "locator": "inventory.sku_stock.available_qty"}},
    {"op": "subject.create", "ref": "atp", "data": {"name": "可售庫存", "type": "指標", "domain": "INV", "definition": "當前可被下單佔用的庫存數量，不含已預佔和凍結部分", "owner": "庫存域架構師"}},
    {"op": "binding.create", "data": {"subjectId": "$ref:atp", "objectId": "$ref:doc"}},
    {"op": "binding.create", "data": {"subjectId": "$ref:atp", "objectId": "$ref:field"}},
    {"op": "assertion.create", "data": {"subjectId": "$ref:atp", "type": "定義", "content": "可售庫存 = 實物庫存 − 已預佔 − 凍結 − 安全庫存", "evidence": {"objectIds": ["$ref:doc"]}}},
    {"op": "assertion.create", "data": {"subjectId": "$ref:atp", "type": "約束", "content": "計算結果為負時，對外按 0 展示", "evidence": {"sourceRef": "https://wiki.example/inventory/edge-cases"}}},
    {"op": "subject.create", "data": {"name": "ATP", "type": "別名", "domain": "INV", "aliasOf": ["$ref:atp"]}},
    {"op": "subject.create", "ref": "center", "data": {"name": "庫存中心", "type": "系統", "domain": "INV", "definition": "庫存數據的權威系統"}},
    {"op": "relation.create", "data": {"from": "$ref:center", "type": "擁有", "to": "$ref:atp", "evidence": {"objectIds": ["$ref:field"]}}}
  ]
}
\`\`\`
${tr('支持的 op：{ops}。整批在一個事務中執行：任何一條違反規則，整批回滾並返回出錯的序號。', { ops: list(BATCH_OPS.map(op => `\`${op}\``)) })}

### ${tr('示例：單條斷言')}
\`\`\`bash
curl -X POST ${api}/subjects/S-INV-0012/assertions \\
  -H "Authorization: Bearer $KNOWLEDGE_API_KEY" -H "Content-Type: application/json" \\
  -d '{"type":"規則","content":"預佔 30 分鐘未支付，自動釋放","structured":{"key":"reserve.ttl","value":"30m"},"evidence":{"objectIds":["O-0004"]}}'
\`\`\`
${tr('回應：{example}', { example: '`{"data": {"id": "A-0005", "validity": {"level": "L1", ...}}, "commit": "a1b2c3d", "warnings": []}`' })}

### ${tr('評重要性：統一調整主體的等級')}
${table([tr('等級'), tr('含義')], Object.entries(IMPORTANCE).map(([k, v]) => [k, tr(v)]))}

1. ${tr('重要性 `importance` 是選填的：沒有評過的主體返回 null，不要當成 D。它只用於顯示、篩選和排序，不改變有效性層級、重驗優先級和問答的依據。別名不設重要性。')}
2. ${tr('找要評的主體：`GET {api}/subjects?view=all&importance=none&limit=1000`（`view=all` 不含別名；`page.total` 是總數，超過一頁用 `offset`）；各等級現有幾個看 `GET {api}/subjects/facets?view=all` 的 `groups.importance`。', { api })}
3. ${tr('先和用戶說清楚評級的標準，再對全部主體用同一個標準。不屬於這個知識庫所管領域的評 `Other`，它不參與 A–D 的比較；拿不準的先不評，列給用戶決定。')}
4. ${tr('一次提交，每個主體寫各自的等級：`POST {api}/subjects/batch` 帶 `items`（一次最多 500 個，清除寫 null）。先帶 `"dryRun": true`，把 `updated` 裡每個主體的 `from` → `to` 給用戶看，用戶同意後去掉 `dryRun` 再發一次。要把一批主體改成同一個等級時，用 `ids`（或 `query`）加 `set.importance`。', { api })}
5. ${tr('評錯了可以整批撤銷：`POST {api}/subjects/batch/undo` 帶 `{"commit": "<回應裡的 commit>"}`。', { api })}

\`\`\`json
POST ${api}/subjects/batch
{
  "items": [
    {"id": "S-INV-0012", "importance": "A"},
    {"id": "S-INV-0013", "importance": "B"},
    {"id": "S-TMS-0003", "importance": "Other"}
  ],
  "dryRun": true
}
\`\`\`

### ${tr('授權確認（僅限疊加了確認權限的金鑰）')}
${tr('管理員可以在你的「智能體 + 貢獻者」金鑰上疊加確認權限（不改變類型和角色），按種類分開授予：`assertions:confirm` 斷言、`relations:confirm` 關係、`bindings:confirm` 客體綁定。有了它，你可以在**用戶已審閱並明確同意**之後，代為把對應種類的 L1 或 L2 條目確認為 L0。沒有用戶的明確同意時不要調用，也不要自行判斷晉升；沒有任何確認權限時返回 403。')}

1. ${tr('讀取要確認的條目，記下每條的 `reviewVersion`，把內容原樣交給用戶審閱：斷言用 `GET {api}/assertions?subjectId=&level=L1`（或 `level=L2`），關係用 `GET {api}/relations?subjectId=&level=L1`，客體綁定用 `POST {api}/items/confirmable`（帶 `{"subjectIds": [...]}`，列出附證據的 L1 / L2 條目與 `canConfirm`）；單條用 `GET {api}/items/{id}`。', { api })}
2. ${tr('用戶同意後調用 `POST {api}/items/confirm-batch`（只有斷言時也可以用 `POST {api}/assertions/confirm-batch`；單條用 `POST {api}/items/{id}/confirm`），每條都要附 `version`（即讀到的 reviewVersion）。`note` 寫明用戶如何確認，只寫入審計，不是授權憑據。', { api })}
   ${tr('L0 必須有證據：L2 條目通常沒有，確認時在該條的 `evidence` 中附上用戶審閱所依據的客體（`objectIds`）或來源（`sourceRef`），會先記一條 L2 → L1「補充客體證據」，再晉升 L0。')}
3. ${tr('只能確認你有權限的種類，其他種類仍由負責人確認；有指定負責人的主體只有他們能確認（關係看起點主體）；有效期按規則參數計算（不接受 expiryDays）。同一業務對象或指標已有 L0「擁有」關係時返回 409 `single_owner`；客體已下線的綁定返回 409 `object_offline`。')}
4. ${tr('批量在一個事務裡：任何一條不符，整批不生效。409 `stale_assertion` / `stale_item`：內容在審閱後變了，重新讀取並請用戶再審；`already_confirmed`：已是 L0；`invalid_transition` / `missing_evidence`：層級或證據不滿足；403 `scope_mismatch`：這把金鑰沒有該種類的確認權限。')}
5. ${tr('層級歷史記下你的金鑰 ID、審閱版本、所用權限、說明和時間（method 為 `delegated`），Git 提交的作者是你的金鑰，不會記成負責人。')}
6. ${tr('**續期**：L0 條目快到期時，同樣在用戶明確同意後續期。先調用 `POST {api}/subjects/renew` 並帶 `{"subjectIds": [...], "dryRun": true}`（可加 `kinds`、`withinDays`），把列出的條目、目前與續期後的有效期交給用戶審閱；同意後再調用一次，在 `items` 中逐條附 `version`。只能續期你有權限的種類；不附 items 返回 400 `version_required`。', { api })}

\`\`\`json
POST ${api}/items/confirm-batch
{
  "items": [
    {"id": "A-0101", "version": "<reviewVersion>"},
    {"id": "A-0102", "version": "<reviewVersion>", "evidence": {"sourceRef": "https://wiki.example/inventory/rules-v2"}},
    {"id": "R-0101", "version": "<reviewVersion>"},
    {"id": "B-0101", "version": "<reviewVersion>"}
  ],
  "note": "用戶已在對話中逐條審閱並確認晉升為 L0"
}
\`\`\`
${tr('這個例子要求金鑰同時有 `assertions:confirm`、`relations:confirm`、`bindings:confirm`；缺少任何一項，整批返回 403 `scope_mismatch`。')}

### ${tr('授權註冊 Action（僅限疊加了註冊權限的金鑰）')}
${tr('管理員可以在你的「智能體 + 貢獻者」金鑰上疊加註冊權限 `actions:register`（不改變類型和角色，規則與授權確認相同）。有了它，你可以在**用戶已審閱並明確同意**之後，代為在已登記的管道上註冊 Action（RPA Action 鎖定場景目前的發布版本並確認只讀）、修改 Action、採用場景的新發布版本。沒有用戶的明確同意時不要調用；管道本身的新建、修改、測試和 Action 試運行仍由負責人執行。')}

1. ${tr('讀場景：`GET {api}/pipelines` 找到 RPA 管道；`GET {api}/pipelines/{id}/scenes` 列出已發布的場景；`GET {api}/pipelines/{id}/scenes/{sceneId}?objectKind=數據表` 返回場景契約、可註冊規範檢查（`conformance`）和 Action 草稿（`draft`，已鎖定目前的發布版本和 `contentHash`）。', { api })}
2. ${tr('先帶 `"dryRun": true` 調用 `POST {api}/actions`（修改用 `PUT {api}/actions/{id}`）：做全部檢查（啟用時還向 RPA 核對要鎖定的版本），返回寫入後的 Action（`action`）、修改前的 Action（`before`）和 `reviewVersion`，不寫入。把場景、鎖定的版本、定位格式、入參映射、判定規則、適用的客體種類原樣交給用戶審閱。', { api })}
3. ${tr('用戶同意後用同一個請求體再調用一次，去掉 `dryRun`，附 `version`（即 reviewVersion）。啟用 RPA Action 要帶 `"review": {"readOnly": true}`，表示用戶確認這個場景只讀、沒有下單、審批、修改數據等業務副作用；還沒確認就帶 `"enabled": false` 存為草稿。')}
4. ${tr('場景發布新版本後：`POST {api}/actions/review-plan` 帶 `{"ids": [...]}` 讀審閱計劃（版本差異、映射檢查、每個 Action 的 `reviewVersion`），交給用戶審閱；同意後調用 `POST {api}/actions/review`，帶 `"readOnly": true` 和 `"items": [{"id": "ACT-0007", "version": "<reviewVersion>"}]`（單個用 `POST {api}/actions/{id}/review` 帶 `version`）。', { api })}
5. ${tr('掛到客體（綁定）：`PATCH {api}/objects/{id}` 帶完整的 `actionIds` 列表，貢獻者即可，不需要這項權限；掛上後用 `POST {api}/validate/{id}` 帶 `actionId` 在綁定上發起校驗。', { api })}
6. ${tr('400 `version_required`：沒有附 version；409 `stale_action`：Action 或請求在審閱後變了，重新 dryRun（或重新讀審閱計劃）並請用戶再審；409 `revision_not_published` / `content_hash_mismatch`：要鎖定的不是場景目前的發布版本，或內容雜湊對不上，重新讀取場景；403 `forbidden`：這把金鑰沒有註冊權限。')}
7. ${tr('Action 的 `change` 和這次新記的只讀確認 `review` 記下你的金鑰、`method: delegated`、所用權限和審閱版本；Git 提交說明寫「授權金鑰 名稱（金鑰 ID，actions:register）」，提交作者是你的金鑰，不會記成負責人。')}

${tr('取值 Action（`kind: 取值`）另外宣告調用者入參 `inputs`（每個都要有 `pattern`、`enum` 或來源 `from`）、返回欄位 `result.fields`（只返回宣告的欄位）和能回答的問題 `answers`；SQL 場景用 `rpa.sqlInput` 指出 SQL 入參，`{input.x}` 由知識庫轉成字面量，SQL 必須是單條 SELECT 並帶 LIMIT。把已有的校驗 Action 轉成取值：`POST {api}/actions/convert-plan` 讀計劃，沒有調用者入參的用 `POST {api}/actions/convert` 帶 `readOnly: true` 和每個的 `reviewVersion` 一次轉換，其餘用 `PUT {api}/actions/{id}`（`kind: 取值`）逐個保存。', { api })}

${tr('取值 Action 的場景入參可以是陣列和對象，例如 `"args": [["{input.key}"]]`：整個值只有一個變量時保留型別，沒寫的用場景預設值，`[]` 和 `{}` 照送。場景的 `operationInputs`（場景詳情返回）決定調用什麼，只能寫固定值，或在 `rpa.combinations` 裡逐組列出用戶審閱過的值；不要為了通用而讓調用者自由填。派發前可以用 `POST {api}/actions/{id}/preview` 帶 `inputs` 看代入後的樣子，不會派發運行。', { api })}

${tr('取值 Action 也可以讓調用者直接給整個對象、陣列和長文字（例如分頁游標）：`inputs` 裡寫 `type: object` 或 `array` 加 `schema`，長文字寫 `maxLength` 和 `pattern`；可以省略的寫 `required: false` 和 `default`，可以是 null 的寫 `nullable: true`。`schema` 要列出每個欄位、型別和上限，並寫 `additionalProperties: false`；不支持的約束不能保存，錯誤會列出路徑。場景入參裡整個值寫成 `"{input.query}"`，不能夾在文字裡。游標的 Action 把 `cacheSec` 設為 0。示例和預覽只用合成數據。')}

${tr('會寫入數據的場景（場景目錄標 `writeScene`）不能登記成校驗或取值，改名、批量審閱也不行。它只能登記成寫入 Action（`kind: 寫入`），而且場景要在伺服器的寫入策略裡：`GET {api}/write-policy` 看批准的範圍和你的權限。你可以存草稿（`"enabled": false`）；預檢和發布要另外的 `actions:publish-write`，執行要另外的 `actions:execute-write`。每次執行都要用戶在這次對話裡親口給出並確認表名，再調用 `POST {api}/actions/{id}/execute` 帶 `inputs.tableName` 和一字不差的 `confirmWrite`；不要替用戶填確認，也不要重複提交。狀態是 `unconfirmed`（提交結果不明）時不要換表名重跑，請用戶先核對。返回的任務實例 ID 只表示任務已受理，最終狀態要另外查。', { api })}

\`\`\`json
POST ${api}/actions
{ "name": "DMS 查詢建表語句", "kind": "校驗", "pipelineId": "P-0002", "objectKinds": ["數據表"],
  "rpa": { "sceneId": "tech-dms-sql-show-create-table", "revision": 6, "contentHash": "<contentHash>", "inputs": { "databasePrefix": "{locator.databasePrefix}", "tableName": "{locator.tableName}", "environment": "生產" } },
  "locator": { "pattern": "^(?<databasePrefix>[^.]+)\\\\.(?<tableName>[^.]+)$" }, "check": { "mode": "exists", "expect": [{ "output": "tableName", "equals": "{locator.tableName}" }] },
  "review": { "readOnly": true }, "version": "<reviewVersion>" }
\`\`\`

### ${tr('錯誤')}
${tr('錯誤回應為 {format}。常見 code：{codes}。按 message 修正後重試，不要繞過規則。', { format: '`{"error": {"code": "...", "message": "..."}}`', codes: list(['duplicate_name', 'relation_direction', 'alias_rule', 'unknown_object', 'agent_cannot_promote', 'single_owner'].map(c => `\`${c}\``)) })}
${tr('錯誤訊息按請求語言返回：`?lang=zh-TW|zh-CN|en` 或 `Accept-Language` 標頭。')}
`;

  const consumerApi = `## ${tr('{n}. 消費型 API（獲取知識）', { n: role === 'consumer' ? 2 : 4 })}

${tr('所有請求帶 `Authorization: Bearer <API 金鑰>`（consumer、contributor、owner 角色均可）。')}

${table([tr('方法'), tr('路徑'), tr('用途')], [
  ['POST', '/ask', tr('問答：{question, subjectIds?, inputs?, compose?: auto|llm|template}。返回自然語言答案 + 引用 + 結構化知識卡')],
  ['GET', '/asks/{askId}', tr('讀取值進行中的問答（status 為 fetching 時）')],
  ['GET', '/actions/catalog', tr('你能用的取值 Action：能回答的問題、入參（含可選值和格式）、返回欄位')],
  ['GET', '/resolve?text=', tr('術語解析')],
  ['GET', '/subjects/{id}', tr('結構化知識卡')],
  ['GET', '/subjects/{id}/context', tr('知識卡 + 一跳鄰居主體摘要（供 RAG 使用）')],
  ['GET', '/graph?focus=&depth=', tr('圖譜子圖')],
  ['POST', '/actions/{id}/invoke', tr('調用取值 Action 獲取實時動態值 {inputs}')],
  ['GET', '/action-executions/{id}', tr('讀自己發起的取值執行（invoke 返回 202 時）')],
  ['POST', '/feedback', tr('用戶指出回答有誤時提交反饋 {targetId, comment, question?}')]
])}

${tr('`/ask` 的 `status`：`answered`（已回答，見 citations 中每條依據的層級）、`ambiguous`（別名多義，必須先向用戶確認，再帶 subjectIds 重問）、`need_inputs`（動態值缺少參數）、`uncovered`（知識庫未收錄，已記為知識缺口）。')}
${tr('取值進行中時 `status` 為 `fetching`：先把 `answer` 裡的靜態部分告訴用戶，按 `retryAfterMs` 讀 `GET /asks/{askId}`，直到 `status` 不是 `fetching`。')}

### ${tr('實時取值')}
1. ${tr('什麼時候用：問題問的是「現在」的數據（庫存、單據狀態、進度、有沒有）時。`POST /ask` 會自己選取值 Action；要自己調用時，先查 `GET /actions/catalog` 找能回答這個問題的 Action 和它要的入參。')}
2. ${tr('等待：`/ask` 和 `invoke` 都接受 `wait`（0～60 秒，預設 20）。RPA 取值一般要 30～120 秒；沒等到時 `/ask` 返回 `fetching`，`invoke` 返回 202 和 `statusUrl`。')}
3. ${tr('缺參數：`need_inputs` 時 `needInputs` 按 Action 列出缺的參數和可選值。向用戶確認後帶上 `inputs` 重問；同時用到幾個 Action 時可以按 Action 分：`{"inputs": {"ACT-0031": {"orderNo": "RO2026121800012"}}}`。')}
4. ${tr('引用：`realtime[]` 每項帶 `cite`（例如 `〔ACT-0031·實時·12-20 10:32〕`），回答裡的實時值照抄它，不要寫成 L0 / L1，也不要和知識的層級混在一起。')}
5. ${tr('取值失敗（`error`、502 `action_failed`）或查無資料時照實告訴用戶，不能自己補數字；文檔原文裡的數字只是示意，不是實時值。')}
6. ${tr('權限：`GET /actions/catalog` 列出的就是你現在能調用的全部。403 `forbidden`（沒有權限）、`grant_review_required`（Action 在授權之後變了）、`object_not_granted`（這個客體不在授權內）都要照實說明沒有權限，請用戶找管理員，不要說成查無資料，也不要換參數或換 Action 去試。管理員可以給「智能體 + 消費者」金鑰單獨授權，不用換金鑰。')}
7. ${tr('對象、陣列和長文字：`GET /actions/catalog` 的入參帶 `schema`、`maxLength`、`nullable` 時，按宣告給 JSON 值，不要轉成文字，也不要改順序或去掉重複。分頁游標把上一次結果裡的值一字不差地帶回 `inputs`；第一頁不用給。不要自己編游標，也不要從問題裡拼對象：缺了就問用戶。回答、執行記錄和 `realtime[].inputs` 只留型別、大小和摘要，完整的值要自己保留。')}

### ${tr('智能體使用規約（回答時必須遵守）')}
1. ${tr('解析術語：把問題中的詞通過別名解析為規範主體；遇到多義別名先消歧或向用戶確認。')}
2. ${tr('判斷是否動態值：庫存數量、訂單狀態等動態值調用取值 Action，不使用任何存儲值。')}
3. ${tr('按層級作答：L0 直接作為依據；L1 必須標註未驗證；L2 只用於拓展思路，不作結論；E1 不得作為依據，命中時說明已失效並給出替代者。')}
4. ${tr('引用：在回答中標註所依據的主體 ID、斷言 ID 和層級。')}
5. ${tr('未收錄就說未收錄：知識庫沒有相關知識時回答「知識庫未收錄」，不得用行業通用知識補全。')}
6. ${tr('接收反饋：用戶指出回答有誤時，調用 `POST /feedback`，觸發降級和重驗。')}
`;

  const title = role === 'consumer' ? tr('供應鏈技術知識庫：智能體消費教程') : role === 'tracer' ? tr('供應鏈技術知識庫：代碼追蹤教程（用例）') : tr('供應鏈技術知識庫：智能體知識生產教程');
  const header = `# ${title}

${tr('你正在連接一個**私有供應鏈技術系統**的知識庫（訂單、庫存、倉儲、運輸、計劃補貨等自有系統的規則、口徑、數據與依賴）。這些知識**不同於公開的行業做法**，不要用行業常識推測自有系統的行為。')}

- ${tr('API 根地址：{url}', { url: `\`${api}\`` })}
- ${tr('機器可讀定義：{links}', { links: `\`GET ${api}/schema\`${tr('、')}\`GET ${api}/openapi.json\`` })}
- ${tr('當前規模：{subjects} 個主體、{assertions} 條斷言、{relations} 條關係、{objects} 個客體', h.totals)}
- ${tr('待補充的知識缺口：{n} 個（{link}）', { n: h.uncoveredQueries.openGaps, link: `\`GET ${api}/gaps\`` })}
`;

  const templates = [...store.docTemplates.values()].sort((a, b) => a.id.localeCompare(b.id));
  const tplName = tp => { const label = localizeTemplate(tp).label; return label === tp.name ? tp.name : tr('{value}（{label}）', { value: tp.name, label }); };
  const tplRows = templates.map(tp => [tp.id, tplName(tp), enumCell(tp.purpose), tp.approval === 'owner' ? tr('負責人審閱後發布') : tr('人類貢獻者可直接發布'), tp.reviewEveryDays ? tr('{n} 天', { n: tp.reviewEveryDays }) : '—']);
  const docsRead = `### ${tr('讀文檔')}
- ${tr('`GET {api}/docs?q=` 搜索已發布的文檔（查詢中的別名會先解析為規範主體）；`GET {api}/doc-sections?q=` 段級搜索，不用整篇下載。', { api })}
- ${tr('`GET {api}/docs/{id}/sections` 按章節分段讀取，每段帶錨點、標題路徑、正文和引用寫法。引用文檔時寫 `〔DOC-0001§計算公式·v4〕`，與斷言的引用分開標註。', { api })}
- ${tr('知識卡 `GET {api}/subjects/{id}` 的 `documents` 列出以該主體為依據（relation: binding，帶層級）或提到它（relation: link）的文檔。', { api })}
- ${tr('文檔是原文補充，不改變知識的層級規則：回答時仍以斷言和綁定的層級為準。')}
- ${tr('`POST {api}/ask` 的 `documents` 是相關文檔章節的補充原文（帶 `cite`），與 `citations`（知識引用）分開；`GET {api}/search?q=` 主體和文檔一起搜。', { api })}
- ${tr('`generated` 不為空的文檔是由知識生成的手冊（正文只讀），內容與知識卡相同，不要把它當作知識的證據。')}
`;
  const docsChapter = `## ${tr('5. 文檔')}

${tr('**什麼時候寫斷言、什麼時候寫文檔**：一句話能說清、要單獨驗證、單獨失效的知識寫斷言；需要背景、步驟、上下文的寫文檔（SOP、口徑定義、設計文檔等）。文檔發布後登記為制度類客體，可以作為斷言的證據和主體的依據。')}

### ${tr('模板')}
${table([tr('模板'), tr('名稱'), tr('類別'), tr('發布'), tr('複審')], tplRows)}

### ${tr('流程')}
1. ${tr('`GET {api}/doc-templates` 看有哪些模板；`POST {api}/doc-templates/{id}/render` 取得正文骨架和欄位說明。', { api })}
2. ${tr('`POST {api}/docs` 建立草稿，可以一次帶齊正文；回應帶 `problems`（體檢結果）。', { api })}
3. ${tr('按體檢結果修改：`PUT {api}/docs/{id}/draft`，帶上次回應中的 `etag`；別人改過時返回 409 `draft_conflict`，先讀取再合併。', { api })}
4. ${tr('`POST {api}/docs/{id}/submit` 提交審閱。**默認你不能發布**：智能體金鑰發布返回 403 `agent_cannot_publish`，由具備發布權限的人在後台或用自己的人員金鑰經 API 發布。管理員在你的金鑰上疊加了發布權限 `docs:publish` 時，見下面的「授權發布」。', { api })}
5. ${tr('冷啟動時可以在 `/batch` 中用 `doc.create`、`doc.link` 與客體、主體、斷言一起提交。')}
6. ${tr('從已發布的文檔提取斷言：`POST {api}/docs/{id}/extract-suggestions` 取建議，`POST {api}/docs/{id}/extract` 寫入（證據是文檔客體，`sourceRef` 寫「DOC-0001§計算公式 v4」，最高 L1）。', { api })}
7. ${tr('`POST {api}/docs/ai-draft` 按模板和主體的 L0、L1 知識起草，結果是草稿；`POST {api}/docs/import?name=x.docx` 把 Word、PDF 轉成草稿。', { api })}

\`\`\`json
POST ${api}/docs
{
  "template": "TPL-0004",
  "title": "缺貨率口徑定義",
  "folder": "通用",
  "summary": "缺貨率的計算口徑：可售庫存為 0 的 SKU 佔在售 SKU 的比例。",
  "fields": { "metric": "S-INV-0015", "effectiveFrom": "2026-12-01" },
  "owner": "庫存域架構師",
  "tags": ["口徑"],
  "body": "## 定義\\n\\n[[S-INV-0015]] ……\\n\\n## 計算公式\\n\\n缺貨率 = 可售庫存為 0 的 SKU 數 ÷ 在售 SKU 數\\n\\n## 數據來源\\n\\n- [[O-0002]]\\n"
}
\`\`\`

### ${tr('授權發布（僅限疊加了發布權限的金鑰）')}
${tr('管理員可以在你的「智能體 + 貢獻者」金鑰上疊加發布權限 `docs:publish`（不改變類型和角色，規則與授權確認相同）。有了它，你可以在**用戶已審閱並明確同意**之後代為發布文檔。沒有用戶的明確同意時不要調用，也不要自行判斷發布。')}

1. ${tr('讀取草稿 `GET {api}/docs/{id}?draft=1`，記下 `etag`，把標題、摘要、正文和體檢結果（`problems`）原樣交給用戶審閱；修訂時用 `GET {api}/docs/{id}/impact` 列出以本文檔為依據的知識，請用戶決定哪些降為 L1 重驗（`affect`）。', { api })}
2. ${tr('先帶 `"dryRun": true` 調用 `POST {api}/docs/{id}/publish`：做全部檢查，返回版本號、文件夾、要登記或接管的客體、降級和排入重驗的條數，不寫入。', { api })}
3. ${tr('用戶同意後再調用一次，帶 `etag`（審閱時讀到的草稿版本，必填）和 `note`（版本說明），以及用戶選定的 `major`、`affect`。')}
4. ${tr('任何模板都可以發布，但文檔（或所在文件夾）指定了審閱人時只限名單上的金鑰（403 `forbidden`）；要求四眼審閱的模板不能發布有你參與編寫的版本（403 `four_eyes_required`）。退回、廢止、複審由負責人執行，或需要另一項權限 `docs:manage`（見下）。')}
5. ${tr('400 `etag_required`：沒有附 etag；409 `stale_draft`：草稿在審閱後變了，重新讀取並請用戶再審；422 `lint_failed`：體檢有錯誤，修正後再請用戶審閱。')}
6. ${tr('這一版的發布人記為你的金鑰，`change.method` 為 `delegated`，並記下所用權限和審閱過的 etag；Git 提交說明寫「授權金鑰 名稱（金鑰 ID，docs:publish）」，不會記成負責人。')}

\`\`\`json
POST ${api}/docs/DOC-0001/publish
{ "etag": "<draft etag>", "note": "用戶已在對話中審閱並同意發布：口徑調整", "major": true, "affect": ["A-0001"] }
\`\`\`

### ${tr('整理文檔庫（僅限疊加了整理權限的金鑰）')}
${tr('管理員可以另外疊加 `docs:manage`，和發布分開授予。有了它，你能做負責人在文檔庫裡能做的其他操作；沒有時返回 403，請用戶在後台處理。這些操作會影響別人的文檔，先說明要改什麼，用戶同意後再做。')}

- ${tr('`POST {api}/docs/{id}/reject`（退回，`note` 必填）、`/obsolete`（廢止，`reason` 必填，可帶 `replacedBy`、`migrate`）、`/review`（確認複審）、`/migrate-basis`；`PATCH {api}/docs/{id}` 改 `ownerIds`、`folder`；`POST {api}/docs/bulk` 批量整理。', { api })}
- ${tr('`POST`、`PATCH`、`DELETE {api}/doc-folders`；`PUT {api}/doc-tags/{name}`、`POST {api}/doc-tags/merge`；`POST`、`PUT {api}/doc-templates`；`POST {api}/docs/register`、`{api}/files/register`；附件改名、移動、廢止；`PUT {api}/code/repos/{name}` 登記代碼倉庫。', { api })}
- ${tr('生成手冊會直接發布，要同時有 `docs:publish`。文檔指定了審閱人時仍只限名單；刪除已發布的文檔、改其他規則參數只有管理員可以。')}

### ${tr('附件（CSV）')}
${tr('對照表、導入模板、清單這類表格放成 CSV 附件，在正文用 `[[FILE-0001]]` 引用，不要把大表格貼進正文。這一版只收 CSV；Excel 請先另存為「CSV UTF-8（逗號分隔）」。')}

1. ${tr('上傳：`POST {api}/files?name=調撥單導入模板.csv&docId=DOC-0002`，請求體是 CSV 檔案本身（`Content-Type: text/csv`）。帶 `docId` 表示在這篇文檔裡上傳，發布文檔時一起發布。回應的 `markdown` 是引用寫法，寫進正文後保存草稿。', { api })}
2. ${tr('上限：預設 5 MB、10 萬行、500 列；存為 UTF-8 帶 BOM，GBK 自動轉換。含金鑰或 DDE 公式拒絕上傳（422 `secret_detected`、`unsafe_content`）；像公式的儲存格、列數不一致只提醒（`warnings`）。')}
3. ${tr('同名：同一文件夾同名同內容返回已有的附件（`duplicate: true`）；內容不同返回 409 `duplicate_name` 並帶已有附件的編號和 etag。要更新它就上傳新版本：`POST {api}/files/{id}/versions?base=<etag>&docId=…`。', { api })}
4. ${tr('讀：`GET {api}/files/{id}` 看列名、行數、版本和被哪些文檔引用；`GET {api}/files/{id}/rows?offset=0&limit=200` 按行讀；`GET {api}/files/{id}/download` 下載原檔。讀者只看到已發布的版本。', { api })}
5. ${tr('發布：從未發布的附件、在本文檔上傳的新版本隨文檔一起發布（草稿的 etag 涵蓋它們）。單獨發布 `POST {api}/files/{id}/publish` 等於修改引用它的每一篇已發布文檔，需要能發布每一篇；智能體只能在持有 `docs:publish` 並經用戶同意後代為發布，必須附審閱過的附件 `etag`（409 `stale_attachment` 表示審閱後換了內容）。', { api })}

\`\`\`bash
curl -X POST "${api}/files?name=%E5%80%89%E5%BA%AB%E4%BB%A3%E7%A2%BC.csv&docId=DOC-0002" \\
  -H "Authorization: Bearer $KNOWLEDGE_API_KEY" -H "Content-Type: text/csv" --data-binary @倉庫代碼.csv
\`\`\`

### ${tr('交互圖表（kb-chart）')}
${tr('按日期和三級分類統計次數的 CSV，可以在正文放一段 `kb-chart` 圍欄，頁面顯示成能逐級下鑽的每日佔比圖。和編輯器的「插入交互圖表」是同一種寫法：')}

\`\`\`\`markdown
\`\`\`kb-chart
{
  "schemaVersion": 1,
  "kind": "daily-drilldown",
  "title": "${tr('展館互動記錄')}",
  "source": { "attachment": "FILE-0001" },
  "month": "2032-04",
  "dateColumn": "day",
  "dimensions": [
    { "column": "venue", "label": "${tr('展館')}" },
    { "column": "zone", "label": "${tr('展區')}" },
    { "column": "mode", "label": "${tr('互動方式')}", "values": [{ "code": "01", "label": "${tr('觸屏')}" }] }
  ],
  "measure": { "column": "n", "aggregate": "sum", "unit": "${tr('次')}" },
  "defaultSelection": { "day": "2032-04-01", "path": ["A", "1"] }
}
\`\`\`
\`\`\`\`

- ${tr('先上傳 CSV 取得附件編號，`column` 照抄 CSV 的列名，`code` 和 `path` 照抄儲存格的原文（字串，保留前導零）。`title`、`label`、`values`、`unit`、`defaultSelection` 可以省略；不認識的欄位會被拒絕。圍欄頂格寫，不放在列表或引用段落裡。')}
- ${tr('日期寫 `2032-04-01` 或 `2032/4/1`，數量是非負整數。CSV 裡沒有的日期顯示「無數據」，不要自己補 0；確定某段時間沒有記錄就是 0 時，才寫 `coverage: { "from", "to" }`。')}
- ${tr('寫完先用 `POST {api}/docs/lint`（`phase: "publish"`）檢查：D15 會指出 CSV 的行號或列名，有錯不能發布。發布時記下附件的版本，圖表以後都讀那一版；附件出了新版本，要發布文檔的新修訂才會更新。', { api })}

### ${tr('寫作規範（保存和提交時自動體檢）')}
${table([tr('規則'), tr('要求')], [
  ['D1', tr('標題寫明講的是什麼；同一文件夾不重名')],
  ['D2', tr('發布前需要摘要，不超過 200 字')],
  ['D3', tr('正文用 ##、### 分章節，不用 #；單節不超過 2,000 字（檢索按章節切分）')],
  ['D4', tr('模板的必填欄位、必填章節齊全，欄位格式正確')],
  ['D5', tr('把模板的 `<!-- 提示 -->` 換成內容')],
  ['D6', tr('用 `[[ID]]` 引用的條目必須存在；不引用 E1 知識')],
  ['D7', tr('正文提到的已登記主體要關聯（subjects）；多義別名寫規範名')],
  ['D8', tr('動態值不寫具體數字，寫明以哪個系統為準、怎麼取')],
  ['D9', tr('「最近」「目前」這類詞寫明日期')],
  ['D10', tr('不寫金鑰、權杖、密碼、私鑰：疑似機密的內容拒絕保存')],
  ['D11', tr('至少關聯一個主體或客體')],
  ['D12', tr('管理類文檔要有負責人（owner）')],
  ['D13', tr('引用的附件未發布、有在本文檔上傳的新版本、有像公式的儲存格時給出提醒；引用已廢止的附件給出警告')],
  ['D15', tr('圖表的配置正確，讀的 CSV 列名對得上、日期和數量合法')]
])}

${tr('引用寫法：{refs}。', { refs: '`[[S-INV-0012]]`、`[[A-0001]]`、`[[O-0002]]`、`[[DOC-0003]]`、`[[DOC-0003#計算公式]]`、`[[FILE-0001]]`' })}

${docsRead}`;

  const usecaseTpl = templates.find(tp => tp.kind === 'usecase');
  const ucTplId = usecaseTpl?.id || 'TPL-0008';
  const codeRead = `### ${tr('讀代碼知識（用例）')}
- ${tr('用例從一個入口出發，寫明一件事在系統裡怎麼走：每一步由哪個系統做、經什麼到達、讀寫什麼、執行什麼規則、代碼在哪裡。`GET {api}/usecases?q=` 搜索用例；`GET {api}/usecases/{id}/trace?depth=summary|path|full&format=md` 取用例卡（`depth=summary` 只看概況和可信度，`format=json` 是結構化的）。', { api })}
- ${tr('`GET {api}/code/lookup?locator=` 或 `?q=類名` 反查一段代碼：經過它的用例和步驟、這些步驟執行的規則（帶層級）、綁定它的主體。`GET {api}/resolve?text=` 的 `code` 把問題裡的類名、方法名、字段名對到已登記的客體和主體。', { api })}
- ${tr('知識卡 `GET {api}/subjects/{id}` 的 `usecases` 列出經過這個主體的用例和它在其中的角色（執行、調用方、讀、寫、規則、所屬流程）。', { api })}
- ${tr('用例卡的「場景」寫一件事實際經過的一次次請求：每一條是一次獨立的請求，按順序發生，`steps` 是它走過的步驟，`state` 是請求結束後業務停在哪裡，`done` 表示整件事結束。**兩次請求之間沒有程序在執行**，是在等人或等時間；從同一步分出的分支互斥，不是先後順序。')}
- ${tr('`GET {api}/usecases/{id}/sequence` 取和頁面上同一張時序圖：`format=json`（預設：可選的走法 `ways`、每次請求的調用、寫入和返回）、`mermaid`（可以直接貼進回答）、`svg`；`way` 選走法（可用的列在 `ways`）：寫了場景時是 `s1`、`s2`…，沒寫場景時是 `main` 和各個分支（`2a`），`all` 是全部路徑；`expand=1` 展開子用例。', { api })}
- ${tr('**可信度**：路徑是某一版代碼的閱讀記錄，不是 L0 知識。帶代碼引用的步驟可以作為線索，回答時引用 `〔DOC-0201§主路徑·3·v2〕`；標〈推測〉的步驟只作線索，不作結論；標〈未追蹤〉或寫在「已知未知」裡的，說明知識到此為止，不要用常識補全。規則以卡片「規則與約束」裡斷言的層級為準。')}
- ${tr('代碼才是最終依據：發現代碼和用例不一致時，以代碼為準，並提交 `POST {api}/feedback`，targetId 寫那一步的執行系統主體，comment 寫用例編號和步驟。', { api })}
- ${tr('**包含子用例**：一步可以是「走另一個用例的整條主路徑」，用例卡裡寫成 `kind: include` 的步驟，帶子用例的編號、版本和狀態。`trace` 的 `expand=0`（預設）只給子用例的摘要和讀卡地址，`expand=1` 內聯一層，`expand=all` 展開到底（最多 5 層、200 步）。引用子用例裡的步驟時寫子用例自己的編號 `〔DOC-0302§主路徑·2·v1〕`，不要寫顯示用的 2.2。', { api })}
- ${tr('子用例的狀態「子用例已變更」：父用例是按子用例的舊版審閱的，它對子用例的假設還沒有人確認，回答時要說明；「候選（未發布）」的子用例只作線索；「已廢止」「不存在」「循環」表示知識到此為止。父用例的知識層級不因子用例變化而改變。')}
- ${tr('`GET {api}/subjects/{id}?indirect=1` 和 `GET {api}/code/lookup` 的 `indirect` 列出經子用例間接經過它的用例，帶經過的子用例鏈。', { api })}
`;
  const codeChapter = n => `## ${tr('{n}. 代碼知識：用例', { n })}

${tr('代碼知識從用例開始積纍。用例是模板 {tpl} 的文檔，發布後登記為「用例」制度客體；步驟寫在正文的「主路徑」「分支」裡，**不寫成斷言**。發布時，路徑上可以驗證的事實（系統之間的依賴、寫入的業務對象、規則的代碼證據、新的約束）由發布人勾選後沉澱為 L1 知識，證據是這個用例。', { tpl: `\`${ucTplId}\`` })}

### ${tr('寫法')}
\`\`\`markdown
## ${tr('主路徑')}

1. [[S-ORD-0001]]：${tr('校驗下單請求並生成訂單')}
   - ${tr('代碼')}：\`code://order-center/src/main/java/com/acme/order/api/OrderController.java#OrderController.submit\`
   - ${tr('寫')}：[[S-ORD-0002]]
2. [[S-ORD-0003]]：${tr('按分倉規則選倉')}
   - ${tr('經')}：rpc AllocService.allocate，${tr('從')} [[S-ORD-0001]]
   - ${tr('代碼')}：\`code://alloc-service/src/main/java/com/acme/alloc/AllocServiceImpl.java#AllocServiceImpl.allocate\`
   - ${tr('規則')}：[[S-ORD-0004]]
3. [[S-INV-0001]]：${tr('預佔庫存')}〈${tr('未追蹤')}：${tr('庫存中心倉庫沒有讀權限')}〉
   - ${tr('經')}：http POST /inventory/v1/reservations，${tr('從')} [[S-ORD-0003]]

## ${tr('分支')}

### ${tr('2a 無倉可用（從第 2 步）')}

1. [[S-ORD-0001]]：${tr('訂單轉為缺貨待處理')}〈${tr('推測')}〉

## ${tr('場景')}

### ${tr('無倉可用，補貨後重新分倉')}

1. ${tr('顧客提交訂單')}
   - ${tr('經')}：http POST /orders，${tr('從')} ${tr('顧客')}
   - ${tr('走')}：1、2、2a.1
   - ${tr('返回')}：${tr('訂單編號')}
   - ${tr('狀態')}：${tr('缺貨待處理')}
2. ${tr('補貨後重新分倉')}
   - ${tr('時間')}：${tr('次日')}
   - ${tr('經')}：job retryAllocate，${tr('從')} ${tr('調度服務')}
   - ${tr('走')}：2、3
   - ${tr('返回')}：${tr('預佔成功')}
   - ${tr('狀態')}：${tr('已預佔（完結）')}
\`\`\`

${table([tr('項目'), tr('寫法')], [
  [tr('步驟'), tr('`1. [[系統主體]]：一句話`，一步一件事；執行系統必須是系統類主體，沒登記先按寫入規則查重、建立')],
  [tr('經'), tr('怎麼到達這一步：`http`、`rpc`、`mq`、`job`、`call` 開頭，接著寫接口、方法或主題，最後「從 [[上一個系統]]」；換了系統卻沒寫「經」會提醒（U6）')],
  [tr('代碼'), tr('`code://倉庫/路徑#類名.方法名`（重載時加參數類型）、`job://倉庫/任務名`、`page://應用/頁面#操作`、`mq://主題`。倉庫名用 `GET /code/repos` 登記的名字；**不寫行號、不貼代碼**')],
  [tr('讀、寫'), tr('業務對象、指標主體 `[[S-…]]`，或表字段客體 `[[O-…]]`')],
  [tr('規則、配置'), tr('規則寫規則主體 `[[S-…]]`；已有的斷言在「規則與約束」用 `[[A-…]]` 引用，不重寫；配置寫配置項客體或主體')],
  [tr('標記'), tr('沒追下去的步驟句末標 `〈未追蹤：原因〉`；沒有代碼引用、只憑經驗的標 `〈推測〉`。**寧可標記，不要編**')],
  [tr('分支'), tr('每個分支一個 `###`，標題寫「2a 名稱（從第 2 步）」，下面同樣是有序列表。走完去哪裡能確定時一起寫：「（從第 2 步，結束）」「（從第 2 步，回到第 3 步）」')],
  [tr('場景'), tr('每個場景一個 `###`，下面每一項是一次請求；步驟只列編號，不重寫內容。見下一節')],
  [tr('包含'), tr('`n. [[DOC-…]]：一句話` 表示這一步走另一個用例的整條主路徑（從它的入口到它的結果）。子項只能寫「經」「說明」，代碼、讀寫、規則寫在子用例裡；子用例還沒有發布時標〈未追蹤〉')]
])}

### ${tr('場景：人先看到的就是它')}
${tr('用例頁打開時先畫第一個場景的時序圖。主路徑和分支寫「有哪些步驟」，場景寫「一次次請求實際走了哪幾步」，兩者都要有，讀者才看得出業務停在哪裡、下一次由誰發起。')}

- ${tr('**什麼時候寫**：這件事要兩次以上獨立的請求才走完（人再次操作、定時任務到期、消息回調），或者同一次請求在不同情況下走的步驟不同、讀者會問。一次請求走到底、分支又簡單的用例可以不寫。先寫最常發生的，再寫要解釋的例外，通常一到四個。')}
- ${tr('**怎麼分請求**：等人、等時間、等回調的地方就是上一次請求的結束。不要把提交、確認、到期檢查寫成一次請求裡的連續步驟。同一次請求裡系統之間的調用不是新請求，寫在步驟的「經」裡。')}
- ${tr('**經**：這次請求怎麼進來、誰發起。發起方可以是純文字（顧客、調度服務），是登記過的系統時寫 `[[S-…]]`。')}
- ${tr('**走**：按實際順序列步驟編號，主路徑寫 `3`，分支寫 `3a.1`（一定要寫到第幾步），也就是讀路徑時每一步的 `ref`。同一步可以在不同請求裡重複出現；走了分支就列分支的步驟，不列被它取代的主路徑步驟。')}
- ${tr('**返回**：同步請求（http、rpc、call）寫返回給發起方的內容；mq、job 沒有人在等返回，寫這次處理的結果。')}
- ${tr('**狀態**：請求結束後業務停在哪裡，例如「等待人工複核」。整件事結束的那一次加「（完結）」，JSON 是 `"done": true`；沒結束就不要加。')}
- ${tr('**時間**：和上一次請求的間隔，例如「15 分鐘內」。代碼或配置裡查不到就不寫，不要估計。')}
- ${tr('改了步驟的順序或增刪步驟，場景的編號要一起改：同一次 PUT 帶上 `paths` 和 `scenarios`。抽出為子用例時編號自動改寫，回應的 `scenarioReview` 列出要核對的地方。')}

\`\`\`json
PUT ${api}/usecases/DOC-0201/path
{ "etag": "<etag>", "dryRun": true,
  "scenarios": [
    { "name": "${tr('無倉可用，補貨後重新分倉')}", "note": "${tr('下單時所有倉都沒有貨')}",
      "requests": [
        { "name": "${tr('顧客提交訂單')}", "via": { "type": "http", "through": "POST /orders", "from": "${tr('顧客')}" }, "steps": ["1", "2", "2a.1"], "result": "${tr('訂單編號')}", "state": "${tr('缺貨待處理')}" },
        { "name": "${tr('補貨後重新分倉')}", "time": "${tr('次日')}", "via": { "type": "job", "through": "retryAllocate", "from": "${tr('調度服務')}" }, "steps": ["2", "3"], "result": "${tr('預佔成功')}", "state": "${tr('已預佔')}", "done": true } ] } ] }
\`\`\`

${table([tr('常見錯誤'), tr('改法')], [
  ['`"steps": ["2a"]`', tr('分支要寫到第幾步：`"2a.1"`')],
  ['`"request"`、`"status"`', tr('欄位名是 `requests`、`state`；不認識的欄位會報錯，不會被忽略')],
  ['`"via": "S-ORD-0001"`', tr('寫成 `{"type", "through", "from"}`；`from` 是發起方，不是執行系統')],
  [tr('每次請求都標完結'), tr('只有整件事結束的那一次標；其他寫清楚在等什麼')],
  [tr('場景裡重寫一遍步驟的內容'), tr('只列編號。需要補充時寫這次請求的「說明」')]
])}

### ${tr('包含已有的用例')}
- ${tr('**什麼時候包含**：一段步驟已經有用例寫過（`GET {api}/usecases?q=`、`GET {api}/code/lookup` 找到經過同一段代碼的用例），而且這一步要走它的整條主路徑。包含它，不要把步驟抄過來：子用例修訂後，父用例自動顯示新版本。', { api })}
- ${tr('**什麼時候不包含**：只用到別的用例裡的一兩步，或者走的是它的分支而不是主路徑：照常寫步驟，代碼引用用同一個寫法。包含鏈超過 3 層會提醒，超過 5 層不能發布；不能包含自己，也不能形成循環。')}
- ${tr('JSON 寫法：步驟寫 `{ "usecase": "DOC-0302", "text": "一句話" }`，和 `system` 二選一；可以帶 `via`、`notes`、`mark`。`PUT {api}/usecases/{id}/path` 的回應 `reuse` 給出包含了幾個子用例、展開後覆蓋幾步、代碼引用的重用率；`dryRun` 另給 `nesting`（每個包含步驟的狀態）。', { api })}
- ${tr('一段步驟值得單獨成為子用例時，`POST {api}/usecases/{id}/extract` 帶 `etag`、`path`、`from`、`to`（和可選的 `title`、`result`）：一次提交裡新建子用例的草稿（入口種類「子流程」），本用例改為包含它。', { api })}
- ${tr('子用例重大修訂，或入口、結果變了，包含它的用例標〈子用例已變更〉。讀過子用例的差異、確認本用例的假設仍然成立後，`POST {api}/usecases/{id}/includes/confirm`（人和智能體都可以，管道不行）；不成立就修訂本用例。', { api })}

### ${tr('流程')}
1. ${tr('`GET {api}/code/repos` 看登記了哪些代碼倉庫；`GET {api}/usecases?q=` 確認用例還不存在。', { api })}
2. ${tr('從入口讀代碼，一步一步追。業務名詞先 `GET {api}/resolve?text=` 找到主體；代碼符號先 `GET {api}/code/lookup?q=` 看別的用例是否已經追過，有就用同一個寫法。', { api })}
3. ${tr('一次寫完整個用例：`POST {api}/usecases` 帶 `{title, domain, summary, fields: {actor, entry, trigger, goal, result, process}}`，和 `paths`、`scenarios`、`overview`、`preconditions`、`constraints`、`unknowns`。給了 domain 就放在該領域文件夾下的「用例」。寫法不對時整個不建立，回應逐條列出 `problems[].path`。', { api })}
4. ${tr('`paths` 第一條是主路徑，分支帶 `id`、`name`、`from`，能確定時帶 `then`（`"end"` 或回到的步號）；每步 `{system, text, via: {type, through, from}, code, reads, writes, rules, config, notes, mark, markNote}`。先帶 `"dryRun": true`：返回生成的 Markdown、`problems`、`stats` 和 `preview`（頁面上會有哪些走法、每次請求走哪幾步）。把 `preview.text` 和代碼對一遍，再去掉 dryRun。')}
5. ${tr('之後修改：`PUT {api}/usecases/{id}/path` 帶讀到的 `etag`，**只給要改的部分**，沒給的不動。例如只給 `scenarios`、只給 `title`，或 `fields: {result}` 只改結果；`scenarios: []` 是刪掉整節。不要為了改一處把整篇重寫。也可以用 `PUT {api}/docs/{id}/draft` 寫 Markdown。', { api })}
6. ${tr('409 `stale_draft`：別人在你讀取後改過，`GET {api}/usecases/{id}/path?draft=1` 重新讀取、合併後再寫；400 `invalid_locator`：代碼引用格式不對；400 `invalid_scenarios`：場景的寫法不對，`problems` 一次列全，每條帶 `path`；代碼倉庫沒登記（U3）：請管理員登記，持 `docs:manage` 時可以 `PUT {api}/code/repos/{name}`。', { api })}
7. ${tr('寫完看一眼人會看到什麼：`GET {api}/usecases/{id}/sequence?draft=1`。畫出來的請求數、分支和返回對不上你讀到的代碼，就是寫錯了。', { api })}
8. ${tr('體檢沒有錯誤後 `POST {api}/docs/{id}/submit`。`GET {api}/usecases/{id}/settle` 列出發布時可以沉澱的知識，寫進提交說明給審閱人參考；發布規則與其他文檔相同。', { api })}

\`\`\`json
PUT ${api}/usecases/DOC-0201/path
{ "etag": "<etag>", "dryRun": true,
  "paths": [
    { "steps": [
      { "system": "S-ORD-0001", "text": "${tr('校驗下單請求並生成訂單')}", "code": ["code://order-center/src/main/java/com/acme/order/api/OrderController.java#OrderController.submit"], "writes": ["S-ORD-0002"] },
      { "system": "S-ORD-0003", "text": "${tr('按分倉規則選倉')}", "via": { "type": "rpc", "through": "AllocService.allocate", "from": "S-ORD-0001" }, "rules": ["S-ORD-0004"] } ] },
    { "id": "2a", "name": "${tr('無倉可用')}", "from": 2, "steps": [ { "system": "S-ORD-0001", "text": "${tr('訂單轉為缺貨待處理')}", "mark": "推測" } ] } ],
  "unknowns": ["${tr('缺貨待處理之後由誰跟進，還沒追')}"] }
\`\`\`

### ${tr('體檢（用例另加）')}
${table([tr('規則'), tr('要求')], [
  ['U1', tr('主路徑至少一步；每步有執行系統（系統類主體）或包含的子用例，和一句話')],
  ['U2', tr('分支標題寫「2a 名稱（從第 2 步）」且分出和回到的步驟都存在；子項只能是 經、代碼、讀、寫、規則、配置、說明')],
  ['U3', tr('代碼引用格式正確、不帶行號，倉庫已在 codeRepos 登記')],
  ['U4', tr('每步有代碼引用，或標〈推測〉、〈未追蹤〉；包含步驟的代碼在子用例裡')],
  ['U5', tr('主路徑不超過 15 步，太長就拆成幾個用例，或把一段抽出為子用例')],
  ['U6', tr('換了系統的步驟寫明「經」；回到還在等待返回的上層系統不用寫，進入子用例時看子用例的第一步')],
  ['U7', tr('正文不貼超過 10 行的代碼')],
  ['U8', tr('包含不能形成循環，也不能包含自己')],
  ['U9', tr('包含的必須是存在、沒有廢止的用例；還沒有發布的要標〈未追蹤〉；子用例變了時提醒按新版本審閱')],
  ['U10', tr('包含鏈超過 3 層提醒，超過 5 層不能發布')],
  ['U11', tr('包含步驟的子項只能是「經」「說明」')],
  ['U12', tr('入口種類是「子流程」的用例要被別的用例包含')],
  ['U13', tr('場景的每次請求有名稱、經、走、返回，兩次以上的請求都有狀態；走的步驟存在，場景名不重複。有錯時不能提交')],
  ['U14', tr('修訂後步驟的編號沒變、內容變了，而場景沒跟著改：提醒核對')]
])}

${codeRead}`;

  if (role === 'qa') return qaTutorial(api);
  const body = role === 'consumer' ? [header, concepts, consumerApi, `## ${tr('3. 文檔')}\n\n${docsRead}`, `## ${tr('4. 代碼知識')}\n\n${codeRead}`]
    : role === 'tracer' ? [header, concepts, producerRules, codeChapter(3)]
      : [header, concepts, producerRules, producerApi, consumerApi, docsChapter, codeChapter(6)];
  return body.join('\n');
}

/** 對外問答管理教程（docs/design/public-qa.md §10）：教智能體經 API 管理對外問答服務。 */
function qaTutorial(api) {
  const eps = qaEndpoints();
  return [`# ${tr('供應鏈技術知識庫：對外問答管理教程')}`,
    `- ${tr('API 根地址：{url}', { url: `\`${api}\`` })}
- ${tr('機器可讀定義：{links}', { links: `\`GET ${api}/openapi.json\`` })}`,
    `## ${tr('1. 對外問答是什麼')}

- ${tr('對外問答是給外部非專業人員用的獨立頁面（獨立端口，或掛在 /qa 下）：只用明確開放的內容回答，答案不帶鏈接、知識 ID 和內部系統名稱，也不調用取值 Action。')}
- ${tr('一個服務 = 一個鏈接（slug）+ 開放範圍 + 頁面與回答設定 + 提示詞 + 訪問方式。設定存在知識倉庫的 qa-services/，每次修改是一次提交，提交訊息記下是哪把金鑰改的。')}
- ${tr('權限：qa:read 看服務、記錄、統計，可以試問；qa:manage 新建、修改、上線、暫停、改訪問方式、撤下、記缺口；qa:confirm 批准公開。由管理員在後台「API 金鑰」頁授予；人類負責人自帶 qa:read 和 qa:confirm。')}`,
    `## ${tr('2. 開放範圍和批准公開')}

${table([tr('狀態'), tr('含義')], [
  ['使用中', tr('已批准，會用於回答')],
  ['待確認', tr('新進範圍、被撤下，或服務要求確認後才用：還不會用')],
  ['暫停使用', tr('有對外體檢錯誤（P1 數字客體、P2 知識 ID、內部網址、屏蔽詞）：修好前不用')],
  ['不會用到', tr('在清單裡但用不上：被設為不公開、還沒發布，或沒有能公開的內容；reason 寫明原因')]
])}

1. ${tr('範圍按規則算出：標籤（預設「公開問答」）、文件夾、單獨加入和排除、整類排除的模板、排除的章節、開放的斷言種類、是否用 L1、屏蔽詞。改規則用 PATCH，必須附讀到的 etag。')}
2. ${tr('批准前先讀「對外看到的樣子」：`GET {api}/qa-services/{id}/scope/{itemId}`，把清洗後的內容、不對外的部分和體檢結果給用戶看。', { api })}
3. ${tr('不知道有什麼可以公開時，用 `GET {api}/qa-services/{id}/candidates` 列出現有的文檔和主體，讓用戶挑，再加進 scope 的 include。', { api })}
4. ${tr('用戶明確同意後才批准：`POST {api}/qa-services/{id}/scope/confirm`，每項附讀到的 reviewVersion；先用 dryRun 看每項能不能批准。一批要麼全部成功，要麼都不寫入。', { api })}
5. ${tr('限制：不能批准自己帶進範圍的內容（四眼）；有指定負責人的只限負責人；服務設了「只接受人確認」時智能體金鑰不能批准；有體檢錯誤的修好才能批准；審閱後內容變了返回 409 stale_item，要重新讀、重新給用戶看。')}
6. ${tr('撤下立即生效：`POST {api}/qa-services/{id}/scope/revoke`。撤下只會讓公開的內容變少，qa:manage 和 qa:confirm 都可以做。', { api })}`,
    `## ${tr('3. 常用流程')}

1. ${tr('新建：`POST {api}/qa-services`（name、slug 必填），新服務是草稿。', { api })}
2. ${tr('看範圍：`GET {api}/qa-services/{id}/scope`，處理待確認和體檢錯誤。', { api })}
3. ${tr('頁面文字按語言分開：page 頂層是預設語言，其他語言放在 page.translations。繁簡會自動轉換，英文要單獨填；標題或聯繫方式缺了，外部就選不到這種語言（看 languageStatus）。可以用 `POST {api}/qa-services/{id}/translate` 生成草稿，給用戶看過再保存。', { api })}
4. ${tr('確認模型真的能用：`GET {api}/qa-services/{id}/engine` 的 state 是 failing 或 off 時，答案由規則直接摘錄，不是模型寫的；把 last.error 告訴用戶。', { api })}
5. ${tr('試問：`POST {api}/qa-services/{id}/trial`，每種提供的語言都問幾句，看答案和 internal.composer（這個答案是怎麼來的）。試問不計入統計。', { api })}
6. ${tr('訪問碼：`PUT {api}/qa-services/{id}/access`，新訪問碼只在這次回應裡出現一次，直接交給用戶，不要寫進日誌或知識庫。', { api })}
7. ${tr('上線：`POST {api}/qa-services/{id}/status` 帶 `{"status":"上線","dryRun":true}` 先看上線前檢查，再去掉 dryRun。', { api })}
8. ${tr('之後定期看 `GET {api}/qa-services/{id}/stats` 和 `/records`：答不了的問題可以記為知識缺口，答錯的轉為使用反饋（`POST {api}/feedback`）。', { api })}`,
    `## ${tr('4. 端點一覽')}

${table([tr('方法'), tr('路徑'), tr('權限'), tr('說明')], eps.map(e => [e.method, `\`${e.path}\``, e.scopes.length ? e.scopes.join(' / ') : e.role, e.summary.replace(/\|/g, '\\|')]))}`,
    `## ${tr('5. 注意')}

- ${tr('不要替用戶批准公開：對外的內容任何人都看得到，必須讓用戶看過「對外看到的樣子」並明確同意。')}
- ${tr('修改設定時只傳要改的欄位並附 etag；返回 409 stale_service 時重新讀取，確認別人的修改後再改。')}
- ${tr('對話記錄已遮罩手機號、郵箱、身份證號，也不存 IP；仍然不要把記錄內容傳到別處。')}
`].join('\n\n');
}

const BATCH_OPS = ['subject.create', 'subject.update', 'object.create', 'object.update', 'binding.create', 'assertion.create', 'assertion.update', 'relation.create', 'evidence.add', 'conflict.create', 'feedback.create', 'doc.create', 'doc.link'];

/** 機器可讀的類型定義。結構與枚舉值不隨語言變化；desc、example、direction 等說明文字按請求語言返回，label 是枚舉值的譯名。 */
export function buildSchema(store) {
  const map = (obj, fn) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v, k)]));
  return {
    locale: currentLocale(),
    note: tr('枚舉值（各類型的鍵、kinds、from/to）是 API 的值，任何語言下都原樣使用；label 只用於顯示。'),
    subjectTypes: map(SUBJECT_TYPES, (v, k) => ({ ...v, label: tr(k), desc: tr(v.desc), example: tr(v.example) })),
    importance: map(IMPORTANCE, v => tr(v)),
    objectCategories: map(OBJECT_CATEGORIES, (v, k) => ({ ...v, label: tr(k), desc: tr(v.desc), kindLabels: Object.fromEntries(v.kinds.map(x => [x, tr(x)])) })),
    assertionTypes: map(ASSERTION_TYPES, v => tr(v)),
    relationTypes: map(RELATION_TYPES, (v, k) => ({ ...v, label: tr(`rel|${k}`), direction: tr(v.direction), example: tr(v.example) })),
    levels: map(LEVEL_INFO, v => ({ name: tr(v.name), condition: tr(v.condition), usage: tr(v.usage) })),
    actionKinds: map(ACTION_KINDS, v => tr(v)),
    domains: store.config.domains.map(d => ({ ...d, label: tr(d.name) })),
    expiryDays: store.config.expiryDays,
    writeCaps: {
      humanOrAgentWithEvidence: 'L1',
      humanOrAgentWithoutEvidence: 'L2',
      directL0: tr('禁止；只能 Action 校驗或負責人確認'),
      registeredPipeline: tr('按管道校驗結果直接定級'),
      e1Submission: tr('允許，必須提供 invalidReason')
    },
    batchOps: BATCH_OPS,
    docs: {
      statuses: DOC_STATUS.map(v => ({ value: v, label: tr(v) })),
      revisions: DOC_REVISION.map(v => ({ value: v, label: tr(v) })),
      purposes: map(DOC_PURPOSE, (v, k) => ({ label: tr(k), desc: tr(v) })),
      fieldTypes: DOC_FIELD_TYPES,
      templates: [...store.docTemplates.values()].sort((a, b) => a.id.localeCompare(b.id)).map(tp => { const v = localizeTemplate(tp); return { id: tp.id, name: tp.name, label: v.label, purpose: tp.purpose, approval: tp.approval, reviewEveryDays: tp.reviewEveryDays, immutable: !!tp.immutable, objectKind: tp.objectKind }; }),
      refSyntax: '[[S-INV-0012]] [[A-0001]] [[O-0002]] [[DOC-0003]] [[DOC-0003#anchor]] [[FILE-0001]]',
      files: { types: FILE_TYPES, statuses: FILE_STATUS.map(v => ({ value: v, label: tr(v) })), maxMb: csvLimitBytes(process.env) / 1024 / 1024, maxRows: CSV_MAX_ROWS, maxColumns: CSV_MAX_COLUMNS, encoding: 'utf-8-bom', upload: 'POST /files?name=<name>.csv&docId=<DOC-…> (body: text/csv)' },
      citation: '〔DOC-0001§heading·v4〕'
    }
  };
}
