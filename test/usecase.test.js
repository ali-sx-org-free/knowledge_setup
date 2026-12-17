// 用例（代碼知識，docs/design/code-knowledge-usecases.md）：路徑的寫法與解析、JSON 寫入、體檢 U1–U7、
// 用例卡、代碼反查、主體上的用例、發布時沉澱、代碼倉庫登記、舊倉庫補模板、教程與 OpenAPI。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeStore, ADMIN } from './helpers.js';
import {
  parseUsecase, parseLocator, parseBranchHeading, parseVia, pathJson, normalizePathInput, bodyWithPath, codeUrl
} from '../src/services/usecase.js';
import { USECASE_TEMPLATE } from '../src/store/doc-templates.js';

const BODY = `## 概述

顧客提交訂單。

## 主路徑

1. [[S-ORD-0001]]：建立訂單
   - 代碼：\`code://order-center/src/main/java/a/OrderController.java#OrderController.create\`
   - 寫：[[S-ORD-0002]]
2. [[S-INV-0002]]：選倉
   - 經：http POST /alloc/v1/choose，從 [[S-ORD-0001]]
   - 讀：[[S-INV-0012]]、[[O-0003]]
   - 規則：[[S-INV-0014]]
   - 說明：第一句
     接著說
3. [[S-INV-0001]]：預佔庫存〈未追蹤：沒有權限〉

## 分支

### 2a 無倉可用（從第 2 步）

1. [[S-INV-0002]]：降級處理〈推測〉

## 規則與約束

- 預佔失敗時不得置為待支付。

## 已知未知

- 跨境訂單：未收錄。
`;

