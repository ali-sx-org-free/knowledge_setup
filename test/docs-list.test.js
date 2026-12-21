// 文檔庫列表：自然排序與正序/倒序、按關聯主體等分組、審閱隊列（web/assets/docs-list-core.js，前後端共用），
// 以及 GET /docs 的 sort 參數和待審文檔的提交人與時間。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { naturalCompare, parseSort, sortDocs, groupDocs, statusGroupOf, queuePosition, waitingDays, clip, uniqueIds } from '../web/assets/docs-list-core.js';

const ids = list => list.map(d => d.id);
const doc = (id, more = {}) => ({ id, title: id, status: '已發布', revision: null, owner: '', updatedAt: '2026-01-01T00:00:00Z', subjects: [], tags: [], ...more });

test('自然排序：數字按大小、字母和數字開頭的在漢字前面、漢字按語言（簡體拼音、繁體筆畫）', () => {
  const titles = ['UC-10 部分發貨', 'UC-2 退貨', 'uc-1 下單', '庫存', '10 號倉', '2 號倉'];
  assert.deepEqual([...titles].sort((a, b) => naturalCompare(a, b, 'zh-TW')), ['2 號倉', '10 號倉', 'uc-1 下單', 'UC-2 退貨', 'UC-10 部分發貨', '庫存']);
  const han = ['採購', '安全', '入庫', '倉庫'];
  assert.deepEqual([...han].sort((a, b) => naturalCompare(a, b, 'zh-CN')), ['安全', '採購', '倉庫', '入庫'], '簡體中文按拼音');
  assert.deepEqual([...han].sort((a, b) => naturalCompare(a, b, 'zh-TW')), ['入庫', '安全', '倉庫', '採購'], '繁體中文按筆畫');
});

test('sortDocs：預設順序、前綴 - 反轉、空值不跟著反轉、同值按編號、不認識的鍵不排序', () => {
  assert.deepEqual(parseSort('-title'), { key: 'title', reverse: true });
  assert.equal(parseSort('bogus'), null);
  const items = [
    doc('DOC-0010', { title: 'UC-10 部分發貨', owner: '王五', updatedAt: '2026-03-01T00:00:00Z' }),
    doc('DOC-0002', { title: 'UC-2 退貨', updatedAt: '2026-05-01T00:00:00Z', status: '待審', submitted: { at: '2026-05-01T00:00:00Z' } }),
    doc('DOC-0003', { title: 'UC-1 下單', owner: '李四', updatedAt: '2026-04-01T00:00:00Z', revision: '修訂待審', submitted: { at: '2026-04-20T00:00:00Z' } }),
    doc('DOC-0001', { title: 'UC-1 下單', updatedAt: '2026-02-01T00:00:00Z', status: '草稿' })
  ];
  assert.deepEqual(ids(sortDocs(items, 'title', { locale: 'zh-TW' })), ['DOC-0001', 'DOC-0003', 'DOC-0002', 'DOC-0010'], 'UC-2 在 UC-10 前面；同名按編號');
  assert.deepEqual(ids(sortDocs(items, '-title', { locale: 'zh-TW' })), ['DOC-0010', 'DOC-0002', 'DOC-0001', 'DOC-0003']);
  assert.deepEqual(ids(sortDocs(items, 'updated')), ['DOC-0002', 'DOC-0003', 'DOC-0010', 'DOC-0001'], '最新在前');
  assert.deepEqual(ids(sortDocs(items, '-updated')), ['DOC-0001', 'DOC-0010', 'DOC-0003', 'DOC-0002']);
  assert.deepEqual(ids(sortDocs(items, 'status')), ['DOC-0002', 'DOC-0003', 'DOC-0001', 'DOC-0010'], '待審、修訂待審在前，其次草稿');
  assert.deepEqual(ids(sortDocs(items, 'submitted')), ['DOC-0003', 'DOC-0002', 'DOC-0001', 'DOC-0010'], '等得最久的在前，沒有待審的在最後');
  assert.deepEqual(ids(sortDocs(items, '-submitted')).slice(0, 2), ['DOC-0002', 'DOC-0003']);
  assert.deepEqual(ids(sortDocs(items, '-submitted')).slice(2), ['DOC-0001', 'DOC-0010'], '倒序時沒有待審的仍在最後');
  assert.deepEqual(ids(sortDocs(items, '-owner', { locale: 'zh-CN' })).slice(0, 2), ['DOC-0010', 'DOC-0003'], '王五（wang）在李四（li）前面');
  assert.deepEqual(ids(sortDocs(items, '-owner')).slice(2), ['DOC-0001', 'DOC-0002'], '沒有負責人的在最後');
  assert.deepEqual(ids(sortDocs(items, 'bogus')), ids(items));
  assert.deepEqual(ids(items), ['DOC-0010', 'DOC-0002', 'DOC-0003', 'DOC-0001'], '不改傳入的數組');
});

