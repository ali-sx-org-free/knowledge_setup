# 受控寫入：建臨時表的 Action（`kind: 寫入`）

狀態：已實作，只用模擬 RPA 在本地驗證過，沒有連接真實服務。本文中的專案、表名、金鑰和編號都是虛構示例，**不能當作生產的預設值**。

## 1. 結論

RPA 上有些場景不是查詢，而是會寫入數據，例如「用一條查詢建一張新的臨時表」。以前動力層只有「校驗」和「取值」，兩者都假設場景只讀，靠登記的人勾選「確認只讀」。實測發現這個假設擋不住寫入場景：

| 問題（在 v0.21.1 上用本地模擬 RPA 重現） | 現在 |
| --- | --- |
| 只有 `actions:register` 的智能體金鑰，可以把建表場景登記成只讀的取值 Action | 409 `write_scene`；按場景 ID、內容雜湊和契約辨認，改名或重新發布也一樣 |
| 消費者金鑰問一句話，問答就自動調用它，真的建了表 | 校驗、取值、問答、批量審閱、試取值都不能碰寫入場景 |
| RPA 的回應丟失時，執行服務會自動重送一次提交 | 寫入只派發一次；結果不明就停下來等人核對 |
| 停用負責人的金鑰之後，已登入的後台會話還能用 | 每次請求都按金鑰目前的狀態重新算權限 |

寫入改走另一種 Action（`kind: 寫入`）和另一條執行流程，只讀的流程不變。一次寫入要同時滿足四件事：

1. 場景在**伺服器的寫入策略**裡（§3），策略由運維放置，沒有接口能改；
2. 定義由有**寫入發布權限**的人預檢並發布（§5）；
3. 執行的人有**寫入執行權限**，並符合這個 Action 的角色限制（§2）；
4. 這次執行重新輸入了目標表名（§6）。

## 2. 權限

三項權限互不包含，由管理員在 **接入 › API 金鑰** 分開授予、分開收回（**Action 權限** 管註冊，**寫入權限** 管發布和執行）。

| 操作 | 需要 |
| --- | --- |
| 存草稿、改草稿（`enabled: false`） | `actions:register`（負責人自帶） |
| 發布預檢（`dryRun` + `enabled: true`）、正式發布 | 註冊權 + `actions:publish-write` |
| 執行已發布的寫入 | `actions:execute-write` + 這個 Action 的 `permission`（`contributor` 或 `owner`） |
| 試跑草稿 | `actions:execute-write` + `actions:publish-write` + 這個 Action 的 `permission` |
| 核對「提交結果不明」的執行 | 同執行；試跑的記錄同試跑 |

- 新的兩項可以疊加在「智能體 + 貢獻者」或「人 + 負責人」金鑰上。**已有的金鑰不會自動得到它們**，負責人也要另外授予；管理員都有。
- `PATCH /admin/api/keys/{id}` 帶 `{"grant": [...], "revoke": [...]}` 只加減列出的權限，其他保留。原來傳完整 `scopes` 列表的寫法仍然可用。
- 收回權限或停用金鑰後，已受理、還沒派發的執行在派發前會重新核對，不通過就不派發（`write_unauthorized`）。
- **試跑也要發布權。** 草稿沒有人審核過，試跑卻真的會建表。如果只要「註冊 + 執行」，同一把金鑰就能自己寫定義、自己跑，發布審核就沒有作用了。

## 3. 寫入策略

環境變數（[.env.example](../../.env.example)）：

| 變數 | 說明 |
| --- | --- |
| `KNOWLEDGE_WRITE_POLICY_FILE` | 策略檔路徑（YAML 或 JSON）。不設就不接受任何寫入 |
| `KNOWLEDGE_WRITE_POLICY_SHA256` | 可選。策略檔內容的 SHA-256；設了而檔案對不上時，寫入一律拒絕 |

策略檔要放在知識倉庫和資料目錄之外，服務帳號只給讀權限。它不進 Git，也沒有接口能改：能推送知識倉庫的人、能調用 API 的人都改不了它。改了檔案不用重啟；策略有變，受影響的 Action 要重新預檢並發布。

