# 經 API 寫用例、讀用例卡、反查代碼

狀態：已實作。設計見 [代碼知識：從用例出發，按路徑積纍](../design/code-knowledge-usecases.md)；場景和頁面見 [用例可讀性](../design/usecase-readability.md)。示例用「載入示例資料」再「載入用例示例」後的 `DOC-0004`（見 §7 末尾）；金鑰、`DOC-0005` 和其中的代碼路徑是虛構的。

## 1. 結論

- **用例是文檔庫裡的一種文檔**（模板 TPL-0008「用例」），發布後登記為制度客體（種類「用例」）。讀寫和發布的權限全部沿用文檔庫：讀已發布的 consumer 起，讀草稿和寫 contributor 起；用例模板允許人類貢獻者直接發布，智能體只能寫草稿、提交審閱，持有 `docs:publish` 時可以在用戶同意後代為發布，持有 `docs:manage` 時可以做退回、廢止、移動、文件夾和代碼倉庫登記（見 [經 API 發布文檔](doc-publish.md)）。
- **路徑寫在正文裡**：`## 主路徑` 是有序列表，每步一行「`N. [[S-…]]：一句話`」，下面是子項 經、代碼、讀、寫、規則、配置、說明；分支寫 `### 2a 名稱（從第 2 步）`。智能體不必拼 Markdown：`PUT /usecases/{id}/path` 收 JSON，服務端生成正文。
- **場景**（可選）寫一次次請求各走了哪幾步、返回什麼、業務停在哪裡，見 §9。一件事要好幾次請求才走完時寫；頁面和用例卡都按它顯示，否則讀者會把互斥的分支看成先後順序。
- **代碼引用**寫 `code://倉庫/路徑#類名.方法名`、`job://倉庫/任務名`、`page://應用/頁面#操作`、`mq://主題`，**不帶行號**。引用只進記憶體裡的索引，不登記為客體、不帶有效性；只有發布時沉澱成知識的證據，才升格為「代碼符號」客體。
- **讀**：`GET /usecases/{id}/trace` 是給智能體的用例卡（Markdown 或 JSON，三種深度）；`GET /code/lookup` 從代碼反查經過它的用例、步驟和規則。
- **沉澱**：發布時可以把路徑裡長期有效的知識寫進知識層：系統依賴、規則的代碼證據、新約束、產出關係。已有的只補證據，沒有的才新增（最高 L1）。
- 追蹤教程：`GET /prompt/tracer`（公開）。

## 2. 端點

全部在 `/api/v1` 下，回應格式不變：`{ data, commit?, warnings?, problems? }`。

| 方法 | 路徑 | 角色 | 用途 |
| --- | --- | --- | --- |
| GET | `/usecases?q=&folder=&subjectId=&includes=&state=&limit=&cursor=` | consumer | 用例列表，等於 `GET /docs?template=TPL-0008`，每項多一個 `usecase`（步數、分支數、未追蹤和推測的步數、經過的系統，和 `includes`、`changed`、`includedBy` 三個計數）。`state` 是 `untraced`（主路徑還沒有步驟或有〈未追蹤〉的步驟）、`includes-changed`（子用例已變更）、`orphan-subflows`（沒有被包含的子流程）、`草稿`、`待審`、`已發布`；`includes=DOC-…` 只列包含它的用例；contributor 起包含草稿 |
| POST | `/usecases` | contributor | 建立用例草稿：`POST /docs` 的簡寫，模板固定為用例。可以同時帶 `paths`、`scenarios`、`overview` 等一次寫完整篇（見 §3.1）；`dryRun: true` 只試寫，不建立。多一個 `domain`：給了就放在那個領域文件夾下的 `用例`（例如 `PUR` → `採購/用例`）；領域文件夾和 `用例` 子文件夾不存在時自動建立 |
| GET | `/usecases/{id}/trace?depth=summary\|path\|full&format=json\|md&expand=0\|1\|all&draft=1` | consumer（`draft` 要 contributor） | 用例卡；`expand` 是子用例展開幾層（默認 0），見 §8.3 |
| GET | `/usecases/{id}/path?draft=1` | consumer（`draft` 要 contributor） | 路徑和場景的 JSON（和 PUT 的格式相同）、標題、摘要、欄位、`etag`、`stats`；還沒發布的用例，contributor 默認讀草稿 |
| PUT | `/usecases/{id}/path` | contributor | JSON → 草稿。只改給了的部分：`paths`、`scenarios`、`overview`、`preconditions`、`constraints`、`unknowns`、`changes`、`title`、`summary`、`fields`；必須帶 `etag`；`dryRun: true` 只返回生成的 Markdown、體檢、改動的章節和 `preview` |
| GET | `/usecases/{id}/sequence?way=&format=json\|mermaid\|svg&draft=1&expand=1&width=&ids=1` | consumer（`draft` 要 contributor） | 頁面上的同一張時序圖。見 §9.4 |
| POST | `/usecases/preview` | contributor | `{ body }` → 解析好的路徑、場景和概況（編輯器的預覽和「路徑解析」用），不寫入 |
| GET | `/usecases/{id}/settle?side=draft\|pub` | contributor | 發布時可以沉澱的知識（候選），不寫入 |
| GET | `/code/lookup?locator=` / `?repo=&path=` / `?q=` | consumer（`drafts=1` 要 contributor） | 反查：一個引用、一個文件或目錄、或按名稱搜索 |
| GET | `/code/repos` | consumer | 登記的代碼倉庫、各自被多少用例引用；`unregistered` 是被引用了但沒有登記的倉庫名 |
| PUT | `/code/repos/{name}` | 負責人（人），或持 `docs:manage` 的智能體金鑰 | 登記或修改一個代碼倉庫，只改傳入的欄位。見 §7 |
| GET | `/code/object?locator=` | consumer | 這個引用是否已升格為代碼符號客體 |
| GET | `/usecases/{id}/includes?direction=down\|up\|both&depth=` | consumer | 包含樹：`down` 本用例包含的（遞迴），`up` 包含本用例的（遞迴），每條帶狀態和審閱時的版本；`levels`、`warnAt: 3`、`maxLevels: 5`。見 §8 |
| POST | `/usecases/{id}/includes/confirm` | contributor（人或智能體，管道不行） | 子用例變了，本用例的假設仍然成立：記下新版本和確認人，不改本用例的版本號。見 §8.4 |
| POST | `/usecases/{id}/extract` | contributor | 把連續的幾步抽成子用例：一次提交裡新建子用例草稿，本用例的草稿改為包含它。見 §8.5 |

