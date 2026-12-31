# 經 API 上傳和發布 CSV 附件

狀態：已實作。設計見 [文檔庫附件（第一步：CSV）](../design/document-attachments.md)。本文中的金鑰、編號和內容都是虛構示例。

## 1. 結論

- 附件是文檔庫裡的獨立條目，編號 `FILE-0001`，和文檔一起放在文件夾裡；這一版只收 **CSV**。
- 人在後台、智能體經 API 都能上傳。上傳後是**草稿**，只有 contributor 以上看得到；發布後讀者才看得到。
- 在文檔正文寫 `[[FILE-0001]]` 引用：句子裡顯示成附件標籤，單獨一段顯示成卡片（可以展開前幾行、下載）。
- 文檔發布時，正文引用的**從未發布的附件**和**在這篇文檔裡上傳的新版本**同一提交一起發布。草稿記下這些附件的版本（`withFiles`），所以草稿的 `etag` 涵蓋附件：授權發布（`docs:publish`）不新增參數。
- 單獨發布附件的新版本等於修改引用它的每一篇已發布文檔，權限按那些文檔的發布規則判斷。
- 不新增角色、附加權限或 npm 依賴。

## 2. 端點

全部在 `/api/v1` 下，回應格式不變：`{ data, commit?, warnings?, problems? }`。上傳的請求體是 CSV 檔案本身（`Content-Type: text/csv`），不用 multipart。

| 方法 | 路徑 | 角色 | 用途 |
| --- | --- | --- | --- |
| GET | `/files?q=&folder=&sub=&status=&tags=&subjectId=&docId=&view=&limit=&cursor=` | consumer | 列表與搜索（名稱、說明、標籤、列名和 CSV 內容）；`view` 是 `pending`、`unreferenced`；讀者只看到已發布的 |
| POST | `/files?name=&folder=&summary=&tags=&docId=` | contributor | 上傳新附件；名稱也可以放在請求頭 `X-File-Name`（URL 編碼）；帶 `docId` 時默認放在那篇文檔的文件夾，隨它發布 |
| GET | `/files/{id}` | consumer | 詳情：表頭、行列數、版本、`linkedBy`、`etag`；contributor 另見 `pending` |
| GET | `/files/{id}/download?version=&pending=1` | consumer（`pending` 要 contributor） | 下載原檔（UTF-8 帶 BOM） |
| GET | `/files/{id}/rows?offset=&limit=&header=&version=&pending=1` | consumer（`pending` 要 contributor） | 讀成 JSON：`columns`、`rows`、`lines`、`total`、`next`；每次最多 5,000 行 |
| GET | `/files/{id}/diff?from=&to=` | contributor | 版本差異，按表格（`table`）和按行（`lines`）；默認待發布版本對當前版本 |
| GET | `/files/{id}/history` | consumer | 版本與提交記錄 |
| POST | `/files/{id}/versions?base=&note=&docId=` | contributor | 上傳新版本（待發布）；`base` 是讀到的 `etag` |
| DELETE | `/files/{id}/pending` | contributor（上傳者本人或負責人） | 丟棄待發布版本；從未發布的附件整個刪除 |
| POST | `/files/{id}/publish` | 見 §5 | 單獨發布 `{ etag?, note?, dryRun? }` |
| PATCH | `/files/{id}` | contributor | 整理：`summary`、`tags`、`subjects`；`name`、`folder` 限人 |
| POST | `/files/{id}/obsolete` | owner | 廢止 `{ reason, replacedBy? }`，仍可下載 |
| POST | `/files/register` | contributor（人） | 登記在 Git 裡直接放進 `docs/`、沒有編號的 `.csv` |
| DELETE | `/files/{id}` | 管理員 | 從倉庫刪除（Git 歷史保留） |

文檔端點只加欄位：`GET /docs/{id}` 加 `files`（正文引用的附件；讀舊版本時 `atVersion` 是發布那一版時附件的版本）和 `fileUpdates`（之後單獨發布的附件版本）；讀草稿時另有 `attachments`（發布時對每個附件做什麼）和 `withFiles`。`PUT /docs/{id}/draft` 的回應也帶 `attachments` 和 `withFiles`。`POST /docs/{id}/publish` 的 `dryRun` 和發布回應加 `attachments`。`GET /search` 加 `files`、`fileTotal`。

## 3. 上傳

```bash
curl -s -X POST "$BASE/api/v1/files?name=%E8%AA%BF%E6%92%A5%E5%96%AE%E5%B0%8E%E5%85%A5%E6%A8%A1%E6%9D%BF.csv&docId=DOC-0006" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: text/csv" --data-binary @調撥單導入模板.csv
```