示例（虛構值）：

```yaml
version: 1
# 已知會寫入、但沒有批准的場景：不能登記成任何 Action
writeScenes: [demo-drop-table]
policies:
  - id: demo-temp-table
    name: 示例：建臨時結果表
    pipelineId: P-0009
    sceneId: demo-create-temp-table
    revision: 3                     # 批准的場景版本
    contentHash: 9f2c…              # 批准的內容雜湊
    inputs:                         # 場景入參的映射；四個變量都必須用到
      projectName: "{write.project}"
      targetTable: "{write.tableName}"
      lifecycle: "{write.lifecycleDays}"
      query: "{write.sql}"
    outputs:                        # 用哪些出參核對寫到了哪裡
      project: projectName
      tableName: targetTable
      lifecycleDays: lifecycle
      instanceId: instanceId
      accepted: { output: accepted, equals: true }
    target:
      project: demo_project
      tablePattern: "^demo_result_[0-9]{3}$"   # 必須以 ^ 開頭、$ 結尾，前面至少 4 個固定字元
      lifecycleDays: 7
    query:
      sources:
        - { table: demo_source, partition: ds, partitionPattern: "^20[0-9]{6}$" }
      maxLength: 2000
      maxRows: 1000
      # functions: [count, sum]     # 不寫就用內置的純計算函數清單
      # callerSql: true             # 由調用者在執行時提交查詢；預設查詢寫在 Action 裡、隨發布一起審核
      # sha256: [...]               # 只允許這些查詢（按最後執行的 SQL 計算）
      # sqlPattern: "SELECT [a-z_, ]+ FROM .+ LIMIT [0-9]+"   # v0.24.1 起：整條 SQL 還要符合這個正則
    timeoutSec: 600
    # followUp: { actionId: ACT-0042, input: instanceId }   # 查最終狀態用的取值 Action
```

`sqlPattern` 是在 §4 的檢查之外再加一道，不能放寬任何一項。寫不寫 `^`、`$` 都按整條 SQL 比對，大小寫、空格也要一致；查詢寫在 Action 裡時，按代入參數之後的 SQL 比對。

有任何一處不認識、缺少或格式不對，整份策略都不用，寫入一律拒絕（409 `write_policy_unavailable`）。服務啟動時就會讀一次，有錯會在日誌記「寫入策略不能用」。

只讀 Action 受不受影響，看還認不認得出寫入場景（`GET /write-policy` 的 `blind`）：

- `false`：每一條的場景 ID、內容雜湊、入參名和出參名都讀得出來，例如只是 `query` 裡多了一個不認識的欄位。這些場景照樣不能登記成只讀，其他場景可以照常確認只讀。
- `true`：檔案讀不到、摘要對不上、不是合法的 YAML，或有一條認不全。這時分不清哪些場景會寫入，新的只讀確認和取值授權都暫停。

已登記的只讀 Action 兩種情況都照常執行。

**請把 RPA 上所有會寫入的場景都列進來**：獲批准的寫在 `policies`，其餘寫在 `writeScenes`。沒有列出、契約又不像已知寫入場景的，知識庫無從得知它會寫入，仍然靠審閱的人判斷。

`GET /api/v1/write-policy` 返回策略摘要和調用者能不能發布、執行。登記時帶 `policy`、`writePolicy`，或在 `write` 裡放 `sql` 以外的內容，會被拒絕（400 `write_policy_not_accepted`）；入參映射和策略不同也會被拒絕（409 `write_mapping_changed`）。執行時只接受 `inputs` 和 `confirmWrite`。

## 4. 查詢檢查

白名單寫法，認不出的一律拒絕（400 `write_sql_rejected`，`error.message` 逐條說明）：

```sql
SELECT 欄位或批准的函數 FROM 一張批准的來源表 WHERE 分區 = 常量 [AND …] [GROUP BY …] [HAVING …] [ORDER BY …] LIMIT n
```

