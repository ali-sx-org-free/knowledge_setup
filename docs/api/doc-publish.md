# 經 API 發布和整理文檔：人員金鑰、授權發布（`docs:publish`）與整理權限（`docs:manage`）

狀態：已實作。本文中的金鑰、編號和請求內容都是虛構示例。

## 1. 結論

`POST /api/v1/docs/{id}/publish` 有兩條路可以發布文檔，都不需要打開後台：

- **人員金鑰**（類型「人」，`kind: human`）：具備發布權限的人用自己的金鑰調用，權限和在後台點「發布」完全相同，由同一段代碼判斷。
- **授權發布**：管理員在「智能體 + 貢獻者」金鑰上疊加附加權限 **`docs:publish`**，這把智能體金鑰就可以在用戶審閱並明確同意之後代為發布。規則和[授權確認 L0](assertion-confirm.md) 相同：單獨授予、隨時收回；必須附審閱過的版本（草稿的 `etag`），內容變了就拒絕；受指定審閱人和四眼限制；審計記為這把金鑰。

沒有 `docs:publish` 的智能體金鑰和所有管道金鑰仍然不能發布（403 `agent_cannot_publish`），「智能體寫草稿，人來發布」仍是默認。確認權限（`assertions:confirm` 等）不包含發布。

發布以外、原本只有人能做的操作（退回、廢止、確認複審、改審閱人、移動、文件夾、標籤、模板、登記檔案和代碼倉庫），由另一項附加權限 **`docs:manage`** 開放給智能體，見 §3.5。兩項都授予時（生成手冊要兩項都有），智能體在文檔庫裡能做負責人能做的操作，只有管理員能做的除外。

不新增金鑰類型或角色。兩條路共用的機制：

- **`dryRun`**：先做發布前的全部檢查，返回發布後會發生什麼（含要附的 `etag`），不寫入、不提交。
- **審計**：經 API 發布的版本在 `change.via` 記 `api`；授權發布另記 `change.method: delegated`、所用權限和審閱過的 `etag`。Git 提交說明和文檔歷史都標出來。

## 2. 誰能發布

按模板的 `approval` 判斷（見 [文檔庫設計 §11](../design/document-library.md)），後台和 API 相同：

| 金鑰 | `approval: contributor`（知識條目、評審記錄） | `approval: owner`（設計文檔、SOP、口徑定義、SLA） |
| --- | --- | --- |
| 人 · 負責人（owner） | ✓ | ✓；文檔或所在文件夾指定了審閱人（`ownerIds`）時，金鑰 ID 必須在名單中 |
| 人 · 貢獻者（contributor） | ✓ | 403 `approval_required` |
| 人 · 消費者（consumer） | 403 `forbidden` | 403 `forbidden` |
| 智能體 · 貢獻者 + `docs:publish` | ✓，必須附 `etag`；指定了審閱人時金鑰 ID 必須在名單中 | 同左 |
| 其他智能體（沒有 `docs:publish`，或只有確認權限）、管道 | 403 `agent_cannot_publish` | 403 `agent_cannot_publish` |
| 管理員（後台密碼登入） | ✓ | ✓ |

所有身份都要過的兩條：

- **四眼審閱**：模板設了 `requireOtherApprover: true` 時，參與編寫這一版的人或金鑰不能自己發布（403 `four_eyes_required`）。智能體自己寫的草稿，用同一把金鑰發布不了這類模板。
- **體檢**：有錯誤時不能發布（422 `lint_failed`，`error.problems` 列出原因）。

退回（`/reject`）、廢止（`/obsolete`）、確認複審（`/review`）、改指定審閱人只限負責人和管理員，以及持 `docs:manage` 的智能體金鑰（§3.5）：人員金鑰經 API 調用即可；`docs:publish` 不包含這些操作，沒有 `docs:manage` 的智能體調用返回 403 `agent_cannot_publish`。

## 3. 授權發布（`docs:publish`）

### 3.1 規則

| | 人（後台或人員金鑰） | 授權發布 |
| --- | --- | --- |
| 能發布的模板 | 按 `approval`（上表） | 兩種都可以，相當於代負責人審閱通過 |
| 指定審閱人（`ownerIds`） | 只限名單 | 同樣只限名單；把智能體金鑰 ID 加進名單才能發布這份文檔 |
| 審閱版本 `etag` | 可不附；附了就核對 | **必須附**，不附返回 400 `etag_required`；草稿在審閱後變了返回 409 `stale_draft` |
| 四眼、體檢、同名、`affect` | 照常 | 同左 |
| 記錄的發布方式 `change.method` | 不記 | `delegated` |

