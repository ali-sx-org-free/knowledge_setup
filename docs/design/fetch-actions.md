# 取值 Action：讓問答讀到實時數據

設計稿 v1 · 2026-12-20 · **狀態：第一期已實作**（文中的圖是實作後的後台截圖）

v1：你 review 後定案。§17 第 1 條改為**直接把校驗 Action 的種類改成取值**（§9 已按此改寫），其他按推薦。

實作對照：數據模型 `src/store/fetch-spec.js`、`src/store/rpa.js`；取值服務 `src/services/fetch.js`；執行 `src/services/executions.js`；問答 `src/services/ask.js`；轉換 `src/services/fetch-convert.js`；API `src/api/v1.js`；後台 `web/assets/fetch.js`。測試在 `test/fetch.test.js`、`test/fetch-rpa.test.js`、`test/fetch-ui.test.js`。

你想讓問答能實時讀取數據，和已經積纍的知識、文檔一起組成動態的答案；也想把現有的 RPA Action 轉成取值 Action。本文是方案，已定案的決定見 §17。

核對所依據的版本：知識庫 `ali-sx-org-free/knowledge_setup` `main` @ `b580fde`（v0.11.0）。RPA 接入的設計見 [rpa-integration.md](rpa-integration.md)（下文簡稱「RPA 設計」）。這次沒有讀 RPA 倉庫，場景契約按 RPA 設計 §2.1 和知識庫自帶的模擬 RPA（`scripts/rpa-demo.js`）描述。

示例用的 ID：

- 「載入示例資料」後的真實 ID：`S-INV-0012` 可售庫存、`A-0001`（口徑，L0）、`A-0003`（負數按 0 展示，L1）、`A-0004`（舊口徑，E1）、`ACT-0004` 查詢可售庫存、`O-0005` 上海一號倉、`FILE-0001`《倉庫代碼對照表》、`DOC-0001`《庫存口徑定義》。
- `npm run demo:rpa` 裡的 RPA 管道 `P-0005` 和 Action `ACT-0006`～`ACT-0027`，它們仿照你實際的 DMS 查詢場景。
- 為了說明而虛構的：取值 Action `ACT-0031`～`ACT-0034`、主體 `S-PLN-0002` 補貨單、客體 `O-0010`（replenish_order）和 `O-0011`（order_sku）、補貨單號 `RO…`、補貨單表的欄位和狀態碼、`A-0042`、`DOC-0006`《補貨作業 SOP》。
- 實作後的演示環境（`npm run demo:rpa`）裡有對應的資料：取值 Action `ACT-0028`「按補貨單號查狀態」、`ACT-0029`「按補貨單號查明細」，主體 `S-PLN-0001` 補貨單，客體 `O-0010`、`O-0011`，補貨單 `RO2026121800012` 等（模擬 DMS 的數據在 `scripts/mock-dms.js`）。

## 0. 一頁摘要

- **取值 Action 已經有雛形，但實際用不起來。** 模型裡本來就有「取值」，問答第 2 步也會調用它。但它只支持 HTTP 管道，只能返回一個數字，要寫 JSON 才能註冊，問答也只靠關鍵詞判斷要不要取值。你實際能接到內部系統的通道是 RPA（DMS 查詢），而 RPA 管道現在只收校驗 Action。
- **補上 RPA 取值。** 取值 Action 沿用校驗 Action 的那一套：同樣的管道、場景版本鎖定、只讀確認和異步執行。不同的是，調用者可以傳參數（例如補貨單號），結果直接返回給提問的人，不寫回知識，也不進 Git。
- **參數化 SQL。** DMS 的 SQL 查詢場景接受一整段 SQL。取值 Action 裡存的是一段 SQL 模板，問題裡的參數只能填進 `{input.x}` 的位置。知識庫先按格式檢查參數，再把它轉成 SQL 字面量。查詢本身由負責人審閱，調用者改不了。
- **結果有結構。** 結果可以是單值、一條記錄或一張表格，每個欄位都有名稱、單位和說明。狀態碼、倉庫代碼這類代碼，用已有的靜態知識翻譯成名稱（寫在 Action 裡的對照，或者 CSV 附件）。問題裡的「上海二號倉」也用同一張 CSV 換成 `SH02`。**靜態知識給動態數據提供口徑和詞典，這是動態答案的關鍵。**
- **問答先規劃，再取值。** 候選有兩種：命中主體的取值 Action，以及問題裡出現了它的參數格式的 Action（例如問題裡只有一個補貨單號）。配置了模型時由模型挑選、抽參數，沒有模型時按規則打分。一次問答最多取 3 個，其中 RPA 最多 2 個。缺參數時返回可選值，讓人點選。
- **慢的不擋快的。** 一次 RPA 運行要幾十秒到兩分鐘。`/ask` 預設最多等 20 秒；沒等到就先返回靜態部分，狀態是 `fetching`，取到值後再組織完整答案。後台和智能體輪詢即可。同一組參數 60 秒內直接複用上次的結果。
- **答案怎麼組成。** 實時值放在最前面，寫明取值時間和來源；口徑、規則等知識照舊按層級標註；最後附上 SOP 等文檔原文。實時值的引用寫成〔ACT-0031·實時·12-20 10:32〕，沒有層級。取不到就說取不到，不拿文檔裡的示例數字頂替。沒有取值 Action 的動態問題，記成知識缺口「缺取值 Action」。
- **現有 RPA 校驗 Action 直接改種類。** 同一個 Action 從校驗改成取值，保留管道、場景、鎖定的版本、定位、固定值和「等於」守衛，只讀確認要重做。知識裡引用它的校驗記錄不改，但這些綁定以後要另配校驗 Action 才能續期，轉換前會列出影響。「查詢表結構」這類可以一鍵轉換。「生產取樣」這類要把固定的 SQL 改寫成帶參數的查詢：編輯器會預填原來的 SQL，試取值一次後，從返回的列裡挑要返回的欄位。兩類都可以批量處理。

---

## 第一部分：現狀

### 1. 想要的動態問答

| 問題 | 現在（已在本地實測） | 想要 |
| --- | --- | --- |
| 補貨單 RO2026121800012 現在什麼狀態？ | 問題裡沒有主體名稱，只有一個單號，問答找不到取值 Action，答「知識庫未收錄」 | 經 DMS 查補貨單表：「已下發，發往上海一號倉，09:41 更新」；再附上「已下發」的含義和 SOP 的下一步 |
| 上海一號倉的可售庫存怎麼算，SKU-123 現在還有多少？ | 問題裡有「怎麼算」，被判成定義題，**沒有取值**；答案附上了 DOC-0001 §示例 裡「可售庫存為 75」，那是文檔裡的示意數字 | 實時值 + 口徑 `A-0001` + 負數按 0 展示 `A-0003`，並說明文檔裡的數字只是示意 |
| SKU-123 在上海二號倉還有多少可售？ | 上海二號倉沒有登記成物理客體，取不到倉庫參數，返回 need_inputs，只有一句話，沒有可選值 | 從 `FILE-0001` 查到 `SH02` 後取值；缺參數時列出 6 個倉讓人點選 |
| 上海一號倉今天還有幾張補貨單沒上架？ | 無法回答：取值只能返回一個值 | 用 SQL 的 `COUNT` 或表格回答，附前 10 張的單號 |
| replenish_order 表有沒有 warehouse_code 字段？ | 只有校驗 Action 能讀表結構，讀到的建表語句只用來判定「表存在」 | 把「查詢表結構」轉成取值 Action，直接讀出字段 |

### 2. 現在已經有什麼（已核對代碼）