- 只有一條 `SELECT`；不接受子查詢、`JOIN`、`WITH`、`UNION`、別名表、視窗函數、任何 DDL 和 DML；
- 不接受註解、分號、反引號、雙引號、反斜線、看不見的字元；
- `WHERE` 最外層要有而且只有一個「分區 = 常量」，值符合 `partitionPattern`，最外層不能用 `OR`；
- `LIMIT` 必填，不超過 `maxRows`；全文不超過 `maxLength`；函數要在清單內。

參數寫成 `{input.x}`，由知識庫轉成字面量。發布前檢查模板，執行前用代入後的 SQL 再完整檢查一次。這一版不支持多表關聯，需要時請先在數據平台做成一張來源表。

## 5. 登記、預檢與發布

1. **存草稿**：`POST /api/v1/actions`，`enabled: false`。

```json
{
  "name": "示例：建結果表", "kind": "寫入", "pipelineId": "P-0009", "permission": "contributor",
  "rpa": { "sceneId": "demo-create-temp-table", "revision": 3, "contentHash": "9f2c…" },
  "inputs": [{ "name": "ds", "label": "分區日期", "pattern": "^20[0-9]{6}$", "example": "20260101" }],
  "write": { "sql": "SELECT sku_id, SUM(qty) FROM demo_source WHERE ds = {input.ds} GROUP BY sku_id LIMIT 100" },
  "enabled": false
}
```

2. **預檢**：同一個請求體，改成 `"enabled": true`、`"review": {"controlledWrite": true, "readOnly": false}`、`"dryRun": true`。伺服器核對權限、策略、場景目前的發布版本和內容雜湊、契約、映射和查詢，返回 `reviewVersion`，**不保存，也不執行**。`dryRun` 只認頂層的布林值；寫成字串是 400。
3. **發布**：去掉 `dryRun`，附上 `"version": "<reviewVersion>"`。沒附是 400 `version_required`；預檢之後定義、策略、管道或場景變了是 409 `stale_action`。這項規則對所有人都一樣，包括負責人和管理員。

發布後 Action 的 `review` 記下誰、何時、用哪些權限、哪個審閱版本。另外在伺服器的 `DATA_DIR/write-approvals/` 記一筆；執行時兩邊必須對得上。所以直接改知識倉庫、或從別處合進來的「已發布」寫入不能執行，狀態是 `write_unapproved`。

換種類（只讀和寫入互轉）不支持，請另外新建。寫入 Action 不能掛到客體上，問答和目錄也看不到它。

版本狀態（`GET /actions/status`）：`write_draft` 草稿；`current` 可以執行；`write_outdated` 場景發布了新版本，等運維更新策略；`write_unapproved` 發布審核對不上，要重新預檢並發布。

## 6. 執行

```bash
curl -X POST "$API/actions/ACT-0050/execute" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"inputs": {"tableName": "demo_result_001", "ds": "20260101"}, "confirmWrite": "demo_result_001"}'
```

- `confirmWrite` 在頂層，必須和 `inputs.tableName` 一字不差，否則 400。每次執行都要有。智能體不能代替用戶填，要由用戶在對話裡給出表名。
- 草稿用 `POST /actions/{id}/trial-write`，參數和檢查相同。**試跑不是模擬，會真的建表。**
- 返回 202 和 `executionId`；用 `GET /action-executions/{id}` 查進度，`kind=write` 可以篩選列表。

**結果。** `verdict: submitted` 表示場景返回的專案、表名、生命週期、受理標記都和批准的一致，並有任務實例 ID（`result.instanceId`）。這**只表示任務已受理**，不表示建表成功；最終狀態要用這個 ID 另外查。策略設了 `followUp` 時，介面會指出用哪個取值 Action 查。有任何一項對不上就是 `mismatch`，要人工核對寫到了哪裡。

## 7. 防止重複寫入

派發狀態記在 `dispatch.state`：

| 狀態 | 意思 | 目標表能不能再提交 |
| --- | --- | --- |
| `queued`、`sending` | 還沒送出、正在送 | 不能 |
| `sent` | RPA 已受理 | 不能 |
| `unknown` | 送出了但不知道 RPA 收到沒有（執行狀態 `unconfirmed`） | 不能，等核對 |
| `refused` | RPA 明確拒收，沒有產生運行 | 可以 |
| `blocked` | 派發前的核對沒通過，沒有送出 | 可以 |