- 只能疊加在 `kind: agent`、`role: contributor` 的金鑰上；其他組合返回 400 `invalid_scope`。可以和確認權限任意組合，互不包含。
- 授予、收回立即生效，不需要重啟。
- **說明（`note`）只是審計資料。** 系統只根據金鑰的權限和審閱版本判斷，`note` 裡寫什麼都不影響。系統也無法驗證「用戶真的審閱過」：授予這個權限，就是管理員決定信任這把金鑰轉達的用戶同意。

### 3.2 授予權限

**後台**：用管理員密碼登入 › **接入 › API 金鑰**。發放新金鑰時選「智能體」「貢獻者」，勾選「附加權限：文檔庫」裡的 **發布文檔（docs:publish）** 和需要的 **整理文檔庫（docs:manage）**；已有的「智能體 + 貢獻者」金鑰在操作欄點 **文檔權限**，勾選或取消後保存（其他附加權限不受影響）。列表的「附加權限」欄顯示目前的權限和授予時間。

**命令列**（管理員介面只接受管理員密碼登入的會話）：

```bash
BASE=http://localhost:8080
curl -s -c /tmp/kb.cookie -H 'Content-Type: application/json' \
  -d '{"password":"<管理員密碼>"}' "$BASE/admin/api/login" >/dev/null
# 發放新金鑰
curl -s -b /tmp/kb.cookie -H 'Content-Type: application/json' \
  -d '{"name":"發布助手","kind":"agent","role":"contributor","scopes":["docs:publish"]}' "$BASE/admin/api/keys"
# 已有的金鑰：PATCH 完整的附加權限列表（要保留的確認權限一起寫上；空列表即全部收回）
curl -s -b /tmp/kb.cookie -X PATCH -H 'Content-Type: application/json' \
  -d '{"scopes":["assertions:confirm","docs:publish"]}' "$BASE/admin/api/keys/agent-5b8e2f10"
```

### 3.3 審計

授權發布的版本留下三處記錄，都不含金鑰原文（服務端只存 SHA-256）：

- **文檔的 `change`**：`publishedBy`、`approvedBy` 是智能體金鑰 `{ kind: agent, id, name }`；`method: delegated`、`scope: docs:publish`、`reviewedEtag`（用戶審閱的草稿版本）、`via: api`；`authors` 仍是寫草稿的人或智能體。
- **Git 提交**：作者是金鑰名稱，郵箱 `<金鑰 ID>@agent.knowledge`；說明帶「授權金鑰 名稱（金鑰 ID，docs:publish）」，例如 `[文檔] 發布 DOC-0001 v5（重大修訂，1 條知識降為 L1，1 條排入重驗，授權金鑰 發布助手（agent-5b8e2f10，docs:publish））：用戶已審閱並同意：口徑調整`。
- **文檔歷史**（`GET /docs/{id}/history` 的發布事件 `method`、`scope`；後台文檔頁的歷史和標題下的資訊行）：這一版標「授權發布（docs:publish）」。

### 3.5 整理權限：`docs:manage`

持有它的「智能體 + 貢獻者」金鑰，在文檔庫裡能做負責人（人）能做的其他操作：

| 操作 | 端點 | 沒有權限時 |
| --- | --- | --- |
| 退回、廢止、確認複審、補做依據遷移 | `POST /docs/{id}/reject`、`/obsolete`、`/review`、`/migrate-basis` | 403 `agent_cannot_publish` |
| 廢止附件 | `POST /files/{id}/obsolete` | 403 `forbidden` |
| 改指定審閱人（`ownerIds`） | `PATCH /docs/{id}`，或建立文檔時 | 403 `agent_cannot_publish`；建立時忽略並警告 |
| 移動文檔、批量移動 | `PATCH /docs/{id}`、`POST /docs/bulk`，`folder` | 403 `forbidden` |
| 附件改名、移動 | `PATCH /files/{id}` | 403 `forbidden` |
| 文件夾：新建、改設定、改名、刪除空的 | `POST`、`PATCH`、`DELETE /doc-folders` | 403 `forbidden` |
| 標籤改名、合併；模板新增、修改 | `PUT /doc-tags/{name}`、`POST /doc-tags/merge`；`POST /doc-templates`、`PUT /doc-templates/{id}` | 403 `forbidden` |
| 登記 Git 裡直接放進 `docs/` 的檔案 | `POST /docs/register`、`/files/register` | 403 `forbidden` |
| 刪除別人建的、從未發布過的草稿 | `DELETE /docs/{id}/draft` | 403 `forbidden` |
| 登記、修改代碼倉庫 | `PUT /code/repos/{name}` | 403 `forbidden` |
| 從知識生成手冊（直接發布） | `POST /docs/generate` | 要同時持有 `docs:manage` 和 `docs:publish`，否則 403 `forbidden` |

