// 父子用例聯審（docs/design/usecase-review.md）：配置解析與計數、調用定位、父子步驟與編號；
// 歷史版本的結構化路徑（V1/V2，草稿和已發布）；反向入口的權限過濾與配置移除；體檢 D14；父頁展開規則不變。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { buildReviewFixture, reviewConfig } from './uc-review-fixture.js';
import { parseUsecase } from '../src/services/usecase.js';
import { findReviewBlocks, parseReviewConfig, reviewStats, locateCall, callCandidates, parentRows, childRows, executorOf } from '../web/assets/uc-review-core.js';

const IDS = { C1: 'DOC-0201', C2: 'DOC-0202', C3: 'DOC-0203', P1: 'DOC-0101', P2: 'DOC-0102', P3: 'DOC-0103', P4: 'DOC-0104' };
const fence = obj => `\`\`\`uc-review\n${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n\`\`\``;

test('配置：解析、校驗、計數（7 個用例、5 處調用）', () => {
  const md = `## 甲\n\n${fence(reviewConfig(IDS))}\n\n\`\`\`json\n{"uc-review":1}\n\`\`\`\n\n~~~uc-review\n{}\n~~~\n`;
  const blocks = findReviewBlocks(md);
  assert.deepEqual(blocks.map(b => b.line), [3, 11], '只認 uc-review 圍欄，記開頭的行號');
  const r = parseReviewConfig(blocks[0].text);
  assert.equal(r.ok, true);
  assert.deepEqual(reviewStats(r.config), { usecases: 7, calls: 5 });
  assert.equal(r.config.scenes[3].childBranch, '3a');
  assert.equal(r.config.scenes[0].childBranch, null);

  const base = reviewConfig(IDS);
  const scene = patch => ({ schema: 1, scenes: [{ ...base.scenes[0], ...patch }] });
  const code = x => parseReviewConfig(typeof x === 'string' ? x : JSON.stringify(x)).error?.code;
  assert.equal(code('{"schema":1,'), 'json');
  assert.equal(code('[1]'), 'shape');
  assert.equal(code({ ...base, extra: 1 }), 'unknown_field');
  assert.equal(code(scene({ script: 'x' })), 'unknown_field');
  assert.equal(code({ ...base, schema: 2 }), 'schema');
  assert.equal(code({ schema: 1, scenes: [] }), 'scenes_empty');
  assert.equal(code({ schema: 1, scenes: Array.from({ length: 21 }, (_, i) => ({ ...base.scenes[0], key: `k${i}` })) }), 'too_many');
  assert.equal(code({ schema: 1, scenes: [base.scenes[0], base.scenes[0]] }), 'key_dup');
  assert.equal(code(scene({ key: 'Group' })), 'key');
  assert.equal(code(scene({ label: '　' })), 'label');
  assert.equal(code(scene({ label: '長'.repeat(41) })), 'label');
  assert.equal(code(scene({ parent: 'S-ORD-0001' })), 'doc_id');
  assert.equal(code(scene({ child: IDS.P1 })), 'self');
  assert.equal(code(scene({ path: 'branch' })), 'path');
  assert.equal(code(scene({ step: 0 })), 'step');
  assert.equal(code(scene({ step: 1.5 })), 'step');
  assert.equal(code(scene({ step: '9' })), 'step');
  assert.equal(code(scene({ childBranch: '3' })), 'branch');
  assert.equal(code(JSON.stringify(base) + ' '.repeat(8001)), 'too_large');
});

const C3 = parseUsecase(`## 主路徑

1. [[S-ORD-0002]]：接收釋放請求
2. [[S-ORD-0002]]：核對占位記錄
3. [[S-ORD-0002]]：計算釋放數量
4. [[S-ORD-0002]]：返回釋放結果

## 分支

### 3a 部分釋放（從第 3 步）

1. [[S-ORD-0002]]：按取消人數釋放
2. [[S-ORD-0002]]：保留剩餘名額

### 3b 全部釋放（從第 3 步）

1. [[S-ORD-0002]]：釋放全部名額

### 1a 請求不合法（從第 1 步）

1. [[S-ORD-0002]]：返回錯誤
`);
const P4 = parseUsecase(`## 主路徑

1. [[S-ORD-0001]]：接收取消申請
2. [[S-ORD-0001]]：讀取預約
3. [[S-ORD-0001]]：校驗取消時限
4. [[S-ORD-0001]]：計算退款
5. [[S-ORD-0001]]：記錄取消原因
6. [[S-ORD-0001]]：組裝釋放請求
7. [[DOC-0203]]：釋放全部名額
   - 經：http POST /quota/v1/release，從 [[S-ORD-0001]]
8. [[S-ORD-0001]]：關閉預約

## 分支

### 1a 部分取消（從第 1 步）

1. [[S-ORD-0001]]：選擇取消的參觀者
2. [[S-ORD-0001]]：重算應占名額
3. [[S-ORD-0001]]：組裝部分釋放請求
4. [[DOC-0203]]：釋放部分名額
5. [[S-ORD-0001]]：更新預約人數

### 6a 退款失敗（從第 6 步）

1. [[S-ORD-0001]]：轉人工
`);

