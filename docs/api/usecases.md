# 經 API 寫用例、讀用例卡、反查代碼

狀態：已實作（第一期）。設計見 [代碼知識：從用例出發，按路徑積纍](../design/code-knowledge-usecases.md)。示例用「載入示例資料」再「載入用例示例」後的 `DOC-0004`（見 §7 末尾）；金鑰、`DOC-0005` 和其中的代碼路徑是虛構的。

## 1. 結論

- **用例是文檔庫裡的一種文檔**（模板 TPL-0008「用例」），發布後登記為制度客體（種類「用例」）。讀寫和發布的權限全部沿用文檔庫：讀已發布的 consumer 起，讀草稿和寫 contributor 起；用例模板允許人類貢獻者直接發布，智能體只能寫草稿、提交審閱，持有 `docs:publish` 時可以在用戶同意後代為發布（見 [經 API 發布文檔](doc-publish.md)）。
- **路徑寫在正文裡**：`## 主路徑` 是有序列表，每步一行「`N. [[S-…]]：一句話`」，下面是子項 經、代碼、讀、寫、規則、配置、說明；分支寫 `### 2a 名稱（從第 2 步）`。智能體不必拼 Markdown：`PUT /usecases/{id}/path` 收 JSON，服務端生成正文。
- **代碼引用**寫 `code://倉庫/路徑#類名.方法名`、`job://倉庫/任務名`、`page://應用/頁面#操作`、`mq://主題`，**不帶行號**。引用只進記憶體裡的索引，不登記為客體、不帶有效性；只有發布時沉澱成知識的證據，才升格為「代碼符號」客體。
- **讀**：`GET /usecases/{id}/trace` 是給智能體的用例卡（Markdown 或 JSON，三種深度）；`GET /code/lookup` 從代碼反查經過它的用例、步驟和規則。
- **沉澱**：發布時可以把路徑裡長期有效的知識寫進知識層：系統依賴、規則的代碼證據、新約束、產出關係。已有的只補證據，沒有的才新增（最高 L1）。
- 追蹤教程：`GET /prompt/tracer`（公開）。

## 2. 端點

全部在 `/api/v1` 下，回應格式不變：`{ data, commit?, warnings?, problems? }`。

| 方法 | 路徑 | 角色 | 用途 |
| --- | --- | --- | --- |
| GET | `/usecases?q=&folder=&subjectId=&state=&limit=&cursor=` | consumer | 用例列表，等於 `GET /docs?template=TPL-0008`，每項多一個 `usecase`（步數、分支數、未追蹤和推測的步數、經過的系統）。`state` 是 `untraced`（主路徑還沒有步驟或有〈未追蹤〉的步驟）、`草稿`、`待審`、`已發布`；contributor 起包含草稿 |
| POST | `/usecases` | contributor | 建立用例草稿：`POST /docs` 的簡寫，模板固定為用例。多一個 `domain`：給了就放在那個領域文件夾下的 `用例`（例如 `PUR` → `採購/用例`）；領域文件夾和 `用例` 子文件夾不存在時自動建立 |
| GET | `/usecases/{id}/trace?depth=summary\|path\|full&format=json\|md&draft=1` | consumer（`draft` 要 contributor） | 用例卡 |
| GET | `/usecases/{id}/path?draft=1` | consumer（`draft` 要 contributor） | 路徑的 JSON（和 PUT 的格式相同）、`etag`、`stats`；還沒發布的用例，contributor 默認讀草稿 |
| PUT | `/usecases/{id}/path` | contributor | JSON → 草稿的路徑章節；必須帶 `etag`；`dryRun: true` 只返回生成的 Markdown、體檢和改動的章節 |
| POST | `/usecases/preview` | contributor | `{ body }` → 解析好的路徑和概況（編輯器的「路徑解析」用），不寫入 |
| GET | `/usecases/{id}/settle?side=draft\|pub` | contributor | 發布時可以沉澱的知識（候選），不寫入 |
| GET | `/code/lookup?locator=` / `?repo=&path=` / `?q=` | consumer（`drafts=1` 要 contributor） | 反查：一個引用、一個文件或目錄、或按名稱搜索 |
| GET | `/code/repos` | consumer | 登記的代碼倉庫、各自被多少用例引用；`unregistered` 是被引用了但沒有登記的倉庫名 |
| GET | `/code/object?locator=` | consumer | 這個引用是否已升格為代碼符號客體 |

現有端點只加欄位：