- 執行記錄先寫入磁碟再派發；寫不了就不派發（503 `write_record_failed`）。
- 派發前重新核對權限、發布審核、策略、管道和場景版本。
- 同一張目標表（專案 + 表名）重複提交是 409 `write_target_used`，並附上原來的執行 ID。原來那次就算失敗也不放開，因為不能確定表有沒有建出來；要重跑請換表名。
- 斷線、逾時、提交途中重啟都**不自動重送**。`POST /action-executions/{id}/recover` 帶 `confirmWrite`，用原來的冪等鍵向 RPA 再問一次：收到過就找回原來的運行，沒收到過才會開始執行。

記錄存在 `DATA_DIR/writes/`，保留 180 天；到期刪除後，那張表名才可以再用。鎖只在一個 `DATA_DIR` 裡有效：**同一套寫入策略不要給兩個服務實例同時用**。

日誌每一步記一行 `[write]`：執行 ID、Action、目標表、調用者、派發狀態。不記 SQL、參數和憑據；錯誤訊息裡的管道標頭值會遮掉。

## 8. 錯誤碼

| HTTP | code | 意思 |
| --- | --- | --- |
| 403 | `write_publish_required`、`write_execute_required` | 缺寫入發布權限、寫入執行權限 |
| 403 | `write_scene_not_approved` | 場景不在策略裡 |
| 400 | `write_review_required`、`version_required` | 沒有獨立的寫入確認、沒附審閱版本 |
| 400 | `write_policy_not_accepted`、`write_sql_rejected`、`write_target_not_allowed` | 自帶策略、查詢不合規、專案或表名不合規 |
| 400 | `confirm_write_required`、`confirm_write_mismatch`、`missing_inputs` | 沒有確認表名、表名對不上、缺參數 |
| 409 | `stale_action`、`write_policy_changed`、`write_scene_changed`、`write_mapping_changed`、`write_pipeline_changed`、`write_not_approved` | 審核之後有東西變了：重新預檢並發布 |
| 409 | `write_draft`、`write_published` | 草稿不能正式執行、已發布的不能試跑 |
| 409 | `write_target_used`、`not_recoverable`、`action_changed` | 目標表提交過、這次執行不需要核對、定義在執行後改過所以不能核對 |
| 422 | `review_blocked` | 場景的入參或出參和策略對不上 |
| 409 | `write_scene`、`write_sql`、`write_action`、`write_kind_fixed` | 把寫入場景當成只讀、想改種類 |
| 409 | `write_policy_unavailable` | 沒有策略、讀不到或格式不對 |
| 503 | `write_record_failed`、`write_approval_failed`、`write_unavailable` | 記錄存不下來、服務正在停止 |

## 9. 上線前要確認的事

本地只能用模擬 RPA 驗證。接真實環境之前，請確認：

1. **場景本身**：表已存在時必須失敗，不能覆蓋；生命週期由入參決定；返回專案、表名、生命週期、受理標記和任務實例 ID。
2. **RPA**：支持 `expectedRevision`（版本不符就拒絕），同一個 `idempotencyKey` 只產生一次運行，並確認它記住冪等鍵多久。`recover` 靠這一點避免寫兩次。
3. **策略的真實值**：專案、表名規則、來源表、分區格式、行數上限、逾時，以及所有會寫入的場景 ID，由運維填寫並放置。
4. **數據平台的帳號**：RPA 用的帳號只給來源表的讀權限和目標專案的建表權限。這裡的檢查是第一道，不能代替平台自己的權限。
5. **查最終狀態**：登記一個按任務實例 ID 查詢的只讀取值 Action，填到 `followUp`。

## 10. 上線步驟

三個工具都不會建表，預設都不改任何東西：