test('路徑解析：步驟、子項、標記、分支；JSON 往返後正文不變', () => {
  const p = parseUsecase(BODY);
  assert.deepEqual(p.issues, []);
  assert.equal(p.paths.length, 2);
  const [main, b] = p.paths;
  assert.equal(main.key, 'main');
  assert.equal(main.steps.length, 3);
  assert.deepEqual(main.steps[0].code, ['code://order-center/src/main/java/a/OrderController.java#OrderController.create']);
  assert.deepEqual(main.steps[0].writes, [{ id: 'S-ORD-0002' }]);
  assert.deepEqual(main.steps[1].via, { type: 'http', through: 'POST /alloc/v1/choose', from: 'S-ORD-0001', throughRef: null });
  assert.deepEqual(main.steps[1].reads.map(x => x.id), ['S-INV-0012', 'O-0003']);
  assert.deepEqual(main.steps[1].rules, ['S-INV-0014']);
  assert.deepEqual(main.steps[1].notes, ['第一句 接著說']);
  assert.equal(main.steps[2].mark, 'untraced');
  assert.equal(main.steps[2].markNote, '沒有權限');
  assert.equal(main.steps[2].text, '預佔庫存');
  assert.deepEqual([b.key, b.name, b.from, b.steps[0].mark], ['2a', '無倉可用', 2, 'guess']);
  assert.equal(p.constraints[0].text, '預佔失敗時不得置為待支付。');
  assert.equal(p.unknowns.length, 1);

  // JSON → Markdown → JSON：結構一致；只替換路徑，其他章節不動
  const json = pathJson(p);
  const md = bodyWithPath(BODY, normalizePathInput(json), 'zh-TW');
  assert.deepEqual(pathJson(parseUsecase(md)), json);
  assert.ok(md.includes('## 概述\n\n顧客提交訂單。'));
  // 按請求語言生成（英文、簡中）的寫法也能解析回同樣的結構
  for (const loc of ['en', 'zh-CN']) assert.deepEqual(pathJson(parseUsecase(bodyWithPath(BODY, normalizePathInput(json), loc))), json, loc);
  assert.match(bodyWithPath('', normalizePathInput(json), 'en'), /^## Main path\n\n1\. \[\[S-ORD-0001\]\]: /);

  // 簡中、英文寫法也認得
  const en = parseUsecase('## Main path\n\n1. [[S-ORD-0001]]: create order 〈inferred〉\n   - via: mq `order.created`, from [[S-INV-0001]]\n   - code: `code://order-center/a/B.java#B.c`\n');
  assert.deepEqual(en.issues, []);
  assert.equal(en.paths[0].steps[0].mark, 'guess');
  assert.equal(en.paths[0].steps[0].via.type, 'mq');
  assert.equal(en.paths[0].steps[0].via.from, 'S-INV-0001');
  const cn = parseUsecase('## 主路径\n\n1. [[S-ORD-0001]]：建立订单〈未追踪〉\n   - 代码：`code://order-center/a/B.java#B.c`\n   - 写：[[S-ORD-0002]]\n');
  assert.equal(cn.paths[0].steps[0].mark, 'untraced');
  assert.deepEqual(cn.paths[0].steps[0].writes, [{ id: 'S-ORD-0002' }]);

  // 寫錯的子項、分支標題
  const bad = parseUsecase('## 主路徑\n\n1. [[S-ORD-0001]]：甲\n   - 數據庫：x\n\n## 分支\n\n### 無倉可用\n\n1. [[S-ORD-0001]]：乙\n');
  assert.deepEqual(bad.issues.map(i => i.rule), ['U2', 'U2']);
});

test('代碼引用與分支標題的格式', () => {
  assert.equal(parseLocator('code://order-center/src/A.java#A.b').symbol, 'A.b');
  assert.equal(parseLocator('code://order-center/src/A.java#A.b(String,int)').symbol, 'A.b(String,int)');
  assert.match(parseLocator('code://order-center/src/A.java:123').error, /行號/);
  assert.match(parseLocator('code://order-center/src/A.java#L12').error, /行號/);
  assert.ok(parseLocator('code://bad repo/A.java').error);
  assert.ok(parseLocator('code://order-center/../etc/passwd').error);
  assert.ok(parseLocator('svn://x/y').error);
  assert.equal(parseLocator('job://order-center/releaseExpired').name, 'releaseExpired');
  assert.equal(parseLocator('mq://order.created').topic, 'order.created');
  assert.equal(parseLocator('page://mall/checkout#submit').op, 'submit');
  assert.deepEqual(parseBranchHeading('3a 預佔失敗（從第 3 步）'), { id: '3a', name: '預佔失敗', from: 3 });
  assert.deepEqual(parseBranchHeading('2b No stock (from step 2)'), { id: '2b', name: 'No stock', from: 2 });
  assert.deepEqual(parseVia('rpc AllocService.allocate，從 [[S-ORD-0001]]'), { type: 'rpc', through: 'AllocService.allocate', from: 'S-ORD-0001', throughRef: null });
  const store = { config: { codeWeb: 'https://git.example/{repo}/-/blob/{branch}/{path}#L{line}' } };
  assert.equal(codeUrl(store, 'code://order-center/src/A.java#A.b', [{ name: 'order-center', branch: 'release' }]), 'https://git.example/order-center/-/blob/release/src/A.java');
  assert.equal(codeUrl(store, 'mq://order.created', []), null);
});

/** 啟動並載入示例資料和用例示例（已發布的用例和代碼倉庫）。 */
async function seeded() {
  const s = await startServer();
  const r = await s.admin('POST', '/admin/api/seed');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.docsAdded, 3, '示例資料本身不含用例，已有的 ID 不變');
  const uc = await s.admin('POST', '/admin/api/seed/usecases');
  assert.equal(uc.status, 201, JSON.stringify(uc.body));
  assert.equal(uc.body.data.id, 'DOC-0004');
  return s;
}

