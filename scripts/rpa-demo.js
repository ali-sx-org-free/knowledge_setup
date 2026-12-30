// 動力層的演示環境：模擬 RPA（6 個場景，能真的「運行」）+ 知識庫服務 + 示例資料 + RPA Action。
//   npm run demo:rpa      然後打開 http://127.0.0.1:8090 ，密碼 demo-pass
// 資料放在臨時目錄（DEMO_DIR 可指定），不碰正式的 DATA_DIR。場景與 Action 仿照實際的 DMS 查詢場景：
//  - DMS 數據庫-SQL 查詢：14 個按表登記的校驗 Action 停在 v3，場景已發布 v6（新增入參與出參、期限變長）→ 可直接批量採用；
//  - DMS 數據庫-查詢表結構：2 個停在 v2，v5 把出參 createTableSql 改名為 createTable → 要先修改判定規則再採用；
//  - 另有 1 個還沒確認只讀的草稿、4 個沒有 Action 的場景；
//  - 取值（docs/design/fetch-actions.md）：ACT-0028「按補貨單號查狀態」、ACT-0029「按補貨單號查明細」掛在數據表客體上，
//    問「補貨單 RO2026121800012 到哪一步了？」會實時取值；校驗 Action 可以在 Action 列表勾選後「轉成取值」。
//  - 結構化入參（docs/api/structured-inputs.md）：場景 demo-catalog-read 上有 1 個通用、3 個專用取值 Action，掛在接口客體上，
//    問「示例目錄編碼 0042 現在叫什麼名稱？」會按 args = [["0042"]] 調用（scripts/mock-catalog.js）。
//  - 對象、陣列和長游標入參（docs/api/input-contracts.md）：同一個場景上的「示例目錄：分頁查詢」，資料全部是合成的。
// 模擬 RPA 在 scripts/mock-rpa.js（運行用 scripts/mock-dms.js 的極簡 SQL 引擎算結果，大約 DEMO_RUN_MS，預設 6 秒後結束），
// 演示資料在 scripts/rpa-demo-seed.js；兩者也用在取值測試 test/fetch-rpa.test.js。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { seedInventory } from '../src/seed/inventory.js';
import { ADMIN_PRINCIPAL } from '../src/api/auth.js';
import { DEMO_SCENES, mockRpaApp } from './mock-rpa.js';
import { seedRpaDemo } from './rpa-demo-seed.js';
import { catalogScene, seedCatalogDemo } from './mock-catalog.js';

const PORT = Number(process.env.PORT || 8090);
const RPA_PORT = Number(process.env.RPA_PORT || PORT + 1);
const DIR = process.env.DEMO_DIR || path.join(os.tmpdir(), 'knowledge-rpa-demo');
const PASSWORD = process.env.ADMIN_PASSWORD || 'demo-pass';
const RUN_MS = Number(process.env.DEMO_RUN_MS || 6000);
await fs.rm(DIR, { recursive: true, force: true });

const { app } = mockRpaApp([...DEMO_SCENES, catalogScene()], { token: 'demo-key', runMs: RUN_MS });
await new Promise(resolve => app.listen(RPA_PORT, '127.0.0.1', resolve));

const srv = await createServer({ dataDir: DIR, env: { ...process.env, ADMIN_PASSWORD: PASSWORD, RPA_DEMO_TOKEN: 'demo-key' }, schedulers: false, logger: { log() {}, warn() {}, error: console.error } });
await seedInventory(srv.ctx, ADMIN_PRINCIPAL);
const { pipe } = await seedRpaDemo(srv.ctx, { baseUrl: `http://127.0.0.1:${RPA_PORT}` });
await seedCatalogDemo(srv.ctx, ADMIN_PRINCIPAL, pipe);
await srv.listen(PORT, '127.0.0.1');
console.log(`動力層演示環境已啟動：http://127.0.0.1:${PORT}（密碼 ${PASSWORD}）\n  問答測試試試「補貨單 RO2026121800012 到哪一步了？」（RPA 約 ${Math.round(RUN_MS / 1000)} 秒）\n  或「示例目錄編碼 0042 現在叫什麼名稱？」（結構化入參）\n  RPA 管道 ${pipe} → 模擬 RPA http://127.0.0.1:${RPA_PORT}/agent-api/v1\n  資料目錄 ${DIR}（每次啟動重建）\n  按 Ctrl+C 結束`);
