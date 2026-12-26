// 用例頁的原版和新版風格（docs/design/usecase-style.md）：預設用哪一種、讀者選過以後怎麼記。頁面見 ui-usecase-style.test.js。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { defaultStyle, styleOf, NEW_SINCE } from '../web/assets/usecase-style.js';
import { splitClassicBody } from '../web/assets/usecase-classic.js';

const OLD = '2026-12-01T00:00:00.000Z';
const scenarios = [{ name: '一次請求', requests: [] }];

test('預設風格：新版上線前建立的用原版，之後的用新版；寫了場景的一律新版', () => {
  const at = createdAt => defaultStyle({ id: 'DOC-0001', createdAt, usecase: { scenarios: [] } });
  assert.equal(at(OLD), 'classic');
  assert.equal(at(NEW_SINCE), 'new');
  assert.equal(at(new Date(Date.parse(NEW_SINCE) - 1).toISOString()), 'classic');
  assert.equal(at('2027-01-01T08:00:00+08:00'), 'new');
  for (const none of [null, undefined, '', '不是時間']) assert.equal(at(none), 'classic', '沒有建立時間的是直接在 Git 裡寫的舊檔案');
  assert.equal(defaultStyle({ createdAt: OLD, usecase: { scenarios } }), 'new');
  assert.equal(defaultStyle({ createdAt: OLD, usecase: {} }), 'classic', '舊的服務返回裡沒有 scenarios');
});

test('讀者選過的先於預設，只管那一篇；帶走法的鏈接用新版打開', () => {
  const d = { id: 'DOC-0001', createdAt: OLD, usecase: { scenarios: [] } };
  assert.equal(styleOf(d), 'classic');
  assert.equal(styleOf(d, { chosen: { 'DOC-0001': 'new' } }), 'new');
  assert.equal(styleOf(d, { chosen: { 'DOC-0002': 'new' } }), 'classic');
  assert.equal(styleOf(d, { chosen: { 'DOC-0001': '別的' } }), 'classic', '不認識的值當作沒有選');
  assert.equal(styleOf({ ...d, usecase: { scenarios } }, { chosen: { 'DOC-0001': 'classic' } }), 'classic');
  assert.equal(styleOf(d, { chosen: { 'DOC-0001': 'classic' }, way: 's1' }), 'new');
});

test('原版的正文：主路徑和分支換成結構化顯示，其他章節和順序不變，代碼塊裡的標題不算', () => {
  const view = { sections: { main: { heading: '主路徑' }, branches: { heading: '分支' } } };
  const body = '## 概述\n一句話。\n\n```\n## 主路徑\n```\n\n## 主路徑\n1. 一步\n\n## 分支\n### 3a 不通過\n1. 一步\n\n## 場景\n### 一次請求\n- 內容\n\n## 規則與約束\n- 一條\n';
  const { before, after: rest } = splitClassicBody(body, view);
  assert.equal(before, '## 概述\n一句話。\n\n```\n## 主路徑\n```\n');
  assert.equal(rest, '## 場景\n### 一次請求\n- 內容\n\n## 規則與約束\n- 一條\n');
});

test('選的風格按登入身份保存：逐篇合併，null 改回預設，不認識的編號和值不收', async () => {
  const s = await startServer();
  after(() => s.close());
  const put = async (who, usecaseStyle) => { const r = await who('PUT', '/admin/api/prefs', { usecaseStyle }); return r.status === 200 ? r.body.data.usecaseStyle : r.status; };
  assert.deepEqual(await put(s.admin, { 'DOC-0001': 'new' }), { 'DOC-0001': 'new' });
  assert.deepEqual(await put(s.admin, { 'DOC-0002': 'classic' }), { 'DOC-0001': 'new', 'DOC-0002': 'classic' });
  assert.deepEqual(await put(s.admin, { 'DOC-0001': null }), { 'DOC-0002': 'classic' });
  for (const bad of [{ 'DOC-0003': 'old' }, { 'DOC-0003': true }, { __proto__x: 'new' }, { '../x': 'new' }, ['new'], 'new', null]) assert.equal(await put(s.admin, bad), 400, JSON.stringify(bad));
  assert.equal((await s.admin('PUT', '/admin/api/prefs', { singleKeys: false })).body.data.usecaseStyle['DOC-0002'], 'classic', '改別的偏好時保留');
  assert.deepEqual((await s.admin('GET', '/admin/api/prefs')).body.data.prefs.usecaseStyle, { 'DOC-0002': 'classic' });
  // 太多時丟掉最早選的，不讓檔案一直變大
  const many = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`DOC-${1000 + i}`, 'new']));
  const kept = await put(s.admin, many);
  assert.equal(Object.keys(kept).length, 1000);
  assert.equal(kept['DOC-0002'], undefined);
});