- **不包含**：發布（要 `docs:publish`）；刪除已發布的文檔和附件、改其他規則參數、發放金鑰（只限管理員）。
- **審閱人名單照常**：文檔或文件夾指定了審閱人時，不在名單裡的金鑰不能退回、廢止、複審或改名單，也不能把自己加進去。
- 只能疊加在 `kind: agent`、`role: contributor` 的金鑰上，否則 400 `invalid_scope`；授予、收回立即生效。預設不開。
- 審計：Git 提交的作者是這把金鑰，不會記成負責人。
- 命令列授予：§3.2 的 `scopes` 裡加上 `"docs:manage"`。

## 4. 發放人員金鑰

管理員用密碼登入後台 › **接入 › API 金鑰** › **發放金鑰**：類型選「人」，角色按這個人在後台的權限選「負責人」或「貢獻者」。金鑰只顯示一次，交給本人保存。這把金鑰既可以登入後台，也可以直接調用 API。

```bash
curl -s -b /tmp/kb.cookie -H 'Content-Type: application/json' \
  -d '{"name":"庫存域架構師","kind":"human","role":"owner"}' "$BASE/admin/api/keys"
# 返回 data.id（例如 user-8a7a4556，指定審閱人時填它）和只顯示一次的 data.secret
```

人員金鑰代表這個人：不論由誰、用什麼工具拿著它調用，記錄都是這個人發布的（標「經 API」），所以要和後台密碼一樣妥善保管。要讓智能體代為發布，給智能體自己的金鑰授予 `docs:publish`，不要把人員金鑰交給智能體，審計才分得清誰寫、誰發布。

## 5. 發布流程

以下用 `$KEY` 代表人員金鑰或授權發布的智能體金鑰，兩者的請求相同；授權發布時第 4 步必須帶 `etag`。

**1. 讀草稿，交給審閱**

```bash
curl -s "$BASE/api/v1/docs/DOC-0001?draft=1" -H "Authorization: Bearer $KEY"
```

回應的 `etag` 是這一版草稿的版本，`problems` 是發布階段的體檢結果，`reviewers` 是指定審閱人（空表示不限），`templateInfo.approval` 說明要不要負責人。授權發布時，把標題、摘要、正文和體檢結果原樣交給用戶審閱，記下 `etag`。

**2. 看受影響的知識（修訂時）**

```bash
curl -s "$BASE/api/v1/docs/DOC-0001/impact" -H "Authorization: Bearer $KEY"
```

`items` 是以本文檔為依據的綁定、斷言和關係。重大修訂時把要降為 L1、排入重驗的條目放進 `affect`；`suggested: true` 是按改動的章節預選的。授權發布時由用戶決定選哪些。

**3. dryRun：先檢查**

```bash
curl -s -X POST "$BASE/api/v1/docs/DOC-0001/publish" -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' \
  -d '{"etag":"<草稿 etag>","major":true,"note":"口徑調整","affect":["A-0001"],"dryRun":true}'
```

```json
{
  "data": {
    "dryRun": true, "id": "DOC-0001", "title": "庫存口徑定義", "version": 5, "first": false,
    "major": true, "note": "口徑調整", "template": "TPL-0004", "approval": "owner",
    "folder": "庫存/口徑", "path": "docs/庫存/口徑/DOC-0001-庫存口徑定義.md",
    "objectId": "O-0001", "registered": false, "tookOver": false,
    "affected": 1, "demoted": 1, "queued": 1, "bound": [],
    "publishedBy": { "kind": "agent", "id": "agent-5b8e2f10", "name": "發布助手" },
    "via": "api", "method": "delegated", "scope": "docs:publish", "reviewedEtag": "3f1d…",
    "etag": "3f1d…"
  },
  "problems": [
    { "rule": "D6", "level": "warning", "message": "引用了已失效的 A-0004，替代者是 A-0001", "line": 38, "section": "變更說明" }
  ]
}
```

dryRun 和真正發布走同一段檢查（權限、審閱版本、四眼、體檢、同名、`affect`、`bindSubjects`），所以 dryRun 返回 403、409、422 時，真正發布也會一樣被拒；dryRun 通過時，回應中的版本、路徑、客體、降級數就是發布後的結果（除非這期間有人改了文檔，此時帶舊 `etag` 發布會被拒）。dryRun 可以不帶 `etag`，回應的 `etag` 就是發布時要附的版本；帶了就一併核對。人員金鑰的回應沒有 `method`、`scope`、`reviewedEtag`。`registered: true` 表示首次發布時會登記新的制度客體。也可以用查詢參數 `?dryRun=1`。

