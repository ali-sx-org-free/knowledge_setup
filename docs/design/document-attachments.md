# 文檔庫附件（第一步：CSV）：上傳 CSV，並在文檔中鏈接

設計稿 v2 · 2026-12-09 · **狀態：已實作**（§12 的 5 個問題按推薦定案；實作時的細化見 §13）

上一版（v1）一次設計了 CSV、Excel、Word、PDF 四種格式。按評審意見，這一版**先只做 CSV**：CSV 是文字檔，放進知識倉庫和 Markdown 文檔一樣能逐行比較、能被 Git 壓縮，對文檔庫現有設計的衝擊最小。v1 一次設計了四種格式，之後加其他格式時再參考；本文的資料模型留了 `type` 欄位，加格式時不用改。

核對所依據的版本：知識庫 `ali-sx-org-free/knowledge_setup` `main` @ `1da9cb6`（v0.7.0）。文中的附件編號 `FILE-0001` 到 `FILE-0004`、`DOC-0006` 和金鑰編號是為了說明而虛構的；`DOC-0002《跨倉調撥作業 SOP》`取自「載入示例資料」。示意圖是在真實後台頁面上用示例資料加上新元素截出來的。

## 0. 一頁摘要

- **只做 CSV。** 人在後台、智能體經 API，都能把 `.csv` 上傳到文檔庫，在文檔裡鏈接，讀者在頁面上直接看表格、下載原檔。
- **不違反原設計。** 原設計 §4.7 不讓 Word、PDF、Excel 進 Git，理由是「二進位檔讓倉庫變大、無法比對版本」。CSV 不是二進位檔，這兩條都不成立，所以存儲、版本歷史、差異比較全部沿用文檔庫現有的做法，不需要配額、LFS 或外部存儲。
- **附件是文檔庫裡的一個條目，編號 `FILE-0001`。** 和文檔一起放在文件夾裡：已發布的在文件夾目錄（在 GitHub 上會顯示成表格），未發布的在 `_drafts/`，說明和版本記錄在 `_files/FILE-0001.yaml`。一個 CSV 可以被多篇文檔引用。
- **鏈接寫 `[[FILE-0001]]`，**和引用主體、文檔的寫法一樣。句子裡顯示成附件標籤，單獨一段時顯示成卡片，卡片可以展開看前幾行。默認跟隨附件最新的已發布版本。
- **智能體上傳，人來發布。** 正文用到的未發布 CSV 隨文檔一起發布；授權發布（`docs:publish`）沿用現有的 `etag`，**不新增參數**：草稿會記下要一起發布的附件版本，所以草稿的 `etag` 已經涵蓋它們。
- **改附件等於改引用它的文檔。** 發布 CSV 的新版本時，權限按引用它的每篇文檔的發布規則判斷，SOP 的表格和 SOP 正文受同樣的審閱約束。
- **API 一套 `/files`。** 上傳、上傳新版本、發布、下載、讀成 JSON 行、版本差異；不新增角色、附加權限和 npm 依賴。

## 1. 這一版收窄了什麼

| 項目 | v1（四種格式） | v2（只做 CSV） |
| --- | --- | --- |
| 格式 | CSV、Excel、Word、PDF | CSV |
| 存儲 | 二進位進 Git，推翻原設計 §4.7，要總配額 | 文字進 Git，與 Markdown 文檔相同；只有單檔上限 |
| 讀舊版本 | 元數據記 Git blob ID | 同左（一行欄位，讀取最簡單） |
| 版本差異 | 表格按儲存格，Word、PDF 轉文字再比 | 直接逐行比較，沿用文檔的差異算法 |
| 上傳檢查 | 內容嗅探、巨集、加密、舊格式、解壓上限、worker 抽取 | 編碼、能否解析、大小、機密、公式 |
| 預覽 | 服務端抽取內容；PDF 用瀏覽器打開 | 直接解析 CSV 顯示表格 |
| 授權發布的審閱版本 | 新增 `attachmentsEtag` | 不新增，草稿 `etag` 已涵蓋 |
| 固定版本 `[[FILE-0001#v2]]` | 有 | 不做；文檔每次發布記下附件版本，看歷史版本時按記錄顯示 |
| 按段讀取、問答引用、JSONL 導出 | 有 | 不做；智能體讀 JSON 行就夠 |
| 打包下載、轉成文檔 | 有 | 不做 |
| 新增模組 | 4 個 | 3 個：附件庫、共用 CSV 解析、附件路由 |

---

## 2. 現狀

- 文檔庫的附件只收 PNG、JPEG、GIF、WebP 圖片（`src/store/docs.js` 的 `ASSET_TYPES`），其他類型返回 415。
- 正文裡寫 `[說明](assets/x.csv)` 不會變成可點的鏈接：鏈接只允許 `http`、`https`、`mailto` 和站內 `#`（`web/assets/markdown.js` 的 `safeHref`）。
- 系統裡已經有 CSV 解析：主體批量導入的 `parseTable`（`web/assets/subjects.js`），處理引號、引號轉義、單元格內換行，自動識別逗號、分號、Tab。本方案把它的分詞部分抽成前後端共用的 `web/assets/csv.js`（同 `markdown.js` 的做法），主體導入改用它，行為不變。

## 3. 存儲

### 3.1 倉庫結構

```
knowledge/
  docs/
    _files/
      FILE-0001.yaml                    附件的說明、標籤、關聯、版本記錄
    _drafts/
      DOC-0002.md                       文檔草稿（現有）
      FILE-0001.csv                     待發布的新版本
      FILE-0004.csv                     從未發布的附件
    _assets/DOC-0001/flow.png           文檔圖片（現有，不變）
    庫存/
      SOP/
        DOC-0002-跨倉調撥作業 SOP.md
        FILE-0001-調撥單導入模板.csv      已發布的當前版本
        FILE-0002-調撥差異登記表.csv
        FILE-0003-倉庫代碼對照表.csv
```