現有端點只加欄位：

- `GET /docs/{id}`：用例文檔多一個 `usecase`（解析好的路徑和場景 `scenarios`，步驟上的主體、客體、代碼引用已展開）。
- `GET /subjects/{id}`、`GET /subjects/{id}/context`：多一個 `usecases`，經過這個主體的用例（哪一步、什麼角色：執行、調用方、讀、寫、規則、配置、所屬流程）。
- `GET /resolve?text=`：多一個 `code`，文字裡的類名、方法名對到已升格的代碼符號、表字段、數據表客體和綁定它們的主體。
- `POST /docs/{id}/publish`：多一個 `settle`（要沉澱的候選 `key` 數組）；`dryRun` 的回應多一個 `settleCandidates`，發布回應多一個 `settled`。
- `GET /prompt?role=tracer`、`GET /prompt/tracer`：代碼追蹤教程。消費教程多一節「代碼知識」，寫作教程多一節「代碼追蹤（用例）」。
- `PUT /config`（規則參數，限管理員）：`codeRepos`、`codeWeb`，見 §7。
- 父子聯審（§8.9）：`GET /docs/{id}` 的用例文檔多 `ucReviewLinks`（引用它的聯審文檔和場景）；`GET /docs/{id}?version=N` 對用例按 vN 計算 `usecase`，並帶 `usecase.historical`；文檔體檢多 D14。
- 用例嵌套（§8）：`GET /docs/{id}` 的 `usecase` 多 `includes`（本用例包含的子用例和狀態）、`includedBy`（包含本用例的）、`chain`（層數）；`GET /docs?view=includes-changed|orphan-subflows` 兩個智能視圖；`GET /code/lookup` 每個引用多 `indirect`（經子用例間接經過它的用例）；`GET /subjects/{id}?indirect=1` 的 `usecases` 加上間接經過的（`indirect: true`、`through`）；`POST /docs/{id}/publish` 收 `withUsecases`，回應多 `includes`、`withUsecases`、`unmarked`、`includedBy`。

## 3. 寫一篇用例（智能體的流程）

### 3.1 建立草稿

```bash
curl -s -X POST "$BASE/api/v1/usecases" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{
  "title": "定時釋放超時預佔", "domain": "INV", "owner": "庫存域架構師",
  "summary": "庫存中心每分鐘掃描超時未支付的預佔並釋放，訂單中心收到消息後關閉訂單。",
  "fields": { "actor": "定時任務", "entry": "定時任務", "trigger": "job://inventory-center/releaseExpired",
              "goal": "超時未支付的預佔回到可售", "result": "已預佔庫存減少，訂單關閉" }
}'
```

回應 201，`data.id` 是 `DOC-0005`，放在 `庫存/用例`。欄位：`actor` 參與者、`entry` 入口種類（接口、頁面、定時任務、消息）、`trigger` 入口、`goal` 目標、`result` 結果、`process` 所屬流程（流程主體 ID，可選）。

舊的知識倉庫沒有用例模板時，第一次建立會自動補上。

**一次寫完**：同一個請求帶上 `paths`（和 `scenarios`、`overview`、`constraints` 等，格式見 §3.2、§9），直接建立寫好正文的草稿，回應多一個 `stats`。先加 `"dryRun": true` 試寫：回應是 `markdown`、`stats`、`paths`、`scenarios`、`preview`、放在哪個 `folder` 和 `problems`，不建立文檔、文件夾或模板。`paths` 和 `body`（整篇 Markdown）只能給一種（400 `invalid_input`）。

### 3.2 寫路徑

先讀 `etag`：

```bash
curl -s "$BASE/api/v1/usecases/DOC-0005/path" -H "Authorization: Bearer $KEY"   # 記下 data.etag
```

再寫。`paths` 的第一條是主路徑，其餘是分支（要寫 `from`：從主路徑第幾步分出；`id` 不寫時自動編成 `3a`、`3b`；`then` 可選，走完去哪裡：`"end"` 結束，數字是回到主路徑第幾步）。給了的 `scenarios`、`overview`、`preconditions`、`constraints`、`unknowns`、`changes` 整節替換，沒給的章節不動。只改一部分時不用傳 `paths`：例如只傳 `scenarios`，或只傳 `fields: { "result": "…" }`（欄位按鍵合併）。

