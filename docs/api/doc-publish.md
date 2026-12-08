# 人員身份經 API 發布文檔

狀態：已實作。本文中的金鑰、編號和請求內容都是虛構示例。

## 1. 結論

具備發布權限的人，可以用自己的**人員金鑰**（類型「人」，`kind: human`）直接調用 `POST /api/v1/docs/{id}/publish` 發布文檔，不需要打開後台。權限和在後台點「發布」完全相同，由同一段代碼判斷；經 API 發布的版本會在審計裡標出「經 API」。

智能體和管道金鑰仍然不能發布（403 `agent_cannot_publish`），「智能體寫草稿，人來發布」不變。確認為 L0 的附加權限（`assertions:confirm` 等）也不會讓智能體金鑰得到發布能力。

這次沒有新增金鑰類型、角色或附加權限。新增的是：

- **`dryRun`**：先做發布前的全部檢查，返回發布後會發生什麼，不寫入、不提交。
- **審計標記**：經 API 金鑰發布的版本在 `change.via` 記 `api`，Git 提交說明帶「經 API」，文檔歷史也顯示「經 API」。
- **錯誤訊息**：智能體被拒時，訊息直接說明由誰、在哪裡發布。

## 2. 誰能發布

和後台相同，按模板的 `approval` 判斷（見 [文檔庫設計 §11](../design/document-library.md)）：

| 金鑰 | `approval: contributor`（知識條目、評審記錄） | `approval: owner`（設計文檔、SOP、口徑定義、SLA） |
| --- | --- | --- |
| 人 · 負責人（owner） | ✓ | ✓；文檔或所在文件夾指定了審閱人（`ownerIds`）時，金鑰 ID 必須在名單中 |
| 人 · 貢獻者（contributor） | ✓ | 403 `approval_required` |
| 人 · 消費者（consumer） | 403 `forbidden` | 403 `forbidden` |
| 智能體（任何角色、任何附加權限）、管道 | 403 `agent_cannot_publish` | 403 `agent_cannot_publish` |
| 管理員（後台密碼登入） | ✓ | ✓ |

另外兩條規則照舊：

- **四眼審閱**：模板設了 `requireOtherApprover: true` 時，參與編寫這一版的人不能自己發布（403 `four_eyes_required`）。
- **體檢**：有錯誤時不能發布（422 `lint_failed`，`error.problems` 列出原因）。

退回（`/reject`）、廢止（`/obsolete`）、確認複審（`/review`）也一樣：負責人的人員金鑰經 API 調用即可，權限與後台相同。

## 3. 發放人員金鑰

管理員用密碼登入後台 › **接入 › API 金鑰** › **發放金鑰**：類型選「人」，角色按這個人在後台的權限選「負責人」或「貢獻者」。金鑰只顯示一次，交給本人保存。這把金鑰既可以登入後台，也可以直接調用 API。

命令行（管理員介面只接受管理員密碼登入的會話）：

```bash
BASE=http://localhost:8080
curl -s -c /tmp/kb.cookie -H 'Content-Type: application/json' \
  -d '{"password":"<管理員密碼>"}' "$BASE/admin/api/login" >/dev/null
curl -s -b /tmp/kb.cookie -H 'Content-Type: application/json' \
  -d '{"name":"庫存域架構師","kind":"human","role":"owner"}' "$BASE/admin/api/keys"
# 返回 data.id（例如 user-8a7a4556，指定審閱人時填它）和只顯示一次的 data.secret
```

## 4. 經 API 發布

以下用 `$KEY` 代表人員金鑰。

**1. 看草稿和體檢結果**

```bash
curl -s "$BASE/api/v1/docs/DOC-0001?draft=1" -H "Authorization: Bearer $KEY"
```

回應的 `problems` 是發布階段的體檢結果，`reviewers` 是指定審閱人（空表示所有負責人都可以），`templateInfo.approval` 說明要不要負責人。

**2. 看受影響的知識（修訂時）**

```bash
curl -s "$BASE/api/v1/docs/DOC-0001/impact" -H "Authorization: Bearer $KEY"
```

`items` 是以本文檔為依據的綁定、斷言和關係。重大修訂時把要降為 L1、排入重驗的條目放進 `affect`；`suggested: true` 是按改動的章節預選的。

**3. dryRun：先檢查**

```bash
curl -s -X POST "$BASE/api/v1/docs/DOC-0001/publish" -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' \
  -d '{"major":true,"note":"口徑調整","affect":["A-0001"],"dryRun":true}'
```

