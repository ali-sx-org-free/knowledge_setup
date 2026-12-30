# 主體的重要性等級

狀態：已實作。本文的提交編號是示例，主體來自示例資料。

## 1. 等級

每個主體可以評一個重要性等級，欄位是 `importance`：

| 等級 | 含義 |
| --- | --- |
| `A` | 最重要 |
| `B` | 次於 A |
| `C` | 次於 B |
| `D` | 次於 C |
| `Other` | 其他領域的主體，不參與 A–D 的比較 |
| 沒有值（`null`） | 還沒評級；界面不顯示等級，知識倉庫的檔案裡也沒有這個欄位 |

- **選填。** 升級後，原有主體都是沒有評級，不需要遷移。沒有評級不等於 `D`。
- **只影響顯示、篩選和排序。** 不改變有效性層級（L0 / L1 / L2）、重驗優先級（仍是「使用次數 × 出錯代價」）、問答的依據和引用。
- **別名不設重要性。** 請設在它指向的規範主體上。
- **不是 `domain`。** `Other` 只表示「不在這套 A–D 比較之內」，不改主體的領域代碼。
- **權限。** 讀取要 `consumer`，修改要 `contributor`，和改名稱、定義、出錯代價相同。

寫入時不分大小寫（`a`、`OTHER` 都可以），保存為上表的寫法。

## 2. 智能體統一評級

適合「按同一個標準把全部主體評一遍」或「把一批主體重新調整」。智能體教程（`GET /api/v1/prompt?role=producer`）的「評重要性」一節寫了同樣的步驟。

### 2.1 找要評的主體

```bash
curl -s -H "Authorization: Bearer $KEY" \
  "$BASE/api/v1/subjects?view=all&importance=none&sort=id&limit=1000"
```

`view=all` 不含別名；`page.total` 是總數，超過 1000 個用 `offset` 翻頁。各等級現在有幾個：

```bash
curl -s -H "Authorization: Bearer $KEY" "$BASE/api/v1/subjects/facets?view=all"
# data.groups.importance → {"A":2,"B":1,"C":1,"Other":1,"none":19}
```

### 2.2 先看計畫

`items` 給每個主體寫各自的等級，一次最多 500 個：

```bash
curl -s -X POST -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  "$BASE/api/v1/subjects/batch" -d '{
    "items": [
      {"id": "S-INV-0012", "importance": "A"},
      {"id": "S-INV-0013", "importance": "B"},
      {"id": "S-ORD-0001", "importance": "Other"}
    ],
    "dryRun": true
  }'
```

```json
{
  "data": {
    "updated": [
      { "id": "S-INV-0012", "name": "可售庫存", "changes": { "importance": { "from": null, "to": "A" } } },
      { "id": "S-INV-0013", "name": "實物可用庫存", "changes": { "importance": { "from": null, "to": "B" } } },
      { "id": "S-ORD-0001", "name": "訂單中心", "changes": { "importance": { "from": null, "to": "Other" } } }
    ],
    "skipped": [],
    "message": "[批量] 重要性 A 1、B 1、Other 1（3 個主體）"
  }
}
```

已經是目標等級的、找不到的、是別名的主體列在 `skipped`，寫明原因，不影響其他主體。

### 2.3 提交

用戶看過計畫後，去掉 `dryRun` 再發一次。全部主體在一次 Git 提交裡完成，回應多了 `commit` 和 `"undoable": true`。沒有任何變化時 `commit` 是 `null`，不產生提交。

### 2.4 撤銷

```bash
curl -s -X POST -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  "$BASE/api/v1/subjects/batch/undo" -d '{"commit": "0af6c4c"}'
```

每個主體回到批量之前的等級（原來沒有評級的回到沒有評級）。撤銷寫一個反向提交，不改 Git 歷史；批量之後等級又被改過的主體會跳過。在後台的變更記錄裡也能撤銷。

### 2.5 把一批主體改成同一個等級

用 `set.importance`，配 `ids` 或 `query`（與主體列表相同的篩選條件）；可以和 `set` 的其他欄位、`addTags`、`removeTags` 一起用：

```json
{ "query": { "view": "all", "domain": "WMS", "importance": "none" }, "set": { "importance": "C" }, "dryRun": true }
```

`"importance": null` 清除等級。

## 3. 其他接口

| 接口 | 重要性的用法 |
| --- | --- |
| `GET /subjects` | 每行帶 `importance`（別名沒有這個欄位）。篩選 `importance=A,B`；排除 `importance=!Other`；還沒評級 `importance=none`。排序 `sort=-importance` 是最重要的在前，`sort=importance` 是 D 在前；兩種排序下 `Other` 和沒有評級的都排在 A–D 後面 |
| `GET /subjects/facets` | `groups.importance` 是各等級的數量，`none` 是還沒評級的 |
| `GET /subjects/{id}` | `subject.importance` |
| `POST /subjects` | 可帶 `importance` |
| `PATCH /subjects/{id}` | `importance` 修改，`null` 或空字串清除；不帶就不變 |
| `POST /batch` | `subject.create`、`subject.update` 同上 |
| `POST /subjects/import` | 每行可帶 `importance`；表格的表頭寫「重要性」或 `importance` |
| `GET /subjects/export` | 預設多一欄「重要性」，放在最後，原有各欄的位置不變 |
| `GET /schema` | `importance` 列出各等級的含義 |

## 4. 錯誤

| 情況 | 狀態 | `error.code` |
| --- | --- | --- |
| 等級不是 A、B、C、D、Other | 400 | `invalid_input` |
| 篩選的 `importance` 不是上面的值或 `none` | 400 | `invalid_input` |
| 新建、修改別名時設了重要性（批量時列在 `skipped`，不報錯） | 400 | `invalid_input` |
| `items` 和 `ids`、`query`、`set`、`addTags`、`removeTags` 一起用 | 400 | `invalid_input` |
| `items` 是空的、超過 500 項、有重複的 `id`，或某一項沒寫 `id` 或 `importance` | 400 | `invalid_input` |
| 金鑰只有 `consumer` 權限 | 403 | `forbidden` |
| 撤銷的提交不是批量整理 / 已經撤銷過 | 404 / 409 | `not_found` / `already_undone` |

`items` 漏寫 `importance` 會整個請求報錯，不當成清除；要清除就寫 `null`。

## 5. 後台

- **主體列表**：「重要性」欄，點格子直接改；可以排序、分組，欄位選單裡可以隱藏。
- **導航欄**：「重要性」一組，顯示每個等級的數量，點一下篩選；把主體拖到某個等級上就是改成這個等級。搜索框可以寫 `重要性:A`。
- **主體頁**：評過級的在標題旁顯示「重要性 A」，主體資訊裡可以直接改；沒有評級的不顯示等級，只有能修改的人看到「設定等級」。
- **批量**：選中主體後，**更多 › 重要性**（快捷鍵 `i`），提交前看計畫，可撤銷。
- 新增和編輯主體的對話框、批量導入、生成的主體手冊也支持。

## 6. 升級與退回

- 升級不改動任何已有的檔案。
- 只有評過級的主體，YAML 裡才有 `importance: A` 一行。在 Git 中直接改檔案時寫了不認識的值，載入時當作沒有評級，不影響其他資料。
- 退回舊版本後，舊版本不顯示也不使用這個欄位。

實作：`src/store/model.js`（`IMPORTANCE`、`parseImportance`）、`src/store/subject-query.js`（篩選、排序、計數、`importanceItems`）、`src/store/store.js`、`web/assets/subjects.js`。測試：`test/subject-importance.test.js`、`test/ui-importance.test.js`。