```json
{
  "etag": "8d0f…",
  "dryRun": true,
  "overview": "庫存中心每分鐘釋放超時未支付的預佔，訂單中心收到消息後關閉訂單。",
  "preconditions": ["預佔已超過 reserve.ttl 且訂單未支付"],
  "paths": [
    { "steps": [
      { "system": "S-INV-0001", "text": "掃描超過 reserve.ttl 仍未支付的預佔",
        "code": ["job://inventory-center/releaseExpired", "code://inventory-center/src/main/java/com/example/inv/reserve/ReleaseJob.java#ReleaseJob.run"],
        "reads": ["S-INV-0008"], "config": ["O-0004"] },
      { "system": "S-INV-0001", "text": "釋放預佔，已預佔轉回可售，發出釋放消息",
        "code": ["code://inventory-center/src/main/java/com/example/inv/reserve/ReserveService.java#ReserveService.release"],
        "writes": ["S-INV-0008", "mq://inventory.reservation.released"], "rules": ["S-INV-0011"] },
      { "system": "S-ORD-0001", "text": "收到釋放消息後關閉訂單",
        "via": { "type": "mq", "through": "inventory.reservation.released", "from": "S-INV-0001" },
        "code": ["code://order-center/src/main/java/com/example/order/listener/ReservationReleasedListener.java#ReservationReleasedListener.onMessage"],
        "writes": ["S-ORD-0002"] }
    ] },
    { "id": "3a", "name": "訂單已支付", "from": 3, "steps": [
      { "system": "S-ORD-0001", "text": "支付和釋放同時發生時以支付為準，重新預佔", "mark": "未追蹤", "markNote": "補償邏輯在支付中心" }
    ] }
  ],
  "constraints": ["釋放必須冪等：同一筆預佔只釋放一次。"],
  "unknowns": ["支付中心的補償邏輯：未追蹤。"],
  "changes": ["第一版：從 releaseExpired 開始追蹤。"]
}
```

| 欄位 | 寫法 |
| --- | --- |
| `system` | 執行這一步的系統主體 ID（必填） |
| `text` | 一句話，300 字以內（必填） |
| `via` | 怎麼到達這一步：`type` 是 `http`、`rpc`、`mq`、`job`、`call`；`through` 是接口或主題；`from` 是調用方系統 |
| `code` | 代碼引用數組 |
| `reads`、`writes`、`config` | 主體或客體 ID，也可以寫定位（如 `mq://…`） |
| `rules` | 規則主體 ID |
| `mark`、`markNote` | `未追蹤` 或 `推測`，和一句說明 |
| `notes` | 補充說明 |

`dryRun` 的回應：`markdown`（生成的正文）、`stats`（步數、分支數、代碼引用數 `codeRefs`、也出現在其他用例裡的 `reused` 和複用率 `reuseRate`、已登記為客體的 `registered`）、`changedSections`、`paths` 和 `scenarios`（解析結果）、`preview`（頁面會怎麼顯示：`ways` 是走法清單，`text` 是場景的文字版）和 `problems`（按提交的標準體檢）。去掉 `dryRun` 再發一次就寫入草稿，回應帶新的 `etag`。

步驟裡出現的主體自動加進文檔的關聯主體，執行系統另記在 `fields.systems`。

### 3.3 提交審閱

```bash
curl -s -X POST "$BASE/api/v1/docs/DOC-0005/submit" -H "Authorization: Bearer $KEY"
```

人在後台審閱、發布。人改過的 Markdown 可以用 `GET /usecases/{id}/path?draft=1` 取回 JSON，合併後再寫。

### 3.4 體檢 U1–U7

保存時只提醒；提交和發布時錯誤會擋下（422 `lint_failed`）。

| 規則 | 檢查 | 級別 |
| --- | --- | --- |
| U1 | 主路徑是有序列表；每步有執行系統（系統類主體）和一句話；主路徑、分支至少一步 | 錯誤 |
| U2 | 分支標題寫成「2a 名稱（從第 2 步）」且第 2 步存在，寫了「回到第 3 步」時第 3 步也存在；子項的鍵認識；「經」以 http、rpc、mq、job、call 開頭 | 錯誤（「經」是提醒） |
| U3 | 代碼引用格式正確、不帶行號；倉庫已在 `codeRepos` 登記（一個都沒有登記時只提醒一次） | 錯誤 |
| U4 | 每步有代碼引用，或標〈推測〉〈未追蹤〉 | 提醒 |
| U5 | 主路徑超過 15 步 | 提醒 |
| U6 | 換了執行系統卻沒寫「經」；回到還在等返回的上層系統不算 | 提醒 |
| U7 | 正文裡貼了大段代碼 | 提醒 |

U8–U12（子用例）見 §8.7，U13、U14（場景）見 §9.5。

## 4. 讀用例卡

```bash
curl -s "$BASE/api/v1/usecases/DOC-0004/trace?format=md" -H "Authorization: Bearer $KEY"
```

| `depth` | 內容 |
| --- | --- |
| `summary` | 名稱、參與者、入口、目標、結果、所屬流程、可信度（版本、審閱人、下次複審、步數、未追蹤和推測的數量）、引用寫法 `cite` |
| `path` | 加上 `paths`：每一步的系統、經、代碼引用（帶網頁鏈接、升格的客體）、讀寫、規則、配置；和 `scenarios`：每次請求走的步驟（帶系統和一句話）、返回、業務狀態 |
| `full`（默認） | 加上 `rules`（規則的斷言和層級）、`constraints`（規則與約束；已沉澱的帶 `assertion`）、`glossary`（讀寫的業務對象和指標的定義、綁定的代碼符號）、`related`（相關用例：`related` 欄位裡的，和共用代碼引用的）、`unknowns`、`settled` |

`format=md` 的示例（發布後的 `DOC-0005`）：