| 工具 | 誰跑、在哪裡跑 |
| --- | --- |
| `scripts/write-policy.js scenes` | 持 `actions:register` 的項目金鑰，能連到知識庫就行。列出場景、產生策略片段 |
| `scripts/write-policy.js merge`、`check` | 維護人，在伺服器上。解析用的就是服務自己的代碼 |
| `scripts/write-accept.js` | 被授權的那把項目金鑰。單檔，可以單獨複製出去用（Node.js 20+） |

伺服器上的安裝目錄沒有這兩個檔案時（v0.22.0），複製到 `<安裝目錄>/app/scripts/` 再跑。金鑰放在環境變數 `KB_KEY`，不要寫在命令列。下面的策略 id、編號都是示例。

**1. 先列出所有會寫入的場景，寫入仍然關閉。** 沒有策略檔時，知識庫認不出哪些場景會寫入，有註冊權限的金鑰可以把它們登記成只讀。所以這一步不用等業務參數，越早做越好。

```bash
KB_KEY=… node scripts/write-policy.js scenes --base https://知識庫地址 --pipeline P-0009
```

它按名稱和說明猜哪些會寫入，要由人逐個確認。把確認的寫成片段，合併到資料目錄之外的策略檔：

```yaml
version: 1
writeScenes: [會寫入的場景ID, 另一個]
policies: []
```

```bash
node scripts/write-policy.js merge /etc/knowledge/write-policy.yaml --add 片段.yaml            # 預覽
node scripts/write-policy.js merge /etc/knowledge/write-policy.yaml --add 片段.yaml --apply    # 備份原檔並替換
```

在 `config.env` 加 `KNOWLEDGE_WRITE_POLICY_FILE=/etc/knowledge/write-policy.yaml`，重啟服務，再用服務帳號跑 `check /etc/knowledge/write-policy.yaml --data-dir <安裝目錄>/data`。檔案屬主用 root，服務帳號只給讀（`640`）。

策略檔有錯時會拒絕所有寫入，嚴重時新的只讀確認也會暫停（§3）。所以不要直接編輯正式的檔案，先用 `check` 或 `merge` 核對。

**2. 批准一個場景。** `scenes … --scene <場景 ID>` 按目前的發布版本產生片段，版本和內容雜湊已經填好，其餘 `TODO` 由業務和運維填；沒填完或留著示例值的片段不能合併。然後照上面 `merge`。已經設過環境變數的不用重啟。用了 `KNOWLEDGE_WRITE_POLICY_SHA256` 時要換成新值並重啟，換好之前寫入一律拒絕。

**3. 授權。** 管理員在 **接入 › API 金鑰** 找到那把金鑰（要是啟用中的「智能體 + 貢獻者」或「人 + 負責人」），點 **寫入權限**。預檢和發布只要勾 **發布寫入 Action**；**執行寫入 Action** 等到真的要建表時再勾。同一把金鑰同時有註冊、發布、執行三項時，它可以自己寫定義、自己發布、自己建表，中間沒有第二個人看過，只剩策略的範圍在限制它。能分開就把發布和執行給不同的金鑰。

**4. 驗收，止於預檢。**

```bash
KB_KEY=… node write-accept.js --base https://知識庫地址 --policy demo-temp-table --draft ACT-0012 --digest <策略檔的 SHA-256>
```

它只發讀取和 `dryRun: true` 的請求，核對策略、權限、審核版本，以及前後的 Action 和寫入執行記錄沒有變；標準輸出就是回執，不含金鑰和真實名稱。知識庫看不到 RPA 上由別處發起的運行，那邊要在 RPA 自己核對。

**回退。** 權限用 **寫入權限** 取消勾選，或 `PATCH /admin/api/keys/{id}` 帶 `{"revoke": ["actions:publish-write"]}`，只收回這次加的。策略用 `merge` 留下的 `.bak-…` 備份換回去；第一次設定時沒有備份，請退回第 1 步那份只列場景的策略。**不要退到沒有策略檔**，那樣第 1 步堵上的漏洞會重新打開。

**多個服務實例。** `policies` 只能放在一個實例上：目標表的鎖和發布審核記錄都存在各自的 `DATA_DIR`，兩個實例都批准同一個場景，就可能對同一張表各提交一次。其他實例放只有 `writeScenes` 的策略檔。