test('用例示例單獨載入：要先載入示例資料，重複載入不重寫', async t => {
  const s = await startServer();
  t.after(() => s.close());
  const before = await s.admin('POST', '/admin/api/seed/usecases');
  assert.equal(before.status, 409);
  assert.equal(before.body.error.code, 'seed_required');
  assert.equal((await s.admin('POST', '/admin/api/seed')).status, 201);
  const first = await s.admin('POST', '/admin/api/seed/usecases');
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.data.created, true);
  assert.deepEqual(first.body.data.settled.map(x => `${x.kind}:${x.action}:${x.id}`).sort(), ['assertion:create:A-0010', 'evidence:evidence:A-0006', 'evidence:evidence:A-0009', 'relation:create:R-0022', 'relation:create:R-0023'].sort());
  const again = await s.admin('POST', '/admin/api/seed/usecases');
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.data, { id: 'DOC-0004', created: false, settled: [] });
  const agent = await s.keyFor('agent', 'contributor');
  assert.equal((await agent('POST', '/admin/api/seed/usecases')).status, 403);
});

test('示例用例：用例卡（JSON、Markdown、depth）、代碼反查、/resolve、主體上的用例、智能視圖、代碼倉庫', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const reader = await s.keyFor('agent', 'consumer');
  const list = (await reader('GET', '/api/v1/usecases?q=預佔')).body;
  assert.equal(list.data.length, 1);
  const id = list.data[0].id;
  assert.deepEqual(list.data[0].usecase, { steps: 4, branches: 2, untraced: 1, guess: 1, systems: ['S-ORD-0001', 'S-INV-0002', 'S-INV-0001'], includes: 0, changed: 0, includedBy: 0 });

  const card = (await reader('GET', `/api/v1/usecases/${id}/trace`)).body.data;
  assert.equal(card.trust.reviewed, true);
  assert.equal(card.trust.steps, 4);
  assert.equal(card.trust.branchUntraced, 1);
  const step3 = card.paths[0].steps[2];
  assert.equal(step3.system.name, '庫存中心');
  assert.equal(step3.via.from.name, '訂單中心');
  assert.match(step3.code[0].url, /^https:\/\/gitlab\.example\.com\/inv\/inventory-center\/-\/blob\/main\/src\//);
  assert.equal(step3.code[0].object.kind, '代碼符號', '發布時升格的代碼符號');
  assert.ok(card.rules.some(r => r.subject.name === '庫存預佔規則' && r.assertions.length));
  assert.ok(card.glossary.some(g => g.name === '可售庫存' && g.code.length));
  const settled = card.constraints.find(c => c.text.startsWith('預佔失敗'));
  assert.equal(settled.assertion.level, 'L1', '章節裡的約束沉澱為 L1 斷言');
  assert.match(card.cite, new RegExp(`^〔${id}§主路徑·n·v1〕$`));

  const md = (await reader('GET', `/api/v1/usecases/${id}/trace?format=md`)).body;
  assert.match(md, /可信度：已發布 v1/);
  assert.match(md, /〈未追蹤〉/);
  assert.match(md, /〈推測：只作線索〉/);
  assert.equal(md.match(/預佔失敗時不得把訂單置為待支付/g).length, 1, '沉澱的約束不重複列出');
  const summary = (await reader('GET', `/api/v1/usecases/${id}/trace?depth=summary`)).body.data;
  assert.equal(summary.paths, undefined);
  const pathOnly = (await reader('GET', `/api/v1/usecases/${id}/trace?depth=path`)).body.data;
  assert.equal(pathOnly.paths.length, 1);
  assert.equal(pathOnly.rules, undefined);
  assert.equal((await reader('GET', `/api/v1/usecases/${id}/trace?draft=1`)).status, 403, '讀者不能讀草稿');
  assert.equal((await reader('GET', '/api/v1/usecases/DOC-0001/trace')).body.error.code, 'not_usecase');

  // 反查：關鍵詞、精確定位、倉庫 + 路徑
  const byQ = (await reader('GET', '/api/v1/code/lookup?q=ReserveService')).body.data;
  assert.equal(byQ.total, 1);
  const hit = byQ.items[0];
  assert.equal(hit.usecases[0].n, 3);
  assert.equal(hit.usecases[0].system.name, '庫存中心');
  assert.ok(hit.usecases[0].rules[0].assertions.length);
  assert.ok(hit.evidenceOf.length, '以它為證據的斷言');
  const exact = (await reader('GET', `/api/v1/code/lookup?locator=${encodeURIComponent(hit.locator)}`)).body.data;
  assert.equal(exact.items[0].locator, hit.locator);
  const byRepo = (await reader('GET', '/api/v1/code/lookup?repo=order-center&path=src/main/java/com/example/order/submit')).body.data;
  assert.deepEqual(byRepo.items.map(x => x.symbol).sort(), ['OrderSubmitService.onReserved', 'OrderSubmitService.submit']);
  assert.equal((await reader('GET', '/api/v1/code/lookup?drafts=1&q=Reserve')).status, 403);

  const resolved = (await reader('GET', `/api/v1/resolve?text=${encodeURIComponent('ReserveService.reserve 失敗會怎樣')}`)).body.data;
  assert.equal(resolved.code[0].object.kind, '代碼符號');

  const subject = (await reader('GET', '/api/v1/subjects/S-INV-0001')).body.data;
  assert.ok(subject.usecases.some(u => u.docId === id && u.role === 'system' && u.n === 3));
  const caller = (await reader('GET', '/api/v1/subjects/S-ORD-0001')).body.data;
  assert.ok(caller.usecases.some(u => u.role === 'caller'));

  const views = (await reader('GET', '/api/v1/docs?view=usecases')).body.data;
  assert.deepEqual(views.map(d => d.id), [id]);
  assert.deepEqual((await reader('GET', '/api/v1/docs?view=untraced')).body.data.map(d => d.id), [id]);

  const repos = (await reader('GET', '/api/v1/code/repos')).body.data;
  assert.deepEqual(repos.repos.map(r => [r.name, r.systemName, r.usecases]), [['order-center', '訂單中心', 1], ['alloc-service', '分倉服務', 1], ['inventory-center', '庫存中心', 1]]);
  assert.equal(repos.objects, 2);
  assert.deepEqual(repos.unregistered, []);
});

