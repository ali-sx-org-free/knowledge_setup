# 取值 Action 的原生入參：完整對象、陣列和長游標

狀態：已實作（v0.25.0），用虛構服務和本地模擬 RPA 測試過，沒有連接真實服務，也沒有登記或修改任何業務 Action。本文的方法、欄位、編碼和游標都是合成的示例。

## 1. 結論

有些只讀方法一次要收一個查詢對象、一組編碼和一個分頁游標。以前調用者入參只能是單個值或清單：對象傳不進來，清單超過 50 個就拒絕，還會去重、轉成文字，游標超過 200 字就拒絕。現在 RPA 的取值 Action 可以這樣宣告：

- **對象和陣列**：`type` 寫 `object` 或 `array`，加上 `schema`。調用者直接給 JSON 值，按 schema 逐層檢查後原樣交給場景，不轉型、不去重、不排序。
- **長文字**：文字入參寫 `maxLength`（最多 8192）和 `pattern`。逐字傳遞，不去空白、不改大小寫。
- **明確的 null**：任何單個值、對象或陣列入參可以寫 `nullable: true`。省略時用 `default`，參數位置和個數不變。

沒有用到這些欄位的入參，規則一個字都沒改：文字 200 字，清單 50 個、去重並轉成文字。原有 Action 不用遷移，要用新契約就改它的配置，並重新確認只讀。

只有 RPA 的取值 Action 支持。HTTP 取值和寫入 Action 寫了這些欄位會被拒絕。

## 2. 一個例子：分頁查詢

只讀方法 `findPage(Query, List, String)` 收三個參數。完整定義在 `scripts/mock-catalog.js` 的 `pagedAction`：

```json
{
  "name": "示例目錄：分頁查詢", "kind": "取值", "pipelineId": "PIPE-0005", "cacheSec": 0,
  "inputs": [
    {
      "name": "query", "label": "查詢條件", "type": "object", "required": true,
      "schema": {
        "type": "object", "additionalProperties": false, "required": ["code", "options"],
        "properties": {
          "code": { "type": "string", "pattern": "^D[0-9]{3}$" },
          "options": {
            "type": "object", "additionalProperties": false, "required": ["limit", "active", "note"],
            "properties": {
              "limit": { "type": "integer", "minimum": 0, "maximum": 100 },
              "active": { "type": "boolean" },
              "note": { "type": ["string", "null"], "maxLength": 64 }
            }
          }
        }
      }
    },
    { "name": "ids", "label": "編碼", "type": "array", "required": true,
      "schema": { "type": "array", "minItems": 1, "maxItems": 100, "items": { "type": "integer", "minimum": 1 } } },
    { "name": "cursor", "label": "續傳游標", "type": "string", "required": false, "nullable": true, "default": null,
      "maxLength": 1024, "pattern": "^[A-Za-z0-9_+=/-]+$" }
  ],
  "rpa": {
    "sceneId": "demo-catalog-read", "revision": 1, "contentHash": "<contentHash>",
    "inputs": {
      "interfaceName": "demo.catalog.ReadService", "method": "findPage",
      "paramTypes": ["demo.catalog.Query", "java.util.List", "java.lang.String"],
      "args": ["{input.query}", "{input.ids}", "{input.cursor}"]
    }
  }
}
```

第一頁不給游標：

```bash
curl -s -X POST $BASE/api/v1/actions/ACT-0034/invoke -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"inputs": {"query": {"code": "D001", "options": {"limit": 0, "active": false, "note": null}}, "ids": [1, 1, 2]}}'
```

場景收到的 `args` 是 `[{"code":"D001","options":{"limit":0,"active":false,"note":null}}, [1,1,2], null]`。

下一頁把結果裡的 `nextCursor` 原樣放進 `inputs.cursor`，其他入參不變。知識庫不解碼、不改寫、也不保存游標，續傳是調用者自己帶回來的。每次調用只派發一次運行，不會自動翻頁。

**有游標的 Action 把 `cacheSec` 設為 0。** 否則同樣的參數在快取時間內會返回上一次的結果；保存時會提醒。

本地試用：`npm run demo:rpa`，在 **動力層 › Action** 打開「示例目錄：分頁查詢」。

## 3. 契約怎麼寫

