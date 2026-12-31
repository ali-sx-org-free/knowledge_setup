# 經 API 寫入交互圖表

狀態：已實作（v0.26.0；數值的顯示方式在 v0.27.1 改過）。設計見 [知識庫文檔的交互圖表](../design/interactive-charts.md)。本文中的金鑰、編號和內容都是虛構示例，CSV 用 [docs/samples/chart-visits.csv](../samples/chart-visits.csv)。

## 1. 結論

- 圖表是正文裡的一段 `kb-chart` 圍欄，**沒有專用端點**：上傳 CSV → 把附件編號寫進配置 → 保存草稿 → 體檢 → 發布，都是現有的文檔和附件端點。
- 和編輯器的「插入交互圖表」用同一份配置、同一套校驗和同一個渲染組件。
- 先用 `POST /docs/lint` 檢查。它連 CSV 一起查，問題的規則是 `D15`，寫明行號或列名。
- 發布時記下附件的版本（`change.files`），圖表以後都讀那一版。附件出了新版本，要發布文檔的新修訂才會更新。

## 2. 配置

欄位說明見 [設計 §3](../design/interactive-charts.md#3-寫法)。最少要寫：

````markdown
```kb-chart
{
  "schemaVersion": 1,
  "kind": "daily-drilldown",
  "source": { "attachment": "FILE-0003" },
  "month": "2032-04",
  "dateColumn": "day",
  "dimensions": [{ "column": "venue" }, { "column": "zone" }, { "column": "mode" }],
  "measure": { "column": "n" }
}
```
````

寫的時候注意：

- `column` 照抄 CSV 的列名；`code`、`defaultSelection.path` 照抄儲存格的原文，都是字串（`"01"`，不是 `1`）。
- 日期列寫 `2032-04-01` 或 `2032/4/1`；數量是非負整數，不帶千分位。
- CSV 裡沒有的日期顯示「無數據」。不要為了好看補 0 行；確定某段時間沒有記錄就是 0 時，寫 `"coverage": { "from": "2032-04-01", "to": "2032-04-10" }`。
- 數量是金額時，列名寫明單位（例如 `金額_元`），或寫 `"unit": "元"`：頁面上的合計自動換成元、萬元、億元。兩邊寫了不同的單位時，照 `unit` 顯示，不換算。
- 圍欄頂格寫。不認識的欄位會被拒絕。

## 3. 完整示例

Node 20 以上，存成 `chart.mjs`，在 `docs/samples` 目錄執行 `BASE=http://localhost:8080 KEY=kk_… node chart.mjs`。金鑰是貢獻者以上；最後一步發布按模板的規則判斷（智能體要有 `docs:publish`，見 [doc-publish.md](doc-publish.md)）。

```js
import { readFile } from 'node:fs/promises';

const { BASE, KEY } = process.env;
async function api(method, path, body, type = 'application/json') {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${KEY}`, 'content-type': type },
    body: body === undefined || type === 'text/csv' ? body : JSON.stringify(body)
  });
  const out = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(out.error)}`);
  return out.data;
}

// 1. 建草稿，在它裡面上傳 CSV（docId：隨這篇文檔發布）
const doc = await api('POST', '/docs', {
  template: 'TPL-0001', title: '展館互動記錄說明', folder: '通用', summary: '展館每天的互動次數和方式。',
  objects: ['O-0001'], body: '## 概述\n\n待補。\n'
});
const csv = await api('POST', `/files?name=${encodeURIComponent('展館互動.csv')}&docId=${doc.id}`, await readFile('chart-visits.csv'), 'text/csv');

// 2. 圖表的配置：附件編號用剛才返回的
const chart = {
  schemaVersion: 1,
  kind: 'daily-drilldown',
  title: '展館互動記錄',
  source: { attachment: csv.id },
  month: '2032-04',
  dateColumn: 'day',
  dimensions: [
    { column: 'venue', label: '展館' },
    { column: 'zone', label: '展區' },
    { column: 'mode', label: '互動方式', values: [{ code: '01', label: '觸屏' }, { code: '02', label: '按鍵' }, { code: '03', label: '掃碼' }] }
  ],
  measure: { column: 'n', aggregate: 'sum', unit: '行' },
  defaultSelection: { day: '2032-04-01', path: ['甲馆', '一区'] }
};
const body = `## 概述\n\n展館每天的互動次數，按展館、展區和互動方式統計。\n\n\`\`\`kb-chart\n${JSON.stringify(chart, null, 2)}\n\`\`\`\n\n## 詳細說明\n\n數量是當天的互動行數。\n`;