**4. 發布**

用戶同意後，去掉 `dryRun` 再送一次：

```bash
curl -s -X POST "$BASE/api/v1/docs/DOC-0001/publish" -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' \
  -d '{"etag":"<草稿 etag>","major":true,"note":"用戶已審閱並同意：口徑調整","affect":["A-0001"]}'
```

回應和 dryRun 相同的欄位（沒有 `dryRun`、`etag`），另有 `commit`；`bound` 帶新建綁定的 ID。

請求體欄位：

| 欄位 | 說明 |
| --- | --- |
| `etag` | 審閱過的草稿版本（讀草稿或 dryRun 返回的 `etag`）。授權發布必填；人員金鑰可不填，填了就核對 |
| `major` | `true` 重大修訂，否則小修（版本號都加 1） |
| `note` | 這一版的說明，寫進 `change.note` 和提交說明；授權發布時寫明用戶如何同意 |
| `affect` | 要降為 L1 並排入重驗的條目 ID，只能從 `/impact` 的 `items` 中選，否則 400 `invalid_affect` |
| `bindSubjects` | 順手為這些主體綁定文檔客體（L1）；已經綁了的跳過，別名主體 422 `alias_rule` |
| `confirmGitEdit` | 已發布的檔案在 Git 中被直接改過、沒有修訂時，把它確認為新版本（此時 `etag` 是已發布版本的 `etag`） |
| `dryRun` | `true` 只檢查並返回計畫 |

## 6. 人員金鑰的審計

人員金鑰經 API 發布的版本：

- **文檔的 `change`**：`publishedBy`、`approvedBy` 是人員金鑰的 `{ kind: human, id, name }`，`via: api`；`authors` 仍是寫草稿的人或智能體。後台發布的版本沒有 `via`。
- **Git 提交**：作者是金鑰名稱，郵箱 `<金鑰 ID>@human.knowledge`；說明帶「經 API」，例如 `[文檔] 發布 DOC-0001 v5（重大修訂，1 條知識降為 L1，1 條排入重驗，經 API）：口徑調整`。
- **文檔歷史**：這一版標「經 API」。

## 7. 錯誤碼

| HTTP | `code` | 原因 |
| --- | --- | --- |
| 401 | `unauthorized` | 沒有帶金鑰，或金鑰無效、已停用 |
| 400 | `etag_required` | 授權發布沒有附 `etag` |
| 400 | `invalid_affect` | `affect` 裡有不以本文檔為依據的條目 |
| 403 | `forbidden` | 消費者金鑰；或不是文檔的指定審閱人 |
| 403 | `agent_cannot_publish` | 沒有 `docs:publish` 的智能體金鑰、管道金鑰；或沒有 `docs:manage` 的智能體調用退回、廢止、複審、改審閱人 |
| 403 | `approval_required` | 模板要負責人審閱，人員金鑰是貢獻者 |
| 403 | `four_eyes_required` | 四眼模板，這一版有你參與編寫 |
| 404 | `not_found` | 文檔不存在 |
| 409 | `no_draft` | 沒有草稿或修訂 |
| 409 | `stale_draft` | 附的 `etag` 不是目前的草稿版本：內容在審閱後變了，`error.current.etag` 是目前的版本，重新讀取並請用戶再審 |
| 409 | `doc_obsolete` | 文檔已廢止 |
| 409 | `duplicate_title` | 同一文件夾已有同名文檔 |
| 422 | `lint_failed` | 體檢有錯誤，見 `error.problems` |

## 8. 變更記錄

- 第一版：人員金鑰經 API 發布、`dryRun`、`change.via`。
- 第二版：新增附加權限 `docs:publish`（授權發布）；`etag` 欄位（人員金鑰可選、授權發布必填）；`stale_draft`、`etag_required`；`change.method`、`scope`、`reviewedEtag`；後台金鑰頁的「發布權限」。智能體被拒時的訊息改為指出可以授予 `docs:publish`；退回、廢止、複審的拒絕訊息單獨說明。
- 第三版：新增附加權限 `docs:manage`（§3.5），智能體可以做退回、廢止、複審、移動、文件夾、標籤、模板、登記檔案；新端點 `PUT /code/repos/{name}`；後台金鑰頁的「發布權限」改名「文檔權限」，兩項一起設。