```markdown
# 用例：定時釋放超時預佔（DOC-0005）

參與者：定時任務｜入口：job://inventory-center/releaseExpired
目標：超時未支付的預佔回到可售
結果：已預佔庫存減少，訂單關閉
可信度：已發布 v1，管理員審閱（2026-12-14），下次複審 2027-06-12；主路徑 3 步（無推測、無未追蹤）；分支 1 條（未追蹤 1）

## 主路徑
1. [庫存中心] 掃描超過 reserve.ttl 仍未支付的預佔
   代碼：inventory-center releaseExpired、inventory-center ReleaseJob.run
   讀：已預佔庫存（S-INV-0008）｜配置：配置項 reserve.ttl（O-0004）
2. [庫存中心] 釋放預佔，已預佔轉回可售，發出釋放消息
   代碼：inventory-center ReserveService.release（O-0014）
   寫：已預佔庫存（S-INV-0008）、mq://inventory.reservation.released｜規則：庫存預佔規則（S-INV-0011）
3. [訂單中心 ← 庫存中心 · mq inventory.reservation.released] 收到釋放消息後關閉訂單
   代碼：order-center ReservationReleasedListener.onMessage
   寫：銷售訂單（S-ORD-0002）

## 分支
（從同一步分出的分支互斥，按情況只走一條，不是先後順序）
3a 訂單已支付（從第 3 步）
   1. [訂單中心] 支付和釋放同時發生時以支付為準，重新預佔〈未追蹤〉

## 規則與約束
- 庫存預佔規則（S-INV-0011）：下單時按 SKU + 倉庫預佔可售庫存（A-0006 ‹L1 未驗證›）
- 本用例：釋放必須冪等：同一筆預佔只釋放一次。（A-0011 ‹L1 未驗證›）

## 詞彙
- 已預佔庫存（S-INV-0008）：已被訂單佔用、尚未出庫的庫存數量
- 銷售訂單（S-ORD-0002）：客戶下單後生成的訂單

## 已知未知
- 支付中心的補償邏輯：未追蹤。
```

用例卡不返回代碼正文，只給引用和鏈接；知識倉庫不存代碼。引用一步時寫 `〔DOC-0004§主路徑·3·v1〕`。

## 5. 反查代碼

```bash
curl -s "$BASE/api/v1/code/lookup?locator=code://alloc-service/src/main/java/com/example/alloc/AllocService.java%23AllocService.chooseWarehouse" \
  -H "Authorization: Bearer $KEY"
```

```json
{
  "data": {
    "total": 1,
    "items": [{
      "locator": "code://alloc-service/src/main/java/com/example/alloc/AllocService.java#AllocService.chooseWarehouse",
      "repo": "alloc-service", "symbol": "AllocService.chooseWarehouse", "registered": true,
      "url": "https://gitlab.example.com/inv/alloc-service/-/blob/main/src/main/java/com/example/alloc/AllocService.java",
      "object": { "id": "O-0011", "name": "AllocService.chooseWarehouse", "kind": "代碼符號" },
      "usecases": [{
        "docId": "DOC-0004", "title": "顧客提交訂單：預佔庫存並分倉", "version": 1,
        "path": "main", "n": 2, "role": "code", "text": "為訂單選定發貨倉",
        "system": { "id": "S-INV-0002", "name": "分倉服務" },
        "rules": [{ "subject": { "id": "S-INV-0014", "name": "分倉規則" },
                    "assertions": [{ "id": "A-0009", "content": "優先選擇距離收貨地址最近且可售庫存充足的倉庫", "level": "L1" }] }]
      }],
      "boundSubjects": [],
      "evidenceOf": [{ "id": "A-0009", "kind": "assertion", "level": "L1" }]
    }]
  }
}
```

（示例省略了部分欄位。）`locator` 中的 `#` 要編碼成 `%23`。

- `?repo=inventory-center&path=src/main/java/com/example/inv/reserve/`：文件或目錄下的所有引用。
- `?q=Reserve`：按倉庫、路徑、符號搜索。
- 默認只看已發布的用例，contributor 加 `drafts=1` 包括草稿。

## 6. 發布時沉澱知識

```bash
curl -s -X POST "$BASE/api/v1/docs/DOC-0005/publish" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" -d '{"dryRun":true}'
```

`dryRun` 的回應帶 `settleCandidates`（也可以用 `GET /usecases/{id}/settle` 單獨讀）：

| `key` | 從路徑的什麼 | 已經存在時 | 默認 |
| --- | --- | --- | --- |
| `rel:依賴:<A>:<B>` | 「經」：http、rpc、call 是調用方 A 依賴被調用方 B；mq 是消費方依賴生產方；job 不算 | 給已有關係補證據（`action: evidence`） | 勾選 |
| `rel:產出:<S>:<X>` | 「寫」：系統 S 寫業務對象 X | 補證據 | 不勾：只有 S 是 X 的建立者時才對 |
| `ev:<斷言>:<代碼引用>` | 步驟引用了規則 R，並有帶符號的 `code://` 引用：R 的斷言以這個代碼符號為證據 | 符號還沒登記時升格為客體（`promote: true`） | 勾選 |
| `con:<雜湊>` | 「規則與約束」裡沒有引用斷言的新句子：約束斷言，掛在所屬流程（沒有時掛在主路徑第一步的系統） | 內容相同時補證據 | 勾選 |

已經以這篇用例為證據的條目不再列出。發布時把要沉澱的 `key` 放進 `settle`：

```json
{ "etag": "39b05dee2d763092", "settle": [
  "ev:A-0006:code://inventory-center/src/main/java/com/example/inv/reserve/ReserveService.java#ReserveService.release",
  "rel:依賴:S-ORD-0001:S-INV-0001",
  "con:e206122fd9"
] }
```