test('定位與顯示：調用點、候選位置、父窗口、子分支與編號', () => {
  const loc = locateCall(P4.paths, { path: '1a', step: 4, child: 'DOC-0203' });
  assert.equal(loc.ok, true);
  assert.equal(loc.label, '1a.4');
  assert.deepEqual(callCandidates(P4.paths, 'DOC-0203').map(x => x.label), ['7', '1a.4']);
  // 位置變了：不自動改綁，給候選
  const moved = locateCall(P4.paths, { path: 'main', step: 6, child: 'DOC-0203' });
  assert.equal(moved.ok, false);
  assert.equal(moved.reason, 'not_include');
  assert.deepEqual(moved.candidates.map(x => x.label), ['7', '1a.4']);
  assert.equal(locateCall(P4.paths, { path: 'main', step: 7, child: 'DOC-0999' }).reason, 'other_child');
  assert.equal(locateCall(P4.paths, { path: '2z', step: 1, child: 'DOC-0203' }).reason, 'path');
  assert.equal(locateCall(P4.paths, { path: 'main', step: 30, child: 'DOC-0203' }).reason, 'step');
  assert.deepEqual(executorOf(P4.paths[0].steps[6]), { id: 'S-ORD-0001' }, '包含步驟的執行者是調用方');

  // 父窗口：預設前兩步、調用點、後一步；完整父路徑時主路徑列出分支（放在來源步之後）
  const main = locateCall(P4.paths, { path: 'main', step: 7, child: 'DOC-0203' });
  const win = parentRows(P4.paths, main);
  assert.deepEqual(win.rows.map(r => r.label), ['5', '6', '7', '8']);
  assert.deepEqual([win.hiddenBefore, win.hiddenAfter], [4, 0]);
  assert.equal(win.rows.find(r => r.call).label, '7');
  assert.deepEqual(parentRows(P4.paths, main, { full: true }).rows.map(r => `${r.type}:${r.label}`), ['step:1', 'branch:1a', 'step:2', 'step:3', 'step:4', 'step:5', 'step:6', 'branch:6a', 'step:7', 'step:8']);
  // 調用在分支裡：先是分支的來源主步驟
  const br = parentRows(P4.paths, loc);
  assert.deepEqual(br.rows.map(r => `${r.type}:${r.label}`), ['entry:1', 'step:1a.2', 'step:1a.3', 'step:1a.4', 'step:1a.5']);

  // 子用例：指定 3a 時只展開 3a，保留公共返回步驟，3b 不出現
  const a = childRows(C3.paths, { prefix: '1a.4', childBranch: '3a' });
  assert.deepEqual(a.rows.map(r => r.label), ['1a.4.1', '1a.4.2', '1a.4.3', '1a.4.3a', '1a.4.3a.1', '1a.4.3a.2', '1a.4.4']);
  assert.equal(a.rows.find(r => r.label === '1a.4.4').after, true);
  const b = childRows(C3.paths, { prefix: '7', childBranch: '3b' });
  assert.deepEqual(b.rows.map(r => r.label), ['7.1', '7.2', '7.3', '7.3b', '7.3b.1', '7.4']);
  assert.ok(!b.rows.some(r => r.label.includes('3a')), '不把 3a 和 3b 串起來');
  // 沒配分支：每個分支一行條件，放在來源步之後
  assert.deepEqual(childRows(C3.paths, { prefix: '9' }).rows.map(r => `${r.type}:${r.label}`), ['step:9.1', 'branch:9.1a', 'step:9.2', 'step:9.3', 'branch:9.3a', 'branch:9.3b', 'step:9.4']);
  // 所選版本沒有這個分支：提示，只給主路徑
  const miss = childRows(C3.paths, { prefix: '9', childBranch: '3c' });
  assert.equal(miss.missingBranch, '3c');
  assert.deepEqual(miss.rows.map(r => r.label), ['9.1', '9.2', '9.3', '9.4']);
});

const texts = d => d.usecase.paths.find(p => p.key === 'main').steps.map(s => s.text);

