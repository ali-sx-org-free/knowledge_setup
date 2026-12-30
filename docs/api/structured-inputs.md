# 取值 Action 的結構化場景入參：陣列、對象和允許的組合

狀態：已實作，用虛構服務和本地模擬 RPA 測試過，沒有連接真實服務，也沒有上線任何業務 Action。本文的接口、方法、編碼都是虛構示例。

## 1. 結論

一個 RPA 場景常能調用很多個方法，入參是「接口、方法、參數類型、參數」這種結構。以前取值 Action 的場景入參只能是文字、數字或布林值，這種場景建不出 Action。現在：

- `rpa.inputs` 的值可以是 JSON 陣列和對象，任意嵌套。順序、重複項、`[]`、`{}`、內層的 `null`、`false`、`0` 都照原樣送出。
- 同一個場景可以登記一個通用取值 Action 和多個專用取值 Action。加一種同類查詢只要登記 Action，不用複製場景或改代碼。
- 通用 Action 只能走審閱過的組合（§4）。知識庫不開放任意調用，也沒有新增寫入能力。
- 存量配置不用遷移：原有 Action 的審閱版本、配置雜湊和授權都不變。退回舊版之前要先停用新登記的結構化 Action（§8）。

調用者入參本身是整個對象、陣列或很長的文字（例如分頁游標）時，見[原生入參](input-contracts.md)。

只有取值 Action 支持結構。校驗 Action 仍然只接受單個值，寫入 Action 仍然照伺服器的寫入策略。

## 2. 一個例子

只讀方法 `demo.catalog.ReadService.findMany` 接收一個字串列表。專用 Action 只讓調用者給一個編碼：

```json
{
  "name": "示例目錄：按編碼查名稱", "kind": "取值", "pipelineId": "P-0005",
  "objectKinds": ["接口"], "permission": "consumer",
  "inputs": [{ "name": "key", "label": "編碼", "type": "string", "required": true, "pattern": "[0-9]{4}", "example": "0042" }],
  "rpa": {
    "sceneId": "demo-catalog-read", "revision": 1, "contentHash": "<contentHash>",
    "inputs": {
      "interfaceName": "demo.catalog.ReadService",
      "method": "findMany",
      "paramTypes": ["java.util.List"],
      "args": [["{input.key}"]],
      "requiredPaths": ["/data/{input.key}"],
      "expected": { "/success": true, "/code": 200 },
      "resultPath": "/data/{input.key}/label"
    }
  },
  "check": { "mode": "exists", "expect": [{ "output": "method", "equals": "findMany" }] },
  "result": { "shape": "value", "primary": "response.value", "fields": [{ "name": "response.value", "label": "名稱" }] },
  "review": { "readOnly": true }, "enabled": true
}
```

調用者提交 `{"inputs": {"key": "0042"}}`，RPA 收到的 `args` 是 `[["0042"]]`：外層是參數列表，內層是這個參數的值，前導零還在。結果取自場景出參 `response` 裡的 `value`。業務失敗或缺少必要位置時，場景運行失敗，知識庫返回 502，不返回業務值。

同一個場景上的四個 Action（完整定義在 `scripts/mock-catalog.js` 的 `catalogActions`）：

| Action | 調用者提供 | 寫死的部分 |
| --- | --- | --- |
| 通用只讀查詢 | 查詢方式、查詢值、返回欄位 | 方法只能是 `findByKey` 或 `findByAlias`，返回只能是名稱或狀態，共四種組合 |
| 按編碼查名稱 | 編碼 | `findMany(List)`，返回名稱 |
| 按編碼查狀態 | 編碼 | `findByKey(String)`，返回狀態 |
| 按別名查編碼 | 別名 | `findByAlias(String)`，返回編碼 |

本地試用：`npm run demo:rpa`，打開 http://127.0.0.1:8090 （密碼 `demo-pass`），在 **動力層 › Action** 看這四個 Action，或在 **接入 › 問答測試** 問「示例目錄編碼 0042 現在叫什麼名稱？」。

## 3. 代入規則

| 寫法 | 送出去的值 |
| --- | --- |
| 整個值只有一個變量：`{"limit": "{input.limit}"}` | 保留型別：`{"limit": 3}`。清單（`list`）代入後是陣列，拆分和去重照舊 |
| 夾在文字裡：`"/data/{input.key}"` | 換成文字 |
| 調用者給的 `"{input.b}"`、`["0042"]`、`{"a":1}` | 仍是普通文字。變量只代入一次，不會再當成模板或 JSON |
| 不寫這個入參 | 不送，由場景用鎖定版本的預設值 |
| 寫 `[]` 或 `{}` | 照送，蓋過場景的預設值 |
| 對象的鍵 | 固定的，不能放變量，也不能是 `__proto__`、`constructor`、`prototype` |

另外幾條限制：