回應 201：

```json
{
  "data": {
    "id": "FILE-0003", "name": "調撥單導入模板.csv", "status": "草稿", "version": null, "folder": "庫存/SOP",
    "rows": 1, "columns": 6, "header": ["調出倉代碼", "調入倉代碼", "SKU", "數量", "計劃出庫日", "備註"],
    "pendingVersion": 1, "forDoc": "DOC-0006", "etag": "2b3ff24353dd1995",
    "markdown": "[[FILE-0003]]", "normalized": null
  },
  "commit": "a1b2c3d",
  "warnings": []
}
```

把 `markdown` 寫進正文後保存草稿（`PUT /docs/{id}/draft`）。回應的 `attachments` 會列出這個附件的動作 `publish_first`。

上傳時的檢查：

| 情況 | 結果 |
| --- | --- |
| 不是 `.csv` 名稱；Excel 等二進位檔改了擴展名 | 415 `unsupported_media_type` |
| 沒有名稱、請求體為空 | 400 `invalid_input` |
| 超過 5 MB（`KNOWLEDGE_CSV_MAX_MB`，最大 20）、10 萬行或 500 列 | 413 `file_too_large` |
| UTF-16、無法識別的編碼、引號不成對 | 422 `invalid_csv`，引號不成對時帶 `error.line` |
| 含金鑰、權杖、密碼或私鑰 | 422 `secret_detected`，帶 `error.lines` |
| 含 DDE 等可執行的公式寫法（如 `=cmd\|...`） | 422 `unsafe_content`，帶 `error.lines` |
| GBK、分號或 Tab 分隔、列數不一致、像公式的儲存格 | 照常保存，`warnings` 說明；GBK 轉成 UTF-8 |
| 同一文件夾有同名附件、內容相同 | 200，返回已有的附件，`duplicate: true` |
| 同一文件夾有同名附件、內容不同 | 409 `duplicate_name`，`error.existing` 帶 `id`、`version`、`status`、`etag` |

所有 CSV 都保存成 UTF-8 帶 BOM（Excel 打開不亂碼），其餘位元組不變。

**列名寫明單位，讀者看到的數字就好讀。** 頁面預設把認得出單位的列換成易讀的寫法（2.59 億元、8.77%），讀者可以隨時切回原值；檔案、下載、差異和 API 都不變。儲存格裡只寫數字，不要自己寫成「2.59 億元」或加千分位，否則不能排序，也做不成圖表。

| 內容 | 列名 | 儲存格 | 頁面顯示 |
| --- | --- | --- | --- |
| 金額 | `預算金額_元`（或 `_萬元`、`_億元`） | `258700000.00` | 2.59 億元 |
| 比例，存小數 | `到場率`、`費用占比` | `0.087654` | 8.77% |
| 比例，存百分數 | `到場率_%` | `84.3` | 84.30% |
| 兩個比例的差 | `同比差_百分點` | `-2.5` | -2.50 個百分點 |
| 時長 | `開放時長_分鐘`、`布展天數` | `75.5` | 75.50 分鐘 |
| 數量 | `參觀人次`、`數量` | `23456` | 23,456 |
| 編號、日期 | `展館編碼`、`場次日期` | `00073` | 00073 |