| 能力 | 現狀 | 依據 |
| --- | --- | --- |
| 「取值」這個概念 | Action 的兩個種類之一，定義是「實時讀取客體的當前值，供智能體回答」 | `src/store/model.js` 的 `ACTION_KINDS` |
| 執行 | `fetchValue`：檢查權限和入參，經 http / mock 管道同步請求，按 `output.path` 取出一個值 | `src/services/actions.js` |
| 問答 | 第 2 步：問題符合 `DYNAMIC_RE` 而且不是定義題時，對命中主體的綁定客體上掛的**每一個**取值 Action 抽參數並調用；缺參數返回 `need_inputs` | `src/services/ask.js` |
| 參數抽取 | 用入參的 `pattern` 在問題裡找；`fromObjects` 把物理客體的名稱換成定位（上海一號倉 → SH01）；配置了模型時讓模型補 | `extractInputs`、`llmExtractInputs` |
| 答案 | 規則模板寫一行「實時取值：…＝ 222件。來源：…」；給模型的規則 3 是「動態值只能用 realtime」 | `templateAnswer`、`llmAnswer` |
| API | `POST /actions/{id}/invoke` | `src/api/v1.js` |
| 示例 | `ACT-0004` 查詢可售庫存（SKU，倉庫），經示意管道返回隨機數 | `src/seed/inventory.js` |
| 文檔體檢 | D8：文檔裡在動態值旁邊寫了具體數字時提醒 | `src/services/doc-lint.js` |

### 3. 差在哪

| # | 問題 | 依據 | 影響 |
| --- | --- | --- | --- |
| 1 | RPA 管道不收取值 Action | `normalizeRpaAction` 第一行就拒絕；`execute` 對 rpa 管道拋 `async_only`；執行服務只有 `kind: 'validate'` | 你能接到內部數據的通道只有 RPA，所以實際上一個取值 Action 都建不起來 |
| 2 | 只能返回一個值 | `output.path` 取一個值 | 問補貨單狀態要返回狀態、倉庫和更新時間；問還有幾張沒上架要返回表格 |
| 3 | 註冊只能寫 JSON | 分步驟編輯器只給 RPA 校驗用，取值只能點「新增 Action（JSON）」 | 負責人要先學會模板語法 |
| 4 | 要不要取值只靠關鍵詞判斷 | `DYNAMIC_RE`；條件是 `intents.dynamic && !intents.definition` | 「怎麼算，現在還有多少」不取值；「這張單到哪了」不觸發 |
| 5 | 不挑，全部調用 | `for (const a of card.actions.filter(x => x.kind === '取值'))` | 一個主體掛了 5 個取值 Action，就調用 5 次；RPA 不能這樣用 |
| 6 | 問題裡只有單號時找不到 Action | 候選只來自命中的主體 | 用單號問狀態是最常見的動態問題 |
| 7 | 參數詞典只有物理客體 | `fromObjects` | `FILE-0001` 已經有 6 個倉的代碼，卻用不上；缺參數時也不給可選值 |
| 8 | 動態答案丟掉了文檔，或者用錯了文檔 | 取到值時不附文檔；沒取值時，文檔裡的示意數字被當作補充原文 | 第 1 節第 2 題 |
| 9 | 沒有記錄、快取和限流 | `fetchValue` 不留記錄 | 不知道誰查了什麼；同一個問題會重複觸發 |
| 10 | 缺取值 Action 時悄悄退回靜態知識 | 不記缺口 | 負責人不知道該建哪些取值 Action |
| 11 | 後台把實時取值直接印成 JSON | 問答測試的「實時取值」面板 | 看不出取到了什麼 |

---

## 第二部分：設計

### 4. 設計原則

1. **動態值只讀，不存。** 取到的數據返回給提問的人，不寫進知識倉庫。本地的取值記錄只保留 24 小時的數值（§6.5）。
2. **查詢由負責人審閱，調用者只能填參數。** SQL、場景和請求路徑都在 Action 裡審閱並鎖定。問題裡的內容只能進入宣告過格式的參數位。
3. **一份契約，三處使用。** 問答、智能體 API 和後台的試取值，用的是同一份入參說明和返回欄位說明。
4. **實時值和知識分開標註。** 實時值沒有層級，標註取值時間和來源；知識照舊按層級標註。
5. **靜態知識給動態數據當詞典和口徑。** 名稱換代碼、代碼換名稱、指標的口徑和規則，都來自已有的知識和附件。
6. **慢的不擋快的。** RPA 取值是異步的，靜態部分先回答。
7. **取不到就說取不到。** 不用存儲的值、文檔裡的數字或模型的常識頂替。

### 5. 取值 Action 和校驗 Action

|  | 校驗 | 取值 |
| --- | --- | --- |
| 目的 | 證明一條知識（客體存在、內容一致） | 回答一個問題 |
| 參數從哪裡來 | 只來自客體定位和固定值 | 另外可以有調用者入參，例如問題裡的單號、倉庫 |
| 結果 | 判定 pass / mismatch，寫回有效性（一次 Git 提交） | 返回數據給調用者，不寫 Git |
| 守衛 `expect` | 全部通過才算 pass | 全部通過才返回數據，用來防止查錯庫、查錯環境 |
| 誰發起 | 人點「校驗」、定期校驗 | 問答、智能體、後台的試取值 |
| 預設權限 | contributor | consumer（§17 第 2 條） |
| 記錄 | 執行記錄 | 同一套執行記錄，`kind: 'fetch'` |

一個場景可以同時支撐一個校驗 Action 和一個取值 Action，RPA 設計 §4 本來就是這樣定義的。

### 6. 數據模型

#### 6.1 Action（RPA · SQL 場景）`knowledge/actions/ACT-0031.yaml`

```yaml
id: ACT-0031
name: 查詢補貨單狀態
kind: 取值
pipelineId: P-0005
description: 按補貨單號讀補貨單的狀態、發往的倉和最後更新時間
objectKinds: [數據表]
permission: consumer
enabled: true
rpa:
  sceneId: tech-dms-sql-query
  revision: 6
  contentHash: "…"
  loginRole: dev4dms
  sqlInput: sql                   # 這個場景入參是 SQL 文本，按 §6.3 檢查和渲染
  inputs:                         # 場景入參 ← 來源（比校驗多了 {input.x}）
    databasePrefix: "{locator.databasePrefix}"
    environment: 生产
    databaseType: 物理库
    sql: |
      SELECT order_no, status, warehouse_code, gmt_modified
      FROM {locator.table}
      WHERE order_no = {input.orderNo}
      LIMIT 5
locator:
  pattern: '^(?<databasePrefix>[^.\s]+)\.(?<table>[^.\s]+)$'
  example: adb_wdk_scm_dpartner.replenish_order
inputs:                           # 調用者入參：沿用 HTTP 取值的欄位，再擴充
  - name: orderNo
    label: 補貨單號
    type: string
    required: true
    pattern: 'RO\d{13}'
    example: RO2026121800012
result:
  shape: record                   # value | record | table
  table: { columns: columns, rows: rows }   # 從哪兩個出參讀列名和行
  maxRows: 5
  primary: status                 # 一句話回答時用的主值
  fields:
    - { name: order_no, label: 補貨單號 }
    - name: status
      label: 狀態
      codes: { "10": 待審核, "20": 已審核, "30": 已下發, "40": 已上架, "90": 已取消 }
    - name: warehouse_code
      label: 倉庫
      lookup: { file: FILE-0001, key: 倉庫代碼, show: 倉庫名稱 }
    - { name: gmt_modified, label: 最後更新, type: datetime, observedAt: true }
answers:                          # 問答說明：這個 Action 能回答什麼
  questions:
    - 補貨單 RO2026121800012 現在什麼狀態？
    - 這張補貨單發到哪個倉了？
  keywords: [補貨單, 狀態, 進度, 到哪]
check:
  expect:                         # 守衛：出參對不上就不返回數據
    - { output: databaseName, equals: "{locator.databasePrefix}" }
    - { output: environment, equals: 生产 }
cacheSec: 60
review: { readOnly: true, by: owner-xxx, at: "…" }
```

說明：