test('智能體寫用例：建立到領域文件夾、JSON 寫路徑（etag、dryRun、衝突）、體檢、自動關聯；人發布時沉澱勾選的知識', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const agent = await s.keyFor('agent', 'contributor');
  const human = await s.keyFor('human', 'contributor');

  const created = await agent('POST', '/api/v1/usecases', {
    title: '定時釋放超時預佔', domain: 'INV', summary: '每分鐘掃描超時未支付的預佔並釋放。',
    fields: { actor: '定時任務', entry: '定時任務', trigger: 'job://inventory-center/releaseExpired', goal: '超時預佔回到可售', result: '已預佔庫存減少' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  assert.equal(created.body.data.folder, '庫存/用例', '領域文件夾下自動建立「用例」');
  assert.equal((await agent('POST', '/api/v1/usecases', { title: 'x', domain: 'ZZZ' })).status, 422);
  // 領域還沒有文件夾（PUR 採購）：按領域名稱建立
  const pur = await agent('POST', '/api/v1/usecases', { title: '採購到貨入庫', domain: 'PUR', summary: 'WMS 確認收貨後增加實物庫存、扣減在途。' });
  assert.equal(pur.status, 201, JSON.stringify(pur.body));
  assert.equal(pur.body.data.folder, '採購/用例');
  const folders = (await agent('GET', '/api/v1/doc-folders')).body.data;
  assert.ok(JSON.stringify(folders).includes('"PUR"'), '新文件夾帶領域');

  let path = (await agent('GET', `/api/v1/usecases/${id}/path`)).body.data;
  assert.equal(path.side, 'draft');
  const paths = [
    { steps: [
      { system: 'S-INV-0001', text: '掃描超時未支付的預佔', code: ['job://inventory-center/releaseExpired'], reads: ['S-INV-0008'], rules: ['S-INV-0011'] },
      { system: 'S-INV-0001', text: '釋放預佔並恢復可售', code: ['code://inventory-center/src/main/java/com/example/inv/reserve/ReserveService.java#ReserveService.release'], writes: ['S-INV-0008'], rules: ['S-INV-0011'] },
      { system: 'S-ORD-0001', text: '收到釋放消息後關閉訂單', via: { type: 'mq', through: 'inventory.released', from: 'S-INV-0001' }, writes: ['S-ORD-0002'], mark: '推測' }
    ] }
  ];
  assert.equal((await agent('PUT', `/api/v1/usecases/${id}/path`, { paths })).body.error.code, 'etag_required');
  const dry = await agent('PUT', `/api/v1/usecases/${id}/path`, { etag: path.etag, paths, unknowns: ['訂單中心是否重試：未追蹤'], dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.match(dry.body.data.markdown, /1\. \[\[S-INV-0001\]\]：掃描超時未支付的預佔\n {3}- 代碼：`job:\/\/inventory-center\/releaseExpired`/);
  assert.match(dry.body.data.markdown, /經：mq `inventory.released`，從 \[\[S-INV-0001\]\]/);
  assert.match(dry.body.data.markdown, /收到釋放消息後關閉訂單〈推測〉/);
  assert.deepEqual(dry.body.data.stats.steps, 3);
  assert.ok(dry.body.data.changedSections.some(c => c.heading === '主路徑'));
  assert.equal((await agent('GET', `/api/v1/usecases/${id}/path`)).body.data.etag, path.etag, 'dryRun 不寫入');

  const bad = await agent('PUT', `/api/v1/usecases/${id}/path`, { etag: path.etag, paths: [{ steps: [{ system: 'S-INV-0001', text: 'x', code: ['code://inventory-center/A.java:12'] }] }] });
  assert.equal(bad.body.error.code, 'invalid_locator');

  const saved = await agent('PUT', `/api/v1/usecases/${id}/path`, { etag: path.etag, paths, overview: '庫存中心每分鐘釋放超時未支付的預佔，訂單中心收到消息後關閉訂單。', preconditions: ['預佔已超過 reserve.ttl'], constraints: ['釋放後不得再扣減已預佔庫存。'], unknowns: ['訂單中心是否重試：未追蹤'], changes: ['第一版'] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const stale = await agent('PUT', `/api/v1/usecases/${id}/path`, { etag: path.etag, paths });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'stale_draft');
  assert.ok(stale.body.error.current.etag);

  // 保存時路徑上的主體加入關聯，經過的系統寫入欄位
  const doc = (await agent('GET', `/api/v1/docs/${id}?draft=1`)).body.data;
  for (const sid of ['S-INV-0001', 'S-ORD-0001', 'S-INV-0008', 'S-INV-0011', 'S-ORD-0002']) assert.ok(doc.subjects.includes(sid), sid);
  assert.deepEqual(doc.fields.systems, ['S-INV-0001', 'S-ORD-0001']);
  assert.equal(doc.usecase.paths[0].steps.length, 3);

  // 換了系統沒寫「經」（U6）、沒有代碼引用也沒標記（U4）
  path = (await agent('GET', `/api/v1/usecases/${id}/path`)).body.data;
  const lint = await agent('PUT', `/api/v1/usecases/${id}/path`, { etag: path.etag, dryRun: true, paths: [{ steps: [{ system: 'S-INV-0001', text: '甲', mark: '推測' }, { system: 'S-ORD-0001', text: '乙' }] }] });
  const rules = lint.body.problems.map(p => p.rule);
  assert.ok(rules.includes('U4') && rules.includes('U6'), JSON.stringify(lint.body.problems));

  const submitted = await agent('POST', `/api/v1/docs/${id}/submit`);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const etag = (await agent('GET', `/api/v1/docs/${id}?draft=1`)).body.data.etag;
  assert.equal((await agent('POST', `/api/v1/docs/${id}/publish`, { etag })).status, 403, '智能體不能發布');

  // 可以沉澱的知識：mq 的依賴方向是消費方依賴生產方；規則 + 代碼符號 → 證據；新的約束
  const cands = (await human('GET', `/api/v1/usecases/${id}/settle`)).body.data.candidates;
  const dep = cands.find(c => c.key === 'rel:依賴:S-ORD-0001:S-INV-0001');
  assert.ok(dep && dep.checked, JSON.stringify(cands.map(c => c.key)));
  assert.equal(dep.action, 'evidence', '示例用例已經沉澱過這條依賴：只補證據');
  const ev = cands.find(c => c.kind === 'evidence' && c.locator.endsWith('#ReserveService.release'));
  assert.equal(ev.promote, true);
  const con = cands.find(c => c.kind === 'assertion');
  assert.equal(con.content, '釋放後不得再扣減已預佔庫存。');
  assert.equal(con.subject.id, 'S-INV-0001', '沒有所屬流程時掛在第一步的系統上');
  assert.ok(!cands.some(c => c.locator?.startsWith('job://')), '只有 code:// 的符號可以作為規則證據');

  const badSettle = await human('POST', `/api/v1/docs/${id}/publish`, { etag, settle: ['rel:依賴:S-X:S-Y'] });
  assert.equal(badSettle.status, 400);
  assert.equal(badSettle.body.error.code, 'invalid_settle');
  const dryPub = await human('POST', `/api/v1/docs/${id}/publish`, { etag, dryRun: true, settle: [dep.key] });
  assert.deepEqual(dryPub.body.data.settle.map(x => x.key), [dep.key]);
  assert.deepEqual(dryPub.body.data.settleCandidates.map(x => x.key), cands.map(x => x.key));

  const keys = [dep.key, ev.key, con.key];
  const pub = await human('POST', `/api/v1/docs/${id}/publish`, { etag, settle: keys, note: '第一版' });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const got = pub.body.data.settled;
  assert.deepEqual(got.map(x => x.key).sort(), [...keys].sort());
  const settled = keys.map(k => got.find(x => x.key === k));
  const objectId = pub.body.data.objectId;
  assert.ok(objectId);
  const rel = (await human('GET', `/api/v1/items/${settled[0].id}`)).body.data;
  assert.equal(rel.validity.level, 'L1');
  assert.equal(rel.validity.evidence.objectIds.length, 2, '兩個用例都是它的證據');
  assert.ok(rel.validity.evidence.objectIds.includes(objectId));
  assert.ok(settled[1].promoted, '代碼符號升格為客體');
  const promoted = (await human('GET', `/api/v1/objects?category=數字`)).body.data.find(o => o.id === settled[1].promoted);
  assert.equal(promoted.kind, '代碼符號');
  assert.equal(promoted.locator, ev.locator);
  const a = (await human('GET', `/api/v1/items/${settled[2].id}`)).body.data;
  assert.equal(a.type, '約束');
  assert.equal(a.validity.level, 'L1');
  assert.equal(a.validity.evidence.sourceRef, `${id}§規則與約束 v1`);

  // 已發布版本的候選：沉澱過的不再出現
  const after = (await human('GET', `/api/v1/usecases/${id}/settle?side=pub`)).body.data.candidates;
  assert.ok(!after.some(c => keys.includes(c.key)), JSON.stringify(after.map(c => c.key)));
  // 用例的客體種類是「用例」；以它為證據的知識出現在影響分析
  const obj = (await human('GET', '/api/v1/objects?category=制度')).body.data.find(o => o.id === objectId);
  assert.equal(obj.kind, '用例');
  const impact = (await human('GET', `/api/v1/docs/${id}/impact`)).body.data;
  assert.ok(JSON.stringify(impact).includes(settled[0].id));
});

test('體檢 U1–U7：主路徑、分支、代碼引用、標記、步數、經、貼代碼', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const agent = await s.keyFor('agent', 'contributor');
  const lint = async (body, phase = 'submit') => (await agent('POST', '/api/v1/docs/lint', { template: 'TPL-0008', title: '體檢', summary: '體檢', body, phase })).body.data.filter(p => /^U/.test(p.rule));
  const has = (ps, rule, re) => ps.some(p => p.rule === rule && (!re || re.test(p.message)));

  assert.ok(has(await lint('## 主路徑\n\n'), 'U1'));
  assert.equal((await lint('## 主路徑\n\n', 'save')).find(p => p.rule === 'U1').level, 'warning', '保存時只提醒');
  assert.ok(has(await lint('## 主路徑\n\n1. 沒有系統\n'), 'U1', /執行系統/));
  assert.ok(has(await lint('## 主路徑\n\n1. [[S-INV-0012]]：指標不是系統〈推測〉\n'), 'U1', /系統類主體/));
  assert.ok(has(await lint('## 主路徑\n\n1. [[S-INV-0001]]：甲〈推測〉\n\n## 分支\n\n### 5a 不存在（從第 5 步）\n\n1. [[S-INV-0001]]：乙〈推測〉\n'), 'U2', /主路徑只有 1 步/));
  assert.ok(has(await lint('## 主路徑\n\n1. [[S-INV-0001]]：甲\n   - 代碼：`code://unknown-repo/A.java#A.b`\n'), 'U3', /unknown-repo/));
  assert.ok(has(await lint('## 主路徑\n\n1. [[S-INV-0001]]：甲\n   - 代碼：`code://inventory-center/A.java:3`\n'), 'U3', /行號/));
  assert.ok(has(await lint('## 主路徑\n\n1. [[S-INV-0001]]：甲\n'), 'U4'));
  const long = Array.from({ length: 16 }, (_, i) => `${i + 1}. [[S-INV-0001]]：第 ${i + 1} 步〈推測〉`).join('\n');
  assert.ok(has(await lint(`## 主路徑\n\n${long}\n`), 'U5'));
  assert.ok(has(await lint('## 主路徑\n\n1. [[S-INV-0001]]：甲〈推測〉\n2. [[S-ORD-0001]]：乙〈推測〉\n'), 'U6'));
  assert.ok(!has(await lint('## 主路徑\n\n1. [[S-INV-0001]]：甲〈推測〉\n2. [[S-ORD-0001]]：乙〈推測〉\n   - 經：call 進程內\n'), 'U6'));
  const code = Array.from({ length: 12 }, (_, i) => `line${i}();`).join('\n');
  assert.ok(has(await lint(`## 主路徑\n\n1. [[S-INV-0001]]：甲〈推測〉\n\n## 前置條件\n\n\`\`\`java\n${code}\n\`\`\`\n`), 'U7'));
  // 寫法正確時沒有 U 類問題
  assert.deepEqual(await lint('## 主路徑\n\n1. [[S-INV-0001]]：甲\n   - 代碼：`code://inventory-center/src/A.java#A.b`\n'), []);
});

test('代碼倉庫登記：名稱、地址不帶密碼、鏈接模板、系統主體；沒有登記任何倉庫時 U3 只提醒一次', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const put = body => s.admin('PUT', '/api/v1/config', body);
  assert.equal((await put({ codeRepos: [{ name: 'bad name' }] })).status, 400);
  assert.equal((await put({ codeRepos: [{ name: 'a' }, { name: 'A' }] })).status, 400);
  const secret = await put({ codeRepos: [{ name: 'a', url: 'https://user:pass@gitlab.example.com/a.git' }] });
  assert.equal(secret.body.error.code, 'secret_detected');
  assert.equal((await put({ codeRepos: [{ name: 'a', web: 'ftp://x/{path}' }] })).status, 400);
  assert.equal((await put({ codeRepos: [{ name: 'a', system: 'S-INV-0012' }] })).status, 422);
  assert.equal((await put({ codeWeb: 'javascript:alert(1)' })).status, 400);
  const ok = await put({ codeRepos: [{ name: 'only-one', system: 'S-INV-0001' }], codeWeb: 'https://gitlab.example.com/{repo}/-/blob/{branch}/{path}' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const cfg = (await s.admin('GET', '/api/v1/config')).body.data;
  assert.deepEqual(cfg.codeRepos, [{ name: 'only-one', system: 'S-INV-0001' }]);
  // 引用了但沒登記的倉庫
  const repos = (await s.admin('GET', '/api/v1/code/repos')).body.data;
  assert.deepEqual(repos.unregistered, ['alloc-service', 'inventory-center', 'order-center']);
  assert.equal((await put({ codeRepos: [] })).status, 200);
  const agent = await s.keyFor('agent', 'contributor');
  const body = '## 主路徑\n\n1. [[S-INV-0001]]：甲\n   - 代碼：`code://x/A.java#A.b`\n2. [[S-INV-0001]]：乙\n   - 代碼：`code://y/B.java#B.c`\n';
  const u3 = (await agent('POST', '/api/v1/docs/lint', { template: 'TPL-0008', body })).body.data.filter(p => p.rule === 'U3');
  assert.equal(u3.length, 1);
  assert.equal(u3[0].level, 'warning');
});

test('舊倉庫補模板：沒有用例模板時第一次建立用例才登記；編號被佔用時另取編號', async () => {
  const { store } = await makeStore();
  const lib = store.docs;
  assert.ok(lib.templates.get('TPL-0008')?.kind === 'usecase', '新倉庫內建用例模板');
  lib.templates.delete('TPL-0008');
  const { result } = await store.tx(ADMIN, 'test', t => lib.usecaseTemplate(t));
  assert.equal(result.id, 'TPL-0008');
  assert.equal(result.kind, 'usecase');
  // 編號被自訂模板佔用
  lib.templates.set('TPL-0008', { ...structuredClone(lib.templates.get('TPL-0001')), id: 'TPL-0008', name: '自訂', kind: undefined });
  const again = await store.tx(ADMIN, 'test', t => lib.usecaseTemplate(t));
  assert.notEqual(again.result.id, 'TPL-0008');
  assert.equal(again.result.name, USECASE_TEMPLATE.name);
  assert.equal(lib.templates.get('TPL-0008').name, '自訂');
});

test('教程與 OpenAPI：代碼追蹤教程、消費教程的代碼知識、生產教程的用例章節', async t => {
  const s = await startServer();
  t.after(() => s.close());
  const tracer = (await s.call('GET', '/api/v1/prompt/tracer')).body;
  for (const x of ['/usecases/{id}/path', '〈未追蹤', 'code://', 'U4', 'U6', 'stale_draft', '/code/lookup']) assert.ok(tracer.includes(x), x);
  assert.equal((await s.call('GET', '/api/v1/prompt?role=tracer&format=json')).body.data.role, 'tracer');
  assert.equal((await s.call('GET', '/api/v1/prompt/nobody')).status, 404);
  const consumer = (await s.call('GET', '/api/v1/prompt/consumer')).body;
  for (const x of ['/usecases/{id}/trace', '/code/lookup', '〈推測〉']) assert.ok(consumer.includes(x), x);
  const producer = (await s.call('GET', '/api/v1/prompt')).body;
  assert.ok(producer.includes('TPL-0008') && producer.includes('U7'));
  const en = (await s.call('GET', '/api/v1/prompt/tracer?lang=en')).body;
  assert.match(en, /Use cases/i);
  const api = (await s.call('GET', '/api/v1/openapi.json')).body;
  for (const p of ['/usecases', '/usecases/{id}/trace', '/usecases/{id}/path', '/usecases/{id}/settle', '/code/lookup', '/code/repos']) assert.ok(api.paths[p], p);
});