```json
{
  "data": {
    "dryRun": true, "id": "DOC-0001", "title": "庫存口徑定義", "version": 5, "first": false,
    "major": true, "note": "口徑調整", "template": "TPL-0004", "approval": "owner",
    "folder": "庫存/口徑", "path": "docs/庫存/口徑/DOC-0001-庫存口徑定義.md",
    "objectId": "O-0001", "registered": false, "tookOver": false,
    "affected": 1, "demoted": 1, "queued": 1, "bound": [],
    "publishedBy": { "kind": "human", "id": "user-8a7a4556", "name": "庫存域架構師" },
    "via": "api"
  },
  "problems": [
    { "rule": "D6", "level": "warning", "message": "引用了已失效的 A-0004，替代者是 A-0001", "line": 38, "section": "變更說明" }
  ]
}
```

dryRun 和真正發布走同一段檢查（權限、四眼、體檢、同名、`affect`、`bindSubjects`），所以 dryRun 返回 403、409、422 時，真正發布也會一樣被拒；dryRun 通過時，回應中的版本、路徑、客體、降級數就是發布後的結果（除非這期間有人改了文檔）。`registered: true` 表示首次發布時會登記新的制度客體。也可以用查詢參數 `?dryRun=1`。

**4. 發布**

去掉 `dryRun` 再送一次：

```bash
curl -s -X POST "$BASE/api/v1/docs/DOC-0001/publish" -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' \
  -d '{"major":true,"note":"口徑調整","affect":["A-0001"]}'
```

回應和 dryRun 相同的欄位（沒有 `dryRun`），另有 `commit`；`bound` 帶新建綁定的 ID。

請求體欄位：

| 欄位 | 說明 |
| --- | --- |
| `major` | `true` 重大修訂，否則小修（版本號都加 1） |
| `note` | 這一版的說明，寫進 `change.note` 和提交說明 |
| `affect` | 要降為 L1 並排入重驗的條目 ID，只能從 `/impact` 的 `items` 中選，否則 400 `invalid_affect` |
| `bindSubjects` | 順手為這些主體綁定文檔客體（L1）；已經綁了的跳過，別名主體 422 `alias_rule` |
| `confirmGitEdit` | 已發布的檔案在 Git 中被直接改過、沒有修訂時，把它確認為新版本 |
| `dryRun` | `true` 只檢查並返回計畫 |

## 5. 審計

經 API 金鑰發布的版本留下三處記錄，都不含金鑰原文（服務端只存 SHA-256）：

- **文檔的 `change`**（`GET /docs/{id}` 的 `change`，也在 Git 中的 front matter）：`publishedBy`、`approvedBy` 是人員金鑰的 `{ kind: human, id, name }`，`via: api`；`authors` 仍是寫草稿的人或智能體。後台發布的版本沒有 `via`。
- **Git 提交**：作者是金鑰名稱，郵箱 `<金鑰 ID>@human.knowledge`；說明帶「經 API」，例如 `[文檔] 發布 DOC-0001 v5（重大修訂，1 條知識降為 L1，1 條排入重驗，經 API）：口徑調整`。
- **文檔歷史**（`GET /docs/{id}/history` 的發布事件 `via`；後台文檔頁的歷史）：這一版標「經 API」。

人員金鑰代表這個人：不論由誰、用什麼工具拿著它調用，記錄都是這個人發布的（標「經 API」），所以要和後台密碼一樣妥善保管。智能體寫草稿、提交審閱時用自己的智能體金鑰，審計才分得清誰寫、誰發布。

## 6. 錯誤碼

| HTTP | `code` | 原因 |
| --- | --- | --- |
| 401 | `unauthorized` | 沒有帶金鑰，或金鑰無效、已停用 |
| 403 | `forbidden` | 消費者金鑰；或不是文檔的指定審閱人 |
| 403 | `agent_cannot_publish` | 智能體或管道金鑰 |
| 403 | `approval_required` | 模板要負責人審閱，金鑰是貢獻者 |
| 403 | `four_eyes_required` | 四眼模板，這一版有你參與編寫 |
| 404 | `not_found` | 文檔不存在 |
| 409 | `no_draft` | 沒有草稿或修訂 |
| 409 | `doc_obsolete` | 文檔已廢止 |
| 409 | `duplicate_title` | 同一文件夾已有同名文檔 |
| 400 | `invalid_affect` | `affect` 裡有不以本文檔為依據的條目 |
| 422 | `lint_failed` | 體檢有錯誤，見 `error.problems` |