- **沿用**：`rpa`（場景、版本、內容雜湊、登入角色、入參映射）、`locator`、`check.expect`、`review`、`permission`、`enabled`。
- **新增**：`rpa.sqlInput`、`result`、`answers`、`cacheSec`，以及從校驗轉來時的 `convertedFrom`。`inputs[]` 沿用 HTTP 取值已有的欄位，再加上 `type`、`enum`、`example`、`from`。舊的 `output: {path, unit, label}` 照常讀取，等於只有一個欄位的 `result: {shape: value}`。
- **取值 Action 不需要** `evidence`（不寫證據）和 `schedule`。
- **模板變量**：`{input.x}`（調用者入參）、`{locator.x}`、`{object.locator}`、固定值。校驗 Action 仍然不接受 `{input.x}`（RPA 設計 §6.2）。
- **場景入參可以是陣列和對象**，也可以限定允許的組合（`rpa.combinations`）：代入規則、上限、只讀確認和退回舊版的限制見[結構化場景入參](../api/structured-inputs.md)。
- **調用者入參可以是對象、陣列和長文字**：契約、上限、遮蔽和退回舊版的限制見[原生入參](../api/input-contracts.md)。
- **配置雜湊**（RPA 設計 §6.2）把 `inputs`、`result` 也算進去，執行期間 Action 被改了就丟棄結果。

#### 6.2 調用者入參

| 來源 | 寫法 | 例子 | 缺的時候 |
| --- | --- | --- | --- |
| 問題 | `pattern`（預設來源） | 補貨單號 `RO\d{13}`、SKU `SKU-\d+` | `need_inputs`，讓人填 |
| 客體 | `from: { objects: 物理 }`（就是現有的 `fromObjects`） | 「上海一號倉」→ `O-0005` 的定位 `SH01` | 列出可選的客體 |
| 附件查表 | `from: { file: FILE-0001, match: [倉庫名稱, 倉庫代碼], value: 倉庫代碼 }` | 「上海二號倉」→ `SH02`；直接寫 `SH02` 也認 | 列出 CSV 裡的可選值（最多 50 個） |
| 可選值 | `enum`，可以帶 `labels` | 環境：生产 / 预发 | 列出可選值 |
| 預設 | `default` | 日期預設今天 | 用預設值，答案裡寫明 |
| 客體範圍 | 不是調用者入參，寫 `{locator.x}` | 表名來自 Action 掛的那個客體 | — |

檢查（保存時和每次調用時）：

- 每個調用者入參都要有 `pattern` 或 `enum`，或者來自客體、附件（R9，§8.3）。只寫了 `type: string` 的入參，Action 不能啟用。
- 調用時：`pattern` 要整段匹配，`enum` 要精確相等，客體和附件要查得到。模型抽出的值也要過同樣的檢查；既沒在問題裡出現、也不在可選值裡的值一律丟棄。
- 類型：`string`、`integer`、`number`、`boolean`（`true` 或 `false`）、`date`（`2026-12-20`，也認「今天」「昨天」，按服務端時區換算）、`list`（逗號分隔，最多 50 個，每個都要過 `pattern`）。
- 附件查表只讀已發布的版本。附件出了新版本，下一次調用就用新版本，不用改 Action。

#### 6.3 SQL 模板

1. **`rpa.sqlInput` 指出哪個場景入參是 SQL。** 它的值是一段模板，保存時檢查：
   - 只有一條語句，以 `SELECT` 或 `WITH` 開頭；
   - 在字串和註釋之外，不出現 `INSERT`、`UPDATE`、`DELETE`、`REPLACE`、`MERGE`、`CREATE`、`ALTER`、`DROP`、`TRUNCATE`、`GRANT`、`CALL`、`LOAD`、`INTO OUTFILE`、`FOR UPDATE`；
   - 結尾有 `LIMIT n`，而且 `n` 不大於 `result.maxRows`。沒有 LIMIT 時拒絕保存，不自動補上，免得悄悄改變查詢的意思。
2. **`{input.x}` 只能放在值的位置，由知識庫轉成字面量。** 字串變成 `'…'`（內部的單引號加倍，含反斜線或控制字元的拒絕）；數字檢查後原樣寫入；日期寫成 `'2026-12-20'`；列表寫成 `('A','B')`。模板裡**不要**自己加引號：要寫 `WHERE order_no = {input.orderNo}`，寫成 `'{input.orderNo}'` 保存時會報錯。
3. **`{locator.x}` 和 `{object.locator}` 可以放在表名的位置。** 它們來自負責人登記的客體，渲染時要符合 `^[A-Za-z0-9_]+$`，不符合就拒絕。
4. **調用者看不到、也改不了 SQL。** 渲染後的 SQL 記在取值記錄裡，方便排查。
5. **另外兩道保障：** 場景本身只接受單條只讀 SQL，並核對提交的 SQL（見場景說明）。再往下是 RPA 的領域隔離和 DMS 帳號自己的權限，建議給這個場景用只讀的 DMS 帳號（RPA 設計 §10）。

為什麼用 SQL 模板，而不是每種查詢錄一個 RPA 場景：你已經有通用的 DMS SQL 查詢場景，並且審閱、發布過了。如果每加一種問題都要在 RPA 錄製、審閱、發布一次，建一個取值 Action 要好幾天；用 SQL 模板，負責人在知識庫裡寫 SQL、試取值、確認只讀，十分鐘就能完成。業務場景（例如「補貨單-查詢詳情」）照樣可以直接用，兩種方式並存（§17 第 4 條）。

#### 6.4 返回結果

| 形狀 | 什麼時候用 | 從哪裡取 | 答案裡怎麼寫 |
| --- | --- | --- | --- |
| `value` | 一個數或一個狀態 | HTTP：`output.path`；RPA：一個出參；SQL：第一行第一列 | 一句話 |
| `record` | 一個對象的幾個欄位 | HTTP：一個對象；SQL：第一行 | 一句話，加欄位列表 |
| `table` | 多行 | HTTP：陣列；SQL：`columns` + `rows` | 摘要，加最多 10 行的表格 |

欄位的屬性：`name`、`label`、`type`（string / number / integer / date / datetime / text）、`unit`、`codes`（寫在 Action 裡的代碼對照）、`lookup`（從 CSV 附件把代碼換成名稱）、`private`（返回給調用者，但不交給模型）、`observedAt`（這一列是數據本身的時間）。

- **欄位白名單。** 只返回 `fields` 裡宣告的欄位；`SELECT *` 多出來的列直接丟掉。
- **行數上限。** `maxRows` 預設 20，上限 200。超過時標 `truncated: true`，並寫出 `rowCount`。
- **查無資料是有效的答案。** 表格返回 0 行時，答案寫「查無資料」，和「取值失敗」分開。
- **守衛不符時不返回任何數據。** 例如 `environment` 不是 `生产`，記為失敗，原因 `expect_failed`。
- **零行時場景可能連表頭也不返回。** 有逐列守衛（`columns.0` 等於某個列名）的查詢，要把場景登記為 SQL 表格場景，才不會把查無資料判成失敗，見 §6.6。

問答和 API 裡的一條實時取值：

```json
{
  "actionId": "ACT-0031",
  "name": "查詢補貨單狀態",
  "state": "done",
  "inputs": { "orderNo": "RO2026121800012" },
  "shape": "record",
  "fields": [
    { "name": "order_no", "label": "補貨單號" },
    { "name": "status", "label": "狀態" },
    { "name": "warehouse_code", "label": "倉庫" },
    { "name": "gmt_modified", "label": "最後更新", "type": "datetime" }
  ],
  "record": { "order_no": "RO2026121800012", "status": "30", "warehouse_code": "SH01", "gmt_modified": "2026-12-20 09:41:12" },
  "display": { "status": "已下發", "warehouse_code": "上海一號倉" },
  "primary": { "field": "status", "text": "已下發" },
  "rowCount": 1,
  "truncated": false,
  "fetchedAt": "2026-12-20T02:32:05Z",
  "observedAt": "2026-12-20T01:41:12Z",
  "cached": false,
  "source": { "pipeline": "RPA（生產）", "type": "rpa", "runId": "tech-dms-sql-query-20261220-103158-a1b2c3", "portalUrl": "http://rpa.internal:8080/runs/…" },
  "executionId": "EX-20261220-7c1e0a",
  "cite": "〔ACT-0031·實時·12-20 10:32〕"
}
```

舊的 `value`、`unit`、`label` 三個欄位照樣返回（`value` 是主值），已經在用 `/actions/{id}/invoke` 的調用方不用改。

#### 6.5 取值記錄、快取和限流

