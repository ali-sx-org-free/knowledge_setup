# 經 API 註冊和綁定 Action：授權註冊（`actions:register`）

狀態：已實作。本文中的金鑰、編號和請求內容都是虛構示例。

## 1. 結論

動力層的 Action 原本只有負責人能註冊和修改（[RPA 接入設計 §10](../design/rpa-integration.md)）。現在管理員可以在「智能體 + 貢獻者」金鑰上疊加附加權限 **`actions:register`**，這把智能體金鑰就可以在用戶審閱並明確同意之後，經 API 代為：

- **註冊 Action**：在已登記的管道上新建 Action（綁到管道）；RPA Action 鎖定場景目前的發布版本，並記下「確認只讀」；
- **修改 Action**：改名稱、說明、客體種類、定位格式、入參映射、判定規則、啟用狀態，或換到另一條管道；
- **採用場景的新發布版本**：場景發布新版本後，把 Action 鎖到新版本（單個或按場景批量）。

規則和[授權確認 L0](assertion-confirm.md)、[授權發布](doc-publish.md) 相同：單獨授予、隨時收回；必須附審閱過的版本（`reviewVersion`），內容變了就拒絕；審計記為這把金鑰。

沒有 `actions:register` 的智能體金鑰、人員貢獻者金鑰和所有管道金鑰仍然不能註冊（403）。確認權限、發布權限不包含註冊。

不新增金鑰類型或角色。以下仍只限負責人：

- **管道本身**：新建、修改、測試連接（管道帶著 RPA 的地址和憑證引用，決定知識庫能訪問什麼）；
- **試運行**（`POST /actions/{id}/trial`）：會真實派發 RPA 運行；
- **內置 Action**（文檔庫的「文檔已發布」）：任何人都不能手動修改。

**會寫入數據的場景**不能用這項權限登記成校驗或取值（409 `write_scene`），只能登記成寫入 Action；發布和執行各要另外的權限，見[受控寫入](action-write.md)。

**綁定到客體**（把 Action 掛到客體的「可用 Action」）本來就只要貢獻者：`PATCH /api/v1/objects/{id}` 帶完整的 `actionIds` 列表，不需要這項權限。

## 2. 誰能做什麼

| 金鑰 | 讀場景目錄、契約、版本狀態、審閱計劃、預覽 | 註冊、修改、採用新版本 | 管道、試運行 | 掛到客體 |
| --- | --- | --- | --- | --- |
| 管理員、人 · 負責人 | ✓ | ✓，可不附版本；附了就核對 | ✓ | ✓ |
| 智能體 · 貢獻者 + `actions:register` | ✓ | ✓，**必須附 `reviewVersion`**；啟用時向 RPA 核對版本和內容雜湊、檢查映射 | 403 `forbidden` | ✓ |
| 其他智能體（沒有 `actions:register`，或只有確認、發布權限）、人 · 貢獻者 | 403 `forbidden` | 403 `forbidden` | 403 `forbidden` | ✓ |
| 管道金鑰 | 403 `forbidden` | 403 `forbidden` | 403 `forbidden` | ✓ |
| 消費者 | 403 `forbidden` | 403 `forbidden` | 403 `forbidden` | 403 `forbidden` |

403 的訊息寫明「此操作需要 owner 權限，或金鑰權限 actions:register（註冊和綁定 Action）」。

### 2.1 授權註冊的規則

| | 負責人 | 授權註冊 |
| --- | --- | --- |
| 審閱版本 `version` | 可不附；附了就核對 | **必須附**，不附返回 400 `version_required`；Action 或請求在審閱後變了返回 409 `stale_action` |
| 鎖定的場景版本 | 照填的版本和內容雜湊 | 啟用（確認只讀）時向 RPA 核對：必須是場景目前的發布版本（409 `revision_not_published`），內容雜湊一致（409 `content_hash_mismatch`），已歸檔、未發布 409 |
| 入參映射與判定規則 | 不檢查 | 啟用時按鎖定版本的契約檢查（與審閱計劃相同）：場景沒有的入參、沒有映射又沒有預設值的入參、守衛用到的出參不存在，返回 422 `review_blocked` 和 `problems` |
| 只讀確認 `review` | `by` 是負責人 | `by` 是金鑰 ID，另記 `method: delegated`、`scope`、`reviewedVersion` |
| 修改記錄 `change` | `by` | `by`，另記 `method: delegated`、`scope`、`reviewedVersion` |

