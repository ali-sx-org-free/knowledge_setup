// 交互圖表測試共用：需求的虛構樣例（docs/samples/chart-visits.csv）和配置。
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

export const SAMPLE = readFileSync(new URL('../docs/samples/chart-visits.csv', import.meta.url));
export const chartConfig = (attachment, over = {}) => ({
  schemaVersion: 1,
  kind: 'daily-drilldown',
  title: '展館互動記錄',
  source: { attachment },
  month: '2032-04',
  dateColumn: 'day',
  dimensions: [
    { column: 'venue', label: '展館' },
    { column: 'zone', label: '展區' },
    { column: 'mode', label: '互動方式', values: [{ code: '01', label: '觸屏' }, { code: '02', label: '按鍵' }, { code: '03', label: '掃碼' }] }
  ],
  measure: { column: 'n', aggregate: 'sum', unit: '行' },
  defaultSelection: { day: '2032-04-01', path: ['甲馆', '一区'] },
  ...over
});
export const fence = c => `\`\`\`kb-chart\n${typeof c === 'string' ? c : JSON.stringify(c, null, 2)}\n\`\`\``;
export const docBody = (...charts) => `## 概述\n\n圖表前的正文。\n\n${charts.map(fence).join('\n\n')}\n\n## 詳細說明\n\n圖表後的正文。\n`;

/** 樣例第二版：把 4 月 1 日甲館一區的觸屏從 5 改成 105。 */
export const SAMPLE_V2 = Buffer.from(SAMPLE.toString('utf8').replace('甲馆,一区,01,5', '甲馆,一区,01,105'));

/** 以某個身份調用：call 送 JSON，send 上傳原始位元組，get 下載。 */
export async function as(s, role, name = role) {
  const r = await s.admin('POST', '/admin/api/keys', { name, kind: 'human', role });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const headers = { authorization: `Bearer ${r.body.data.secret}` };
  const raw = async (method, p, body) => {
    const res = await fetch(s.base + p, { method, headers: { ...headers, ...(body ? { 'content-type': 'text/csv' } : {}) }, body });
    const buf = Buffer.from(await res.arrayBuffer());
    let json = null;
    try { json = JSON.parse(buf.toString()); } catch { /* 下載的檔案不是 JSON */ }
    return { status: res.status, body: json, buf };
  };
  return { call: (method, p, b) => s.call(method, p, b, headers), send: (p, b) => raw('POST', p, b), get: p => raw('GET', p) };
}

const must = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body).slice(0, 800)); return r.body.data; };

/** 建一篇草稿並在裡面上傳 CSV；body(附件編號) 給出正文。返回 { id, file }。 */
export async function draftWithChart(who, { title = '展館互動說明', csv = SAMPLE, name = '展館互動.csv', body = f => docBody(chartConfig(f)) } = {}) {
  const doc = must(await who.call('POST', '/api/v1/docs', { template: 'TPL-0001', title, folder: '庫存', summary: '展館每天的互動次數。', body: docBody(), fields: { topic: ['S-INV-0012'] } }), 201);
  const file = must(await who.send(`/api/v1/files?name=${encodeURIComponent(name)}&docId=${doc.id}`, csv), 201).id;
  await saveBody(who, doc.id, body(file));
  return { id: doc.id, file };
}
export async function saveBody(who, id, body) {
  const cur = must(await who.call('GET', `/api/v1/docs/${id}`));
  const etag = cur.side === 'draft' ? cur.etag : cur.draft ? must(await who.call('GET', `/api/v1/docs/${id}?draft=1`)).etag : cur.publishedEtag || cur.etag;
  return must(await who.call('PUT', `/api/v1/docs/${id}/draft`, { etag, body }));
}
export const publish = async (who, id, extra = {}) => must(await who.call('POST', `/api/v1/docs/${id}/publish`, extra));