取值複用 RPA 校驗的執行服務（`src/services/executions.js`），記錄存在 `DATA_DIR/executions/`，不進 Git。

| | 校驗 | 取值 |
| --- | --- | --- |
| `kind` | `validate` | `fetch` |
| 目標 | 條目、客體 | 客體（Action 掛在哪個客體上，可以為空）、調用者入參 |
| 判定 | pass、無法判定 | ok、失敗（原因沿用 RPA 設計 §8.4 的原因碼）、查無資料 |
| 寫回 | pass 時寫回有效性 | 不寫回；`result` 存在記錄裡 |
| 防雙擊 | 同一個（條目, Action）沒結束就返回同一個執行 | 同一個（Action, 入參）沒結束就共用同一個執行 |
| 額外記下 | — | `askId`、調用者、渲染後的 SQL、行數 |
| 保留 | 180 天 | 數值保留 24 小時（`KNOWLEDGE_FETCH_KEEP_HOURS`），之後只留行數和欄位名；記錄本身保留 180 天 |

- **HTTP 取值也記錄。** 同步執行，直接以 `done` 落盤，這樣所有取值都有審計。
- **快取。** 存在記憶體裡，鍵是（Action, 配置雜湊, 入參）。`cacheSec` 預設 60，0 表示關閉，上限 3600。服務重啟後清空。答案裡會寫明「60 秒內的取值結果，取於 10:32:05」。
- **限流。** 每把金鑰對每個 Action，每分鐘最多 `limits.perMinute` 次，RPA 預設 20、HTTP 預設 120，超過返回 429 `rate_limited`。管道的 `maxConcurrent` 照舊生效（RPA 設計 §6.1）。

#### 6.6 SQL 表格協議：分清「查無記錄」和「查詢失敗」

有些 SQL 場景查不到記錄時，`rows` 和 `columns` 都是 `[]`。Action 如果用 `columns.0`、`columns.1` 核對列名，這時沒有列名可比，正常的空集會被判成 `expect_failed`。負責人把場景登記為 SQL 表格場景之後，知識庫就能分清兩者。

**登記。** 在 RPA 管道的 `rpa.sqlTableScenes` 列出場景 ID（後台「管道」→「編輯」），每個場景登記一次，已有的 Action 不用重存。登記的意思是確認這個場景：

- `rowCount` 是本次返回的行數，等於截斷前的 `rows.length`，不是總量；
- `rows` 是二維陣列，每行和表頭一樣寬；
- 零行時可以省略表頭內容，但 `columns`、`rows`、`rowCount` 三個出參都要在。

`rowCount` 是總量、`rows` 只是其中一頁的場景**不要**登記，否則有數據時會判成 `result_invalid`。

**為什麼要登記，不從契約推斷。** 場景契約的出參只有型別和說明文字，沒有地方寫上面這幾條；同樣叫 `rowCount`，有的場景給的是總量。按說明文字猜，或按 `rowCount: integer` 推斷，都會誤傷分頁的場景。

**什麼時候適用。** 全部滿足才適用：取值 Action、宣告了 `rpa.sqlInput`、`result.shape` 是 `table`、場景已登記，而且審閱版本的契約裡 SQL 入參是 `string`、`columns` 和 `rows` 對應的出參是 `array`、`rowCount` 是 `integer`（或 `number`）。登記在受理時記進執行記錄的 `tableProtocol`，契約在派發前核對，結果寫在同一處（`confirmed`；對不上時 `missing` 列出是哪些）。判定只看這份記錄，受理之後再改管道不影響它。其他情況，包括校驗 Action、HTTP、單值和記錄型結果、沒登記的場景、升級前受理的執行，判定和原來一樣。

**判定順序。**

1. 運行狀態、版本和內容雜湊：不對就按原來的原因失敗，附帶空陣列也一樣。
2. 原始表格的結構（在轉型、挑欄位、截斷之前）：三個出參都在、型別正確、`rowCount` 等於 `rows.length`、有行就有表頭、每行和表頭一樣寬。不符是 `result_invalid`，說明只寫位置和數量。
3. 守衛：`rowCount` 是 0，`rows` 和 `columns` 都是 `[]` 時，這一次不比「`columns.<序號>` 等於固定值」的規則。其他規則照樣要滿足，包括庫名、環境、實例、`nonEmpty`，以及引用了 `{locator.x}`、`{object.x}`、`{input.x}` 的列名。只要有表頭，零行也要完整核對列名。
4. 整理結果：零行是 `empty`，有行是 `ok`。

**退回舊版。** 舊版不認識 `sqlTableScenes`，會忽略它（用舊版後台編輯那條管道會把它去掉），執行記錄裡的 `tableProtocol` 也會被忽略，數據不用遷移。但舊版會再把空表頭的空集判成 `expect_failed`，所以退回之前，先把靠這個協議工作的逐列守衛改回只核對行數。

### 7. 問答怎麼用取值

#### 7.1 流程

```
問題
 │ 1 解析術語（不變）
 │ 2 取值規劃：候選 → 挑選 → 參數 ────────→ 缺參數：need_inputs（帶可選值和靜態部分）
 │ 3 取值：HTTP 並行同步；RPA 派發，最多等 wait 秒 ─→ 沒等到：fetching（先給靜態部分）
 │ 4 組織答案：實時值 + 知識（按層級）+ 文檔原文
 │ 5 取不到就說取不到；沒有取值 Action 的動態問題記缺口
 ▼
答案
```

#### 7.2 候選

- **命中主體的取值 Action（現有路徑）。** 命中主體包括別名解析、模糊匹配和模型選出的主體；取的是它們綁定客體上掛的、已啟用的取值 Action。
- **格式命中。** 問題裡有一段文字整段符合某個取值 Action 必填入參的 `pattern`（例如 `RO2026121800012` 符合 `RO\d{13}`），這個 Action 也成為候選。它掛的客體所綁定的主體也加入命中主體，用來帶出口徑和規則。為了避免誤命中，只有帶固定前綴、或者至少 6 個字元的格式才參與。
- **權限。** 調用者沒有權限時（不滿足 Action 的 `permission`，也沒有[單獨授權](../api/fetch-grants.md)），不列入候選，答案裡也不提是哪個 Action。

#### 7.3 挑選

**配置了模型（OpenRouter）時：** 把候選目錄（名稱、說明、能回答的問題、入參和可選值、返回欄位）連同問題交給模型，模型返回 `[{actionId, inputs, reason}]`，最多 3 個。服務端逐個檢查：Action 必須在候選裡，參數要過 §6.2 的檢查。模型判斷不需要取值時就不取。

**沒有模型，或模型調用失敗時，按規則：**

先看要不要取值：問題有動態信號（現有的 `DYNAMIC_RE`，加上「到哪」「進度」「有沒有」「哪些」），或者有格式命中，才往下走。再給每個候選打分：

| 信號 | 分數 |
| --- | --- |
| 每找到一個必填入參（格式命中、客體、附件） | +3 |
| 問題裡每出現一個 `answers.keywords` | +2 |
| 和 `answers.questions` 每重合 3 個雙字詞 | +1 |

取分數不低於 4 的前 3 個。都不到 4 時取第一名；參數不全就返回 `need_inputs`。

- **定義題不再擋住取值。** 「怎麼算，現在還有多少」兩部分都回答。
- **一次問答最多調用 3 個取值 Action，其中 RPA 最多 2 個**（`KNOWLEDGE_ASK_MAX_FETCH`、`KNOWLEDGE_ASK_MAX_RPA`）。

#### 7.4 缺參數

`need_inputs` 的每個參數帶上 `options`（來自 `enum`、客體或附件，最多 50 個）和 `example`。後台顯示成下拉選單；智能體帶上 `inputs` 重問：

```json
{ "question": "SKU-123 還有多少可售？", "inputs": { "ACT-0004": { "warehouse": "SH02" } } }
```

平鋪的寫法 `{ "warehouse": "SH02" }` 照舊支持，對所有候選生效。`need_inputs` 也附上靜態部分的答案，現在只有一句「請補充參數」。

#### 7.5 等待