- 只能疊加在 `kind: agent`、`role: contributor` 的金鑰上；其他組合返回 400 `invalid_scope`。可以和確認權限、發布權限任意組合，互不包含。
- 授予、收回立即生效，不需要重啟。
- 存為草稿（`"enabled": false`、`"review": {"readOnly": false}`），或沿用已確認的版本（只改名稱、說明等，場景、版本、內容雜湊都沒變）時，不向 RPA 核對，也不重記只讀確認；但同樣要附審閱版本。
- 管道和 Action 沒有「指定負責人」欄位，所以沒有名單限制：持有這項權限的金鑰可以在任何已登記的管道上註冊。要限制範圍，就只把權限授給需要的金鑰，並在 RPA 側限制這個管道的 API 用戶端能看到的領域。
- **說明只是審計資料，系統也無法驗證「用戶真的審閱過」。** 系統只根據金鑰的權限和審閱版本判斷。授予這個權限，就是管理員決定信任這把金鑰轉達的用戶同意。

## 3. 授予權限

**後台**：用管理員密碼登入 › **接入 › API 金鑰**。發放新金鑰時選「智能體」「貢獻者」，勾選「附加權限：允許註冊和綁定 Action」裡的 **註冊和綁定 Action（actions:register）**；已有的「智能體 + 貢獻者」金鑰在操作欄點 **Action 權限**，勾選或取消後保存（其他附加權限不受影響）。列表的「附加權限」欄顯示目前的權限和授予時間。

**命令列**（管理員介面只接受管理員密碼登入的會話）：

```bash
BASE=http://localhost:8080
curl -s -c /tmp/kb.cookie -H 'Content-Type: application/json' \
  -d '{"password":"<管理員密碼>"}' "$BASE/admin/api/login" >/dev/null
# 發放新金鑰
curl -s -b /tmp/kb.cookie -H 'Content-Type: application/json' \
  -d '{"name":"註冊助手","kind":"agent","role":"contributor","scopes":["actions:register"]}' "$BASE/admin/api/keys"
# 已有的金鑰：PATCH 完整的附加權限列表（要保留的其他權限一起寫上；空列表即全部收回）
curl -s -b /tmp/kb.cookie -X PATCH -H 'Content-Type: application/json' \
  -d '{"scopes":["assertions:confirm","actions:register"]}' "$BASE/admin/api/keys/agent-3c9d7a21"
```

## 4. 註冊流程

以下用 `$KEY` 代表疊加了 `actions:register` 的智能體金鑰。負責人用自己的人員金鑰調用時請求相同，只是可以不附 `version`。

**1. 讀場景，生成草稿**

```bash
curl -s "$BASE/api/v1/pipelines" -H "Authorization: Bearer $KEY"                              # 找到 RPA 管道
curl -s "$BASE/api/v1/pipelines/P-0002/scenes" -H "Authorization: Bearer $KEY"                 # 已發布、未歸檔的場景
curl -s "$BASE/api/v1/pipelines/P-0002/scenes/tech-dms-list-databases?objectKind=數據庫" -H "Authorization: Bearer $KEY"
```

場景詳情返回 `contract`（入參、出參、登入角色、期限）、`conformance`（可註冊規範檢查）和 `draft`：已鎖定目前的發布版本和 `contentHash`，入參按名稱對應到定位分組或預設值，回顯入參的出參生成「等於」守衛。加 `kind=取值` 返回取值草稿；`operationInputs` 是這個場景裡決定調用什麼、只能寫死的入參（[結構化場景入參](structured-inputs.md)）。草稿的 `review.readOnly` 是 `false`，要用戶確認只讀後才改成 `true`。

**2. dryRun：先檢查，交給用戶審閱**