- `GET /docs/{id}`：用例文檔多一個 `usecase`（解析好的路徑，步驟上的主體、客體、代碼引用已展開）。
- `GET /subjects/{id}`、`GET /subjects/{id}/context`：多一個 `usecases`，經過這個主體的用例（哪一步、什麼角色：執行、調用方、讀、寫、規則、配置、所屬流程）。
- `GET /resolve?text=`：多一個 `code`，文字裡的類名、方法名對到已升格的代碼符號、表字段、數據表客體和綁定它們的主體。
- `POST /docs/{id}/publish`：多一個 `settle`（要沉澱的候選 `key` 數組）；`dryRun` 的回應多一個 `settleCandidates`，發布回應多一個 `settled`。
- `GET /prompt?role=tracer`、`GET /prompt/tracer`：代碼追蹤教程。消費教程多一節「代碼知識」，寫作教程多一節「代碼追蹤（用例）」。
- `PUT /config`（規則參數，限管理員）：`codeRepos`、`codeWeb`，見 §7。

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

### 3.2 寫路徑

先讀 `etag`：

```bash
curl -s "$BASE/api/v1/usecases/DOC-0005/path" -H "Authorization: Bearer $KEY"   # 記下 data.etag
```

再寫。`paths` 的第一條是主路徑，其餘是分支（要寫 `from`：從主路徑第幾步分出；`id` 不寫時自動編成 `3a`、`3b`）。給了的 `overview`、`preconditions`、`constraints`、`unknowns`、`changes` 整節替換，沒給的章節不動。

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

`dryRun` 的回應：`markdown`（生成的正文）、`stats`（步數、分支數、代碼引用數 `codeRefs`、也出現在其他用例裡的 `reused` 和複用率 `reuseRate`、已登記為客體的 `registered`）、`changedSections`、`paths`（解析結果）和 `problems`（按提交的標準體檢）。去掉 `dryRun` 再發一次就寫入草稿，回應帶新的 `etag`。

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
| U2 | 分支標題寫成「2a 名稱（從第 2 步）」且第 2 步存在；子項的鍵認識；「經」以 http、rpc、mq、job、call 開頭 | 錯誤（「經」是提醒） |
| U3 | 代碼引用格式正確、不帶行號；倉庫已在 `codeRepos` 登記（一個都沒有登記時只提醒一次） | 錯誤 |
| U4 | 每步有代碼引用，或標〈推測〉〈未追蹤〉 | 提醒 |
| U5 | 主路徑超過 15 步 | 提醒 |
| U6 | 換了執行系統卻沒寫「經」 | 提醒 |
| U7 | 正文裡貼了大段代碼 | 提醒 |

## 4. 讀用例卡

```bash
curl -s "$BASE/api/v1/usecases/DOC-0004/trace?format=md" -H "Authorization: Bearer $KEY"
```

| `depth` | 內容 |
| --- | --- |
| `summary` | 名稱、參與者、入口、目標、結果、所屬流程、可信度（版本、審閱人、下次複審、步數、未追蹤和推測的數量）、引用寫法 `cite` |
| `path` | 加上 `paths`：每一步的系統、經、代碼引用（帶網頁鏈接、升格的客體）、讀寫、規則、配置 |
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

管理員在後台 **規則參數 › 代碼倉庫** 登記，或 `PUT /api/v1/config`（限管理員）：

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

## 8. 錯誤碼

| 錯誤碼 | 狀態 | 含義 |
| --- | --- | --- |
| `not_usecase` | 422 | `/usecases/{id}/…` 的文檔不是用例 |
| `etag_required` | 400 | `PUT /usecases/{id}/path` 沒帶 `etag` |
| `stale_draft` | 409 | 讀取後草稿被改過；`error.current` 帶最新的 `etag`、修改人、時間，重新讀取、合併後再寫 |
| `invalid_locator` | 400 | `PUT /path` 的代碼引用格式不對（例如帶了行號） |
| `invalid_input` | 400 / 422 | `paths` 為空、分支沒寫 `from`、`system` 不是主體 ID、`mark` 不認識；`POST /usecases` 的 `domain` 不在規則參數的領域裡；`codeRepos` 格式不對 |
| `doc_obsolete` | 409 | 用例已廢止，不能再寫路徑 |
| `lint_failed` | 422 | 提交或發布時體檢有錯誤（含 U1–U7），`error.problems` 列出原因 |
| `invalid_settle` | 400 | `settle` 用在不是用例的文檔上，或 `key` 不在候選裡（或已經沉澱過） |
| `secret_detected` | 400 | `codeRepos` 的地址帶密碼 |
| `unknown_subject` | 422 | `codeRepos` 的 `system` 不存在 |