回應的 `settled`：

```json
[
  { "key": "ev:A-0006:…#ReserveService.release", "kind": "evidence", "action": "evidence", "id": "A-0006", "level": "L1", "objectId": "O-0014", "promoted": "O-0014" },
  { "key": "rel:依賴:S-ORD-0001:S-INV-0001", "kind": "relation", "action": "evidence", "id": "R-0023", "level": "L1" },
  { "key": "con:e206122fd9", "kind": "assertion", "action": "create", "id": "A-0011", "level": "L1" }
]
```

- 和發布同一個提交。新增的條目最高 L1，證據是用例的制度客體，`sourceRef` 寫到步驟或章節（`DOC-0005§主路徑·3 v1`、`DOC-0005§規則與約束 v1`）。補證據時 L2 升到 L1。
- 不帶 `settle` 就不沉澱；後台的發布對話框按默認勾選。
- 授權發布（`docs:publish`）同樣可以帶 `settle`，沿用審閱版本 `etag` 的規則；沉澱的條目記在這把金鑰名下。

## 7. 登記代碼倉庫

沒登記的倉庫會讓用例發布不了（U3）。一次登記或修改一個（負責人，或持 `docs:manage` 的智能體金鑰）：

```http
PUT /api/v1/code/repos/inventory-center
{ "system": "S-INV-0001", "branch": "main", "service": "inventory-center", "web": "https://gitlab.internal/scm/inventory-center/-/blob/{branch}/{path}" }
```

新登記返回 201、`created: true`；已有的返回 200，只改傳入的欄位。管理員也可以在後台 **規則參數 › 代碼倉庫** 整體編輯，或 `PUT /api/v1/config`（限管理員，整個列表一起替換）：

```json
{
  "codeRepos": [
    { "name": "inventory-center", "url": "https://gitlab.internal/scm/inventory-center.git", "branch": "main",
      "system": "S-INV-0001", "service": "inventory-center",
      "web": "https://gitlab.internal/scm/inventory-center/-/blob/{branch}/{path}" }
  ],
  "codeWeb": "https://gitlab.internal/scm/{repo}/-/blob/{branch}/{path}"
}
```

- `name` 是代碼引用裡的倉庫短名（字母、數字、點、底線、連字號，不重複），`system` 是系統主體，`service` 是 `spring.application.name`。
- 網頁鏈接用倉庫的 `web`，沒有時用共用的 `codeWeb`；可以用 `{repo}`、`{branch}`、`{path}`。第一期沒有行號，`{line}` 和 `#L{line}` 會被去掉。
- 地址不能帶密碼（400 `secret_detected`）；第一期知識庫服務不訪問代碼倉庫，不需要憑證。
- 用例示例（**設定 › 知識倉庫 › 載入用例示例**，或管理員會話 `POST /admin/api/seed/usecases`；要先載入示例資料，否則 409 `seed_required`）在還沒有登記倉庫時登記 `order-center`、`alloc-service`、`inventory-center` 三個倉庫，地址是佔位的 `gitlab.example.com`。

## 8. 用例嵌套

設計見 [用例嵌套](../design/usecase-nesting.md)。一個用例的某一步可以走另一個用例的整條主路徑（UML 的 include）：引用而不複製，讀的時候跟隨子用例的最新版本；子用例做了重大修訂，或改了入口、觸發、結果時，包含它的用例標〈子用例已變更〉，等人或智能體確認仍適用，或者修訂。

### 8.1 寫法

正文裡，包含步驟的執行系統換成用例：

```markdown
2. [[DOC-0005]]：為代客訂單選倉並預佔庫存
   - 經：http POST /alloc/v1/choose，從 [[S-ORD-0001]]
   - 說明：顧客下單和代客下單共用
```

- 一句話寫本用例的說法，可以和子用例的標題不同。子項只能寫「經」和「說明」（U11）：代碼、讀寫、規則、配置在子用例裡。
- 子用例還沒有發布時標〈未追蹤〉（U9）；一併發布（§8.6）時自動去掉。
- 分支可以從包含步驟分出（`### 2a 預佔失敗（從第 2 步）`），也可以在分支裡包含。
- `PUT /usecases/{id}/path` 的 JSON：`{"usecase":"DOC-0005","text":"為代客訂單選倉並預佔庫存","via":{…},"notes":["…"],"mark":"未追蹤"}`。`usecase` 和 `system` 二選一，包含步驟不收 `code`、`reads`、`writes`、`rules`、`config`（400 `invalid_input`）。`GET /path` 返回同樣的格式。
- 發布時，用例的 front matter 記下 `includes: [{ id, at, version, contract }]`：審閱時子用例的版本和介面（入口、觸發、結果的摘要）。子用例記下 `lastMajor`（最近一次重大修訂的版本）。

### 8.2 子用例的狀態

`GET /docs/{id}` 的 `usecase.includes[]`、用例卡的 `trust.includes.items[]` 和 `GET /usecases/{id}/includes` 的每一條都帶 `state`：

| state | 含義 | 頁面和用例卡 |
| --- | --- | --- |
| `ok` | 子用例還是審閱時的版本，或已經確認過 | 正常 |
| `followed` | 子用例之後只有小修，介面沒變 | 「v1 → v2 小修，已跟隨」 |
| `changed` | 審閱後子用例有重大修訂，或入口、觸發、結果變了（`contractChanged: true`） | 〈子用例已變更：本用例按 v1 審閱〉，進智能視圖「子用例已變更」 |
| `unrecorded` | 嵌套上線前發布的版本，沒有記錄 | 下次發布時記下 |
| `unpublished` | 子用例還是草稿（候選） | 〈候選：還沒有發布〉 |
| `obsolete` / `missing` / `not_usecase` | 子用例已廢止、不存在、不是用例 | 紅色；體檢 U9 錯誤，要修訂本用例 |
| `cycle` | 形成循環 | 紅色；體檢 U8 錯誤 |