```bash
curl -s -X POST "$BASE/api/v1/actions" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d '{
  "dryRun": true,
  "name": "列出數據庫", "kind": "校驗", "pipelineId": "P-0002", "objectKinds": ["數據庫"],
  "rpa": { "sceneId": "tech-dms-list-databases", "revision": 2, "contentHash": "<contentHash>", "loginRole": "dev4dms",
           "inputs": { "databasePrefix": "{locator.databasePrefix}", "environment": "生产" } },
  "locator": { "pattern": "^(?<databasePrefix>[^.\\s]+)$", "example": "adb_wdk_scm_dpartner" },
  "check": { "mode": "exists", "expect": [{ "output": "databaseName", "equals": "{locator.databasePrefix}" }, { "output": "environment", "equals": "生产" }] },
  "evidence": { "keep": ["databaseName", "environment"] },
  "review": { "readOnly": true }
}'
```

```json
{
  "data": {
    "dryRun": true, "id": "ACT-0028", "created": true,
    "action": { "id": "ACT-0028", "name": "列出數據庫", "pipelineId": "P-0002", "rpa": { "revision": 2, "…": "…" },
                "review": { "readOnly": true, "by": "agent-3c9d7a21", "method": "delegated", "scope": "actions:register", "reviewedVersion": "f1d7…" },
                "enabled": true, "change": { "by": { "kind": "agent", "id": "agent-3c9d7a21", "name": "註冊助手" }, "method": "delegated", "scope": "actions:register", "reviewedVersion": "f1d7…" } },
    "before": null,
    "reviewVersion": "f1d7…",
    "method": "delegated", "scope": "actions:register"
  },
  "warnings": []
}
```

dryRun 和真正寫入走同一段檢查（權限、欄位校驗、RPA 版本核對、映射檢查），所以 dryRun 被拒時真正寫入也會一樣被拒。`id` 是預計的 ID（這期間有別人註冊時會往後順延，不影響審閱版本）；修改時 `before` 是修改前的 Action。把場景、鎖定的版本、定位格式、入參映射、判定規則、適用的客體種類和「確認只讀」的含義原樣交給用戶審閱：確認只讀表示這個場景只查詢，沒有下單、審批、修改數據等業務副作用。

`reviewVersion` 是「修改前的 Action（新建時為空）+ 寫入後生效的設定」的 SHA-256，不含時間和審計欄位。用戶審閱之後，只要 Action 被別人改過，或請求體和 dryRun 時不同，版本就對不上。

**3. 寫入**

用戶同意後，去掉 `dryRun`、附上 `version` 再送一次（請求體其他部分和 dryRun 時相同）：

```bash
curl -s -X POST "$BASE/api/v1/actions" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{ "version": "<reviewVersion>", "name": "列出數據庫", "kind": "校驗", "pipelineId": "P-0002", "…": "…" }'
```

返回 201 和 `commit`，`data` 是寫入後的 Action。修改用 `PUT /api/v1/actions/{id}`，流程相同。

**4. 掛到客體，發起校驗**

```bash
curl -s -X PATCH "$BASE/api/v1/objects/O-0007" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"actionIds":["ACT-0028"]}'
curl -s -X POST "$BASE/api/v1/actions/ACT-0028/preview" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"objectId":"O-0007"}'
curl -s -X POST "$BASE/api/v1/validate/B-0012" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"actionId":"ACT-0028"}'
```

`actionIds` 是完整列表（會覆蓋原有的）。預覽返回拆出的定位分組、提交給 RPA 的入參和守衛期望值，不派發運行。校驗返回 202，進度見 `statusUrl`。

## 5. 採用場景的新發布版本

**1. 讀審閱計劃**

```bash
curl -s -X POST "$BASE/api/v1/actions/review-plan" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"ids":["ACT-0011","ACT-0012"]}'
```

按場景分組，每組有要採用的版本 `to`、從每個舊版本到它的契約差異 `changes`，每個 Action 有映射檢查 `problems`、`blocked` 和 **`reviewVersion`**（Action 目前的內容 + 要採用的版本號和內容雜湊）。把版本變化和檢查結果交給用戶審閱。`blocked: true` 的要先改好映射（`PUT /actions/{id}`，同樣 dryRun → 附 version），不能直接採用。

**2. 採用**

```bash
curl -s -X POST "$BASE/api/v1/actions/review" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"readOnly":true,"items":[{"id":"ACT-0011","version":"<reviewVersion>"},{"id":"ACT-0012","version":"<reviewVersion>"}]}'
# 單個：
curl -s -X POST "$BASE/api/v1/actions/ACT-0011/review" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"readOnly":true,"version":"<reviewVersion>"}'
```