- `/ask` 新增 `wait`（秒，0～60，預設 20）。HTTP 取值受管道的 `timeoutMs` 約束，通常用不到等待。
- 全部在 `wait` 內完成：照常返回 `answered`。
- 沒有完成：返回 `status: fetching`、`askId`、`retryAfterMs: 2000`，以及靜態部分的答案。`realtime[]` 的每一項帶 `state`（排隊中、執行中…）。
- `GET /api/v1/asks/{askId}` 讀最新狀態。全部結束後才組織完整答案（只在這時調用一次模型），之後再讀都返回同一份。
- 問答記錄存在 `DATA_DIR/asks/<倉庫>/ASK-….json`，24 小時後刪除。只有提問的金鑰和管理員能讀。
- 後台和智能體都用輪詢，和 RPA 校驗一樣，不做推送（第二期再考慮 SSE）。

#### 7.6 組織答案

1. **第一句直接回答，用實時值。** 例如「補貨單 RO2026121800012 目前是已下發，發往上海一號倉，09:41 更新〔ACT-0031·實時·12-20 10:32〕」。
2. **再寫口徑、規則和約束。** 知識照舊按層級標註，而且要用到實時值上：例如可售庫存算出負數時對外按 0 展示〔A-0003·L1，未經驗證〕。
3. **再附文檔原文。** 照舊作為補充，取到實時值時也附上（現在會丟掉）。另加一條規則：文檔裡的數字不是實時值，不得當作答案（例如 DOC-0001 §示例 的「可售庫存為 75」）。
4. **最後寫來源。** 一行寫明 Action、管道、RPA 運行編號、取值時間（按提問者的時區顯示），以及是不是 60 秒內的快取。

給模型的規則（`llmAnswer` 的 system prompt）新增：

- 數值、狀態、清單只能來自 realtime：照抄欄位的值和單位，代碼用 `display` 裡的名稱。
- 可以做簡單的加減和比較（例如和安全庫存比），但要寫出算式；不做統計推斷。
- 每個用到實時值的句子，後面標上這條 realtime 的 `cite`。
- `private` 欄位不交給模型（規則模板照樣顯示給調用者）。
- realtime 有 `error` 時，寫明「實時取值失敗：原因」，不給任何數值。

規則模板（沒有模型時）：`value` 寫一句；`record` 寫一句，再列欄位；`table` 寫摘要，再列 Markdown 表格（最多 10 行，其餘寫「另有 n 行」）。

兩個例子：

> 補貨單 RO2026121800012 目前是**已下發**，發往上海一號倉（SH01），最後更新 2026-12-20 09:41〔ACT-0031·實時·12-20 10:32〕。
> 「已下發」表示倉庫已收到補貨指令、還沒有上架〔A-0042·L1，未經驗證〕。按《補貨作業 SOP》，下發超過 24 小時還沒上架，要聯繫倉庫主管〔DOC-0006§異常處理·v2〕。
> 來源：ACT-0031「查詢補貨單狀態」，經 RPA（生產）運行 …-a1b2c3 讀取。

> SKU-123 在上海一號倉現在的可售庫存是 **222 件**〔ACT-0004·實時·12-20 10:15〕。
> 口徑：可售庫存 = 實物庫存 − 已預佔 − 凍結 − 安全庫存〔A-0001·L0〕；算出負數時，對外按 0 展示〔A-0003·L1，未經驗證〕。不扣安全庫存的舊口徑已經失效〔A-0004·E1〕。
> 《庫存口徑定義》§示例 裡的數字只是示意，不是實時值。

#### 7.7 取不到時

| 情況 | status | 答案 |
| --- | --- | --- |
| 守衛不符、RPA 運行失敗、需要人工登入、逾時 | `answered`（靜態部分） | 「實時取值失敗：登入角色 scm-ops 需要人工登入，沒有給出數值。」後面照常附知識 |
| 查無資料 | `answered` | 「查無補貨單 RO…」 |
| 動態問題，但沒有可用的取值 Action | 有靜態知識時 `answered`，否則 `uncovered` | 「這是動態值，知識庫還沒有能讀取它的取值 Action」；記知識缺口，原因「缺取值 Action」 |
| 有對應的取值 Action，但調用者沒有權限 | 同上一行 | 「知識庫有對應的取值能力，但目前的身份沒有調用權限（不代表查無資料）」；不透露有哪些 Action，不記知識缺口 |

- **缺口頁** 新增篩選「缺取值 Action」，按主體歸組，負責人照著建取值 Action。
- **總覽** 新增一個指標「動態問題取值率」：近 7 天，取到實時值的動態問題 ÷ 全部動態問題。

### 8. 註冊取值 Action

#### 8.1 入口

- **場景目錄**（動力層 › 管道 › 場景目錄）：每個場景的「新建 Action」改為先選「校驗」或「取值」。
- **Action 列表**：勾選校驗 Action 後「轉成取值」（§9）。
- **HTTP 管道**：用同一個編輯器，第 2 步換成請求模板（方法、路徑、查詢參數）。
- **主體頁、客體頁**：新增「實時查詢」一節，列出能用的取值 Action，可以直接試取值。負責人可以從這裡新建，新建的 Action 自動掛到這個客體上。

#### 8.2 編輯器（取值）

![取值 Action 編輯器](../images/fetch-actions/04-editor.png)

1. **基本：** 名稱、說明、適用的客體種類、誰可以調用（預設消費者），以及能回答的問題（2～5 個示例）和關鍵詞。
2. **查詢：** 場景入參表，值可以寫 `{input.x}`、`{locator.x}` 或固定值；陣列和對象用 JSON 編輯。SQL 入參顯示成多行編輯框，`{input.x}` 高亮；下面即時顯示 SQL 檢查（單條、只讀、有 LIMIT、參數位置），以及代入示例後的 SQL。
3. **調用者入參：** 從第 2 步引用到的 `{input.x}` 自動列出。每個入參填標籤、類型、格式或可選值、來源（問題 / 客體 / 附件查表）和示例。
4. **返回什麼：** 形狀、主值、最多行數；欄位表（是否返回、標籤、單位、代碼翻譯、不交給模型）。`SELECT *` 時欄位表先空著，按「試取值」後從返回的列名生成。
5. **守衛：** 和校驗一樣（等於 / 非空 / 不檢查）。從校驗轉來的保留「等於」守衛。
6. **試取值：** 填示例參數，**預覽入參** 看代入後的樣子（不派發），**試取值** 走一遍完整流程（RPA 會真的派發一次運行），顯示結果表格、耗時和渲染後的 SQL。再填一個示例問題，看問答會不會選中這個 Action、抽出什麼參數（「試問」不派發運行）。

主按鈕是「確認只讀並啟用」，旁邊寫明確認的含義：「查詢不改數據；返回的欄位可以給能調用這個 Action 的人看；問題裡的內容只會填進宣告過格式的參數位。」次按鈕是「存為草稿（不啟用）」。

#### 8.3 可註冊場景規範的補充（接 RPA 設計 §5）

| 編號 | 規則 | 為什麼 |
| --- | --- | --- |
| R8（改寫） | 取值場景的出參是結構化的：單值、記錄的欄位，或 `columns` + `rows`；可選 `observedAt` | 知識庫才能把結果整理成欄位，按欄位翻譯、篩選 |
| R9（新） | 調用者能填的入參，在場景裡宣告 `pattern` 或 `enum`；SQL 場景改由知識庫按 §6.3 轉成字面量 | 問題裡的文字不能直接進入查詢 |
| R10（新） | 結果有行數上限（場景宣告，或 SQL 的 `LIMIT`），不超過 200 | 控制返回的數據量，也控制交給模型的數據量 |
| R11（新） | 場景說明寫明會不會留下痕跡（例如 DMS 會記查詢歷史） | 負責人審閱時知道每次取值會留下什麼 |

演示環境裡的 `tech-dms-sql-query` 已經滿足 R8（`columns`、`rows`、`rowCount`）、R10（0～200 行）和 R11（說明裡寫了「提交查詢會產生 DMS 查詢歷史」）；R9 由 §6.3 滿足。

#### 8.4 版本審閱