### 8.3 讀：用例卡展開、包含樹、間接反查

- `GET /usecases/{id}/trace?expand=0`（默認）：包含步驟只寫子用例的標題、版本、結果、經過的系統、步數和讀卡地址，例如「2. [子用例 ▸ 為訂單選倉並預佔庫存（DOC-0005 v1）] 為代客訂單選倉並預佔庫存」。智能體需要時再讀子用例卡。
- `expand=1` 展開一層，`expand=all` 展開到底（最多 5 層）：子用例的步驟編號為 2.1、2.2，子用例的分支列在「子用例的分支」；規則與約束、詞彙合併進來並標〔來自 DOC-0005〕；最後一節「用例層級」列出上下層。引用子用例的步驟寫子用例自己的編號（〔DOC-0005§主路徑·n·v1〕）。其他值 400 `invalid_input`。
- 子用例是 `changed` 時，用例卡開頭寫「子用例：DOC-0005 v3〈已變更：本用例按 v1 審閱〉」，包含步驟下面寫「這一步前後的假設以子用例卡為準」。
- `GET /usecases/{id}/includes?direction=both`：`down` 是本用例包含的（`children` 遞迴），`up` 是包含本用例的（`parents` 遞迴），`levels` 是整條鏈的層數。
- `GET /code/lookup`：每個引用的 `usecases` 只列直接引用它的步驟；`indirect` 列出經子用例間接經過它的用例（`through` 是中間的子用例鏈，`steps` 是本用例的包含步驟）。改一段代碼前，`indirect` 裡的用例也要通知。

### 8.4 確認仍適用

```http
POST /api/v1/usecases/DOC-0006/includes/confirm
{ "usecases": ["DOC-0005"], "note": "換倉重試不影響代客下單：失敗時仍走 2a" }
```

- `usecases` 可省略：確認全部 `changed` 和 `unrecorded` 的子用例（`followed` 不用確認，也可以點名確認）。回應的 `confirmed` 是 `[{ id, from, to }]`，`version` 不變；front matter 的記錄更新為子用例的當前版本和介面，並記下 `confirmedBy`、`confirmedAt`、`note`。一個提交：「[複核] DOC-0006：子用例 DOC-0005 v1 → v3 仍適用（智能體 冷啟動智能體 確認）：…」。
- 人和智能體（contributor 起）都可以確認，智能體確認時頁面和提交寫明「智能體」；管道 403。確認只說「本用例對子用例的假設仍然成立」；假設不成立時修訂本用例，發布時自動記下新版本。
- 子用例廢止、不存在、還沒有發布：409 `include_broken`，要修訂本用例。沒有要確認的：409 `nothing_to_confirm`。本用例還沒有發布：409 `not_published`。

### 8.5 抽出為子用例

```http
POST /api/v1/usecases/DOC-0004/extract
{ "etag": "…", "path": "main", "from": 2, "to": 3, "title": "顧客下單選倉並預佔庫存", "result": "選定發貨倉並預佔庫存；無倉可用或預佔失敗時返回原因" }
```

- 一個提交裡：新建子用例草稿（同一文件夾、同樣的標籤，入口種類「子流程」，入口取第一步的第一個代碼引用，參與者「上層用例（…）」），選中的步驟原樣搬過去並重新編號，從這幾步分出的分支一起搬；本用例的草稿把它們換成一個包含步驟，標〈未追蹤〉。
- `etag` 是本用例草稿（沒有草稿時是已發布版本）的 `etag`，不符 409 `stale_draft`；`path` 是 `main` 或分支的編號；`title` 默認是第一步的一句話；`summary`、`actor`、`trigger`、`goal`、`text`（包含步驟的一句話，默認是標題）可選。子用例發布前要補上摘要。
- 回應：`child`（`id`、`etag`、`fields`、`problems`）、`parent`（`etag`、`problems`）、`where`（「主路徑第 2–3 步」）、`moved`（搬走的分支）。場景裡的步驟編號一併改寫；某次請求只走了被抽出的其中幾步時，編號標上問號（`2?`），列在 `scenarioReview` 裡，核對並去掉問號以後才能發布（U13）。

### 8.6 一併發布

`POST /docs/{id}/publish` 帶 `withUsecases: ["DOC-0007"]`：本用例和還沒有發布過的子用例在同一個提交裡發布，包含步驟的〈未追蹤〉去掉，`includes` 記下子用例的 v1。

- 只能一併發布本版包含的（否則 400 `invalid_input`）、還沒有發布過的（否則 409 `already_published`，修訂請單獨發布）用例；要有它們的發布權限。
- 每個子用例也要過體檢；失敗時錯誤寫明是哪一篇：422 `lint_failed`「一併發布的子用例 DOC-0007：…」，`error.usecase` 是它的 ID。互相包含的草稿在這裡報 U8。
- 發布回應的 `includedBy` 列出包含本用例的用例，以及發布後它們會怎樣（`after`：`followed` 直接跟隨、`changed` 標〈子用例已變更〉、`ok` 不變）；`dryRun` 也返回，後台的發布對話框用它顯示。

### 8.7 體檢 U8–U12