以「率」「占比」結尾的列預設是小數：存 `84.3` 又沒寫 `%`，會顯示成 8,430.00%。完整的規則見 [number-display.md §3](../design/number-display.md#3-列名怎麼認)。

## 4. 更新：上傳新版本

```bash
curl -s "$BASE/api/v1/files/FILE-0003" -H "Authorization: Bearer $KEY"   # 記下 data.etag
curl -s -X POST "$BASE/api/v1/files/FILE-0003/versions?base=<etag>&docId=DOC-0006&note=%E5%8A%A0%E5%82%99%E8%A8%BB%E5%88%97" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: text/csv" --data-binary @調撥單導入模板.csv
```

- 新版本是**待發布**的，讀者仍看到當前版本。一個附件同時只有一個待發布版本；替換別人的待發布版本時 `warnings` 會說明。
- `base` 與當前 `etag` 不同時返回 409 `file_conflict`（有人先上傳了），`error.current` 帶最新狀態。
- 帶 `docId` 表示在那篇文檔裡上傳：它隨那篇文檔發布。這時服務端會改寫那篇文檔的草稿（只改 `withFiles`），回應帶 `draft: { id, from, etag }`，編輯器據此接著保存。
- `GET /files/{id}/diff` 比較待發布版本與當前版本：`table.rows` 裡 `+` 新增、`-` 刪除、`~` 修改（`changed` 是改了的列）、空格是沒變的行數。

## 5. 發布

### 5.1 隨文檔發布（推薦）

文檔發布時，服務端對正文引用的每個附件做一件事（`attachments[].action`）：

| action | 什麼時候 | 結果 |
| --- | --- | --- |
| `publish_first` | 附件從未發布 | 發布為 v1 |
| `publish_version` | 待發布版本是在這篇文檔裡上傳的 | 發布為新版本；`alsoUpdates` 列出同樣引用它、也會看到新版本的已發布文檔（只在[圖表](charts.md)裡用它的不列：圖表固定讀文檔發布時的版本） |
| `link` | 其他情況 | 不動；`pendingVersion` 表示別處還有待發布版本，不隨這篇發布 |

全部在同一個 Git 提交。文檔這一版的 `change.files` 記下發布時每個附件的版本，讀舊版本時據此顯示當時的附件版本。

**權限**：文檔的發布權限照舊（見 [經 API 發布文檔](doc-publish.md)）；附件的上傳者算作這一版的編寫者，四眼模板不能由他發布。**授權發布**：草稿的 `etag` 已涵蓋附件版本；審閱後在這篇文檔裡換了附件內容，`etag` 跟著變，返回 409 `stale_draft`；有人繞過這篇文檔換了草稿記下的附件，返回 409 `stale_attachment`，重新保存草稿並請用戶再審即可。

### 5.2 單獨發布

```bash
curl -s -X POST "$BASE/api/v1/files/FILE-0001/publish" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" -d '{"dryRun":true}'
```

`dryRun` 返回 `from`、`to`、`alsoUpdates`（會跟著看到新版本的已發布文檔）、`referrers`（引用它的全部已發布文檔；`charts` 是讀它的圖表數，`chartOnly` 表示只有圖表用它，不會跟著變）、`etag`，不寫入。

| 調用者 | 沒有已發布文檔引用它 | 有已發布文檔引用它 |
| --- | --- | --- |
| 人 · 貢獻者 | ✓ | 要能發布**每一篇**引用它的文檔：SOP、口徑定義等負責人模板返回 403 `approval_required`，`error.blocked` 列出被哪些文檔擋下 |
| 人 · 負責人 | ✓ | 同上；文檔指定了審閱人時只限名單（403 `forbidden`）；四眼模板不能發布自己上傳的版本（403 `four_eyes_required`） |
| 智能體 · 貢獻者 + `docs:publish` | ✓，必須附審閱過的附件 `etag` | 同左，並受上面的審閱人、四眼限制 |
| 其他智能體、管道 | 403 `agent_cannot_publish` | 403 `agent_cannot_publish` |

授權發布不附 `etag` 返回 400 `etag_required`；附的 `etag` 與當前待發布版本不符返回 409 `stale_attachment`。審計：版本記錄裡記 `publishedBy`、`withDoc`（隨哪篇文檔）、`via: api`；授權發布另記 `method: delegated`、`scope`、`reviewedEtag`。Git 提交說明如「[附件] 發布 FILE-0001 v2（更新 DOC-0002，授權金鑰 文檔助手（…，docs:publish））：加備註列」。

## 6. 讀

- `GET /files/{id}/rows?offset=0&limit=200`：解析好的儲存格，第一行默認是表頭（`header=0` 關閉）。
- `GET /files/{id}/download`：原檔；回應頭 `Content-Disposition: attachment`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox`，瀏覽器不會把它當網頁打開。
- 讀者看到的 `[[FILE-…]]`：從未發布的附件當作不存在，不會透露待發布版本。
- 文檔導出壓縮包（`GET /docs/export?format=zip`）含被導出文檔引用的已發布 CSV，正文裡的 `[[FILE-…]]` 換成包內鏈接。

## 7. 在 Git 裡直接操作

- 已發布的檔案在 `docs/<文件夾>/FILE-0001-<名稱>.csv`，元數據在 `docs/_files/FILE-0001.yaml`，待發布版本在 `docs/_drafts/FILE-0001.csv`。
- 保留 `FILE-0001-` 前綴的移動、改名照常載入；直接改了內容會在附件頁提示，人可以「確認為新版本」（`POST /files/{id}/publish` 帶 `confirmGitEdit: true`）。
- 沒有前綴的 `.csv` 出現在文檔庫的「待登記」（`GET /docs?view=unregistered` 的 `unregistered`，`type: csv`），用 `POST /files/register` `{ path, name?, folder?, summary? }` 轉成草稿附件（限人）。