| 欄位 | 用在 | 規則 |
| --- | --- | --- |
| `schema` | `object`、`array` | 必填。最外層的 `type` 要和入參的 `type` 一樣 |
| `maxLength` | `string` | 1 到 8192。寫了就是長文字，逐字傳遞；`pattern` 必填，整段匹配、分大小寫 |
| `nullable` | 清單以外的類型 | `true` 時接受明確的 `null` |
| `required` | 全部 | 不寫就是必填；`false` 時一定要有 `default` |
| `default` | 可選的入參 | 省略時交給場景的值，也要符合契約。必填的入參不能寫 |

`schema` 支持 JSON Schema 的一部分：

| `type` | 可以寫 |
| --- | --- |
| `string` | `pattern`、`minLength`、`maxLength`、`enum`、`const` |
| `integer`、`number` | `minimum`、`maximum`、`exclusiveMinimum`、`exclusiveMaximum`、`enum`、`const` |
| `boolean` | `enum`、`const` |
| `object` | `properties`、`required`、`additionalProperties`（只能是 `false`） |
| `array` | `items`、`minItems`、`maxItems` |

每一層都可以寫 `title` 和 `description`。允許 null 時寫成 `"type": ["string", "null"]`。

**不認識的約束不會被忽略。** `uniqueItems`、`oneOf`、`format`、`$ref` 等都不支持，保存時返回 400 `input_contract_invalid`，逐項說明在哪裡、可以用什麼。以前在文字或清單上寫 `maxItems`、`minLength` 會被默默丟掉，現在也會拒絕並說明該怎麼寫；已經保存的 Action 照常讀取。

沒有寫的上限按舊的規則算：文字 200 字，陣列 50 項。需求裡的 `code` 沒有寫 `maxLength`，就是這樣處理的。

`{input.x}` 引用這些入參時：

- 整個值只能是這一個引用，不能夾在文字裡，也不能放進 SQL 或守衛。
- 可以是 null 的入參要放在陣列或對象裡面，因為場景的頂層入參不能是 null。
- 代入後的內容不會再當成模板解析。

## 4. 上限

保存、預覽、試取值、調用和問答用同一份規則，後台在送出前也用這一份先檢查（`web/assets/input-contract.js`）。

| 項目 | 上限 |
| --- | --- |
| 一個值的嵌套層數、節點數、大小 | 12 層、2000 個、64 KB |
| 代入後整份場景入參 | 同上，再查一次 |
| 一份 schema 的嵌套層數、節點數、大小 | 30 層、2000 個、32 KB |
| `maxLength`、`maxItems`、`enum` | 8192 字、1000 項、200 個 |
| 檢查一個入參的時間 | 250 毫秒，到時間就中止並拒絕 |
| 一次最多列出的問題 | 20 項 |

長度按 JavaScript 的字串長度算：一個漢字算 1，一個 emoji 通常算 2。

還有幾種情況一律拒絕：

- `__proto__`、`constructor`、`prototype` 當鍵。
- 超過 2^53 的整數。JSON 解析時就已經變成別的數，沒辦法還原，請改用文字。
- schema 沒有宣告的欄位，以及 Action 沒有宣告的入參名，例如想用 `method` 蓋掉固定配置。
- 保存時：會讓檢查卡住的 `pattern`，例如 `(a+)+`。

## 5. 錯誤

所有檢查都在派發之前。訊息只寫路徑、原因、實際長度或個數、上限，不帶調用者給的值。

| 什麼時候 | HTTP 和 `code` | 例子 |
| --- | --- | --- |
| 保存 | 400 `input_contract_invalid` | `inputs.ids.schema.uniqueItems：不支持 uniqueItems；array 可以用：…` |
| 調用 | 400 `invalid_input` | `cursor：長度 1025，上限 1024`、`query.options.limit：要的是 integer，得到的是 string` |
| 調用 | 400 `missing_inputs` | 缺必填入參，附 `schema`、`maxLength`、`nullable` |
| 調用 | 400 `invalid_input` | `入參 query 的契約不能用：…`。直接推送到知識倉庫的契約寫錯時，不退回舊規則，一律不派發 |

`problems` 逐項帶 `path`、`code`、`message`，有長度或個數時另有 `actual` 和 `limit`：

```json
{ "path": "ids", "code": "too_many", "message": "有 101 項，上限 100", "actual": 101, "limit": 100 }
```

