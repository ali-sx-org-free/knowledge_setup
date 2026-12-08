# 主體續期：`POST /api/v1/subjects/renew`

狀態：已實作。本文中的金鑰、編號和請求內容都是虛構示例。

## 1. 要解決的問題

L0 有有效期（規則參數按種類給出 30 / 90 / 180 天初值，主體可用 `expiryDays` 覆蓋）。到期後排程任務把它降回 L1 並排入重驗，之後要重新確認。

升級前，續期只能一條一條做：負責人對一條 L0 調用 `POST /items/{id}/confirm` 且不附 `version`。一個主體下常有幾十條 L0（斷言、綁定、關係），快到期時只能逐條調用；授權金鑰（`assertions:confirm` 等確認權限）則完全不能續期。

## 2. 設計

新增一個端點，按主體續期：所選主體下的 L0 條目，有效期從現在重新起算（L0 → L0，層級歷史記一條「重新驗證，延長有效期」）。範圍與「確認為 L0」相同：主體的斷言、綁定，以及以這些主體為起點的關係。

| | 負責人（人）、管理員 | 授權金鑰（`assertions:confirm`、`relations:confirm`、`bindings:confirm`） |
| --- | --- | --- |
| 能續期的條目 | 斷言、綁定、關係 | **只限金鑰有確認權限的種類**：`assertions:confirm` 斷言、`relations:confirm` 關係、`bindings:confirm` 客體綁定（權限見 [授權確認](assertion-confirm.md)） |
| 指定負責人（主體 `ownerIds`） | 只限名單中的人 | 同樣受限 |
| 選擇方式 | 不指定 `items`：續期範圍內全部能續期的，其餘列在 `skipped`；或用 `items` 逐條指定 | **必須**先 `dryRun` 讀取版本，再用 `items` 逐條指定（每條附 `version`） |
| 有效期 | 按規則參數；可用 `expiryDays` 自訂 | 按規則參數，`expiryDays` 被忽略並返回 warning |
| 記錄的方式 `validity.method` | `manual` | `delegated` |

規則：

- **只續期 L0。** L1、L2（包括到期後已降為 L1 的）要走確認；用 `items` 指定了非 L0 的條目返回 409 `not_l0`。E1 不續期。
- **L0 仍需證據。** 沒有客體證據或來源的條目不能續期（`missing_evidence`），綁定的客體已下線不能續期（`object_offline`），內容為空的斷言不能續期（`empty_content`）。
- **一次提交。** 整個請求在一個事務裡完成，一次 Git 提交，說明例如 `[續期] L0 4 條（斷言 2、綁定 1、關係 1，涉及 1 個主體）（負責人 王敏）`。
- **指定 `items` 時全有或全無。** 任何一條不符（不在所選主體下、不是 L0、版本已變、越權），整批回滾。不指定 `items` 時，不能續期的條目不會讓整批失敗，而是列在 `skipped` 並寫明原因；一條都不能續期時返回 200、`renewed` 為空、沒有 `commit`。
- **審計。** 每條層級歷史記下 `by`（負責人或金鑰 ID）、`at`、`note`、審閱版本 `version`；授權金鑰另記 `scope`（這一條用到的權限，按條目種類）。`validity.verifiedBy` / `verifiedAt` 更新為這次續期。

## 3. 請求

```
POST /api/v1/subjects/renew
Authorization: Bearer <負責人金鑰，或疊加了確認權限（assertions:confirm / relations:confirm / bindings:confirm）的智能體金鑰>
```

| 欄位 | 必填 | 說明 |
| --- | --- | --- |
| `subjectIds` | 是 | 主體 ID，1–500 個；不存在的主體返回 404 |
| `kinds` | 否 | 只續期這些種類：`assertion`、`binding`、`relation` |
| `withinDays` | 否 | 只續期這麼多天內到期的（含已過期、尚未被排程降級的）；沒有到期時間的不算 |
| `items` | 否 | `[{id, version}]`：只續期這些條目，`version` 是 `dryRun` 或讀取接口返回的審閱版本；授權金鑰必填 |
| `note` | 否 | 續期說明，只寫入審計 |
| `expiryDays` | 否 | 1–3650，負責人自訂有效期（天） |
| `dryRun` | 否 | `true` 時只返回計畫，不寫入 |

### 先看計畫

```bash
curl -s -X POST -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  "$BASE/api/v1/subjects/renew" -d '{"subjectIds": ["S-INV-0901"], "withinDays": 30, "dryRun": true}'
```