沿用 RPA 設計 §9 的批量審閱。用同一個場景的校驗和取值 Action 在同一組裡顯示、一起採用。映射檢查多三條：`{input.x}` 對應的場景入參被刪除或改名（error）；`rpa.sqlInput` 指向的入參不見了（error）；返回欄位引用的出參被刪除（error）。入參的型別變了、映射給的值對不上時也是 error（`input_type`）。SQL 場景的列名在 `rows` 裡，不在契約裡，不檢查。

#### 8.5 授權註冊

疊加了 `actions:register` 的金鑰，照樣可以用 dryRun + `reviewVersion` 註冊取值 Action、把校驗 Action 轉成取值（RPA 設計 §10）。試取值和管道本身仍然只限負責人。

### 9. 現有 RPA 校驗 Action 轉成取值 Action

#### 9.1 做法：直接改種類（已定）

你選了直接改種類：同一個 Action（ID 不變）從校驗改成取值。轉換是一次 Git 提交，提交說明寫 `[動力層] ACT-0011 校驗 → 取值`，舊的配置留在 Git 歷史裡。改種類有四個後果，處理如下：

| 後果 | 處理 |
| --- | --- |
| **知識裡記著它。** 條目的 `validity.evidence.actionId`、`validity.lastCheck.actionId` 記的是這個 Action | 這些記錄不改：過去的校驗在當時是有效的，條目的層級和有效期也不變。轉換前列出有多少條目引用了它 |
| **以後不能再用它校驗。** `findValidateAction` 只選校驗 Action | 確認框寫明：這些綁定到期後，要另外配一個校驗 Action，或者由負責人確認續期。同一個客體上還掛著別的校驗 Action 的，不受影響 |
| **正在跑的校驗會作廢。** 配置雜湊一變，結果會記成 `stale` | 還有沒結束的校驗執行時，不能轉換（409 `executions_active`），等它們結束再轉 |
| **風險不一樣了。** 校驗不接受調用者入參；取值接受，結果也會給更多人看 | 只讀確認要重新做（§17 第 10 條）。沒有調用者入參的（例如查詢表結構）可以批量確認 |

- **能轉回去。** 沒有用到 `{input.x}` 的取值 Action 可以轉回校驗，同樣要補守衛、重新確認只讀。
- **審計。** Action 記 `convertedFrom: { kind: 校驗, at, by }`。

#### 9.2 保留什麼、要補什麼

| 原來校驗 Action 的部分 | 轉成取值之後 |
| --- | --- |
| ID、名稱、管道、場景、登入角色、掛在哪些客體上 | 不變 |
| 鎖定的版本、`contentHash` | 不變。Action 正在「待審閱」時，轉換時直接採用場景目前的發布版本，並做 §8.4 的映射檢查（反正只讀確認要重做） |
| 定位格式和定位分組的映射 | 不變。表名、庫名照舊從客體定位取 |
| 固定值（環境、庫類型） | 不變 |
| 守衛 `expect` | 保留「等於」的守衛（環境、庫名、表名），含義變成「對不上就不返回數據」。數據欄位上的「非空」（`rowCount`、`createTable`）去掉，因為查無資料也是有效的結果 |
| 證據 `keep`、`digest`、`schedule` | 去掉，取值不寫證據 |
| 只讀確認 | **清空**，要重新確認 |
| 調用者入參、返回欄位、能回答的問題、權限 | 要補。權限從 contributor 改成 consumer（§17 第 2 條），轉換時可以改 |

#### 9.3 三類現有 Action 的轉法

按 `npm run demo:rpa` 裡的 Action 舉例，它們仿照你實際的 Action：

| 類型 | 演示環境裡的 Action | 轉成 | 調用者入參 | 要你做的 |
| --- | --- | --- | --- | --- |
| 查詢表結構（`tech-dms-sql-show-create-table`） | `ACT-0006`～`ACT-0010`，5 個 | 「讀表結構」：表有哪些字段、某個字段是什麼類型 | 沒有，表名來自客體定位 | 一鍵轉換，確認只讀；返回欄位預設 `createTable`（text） |
| 生產取樣（`tech-dms-sql-query`，固定 SQL `SELECT * … LIMIT 20`） | `ACT-0011`～`ACT-0024`，14 個 | 「按單號查單據」「查某倉未上架的單」等 | 單號、倉庫、日期等 | 改寫 SQL 的 WHERE 和返回的列；試取值一次，再挑欄位。同一張表還要別的查詢時，從場景目錄另建取值 Action |
| 通用 SQL 查詢 | `ACT-0025`、`ACT-0026`（预发） | 同上。名稱寫著「预发」的，批量時預設不勾，因為問答不該讀預發環境 | 同上 | 同上 |
| 還沒確認只讀的草稿 | `ACT-0027` | 可以轉，轉完仍是草稿 | — | 先把草稿確認好 |
| 業務場景（補貨單-查詢詳情、採購單-查詢狀態） | 還沒有 Action | 不用轉，直接從場景目錄新建取值 Action | `orderNo`、`poNo` | 填返回欄位 |

改寫 SQL 的例子（表結構和欄位是虛構的）：

```sql
-- 原來（ACT-0011 校驗：生產取樣，確認表存在）
SELECT * FROM order_sku WHERE gmt_create >= '2026-11-01' LIMIT 20

-- 轉成取值後（按補貨單號查明細）
SELECT order_no, sku_code, plan_qty, real_qty, status
FROM order_sku
WHERE order_no = {input.orderNo}
LIMIT 50
```

#### 9.4 批量轉換

![轉成取值對話框](../images/fetch-actions/05-convert.png)

- 在 Action 列表勾選幾個校驗 Action，點「轉成取值（N）」。對話框按場景分組，每個 Action 列出引用它的知識條數，提醒這些條目以後要另配校驗。
- **表結構組：** 預先勾選，按「轉成取值並確認只讀（N）」一次提交（一次 Git 提交）。這一組沒有調用者入參，所以可以批量確認。
- **SQL 組：** 每個都要寫查詢條件。按「逐個打開編輯器」，存好一個就自動打開下一個。
- **不建議轉的：** 名稱或固定值是預發環境的，預設不勾；有沒結束的校驗執行、映射檢查不通過的，不能勾，並寫明原因。
- API：`POST /actions/convert-plan {ids}` 返回分組、轉換後的 Action、影響（引用條數）、問題和 `reviewVersion`；沒有調用者入參的用 `POST /actions/convert {items: [{id, version}]}` 一次提交；其他的用 `PUT /actions/{id}`（`kind: 取值`）逐個保存。授權金鑰同樣要附 `reviewVersion`。

#### 9.5 轉換之後

- Action 列表裡，這個 Action 的種類顯示「取值」，下面寫「由校驗轉來」。
- 原來的校驗執行記錄照舊保留，可以按 Action 查到。
- 主體頁上，引用過它的綁定照常顯示過去的校驗結果；「校驗」按鈕會提示沒有可用的校驗 Action（現有行為），直到配了新的校驗 Action。

### 10. 智能體 API

| 端點 | 角色 | 說明 |
| --- | --- | --- |
| `GET /api/v1/actions/catalog` | consumer | 調用者能用的取值 Action：名稱、說明、能回答的問題、入參（含可選值和格式）、返回欄位。不含 SQL 和場景細節 |
| `POST /api/v1/actions/{id}/invoke` | 按 Action 的 `permission` | `{inputs, wait}`。完成時返回 200 和 §6.4 的結果；RPA 沒等到時返回 202 `{executionId, state, statusUrl}` |
| `GET /api/v1/action-executions/{id}` | 發起的金鑰；contributor 以上看全部 | 取值執行完成後帶 `result`。現在要求 contributor，改為允許發起它的 consumer 讀 |
| `POST /api/v1/ask` | consumer | 新增 `wait`；`inputs` 可以按 Action 分；新的 status `fetching`；`realtime[]` 改成 §6.4 的格式 |
| `GET /api/v1/asks/{askId}` | 提問的金鑰 | 讀取值進行中的問答 |
| `POST /api/v1/actions/convert-plan`、`/actions/convert` | 負責人，或 `actions:register` | §9 |
| `POST /api/v1/actions/{id}/trial-fetch` | 負責人 | 試取值，記錄標 `dryRun` |