`readOnly: true` 是用戶的只讀確認。授權金鑰必須用 `items` 逐個附版本（只給 `ids` 返回 400 `version_required`）；任何一個 Action 被改過、或場景在審閱後又發布了新版本，整批返回 409 `stale_action`（`error.current` 有 `id`、新的 `reviewVersion` 和 `to`），不會部分採用。已是最新、映射對不上的照常列在 `skipped`，和負責人相同。

## 6. 審計

授權註冊留下三處記錄，都不含金鑰原文（服務端只存 SHA-256）：

- **Action 的 `change`**：`by` 是智能體金鑰 `{ kind: agent, id, name }`，`method: delegated`、`scope: actions:register`、`reviewedVersion`（用戶審閱的版本）。負責人寫入時 `change` 只有 `by`。
- **Action 的 `review`**（這次新記的只讀確認）：`by` 是金鑰 ID，另記 `method`、`scope`、`reviewedVersion`。沿用上次確認的版本時保留原來的確認人。
- **Git 提交**：作者是金鑰名稱，郵箱 `<金鑰 ID>@agent.knowledge`；說明帶「授權金鑰 名稱（金鑰 ID，actions:register）」，例如 `[動力層] Action ACT-0028 列出數據庫（校驗）（授權金鑰 註冊助手（agent-3c9d7a21，actions:register））`、`[動力層] 審閱 2 個 Action：tech-dms-sql-query → v6（2）（授權金鑰 註冊助手（agent-3c9d7a21，actions:register））`。

後台 **動力層 › Action** 的詳情裡，「只讀確認」和「最近修改」後面標「授權註冊（actions:register）」。

## 7. 錯誤碼

| HTTP | `code` | 原因 |
| --- | --- | --- |
| 401 | `unauthorized` | 沒有帶金鑰，或金鑰無效、已停用 |
| 400 | `version_required` | 授權註冊、修改沒有附 `version`；授權採用沒有逐個附版本 |
| 400 | `review_required` | 啟用 RPA Action 沒有 `review.readOnly: true`；採用沒有 `readOnly: true` |
| 400 | `builtin` | 內置管道或 Action 不能手動新增或修改 |
| 403 | `forbidden` | 金鑰沒有 `actions:register`（也不是負責人）；或調用管道、試運行 |
| 404 | `not_found` | Action、管道或場景不存在 |
| 409 | `stale_action` | Action 或請求在審閱後變了，`error.current.reviewVersion` 是目前的版本：重新 dryRun（或重新讀審閱計劃）並請用戶再審 |
| 409 | `revision_not_published` | 要鎖定的不是場景目前的發布版本，`error.current.revision` 是目前的發布版本 |
| 409 | `content_hash_mismatch` | 內容雜湊和 RPA 上這個版本的不同 |
| 409 | `archived` / `not_published` | 場景已歸檔，或沒有發布的版本 |
| 422 | `review_blocked` | 入參映射或判定規則和鎖定版本的契約對不上，見 `error.problems` |
| 502 | `rpa_*` | 讀不到 RPA（啟用時要向 RPA 核對，RPA 不可達時不寫入） |

## 8. 變更記錄

- 第一版：新增附加權限 `actions:register`（授權註冊）；`POST /actions`、`PUT /actions/{id}` 支持 `dryRun` 和 `version`；審閱計劃返回每個 Action 的 `reviewVersion`，`POST /actions/review` 接受 `items`；Action 的 `change`、`review.method` 等審計欄位；後台金鑰頁的「Action 權限」、Action 詳情的「授權註冊」標記。場景目錄、場景詳情、版本狀態、審閱計劃、預覽從「只限負責人」改為「負責人或 `actions:register`」。
- 結構化場景入參：取值 Action 的 `rpa.inputs` 接受陣列和對象，`rpa.combinations` 限定允許的組合；`dryRun` 多返回 `newReview`；預覽可以附還沒保存的 `action`。見 [structured-inputs.md](structured-inputs.md)。
- 原生入參：RPA 取值 Action 的調用者入參可以是對象、陣列（`schema`）、長文字（`maxLength`）和 null（`nullable`）；預覽多返回 `masked`。見 [input-contracts.md](input-contracts.md)。