// 3. 先體檢，再保存草稿
const problems = await api('POST', '/docs/lint', { id: doc.id, title: doc.title, summary: doc.summary, body, phase: 'publish' });
const errors = problems.filter(p => p.rule === 'D15' && p.level === 'error');
if (errors.length) throw new Error(errors.map(p => p.message).join('\n'));
const draft = await api('GET', `/docs/${doc.id}?draft=1`);
await api('PUT', `/docs/${doc.id}/draft`, { etag: draft.etag, body });

// 4. 發布：附件 v1 一起發布，圖表綁定 v1
const pub = await api('POST', `/docs/${doc.id}/publish`, { note: '第一版' });
console.log(`${BASE}/#doc/${doc.id}`, `v${pub.version}`, pub.attachments.map(a => `${a.id} v${a.to}`).join(', '));
```

更新數據：上傳附件的新版本（`POST /files/{id}/versions?base=<etag>&docId=<文檔>`），正文不用改；保存一次草稿，再發布，圖表就換到新版本。

## 4. 讀

| 要什麼 | 怎麼讀 |
| --- | --- |
| 圖表的配置 | `GET /docs/{id}` 的 `body` |
| 這一版圖表用的附件版本 | `GET /docs/{id}` 的 `files[].atVersion`（舊版本加 `?version=N`） |
| 圖表當時的數據 | `GET /files/{id}/rows?version=<atVersion>` 或 `/files/{id}/download?version=<atVersion>` |
| 給檢索用的一行文字 | `GET /docs/{id}/sections`、`GET /doc-sections`：圖表換成標題、月份和分類名稱 |
| 靜態的數值表 | `GET /docs/export?format=zip`：按默認選擇換成表格，放入那一版的 CSV |

圖表自己不返回算好的數字。智能體要回答「4 月 1 日甲館多少」時，讀那一版的 CSV 按配置加總，不要從 `sections` 的文字猜。

## 5. 錯誤

體檢和發布（422 `lint_failed` 的 `problems`）用同一種格式：

```json
{ "rule": "D15", "level": "error", "line": 5, "section": "概述", "fileId": "FILE-0003",
  "message": "第 5 行的圖表讀附件 FILE-0003《展館互動.csv》：第 4 行的「n」是「3.5」：只能是非負整數，不帶千分位、小數和正負號" }
```

`line` 是圍欄在正文裡的行號；CSV 的行號在 `message` 裡。

| 說明裡寫 | 怎麼改 |
| --- | --- |
| 不是合法的 JSON、不認識的欄位、不支持的配置版本或類型 | 對照 [設計 §3](../design/interactive-charts.md#3-寫法) |
| source.attachment 要寫附件編號 | 占位符沒換掉，寫成 `FILE-…` |
| CSV 沒有列「…」；現有的列：… | 照抄列名，注意大小寫和全形 |
| 第 N 行的日期、數量不合法 | 改 CSV，上傳新版本 |
| 圖表的圍欄要頂格寫 | 移出列表、引用段落，去掉縮排 |
| 引用了不存在的 ID（D6） | 附件編號寫錯，或附件已被刪除 |

本月沒有記錄、默認分類不在數據裡是 `warning`，有原碼沒寫名稱是 `info`，都不擋發布。
