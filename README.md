# 供應鏈技術知識體系 MVP

按《供應鏈技術知識體系 MVP 建模設計 v0.1》實作的私有領域知識庫：智能體能可靠引用，人機能共同維護，知識能自動保鮮。

| 交付項 | 實作 |
| --- | --- |
| 知識持久化 | 使用你指定的 **Git 倉庫**（SSH 部署金鑰或 HTTPS 權杖）：知識以 YAML 檔案存放，每次寫入是一次提交，作者記為提交知識的人、智能體或管道；定期拉取他人直接在 Git 中做的修改 |
| 管理後台 | `/`：知識管理與可視化（主體、斷言、客體、關係、知識圖譜、層級分佈、重驗隊列、衝突、反饋、缺口、動力層、API 金鑰、設定），視覺沿用 `agent_subscribe_plan` 的 Portal 樣式包 |
| 生產型 API | `/api/v1`：三方智能體提交與管理主體、客體、綁定、斷言、關係，支持批量提交、補證據、校驗、衝突、反饋 |
| 教程 prompt API | `GET /api/v1/prompt`（公開）：三方智能體拉取後即可學會如何生產知識；`?role=consumer` 為消費教程 |
| 消費型 API | `POST /api/v1/ask` 返回結構化知識卡 + 自然語言答案（經 **OpenRouter** 組織，未配置時用規則模板）；另有知識卡、圖譜、術語解析、取值 Action 等 |
| 文檔庫 | 後台 **文檔庫** 與 `/api/v1/docs`：人和智能體按模板寫 Markdown 文檔，存放在知識倉庫的 `docs/`；草稿、審閱、發布與版本歷史；發布後登記為制度客體，可綁定主體、作斷言證據，修訂時讓依賴它的知識降級重驗；文件夾、標籤、智能視圖、台賬、體檢與段級搜索；列表可按名稱（自然順序）、提交審閱時間等正序或倒序排列，按關聯主體、狀態、文件夾等分組，審閱時在預覽欄直接發布或退回、在文檔頁按隊列看上一篇和下一篇、批量發布或退回。第二期加入導入 Word/PDF、AI 起草、從知識生成手冊、從文檔提取斷言、問答引用文檔、四眼審閱、全局搜索和 Markdown 壓縮包導出。CSV 可以作為附件上傳（後台或 `/api/v1/files`），在文檔裡用 `[[FILE-0001]]` 引用，隨文檔一起發布。見下方「[文檔庫](#文檔庫)」 |
| 主體管理 | 後台 **知識庫 › 主體** 是一個工作台：導航欄平鋪領域、層級、重要性、狀態、類型、負責人、標籤，點一下篩選，數量聯動；重要性等級 A、B、C、D、Other（選填，沒有評級的不顯示），智能體可以一次提交統一調整（見 [docs/api/subject-importance.md](docs/api/subject-importance.md)）；批量整理（負責人、標籤、重要性、出錯代價、有效期）提交前看計畫、可撤銷；確認為 L0 時可按種類（斷言、綁定、關係）全選、只選、反選，Shift 連續勾選；矩陣、我的視圖、批量導入與查重、命令面板 `⌘K` / `Ctrl+K` 和全後台快捷鍵（按 `?` 查看）。斷言、客體、關係、重驗隊列用同一套工作台。設計見 [docs/design/subject-management.md](docs/design/subject-management.md)，驗收見 [驗收教程](docs/acceptance-guide.md) 的 N 節 |
| 對外問答 | 給外部非專業人員的**獨立問答頁面**（獨立端口 `PUBLIC_QA_PORT`，和知識庫沒有互相鏈接）：只用明確開放的內容回答（貼了「公開問答」標籤的文檔和主體，新內容經管理員或負責人批准後才用），答案不帶鏈接、知識 ID 和內部系統名稱，模型的答案過出口檢查；可以有多個服務，各有鏈接、範圍、說法、提示詞定制、訪問碼和限流。後台 **接入 › 對外問答** 管理（概覽、開放範圍、頁面文字、回答與模型、訪問與限流、試問、對話記錄），頁面和答案支持繁體、簡體、英文，每種語言各用各的文字，後台寫明現在實際用哪個模型回答，也可以全部經 API 管理（金鑰權限 `qa:read`、`qa:manage`、`qa:confirm`；教程 `GET /api/v1/prompt?role=qa`）。新建時勾「全庫」，就是只給管理員自己用、整個知識庫都能查的問答（草稿、SQL、代碼位置都在內，必須用訪問碼）。設計見 [docs/design/public-qa.md](docs/design/public-qa.md)，部署與 API 見 [docs/api/qa-services.md](docs/api/qa-services.md)，驗收見 [驗收教程](docs/acceptance-guide.md) 的 Z 節 |
| 知識圖譜 | 後台 **圖譜 › 知識圖譜**：全景按領域分區，名稱不重疊，關係名稱只在懸停或選中時出現；點選打開浮動卡片，雙擊以此為中心，改成左右分欄、`+N` 逐層展開；縮小到 50% 以下看領域鳥瞰；左欄按領域、類型、關係、層級篩選，帶數量；狀態寫進網址。主體頁的一跳鄰域用同樣的分欄。設計見 [docs/design/graph-canvas.md](docs/design/graph-canvas.md)，驗收見 [驗收教程](docs/acceptance-guide.md) 的 V 節 |

## 一鍵安裝（不需要 clone）

**Linux / macOS**

```bash
curl -fsSL https://github.com/ali-sx-org-free/knowledge_setup/releases/latest/download/install.sh | bash
# GitHub 慢或打不開時，經代理取得腳本（之後的下載仍會測速選源）：
curl -fsSL https://ghfast.top/https://github.com/ali-sx-org-free/knowledge_setup/releases/latest/download/install.sh | bash
```

**Windows**（PowerShell，Windows 10 / 11）

```powershell
$f="$env:TEMP\knowledge-install.ps1"; curl.exe -fsSL -o $f https://github.com/ali-sx-org-free/knowledge_setup/releases/latest/download/install.ps1; powershell -NoProfile -ExecutionPolicy Bypass -File $f
```

GitHub 慢時把網址換成 `https://ghfast.top/https://github.com/ali-sx-org-free/...`。結束時終端會顯示後台地址（預設 <http://localhost:8080>）和自動生成的管理員密碼。

安裝腳本做的事：

1. **測速選源**：並行向下表各來源取 `SHA256SUMS`（取不到的直接跳過），再逐個下載發佈包的前 512 KB 測速，從最快的下載；下載後按 `SHA256SUMS` 校驗 SHA-256，不符就換下一個來源。`github.com` 可達時以它的校驗值為準，代理只負責加速。
2. **Node.js**：系統已有 Node.js 20+ 就直接用；沒有或太舊時，同樣測速後從最快的鏡像下載獨立的 Node.js 22 到安裝目錄（不改動系統）。Windows 沒有 git 時另外下載 MinGit（固定版本，SHA-256 寫在腳本裡）。
3. **安裝並啟動**：程式放在 `~/.knowledge_setup/app`（Windows：`%LOCALAPPDATA%\knowledge_setup\app`），建立 `knowledge` 命令，在後台啟動服務。發佈包已含依賴，不需要 `npm install`。

| 下載內容 | 測速的來源（第一個為官方） |
| --- | --- |
| 發佈包、MinGit | `github.com`、`ghfast.top`、`gh-proxy.com`、`ghproxy.net`、`gh.llkk.cc`；MinGit 另有 npmmirror、華為雲 |
| Node.js | `nodejs.org`、npmmirror、清華、中科大、華為雲、騰訊雲、阿里雲 |
| npm 依賴（僅 `--ref` 源碼安裝） | `registry.npmjs.org`、npmmirror、騰訊雲、華為雲 |

來源列表可以用環境變數 `KNOWLEDGE_GITHUB_MIRRORS`、`KNOWLEDGE_NODE_MIRRORS`、`KNOWLEDGE_NPM_REGISTRIES` 覆蓋（空格分隔），或用 `--mirror` / `--node-mirror` / `--registry` 只用指定的一個。

**常用命令**

| 命令 | 作用 |
| --- | --- |
| `knowledge status` | 運行狀態、訪問地址、初始管理員密碼 |
| `knowledge stop` / `start` / `restart` | 停止 / 啟動 / 重啟（修改設定後） |
| `knowledge logs [-f]` | 查看日誌 |
| `knowledge upgrade` | 升級到最新版本（資料與設定保留）；再次執行安裝命令效果相同 |
| `knowledge run` | 前台運行，給 systemd 等進程管理器用 |

設定寫在安裝目錄的 `config.env`（格式同 [.env.example](.env.example)，例如 `PORT`、`ADMIN_PASSWORD`、`KNOWLEDGE_GIT_URL`；要開對外問答時加 `PUBLIC_QA_PORT=8091`，見 [docs/api/qa-services.md](docs/api/qa-services.md)），修改後 `knowledge restart`。資料在安裝目錄的 `data/`，升級不會動它。

**安裝選項**（Linux / macOS 用 `curl ... | bash -s -- --port 9090` 的形式傳入；Windows 用 `-Port 9090` 這種寫法）

| 選項 | 作用 |
| --- | --- |
| `--port 9090` | 服務端口 |
| `--version v0.2.0` | 安裝指定版本 |
| `--prefix DIR` | 安裝目錄 |
| `--package FILE` | 離線安裝：先在能上網的機器下載發佈包和 `SHA256SUMS`，放在同一目錄 |
| `--ref main` | 從源碼安裝尚未發佈的分支或標籤（依賴從測速最快的 npm 鏡像安裝） |
| `--no-start` | 只安裝不啟動 |
| `--force-node` | 即使系統有 Node.js 也使用獨立的 Node.js |

還沒有發佈版本時，可以從 main 分支安裝：

```bash
curl -fsSL https://ghfast.top/https://raw.githubusercontent.com/ali-sx-org-free/knowledge_setup/main/release/install.sh | bash -s -- --ref main
```

想卸載：`knowledge stop`，再刪除安裝目錄（裡面的 `data/` 是你的資料，需要時先備份）。

## 從源碼運行

需要 Node.js 20+ 與 git。

```bash
npm install
ADMIN_PASSWORD='請換成你的密碼' npm start
# 打開 http://localhost:8080 ，用上面的密碼登入
```

1. 登入後到 **設定 › 知識倉庫** 關聯你的 Git 倉庫，兩種方式任選，點「測試連接」後「保存並切換」。不填則使用本地倉庫。
   - **SSH 部署金鑰**（推薦）：地址填 `git@github.com:org/repo.git`，在同一頁產生部署金鑰，把公鑰添加到倉庫 Settings › Deploy keys 並勾選 Allow write access。見下方「[用 SSH 部署金鑰關聯倉庫](#用-ssh-部署金鑰關聯倉庫)」。
   - **HTTPS 權杖**：地址填 `https://github.com/org/repo.git`，再填存取權杖（GitHub 細粒度 PAT，需 Contents 讀寫）。
2. 同一頁可點 **載入示例資料**：設計文件中的「可售庫存」示例與庫存域試點主體（系統名、表名、接口名均為示意）。
3. 到 **設定 › 自然語言** 填入 OpenRouter API Key 與模型 ID。
4. 到 **接入 › API 金鑰** 為三方智能體發放金鑰，把 `http://<你的地址>/api/v1/prompt` 交給它。
5. 到 **接入 › 問答測試** 試問設計文件中的 6 個問題。

也可以全部用環境變數配置，見 [.env.example](.env.example)。容器部署：`docker build -t knowledge . && docker run -p 8080:8080 -v knowledge-data:/data -e ADMIN_PASSWORD=... knowledge`。

驗收本工程請按 [驗收教程](docs/acceptance-guide.md) 逐項操作，每一步都附有預期結果和截圖。

## 知識倉庫結構

```
knowledge/
  config.yaml              領域代碼、有效期初值等規則參數
  subjects/S-INV-0012.yaml 主體；其下掛客體綁定 bindings 與斷言 assertions
  objects/O-0001.yaml      客體（數字 / 制度 / 物理）
  relations/R-0001.yaml    主體之間的關係（11 種閉集），帶有效性
  actions/ACT-0001.yaml    Action（校驗 / 取值，只讀；RPA Action 鎖定審閱過的場景版本；受控寫入見下文）
  pipelines/P-0001.yaml    管道（http / mock / rpa；憑證以 ${env:變數} 引用，不入庫）
  governance/              衝突 C-、反饋 F-、知識缺口 G-
  stats/usage.yaml         主體被使用次數（重驗優先級、L0 覆蓋率）
  doc-templates/TPL-0001.yaml  文檔模板：欄位、章節、誰能發布、複審週期（內置 6 個）
  docs/<文件夾>/DOC-0001-<標題>.md  已發布文檔（YAML front matter + Markdown）；文件夾就是目錄
  docs/<文件夾>/_folder.yaml       文件夾的預設模板、預設標籤、審閱人
  docs/_drafts/DOC-0001.md         草稿，或已發布文檔正在修訂的下一版
  docs/_assets/DOC-0001/           文檔圖片
  docs/<文件夾>/FILE-0001-<名稱>.csv  已發布的 CSV 附件（UTF-8 帶 BOM，Excel 直接打開不亂碼）
  docs/_drafts/FILE-0001.csv       附件的待發布版本，或還沒發布過的附件
  docs/_files/FILE-0001.yaml       附件的說明、狀態、版本、所屬文檔、行列數
  docs/_tags.yaml                  標籤字典與合併記錄
  qa-services/SVC-0001.yaml        對外問答服務：開放範圍規則、批准記錄、頁面文字、提示詞定制、限流（訪問碼和對話記錄只在本地）
```

機密（Git 權杖、OpenRouter Key、管理員密碼雜湊、API 金鑰雜湊）只存在服務本地的 `DATA_DIR/settings.json`，SSH 部署金鑰的私鑰只存在 `DATA_DIR/ssh/`（0600），都不進入知識倉庫。

## 用 SSH 部署金鑰關聯倉庫

部署金鑰（Deploy key）是只屬於一個倉庫的 SSH 金鑰，不綁定個人帳號，適合服務長期讀寫知識倉庫。

1. **設定 › 知識倉庫**：倉庫地址填 SSH 形式，例如 `git@github.com:ali-sx-org-free/knowledge_site_v01.git`。頁面顯示「認證方式：SSH 部署金鑰」。
2. 在「SSH 部署金鑰」面板點 **產生部署金鑰**（ed25519），再點 **複製公鑰**。已有私鑰（無密碼）也可以點「貼上已有私鑰」。
3. 打開倉庫 **Settings › Deploy keys › Add deploy key**（GitHub 地址時面板上有直達鏈接），貼上公鑰，**勾選 Allow write access**（知識寫入需要推送），保存。
4. 回到後台點 **測試連接**：空倉庫顯示「倉庫為空，首次寫入會建立分支」。再點 **保存並切換**。
5. 首次連接會記下遠端主機指紋（面板「已記下的主機指紋」），之後指紋不符會拒絕連接；可與 [GitHub 公布的指紋](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) 核對。

說明：

- 私鑰只存在 `DATA_DIR/ssh/deploy_key`（0600），接口只返回公鑰。git 只在連接遠端的那一次子程序中經 `GIT_SSH_COMMAND` 使用這把金鑰和服務自己的 `known_hosts`，不讀 `~/.ssh`、使用者的 ssh 設定和 git 全局設定（因此 `url.insteadOf` 之類的改寫不會把 SSH 地址悄悄換成別的協議）。
- 以環境變數配置時：先執行 `npm run ssh-key`（容器內 `docker run --rm -v knowledge-data:/data knowledge node scripts/ssh-key.js`）產生並顯示公鑰，添加到 Deploy keys 後再設定 `KNOWLEDGE_GIT_URL` 啟動；或用 `KNOWLEDGE_GIT_SSH_KEY_FILE` 指定已有的私鑰檔。
- 網絡只放行 443 時，GitHub 可改用 `ssh://git@ssh.github.com:443/<owner>/<repo>.git`。
- 常見錯誤會附上提示：`Permission denied (publickey)`（公鑰未添加到這個倉庫）、`marked as read only`（沒有勾選 Allow write access）、`Host key verification failed`（主機指紋變了，確認後在面板清除主機指紋）。
- SSH 地址但沒有產生部署金鑰時，沿用舊行為：使用伺服器本機的 ssh 設定。

## 接入瀏覽器 RPA

RPA 中審閱過的只讀場景可以註冊成「RPA 管道 + 校驗 Action」，用來確認數據表等客體真實存在，通過後把綁定從 L1 升為 L0。完整設計見 [docs/design/rpa-integration.md](docs/design/rpa-integration.md)。校驗支持「客體存在」、手動發起；RPA 場景也可以做成取值 Action，讓問答實時讀數據（見下一節）。斷言內容比對和定期複驗在第二期。

**RPA 那邊的準備（只需設定，不需要升級 RPA）：**

1. 在 RPA Portal 為知識庫建一個 API 用戶端，權限範圍只給 `scenes:read`、`runs:execute`、`runs:read`，關閉「回傳頁面內容」，放行場景所在的領域。
2. 場景需要登入時（例如 `dev4dms`），把登入角色綁定給這個用戶端，並在錄製端完成一次人工登入。
3. 把金鑰設成知識庫服務的環境變數，例如 `RPA_KB_TOKEN=…`。金鑰只在環境變數裡，不進知識倉庫。

RPA 支持 `expectedRevision` 時（[RPA PR #32](https://github.com/ali-sx-org-free/web_browser_robotic_process_automation/pull/32)），版本不符由 RPA 原子拒絕；舊版 RPA 回 422 時知識庫自動改為不帶這個參數，改用派發前預檢、202 後比對版本並取消、結束後比對 `scenarioHash` 三道檢查。

**在後台註冊：**

1. **動力層 › 管道 › 新增 RPA 管道**：`baseUrl` 填 `http://主機:8081/agent-api/v1`（只填伺服器根地址也可以），`headers` 填 `{"Authorization": "Bearer ${env:RPA_KB_TOKEN}"}`。保存後點 **測試**：顯示 API 用戶端、權限範圍、排隊上限和在線 Worker；缺必要權限報錯，多餘權限警告。
2. 點管道那一行的 **場景目錄**：每個場景一行，顯示發布版本、登入角色和已登記的 Action 數（點開可看每個 Action 的狀態）。點 **詳情** 看入參、出參、期限和可註冊規範（R1–R5）檢查。
3. 點 **新建 Action**，直接打開分步驟的表單：①名稱和適用的客體種類；②定位格式（正則，填一個示例即時顯示拆出的分組）；③每個入參從客體定位取還是固定值，旁邊顯示代入示例後的結果；④怎樣算通過（每個出參選「等於 / 非空 / 不檢查」）。表單按場景預填：沒有預設值的入參按順序組成定位格式（例如 `庫名前綴.表名`），回顯入參的出參預設「等於」。最後按 **確認只讀並啟用**（按鈕本身就是只讀確認，確認人和時間記在 Action 上）；還沒想好就按 **存為草稿（不啟用）**。每次保存是一次 Git 提交。
4. 在客體的「可用 Action」裡掛上這個 Action。在 **Action** 頁打開 Action 的 **詳情**，點 **預覽 / 試運行**：預覽某個客體會提交什麼入參；試運行走完整流程但不寫回。
5. 在綁定上點 **校驗**：返回 202，後台異步執行；窗口顯示排隊、執行、判定和寫回，關閉窗口不影響執行。**動力層 › 執行記錄** 可以查全部執行。

**判定：** 只有 RPA 運行 `passed`、版本和內容雜湊等於審閱版本、全部守衛通過時才寫回（L1 → L0 或 L0 續期，一次 Git 提交，證據記在 `validity.lastCheck.rpa`）。其餘一律「無法判定」或「已拒絕」，不改有效性：場景發布了新版本（Action 顯示「待審閱」，負責人審閱後改用新版本，見下文）、登入角色需要登入、運行失敗或逾時、出參與定位對不上（例如錯誤環境、相似前綴的庫名）等。執行期間客體定位被改、Action 被改或有更晚的結果已寫回時，結果記為「目標已變，未寫回」。

**場景發布新版本後的審閱：** **動力層 › Action** 頁頂部提示「N 個 Action 等你審閱」，表格可以按 全部 / 待審閱 / 最新 / 不可用 篩選，版本欄寫成 `v3 → v6`。勾選多個（或點 **審閱全部**）後，審閱窗口按場景分組：同一個場景只看一次版本變化（新增、刪除、改了哪些入參和出參），並逐個 Action 檢查原來的入參和判定規則是否還對得上。對得上的整組按 **確認只讀並採用** 一次提交；對不上的（例如入參改名）標「要先修改」，點 **修改後採用** 在表單裡改好再採用。API 是 `GET /api/v1/actions/status`、`POST /api/v1/actions/review-plan` 和 `POST /api/v1/actions/review`。

**智能體經 API 註冊（授權註冊）：** 管理員在「智能體 + 貢獻者」金鑰上疊加附加權限 `actions:register`（**接入 › API 金鑰** 的 **Action 權限**），這把金鑰就可以在用戶審閱並同意後經 API 讀場景目錄和契約、註冊 Action（綁到管道、鎖定場景目前的發布版本並確認只讀）、修改 Action、採用新發布版本。規則與授權確認 L0 相同：先 `dryRun` 拿到 `reviewVersion` 交給用戶審閱，寫入時必須附上（不附 400，審閱後變了 409）；啟用時向 RPA 核對版本、內容雜湊和映射；審計記為這把金鑰並標「授權註冊」。管道本身和試運行仍只限負責人；把 Action 掛到客體只要貢獻者。見 [docs/api/action-register.md](docs/api/action-register.md)。

想不接真實 RPA 先看一遍：`npm run demo:rpa` 會啟動示意 RPA（能真的「運行」，用極簡 SQL 引擎算結果）和一個預填了 24 個 Action（22 個校驗，其中 16 個待審閱；2 個取值）的知識庫，打開 http://127.0.0.1:8090，密碼 `demo-pass`。在 **接入 › 問答測試** 問「補貨單 RO2026121800012 到哪一步了？」，約 6 秒後拿到實時答案（`DEMO_RUN_MS` 可以調運行時長）。

執行記錄存在 `DATA_DIR/executions/<倉庫>/`，不進知識倉庫；服務重啟後未結束的執行會用原冪等鍵繼續，不會重複派發。

## 取值 Action：問答讀實時數據

知識和文檔是靜態的；庫存、單據狀態、進度這類動態值由取值 Action 在問答時實時讀取，和知識、文檔一起組成答案。完整設計見 [docs/design/fetch-actions.md](docs/design/fetch-actions.md)。

- **兩種管道。** HTTP（同步，例如示例資料的 `ACT-0004` 查詢可售庫存）和 RPA（異步，例如 DMS 的 SQL 查詢場景）。RPA 取值沿用校驗 Action 的場景版本鎖定和只讀確認。
- **參數只能填進宣告過的位置。** 每個調用者入參要有格式（正則）、可選值，或者來自客體、CSV 附件（例如《倉庫代碼對照表》把「上海二號倉」換成 `SH02`）。SQL 場景存的是一段模板：`WHERE order_no = {input.orderNo} LIMIT 1`，知識庫把參數轉成字面量；保存時檢查單條、只讀、要有 LIMIT、參數不放在引號裡。
- **場景入參可以是陣列和對象。** 一個能調用多個方法的 RPA 場景，可以登記一個通用取值 Action 和多個專用取值 Action，例如 `"args": [["{input.key}"]]`；通用的只能走審閱過的組合，決定調用什麼的入參在管道登記後只能寫死。說明、配置示例、升級和退回見 [docs/api/structured-inputs.md](docs/api/structured-inputs.md)。
- **調用者可以直接給對象、陣列和長游標。** RPA 取值 Action 的入參可以寫 `schema`、`maxLength` 和 `nullable`：按宣告逐層檢查後原樣交給場景，記錄和答案裡只留摘要。沒有改配置的 Action 照舊。見 [docs/api/input-contracts.md](docs/api/input-contracts.md)。
- **結果有結構。** 單值、一條記錄或表格；只返回宣告的欄位，有行數上限；狀態碼和倉庫代碼按 Action 裡的對照或附件翻譯成名稱；`private` 欄位不交給模型。數值只在執行記錄裡保留 24 小時，什麼都不寫進 Git。
- **問答先規劃再取值。** 候選是命中主體掛著的取值 Action，以及問題裡出現了它的參數格式的 Action；配置了模型時由模型挑選，否則按規則打分。一次最多 3 個取值，其中 RPA 最多 2 個。`/ask` 預設最多等 20 秒（`wait` 可調）：沒等到時先答不需要實時數據的部分，`status` 是 `fetching`，按 `retryAfterMs` 讀 `GET /api/v1/asks/{askId}`；缺參數時 `status` 是 `need_inputs`，列出可選值，帶上 `inputs` 重問。實時值的引用寫成〔ACT-0028·實時·12-20 10:32〕，沒有層級；取不到就說取不到。動態問題沒有能用的取值 Action 時記缺口「缺取值 Action」。
- **智能體直接調用。** `GET /api/v1/actions/catalog` 查能用的取值 Action（能回答的問題、入參和可選值、返回欄位）；`POST /api/v1/actions/{id}/invoke` 調用，RPA 沒等到時返回 202 和輪詢地址。同一組參數 60 秒內走快取；每把金鑰每分鐘有次數上限（RPA 預設 20，HTTP 120）。
- **給一把消費者金鑰單獨開放。** 門檻為貢獻者的取值 Action，管理員可以在 **接入 › API 金鑰 › 取值授權** 逐把「智能體 + 消費者」金鑰增加或收回：角色和 Action 的門檻不變，下一次請求就生效；查詢內容變了要重新確認。說明見 [docs/api/fetch-grants.md](docs/api/fetch-grants.md)。
- **在後台建。** **動力層 › 場景目錄** 裡場景的 **詳情** › **新建取值 Action** 打開取值編輯器：查詢（SQL 即時檢查和代入示例）、調用者入參、返回欄位（試取值後從返回的列生成）、守衛、試取值與試問。主體頁、客體頁有「實時查詢」一節。**設定 › 自然語言** 可以關掉「實時數據交給模型組織答案」，關掉後有實時值的問答改用規則模板。
- **現有的校驗 Action 直接轉成取值。** 在 **動力層 › Action** 勾選後點 **轉成取值**：ID、場景、定位和「等於」守衛不變，證據、排程和數據欄位上的「非空」守衛去掉，只讀確認要重做。表結構這類沒有調用者入參的可以整組 **轉成取值並確認只讀**（一次 Git 提交）；SQL 取樣這類要逐個打開編輯器寫查詢條件、挑返回欄位；預發環境的不預設勾選；還有沒結束的執行時拒絕。API 是 `POST /api/v1/actions/convert-plan` 和 `POST /api/v1/actions/convert`（授權金鑰要逐個附計劃的 `reviewVersion`）。

## 受控寫入：建臨時表

會寫入數據的 RPA 場景不能登記成校驗或取值，問答也不會調用它。要用時走另一條流程，預設關閉，完整說明見 [docs/api/action-write.md](docs/api/action-write.md)。

- **先由運維批准場景。** 策略檔（`KNOWLEDGE_WRITE_POLICY_FILE`）寫明場景版本、目標專案、表名規則、生命週期、來源表和查詢上限；沒有策略、格式不對或摘要對不上就不接受任何寫入。後台和 API 都不能改它。
- **上線照 [§10](docs/api/action-write.md#10-上線步驟) 做。** 先列出所有會寫入的場景，再批准其中一個、授權、驗收。`scripts/write-policy.js` 檢查和合併策略檔，`scripts/write-accept.js` 用項目金鑰驗收，只做預檢，不建表。
- **註冊、發布、執行是三項權限。** 後兩項是 `actions:publish-write` 和 `actions:execute-write`，在 **接入 › API 金鑰** 的 **寫入權限** 單獨授予；已有的金鑰和負責人不會自動得到。
- **先預檢再發布。** **動力層 › 場景目錄** 裡標「寫入場景」的一行，點 **新建寫入 Action**：存為草稿，或 **預檢** 後 **確認受控寫入並發布**。
- **每次執行都要重新輸入表名。** 試跑草稿也會真的建表。同一張表只能提交一次；斷線或重啟時不自動重送，標「提交結果不明」，由人核對。主要結果是任務實例 ID，最終狀態要另外查。

## 文檔庫

設計見 [docs/design/document-library.md](docs/design/document-library.md)，已實作第一期和第二期（§19），列表與審閱見 §22。驗收步驟見 [驗收教程](docs/acceptance-guide.md) 的 L、M、Y 節。

- **文檔是知識倉庫裡的 Markdown 檔**：front matter 記模板、狀態、版本、摘要、標籤、關聯的主體與客體，正文按 `##`、`###` 分章節。後台的文件夾就是 `docs/` 下的目錄，在 GitHub 上看到的結構和後台一樣。
- **模板**：內置知識條目、設計文檔、SOP、口徑定義、SLA、評審記錄 6 個，以及第二期由知識生成的「主體手冊」，負責人可在後台新增或修改（存在 `doc-templates/`）。模板決定欄位、必填章節、誰能發布（知識條目和評審記錄可由人類貢獻者直接發布，其他要負責人審閱）、複審週期，評審記錄發布後不可修訂。
- **生命週期**：草稿 → 待審 → 已發布 → 已廢止。內容修改走「修訂」：讀者繼續看到已發布版本，修訂發布後版本號加 1，歷史和差異從 Git 讀出；移動、標籤、關聯屬於「整理」，即時生效、不改版本。智能體和管道默認只能寫草稿、提交審閱，不能發布。具備發布權限的人可以在後台發布，也可以用自己的人員金鑰（類型「人」）經 API 發布：權限與後台相同，先帶 `dryRun` 檢查，版本記在這個人名下並標「經 API」。要讓智能體發布，管理員在「智能體 + 貢獻者」金鑰上疊加附加權限 `docs:publish`（規則與授權確認 L0 相同）：它在用戶審閱並同意後代為發布，必須附審閱過的草稿 `etag`，受指定審閱人和四眼限制，審計記為這把金鑰並標「授權發布」。另一項附加權限 `docs:manage` 讓智能體做負責人在文檔庫裡能做的其他操作：退回、廢止、確認複審、改審閱人、移動、文件夾、標籤、模板、登記檔案和代碼倉庫；刪除已發布的文檔仍只限管理員。兩項分開授予，預設都不開。見 [docs/api/doc-publish.md](docs/api/doc-publish.md)。
- **與知識的關係**：首次發布時文檔登記為制度客體（`doc://DOC-0001`），也可以接管已登記的制度客體（不改定位、版本從你填的數字起算）。主體可以綁定它，斷言可以用它作證據。發布修訂時列出以本文檔為依據的知識：小修不動它們；重大修訂預設全選，勾選的降為 L1 並排入重驗（原因「客體已變化」）。廢止時客體下線，沿用現有的級聯規則。
- **知識庫友好**：保存和發布時體檢（標題、摘要、章節、模板提示、引用、未關聯的主體、動態值、相對時間、機密等）；搜索會先把別名解析為規範主體；`GET /api/v1/doc-sections` 返回命中的章節與引用寫法 `〔DOC-0001§計算公式·v4〕`；`GET /api/v1/docs/export` 導出為按章節分段的 JSONL。
- **示例資料**：載入示例資料後有 3 篇文檔和 2 個 CSV 附件（用例示例另外載入，見下文「代碼知識」）。DOC-0001《庫存口徑定義》從 wiki 接管 O-0001（v3 起算，v4 小修），DOC-0002《跨倉調撥作業 SOP》是草稿，DOC-0003《知識庫寫作指南》是寫作規範。FILE-0001《倉庫代碼對照表》已發布；FILE-0002《調撥單導入模板》是 DOC-0002 草稿裡上傳的，跟著 DOC-0002 一起發布。
- **列表與審閱**：文檔多了以後，列表每篇一行、高度一樣（主體和標籤只排一行，其餘收成 +N），可以切換緊湊行、收起左欄；排序有更新時間、名稱、編號、狀態、提交審閱時間、負責人、下次複審，都能正序或倒序，名稱和編號按自然順序（UC-2 在 UC-10 前面）；分組按關聯主體、狀態、文件夾、模板、負責人或標籤，一篇文檔關聯幾個主體就出現在幾個組裡。「待我審閱」按提交審閱時間排，預覽欄寫明誰提交、等了幾天、體檢結果，可以直接發布或退回，完成後選中下一篇；從列表打開的文檔頁顯示「第 i / n 篇」，`[`、`]` 切換。勾選多篇可以批量發布（逐篇預演、每篇一次提交）或批量退回。API：`GET /api/v1/docs?sort=title`，前綴 `-` 反轉，能讀草稿的身份看到待審文檔的 `submitted`。
- **實作時的細化**：標題中檔名不允許的字元在檔名裡替換掉，標題本身不變；可選章節只剩模板提示時體檢只是提醒；「待登記」的檔案登記後成為草稿；同一 ID 出現在多個檔案時，以檔名以 ID 開頭的那份為準。

第二期：文檔與知識互相生成。

- **導入 Word、PDF**：後台 **文檔庫 › 導入**，或 `POST /api/v1/docs/import?name=x.docx`（請求體是檔案本身，20 MB 以內）。轉成 Markdown 後建立草稿：標題、列表、表格、粗體、鏈接會保留，圖片不導入並提醒。PDF 需要有文字層。轉換不依賴新的套件；示例檔案在 `docs/samples/`。
- **AI 起草**：選模板、主體（1–10 個）和起草要求，`POST /api/v1/docs/ai-draft`。內容只取這些主體的 L0、L1 知識，每條附 `[[ID]]` 引用，L1 標註「未經驗證」，別名換成規範主體。配置了 OpenRouter 時由模型組織文字（不在知識庫裡的引用會被刪除）；沒有配置時按章節的知識類型和標題把知識填進模板，沒有對應章節的放在「其他相關知識」一節。結果是標記「AI 起草」的草稿，必須由人發布。
- **從知識生成手冊**：主體手冊（一個主體的定義、斷言、關係、客體與依據、相關文檔、可用 Action）和領域手冊（一個領域所有主體的一覽），`POST /api/v1/docs/generate`。手冊直接發布、正文只讀，知識變化後頁面提示「已落後」，重新生成會產生新版本；手冊不作為知識的證據。
- **從文檔提取斷言**：**更多 › 建議斷言** 按句式規則（或模型）從已發布的正文找出陳述；在正文中選中一段文字也可以 **提取為斷言**。寫入的斷言是 L1，證據是文檔客體，`sourceRef` 記為「DOC-0001§邊界情況 v4」。
- **問答引用文檔原文**：`/ask` 返回 `documents`（相關章節的補充原文，帶 `cite`，沒有層級），與知識的 `citations` 分開；`includeDocuments: false` 可以關閉。
- **按章節預選受影響的知識**：發布修訂時比較章節，知識的 `sourceRef` 指向沒改的章節時不預選，沒有 `sourceRef` 的一律預選。
- **四眼審閱**：模板設 `requireOtherApprover: true` 後，參與編寫這一版的人不能自己發布。
- **內置校驗 Action**：首次發布文檔時系統建立「文檔庫（內置）」管道和「文檔已發布」校驗 Action。綁定文檔客體的綁定可以用它校驗到 L0，文檔廢止後校驗不再通過。
- **廢止時遷移依據**：廢止時選替代文檔並勾選遷移，綁定了舊文檔的主體會綁定替代文檔的客體（L1）。
- **全局搜索**：頂欄搜索框（按 `/` 聚焦）或 `GET /api/v1/search?q=`，主體和文檔一起搜。
- **導出 Markdown 壓縮包**：`GET /api/v1/docs/export?format=zip`，按文件夾存放已發布的文檔，附 `README.md` 索引，`[[ID]]` 換成名稱和包內鏈接。
- **第三期再做**：評論與 @、訂閱與通知、文件夾級權限、所見即所得編輯器等（見設計 §19）。

附件（第一步只收 CSV）：設計見 [docs/design/document-attachments.md](docs/design/document-attachments.md)，API 見 [docs/api/file-upload.md](docs/api/file-upload.md)，驗收見 [驗收教程](docs/acceptance-guide.md) 的 T 節。

- **附件是獨立條目**：編號 `FILE-0001`，和文檔一起放在文件夾裡，文檔庫列表裡混排（「類型」切換只看文檔或只看附件）。可以從文檔庫上傳、拖到文件夾上，也可以在編輯器裡點 **插入附件** 或把 CSV 拖進正文，正文插入 `[[FILE-0001]]`。
- **在文檔裡引用**：`[[FILE-0001]]` 在句子裡顯示成附件標籤，單獨一段顯示成卡片，可以展開表頭和前 5 行、下載。附件頁顯示前 200 行的表格預覽（篩選、排序）、被哪些文檔引用、版本和版本差異（按表格、按行）。
- **跟著文檔發布**：上傳後是草稿，讀者看不到。文檔發布時，正文引用的從未發布的附件、在這篇文檔裡上傳的新版本同一提交一起發布；草稿記下附件的版本（`withFiles`），所以授權發布的 `etag` 也涵蓋附件。單獨發布附件的新版本等於修改引用它的每一篇已發布文檔，要有這些文檔的發布權限。
- **上傳檢查**：5 MB 以內（`KNOWLEDGE_CSV_MAX_MB`，最大 20）、10 萬行、500 列；Excel 改名的檔、UTF-16、引號不成對、含金鑰或可執行公式的會被拒絕；GBK 轉成 UTF-8，分號或 Tab 分隔、列數不一致、像公式的儲存格只提醒。統一保存成 UTF-8 帶 BOM。
- **搜索和導出**：全局搜索和文檔庫搜索會比對名稱、說明、列名和 CSV 內容；Markdown 壓縮包把附件放在文件夾裡，`[[FILE-0001]]` 換成包內鏈接；問答不讀 CSV 內容。
- **在 Git 裡改**：直接修改 `docs/` 下附件的 CSV，拉取後附件頁提示它在 Git 中被直接修改過，點 **確認為新版本** 發布成新版本；放進 `docs/` 的沒有編號的 `.csv` 出現在「待登記」裡，登記後成為草稿附件。
- **還不做**：Excel、Word、PDF 附件，在後台編輯表格內容，以及讓問答引用 CSV 的內容。

交互圖表：設計見 [docs/design/interactive-charts.md](docs/design/interactive-charts.md)，API 見 [docs/api/charts.md](docs/api/charts.md)，驗收見 [驗收教程](docs/acceptance-guide.md) 的 AB 節。

- **正文裡放一段 `kb-chart` 圍欄**（JSON 配置），頁面在那裡顯示按天統計的 CSV：選全月或某一天，再選一級、二級分類，看末級的數量和佔比；整月每天一根 100% 堆疊柱，點柱子和下拉同步。編輯器的 **插入交互圖表** 按 CSV 猜好各列，邊改邊預覽。
- **口徑**：全月用合計相除；沒有記錄的日期顯示「無數據」，不當成 0；分母是 0 寫「—」。原碼按文字讀，保留前導零。
- **固定附件版本**：圖表讀文檔發布時記下的附件版本，附件單獨發布新版本時不變，歷史版本可以重現；附件卡片和 `[[FILE-…]]` 仍跟隨最新版本。
- **體檢 D15**：配置錯、列名對不上、日期或數量不合法時指出行號或列名，不能發布。搜索和章節 API 讀到一行文字，壓縮包換成數值表，對外問答不帶圖表。
- **還不做**：熱力圖等其他圖表、求和以外的聚合、小數。

CSV 數值的易讀顯示：設計見 [docs/design/number-display.md](docs/design/number-display.md)，驗收見 [驗收教程](docs/acceptance-guide.md) 的 AC 節。

- **預設易讀，隨時看原值**：附件卡片、文檔庫側欄、附件頁和交互圖表用同一套規則，按列名把金額（元、萬元、億元）、比例、百分點、時長和數量換成好讀的寫法；「易讀／原值」一鍵切換，停在任何一格都看得到原始字串，複製得到的也是原值。
- **不猜**：只看列名，不看數值大小。編號、日期、外幣、複合單位和互相矛盾的列名照原文顯示。「率」「占比」結尾的列預設存的是小數；存百分數時列名請寫 `_%`。
- **逐列改格式**：附件頁每一列都可以改格式和單位，只影響自己在這個瀏覽器裡看到的樣子，換版本後不沿用。
- **不改數據**：下載、差異、篩選、導出和 API 都是原始內容，排序和合計按原始數值。

## 代碼知識：用例

設計見 [docs/design/code-knowledge-usecases.md](docs/design/code-knowledge-usecases.md)，已實作第一期；API 見 [docs/api/usecases.md](docs/api/usecases.md)，驗收步驟見 [驗收教程](docs/acceptance-guide.md) 的 U 節。

- **用例是文檔，不是主體**：一件事在系統裡怎麼走，寫成模板 TPL-0008「用例」的文檔，發布後登記為制度客體（種類「用例」），步驟裡的主體自動關聯。主體模型不改；步驟不變成斷言，只有長期有效的知識在發布時沉澱。
- **路徑的寫法**：`## 主路徑` 是有序列表，每步「`N. [[S-…]]：一句話`」，下面寫 經、代碼、讀、寫、規則、配置、說明；分支寫 `### 2a 名稱（從第 2 步）`；沒追到的標〈未追蹤〉，猜的標〈推測〉。體檢 U1–U7 檢查寫法。智能體用 JSON 寫，服務端生成正文：`POST /api/v1/usecases` 一次建好整篇，`PUT /api/v1/usecases/{id}/path` 只改給了的部分，都可以先 `dryRun`。
- **場景**（設計見 [docs/design/usecase-readability.md](docs/design/usecase-readability.md)，API 見 [docs/api/usecases.md §9](docs/api/usecases.md#9-場景)，驗收見 AA 節）：一件事要好幾次請求才走完時，`## 場景` 寫明每次請求由誰發起、走了哪幾步（只寫步驟編號）、返回什麼、業務停在哪裡。頁面上每次請求分開畫，中間寫明等待；用例卡和 `GET /api/v1/usecases/{id}/sequence`（JSON、Mermaid、SVG）讀到同樣的內容。沒寫場景的舊用例不用改，自動按主路徑和分支列出走法。體檢 U13 檢查結構和引用，U14 在步驟內容變了、場景沒跟著改時提醒。示例在 **設定 › 知識倉庫 › 載入用例場景示例**（`POST /admin/api/seed/usecases/scenarios`）。
- **代碼引用**：`code://倉庫/路徑#類名.方法名`、`job://`、`page://`、`mq://`，不帶行號。引用只進記憶體裡的索引，不增加知識條目；發布時沉澱為規則的證據時，才升格為「代碼符號」客體。倉庫在 **規則參數 › 代碼倉庫** 登記（`codeRepos`、`codeWeb`），用來檢查倉庫名、生成 GitLab 鏈接；知識庫服務不訪問代碼倉庫。
- **頁面**：用例文檔頁先選一種走法（一個場景、主路徑、一條分支、全部路徑），再看步驟或時序圖，圖可以存成 SVG、PNG；走法、請求列表和視圖切換固定在畫面上，點一步、切換視圖、去子用例再回來都留在原處（設計見 [docs/design/usecase-reading.md](docs/design/usecase-reading.md)）；新版上線（2026-12-24）之前建立、沒寫場景的用例預設用改版前的原版，右上角可以切換，只影響自己（設計見 [docs/design/usecase-style.md](docs/design/usecase-style.md)）；**用例卡（智能體）** 顯示智能體讀到的內容；編輯器有「+ 步驟」「+ 分支」「+ 場景」「代碼引用」，預覽就是文檔頁的步驟和時序圖；發布對話框列出「可以沉澱的知識」；主體頁多一節「經過它的用例」；**文檔庫 › 代碼反查** 從類、方法、文件或目錄查經過它的用例和規則；文檔庫的智能視圖「用例」「未追蹤的用例」。
- **智能體**：`GET /api/v1/usecases/{id}/trace` 讀用例卡（`depth=summary|path|full`，`format=md|json`）；`GET /api/v1/code/lookup` 反查；`GET /api/v1/prompt/tracer` 是代碼追蹤教程；`/resolve` 會把文字裡的類名、方法名對到升格的代碼符號。
- **沉澱**：發布時勾選：系統依賴（從「經」，mq 是消費方依賴生產方）、規則的代碼證據、規則與約束裡的新約束、產出關係（默認不勾）。已有的只補證據，新增的最高 L1，`sourceRef` 寫到步驟。
- **用例示例**：載入示例資料後，在 **設定 › 知識倉庫** 點 **載入用例示例**（或 `POST /admin/api/seed/usecases`），不改示例資料本身的編號。`DOC-0004`《顧客提交訂單：預佔庫存並分倉》在 `訂單/用例`，4 步主路徑、一條〈未追蹤〉和一條〈推測〉的分支；登記 3 個佔位的代碼倉庫；發布時沉澱了訂單中心依賴分倉服務、庫存中心（`R-0022`、`R-0023`），把兩個代碼符號（`O-0011`、`O-0012`）升格為規則斷言的證據，新增約束 `A-0010`。
- **試點領域**：默認領域多了 `PUR` 採購。`POST /api/v1/usecases` 給 `domain` 時放在那個領域文件夾下的 `用例`，領域還沒有文件夾就按領域名稱建立（`PUR` → `採購/用例`）。
- **用例嵌套**（設計見 [docs/design/usecase-nesting.md](docs/design/usecase-nesting.md)，API 見 [docs/api/usecases.md §8](docs/api/usecases.md#8-用例嵌套)，驗收見 W 節）：一步可以寫成 `n. [[DOC-…]]：一句話`，走另一個用例的整條主路徑，引用而不複製，跟隨子用例的最新版本。頁面上子用例可以展開、收起，時序圖畫成 ref 框；子用例重大修訂或改了入口、結果時，包含它的用例標〈子用例已變更〉，人或智能體確認仍適用（`POST /usecases/{id}/includes/confirm`）或修訂。編輯器可以「+ 子用例」「抽出為子用例」，發布時可以一併發布抽出的子用例。體檢 U8–U12 檢查循環、子用例狀態、層數（超過 3 層提醒、5 層不能發布）。用例卡 `expand=0|1|all`，代碼反查多了間接經過的用例。示例在 **設定 › 知識倉庫 › 載入用例嵌套示例**（`POST /admin/api/seed/usecases/nesting`）。
- **父子用例聯審**（設計見 [docs/design/usecase-review.md](docs/design/usecase-review.md)，API 見 [docs/api/usecases.md §8.9](docs/api/usecases.md#89-父子聯審)）：在任何知識庫文檔的正文裡寫一段 `uc-review` 代碼圍欄（JSON 場景配置），頁面在那裡顯示聯審組件：按場景切換父用例的調用點，子用例步驟接著父步驟編號（`9.1`、`1a.4.3a.1`），子用例可以選草稿、已發布或歷史版本，父用例不動。能讀草稿的人可以切「正式 / 草稿」。參與的用例在右欄「標籤與關聯」多一節「父子聯審」，直接打開對應場景。體檢 D14 檢查配置和調用點。順帶修正：用例的 `?version=N` 頁面現在按那個版本顯示步驟。
- **還不做**：代碼保鮮（代碼變了標到步驟）、入口掃描、覆蓋率、總覽卡片（見設計 §13、§21）。

## 設計文件到實作的對應

| 設計要求 | 實作位置 |
| --- | --- |
| 6 個概念、6 種主體類型、11 種關係類型（含方向）、3 種 Action（校驗、取值只讀；寫入受控）、L0/L1/L2/E1 | `src/store/model.js` |
| 有效性字段附在綁定、斷言、關係三處 | `src/store/validity.js` |
| 主體綜合層級 = 有效綁定中的最高層級，無有效綁定為 L2（只讀，不入庫） | `KnowledgeStore.subjectLevel` |
| 寫入上限：人或智能體附證據最高 L1、無證據 L2、不能寫 L0；管道按校驗結果定級 | `capSubmittedLevel` |
| 上行只有 L2→L1（補證據）與 L1→L0（Action 校驗或負責人確認）；智能體不能晉升，除非管理員在「智能體 + 貢獻者」金鑰上疊加確認權限（`assertions:confirm` 斷言、`relations:confirm` 關係、`bindings:confirm` 客體綁定，按種類分開授予；L1 / L2 → L0、必須附審閱版本，見 [授權確認](docs/api/assertion-confirm.md)） | `addEvidence`、`confirm`、`assertOwner`、`confirmMode` |
| 主體續期：所選主體下的 L0 條目一次續期（按種類、到期天數篩選，dryRun 計畫，授權金鑰只限斷言並逐條附版本）；內容為空的斷言不能確認或續期 | `renewPlan`、`applyRenew`、`KnowledgeStore.renew`、`assertPromotable` |
| 到期、校驗不符、衝突、反饋錯誤先降回 L1 並排入重驗；E1 不刪除、指向替代者 | `demoteToL1`、`invalidate` |
| 客體下線：綁定轉 E1，以它為證據的斷言和關係降為 L1 | `takeObjectOffline` |
| 衝突不設獨立狀態：雙方降 L1，裁決後一方 L0、另一方 E1 | `reportConflict`、`resolveConflict` |
| 每個業務對象或指標只有一條 L0「擁有」關係 | `assertSingleOwner` |
| 別名三條規則（只經別名關係、可一詞多義、檢索先解析） | `createSubject`、`resolveTerms` |
| 有效期初值 30 / 90 / 180 天，負責人可按主體調整 | `config.yaml`、主體 `expiryDays` |
| 動態值不存儲，經取值 Action 實時獲取，只讀 | `src/services/actions.js` |
| 受控寫入：伺服器上的可信策略、單條 SELECT 檢查、預檢與發布審核、每次重新輸入表名、只派發一次、結果不明等人核對（[設計與接口](docs/api/action-write.md)） | `src/store/write-policy.js`、`src/store/write-sql.js`、`src/store/write-action.js`、`src/services/writes.js`、`web/assets/write.js` |
| 取值 Action：調用者入參、SQL 模板、結構化結果、RPA 取值、問答規劃與輪詢、校驗 → 取值轉換（[設計](docs/design/fetch-actions.md)） | `src/store/fetch-spec.js`、`src/services/fetch.js`、`src/services/ask.js`、`src/services/fetch-convert.js`、`web/assets/fetch.js` |
| 取值授權：逐把消費者智能體金鑰增加取值 Action 的調用權，統一判定、收回後不再返回結果、變更記錄（[說明](docs/api/fetch-grants.md)） | `src/services/fetch-access.js`、`src/api/admin.js`、`web/assets/fetch-grants.js` |
| RPA 管道與校驗 Action：場景契約、草稿、版本鎖定、異步執行與判定、寫回前的過期檢查 | `src/store/rpa.js`、`src/services/rpa.js`、`src/services/executions.js`、`KnowledgeStore.applyExecutionResult` |
| 註冊和修改 Action 只限負責人，除非管理員在「智能體 + 貢獻者」金鑰上疊加 `actions:register`（dryRun 後必須附審閱版本，啟用時向 RPA 核對版本與映射；管道本身仍只限負責人，見 [授權註冊](docs/api/action-register.md)） | `actionMode`、`planAction`、`upsertAction`、`requireActionRegister` |
| 智能體使用規約 6 步（解析、動態值、按層級、引用、未收錄、反饋） | `src/services/ask.js` |
| 三類保鮮觸發（時間、客體變更、使用反饋）；重驗按「使用頻率 × 出錯代價」排序 | 排程任務、`revalidationQueue` |
| 健康指標：L0 覆蓋率、待重驗數、未收錄查詢數、L0 錯誤反饋數 | `KnowledgeStore.health`、後台「健康指標」 |
| 文檔庫：模板、草稿與發布、修訂、文件夾、標籤、體檢、版本與差異、段級搜索 | `src/store/docs.js`、`src/store/doc-templates.js`、`src/services/doc-*.js`、`src/api/docs.js`、`web/assets/docs.js` |
| 文檔庫第二期：導入、AI 起草與提取斷言、手冊、壓縮包導出、問答引用文檔、全局搜索 | `src/services/doc-convert.js`、`src/services/zip.js`、`src/services/doc-ai.js`、`src/services/doc-generate.js`、`src/services/doc-export.js`、`src/services/ask.js`、`src/api/docs.js` |
| 文檔庫列表與審閱：排序、分組、審閱隊列、批量發布 | `web/assets/docs-list-core.js`（前後端共用）、`web/assets/docs.js`、`src/store/docs.js` 的 `list()` |
| 主體管理：多值篩選與聯動計數、批量整理與撤銷、導入查重、批量關係、我的視圖；列表工作台、命令面板、快捷鍵 | `src/store/subject-query.js`、`src/services/batch-log.js`、`src/services/prefs.js`、`src/api/v1.js`、`web/assets/workspace.js`、`web/assets/subjects.js`、`web/assets/lists.js`、`web/assets/palette.js`、`web/assets/keys.js` |
| 代碼知識：用例模板、路徑和場景的解析、體檢 U1–U14、代碼引用索引、用例卡、反查、發布時沉澱、追蹤教程、用例嵌套、時序圖 | `src/services/usecase.js`、`src/api/usecases.js`、`src/store/doc-templates.js`（TPL-0008）、`src/store/docs.js`（`settle`）、`src/services/prompt.js`（`tracer`）、`web/assets/usecases.js`；走法和時序圖在 `web/assets/usecase-model.js`、`usecase-diagram.js`（前後端共用）、`usecase-view.js` |
| 對外問答：獨立端口的對外頁面、開放範圍與批准公開、對外體檢與清洗、提示詞拼裝與 T1 檢查、出口檢查、對話記錄與缺口、管理 API 與 `qa:*` 權限 | `src/store/qa-services.js`、`src/services/qa-scope.js`、`src/services/public-prompt.js`、`src/services/public-ask.js`、`src/services/qa-library.js`（「全庫」服務的目錄、全文和代碼原文）、`src/services/qa-lang.js`（語言和繁簡轉換）、`src/services/qa-page.js`（各語言的頁面文字）、`src/services/qa-records.js`、`src/api/qa-services.js`、`src/api/public-qa.js`、`web/public-qa/`、`web/assets/public-qa*.js` |

## API 概覽

認證：`Authorization: Bearer <API 金鑰>`。角色：`consumer`（讀與問答）、`contributor`（另可提交知識）、`owner`（只能是人；確認晉升、裁決、判定失效、配置動力層）。管道金鑰提交的知識按管道校驗結果直接定級。不新增類型或角色：管理員可以在「智能體 + 貢獻者」金鑰上按種類疊加附加權限：`assertions:confirm`（斷言）、`relations:confirm`（關係）、`bindings:confirm`（客體綁定），讓智能體在用戶明確同意後把已審閱的 L1、L2 條目確認為 L0（只限有權限的種類、必須附 `reviewVersion`，L0 仍需證據，沒有時在確認請求中附來源；審計記為該金鑰和所用權限），用法、授予方法和錯誤碼見 [docs/api/assertion-confirm.md](docs/api/assertion-confirm.md)。主體續期用 `POST /api/v1/subjects/renew`：所選主體下的 L0 條目有效期從現在重新起算，可按種類、到期天數篩選，`dryRun` 先看計畫（授權金鑰只能續期它有確認權限的種類，必須逐條附審閱版本），見 [docs/api/subject-renew.md](docs/api/subject-renew.md)。動力層的註冊權限 `actions:register` 同樣疊加在「智能體 + 貢獻者」金鑰上：在用戶審閱並同意後註冊、修改 Action 和採用場景新版本（先 `dryRun` 取 `reviewVersion`，寫入時必須附上），見 [docs/api/action-register.md](docs/api/action-register.md)。文檔庫的 `docs:publish`（發布）和 `docs:manage`（整理）也疊加在「智能體 + 貢獻者」金鑰上，見 [docs/api/doc-publish.md](docs/api/doc-publish.md)。回應格式 `{ data, commit?, warnings? }`，錯誤 `{ error: { code, message } }`。對外問答的管理端點在 `/api/v1/qa-services`，權限 `qa:read`、`qa:manage`、`qa:confirm` 由管理員疊加在「智能體 + 貢獻者」或「人 + 負責人」金鑰上，見 [docs/api/qa-services.md](docs/api/qa-services.md)。完整列表見後台「接入 › API 參考」或 `GET /api/v1/openapi.json`。

```bash
# 三方智能體拉取教程（公開）
curl -s http://localhost:8080/api/v1/prompt

# 消費：問答
curl -s -X POST http://localhost:8080/api/v1/ask \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"question":"SKU-123 在上海一號倉還有多少可售？"}'
```

`/ask` 的 `status`：`answered`、`ambiguous`（別名多義，帶 `subjectIds` 重問）、`need_inputs`（動態值缺參數）、`uncovered`（未收錄，已記為知識缺口）。每條引用都帶層級；OpenRouter 返回的引用會與知識範圍比對，範圍外的 ID 被丟棄。

## 多語言（繁體中文 / 簡體中文 / English）

- **管理後台**：按瀏覽器語言自動選擇（`zh-TW`、`zh-HK` 等用繁體，其他中文用簡體，其餘用英文），頂欄、登入頁和「設定 › 帳號」都可以切換，選擇記在瀏覽器裡；網址加 `?lang=en` 可直接指定。
- **API**：錯誤訊息、提示（`warnings`）、`/schema` 與 OpenAPI 的說明、問答的規則模板答案、智能體教程按 `?lang=zh-TW|zh-CN|en` 或 `Accept-Language` 返回，回應帶 `Content-Language`。都沒有時用 `KNOWLEDGE_LANG`（預設繁體中文）。錯誤碼（`error.code`）不隨語言變化。
- **不翻譯的部分**：主體類型、客體類別、斷言類型、關係類型、Action 種類、客體狀態等**枚舉值是 API 的值**，任何語言下都用繁體原文（例如 `"type": "指標"`）；`/schema` 另給出 `label` 譯名供顯示。寫入知識倉庫的內容（提交說明、層級歷史、預設的處理結果）一律保持繁體原文，避免倉庫內容隨提交者的語言變化，後台顯示時再翻譯。知識內容本身（名稱、定義、斷言）按提交時的原文保存，不做翻譯。
- **字典**：繁體原文就是字典鍵。後台字典在 `web/assets/locales/`，服務端字典在 `src/i18n/locales/`。新增或修改介面、訊息文字後執行 `npm run i18n:check`，它會列出缺少、多餘和佔位符不一致的條目（測試中也會檢查）。

```bash
curl -s 'http://localhost:8080/api/v1/prompt?lang=en'               # 英文教程
curl -s -H 'Accept-Language: zh-CN' http://localhost:8080/api/v1/schema  # 簡體說明
```

## CI 與發佈

`.github/workflows/` 下兩條流水綫：

| 流水綫 | 觸發 | 內容 |
| --- | --- | --- |
| `CI` | 每個 PR、推送到 main | 測試（Node 22 / 24，安裝 sshd 跑 SSH 部署金鑰端到端，安裝 Chromium 跑後台頁面的瀏覽器測試）；構建容器映像並確認能登入；打包發佈包；在 Linux、macOS（系統自帶 bash 3.2）、Windows（PowerShell 5.1）上跑一鍵安裝冒煙測試 |
| `Release` | 推送 `v*` 標籤 | 測試 → 打包 → 冒煙測試 → 建立 GitHub Release，上傳發佈包（`.tar.gz` / `.zip`，已含依賴）、`install.sh`、`install.ps1`、`SHA256SUMS` |

一鍵安裝的冒煙測試在本機模擬 4 個下載來源（正常、不可達、很慢、發佈包被篡改），確認腳本選最快的來源、拒絕被篡改的包並回退、升級時資料保留；同時真實地從 nodejs.org 下載 Node.js（Windows 另從 GitHub 下載 MinGit）。

**發佈新版本**

```bash
npm version 0.2.0 --no-git-tag-version   # 修改 package.json 的版本，提交並合併到 main
git tag v0.2.0 && git push origin v0.2.0  # 標籤必須與 package.json 一致；v0.2.0-rc.1 這類標籤發佈為預發佈版本
```

本地打包與測試：`npm run release:build`（產物在 `dist/`），`npm run release:smoke`。

## 開發

```bash
npm run dev     # 監聽修改自動重啟
npm test        # 37 項：模型規則 + 端到端（含 OpenRouter 模擬、Git 遠端推送與回拉、經本機 sshd 的 SSH 部署金鑰、多語言；沒有 OpenSSH 時相關項跳過）
npx playwright-core install --only-shell chromium # 只需一次：後台頁面的瀏覽器測試要用；沒裝時本機跳過、CI 上算失敗
npm run i18n:check # 檢查簡中、英文字典是否覆蓋全部介面與訊息文字
npm run seed    # 命令列載入示例資料
npm run ssh-key # 顯示 SSH 部署金鑰的公鑰（沒有時產生）
```

技術選型：Node.js + Express 5 + `yaml`，後台為無建置步驟的原生 JS（ES modules），圖譜為自寫的 SVG 畫布（按領域分區、分欄聚焦、領域鳥瞰，設計見 [docs/design/graph-canvas.md](docs/design/graph-canvas.md)），無 CDN 依賴。

## MVP 不做（與設計文件一致）

通用的寫型 Action（只有上面的受控寫入，限於建臨時表）、自動推理生成新知識、多來源衝突的自動裁決、細粒度權限。設計文件中的待決問題（試點子域、負責人名單、存儲選型、有效期細分、引用格式）在本實作中的處理：試點按庫存域示例；負責人為主體上的文本字段，可選綁定負責人金鑰；存儲採用 Git + 記憶體索引（50–150 個主體的規模足夠）；有效期按條目類型細分並可按主體覆蓋；引用格式為 `〔ID·層級〕`，未收錄問題記入 `governance/gaps/`。
