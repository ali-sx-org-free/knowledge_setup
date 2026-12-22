# 對外問答：部署、權限與管理 API

狀態：已實作（第一期）。產品設計見 [docs/design/public-qa.md](../design/public-qa.md)，驗收見[驗收指南 Z 節](../acceptance-guide.md#z-對外問答)。本文中的金鑰、編號、域名和電話都是虛構示例。

對外問答是給外部非專業人員用的獨立問答頁面：只用你明確開放的內容回答，答案不帶鏈接、知識 ID 和內部系統名稱，也不調用取值 Action。頁面和知識庫沒有互相鏈接；服務的設定、開放範圍、提示詞和對話記錄都在後台 **接入 › 對外問答** 管理，也可以全部經 API 管理。

## 1. 部署

對外頁面跑在一個獨立的端口上，後台、`/api/v1` 和 `/admin/api` 在這個端口上都返回 404。

| 環境變數 | 作用 |
| --- | --- |
| `PUBLIC_QA_PORT` | 對外端口，例如 `8091`。設了才啟動對外問答（推薦） |
| `PUBLIC_QA_HOST` | 對外端口監聽的地址；預設和後台相同（`HOST`，預設 `0.0.0.0`） |
| `PUBLIC_QA_MODE=path` | 只能開一個端口時：對外頁面掛在後台端口的 `/qa/{鏈接名}`。不推薦：外部的人在同一個網站上就能打開後台登入頁 |
| `PUBLIC_QA_BASE_URL` | 對外地址，例如 `https://qa.example.com`；後台顯示和複製的鏈接用它。不設時按請求的主機名加對外端口推算 |
| `PUBLIC_QA_DEFAULT` | 根地址 `/` 跳轉到哪個服務的鏈接名；不設時顯示「服務不存在」 |
| `PUBLIC_QA_TRUST_PROXY` | 限流用的客戶端 IP 從哪裡取。預設只信任本機和內網的反向代理（直接暴露在公網時忽略偽造的 `X-Forwarded-For`）；代理不在內網時填跳數（例如 `1`）或網段，見 Express 的 `trust proxy` |

一鍵安裝的伺服器：在安裝目錄的 `config.env` 加一行 `PUBLIC_QA_PORT=8091`，然後 `knowledge restart`。啟動日誌會多一行 `對外問答：http://…:8091`。

反向代理給它一個獨立域名（HTTPS），後台的端口繼續只在內網可用。nginx 示例：

```nginx
server {
  listen 443 ssl;
  server_name qa.example.com;
  # ssl_certificate …; ssl_certificate_key …;
  location / {
    proxy_pass http://127.0.0.1:8091;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

對外端口上只有這些地址：

| 地址 | 作用 |
| --- | --- |
| `GET /{鏈接名}` | 對外頁面（手機優先；嚴格 CSP、`Referrer-Policy: no-referrer`、不允許被嵌入；`X-Robots-Tag: noindex, nofollow`，只有服務設了「允許搜索引擎收錄」、訪問方式是公開、而且在上線時才放開） |
| `GET /{鏈接名}/config` | 頁面文字、建議問題、語言、是否要訪問碼 |
| `POST /{鏈接名}/code` | 輸入訪問碼：`{code}`（生成的訪問碼是大寫字母和數字，輸入小寫也接受）；對了發一個只在這個鏈接下有效的 Cookie（30 天，HttpOnly）；連錯 5 次鎖 10 分鐘 |
| `POST /{鏈接名}/ask` | 提問：`{question, session, lang, choice}`；問題最長 300 字 |
| `POST /{鏈接名}/feedback` | 有幫助 / 沒幫助：`{recordId, helpful, reason, comment}`，7 天內有效 |
| `/_qa/*` | 頁面的 JS、CSS（獨立的一小份，不含後台代碼） |

## 2. 權限

| 權限 | 能做什麼 | 誰有 |
| --- | --- | --- |
| `qa:read` | 看服務、範圍、提示詞、統計和對話記錄；試問 | 管理員；人類負責人自帶；其他金鑰由管理員授予 |
| `qa:manage` | 新建、修改、上線、暫停、刪除草稿；改訪問方式和限流；撤下；把記錄記為缺口 | 管理員；金鑰由管理員授予 |
| `qa:confirm` | 批准公開待確認的內容 | 管理員；人類負責人自帶；智能體金鑰由管理員授予 |

- 對外問答的權限可以疊加在「智能體 + 貢獻者」或「人 + 負責人」金鑰上（後台 **接入 › API 金鑰** 的「對外問答權限」），其他組合返回 400 `invalid_scope`。授予、收回立即生效。
- 削弱把關的兩個開關（「新內容要確認」`scope.confirmNew`、「只接受人確認」`scope.humanConfirmOnly`）只有後台登入的管理員能關掉，任何金鑰返回 403 `admin_only`。
- 每次修改是知識倉庫的一次提交，訊息寫明改了什麼；經 API 時另寫「經 API，金鑰 名稱（ID）」。

## 3. 常用流程（curl）

```bash
API=http://localhost:8080/api/v1
KEY="Authorization: Bearer kk_示例金鑰"

# 1) 新建服務（草稿）：預設開放貼了「公開問答」標籤的文檔和主體，新內容確認後才用；訪問方式預設是訪問碼
curl -s -X POST $API/qa-services -H "$KEY" -H 'content-type: application/json' \
  -d '{"name":"門店庫存問答","slug":"stock","audience":"門店店員","page":{"title":"庫存小幫手","contact":"門店服務熱線 400-000-0000","suggestions":["可售庫存是什麼意思？"]}}'

# 2) 看範圍：每項的狀態、對外體檢、reviewVersion
curl -s "$API/qa-services/SVC-0001/scope?state=待確認" -H "$KEY"
# 對外看到的樣子（清洗後的全文、不對外的章節和原因）——批准前給用戶看
curl -s $API/qa-services/SVC-0001/scope/DOC-0001 -H "$KEY"

# 3) 用戶明確同意後批准公開：附讀到的 reviewVersion；先 dryRun
curl -s -X POST $API/qa-services/SVC-0001/scope/confirm -H "$KEY" -H 'content-type: application/json' \
  -d '{"items":[{"id":"DOC-0001","reviewVersion":"…"}],"dryRun":true}'

# 4) 試問（不計入統計、不記缺口；返回內部資訊：用了哪些材料、出口檢查）
curl -s -X POST $API/qa-services/SVC-0001/trial -H "$KEY" -H 'content-type: application/json' \
  -d '{"questions":["可售庫存是什麼意思？","在途調撥算不算？"]}'

# 5) 訪問碼：新訪問碼只在這次回應裡出現一次（data.code）
curl -s -X PUT $API/qa-services/SVC-0001/access -H "$KEY" -H 'content-type: application/json' -d '{"mode":"code","regenerate":true}'

# 6) 上線：先看上線前檢查
curl -s -X POST $API/qa-services/SVC-0001/status -H "$KEY" -H 'content-type: application/json' -d '{"status":"上線","dryRun":true}'
curl -s -X POST $API/qa-services/SVC-0001/status -H "$KEY" -H 'content-type: application/json' -d '{"status":"上線"}'

# 7) 修改設定：只傳要改的欄位，附讀到的 etag（GET /qa-services/SVC-0001 的 data.etag）
curl -s -X PATCH $API/qa-services/SVC-0001 -H "$KEY" -H 'content-type: application/json' \
  -d '{"etag":"…","scope":{"blockedTerms":["內部系統名"]}}'

# 8) 統計和記錄；把答不了的記為知識缺口
curl -s "$API/qa-services/SVC-0001/stats?days=7" -H "$KEY"
curl -s "$API/qa-services/SVC-0001/records?result=答不了" -H "$KEY"
curl -s -X POST $API/qa-services/SVC-0001/records/QR-…/gap -H "$KEY"
```

全部端點和說明見後台 **接入 › API 參考**（`GET /api/v1/openapi.json`，分組「對外問答」）。給智能體的教程：`GET /api/v1/prompt?role=qa`。

## 4. 規則和錯誤碼

| 情況 | 返回 |
| --- | --- |
| 修改設定沒附 etag | 400 `etag_required` |
| 讀取後別人改了設定 | 409 `stale_service`，`error.current` 是目前的設定 |
| 上線過的服務改鏈接名 | 409 `slug_change_needs_confirm`；確認要改時加 `confirmSlug: true` |
| 改狀態用 PATCH | 400 `use_status_endpoint`（用 `POST /qa-services/{id}/status`） |
| PATCH 裡改訪問方式 | 400 `use_access_endpoint`（用 `PUT /qa-services/{id}/access`） |
| PATCH 裡改確認記錄 | 400 `read_only`（用 `scope/confirm`、`scope/revoke`） |
| 提示詞有 T1 錯誤（知識 ID、數字客體、內部網址、屏蔽詞） | 422 `prompt_lint`，`error.problems` 逐項列出 |
| 上線前檢查不通過 | 422 `launch_check_failed`，`error.problems`：`empty_scope`、`lint_error`、`contact_missing`、`port_disabled`、`code_missing`、`not_tried`、`prompt_lint`（沒配置模型只是提示 `llm_missing`，不擋上線） |
| 鏈接名已被使用 | 409 `duplicate_slug` |
| 刪除上線過的服務 | 409 `ever_live`（只能暫停） |
| 批准公開、撤下、看「對外看到的樣子」：不在這個服務的開放範圍裡 | 404 `not_in_scope`（批准「不會用到」的內容是 409 `not_in_scope`） |
| 批准公開：沒附審閱版本 | 400 `version_required` |
| 批准公開：審閱後內容變了 | 409 `stale_item`（重新讀「對外看到的樣子」、重新給用戶看） |
| 批准公開：有對外體檢錯誤 | 409 `lint_error` |
| 批准公開：不是指定負責人 | 403 `forbidden` |
| 批准公開：智能體批准自己帶進範圍的內容 | 403 `four_eyes` |
| 批准公開：服務只接受人確認 | 403 `human_confirm_required` |
| 試問超過每個服務每天 200 次 | 429 `trial_limit` |

批准公開一批要麼全部成功、要麼都不寫入（錯誤的 `error.problems` 逐項列出）；`dryRun: true` 只返回每項能不能批准。

## 5. 資料放在哪裡

| 資料 | 位置 |
| --- | --- |
| 服務設定（範圍規則、確認記錄、頁面、提示詞定制、限流） | 知識倉庫 `qa-services/SVC-xxxx.yaml`，每次修改一次提交 |
| 訪問碼 | 本地 `DATA_DIR/settings.json`，只存雜湊（scrypt） |
| 對話記錄 | 本地 `DATA_DIR/qa-records/<倉庫>/<服務>/<年-月>.jsonl`，不進 Git；按服務的保留天數（預設 90 天）每天清理；不存 IP，只存當天有效的雜湊；手機號、郵箱、身份證號在存之前遮掉 |