- 變量沒有值時不派發，不當成空字串。
- 以 `/` 開頭的文字當作路徑，代入的值不能有 `/` 或 `~`，否則調用者可以指到別的位置，讀到沒有審閱過的欄位。
- 大於 2^53 的整數不接受，請寫成文字。Java 的 `Long` 編號常超過這個範圍，當數字送出去會變成另一個編號。
- 派發前按場景契約核對頂層入參的型別。用文字寫的 `"[\"0042\"]"` 不能當陣列。
- 嵌套的文字裡不能有寫入語句；帶 `{input.x}` 的 SQL 只能放在頂層入參，用 `rpa.sqlInput` 指出來，才會轉成字面量。

調用者入參多了一種類型 `boolean`，只接受 `true` 和 `false`。返回欄位可以用點號取出參裡面的值，例如 `response.value`；有同名的欄位時先用同名的。

上限（代入前、代入後各查一次）：

| 項目 | 上限 |
| --- | --- |
| 一個入參的嵌套層數 | 12 |
| 整份映射的節點數 | 2000 |
| 整份映射的 JSON 大小 | 64 KB |
| 允許的組合 | 50 組 |

## 4. 限制能調用什麼

這種場景能調用什麼，由入參決定。只靠可選值限制不夠：查詢方式和返回欄位各自合法，拼起來可能是沒有人審閱過的調用。所以有兩層。

**管道登記「決定調用什麼」的入參。** 負責人在 **動力層 › 管道 › 編輯** 寫：

```json
"rpa": { "operationInputs": { "demo-catalog-read": ["interfaceName", "version", "group", "method", "paramTypes"] } }
```

登記之後，這個場景的所有取值和校驗 Action 裡，這幾個入參只能是固定值，或者在組合裡逐組寫死。不符合的保存、試取值、調用都返回 409 `operation_not_fixed`，已經登記的 Action 也會停止派發。**每個通用調用場景都要登記。** 沒登記時仍然可以保存，但入參裡有陣列或對象、又有整個由調用者決定的頂層入參時，保存會給出提醒。

**Action 列出允許的組合。** 通用 Action 用 `rpa.combinations`，每一組寫同樣的幾個場景入參：

```json
"rpa": {
  "inputs": { "method": "{input.by}", "paramTypes": ["java.lang.String"], "args": ["{input.value}"], "resultPath": "/data/{input.field}" },
  "combinations": [
    { "method": "findByKey",   "paramTypes": ["java.lang.String"], "resultPath": "/data/label" },
    { "method": "findByKey",   "paramTypes": ["java.lang.String"], "resultPath": "/data/status" },
    { "method": "findByAlias", "paramTypes": ["java.lang.String"], "resultPath": "/data/label" },
    { "method": "findByAlias", "paramTypes": ["java.lang.String"], "resultPath": "/data/status" }
  ]
}
```

代入後的入參要整組等於其中一組，否則不派發（400 `inputs_invalid`，問題的 `code` 是 `combination_not_approved`）。組合裡可以用這個入參的映射用過的變量，但不能整個就是一個調用者入參。

專用 Action 不用寫組合。調用者多帶的欄位（例如 `method`）不起作用，送出去的仍是固定配置。

## 5. 只讀確認和授權

原來的只讀確認只看場景版本。同一個場景能調用不同的東西之後，這樣不夠：有註冊權限的人改一下方法，舊的確認還在。所以映射裡有陣列或對象、寫了組合、或者場景登記了 `operationInputs` 時，映射、組合、管道或調用者能給的範圍（類型、格式、可選值、預設值、來源）一變，就要重新確認只讀。只改名稱、說明、示例問題不用。其他 Action 照原來的規則。

- `dryRun` 返回的 `newReview` 是 `true` 時，表示這次保存會重新記一次只讀確認。
- 陣列順序、固定值、嵌套映射、`[]` 和 `{}` 的變化都會改變 `reviewVersion`，也會讓單獨授權的金鑰暫停，等管理員重新確認（[取值授權](fetch-grants.md)）。