| 規則 | 檢查 | 級別 |
| --- | --- | --- |
| U8 | 不能形成循環（包括包含自己）。按已發布版本的包含，加上正在檢查的這一篇和一起發布的子用例的草稿算；別人的草稿不算 | 保存時提醒；提交、發布時錯誤 |
| U9 | 子用例存在、是用例文檔、沒有廢止；沒有發布的子用例，步驟要標〈未追蹤〉 | 保存時提醒；提交、發布時錯誤 |
| U10 | 包含鏈超過 3 層提醒，超過 5 層錯誤 | 見左 |
| U11 | 包含步驟的子項只能是「經」「說明」 | 錯誤 |
| U12 | 入口種類是「子流程」，卻沒有被任何已發布用例包含 | 提醒 |

U6（換系統要寫「經」）在包含步驟上看子用例第一步的執行系統，包含步驟之後的一步接在子用例最後一步的系統後面。

### 8.8 示例資料

管理員在 **設定 › 知識倉庫 › 載入用例嵌套示例**，或管理員會話 `POST /admin/api/seed/usecases/nesting`：沒有用例示例時先載入它（DOC-0004），再建子用例 DOC-0005《為訂單選倉並預佔庫存》（子流程）和包含它的 DOC-0006《客服代客下單》，DOC-0006 發布時一併發布 DOC-0005。第一次 201，已經存在時 200（`created: false`），不重複寫入。

### 8.9 父子聯審

設計見 [usecase-review.md](../design/usecase-review.md)。知識庫文檔的正文裡寫一段 `uc-review` 代碼圍欄（JSON：`schema: 1`、`scenes` 是 1–20 個場景，每個場景 `key`、`label`、`parent`、`path`、`step`、`child`，可選 `childBranch`），頁面在那裡顯示父子聯審組件。**沒有新端點，組件只讀現有 API。**

- **組件讀什麼**：父用例和子用例都用 `GET /docs/{id}`（草稿模式加 `?draft=1`，要 contributor）；子用例的歷史版本用 `GET /docs/{id}/history` 列版本、`GET /docs/{id}?version=N` 讀內容。組件自己讀子用例，不用父用例 `usecase` 裡展開的子用例（那裡按嵌套規則取子用例的當前版本）。
- **`?version=N` 的修正**：用例文檔讀歷史版本時，`usecase`（步驟、分支、規則、包含記錄）按 vN 的正文計算，不再是當前版本；多一個 `historical: { version, current }`。子用例展開的內容和 `chain`、`includedBy` 仍是當前狀態。不是用例的文檔沒有 `usecase`。
- **`ucReviewLinks`**：用例文檔的 `GET /docs/{id}` 多這個欄位，列出圍欄裡引用了它的聯審文檔：`[{ id, title, status, side, scenes: [{ key, label, role }] }]`，`side` 是 `published` 或 `draft`，`role` 是 `parent` 或 `child`。讀者只看到已發布的聯審文檔；contributor 起，聯審文檔草稿裡涉及這個用例的場景和已發布不同時（包括還沒發布過），多一項 `side: "draft"`。這是派生的入口，不寫進 `related`；手工加的 `related` 照常保留。索引在記憶體裡，按全部文檔的 etag 失效。
- **體檢 D14**（文檔體檢，保存、提交、發布都跑）：

| 檢查 | 級別 |
| --- | --- |
| 配置不是合法 JSON、欄位不對、有不認識的欄位、場景超過 20 個、整段超過 8,000 字 | 保存時提醒；提交、發布時錯誤 |
| 一篇文檔有多段 `uc-review`（只顯示第一段） | 同上 |
| `parent`、`child` 不存在或不是用例文檔 | 同上 |
| 調用點對不上：那一步不存在、不是包含步驟、或包含的是別的用例；按已發布版本和草稿分別檢查，列出子用例實際在哪些位置被調用（「主路徑第 9 步」「分支 1a 第 4 步」） | 提醒 |
| `childBranch` 在子用例裡不存在 | 提醒 |

圍欄裡的 `DOC-…` 不算正文引用：D6 不檢查，也不加進 `related`。

## 9. 場景

一件事要好幾次請求才走完（提交、確認、到期檢查……）時，用場景寫明每次請求實際走了哪幾步。設計見 [用例可讀性](../design/usecase-readability.md)。

### 9.1 JSON

```json
{
  "scenarios": [
    { "name": "複核逾時，自動取消", "note": "參觀者確認以後，沒有人在期限內複核。",
      "requests": [
        { "name": "提交預約", "via": { "type": "http", "through": "POST /booking/v1/requests", "from": "參觀者" },
          "steps": ["1", "2"], "result": "已受理", "state": "等待參觀者確認" },
        { "name": "複核期限到了", "time": "20 分鐘後", "via": { "type": "job", "through": "checkDeadline", "from": "調度服務" },
          "steps": ["3", "3b.1", "3b.2"], "result": "名額已釋放", "state": "已取消", "done": true }
      ] }
  ]
}
```

| 欄位 | 必填 | 寫法 |
| --- | --- | --- |
| `name` | 是 | 場景名（同一用例裡不重複）、請求名；40 字以內，英文字母算半個字 |
| `time` | 否 | 什麼時候發生，例如「5 分鐘後」；原樣顯示 |
| `via` | 是 | `type`：http、rpc、mq、job、call；`through`：接口、任務或主題；`from`：誰發起，主體 ID 或純文字 |
| `steps` | 是 | 步驟編號，按順序：`"3"` 是主路徑第 3 步，`"3a.1"` 是分支 3a 的第 1 步；可以重複 |
| `result` | 是 | 這次請求返回了什麼；job、mq 寫處理結果 |
| `state` | 兩次以上請求時 | 請求結束後業務停在哪裡 |
| `done` | 否 | `true`：業務到此完結 |
| `note` | 否 | 補充說明 |