test('歷史版本：結構化路徑按該版本計算（V2 是草稿和已發布兩種狀態），父頁展開規則不變', async t => {
  const s = await startServer();
  t.after(() => s.close());
  const { S, ids, review } = await buildReviewFixture(s.admin, { c1Draft: true });
  const reader = await s.keyFor('agent', 'consumer');

  // V2 是草稿：讀者看已發布的 V1；草稿要 contributor
  const cur = (await reader('GET', `/api/v1/docs/${ids.C1}`)).body.data;
  assert.equal(cur.version, 1);
  assert.deepEqual(texts(cur), ['核對團體人數', '發起占位請求', '生成占位事件', '保留名額']);
  assert.equal((await reader('GET', `/api/v1/docs/${ids.C1}?draft=1`)).status, 403);
  const draft = (await s.admin('GET', `/api/v1/docs/${ids.C1}?draft=1`)).body.data;
  assert.equal(draft.side, 'draft');
  assert.equal(draft.nextVersion, 2);
  assert.equal(texts(draft).length, 5);
  assert.equal(texts(draft)[0], '接收占位請求');
  const v1cur = (await reader('GET', `/api/v1/docs/${ids.C1}?version=1`)).body.data;
  assert.deepEqual(texts(v1cur), texts(cur));
  assert.deepEqual(v1cur.usecase.historical, { version: 1, current: true });

  // 問題 1 的現狀（設計如此）：父用例頁展開子用例時取已發布的 V1，有權看草稿也一樣；聯審組件自己讀子用例
  const p2 = (await s.admin('GET', `/api/v1/docs/${ids.P2}`)).body.data;
  assert.equal(p2.usecase.children[ids.C1].version, 1);
  assert.equal(p2.usecase.children[ids.C1].paths[0].steps.length, 4);

  // V2 發布後：V1 的正文和結構化步驟仍是 V1 的四步（修正前 usecase.paths 是 V2 的五步）
  const pub = await s.admin('POST', `/api/v1/docs/${ids.C1}/publish`, { major: true, note: '重大修訂' });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const v1 = (await reader('GET', `/api/v1/docs/${ids.C1}?version=1`)).body.data;
  assert.equal(v1.version, 1);
  assert.match(v1.body, /1\. \[\[S-[^\]]+\]\]：核對團體人數/);
  assert.deepEqual(texts(v1), ['核對團體人數', '發起占位請求', '生成占位事件', '保留名額']);
  assert.equal(v1.usecase.paths[0].steps[0].system.id, S.book, '執行系統也是 V1 的');
  assert.deepEqual(v1.usecase.paths.filter(p => p.key !== 'main').map(p => p.name), ['調用失敗']);
  assert.equal(v1.usecase.stats.steps, 4);
  assert.deepEqual(v1.usecase.constraints.map(c => c.text), ['同一預約只保留一次名額。']);
  assert.deepEqual(v1.usecase.historical, { version: 1, current: false });
  const v2 = (await reader('GET', `/api/v1/docs/${ids.C1}?version=2`)).body.data;
  assert.equal(texts(v2).length, 5);
  assert.equal(v2.usecase.paths[0].steps[0].system.id, S.quota);
  const now = (await reader('GET', `/api/v1/docs/${ids.C1}`)).body.data;
  assert.equal(texts(now)[0], '接收占位請求');
  assert.equal(now.usecase.historical, undefined);

  // 父用例的歷史版本：包含記錄取該版本 front matter（P2 v1 按 C1 v1 審閱）；父路徑不變
  const p2v1 = (await reader('GET', `/api/v1/docs/${ids.P2}?version=1`)).body.data;
  const inc = p2v1.usecase.includes.find(x => x.id === ids.C1);
  assert.equal(inc.recorded.version, 1);
  assert.equal(inc.state, 'changed', 'C1 重大修訂到 v2');
  assert.equal(p2v1.usecase.paths[0].steps.length, 10);

  // 不是用例的文檔讀歷史版本：沒有 usecase
  const rv = (await reader('GET', `/api/v1/docs/${review}?version=1`)).body.data;
  assert.equal(rv.usecase, undefined);
});

