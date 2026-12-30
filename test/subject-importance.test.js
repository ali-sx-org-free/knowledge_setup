// 主體的重要性等級（docs/api/subject-importance.md）：A–D 依次降低，Other 是其他領域；沒有評過的不存、不顯示。
// 智能體用 POST /subjects/batch 的 items 逐個評級，一次提交，可撤銷。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer, makeStore, ADMIN } from './helpers.js';

let t;
let agent;
let consumer;
const ids = {};
const BATCH = '/api/v1/subjects/batch';
before(async () => {
  t = await startServer();
  agent = await t.keyFor('agent', 'contributor');
  consumer = await t.keyFor('agent', 'consumer', 'reader');
  for (const k of ['甲', '乙', '丙', '丁', '戊', '己']) {
    const r = await agent('POST', '/api/v1/subjects', { name: `評級${k}`, type: '系統', domain: 'INV', definition: k });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids[k] = r.body.data.id;
  }
  const alias = await agent('POST', '/api/v1/subjects', { name: '評級別名', type: '別名', domain: 'INV', aliasOf: [ids.甲] });
  ids.別名 = alias.body.data.id;
});
after(() => t.close());

const card = async id => (await consumer('GET', `/api/v1/subjects/${id}`)).body.data.subject;
const list = async query => {
  const r = await consumer('GET', `/api/v1/subjects?${new URLSearchParams(query)}`);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  return r.body.data;
};
const names = rows => rows.map(r => r.name.replace('評級', '')).join('');
const yaml = async id => {
  const files = await fs.readdir(t.dataDir, { recursive: true });
  return fs.readFile(path.join(t.dataDir, files.find(f => f.endsWith(path.join('subjects', `${id}.yaml`)))), 'utf8');
};
const importances = async () => Object.fromEntries((await list({ view: 'all' })).filter(r => r.importance).map(r => [r.name.replace('評級', ''), r.importance]));

test('沒有評過的主體：接口返回 null，檔案裡不寫這個欄位', async () => {
  assert.equal((await card(ids.甲)).importance, null);
  assert.ok((await list({ view: 'all' })).every(r => r.importance === null));
  assert.doesNotMatch(await yaml(ids.甲), /importance/);
  const alias = (await list({ type: '別名' })).find(r => r.id === ids.別名);
  assert.ok(!('importance' in alias), '別名沒有重要性');
});

test('智能體逐個評級：dryRun 不寫入，一次提交，提交說明按等級計數，整批撤銷', async () => {
  const items = [
    { id: ids.甲, importance: 'A' }, { id: ids.乙, importance: 'b' }, { id: ids.丙, importance: 'D' },
    { id: ids.丁, importance: 'other' }, { id: ids.別名, importance: 'A' }, { id: 'S-INV-9999', importance: 'A' }
  ];
  const plan = await agent('POST', BATCH, { items, dryRun: true });
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  assert.deepEqual(plan.body.data.updated.map(u => [u.id, u.changes.importance.from, u.changes.importance.to]), [[ids.甲, null, 'A'], [ids.乙, null, 'B'], [ids.丙, null, 'D'], [ids.丁, null, 'Other']], '不分大小寫，存成規範寫法');
  assert.deepEqual(plan.body.data.skipped.map(s => s.id), [ids.別名, 'S-INV-9999']);
  assert.deepEqual(await importances(), {}, 'dryRun 不寫入');

  const done = await agent('POST', BATCH, { items });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.data.message, '[批量] 重要性 A 1、B 1、D 1、Other 1（4 個主體）');
  assert.ok(done.body.commit && done.body.undoable);
  assert.deepEqual(await importances(), { 甲: 'A', 乙: 'B', 丙: 'D', 丁: 'Other' });
  assert.match(await yaml(ids.丁), /^importance: Other$/m);
  const history = (await consumer('GET', `/api/v1/subjects/${ids.甲}/history`)).body.data;
  assert.match(history[0].subject, /重要性 A 1/, '主體的版本歷史看得到評級');

  // 批量之後又改過一個：撤銷時跳過它，其餘變回沒有評級
  assert.equal((await agent('PATCH', `/api/v1/subjects/${ids.乙}`, { importance: 'C' })).status, 200);
  const undo = await agent('POST', `${BATCH}/undo`, { commit: done.body.commit });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.deepEqual(undo.body.data.skipped.map(s => s.id), [ids.乙]);
  assert.deepEqual(await importances(), { 乙: 'C' });
  assert.doesNotMatch(await yaml(ids.甲), /importance/, '撤銷後檔案裡也沒有這個欄位');
});