- **和文檔同一套規則**：已發布的在文件夾目錄，未發布的在 `_drafts/`；發布時在一個提交裡移到目標文件夾（首次）或覆蓋已發布檔（新版本）。`git log --follow` 就是附件的版本歷史，`git diff` 能逐行看到改了什麼。
- **檔名** `FILE-0001-<名稱>.csv`，名稱中檔名不允許的字元換成 `-`（同文檔標題）。CSV 不能寫 front matter，所以**以檔名開頭的 `FILE-` 編號為準**：在 Git 裡移動、改名時保留編號前綴，系統照樣認得。
- **在 GitHub 上看**：GitHub 把 512 KB 以內、用逗號分隔、每行列數一致的 CSV 顯示成可搜索的表格（[Working with non-code files](https://docs.github.com/en/repositories/working-with-files/using-files/working-with-non-code-files)）；更大的顯示原文，仍然可以看差異。
- `_files` 是新的保留名（`_` 開頭的名稱本來就是保留名）。

### 3.2 元數據 `_files/FILE-0001.yaml`

```yaml
id: FILE-0001
name: 調撥單導入模板.csv               # 顯示名，也是下載時的檔名
type: csv                             # 這一版只有 csv；以後加格式時擴充
status: 已發布                         # 草稿 / 已發布 / 已廢止
version: 2                            # 當前已發布版本
summary: 批量建調撥單時導入的模板：調出倉、調入倉、SKU、數量和計劃出庫日。
tags: [SOP, 模板]
subjects: [S-INV-0005]                # 關聯主體（同文檔，不帶有效性）
folder: 庫存/SOP                       # 只在從未發布時用；已發布的以目錄為準
csv: { delimiter: ",", columns: 8, rows: 4, encoding: gb18030 }   # 最近一版的解析結果；encoding 是上傳時的原始編碼
versions:
  - { version: 1, size: 1650, sha256: 0d6f3e…, blob: 8a1c2b…, publishedAt: 2026-11-25T08:40:00Z, publishedBy: { kind: human, id: user-1a2b3c4d, name: 王五 }, withDoc: DOC-0006, note: 首次發布 }
  - { version: 2, size: 1932, sha256: 9f2c41…, blob: 3b18e5…, publishedAt: 2026-12-01T02:12:00Z, publishedBy: { kind: human, id: user-1a2b3c4d, name: 王五 }, note: 增加備註列 }
pending:                               # 待發布的新版本，最多一個
  { version: 3, size: 2105, sha256: 4be1c0…, blob: e51a9d…, uploadedAt: 2026-12-09T02:50:00Z, uploadedBy: { kind: agent, id: agent-5b8e2f10, name: 文檔助手 }, forDoc: DOC-0002, note: 增加批次號列 }
createdAt: 2026-11-25T08:30:00Z
createdBy: { kind: human, id: user-1a2b3c4d, name: 王五 }
```

- `name` 在同一文件夾內不重名（不分大小寫）。
- `versions` 記每個已發布版本；`blob` 是 Git blob ID，上傳時就能算出，讀舊版本用 `git cat-file blob`，不用翻提交歷史。
- API 返回的 `etag` = 待發布版本（沒有時為當前版本）的 `sha256` 前 16 位，代表「審閱過的那一版內容」，用法同文檔草稿的 `etag`。

### 3.3 編碼與上限

| 項目 | 規則 |
| --- | --- |
| 編碼 | 接受 UTF-8（有沒有 BOM 都可以）和 GBK / GB18030（中文 Windows 的 Excel「另存為 CSV」默認是它）。**一律保存為 UTF-8 帶 BOM**，Excel 雙擊打開不會亂碼，Git 和 GitHub 也能正確顯示。轉換在上傳回應裡說明（`normalized`）。其他編碼（UTF-16 等）返回 422，提示在 Excel 選「CSV UTF-8」另存 |
| 內容 | 除了編碼和 BOM，**不改內容**：分隔符、引號、換行原樣保留 |
| 分隔符 | 從表頭識別逗號、分號、Tab，記在 `csv.delimiter`。非逗號的檔案 GitHub 不會顯示成表格，上傳時提醒 |
| 大小 | 單個不超過 5 MB（`KNOWLEDGE_CSV_MAX_MB` 可調，最大 20）；不超過 100,000 行、500 列 |

5 MB 大約是幾萬行的明細，足夠放模板、代碼表、一段時間的記錄；更大的數據應該放在數據庫，用動力層的 Action 查詢。

### 3.4 在 Git 中直接修改

| 在 Git 中做的事 | 系統的處理 |
| --- | --- |
| 移動、改名但保留 `FILE-0001-` 前綴 | 按新位置載入，編號不變，鏈接不受影響 |
| 直接改了已發布 CSV 的內容 | `sha256` 與元數據不符，附件頁標「在 Git 中直接修改」並顯示差異，負責人可以「確認為新版本」（同文檔的 §4.8） |
| 在文件夾裡放入沒有 `FILE-` 前綴的 `.csv` | 列在現有的「待登記」視圖，登記後分配編號、改名、補元數據，成為草稿附件 |
| 元數據格式錯誤、編號重複、原檔不見了 | 記入載入錯誤（總覽頁顯示），不影響其他附件 |

## 4. 上傳檢查

按順序做，都在寫入事務之外完成，不佔用知識庫的寫入鎖。CSV 解析很快，5 MB 在一秒內，不需要另開執行緒。

1. **大小**：超過上限直接 413 `file_too_large`。
2. **是不是文字**：含 NUL 字元返回 415 `unsupported_media_type`，提示「看起來不是 CSV（可能是 Excel 檔改了擴展名），請在 Excel 裡另存為 CSV」。擴展名必須是 `.csv`。
3. **編碼**：按 §3.3 判斷和轉換。
4. **能否解析**：用共用的 `csv.js` 解析。引號不成對返回 422 `invalid_csv` 並指出從第幾行開始；各行列數不一致只提醒（`warnings`），列出前幾處。空檔返回 400。
5. **機密**：對全文跑體檢 D10 的 `findSecrets`，命中返回 422 `secret_detected`（同保存文檔）。
6. **公式**：以 `=`、`+`、`-`、`@` 開頭且不是數字的儲存格，用 Excel 打開時可能被當成公式執行。數量記在元數據，附件頁提示，回應帶 `warnings`；含 DDE 寫法（`cmd|`、`DDE(`、`msexcel|` 等）的拒絕（422 `unsafe_content`）。不改寫內容（現有的主體導出會在這類儲存格前加 `'`，那是我們自己生成的檔案；上傳的檔案保持原樣）。
7. **同名**：同一文件夾已有同名附件時，內容相同直接返回已有的（200，`duplicate: true`，重試不會重複）；內容不同返回 409 `duplicate_name`，帶已有附件的編號，讓調用方決定上傳為新版本還是改名。

通過後進入事務：分配編號，寫入 CSV 和元數據，一次提交，之後非同步推送（現有行為）。

## 5. 版本與發布

### 5.1 狀態

| 狀態 | 含義 | 誰看得到 |
| --- | --- | --- |
| 草稿 | 從未發布，只有待發布版本 | contributor 以上 |
| 已發布 | 有當前版本；可能另有一個待發布的新版本 | 所有人；待發布版本只有 contributor 以上 |
| 已廢止 | 保留，可以下載，指向替代者 | 所有人 |

讀者（consumer、問答、導出）只看到已發布的版本，和文檔一樣。

### 5.2 鏈接跟隨最新的已發布版本

- `[[FILE-0001]]` 永遠指向附件當前的已發布版本，和 `[[DOC-0003]]` 指向那篇文檔的當前版本一致。代碼表、模板更新一次，引用它的文檔都拿到新版。
- 文檔每次發布時，在本版本的 `change.files` 記下當時引用的附件版本，例如 `{ FILE-0001: 2, FILE-0003: 1 }`。在文檔歷史裡打開舊版本時，附件按這份記錄顯示和下載，可以追溯「v1 發布時讀者看到的是哪一版 CSV」。
- 固定引用某一版（`[[FILE-0001#v2]]`）這一版不做，需要時再加（§11）。

### 5.3 隨文檔發布

文檔發布時，以下附件在同一個提交裡發布：

1. 正文引用了、但**從未發布過**的附件（否則讀者看到壞鏈接）；
2. 正文引用了、待發布版本是**在這篇文檔裡上傳的**（`pending.forDoc` 是這篇文檔）的附件。

其他附件的待發布版本不動，文檔照樣鏈接它們的當前版本。

**草稿記下要一起發布的附件版本。** 保存草稿時（以及在已有草稿的文檔裡上傳附件時），系統把上面兩類附件的 `etag` 寫進草稿的 front matter：

```yaml
withFiles:
  FILE-0001: 4be1c0a9e2f37d11     # v3 待發布，在本文檔上傳
  FILE-0004: 77d0a4c19b35e820     # 從未發布
```

這樣附件換了內容，草稿的 `etag` 也跟著變。結果是：

- **授權發布不用新參數。** `docs:publish` 的金鑰照舊附上用戶審閱時讀到的草稿 `etag`；用戶審閱後附件被換過，`etag` 不一致，返回現有的 409 `stale_draft`。
- 發布時再核對一次：`withFiles` 裡的版本必須仍是附件當前的待發布版本，否則返回 409 `stale_attachment`（例如有人繞過這篇文檔直接上傳了新版本），請重新保存草稿並請用戶再審。
- `dryRun` 和讀草稿（`GET /docs/{id}?draft=1`）返回 `attachments`，逐條說明會發生什麼：

```json
"attachments": [
  { "id": "FILE-0001", "name": "調撥單導入模板.csv", "action": "publish_version", "from": 2, "to": 3, "alsoUpdates": ["DOC-0006"] },
  { "id": "FILE-0004", "name": "2026 年調撥記錄.csv", "action": "publish_first", "to": 1 },
  { "id": "FILE-0003", "name": "倉庫代碼對照表.csv", "action": "link", "version": 1 }
]
```

`alsoUpdates` 是還有哪些已發布文檔引用這個附件，發布後它們也會看到新版（權限見 §5.4）。只在交互圖表裡用它的文檔不列：圖表固定讀文檔發布時的版本（見 [interactive-charts.md](interactive-charts.md) §4）。

### 5.4 改附件等於改引用它的文檔

不管是隨文檔發布，還是在附件頁單獨發布（`POST /files/{id}/publish`），發布附件的新版本都按「引用它的已發布文檔」判斷權限：

| 情況 | 誰能發布 |
| --- | --- |
| 沒有已發布文檔引用它 | 同「知識條目」模板（`approval: contributor`）：人類貢獻者以上；授權發布的金鑰附附件的 `etag` |
| 有已發布文檔引用它 | 必須能發布**每一篇**這樣的文檔：逐篇按模板的 `approval`、指定審閱人（`ownerIds`）、四眼（上傳這一版的人或金鑰算作編寫者）判斷，用的是發布文檔的同一段代碼 |

- 被 SOP 引用的 CSV，更新它要 SOP 的審閱人來發布。
- 兩篇文檔的指定審閱人沒有交集時返回 403，列出卡住的文檔，由管理員發布。
- 被更新的文檔不產生新版本（正文沒變），文檔頁的版本時間線多一條「附件 FILE-0001 更新到 v3」。

### 5.5 丟棄、廢止、刪除

- **丟棄待發布版本**：上傳者本人或負責人；從未發布的附件整個刪除。刪除從未發布的文檔草稿時，在它裡面上傳、沒被其他文檔引用的未發布附件一起刪除（同一提交），不留孤兒。
- **廢止**：負責人或管理員，填原因和可選的替代者。引用它的文檔顯示刪除線和替代者，體檢 D6 提醒。原檔仍可下載。
- **管理員刪除**：移出工作目錄，引用它的文檔顯示「附件不存在」。原檔仍在 Git 歷史裡；要徹底清除（例如誤傳了機密）需要在倉庫上改寫歷史，這是運維操作，不在系統內提供。

## 6. 在文檔中鏈接

### 6.1 寫法與顯示

| 寫法 | 顯示 |
| --- | --- |
| 句子中的 `[[FILE-0001]]` | 附件標籤：CSV 標記、名稱、版本、下載按鈕；點名稱打開附件頁 |
| 單獨一段的 `[[FILE-0001]]` | 附件卡片：名稱、說明、版本、大小、行列數；「展開」顯示表頭和前 5 行，「下載」 |
| `[自訂文字](#file/FILE-0001)` | 普通站內鏈接，打開附件頁 |

`[[…]]` 的解析不用改：現有的 `REF_RE` 已經允許 1 到 4 個大寫字母的前綴，`FILE-0001` 能匹配；`kindOfId` 加上 `FILE` → `file`，`resolveRef` 加一個分支。

| 狀態 | 顯示 |
| --- | --- |
| 已發布 | 正常標籤或卡片 |
| 有待發布版本（只在草稿預覽和修訂中） | 標「v3 待發布」，琥珀色；讀者看到的仍是已發布版本 |
| 已廢止 | 刪除線，提示替代者 |
| 不存在，或讀者看不到（從未發布） | 紅色虛線框，同現有的 `ref-missing` |

### 6.2 體檢

| 規則 | 檢查 | 級別 |
| --- | --- | --- |
| D6（擴充） | 引用的附件不存在；`#file/FILE-…` 鏈接指向不存在的附件 | 錯誤 |
| D6（擴充） | 引用了已廢止的附件 | 提醒 |
| D13（新） | 引用了未發布的附件，或有在本文檔上傳的待發布版本：發布時會一併發布 | 提醒 |
| D13（新） | 引用的 CSV 有像公式的儲存格 | 建議 |

### 6.3 導出

| 導出 | 附件的處理 |
| --- | --- |
| Markdown 壓縮包（`GET /docs/export?format=zip`） | 已發布的 CSV 按文件夾放入，`[[FILE-…]]` 改成包內相對鏈接 |
| 下載文檔 `.md`、JSONL | 原樣，保留 `[[FILE-…]]` |
| 打印版 | 附件顯示成「調撥單導入模板.csv（FILE-0001 v2）」 |

## 7. 頁面

### 7.1 文檔庫列表

圖 1 文檔庫列表（示意）：

![文檔庫列表示意](../images/document-attachments/01-library.png)

- 文件夾裡文檔和 CSV 一起列出，名稱前有 MD、CSV 標記；附件的副標題是編號、大小、行列數、被幾篇文檔引用。
- 工具欄加「全部 / 文檔 / 附件」；頁頭加「上傳檔案」；把 CSV 拖到列表就上傳到當前文件夾，可以一次拖多個。
- 智能視圖加「待發布的附件」「未被引用的附件」。右側預覽顯示說明、表頭、被引用。

### 7.2 編輯器

圖 2 編輯器：上傳 CSV 並插入正文（示意）：

![編輯器上傳 CSV 示意](../images/document-attachments/02-editor.png)

- 工具欄加「附件」按鈕；也可以把 CSV 拖到正文或右側面板。圖片照舊插入正文。
- 上傳時在游標處先放佔位，完成後換成 `[[FILE-0004]]`；失敗時佔位換成錯誤說明。
- 附件默認放在本文檔的文件夾，記 `forDoc`，所以隨本文檔發布（§5.3）。
- 同名時彈窗選「上傳為 FILE-0001 的新版本」「另存為新附件」或取消。
- 右側「附件與圖片」面板列出狀態；體檢 D13 提示哪些附件會隨文檔發布。

### 7.3 文檔頁

圖 3 文檔頁：附件標籤、卡片和展開預覽（示意）：

![文檔頁附件示意](../images/document-attachments/03-document.png)

- 正文裡的附件標籤點名稱打開附件頁，點 ⤓ 下載；文末卡片可以展開前 5 行。
- 右側「附件」面板列出全部附件和下載，底部說明本版發布時的附件版本。

### 7.4 附件頁

圖 4 附件頁：表格預覽、版本差異、被引用（示意）：

![附件頁示意](../images/document-attachments/04-file.png)

- 地址 `#file/FILE-0001`。頂部：名稱、編號、版本、大小、發布人；操作有下載、上傳新版本、歷史、在 Git 中查看、更多（移動、改名、廢止）。
- 有待發布版本時顯示提示條：誰上傳、說明、隨哪篇文檔提交；可以預覽、下載、發布。
- **預覽**：第 1 行當表頭，最多顯示前 200 行，可以按列排序和篩選（只在瀏覽器裡，不改檔案）。
- **版本差異**：「按表格」把新增、刪除的列和行、改動的儲存格著色；「按行」顯示原文的逐行差異（沿用文檔的差異算法）。
- 右側：說明、格式（編碼、分隔符）、大小和行列數、狀態、文件夾、Git 路徑、標籤、關聯主體；被引用（標出發布新版本會更新哪些文檔）；版本時間線，每版可下載。

### 7.5 其他頁面

| 頁面 | 變化 |
| --- | --- |
| 總覽 | 文檔面板加上附件數、待發布、未被引用 |
| 全局搜索 | 結果多一組「附件」，命中內容時顯示所在行 |
| 主體頁 | 「相關文檔」一併列出關聯了它的附件 |
| 變更記錄 | 附件的提交以 `[附件]` 開頭，可以篩選 |
| 接入 › API 金鑰 | 不變；`docs:publish` 的說明補一句「含隨文檔發布的附件和附件的新版本」 |

提交說明（繁體原文，與現有規則一致）：

```
[附件] 上傳 FILE-0004《2026 年調撥記錄.csv》（3.2 MB，GBK 已轉為 UTF-8，隨 DOC-0002）
[附件] 上傳新版本 FILE-0001 v3（待發布）：增加批次號列
[附件] 發布 FILE-0001 v3（更新 DOC-0002、DOC-0006）：增加批次號列
[文檔] 發布 DOC-0002 v2（一併發布附件 FILE-0001 v3、FILE-0004 v1，授權金鑰 文檔助手（agent-5b8e2f10，docs:publish））：用戶已審閱並同意
[附件] 移動 FILE-0003 → 倉儲/代碼表
[附件] 廢止 FILE-0002，由 FILE-0011 替代
```

## 8. 權限

沿用現有角色和身份類型，不新增角色和附加權限。

| 操作 | consumer | contributor · 智能體或管道 | contributor · 人 | owner（人） | 管理員 |
| --- | --- | --- | --- | --- | --- |
| 讀已發布和已廢止的附件：列表、詳情、下載、預覽、JSON 行、差異 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 讀從未發布的附件和待發布版本 | — | ✓ | ✓ | ✓ | ✓ |
| 上傳附件、上傳新版本、在草稿中鏈接 | — | ✓ | ✓ | ✓ | ✓ |
| 改說明、標籤、關聯 | — | ✓ | ✓ | ✓ | ✓ |
| 改名、移動 | — | — | ✓ | ✓ | ✓ |
| 發布附件、隨文檔發布 | — | ² | 按 §5.4 | 按 §5.4 ¹ | ✓ |
| 丟棄待發布版本、刪除從未發布的附件 | — | 上傳者本人 | 上傳者本人 | ✓ | ✓ |
| 廢止 | — | — | — | ✓ ¹ | ✓ |
| 從倉庫刪除已發布的附件 | — | — | — | — | ✓ |

¹ 文檔或所在文件夾指定了 `ownerIds` 時，必須是其中之一（同文檔）。

² 只有疊加了 `docs:publish` 的「智能體 + 貢獻者」金鑰（授權發布）：隨文檔發布時附草稿的 `etag`，單獨發布附件時附附件的 `etag`；同樣受 ¹、§5.4 和四眼限制。其他智能體和管道返回 403 `agent_cannot_publish`。

- **不新增 `files:publish`**：文檔發布本來就會帶出附件，附件更新又等於修改文檔；拆成兩個權限會出現「能發布 SOP 卻不能發布它的表格」。
- **審計**：授權發布的附件版本在 `versions[].publishedBy` 記金鑰，另記 `method: delegated`、`scope: docs:publish`、`reviewedEtag`；經 API 的記 `via: api`，與文檔相同。
- **沒有文件夾級讀權限**（同文檔，MVP 不做細粒度權限）：能讀知識倉庫就能讀所有已發布的附件，不該公開的數據不要上傳。

## 9. API

全部在 `/api/v1` 下，回應格式不變：`{ data, commit?, warnings?, problems? }`。上傳的請求體是 CSV 本身（同現有的圖片上傳和 Word、PDF 導入），不用 `multipart`。

### 9.1 端點

| 方法 | 路徑 | 角色 | 用途 |
| --- | --- | --- | --- |
| GET | `/files?q=&folder=&status=&tags=&subjectId=&docId=&view=&limit=&cursor=` | consumer（草稿要 contributor） | 列表、搜索；`docId` 只列這篇文檔引用的；`view` 是 `pending`、`unreferenced` |
| POST | `/files?name=&folder=&summary=&tags=&docId=` | contributor | 上傳新附件；帶 `docId` 時默認放在那篇文檔的文件夾並記 `forDoc` |
| GET | `/files/{id}` | consumer | 詳情：元數據、表頭、行列數、版本、`linkedBy`（引用它的文檔）、`etag`；contributor 另見 `pending` |
| GET | `/files/{id}/download?version=&pending=1` | consumer（`pending` 要 contributor） | 下載原檔，默認當前版本 |
| GET | `/files/{id}/rows?version=&pending=1&offset=&limit=&header=` | consumer（`pending` 要 contributor） | 讀成 JSON：`columns`、`rows`、`total`、`next`；每次最多 5,000 行 |
| GET | `/files/{id}/diff?from=2&to=3` | contributor | 版本差異；`to=pending` 比較待發布版本 |
| GET | `/files/{id}/history` | consumer | 版本與整理事件 |
| POST | `/files/{id}/versions?base=&note=&docId=` | contributor | 上傳新版本（成為待發布版本）；`base` 是上次讀到的 `etag`，不一致返回 409 `file_conflict` |
| DELETE | `/files/{id}/pending` | contributor | 丟棄待發布版本；從未發布的附件整個刪除 |
| POST | `/files/{id}/publish` | 見 §8 | 單獨發布 `{ etag, note, dryRun }`；`dryRun` 返回會更新哪些文檔 |
| PATCH | `/files/{id}` | contributor | 整理：`summary`、`tags`、`subjects`；`name`、`folder`（限人） |
| POST | `/files/{id}/obsolete` | owner | 廢止 `{ reason, replacedBy? }` |
| POST | `/files/register` | contributor（人） | 登記 Git 中沒有編號的 `.csv` |
| DELETE | `/files/{id}` | 管理員 | 從倉庫刪除 |

現有端點的變化（只加欄位，不影響現有調用方）：

| 端點 | 變化 |
| --- | --- |
| `GET /docs/{id}` | 加 `files`：正文引用的附件（狀態、版本）；讀草稿時另有 `attachments`（§5.3） |
| `PUT /docs/{id}/draft` | 保存時寫入 `withFiles`（§5.3），回應的 `problems` 帶 D13 |
| `POST /docs/{id}/publish` | 請求不變；`dryRun` 和發布回應加 `attachments` |
| `GET /search` | 加 `files`、`fileTotal` |
| `GET /docs/export?format=zip` | 含已發布的 CSV |
| `GET /openapi.json`、`/schema`、`/prompt` | 補上附件的端點、狀態和「附件」一節 |

### 9.2 上傳

```bash
BASE=http://localhost:8080
curl -s -X POST "$BASE/api/v1/files?name=2026%20%E5%B9%B4%E8%AA%BF%E6%92%A5%E8%A8%98%E9%8C%84.csv&docId=DOC-0002" \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: text/csv' \
  --data-binary "@2026 年調撥記錄.csv"
```

- 名稱用查詢參數 `name`（URL 編碼），或請求頭 `X-File-Name`（同樣要 URL 編碼）。

```json
201
{
  "data": {
    "id": "FILE-0004",
    "name": "2026 年調撥記錄.csv",
    "status": "草稿",
    "version": null,
    "folder": "庫存/SOP",
    "etag": "77d0a4c19b35e820",
    "csv": { "delimiter": ",", "columns": 12, "rows": 41286, "header": ["調撥單號", "調出倉", "調入倉", "SKU", "…"] },
    "normalized": { "from": "gb18030", "to": "utf-8", "bom": true },
    "pending": { "version": 1, "size": 3355443, "forDoc": "DOC-0002", "uploadedBy": { "kind": "agent", "id": "agent-5b8e2f10", "name": "文檔助手" } },
    "markdown": "[[FILE-0004]]",
    "url": "/api/v1/files/FILE-0004"
  },
  "commit": "b7e2a10",
  "warnings": ["有 3 個儲存格以 = 開頭（第 812、813、2040 行），用 Excel 打開時可能被當成公式"]
}
```

### 9.3 讀成 JSON

```bash
curl -s "$BASE/api/v1/files/FILE-0001/rows?offset=0&limit=500" -H "Authorization: Bearer $KEY"
```

```json
{
  "data": {
    "id": "FILE-0001", "version": 2,
    "columns": ["調撥單號", "調出倉", "調入倉", "SKU", "商品名稱", "數量", "計劃出庫日", "備註"],
    "rows": [["TO-示例-001", "SH01", "SZ02", "SKU-10023", "保溫杯 500ml 白", "120", "2026-12-03", "整箱調撥"]],
    "total": 4, "offset": 0, "next": null
  }
}
```

- 值一律是字串，系統不猜類型（CSV 本身沒有類型）。`header=0` 時第一行也當數據，欄名用 `A`、`B`、`C`。
- 原文請用 `/download`。

### 9.4 智能體的完整流程

以下用 `$KEY` 代表智能體金鑰。第 5 步只有疊加了 `docs:publish` 的金鑰能做；沒有的話停在第 4 步，等人發布。

1. **上傳**（§9.2），記下 `id` 和 `markdown`。收到 409 `duplicate_name` 時，改成上傳新版本：`POST /files/FILE-0001/versions?base=<讀到的 etag>&docId=DOC-0002`。
2. **在草稿中鏈接**：把 `[[FILE-0004]]` 寫進正文，`PUT /docs/DOC-0002/draft`（現有）。回應的 `problems` 裡 D13 提示哪些附件會隨文檔發布。
3. **交給用戶審閱**：`GET /docs/DOC-0002?draft=1` 返回草稿的 `etag` 和 `attachments`。把正文和附件清單原樣交給用戶；需要時用 `/files/{id}/rows`、`/files/{id}/diff?to=pending` 把內容和改動也給用戶看。
4. **提交審閱**（沒有 `docs:publish` 時到此為止）：`POST /docs/DOC-0002/submit`。
5. **授權發布**：和現在發布文檔完全一樣，先 `dryRun` 再發布，只附草稿的 `etag`：

```bash
curl -s -X POST "$BASE/api/v1/docs/DOC-0002/publish" -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' \
  -d '{"etag":"<草稿 etag>","note":"用戶已審閱並同意：補充批次號和 2026 年調撥記錄","dryRun":true}'
# 檢查 attachments 無誤後去掉 dryRun 再調用一次
```

只更新附件、不改文檔時：`POST /files/{id}/publish {"etag":"…","dryRun":true}` 先看會更新哪些文檔，再正式發布，權限按 §5.4。

### 9.5 錯誤碼

| 錯誤碼 | 狀態 | 含義 |
| --- | --- | --- |
| `file_too_large` | 413 | 超過大小或行列數上限（現有錯誤碼，導入也用它） |
| `unsupported_media_type` | 415 | 不是 `.csv`，或內容不是文字 |
| `invalid_csv` | 422 | 編碼無法識別，或引號不成對；`line` 指出位置 |
| `secret_detected` | 422 | 內容疑似含機密（現有） |
| `unsafe_content` | 422 | 含 DDE 等危險寫法 |
| `duplicate_name` | 409 | 同一文件夾已有同名附件；回應帶 `existing: { id, version, etag }` |
| `file_conflict` | 409 | `base` 與當前版本不符：有人先上傳了新版本 |
| `stale_draft` | 409 | 授權發布時草稿（含要一起發布的附件）在審閱後變了（現有） |
| `stale_attachment` | 409 | 草稿記下的附件版本已不是待發布版本，或單獨發布時附件的 `etag` 不符 |
| `etag_required` | 400 | 授權發布缺少審閱版本（現有） |
| `agent_cannot_publish` | 403 | 智能體或管道不能發布（現有） |
| `file_obsolete` | 409 | 已廢止的附件不能上傳新版本 |
| `no_pending` | 409 | 沒有待發布的版本 |

## 10. 安全

| 風險 | 處理 |
| --- | --- |
| 下載內容被瀏覽器當網頁執行 | 回應固定 `Content-Type: text/csv; charset=utf-8`、`Content-Disposition: attachment`（檔名用 RFC 5987 的 `filename*=UTF-8''…`）、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox` |
| 頁面預覽的 XSS | 儲存格內容一律轉義後顯示（沿用 `escapeHtml`），不解析其中的 HTML 或 Markdown |
| 公式注入 | 預覽只顯示文字；像公式的儲存格提示；DDE 拒絕（§4） |
| 機密 | 上傳時跑 D10；誤傳後的補救見 §5.5 |
| 路徑穿越 | 檔名只用 `FILE-編號-名稱`，名稱去掉非法字元；讀檔只按編號定位，不接受調用方給的路徑 |
| 佔滿記憶體 | 請求體按上限限制；解析在事務之外，只解析一次並把行列數記入元數據 |
| 跨站請求 | 沿用現有的會話 Origin 校驗 |

## 11. 程式改動、測試與分期

### 11.1 對文檔庫設計稿的改動

| 原設計章節 | 改動 |
| --- | --- |
| §4.1 倉庫結構 | 加 `_files/`；文件夾裡可以有 `FILE-…csv` |
| §4.7 附件 | 「圖片」之外加「CSV 附件」；Word、PDF、Excel 原檔仍不進 Git（理由不變） |
| §4.8 直接在 Git 中修改 | 加 CSV 的三種情況（§3.4） |
| §9.3 體檢 | D6 擴充、新增 D13 |
| §11 權限、§12 API、§13 後台頁面 | 加附件的行（§7、§8、§9） |
| §18 不做的事 | 「Word、PDF 原檔」改為「Excel、Word、PDF 原檔（見附件設計 v1）」 |

### 11.2 程式改動清單

| 位置 | 改動 |
| --- | --- |
| `web/assets/csv.js`（新） | 共用的 CSV 解析：分詞、分隔符識別、行列統計、公式和 DDE 檢查；前後端共用。`subjects.js` 的 `parseTable` 改用它 |
| `src/store/files.js`（新） | 附件庫：掃描、編碼轉換、版本、發布（含 §5.4 的權限推導）、廢止、刪除、整理、待登記 |
| `src/api/files.js`（新） | §9.1 的路由 |
| `src/store/model.js` | `ID_PREFIX` 加 `file: 'FILE'`，`kindOfId` 認得 `FILE-`；`FILE_STATUS` |
| `src/store/docs.js` | `resolveRef` 認得附件；保存草稿寫 `withFiles`；`publishCheck`、`publish` 處理隨文檔發布和 `change.files`；刪除從未發布的草稿時清理它上傳的附件 |
| `src/services/doc-lint.js` | D6 擴充、D13 |
| `src/services/doc-search.js` | 附件的名稱、說明、表頭和內容進索引 |
| `src/services/doc-export.js` | 壓縮包含 CSV，鏈接改寫 |
| `src/git/repo.js` | `catBlob(blob)` 讀舊版本 |
| `src/api/docs.js`、`src/api/openapi.js`、`src/services/prompt.js` | 發布回應的 `attachments`；全局搜索的 `files`；OpenAPI 和智能體教程的「附件」一節 |
| `web/assets/markdown.js` | 附件標籤和卡片；`#file/` 站內鏈接 |
| `web/assets/docs.js`、`app.js`、`app.css` | 列表混排和上傳；編輯器的附件按鈕和面板；文檔頁的附件面板；附件頁；總覽和主體頁的小改動 |
| `src/i18n/locales/*`、`web/assets/locales/*` | 新增文字的簡體、英文 |
| `src/seed/inventory.js` | 示例資料：`DOC-0002` 引用兩三個 CSV（調撥單導入模板、倉庫代碼對照表等） |
| `test/files.test.js`（新）、`docs/api/file-upload.md`（新）、`README.md`、`docs/acceptance-guide.md` | 測試、API 說明、功能說明、驗收章節 |

不動：知識條目的規則、文檔的狀態機、圖片附件、金鑰類型和附加權限。不新增 npm 依賴（GBK 解碼用 Node 自帶的 `TextDecoder('gb18030')`）。

### 11.3 測試與驗收

自動化測試：

| 用例 | 期望 |
| --- | --- |
| 上傳 UTF-8、UTF-8 帶 BOM、GBK 的 CSV | 都保存為 UTF-8 帶 BOM，其餘位元組不變；GBK 的回應帶 `normalized` |
| 拒絕 | 改了擴展名的 `.xlsx`、UTF-16、引號不成對、超過大小或行列上限、含金鑰、含 DDE，各返回對應錯誤碼 |
| 同名 | 同內容重試返回已有附件；不同內容 409 並帶編號 |
| 隨文檔發布 | 引用一個從未發布的附件、一個在本文檔上傳了新版本的附件，發布後兩個都發布，同一提交；`change.files` 記下版本 |
| 其他待發布版本 | 別處上傳的待發布版本不隨文檔發布，文檔仍鏈接當前版本 |
| 草稿 etag 涵蓋附件 | 在本文檔上傳新版本後草稿 `etag` 改變；授權發布帶舊 `etag` 返回 409 `stale_draft` |
| 權限推導 | 附件被 `approval: owner` 的 SOP 引用時，人類貢獻者發布新版本 403；指定審閱人和四眼生效 |
| 讀者可見性 | consumer 看不到從未發布的附件和待發布版本；看得到已廢止的 |
| 舊版本 | 按 `blob` 下載 v1 內容正確；文檔歷史版本按 `change.files` 顯示當時的附件版本 |
| JSON 行與差異 | 引號、逗號、單元格內換行解析正確；分頁正確；新增列和改動的行識別正確 |
| Git 中直接操作 | 保留前綴的移動仍能載入；直接改內容被識別；沒有前綴的 `.csv` 進「待登記」 |
| 下載回應頭 | `attachment`、`nosniff`、CSP 齊全 |
| 主體導入 | 改用共用解析後，現有的主體導入測試全部通過 |
| 多語言 | 錯誤和體檢訊息三種語言；提交說明保持繁體 |

人工驗收（基於示例資料）：

1. 打開「文檔庫 › 庫存/SOP」，拖入一個用 Excel 另存的 GBK 編碼 CSV，列表出現新附件（草稿）；下載後用 Excel 打開中文正常。
2. 修訂 `DOC-0002`：拖入 CSV，正文出現 `[[FILE-…]]`，預覽顯示卡片，體檢提示會隨文檔發布。
3. 發布 `DOC-0002`：附件一起發布，Git 中只有一個提交，CSV 移到 `庫存/SOP/`，在 GitHub 上顯示成表格。
4. 打開附件頁：表格預覽；上傳一個加了一列的新版本，差異把新列標成綠色；被引用列出 `DOC-0002`。
5. 用智能體金鑰經 API 上傳新版本並嘗試發布，返回 403；授予 `docs:publish` 後按 §9.4 先 `dryRun` 再發布，歷史標「授權發布」。
6. 上傳含金鑰的 CSV、改了擴展名的 Excel，分別被拒絕並給出原因。
7. 全局搜索 CSV 裡的一個詞，找到附件。
8. 切換為英文和簡體，頁面文字正常。

### 11.4 之後

| 下一步 | 說明 |
| --- | --- |
| Excel、Word、PDF | 見 v1。資料模型（`FILE-` 編號、`_files/`、`_drafts/`、版本、隨文檔發布、權限）不用改，要加的是二進位存儲的取捨（v1 §17 第 1 條）、內容抽取和更多上傳檢查 |
| 固定版本 `[[FILE-0001#v2]]` | 評審記錄等要引用某一版時再加 |
| 問答引用 CSV、從 CSV 抽取主體或斷言 | 接到現有的 `/ask` 和主體導入 |
| TSV | 同一套解析，加上 `.tsv` 擴展名即可 |

## 12. 已定案的問題

評審時全部按推薦一列定案，下表保留其他做法供日後參考。

| # | 問題 | 推薦 | 其他做法 |
| --- | --- | --- | --- |
| 1 | 附件的形態 | **獨立條目 `FILE-`**：放在文件夾，有版本和審閱，可以被多篇文檔引用 | **最小改動**：放寬現有圖片上傳，讓 `_assets/<文檔ID>/` 也收 `.csv`，正文鏈接、頁面預覽。改動最少，但不能在文件夾裡直接上傳、不能共用、沒有版本和審閱，智能體上傳即公開 |
| 2 | 剛上傳的 CSV 誰看得到 | **發布後才對 consumer 可見**；正文用到的隨文檔發布 | 上傳即對所有人可見（同現在的圖片）：簡單，但智能體上傳的數據不經審閱就公開 |
| 3 | 更新被引用的 CSV 要什麼權限 | **按引用它的文檔判斷**（改附件等於改文檔） | 只要人類貢獻者即可：簡單，但貢獻者可以不經 SOP 審閱人就改 SOP 的表格 |
| 4 | 編碼 | **統一保存為 UTF-8 帶 BOM**，其他不改 | 原樣保存：倉庫裡是用戶上傳的原始位元組，但 GBK 檔在 Git、GitHub 和搜索裡會亂碼 |
| 5 | 大小上限 | **5 MB、10 萬行**，可配置 | 1 MB（接近 GitHub 能顯示成表格的 512 KB）；或 20 MB（與 Word、PDF 導入相同） |

## 13. 實作時的細化

- **代碼位置**：存儲與規則 `src/store/files.js`（`FileLibrary`，由 `DocLibrary` 持有），CSV 解析前後端共用 `web/assets/csv.js`，差異 `src/services/csv-diff.js`，API `src/api/files.js`，附件頁與上傳 `web/assets/files.js`，測試 `test/files.test.js`。
- **上限**：`KNOWLEDGE_CSV_MAX_MB`（預設 5，最大 20）、10 萬行、500 列；超過時 413 `file_too_large`。
- **錯誤的附加欄位**：`invalid_csv` 帶 `error.line`，`secret_detected`、`unsafe_content` 帶 `error.lines`，`duplicate_name` 帶 `error.existing`（編號、版本、狀態、etag），附件發布被文檔擋下時帶 `error.blocked`（被哪些文檔擋下、各自的原因）。
- **編輯器接著保存**：在文檔裡上傳附件或新版本時，服務端只因草稿的 `withFiles` 變了而改寫草稿；回應的 `draft: { id, from, etag }` 讓編輯器從 `from` 換到新的 `etag`，不會誤報「草稿已被別人修改」。
- **列表與搜索**：`GET /files?q=` 和全局搜索都會搜 CSV 內容（讀者搜已發布版本，從未發布的附件搜待發布版本），命中時返回行號和那一行。
- **示例資料**：載入示例資料後有兩個 CSV：已發布的 `FILE-0001《倉庫代碼對照表》`，以及在 `DOC-0002《跨倉調撥作業 SOP》` 裡上傳、隨它發布的 `FILE-0002《調撥單導入模板》`，兩者都在 SOP 的「記錄與表單」一節引用。