test('反向入口：七個用例都能到聯審文檔，按身份過濾草稿，配置移除後消失、手工關聯保留', async t => {
  const s = await startServer();
  t.after(() => s.close());
  const { ids, review } = await buildReviewFixture(s.admin, { c1Draft: false });
  const reader = await s.keyFor('agent', 'consumer');
  const links = async (call, id) => (await call('GET', `/api/v1/docs/${id}`)).body.data.ucReviewLinks;

  const want = { C1: ['single', 'group'], P1: ['single'], P2: ['group'], P3: ['checkin'], C2: ['checkin'], P4: ['partial', 'cancel'], C3: ['partial', 'cancel'] };
  for (const [k, scenes] of Object.entries(want)) {
    const l = await links(reader, ids[k]);
    assert.equal(l.length, 1, k);
    assert.equal(l[0].id, review);
    assert.equal(l[0].side, 'published');
    assert.deepEqual(l[0].scenes.map(x => x.key), scenes, k);
    assert.ok(l[0].scenes.every(x => x.role === (k.startsWith('P') ? 'parent' : 'child')), k);
  }
  assert.deepEqual((await links(reader, ids.C1)).map(x => x.scenes.map(y => y.label)), [['個人預約', '團體預約']]);
  assert.ok(!(await reader('GET', `/api/v1/docs/${ids.C1}`)).body.data.relatedInfo.some(x => x.id === review), '聯審不寫進 related');

  // 只在草稿裡的聯審文檔：能看草稿的人看到（標 draft），讀者的響應裡沒有它的 ID 和標題
  const d2 = (await s.admin('POST', '/api/v1/docs', { title: '簽到聯審草稿', folder: '示例/展廳預約', summary: '草稿', body: `## 概述\n\n甲\n\n## 詳細說明\n\n${fence({ schema: 1, scenes: [{ key: 'in', label: '簽到', parent: ids.P3, path: 'main', step: 6, child: ids.C2 }] })}\n` })).body.data.id;
  const adminP3 = await links(s.admin, ids.P3);
  assert.deepEqual(adminP3.map(x => [x.id, x.side]).sort(), [[d2, 'draft'], [review, 'published']].sort());
  const readerRaw = JSON.stringify((await reader('GET', `/api/v1/docs/${ids.P3}`)).body);
  assert.ok(!readerRaw.includes(d2) && !readerRaw.includes('簽到聯審草稿'), '讀者看不到草稿聯審文檔');

  // 修訂的配置和已發布的一樣：不重複列草稿
  const rd = (await s.admin('GET', `/api/v1/docs/${review}`)).body.data;
  assert.equal((await s.admin('PUT', `/api/v1/docs/${review}/draft`, { etag: rd.etag, body: `${rd.body}\n補一句。\n` })).status, 200);
  assert.deepEqual((await links(s.admin, ids.C1)).map(x => x.side), ['published']);

  // 手工關聯一篇，再把配置移除並發布：派生入口消失，手工關聯保留
  assert.equal((await s.admin('PATCH', `/api/v1/docs/${ids.C1}`, { related: [review] })).status, 200);
  const rd2 = (await s.admin('GET', `/api/v1/docs/${review}?draft=1`)).body.data;
  const stripped = rd2.body.replace(/```uc-review[\s\S]*?```\n/, '');
  assert.equal((await s.admin('PUT', `/api/v1/docs/${review}/draft`, { etag: rd2.etag, body: stripped })).status, 200);
  assert.equal((await s.admin('POST', `/api/v1/docs/${review}/publish`, { note: '移除聯審' })).status, 200);
  for (const k of Object.keys(want)) assert.deepEqual(await links(reader, ids[k]), [], k);
  assert.ok((await reader('GET', `/api/v1/docs/${ids.C1}`)).body.data.relatedInfo.some(x => x.id === review), '手工關聯保留');
});

test('體檢 D14：配置錯誤、多段、文檔不存在、調用位置已變化、分支不存在', async t => {
  const s = await startServer();
  t.after(() => s.close());
  const { ids } = await buildReviewFixture(s.admin, { c1Draft: true });
  const lint = async (body, phase) => (await s.admin('POST', '/api/v1/docs/lint', { title: '聯審體檢', summary: '體檢', body: `## 概述\n\n甲\n\n## 詳細說明\n\n${body}\n`, phase })).body.data.filter(p => p.rule === 'D14');
  const good = reviewConfig(ids);

  assert.deepEqual(await lint(fence(good), 'publish'), [], '配置正確、位置都對');
  const broken = await lint(fence('{"schema":1,'), 'publish');
  assert.deepEqual(broken.map(p => p.level), ['error']);
  assert.match(broken[0].message, /JSON/);
  assert.equal(broken[0].section, '詳細說明');
  assert.deepEqual((await lint(fence('{"schema":1,'), 'save')).map(p => p.level), ['warning'], '保存時只提醒');
  assert.deepEqual((await lint(`${fence(good)}\n\n${fence(good)}`, 'publish')).map(p => p.level), ['error'], '第二段不顯示');
  const missing = await lint(fence({ schema: 1, scenes: [{ ...good.scenes[0], parent: 'DOC-9999' }] }), 'publish');
  assert.equal(missing.length, 1);
  assert.match(missing[0].message, /DOC-9999/);

  // 調用位置已變化：只提醒，列出子用例現在所在的位置；不自動改綁
  const moved = await lint(fence({ schema: 1, scenes: [{ ...good.scenes[1], step: 8 }] }), 'publish');
  assert.deepEqual(moved.map(p => p.level), ['warning']);
  assert.match(moved[0].message, /調用位置已變化/);
  assert.match(moved[0].message, /主路徑第 9 步/);
  const branch = await lint(fence({ schema: 1, scenes: [{ ...good.scenes[3], childBranch: '9z' }] }), 'publish');
  assert.deepEqual(branch.map(p => p.level), ['warning']);
  assert.match(branch[0].message, /9z/);
});