## 6. 記錄裡留什麼

對象、陣列和長文字只留型別、大小和 SHA-256 的前 12 位，用來核對是不是同一個值：

```json
{ "sealed": true, "type": "string", "size": 288, "sha256": "12ae51e3cbbb" }
```

| 地方 | 內容 |
| --- | --- |
| 執行記錄、接口返回的 `inputs` 和 `sceneInputs`、後台頁面 | 摘要 |
| 問答的答案、取值規劃、缺參數清單 | 摘要。對象、陣列和長文字不從問題裡猜，也不交給模型 |
| RPA 的錯誤訊息 | 裡面出現的入參換成 `…`，最多留 500 字 |
| 快取和合併用的鍵 | 雜湊 |
| 預覽（`POST /actions/{id}/preview`） | `inputs` 是完整的值，`masked` 是遮蔽後的樣子。後台先顯示遮蔽後的，按 **顯示完整內容** 才看得到 |

執行進行中時，本機的執行記錄檔裡有一份原值，服務重啟後才能接著派發；結束時刪掉，接口從不返回它。

返回結果照原樣給調用者，包括 `nextCursor`。這個欄位建議設 `private: true`：不交給模型，問答的答案文字裡也只寫摘要，`realtime` 裡仍有完整的值可以續傳。

**預覽兼顧兩個要求。** 需求既要預覽和原值逐項相同，又要求控制顯示。所以接口兩份都給，頁面預設只顯示遮蔽後的。

## 7. 後台

在 Action 的 **修改** 裡，第 4 步 **調用者入參**：

- 類型多了 **對象** 和 **陣列**，選了之後用 JSON 編輯 `schema`。文字可以填最長字數。
- **省略時** 選必填、給 null 或給預設值。
- 寫錯時在旁邊說明是哪個欄位，輸入的內容保留；換類型再換回來，寫過的內容還在。
- 改了 schema、上限、預設值或映射，要重新確認只讀；單獨授權的金鑰會暫停，等管理員重新確認。只改示例和說明不用。

試取值、調用和問答測試裡，對象和陣列用 JSON 填，長文字用多行框填，可以是 null 的另有一個勾選框。送出前先在頁面上檢查。

![預覽：對象、陣列和游標先顯示摘要](../images/input-contracts/preview.png)

## 8. 升級和退回

**升級不用遷移。** 用 v0.24.1 建了 33 個演示 Action 和一把有 7 個單獨授權的金鑰，換成這一版讀取：審閱版本、配置雜湊、只讀確認和授權狀態全部相同。

**退回 v0.24.1 之前，先停用用了新契約的 Action。** 實際用舊版讀過一次新版的資料：

- 其他 33 個 Action 和授權都不受影響，服務正常啟動。
- 有對象或陣列入參的 Action，調用返回 400，沒有派發。舊版也不能保存它們。
- 只用了長文字或 `nullable` 的 Action，舊版會忽略這兩項：超過 200 字的拒絕，不給游標時因為缺值而不派發，200 字以內的會去掉頭尾空白後照常派發。

再升級回來，內容和審閱版本都沒有變，不用重新確認。

找出要停用的 Action（在程序目錄執行，最後一個參數是知識倉庫的 `knowledge` 目錄）：

```bash
node --input-type=commonjs -e '
const fs = require("fs"), YAML = require("yaml"), dir = `${process.argv[1]}/actions`;
for (const f of fs.readdirSync(dir)) {
  const a = YAML.parse(fs.readFileSync(`${dir}/${f}`, "utf8"));
  if (a.enabled !== false && (a.inputs || []).some(d => d.schema || d.maxLength || d.nullable)) console.log(a.id, a.name);
}' "$DATA_DIR/repos/<倉庫>/knowledge"
```

## 9. 測試

| 檔案 | 內容 |
| --- | --- |
| `test/fetch-contract.test.js` | 首次和續傳、邊界（1024/1025 字、100/101 項）、拒絕的情況、存檔和重啟、記錄遮蔽、問答、授權；核對模擬 RPA 收到的 JSON 和派發次數 |
| `test/ui-contract.test.js` | 在瀏覽器裡定義、寫錯、換類型、保存、重開、預覽、試取值、調用、問答補參數 |