上限：10 個場景，每個 20 次請求，步驟引用合計 300 個。

### 9.2 什麼時候寫、什麼時候不寫

- 一次請求就走完的用例不用寫場景，頁面自動列出「主路徑」和每條分支。
- 先寫最能說明這個用例的場景：頁面預設顯示第一個。
- 場景只列步驟編號，步驟的內容寫在主路徑和分支裡。增刪步驟後，同一次 `PUT` 帶上改好的 `scenarios`。

### 9.3 只改場景

```bash
curl -s -X PUT "$BASE/api/v1/usecases/DOC-0005/path" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{ "etag": "…", "dryRun": true, "scenarios": [ … ] }'
```

沒傳 `scenarios` 時保留原來的，`"scenarios": []` 整節清除。`GET /usecases/{id}/path` 返回的 `scenarios` 可以原樣寫回；「場景」一節是普通文字時不返回 `scenarios`，原樣寫回也不會清掉它。

### 9.4 同一張時序圖：`GET /usecases/{id}/sequence`

| 參數 | 說明 |
| --- | --- |
| `way` | 看哪種走法。有場景時是 `s1`、`s2`…；沒有場景時是 `main`、`2a`…；兩種情況都有 `all`（只有主路徑、沒有分支時除外）。不給時取第一種；不存在時 404，訊息列出可用的 |
| `format` | `json`（默認）：`ways`、`lanes`、`requests`（每次請求的事件；剛走進一條分支的那一步帶 `cond`，是這條分支的名稱）和 `mermaid`；`mermaid`：純文字，可以貼進 Markdown；`svg`：獨立的圖片檔 |
| `expand=1` | 子用例展開到底，默認收起成一框 |
| `width`、`ids=1` | 只用於 SVG：寬度 480–2400（默認 960）；顯示主體編號 |
| `draft=1` | 看草稿（contributor）；從未發布的用例，contributor 默認就是草稿 |

### 9.5 體檢 U13、U14

| 規則 | 檢查 | 級別 |
| --- | --- | --- |
| U13 | 請求缺名稱、經、走、返回，或兩次以上請求時缺狀態；引用的步驟不存在；場景重名；超過上限；抽出子用例後還有帶問號的編號。每條帶 `scenario`、`request`、`line` | 保存時提醒；提交、發布時錯誤。標了「完結」之後還有請求，只提醒 |
| U14 | 和已發布的版本對照：場景裡的編號沒改，那一步的內容變了；原來那一步搬到別的編號時帶 `moved` | 提醒 |

欄位名、類型、編號的寫法不對時不寫入：400 `invalid_scenarios`，`error.problems` 一次列全，每條帶 `path`（例如 `scenarios[0].requests[1].steps`）。

### 9.6 示例資料

管理員在 **設定 › 知識倉庫 › 載入用例場景示例**，或管理員會話 `POST /admin/api/seed/usecases/scenarios`：沒有用例示例時先載入它（DOC-0004），再建《等待支付：付款或逾時取消》（DOC-0005），4 步主路徑、2 條分支、2 個場景。第一次 201，已經存在時 200（`created: false`）。

## 10. 錯誤碼

| 錯誤碼 | 狀態 | 含義 |
| --- | --- | --- |
| `not_usecase` | 422 | `/usecases/{id}/…` 的文檔不是用例 |
| `etag_required` | 400 | `PUT /usecases/{id}/path` 沒帶 `etag` |
| `stale_draft` | 409 | 讀取後草稿被改過；`error.current` 帶最新的 `etag`、修改人、時間，重新讀取、合併後再寫 |
| `invalid_locator` | 400 | `PUT /path` 的代碼引用格式不對（例如帶了行號） |
| `invalid_scenarios` | 400 | `scenarios` 的欄位名、類型或步驟編號寫法不對；`error.problems` 一次列全 |
| `invalid_input` | 400 / 422 | `paths` 為空、分支沒寫 `from`、`then` 不是 `end` 或步號、`body` 和 `paths` 同時給、`system` 不是主體 ID、`mark` 不認識；包含步驟同時寫了 `system` 或代碼、讀寫；`expand` 不是 0 / 1 / all；`withUsecases` 不在本版包含裡；`POST /usecases` 的 `domain` 不在規則參數的領域裡；`codeRepos` 格式不對 |
| `doc_obsolete` | 409 | 用例已廢止，不能再寫路徑 |
| `lint_failed` | 422 | 提交或發布時體檢有錯誤（含 U1–U14），`error.problems` 列出原因；一併發布的子用例體檢不過時 `error.usecase` 是它的 ID |
| `invalid_settle` | 400 | `settle` 用在不是用例的文檔上，或 `key` 不在候選裡（或已經沉澱過） |
| `secret_detected` | 400 | `codeRepos` 的地址帶密碼 |
| `unknown_subject` | 422 | `codeRepos` 的 `system` 不存在 |
| `include_broken` | 409 | 確認仍適用時子用例已廢止、不存在或還沒有發布：修訂本用例 |
| `nothing_to_confirm` | 409 | 沒有需要確認的子用例 |
| `not_published` | 409 | 本用例還沒有發布，不用確認 |
| `already_published` | 409 | `withUsecases` 裡的子用例已經發布過，修訂要單獨發布 |
| `forbidden` | 403 | 管道確認子用例仍適用 |