test('寫錯時整批拒絕：不認識的等級、漏寫等級、重複、和其他欄位混用、沒有權限', async () => {
  const before = await importances();
  const fails = [
    { items: [{ id: ids.甲, importance: 'A' }, { id: ids.丙, importance: 'E' }] },
    { items: [{ id: ids.甲, importance: 'A' }, { id: ids.丙 }] },
    { items: [{ id: ids.甲, importance: 'A' }, { id: ids.甲, importance: 'B' }] },
    { items: [{ id: ids.甲, importance: 'A' }], addTags: ['核心'] },
    { items: [{ id: ids.甲, importance: 'A' }], ids: [ids.乙] },
    { items: [] }, { items: null }, { items: [null] },
    { items: Array.from({ length: 501 }, (_, i) => ({ id: `S-INV-${i}`, importance: 'A' })) },
    { ids: [ids.甲], set: { importance: '1' } }
  ];
  for (const body of fails) {
    const r = await agent('POST', BATCH, body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 120));
    assert.equal(r.body.error.code, 'invalid_input');
  }
  assert.equal((await consumer('POST', BATCH, { items: [{ id: ids.甲, importance: 'A' }] })).status, 403);
  assert.equal((await agent('PATCH', `/api/v1/subjects/${ids.甲}`, { importance: 'E' })).status, 400);
  assert.equal((await agent('PATCH', `/api/v1/subjects/${ids.別名}`, { importance: 'A' })).status, 400, '別名不設重要性');
  assert.equal((await agent('POST', '/api/v1/subjects', { name: '帶等級的別名', type: '別名', domain: 'INV', aliasOf: [ids.甲], importance: 'A' })).status, 400);
  assert.deepEqual(await importances(), before);
});

test('篩選、計數和排序：Other 和沒評級的不和 A–D 比較，升序降序都排在後面', async () => {
  const items = [['甲', 'B'], ['乙', 'A'], ['丙', null], ['丁', 'Other'], ['戊', 'D']].map(([k, importance]) => ({ id: ids[k], importance }));
  assert.equal((await agent('POST', BATCH, { items })).status, 200);
  assert.equal(names(await list({ view: 'all', sort: '-importance' })), '乙甲戊丁丙己', '倒序：最重要的在前');
  assert.equal(names(await list({ view: 'all', sort: 'importance' })), '戊甲乙丁丙己');
  assert.equal(names(await list({ view: 'all', importance: 'a,B', sort: 'id' })), '甲乙');
  assert.equal(names(await list({ view: 'all', importance: '!Other,!none', sort: 'id' })), '甲乙戊');
  assert.equal(names(await list({ importance: 'none', sort: 'id' })), '丙己', '不帶 view 時，別名也不算「沒評級」');
  assert.equal((await consumer('GET', '/api/v1/subjects?importance=E')).status, 400);
  const f = async q => (await consumer('GET', `/api/v1/subjects/facets?${new URLSearchParams(q)}`)).body.data;
  assert.deepEqual((await f({ view: 'all' })).groups.importance, { A: 1, B: 1, D: 1, Other: 1, none: 2 });
  assert.deepEqual((await f({ view: 'all', importance: 'A' })).groups.importance, { A: 1, B: 1, D: 1, Other: 1, none: 2 }, '已選的等級不影響本組計數');
});