test('groupDocs：按關聯主體分組時一篇文檔在每個主體下都出現，沒有主體的一組在最後；狀態按待審在前', () => {
  const items = [
    doc('DOC-1', { subjects: ['S-B', 'S-A'], tags: ['x'] }),
    doc('DOC-2', { subjects: ['S-A'], status: '待審' }),
    doc('DOC-3', { subjects: [], revision: '修訂待審' }),
    doc('DOC-4', { subjects: ['S-B', 'S-C'], status: '草稿' }),
    doc('DOC-5', { subjects: ['S-A', 'S-A'], revision: '修訂中' })
  ];
  const bySubject = groupDocs(items, 'subject');
  assert.deepEqual(bySubject.map(g => [g.key, ids(g.items)]), [
    ['S-A', ['DOC-1', 'DOC-2', 'DOC-5']],
    ['S-B', ['DOC-1', 'DOC-4']],
    ['S-C', ['DOC-4']],
    ['', ['DOC-3']]
  ], '篇數多的在前；同一主體重複只算一次；組內保持傳入的順序');
  // 同篇數按組名（label）排序
  const named = groupDocs(items.slice(3, 4), 'subject', { label: k => ({ 'S-B': '倉庫', 'S-C': '庫存' }[k]), locale: 'zh-CN' });
  assert.deepEqual(named.map(g => g.key), ['S-B', 'S-C']);
  assert.deepEqual(groupDocs(items, 'status').map(g => [g.key, ids(g.items)]), [
    ['待審', ['DOC-2', 'DOC-3']], ['草稿', ['DOC-4']], ['修訂中', ['DOC-5']], ['已發布', ['DOC-1']]
  ]);
  assert.equal(statusGroupOf(items[2]), '待審');
  assert.deepEqual(groupDocs(items, 'tag').map(g => g.key), ['x', '']);
  assert.deepEqual(groupDocs(items, 'none'), [{ key: null, items }]);
  // 分組後的列表順序去重，作為審閱隊列
  assert.deepEqual(uniqueIds(bySubject.flatMap(g => ids(g.items))), ['DOC-1', 'DOC-2', 'DOC-5', 'DOC-4', 'DOC-3']);
});

test('審閱隊列與小工具：上一篇、下一篇跳過已處理的；等待天數；前 n 個和其餘', () => {
  const q = ['A', 'B', 'C', 'D'];
  assert.deepEqual(queuePosition(q, 'B'), { index: 1, total: 4, prev: 'A', next: 'C' });
  assert.deepEqual(queuePosition(q, 'B', { skip: ['C', 'A'] }), { index: 1, total: 4, prev: null, next: 'D' });
  assert.deepEqual(queuePosition(q, 'D'), { index: 3, total: 4, prev: 'C', next: null });
  assert.equal(queuePosition(q, 'X'), null);
  assert.equal(queuePosition(null, 'A'), null);
  const now = Date.parse('2026-06-10T12:00:00Z');
  assert.equal(waitingDays({ at: '2026-06-03T13:00:00Z' }, now), 6);
  assert.equal(waitingDays({ at: '2026-06-10T11:00:00Z' }, now), 0);
  assert.equal(waitingDays(null, now), null);
  assert.deepEqual(clip(['a', 'b', 'c'], 2), { shown: ['a', 'b'], rest: ['c'] });
  assert.deepEqual(clip(undefined, 2), { shown: [], rest: [] });
});

const BODY = `## 概述

發貨流程的說明，見 [[S-INV-0012]]。

## 詳細說明

按 SKU + 倉庫計算。
`;
const pause = ms => new Promise(r => setTimeout(r, ms));

test('GET /docs：sort 正序/倒序按自然順序，submitted 按等待時間；只有能讀草稿的身份看到提交人；不認識的 sort 返回 400', async t => {
  const s = await startServer();
  t.after(() => s.close());
  assert.equal((await s.admin('POST', '/admin/api/seed')).status, 201);
  const agent = await s.keyFor('agent', 'contributor');
  const human = await s.keyFor('human', 'contributor');
  const reader = await s.keyFor('agent', 'consumer');

  const made = {};
  for (const title of ['UC-10 部分發貨', 'UC-2 退貨', 'UC-1 下單']) {
    const r = await agent('POST', '/api/v1/docs', { template: 'TPL-0001', title, folder: '庫存', summary: `${title}的說明。`, body: BODY, fields: { topic: ['S-INV-0012'] } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    made[title] = r.body.data.id;
  }
  for (const title of ['UC-2 退貨', 'UC-10 部分發貨']) {
    const r = await agent('POST', `/api/v1/docs/${made[title]}/submit`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await pause(5);
  }
  const ours = new Set(Object.values(made));
  const listed = async (who, query) => {
    const r = await who('GET', `/api/v1/docs?drafts=1&limit=500${query}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.data;
  };
  const titlesOf = list => list.filter(d => ours.has(d.id)).map(d => d.title);

  assert.deepEqual(titlesOf(await listed(human, '&sort=title')), ['UC-1 下單', 'UC-2 退貨', 'UC-10 部分發貨']);
  assert.deepEqual(titlesOf(await listed(human, '&sort=-title')), ['UC-10 部分發貨', 'UC-2 退貨', 'UC-1 下單']);
  const byId = await listed(human, '&sort=-id');
  assert.deepEqual(byId.map(d => d.id), [...byId.map(d => d.id)].sort().reverse());

  const queue = await listed(human, '&sort=submitted');
  assert.deepEqual(queue.slice(0, 2).map(d => d.id), [made['UC-2 退貨'], made['UC-10 部分發貨']], '等得最久的待審在最前面');
  assert.ok(queue.slice(2).every(d => !d.submitted), '沒有待審的排在後面');
  assert.ok(queue[0].submitted.at && queue[0].submitted.by, JSON.stringify(queue[0].submitted));
  assert.deepEqual((await listed(human, '&sort=-submitted')).slice(0, 2).map(d => d.id), [made['UC-10 部分發貨'], made['UC-2 退貨']]);

  const updated = await listed(human, '');
  const times = updated.map(d => Date.parse(d.updatedAt || 0));
  assert.deepEqual(times, [...times].sort((a, b) => b - a), '預設按更新時間，最新在前');

  const pub = await reader('GET', '/api/v1/docs?sort=title&limit=500');
  assert.equal(pub.status, 200);
  assert.ok(pub.body.data.length > 0 && pub.body.data.every(d => !('submitted' in d)), '讀者看不到提交人');

  const bad = await human('GET', '/api/v1/docs?sort=bogus');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'invalid_input');
  assert.match(bad.body.error.message, /submitted/);
});