**知識庫不看方法名判斷是不是只讀。** `findXxx` 也可能寫數據，要由確認的人核對。寫入場景偽裝成取值時，知識庫只擋得住它認得的：伺服器的寫入策略檔列出的場景、和已批准的寫入場景內容或契約一樣的場景、已登記成寫入 Action 的場景。**伺服器沒有放寫入策略檔時，第一種和第二種都沒有。** 上線通用調用場景之前，先照 [受控寫入 §10](action-write.md#10-上線步驟) 把會寫入的場景列進策略檔。更可靠的做法是在 RPA 場景裡只放只讀的接口和方法。

## 6. 後台和接口

**後台。** 場景目錄的 **新建取值 Action** 和 Action 的 **修改** 用同一個編輯器：

- 陣列和對象用 JSON 編輯，格式或型別不對時在欄位下面說明哪裡錯，輸入的內容保留。留空就是用場景的預設值。
- **預覽入參（不派發）** 顯示代入後的樣子和有問題的欄位；**試取值** 會真的派發一次。
- **進階：直接編輯 JSON** 打開時由表單填入，關上時把改動帶回表單。JSON 寫錯時不會關上；表單沒有地方放的內容會列出來。
- 改動需要重新確認只讀時，按 **保存** 不會直接保存，按鈕改成 **確認只讀並保存**，再按一次才算確認。

![編輯器：陣列和對象用 JSON 編輯，下面是允許的組合](../images/structured-inputs/01-editor.png)

![預覽入參：代入後的場景入參，沒有派發](../images/structured-inputs/02-preview.png)

**接口。** 沒有新增接口，下面是有變化的：

| 接口 | 變化 |
| --- | --- |
| `GET /pipelines/{id}/scenes/{sceneId}` | 多返回 `operationInputs`；`?kind=取值` 返回取值草稿：不啟用、不確認只讀，預設值是陣列、對象或空字串的入參不寫進草稿 |
| `POST /actions`、`PUT /actions/{id}` | `rpa.inputs` 接受陣列和對象；`rpa.combinations`；`dryRun` 多返回 `newReview`。只檢查定義，不派發 |
| `POST /actions/{id}/preview` | 可以附還沒保存的 `action`（沒有 ID 時寫 `new`）和 `inputs`；`problems` 逐項帶 `path`。不派發 |
| `POST /actions/review-plan` | 新版本的入參型別和映射對不上時報 `input_type`（error），擋住採用，要先改映射 |

```bash
curl -s -X POST $BASE/api/v1/actions/ACT-0031/preview -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' -d '{"inputs":{"key":"0042"}}'
# data.inputs.args 是 [["0042"]]，data.problems 是 []
```

預覽、試取值、正式調用和問答用同一個函數代入和檢查（`renderSceneInputs`）。

## 7. 錯誤

| 什麼時候 | HTTP 和 `code` | 說明 |
| --- | --- | --- |
| 保存、預檢 | 400 `invalid_input` | 沒有宣告的變量、危險鍵、鍵裡有變量、頂層 `null`、組合寫錯；`problems[0].path` 是欄位，例如 `rpa.inputs.args[0].limit` |
| 保存、預檢 | 400 `structure_too_large` | 超過 §3 的上限 |
| 保存、預檢 | 400 `write_sql`、`sql_invalid` | 嵌套的文字裡有寫入語句，或 SQL 放錯地方 |
| 保存、調用 | 409 `operation_not_fixed` | 決定調用什麼的入參沒有寫死（§4） |
| 保存、調用 | 409 `write_scene` | 場景會寫入數據 |
| 調用 | 400 `missing_inputs` | 缺調用者入參，附可選值和格式 |
| 調用 | 400 `inputs_invalid` | `problems` 逐項列出：`missing_inputs`、`type_mismatch`、`structure_too_large`、`write_sql`、`combination_not_approved` 等 |
| 採用新版本 | 422 `review_blocked` | 映射和新版本對不上 |

以上都發生在派發之前，不會產生 RPA 運行。

## 8. 升級、退回和相容

**升級不用遷移。** 用 v0.23.0 建的演示資料（24 個 RPA Action）換成這一版讀取，審閱版本、配置雜湊、授權摘要逐個相同，只讀確認和取值授權都不用重做。

對原有 Action 有兩處更嚴格，都在派發前擋下：

- 代入後的值和場景宣告的型別對不上時報錯。以前會送給 RPA，由 RPA 拒收。
- 給非清單的調用者入參傳陣列或對象時報錯。以前會被轉成 `[object Object]` 這類文字。

**退回 v0.23.0 之前，先停用所有結構化 Action**，再安裝舊版。實際用舊版讀過一次新版的資料，結果是：

- 舊版讀得到這些 Action，而且仍然是啟用的。它不代入陣列和對象裡的變量，會把 `{input.key}` 原樣送給 RPA。
- 舊版不認識 `combinations` 和 `operationInputs`，通用 Action 不再受組合限制。
- 舊版不能保存這些 Action（400）。用舊版後台編輯管道，會去掉 `operationInputs`。

退回後，原有的 Action 不受影響，知識倉庫不用改。再升級時，核對管道的 `operationInputs` 還在，再重新啟用。

找出要停用的 Action（在程序目錄執行，最後一個參數是知識倉庫的 `knowledge` 目錄）：

```bash
node --input-type=commonjs -e '
const fs = require("fs"), YAML = require("yaml"), dir = `${process.argv[1]}/actions`;
for (const f of fs.readdirSync(dir)) {
  const a = YAML.parse(fs.readFileSync(`${dir}/${f}`, "utf8")), r = a.rpa || {};
  if (a.enabled !== false && (r.combinations || Object.values(r.inputs || {}).some(v => v && typeof v === "object"))) console.log(a.id, a.name);
}' "$DATA_DIR/repos/<倉庫>/knowledge"
```

## 9. 測試

| 檔案 | 內容 |
| --- | --- |
| `test/fetch-structured.test.js` | 走完登記、存檔、重啟、預覽、試取值、調用、問答、授權、場景升級和寫入策略，直接核對模擬 RPA 收到的 JSON；所有非法情況都核對派發次數為零 |
| `test/ui-structured.test.js` | 在瀏覽器裡新建、改錯、預覽、保存、重開、和進階 JSON 來回切換、重新確認只讀 |
| `scripts/mock-catalog.js` | 模擬的通用只讀場景和四個示例 Action |