test('改成同一個等級、清除、和其他欄位一起改', async () => {
  const same = await agent('POST', BATCH, { query: { view: 'all', importance: 'none' }, set: { importance: 'C', errorCost: 4 } });
  assert.equal(same.body.data.message, '[批量] 重要性 → C，出錯代價 → 4（2 個主體）');
  assert.equal((await card(ids.己)).importance, 'C');
  const clear = await agent('POST', BATCH, { ids: [ids.丙, ids.己], set: { importance: null } });
  assert.equal(clear.body.data.updated.length, 2);
  assert.equal((await card(ids.己)).importance, null);
  const again = await agent('POST', BATCH, { ids: [ids.丙], set: { importance: null }, dryRun: true });
  assert.equal(again.body.data.updated.length, 0);
  assert.equal((await agent('PATCH', `/api/v1/subjects/${ids.戊}`, { importance: '' })).body.data.importance, null);
});

test('只改重要性不影響有效性層級、出錯代價；導入和導出帶上等級', async () => {
  const rows = [
    { name: '導入有等級', type: '系統', domain: 'WMS', importance: 'a', aliases: '導入等級別名' },
    { name: '導入沒有等級', type: '系統', domain: 'WMS', importance: '' },
    { name: '導入錯誤等級', type: '系統', domain: 'WMS', importance: '高' }
  ];
  const dry = await agent('POST', '/api/v1/subjects/import', { rows, dryRun: true });
  assert.deepEqual(dry.body.data.rows.map(r => r.status), ['create', 'create', 'error']);
  assert.match(dry.body.data.rows[2].reason, /A \/ B \/ C \/ D \/ Other/);
  const done = await agent('POST', '/api/v1/subjects/import', { rows: rows.slice(0, 2) });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  const [a, b] = done.body.data.created;
  const before = await card(a.id);
  assert.equal(before.importance, 'A');
  assert.equal((await card(b.id)).importance, null);
  await agent('PATCH', `/api/v1/subjects/${a.id}`, { importance: 'D' });
  const { updatedAt, importance, ...rest } = await card(a.id);
  assert.equal(importance, 'D');
  assert.deepEqual(rest, (({ updatedAt: _, importance: __, ...x }) => x)(before));

  const csv = (await consumer('GET', '/api/v1/subjects/export?view=all&domain=WMS&sort=id&columns=name,importance')).body;
  assert.deepEqual(csv.replace(/^\uFEFF/, '').trim().split('\r\n'), ['名稱,重要性', '導入有等級,D', '導入沒有等級,']);
  const all = (await consumer('GET', '/api/v1/subjects/export?view=all&domain=WMS')).body.split('\r\n')[0];
  assert.ok(all.endsWith(',重要性'), '預設導出的新欄放在最後，按位置讀的不受影響');
});

test('直接在 Git 裡寫錯的等級當作沒有評級', async () => {
  const { store } = await makeStore();
  const { result: s } = await store.tx(ADMIN, '準備', tx => store.createSubject(tx, { name: '手改', type: '系統', domain: 'INV', definition: '樣本', importance: 'A' }, ADMIN));
  const file = path.join(store.root, 'subjects', `${s.id}.yaml`);
  const text = await fs.readFile(file, 'utf8');
  for (const [raw, want] of [['b', 'B'], ['最高', null], ['Other', 'Other']]) {
    await fs.writeFile(file, text.replace('importance: A', `importance: ${raw}`));
    await store.load();
    assert.equal(store.card(s.id).subject.importance, want);
  }
});

test('Schema、OpenAPI 和教程說明重要性，三種語言都有', async () => {
  const schema = (await t.call('GET', '/api/v1/schema')).body.data;
  assert.deepEqual(Object.keys(schema.importance), ['A', 'B', 'C', 'D', 'Other']);
  const oa = (await t.call('GET', '/api/v1/openapi.json')).body;
  assert.ok(oa.paths['/subjects'].get.parameters.some(p => p.name === 'importance'));
  assert.ok(JSON.stringify(oa.paths['/subjects/batch'].post).includes('importance'));
  for (const [lang, title] of [['zh-TW', '評重要性'], ['zh-CN', '评重要性'], ['en', 'Rating importance']]) {
    const prompt = (await t.call('GET', `/api/v1/prompt?lang=${lang}`)).body;
    assert.ok(prompt.includes(title), lang);
    assert.ok(prompt.includes('"importance": "Other"'), lang);
  }
});