```json
{
  "data": {
    "items": [
      {
        "id": "A-0901", "kind": "assertion", "subject": { "id": "S-INV-0901", "name": "在途庫存", "...": "..." },
        "summary": "在途庫存對應的資料庫和表均位於生產環境。", "type": "約束", "structured": null,
        "evidence": { "objectIds": ["O-0901"], "actionId": null, "sourceRef": null },
        "version": "<reviewVersion>",
        "expiresAt": "2026-12-10T03:00:00.000Z", "renewedExpiresAt": "2027-01-01T03:00:00.000Z",
        "canRenew": true, "reason": null
      },
      { "id": "B-0901", "kind": "binding", "...": "...", "canRenew": false, "reason": "這把金鑰只能確認斷言（assertions:confirm）；B-0901 是綁定，需要負責人確認，或請管理員授予 bindings:confirm" }
    ],
    "renewable": 1,
    "skipped": 1
  }
}
```

### 續期（負責人：整個主體）

```bash
curl -s -X POST -H "Authorization: Bearer $OWNER_KEY" -H 'Content-Type: application/json' \
  "$BASE/api/v1/subjects/renew" -d '{"subjectIds": ["S-INV-0901"], "note": "已對照口徑文檔 v4 複核"}'
```

### 續期（授權金鑰：逐條指定）

```bash
curl -s -X POST -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  "$BASE/api/v1/subjects/renew" -d '{
    "subjectIds": ["S-INV-0901"],
    "items": [{"id": "A-0901", "version": "<reviewVersion>"}],
    "note": "用戶已在對話中確認續期"
  }'
```

成功回應：

```json
{
  "data": {
    "renewed": [
      { "id": "A-0901", "kind": "assertion", "level": "L0", "previousExpiresAt": "2026-12-10T03:00:00.000Z", "expiresAt": "2027-01-01T03:00:00.000Z", "method": "delegated", "verifiedBy": "agent-3f9a1c2d" }
    ],
    "skipped": []
  },
  "commit": "a1b2c3d",
  "warnings": []
}
```

## 4. 錯誤

| 情況 | 狀態 | `error.code` |
| --- | --- | --- |
| 沒有憑證、金鑰無效或已停用 | 401 | `unauthorized` |
| 不是負責人，也沒有任何確認權限 | 403 | `forbidden` |
| 授權金鑰在 `items` 中指定它沒有確認權限的種類（例如只有 `assertions:confirm` 時指定綁定或關係） | 403 | `scope_mismatch` |
| 主體有指定負責人，不在名單中（`items` 模式；否則列在 `skipped`） | 403 | `forbidden` |
| 參數不完整或不合法（`subjectIds`、`kinds`、`withinDays`、`expiryDays`、`items` 缺 `version` 或重複） | 400 | `invalid_input` |
| 授權金鑰沒有指定 `items` | 400 | `version_required` |
| `items` 中的條目不在所選主體下 | 400 | `not_in_subjects` |
| 主體不存在 | 404 | `not_found` |
| 指定的條目不是 L0 | 409 | `not_l0` |
| 審閱後內容已變 | 409 | `stale_item` |
| 沒有證據 / 客體已下線 / 斷言內容為空 | 409 | `missing_evidence` / `object_offline` / `empty_content` |

## 5. 相容性

- 原有的單條續期（負責人 `POST /items/{id}/confirm`、不附 `version`）不變。
- 新增 `relations:confirm`、`bindings:confirm` 之後，持有它們的金鑰也能續期關係、客體綁定，規則與斷言相同（必須逐條附版本）。只有 `assertions:confirm` 的金鑰行為不變。
- 續期時層級歷史的「重新驗證，延長有效期」一條現在也記下 `note`（原先只記在 L1 → L0 的確認上）。
- 確認（單條與批量）多了一項檢查：內容為空的斷言返回 409 `empty_content`；`/items/confirmable` 把它列為不可確認並寫明原因。`PATCH /assertions/{id}`、批量 `assertion.update` 不再接受空內容（`""`、空白或 `null`），返回 400 `invalid_input`，與新增時一致。

實作：`src/store/subject-query.js`（`renewInput`、`renewPlan`、`applyRenew`）、`src/store/store.js`（`renew`、`assertPromotable`、`confirmDays`）、`src/api/v1.js`。測試：`test/subject-renew.test.js`。