`fetching` 的回應：

```json
{
  "data": {
    "status": "fetching",
    "askId": "ASK-20261220-5d2e9f",
    "retryAfterMs": 2000,
    "answer": "（靜態部分）補貨單是補貨申請下發到倉庫的單據……正在實時讀取補貨單 RO2026121800012 的狀態。",
    "realtime": [{ "actionId": "ACT-0031", "name": "查詢補貨單狀態", "state": "running", "stateName": "執行中", "inputs": { "orderNo": "RO2026121800012" }, "startedAt": "2026-12-20T02:31:58Z" }]
  }
}
```

消費教程（`/prompt?role=consumer`）要補：

- 什麼時候查 `GET /actions/catalog`；
- 收到 `fetching` 時按 `retryAfterMs` 讀 `GET /asks/{askId}`；
- `need_inputs` 帶上 `inputs` 重問；
- 實時值照抄 `cite`，不能和知識的層級混在一起；
- 取值失敗時不能自己補數字。

### 11. 後台頁面

截圖來自實作後的後台（`npm run demo:rpa`，演示資料見 `scripts/rpa-demo-seed.js`）。

#### 11.1 問答測試：已回答

![問答測試：動態問題的答案](../images/fetch-actions/01-ask-answer.png)

- 「實時取值」面板不再印 JSON，每個 Action 一張卡片：名稱、參數、主值、欄位（代碼後面帶翻譯）、取值時間、數據時間、來源和 RPA 運行連結；表格形狀顯示前 10 行。
- 值怎麼顯示由 `web/assets/value-view.js` 決定，主值、其他欄位、答案和執行記錄同一條規則：短值放大；一句話用正文字號；宣告為 `text`、有換行或超過 120 個字的是長文字，放進等寬、保留換行、限高捲動的方框，不放大、不重排，複製得到原文。只有一行結果又有長文字的表格（例如 `SHOW CREATE TABLE`）按一條記錄顯示。
- 答案裡的長文字放在 ``` 代碼塊裡，不接在句子後面；後台把代碼塊和表格顯示成方框和表格。
- 答案裡實時值的引用和知識的引用用不同的顏色，引用表的「層級」欄寫「實時」。
- 右欄的「取值規劃」說明為什麼選了這個 Action（格式命中、關鍵詞）、抽出了哪些參數、從哪裡來（問題 / 附件 `FILE-0001`）。

#### 11.2 問答測試：取值進行中

![問答測試：取值進行中](../images/fetch-actions/02-ask-fetching.png)

- 上面一條進度：已受理 → 排隊中 → 執行中 → 組織答案，寫明已等多久、「RPA 一般要 30～120 秒，關掉頁面不影響執行」，附 RPA 運行連結。
- 有不需要實時數據的部分（例如口徑、SOP 的要求）時先顯示在下面，取到值後自動換成完整答案。
- 智能體在同一時刻收到的是 `status: fetching`、`askId` 和 `retryAfterMs`，之後讀 `GET /api/v1/asks/{askId}`。

#### 11.3 問答測試：缺參數

![問答測試：缺參數](../images/fetch-actions/03-ask-inputs.png)

- 已經找到的參數打勾（SKU 來自問題），缺的參數列出可選值。倉庫的選項來自 `FILE-0001`，寫明「選項來自《倉庫代碼對照表》v1」；已登記的物理客體只有 2 個倉，附件裡有 6 個，兩邊合併去重。選好後按「帶上參數重問」。
- 下面照樣先回答口徑，不用等參數。

#### 11.4 取值 Action 編輯器

見 §8.2 的圖。

#### 11.5 轉成取值 Action

見 §9.4 的圖。

#### 11.6 其他頁面

| 頁面 | 變化 |
| --- | --- |
| Action 列表 | 種類篩選（校驗 / 取值）；「由校驗轉來」；勾選後「轉成取值」；詳情裡「試取值」「調用」 |
| 執行記錄 | 種類篩選；取值記錄顯示調用者、參數、行數、問答編號，24 小時內可以展開看數值 |
| 主體頁、客體頁 | 「實時查詢」一節：能用的取值 Action 和「試取值」 |
| 缺口 | 篩選「缺取值 Action」 |
| 總覽 | 「動態問題取值率」 |
| 設定 › 自然語言 | 開關「實時數據交給模型組織答案」（§12） |

### 12. 權限與安全

- **誰能取值。** 調用者要滿足 Action 的 `permission`。取值 Action 預設 consumer，這樣問答才用得上（§17 第 2 條）；負責人可以按 Action 提高。門檻為貢獻者的，管理員可以逐把「智能體 + 消費者」金鑰單獨授權，見 [fetch-grants.md](../api/fetch-grants.md)。
- **結果給誰看。** 消費者只能讀自己發起的取值，而且每次讀取都按現在的權限核對；收回後輪詢、問答記錄和快取都不再返回數值。
- **限流、併發和快取**（§6.5）擋住重複觸發；每次問答最多 2 個 RPA 取值。
- **數據最小化。** 只返回宣告的欄位，有行數上限；`private` 欄位不交給模型；記錄只保留 24 小時的數值；什麼都不寫進 Git。
- **交給模型。** OpenRouter 是外部服務，知識內容現在已經交給它組織答案。實時數據多了一層顧慮，所以「設定 › 自然語言」加一個開關「實時數據交給模型組織答案」，預設開，`private` 欄位一律不交。開關關掉時，含實時值的問答改用規則模板組織（§17 第 3 條）。
- **SQL 三道保障。** 見 §6.3：知識庫檢查模板、把參數轉成字面量；場景只接受單條只讀 SQL；RPA 領域隔離加只讀的 DMS 帳號。
- **審計。** 每次取值記下誰、哪個 Action、參數、渲染後的 SQL、行數和運行編號，可以按問答編號、運行編號查。
- **RPA 端不用改權限。** 知識庫的 API 用戶端已經是最小權限（`scenes:read`、`runs:execute`、`runs:read`）。取值會讓 DMS 多出查詢歷史，也會多佔一些排隊名額，建議把排隊上限從 5 提高到 10，`maxConcurrent` 保持 2。

### 13. 和現有功能的相容

- `ACT-0004` 這類 HTTP 取值照常可用：舊的 `output` 照讀；`/actions/{id}/invoke` 的舊欄位（`value`、`unit`、`label`）保留。
- 校驗的行為完全不變；校驗 Action 仍然不接受 `{input.x}`。
- `/ask` 的老調用方：多了 `fetching` 這個狀態，只在有 RPA 取值、而且 20 秒內沒完成時出現。教程是即時拉取的，會寫明；傳 `wait: 60` 可以讓大多數 RPA 取值在一次請求內完成。
- 文檔體檢 D8 不變。

### 14. 分期

**第一期**（推薦一次做完）：§6 數據模型（含 SQL 模板、結果形狀、記錄、快取、限流）、§7 問答的取值規劃、等待和組織答案、§8 註冊和編輯器、§9 轉換（含批量）、§10 API 和教程、§11 頁面、§12 權限與安全。

**第二期：**

- **多步取值：** 用前一個 Action 的結果當後一個的參數，例如補貨單 → 調撥單 → 運單軌跡。
- **表結構解析：** 把 DDL 解析成字段表，可以直接回答「有沒有這個字段」，不用讓模型讀整段 DDL。
- **文檔裡嵌入實時值：** 例如在 SOP 裡寫 `[[ACT-0004?warehouse=SH01]]`，打開文檔時實時讀取。
- **推送：** 用 SSE 代替輪詢。
- **來源權威性：** 取值 Action 掛的客體屬不屬於「擁有」這個指標的系統（例如 `R-0004` 庫存中心擁有可售庫存），不屬於時在答案裡提醒。
- **用實時數據檢查知識：** 例如取回的狀態碼不在代碼對照裡，提示代碼表可能缺項，記為缺口。

### 15. 改動清單

| 位置 | 改動 |
| --- | --- |
| `src/store/model.js` | 取值 Action 的結果形狀、入參類型、缺口原因「缺取值 Action」 |
| `src/store/rpa.js` | `normalizeRpaAction` 接受取值：允許 `{input.x}`、`rpa.sqlInput`、`result`，守衛可以只有「等於」；SQL 模板的檢查和字面量渲染；配置雜湊算上 `inputs`、`result` |
| `src/store/store.js` | `planAction` 校驗取值的 `inputs`、`result`、`answers`、`cacheSec`；轉換計劃（影響、`convertedFrom`） |
| `src/services/fetch.js`（新） | 調用者入參解析（問題、客體、附件、可選值、預設）；結果整理（形狀、白名單、代碼翻譯、附件查表）；快取；限流 |
| `src/services/executions.js` | `kind: 'fetch'`：受理、共用進行中的執行、判定（守衛、版本）、不寫回、數值保留期 |
| `src/services/actions.js` | `fetchValue` 改走 `fetch.js`：HTTP 同步記錄，RPA 交給執行服務 |
| `src/services/rpa.js`、`src/services/rpa-review.js` | 取值草稿（`draftAction` 加 `kind`）；規範 R8～R11；映射檢查多三條 |
| `src/services/ask.js` | 取值規劃（候選、格式命中、模型挑選、規則打分）；`need_inputs` 帶可選值；`wait` 和問答記錄；組織答案的新規則；動態答案也附文檔；缺口 |
| `src/services/asks.js`（新） | 問答記錄的存取、輪詢組裝、24 小時清理 |
| `src/store/files.js` | 附件查表：按列匹配、取值，只讀已發布版本 |
| `src/api/v1.js`、`src/api/openapi.js` | §10 的端點 |
| `src/services/prompt.js` | 消費教程；生產教程裡「怎麼建取值 Action」 |
| `web/assets/power.js` | 取值編輯器、轉換對話框、Action 列表篩選和「由校驗轉來」 |
| `web/assets/app.js` | 問答測試（卡片、進度、缺參數選單、取值規劃）、主體頁和客體頁的「實時查詢」、缺口篩選、總覽指標、執行記錄篩選 |
| `src/i18n/locales/`、`web/assets/locales/` | 三語字典 |
| `src/seed/inventory.js`、`scripts/rpa-demo.js` | 示例：`ACT-0004` 改用新格式並加 `answers`；演示環境加一個 SQL 取值和一個表結構取值，模擬 RPA 按 SQL 返回 `columns` / `rows` |
| `test/fetch.test.js`、`test/ask-fetch.test.js`（新） | 見 §16 |
| `docs/design/`、驗收教程、README | 本文和實作時的細化；驗收一節 |

### 16. 測試與驗收

自動化測試（模擬 RPA）：

| 用例 | 期望 |
| --- | --- |
| SQL 模板：多條語句、`UPDATE`、沒有 LIMIT、LIMIT 超過上限、`'{input.x}'` 自己加了引號 | 保存時報錯 |
| 參數：`RO2026121800012' OR '1'='1`、含反斜線、不符合格式 | 調用時 400，不派發運行 |
| 參數從附件來：「上海二號倉」、直接寫 `SH02`、不存在的倉 | 前兩者得到 `SH02`；第三個返回 `need_inputs` 並帶 6 個選項 |
| RPA 取值：202 → running → passed，守衛通過 | 返回記錄，欄位白名單生效，代碼翻譯正確，Git 沒有新提交 |
| 守衛不符（環境、庫名） | 失敗，`expect_failed`，不返回任何數據 |
| 0 行 | 「查無資料」，不是失敗 |
| SQL 表格場景（§6.6）：空表頭的零行、有表頭的零行、錯列、定位不符、缺出參、行數矛盾 | 依次為 `empty`、`empty`、`expect_failed`、`expect_failed`、`result_invalid`、`result_invalid`；即時、輪詢、試取值一致（`test/fetch-table-empty.test.js`） |
| 超過 `maxRows` | `truncated: true` |
| `/ask` 在 `wait` 內完成 | `answered`，答案第一句是實時值，帶 cite |
| `/ask` 沒在 `wait` 內完成 | `fetching` 加靜態部分；輪詢到結束後返回完整答案；模型只調用一次 |
| 定義題加動態題（第 1 節第 2 題） | 既取值又寫口徑；文檔裡的示意數字不被當成答案 |
| 只有單號的問題（格式命中） | 選中 `ACT-0031`，帶出補貨單主體的知識 |
| 主體掛了 5 個取值 Action | 規則打分只調用分數夠的，最多 3 個 |
| 快取 | 60 秒內同一組參數不派發第二次運行，答案寫明是快取 |
| 限流 | 超過每分鐘次數返回 429 |
| 沒有權限 | 不列入候選；答案寫明是沒有權限，不提是哪個 Action，不記缺口 |
| 動態問題沒有取值 Action | 記缺口「缺取值 Action」 |
| 轉換：表結構 | ID 不變；保留場景、版本、定位、等於的守衛；去掉非空守衛和證據；只讀確認清空；條目的校驗記錄不變 |
| 轉換：批量和阻擋 | 表結構組一次 Git 提交；預發的預設不勾；有沒結束的校驗執行時 409 |
| 場景發布新版本 | 同一場景的校驗和取值 Action 同組審閱；`{input.x}` 對應的入參被刪除時 error |
| 實時數據交給模型的開關關掉 | 含實時值的問答用規則模板組織 |

人工驗收：

| 用例 | 通過條件 |
| --- | --- |
| 把 ACT-0011 轉成「按補貨單號查明細」 | 編輯器預填原 SQL；試取值後從返回的列挑欄位；確認只讀後在問答裡用單號提問，答案正確、帶運行連結 |
| 一鍵轉換表結構 Action | 一次提交；問「replenish_order 有沒有 warehouse_code 字段」能答 |
| 可售庫存（示例資料） | 第 1 節第 2、3 題按 §7.6 回答 |
| 慢的不擋快的 | RPA 取值時頁面先顯示靜態答案和進度，取到後自動更新 |
| 安全 | 注入式參數、預發環境、守衛不符都不會返回數據 |

### 17. 已定案的問題

已定：第 1 條按你的意見改為直接改種類，第 2～10 條按推薦。

| # | 問題 | 推薦 | 另一種做法 |
| --- | --- | --- | --- |
| 1 | 現有 RPA 校驗 Action 怎麼轉 | **已定：直接把種類改成取值**（§9.1）；引用它的知識記錄不改，轉換前列出影響 | （原推薦：派生一個新的取值 Action，校驗 Action 保留） |
| 2 | 取值 Action 預設誰能調用 | consumer，問答和只讀的智能體都能用；靠限流、快取、每問上限控制成本 | contributor（更保守，但消費者金鑰的問答取不到實時值） |
| 3 | 實時數據能不能交給模型（OpenRouter）組織答案 | 預設可以，`private` 欄位不交；設定裡可以整體關掉 | 預設不交，含實時值的問答一律用規則模板 |
| 4 | 支持哪種查詢方式 | 兩種都支持：SQL 模板（負責人在知識庫裡寫）和業務場景（在 RPA 錄好的場景） | 只支持業務場景（每種查詢都要先在 RPA 錄製、發布，慢但查詢都在 RPA 審） |
| 5 | `/ask` 等多久 | 預設 20 秒，可以傳 0～60；沒等到返回 `fetching` | 一直等到結束（最長兩三分鐘，容易超時）；或從不等 |
| 6 | 取值記錄保留數值多久 | 24 小時，之後只留行數和欄位名 | 不保留數值；或保留 30 天 |
| 7 | 快取 | 每個 Action 可設，預設 60 秒 | 不快取，每次都實時讀 |
| 8 | 一次問答最多取幾個 | 3 個，其中 RPA 最多 2 個 | 不限；或只取 1 個 |
| 9 | 動態問題沒有取值 Action 時 | 記知識缺口「缺取值 Action」，答案說明還不能實時讀取 | 不記，照舊只用靜態知識回答 |
| 10 | 轉換時只讀確認能不能沿用 | 不能，要重新確認（取值接受調用者入參、結果給更多人看）；表結構這類沒有調用者入參的可以批量確認 | 沿用原來的只讀確認 |
