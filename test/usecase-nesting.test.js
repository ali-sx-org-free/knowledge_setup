// 用例嵌套（docs/design/usecase-nesting.md）：包含步驟的寫法與解析、循環與層數、子用例的狀態（跟隨、已變更、
// 確認仍適用、廢止、候選）、用例卡的展開、間接反查、抽出為子用例、一併發布、智能視圖與篩選、示例資料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { parseUsecase, pathJson, normalizePathInput, bodyWithPath, includesOf, unmarkIncludes } from '../src/services/usecase.js';

const BODY = `## 主路徑

1. [[S-ORD-0001]]：建立訂單〈推測〉
2. [[DOC-0005]]：選倉並預佔庫存〈未追蹤〉
   - 經：http POST /alloc/v1/choose，從 [[S-ORD-0001]]
   - 說明：顧客下單和代客下單共用
3. [[S-ORD-0001]]：置為待支付〈推測〉

## 分支

### 2a 預佔失敗（從第 2 步）

1. [[DOC-0007]]：走缺貨登記〈未追蹤〉
`;

test('包含步驟：解析、JSON 往返、子項限制、一併發布時去掉〈未追蹤〉', () => {
  const p = parseUsecase(BODY);
  assert.deepEqual(p.issues, []);
  const s2 = p.paths[0].steps[1];
  assert.equal(s2.kind, 'include');
  assert.equal(s2.usecase, 'DOC-0005');
  assert.equal(s2.system, null);
  assert.equal(s2.mark, 'untraced');
  assert.equal(s2.via.from, 'S-ORD-0001');
  assert.deepEqual(s2.notes, ['顧客下單和代客下單共用']);
  assert.deepEqual(includesOf(p).map(x => [x.usecase, x.at]), [['DOC-0005', '主路徑·2'], ['DOC-0007', '分支·2a·1']]);

  const json = pathJson(p);
  assert.equal(json.paths[0].steps[1].usecase, 'DOC-0005');
  assert.equal(json.paths[0].steps[1].system, undefined);
  for (const loc of ['zh-TW', 'zh-CN', 'en']) assert.deepEqual(pathJson(parseUsecase(bodyWithPath(BODY, normalizePathInput(json), loc))), json, loc);

  // JSON：usecase 和 system 二選一；包含步驟不收代碼、讀寫、規則、配置
  assert.throws(() => normalizePathInput({ paths: [{ steps: [{ usecase: 'DOC-0005', system: 'S-ORD-0001', text: '甲' }] }] }), e => e.status === 400);
  assert.throws(() => normalizePathInput({ paths: [{ steps: [{ usecase: 'DOC-0005', text: '甲', code: ['code://order-center/a/B.java#B.c'] }] }] }), e => e.status === 400);

  // 包含步驟寫了代碼子項：U11
  const bad = parseUsecase('## 主路徑\n\n1. [[DOC-0005]]：甲\n   - 代碼：`code://order-center/a/B.java#B.c`\n');
  assert.deepEqual(bad.issues.map(i => i.rule), ['U11']);

  const un = unmarkIncludes(BODY, ['DOC-0005']);
  assert.equal(un.unmarked.length, 1);
  assert.match(un.body, /^2\. \[\[DOC-0005\]\]：選倉並預佔庫存$/m);
  assert.match(un.body, /^1\. \[\[DOC-0007\]\]：走缺貨登記〈未追蹤〉$/m, '沒有一併發布的保持〈未追蹤〉');
});

/** 啟動並載入示例資料、用例示例和嵌套示例：DOC-0004 顧客下單、DOC-0005 子用例、DOC-0006 客服代客下單。 */
async function seeded() {
  const s = await startServer();
  assert.equal((await s.admin('POST', '/admin/api/seed')).status, 201);
  const uc = await s.admin('POST', '/admin/api/seed/usecases/nesting');
  assert.equal(uc.status, 201, JSON.stringify(uc.body));
  assert.deepEqual(uc.body.data, { child: 'DOC-0005', parent: 'DOC-0006', withUsecases: ['DOC-0005'], created: true }, '沒有用例示例時先載入它（DOC-0004）');
  return s;
}
/** 修訂並發布（管理員在後台）：edit 改正文，fields 合併進欄位。 */
async function revise(s, id, { edit = b => b, fields = null, major = false } = {}) {
  const d = (await s.admin('GET', `/api/v1/docs/${id}`)).body.data;
  const saved = await s.admin('PUT', `/api/v1/docs/${id}/draft`, { etag: d.etag, body: edit(d.body), ...(fields ? { fields: { ...d.fields, ...fields } } : {}) });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const pub = await s.admin('POST', `/api/v1/docs/${id}/publish`, { major, note: major ? '重大修訂' : '小修' });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  return pub.body.data;
}
const stateOf = async (call, parent, child) => (await call('GET', `/api/v1/docs/${parent}`)).body.data.usecase.includes.find(x => x.id === child);

test('嵌套示例：一併發布、用例卡展開、層級、間接反查、篩選', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const reader = await s.keyFor('agent', 'consumer');

  // 父用例發布時一併發布了子用例：包含步驟的〈未追蹤〉已去掉，記下子用例 v1
  const parent = (await reader('GET', '/api/v1/docs/DOC-0006')).body.data;
  assert.match(parent.body, /^2\. \[\[DOC-0005\]\]：為代客訂單選倉並預佔庫存$/m);
  assert.deepEqual(parent.usecase.includes.map(x => [x.id, x.state, x.recorded.version]), [['DOC-0005', 'ok', 1]]);
  const child = (await reader('GET', '/api/v1/docs/DOC-0005')).body.data;
  assert.equal(child.fields.entry, '子流程');
  assert.deepEqual(child.usecase.includedBy.map(x => x.id), ['DOC-0006']);
  assert.ok(!parent.subjects.includes('S-INV-0002'), '子用例經過的系統不寫進父用例的關聯');
  assert.ok(parent.related.includes('DOC-0005'), '包含的用例寫進相關文檔');

  // 用例卡：預設只給子用例摘要；expand=1 內聯一層；expand 不合法 400
  const card = (await reader('GET', '/api/v1/usecases/DOC-0006/trace')).body.data;
  const inc = card.paths[0].steps[1];
  assert.equal(inc.kind, 'include');
  assert.equal(inc.usecase.id, 'DOC-0005');
  assert.equal(inc.usecase.trace, '/api/v1/usecases/DOC-0005/trace');
  assert.equal(inc.expanded, undefined);
  assert.equal(card.trust.includes.total, 1);
  assert.deepEqual(card.hierarchy.down.map(x => x.id), ['DOC-0005']);
  assert.ok(!card.rules.some(r => r.from), '不展開時不帶子用例的規則');
  const open = (await reader('GET', '/api/v1/usecases/DOC-0006/trace?expand=1')).body.data;
  assert.equal(open.paths[0].steps[1].expanded.paths[0].steps.length, 2);
  assert.ok(open.rules.some(r => r.from === 'DOC-0005'), '展開後帶子用例的規則，標明來源');
  assert.equal((await reader('GET', '/api/v1/usecases/DOC-0006/trace?expand=9')).status, 400);
  const md = (await reader('GET', '/api/v1/usecases/DOC-0006/trace?expand=all&format=md')).body;
  assert.match(md, /2\.1\. \[分倉服務/);
  assert.match(md, /〔來自 DOC-0005〕/);
  assert.match(md, /## 用例層級/);
  const childCard = (await reader('GET', '/api/v1/usecases/DOC-0005/trace')).body.data;
  assert.deepEqual(childCard.hierarchy.up.map(x => x.id), ['DOC-0006']);

  // 包含樹
  const tree = (await reader('GET', '/api/v1/usecases/DOC-0005/includes')).body.data;
  assert.deepEqual(tree.up.map(x => x.id), ['DOC-0006']);
  assert.deepEqual(tree.chain, ['DOC-0006', 'DOC-0005']);

  // 間接反查：代碼和主體
  const lk = (await reader('GET', '/api/v1/code/lookup?q=ReserveService')).body.data.items[0];
  assert.deepEqual(lk.usecases.map(u => u.docId).sort(), ['DOC-0004', 'DOC-0005']);
  assert.deepEqual(lk.indirect.map(u => [u.docId, u.through]), [['DOC-0006', ['DOC-0005']]]);
  const plain = (await reader('GET', '/api/v1/subjects/S-INV-0001')).body.data.usecases;
  assert.ok(!plain.some(u => u.docId === 'DOC-0006'));
  const indirect = (await reader('GET', '/api/v1/subjects/S-INV-0001?indirect=1')).body.data.usecases;
  assert.ok(indirect.some(u => u.docId === 'DOC-0006' && u.through?.includes('DOC-0005')), JSON.stringify(indirect.map(u => [u.docId, u.through])));

  // 篩選：includes 列包含它的，includedBy 列它包含的；列表摘要
  assert.deepEqual((await reader('GET', '/api/v1/usecases?includes=DOC-0005')).body.data.map(x => x.id), ['DOC-0006']);
  assert.deepEqual((await reader('GET', '/api/v1/usecases?includedBy=DOC-0006')).body.data.map(x => x.id), ['DOC-0005']);
  const brief = (await reader('GET', '/api/v1/usecases?includedBy=DOC-0006')).body.data[0].usecase;
  assert.equal(brief.includedBy, 1);

  // 重複載入不再寫入；用例示例本身不受影響
  const again = await s.admin('POST', '/admin/api/seed/usecases/nesting');
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.data, { child: 'DOC-0005', parent: 'DOC-0006', created: false, withUsecases: [] });
  assert.deepEqual((await s.admin('POST', '/admin/api/seed/usecases')).body.data, { id: 'DOC-0004', created: false, settled: [] });
  const agentKey = await s.keyFor('agent', 'contributor', 'agent-seed');
  assert.equal((await agentKey('POST', '/admin/api/seed/usecases/nesting')).status, 403);
});

test('子用例的狀態：小修直接跟隨，重大修訂和入口結果變了要複核；人和智能體都能確認，管道不行', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const agent = await s.keyFor('agent', 'contributor');
  const pipe = await s.keyFor('pipeline', 'contributor');

  assert.equal((await agent('POST', '/api/v1/usecases/DOC-0006/includes/confirm', {})).body.error.code, 'nothing_to_confirm');

  // 小修：直接跟隨
  await revise(s, 'DOC-0005', { edit: b => b.replace('為訂單選定發貨倉', '為訂單選定發貨倉（按分倉規則）') });
  let st = await stateOf(agent, 'DOC-0006', 'DOC-0005');
  assert.deepEqual([st.state, st.version, st.recorded.version], ['followed', 2, 1]);

  // 重大修訂：〈子用例已變更〉，進智能視圖
  const d = (await s.admin('GET', '/api/v1/docs/DOC-0005')).body.data;
  await s.admin('PUT', '/api/v1/docs/DOC-0005/draft', { etag: d.etag, body: d.body.replace('在選定的倉為訂單預佔庫存', '在選定的倉為訂單預佔庫存，失敗時換倉重試一次') });
  const preview = (await s.admin('POST', '/api/v1/docs/DOC-0005/publish', { dryRun: true, major: true })).body.data;
  assert.deepEqual(preview.includedBy.map(x => [x.id, x.after]), [['DOC-0006', 'changed']]);
  const minorPreview = (await s.admin('POST', '/api/v1/docs/DOC-0005/publish', { dryRun: true, major: false })).body.data;
  assert.deepEqual(minorPreview.includedBy.map(x => [x.id, x.after]), [['DOC-0006', 'followed']]);
  const pub = (await s.admin('POST', '/api/v1/docs/DOC-0005/publish', { major: true, note: '失敗換倉' })).body.data;
  assert.deepEqual(pub.includedBy.map(x => [x.id, x.after]), [['DOC-0006', 'changed']]);
  st = await stateOf(agent, 'DOC-0006', 'DOC-0005');
  assert.deepEqual([st.state, st.version, st.recorded.version], ['changed', 3, 1]);
  assert.deepEqual((await agent('GET', '/api/v1/docs?view=includes-changed')).body.data.map(x => x.id), ['DOC-0006']);
  assert.deepEqual((await agent('GET', '/api/v1/usecases?state=includes-changed')).body.data.map(x => x.id), ['DOC-0006']);
  const card = (await agent('GET', '/api/v1/usecases/DOC-0006/trace?format=md')).body;
  assert.match(card, /子用例已變更/);

  // 管道不能確認；智能體可以，不改版本號，記下確認人
  const denied = await pipe('POST', '/api/v1/usecases/DOC-0006/includes/confirm', {});
  assert.equal(denied.status, 403);
  const ok = await agent('POST', '/api/v1/usecases/DOC-0006/includes/confirm', { note: '換倉重試不影響代客下單' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.data.confirmed, [{ id: 'DOC-0005', from: 1, to: 3 }]);
  assert.equal(ok.body.data.version, 1, '確認不改父用例的版本號');
  assert.equal(ok.body.data.by.kind, 'agent');
  st = await stateOf(agent, 'DOC-0006', 'DOC-0005');
  assert.deepEqual([st.state, st.recorded.version, st.recorded.confirmedBy.kind], ['ok', 3, 'agent']);
  assert.deepEqual((await agent('GET', '/api/v1/docs?view=includes-changed')).body.data, []);
  const hist = (await s.admin('GET', '/api/v1/docs/DOC-0006/history')).body.data;
  assert.ok(JSON.stringify(hist).includes('仍適用'), '提交說明寫明確認');

  // 小修但改了結果（介面）：同樣要複核
  await revise(s, 'DOC-0005', { fields: { result: '選定發貨倉；選定倉的已預佔庫存增加；失敗時返回原因並釋放已預佔的部分' } });
  st = await stateOf(agent, 'DOC-0006', 'DOC-0005');
  assert.equal(st.state, 'changed');
  assert.equal(st.contractChanged, true);

  // 子用例廢止：父用例的包含失效，修訂時體檢報錯
  assert.equal((await s.admin('POST', '/api/v1/docs/DOC-0005/obsolete', { reason: '併入顧客下單' })).status, 200);
  st = await stateOf(agent, 'DOC-0006', 'DOC-0005');
  assert.equal(st.state, 'obsolete');
  const p = (await s.admin('GET', '/api/v1/docs/DOC-0006')).body.data;
  const lint = (await agent('POST', '/api/v1/docs/lint', { id: 'DOC-0006', template: 'TPL-0008', title: p.title, summary: p.summary, fields: p.fields, subjects: p.subjects, body: p.body, phase: 'publish' })).body.data;
  assert.ok(lint.some(x => x.rule === 'U9' && x.level === 'error' && /已廢止/.test(x.message)), JSON.stringify(lint));
  assert.equal((await agent('POST', '/api/v1/usecases/DOC-0006/includes/confirm', { usecases: ['DOC-0005'] })).body.error.code, 'include_broken');
});

test('體檢 U8–U12：循環、包含自己、層數、候選、子流程沒有被包含', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const agent = await s.keyFor('agent', 'contributor');
  const mk = async (title, steps, fields = {}) => {
    const c = await agent('POST', '/api/v1/usecases', { title, domain: 'ORD', summary: title, fields: { actor: '上層用例', entry: '子流程', trigger: '上層用例', goal: title, result: `${title}完成`, ...fields } });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const id = c.body.data.id;
    const w = await agent('PUT', `/api/v1/usecases/${id}/path`, { etag: c.body.data.etag, overview: `${title}：測試用。`, paths: [{ steps }] });
    assert.equal(w.status, 200, JSON.stringify(w.body));
    return id;
  };
  const step = text => ({ system: 'S-ORD-0001', text, mark: '推測' });
  const lintOf = async id => {
    const d = (await agent('GET', `/api/v1/docs/${id}?draft=1`)).body.data || (await agent('GET', `/api/v1/docs/${id}`)).body.data;
    return (await agent('POST', '/api/v1/docs/lint', { id, template: 'TPL-0008', title: d.title, summary: d.summary, fields: d.fields, subjects: d.subjects, body: d.body, phase: 'publish' })).body.data;
  };
  const has = (ps, rule, level) => ps.some(p => p.rule === rule && (!level || p.level === level));

  // 包含自己
  const self = await mk('自己包含自己', [step('甲')]);
  const cur = (await agent('GET', `/api/v1/usecases/${self}/path?draft=1`)).body.data;
  const selfDry = await agent('PUT', `/api/v1/usecases/${self}/path`, { etag: cur.etag, dryRun: true, paths: [{ steps: [step('甲'), { usecase: self, text: '再走一次', mark: '未追蹤' }] }] });
  assert.ok(has(selfDry.body.problems, 'U8', 'error'), JSON.stringify(selfDry.body.problems));
  assert.ok(selfDry.body.data.nesting, 'dryRun 帶包含檢查');

  const publish = async (id, body = {}) => {
    const r = await s.admin('POST', `/api/v1/docs/${id}/publish`, { note: '第一版', ...body });
    return r;
  };

  // 循環：甲包含候選乙（標〈未追蹤〉）並發布；乙再包含甲時循環。一併發布也查得出
  const a = await mk('循環甲', [step('甲')]);
  const b = await mk('循環乙', [step('乙'), { usecase: a, text: '走甲' }]);
  const pa = (await agent('GET', `/api/v1/usecases/${a}/path?draft=1`)).body.data;
  assert.equal((await agent('PUT', `/api/v1/usecases/${a}/path`, { etag: pa.etag, paths: [{ steps: [step('甲'), { usecase: b, text: '走乙', mark: '未追蹤' }] }] })).status, 200);
  const coCycle = await publish(a, { dryRun: true, withUsecases: [b] });
  assert.equal(coCycle.status, 422, JSON.stringify(coCycle.body));
  assert.ok(JSON.stringify(coCycle.body).includes('U8'), JSON.stringify(coCycle.body));
  const pubA = await publish(a);
  assert.equal(pubA.status, 200, JSON.stringify(pubA.body));
  assert.ok(has(await lintOf(b), 'U8', 'error'), '乙包含已發布的甲，甲又包含乙');

  // 層數：已發布的五層鏈，再往上包含一層就是六層，不能發布；五層提醒；兩層不提醒
  let below = await mk('第六層', [step('底')]);
  assert.equal((await publish(below)).status, 200);
  const chain = [below];
  for (const n of [5, 4, 3, 2]) {
    below = await mk(`第${n}層`, [step('前'), { usecase: below, text: `走第${n + 1}層` }]);
    const r = await publish(below);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    chain.unshift(below);
  }
  const top = await mk('第一層', [step('前'), { usecase: chain[0], text: '走第二層' }]);
  assert.ok(has(await lintOf(top), 'U10', 'error'), '六層不能發布');
  assert.equal((await publish(top)).status, 422);
  assert.ok(has(await lintOf(chain[1]), 'U10', 'warning'), '五層提醒');
  assert.ok(!has(await lintOf('DOC-0006'), 'U10'), '兩層不提醒');

  // 包含候選沒標〈未追蹤〉：錯誤；不存在、不是用例
  const cand = await mk('候選', [step('甲')]);
  const p2 = await mk('包含候選', [step('甲'), { usecase: cand, text: '走候選' }]);
  assert.ok((await lintOf(p2)).some(p => p.rule === 'U9' && p.level === 'error' && /還沒有發布/.test(p.message)));
  const p3 = await mk('包含不存在的', [step('甲'), { usecase: 'DOC-0999', text: '走不存在的', mark: '未追蹤' }]);
  assert.ok((await lintOf(p3)).some(p => p.rule === 'U9' && /不存在/.test(p.message)));
  const p4 = await mk('包含口徑定義', [step('甲'), { usecase: 'DOC-0001', text: '走口徑', mark: '未追蹤' }]);
  assert.ok((await lintOf(p4)).some(p => p.rule === 'U9' && /不是用例/.test(p.message)));

  // 子流程沒有被任何用例包含：U12 提醒；發布後進智能視圖（只算已發布的上層用例）
  const orphan = await mk('沒人包含的子流程', [step('甲')]);
  assert.ok(has(await lintOf(orphan), 'U12', 'warning'));
  assert.ok(!has(await lintOf('DOC-0005'), 'U12'));
  assert.equal((await publish(orphan)).status, 200, '提醒不擋發布');
  const views = (await agent('GET', '/api/v1/docs?view=orphan-subflows')).body.data.map(x => x.id);
  assert.ok(views.includes(orphan) && !views.includes('DOC-0005'), JSON.stringify(views));
});

test('抽出為子用例：一次提交建立子用例草稿，本用例改為包含它；一併發布的限制', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const agent = await s.keyFor('agent', 'contributor');
  const c = await agent('POST', '/api/v1/usecases', { title: '門店自提下單', domain: 'ORD', summary: '顧客選擇門店自提。', fields: { actor: '顧客', entry: '接口', trigger: 'POST /order/v1/pickup-orders', goal: '鎖定門店庫存', result: '訂單待支付' } });
  const id = c.body.data.id;
  const steps = [
    { system: 'S-ORD-0001', text: '建立自提訂單', mark: '推測' },
    { system: 'S-INV-0002', text: '確認門店可自提', via: { type: 'http', through: 'POST /alloc/v1/pickup', from: 'S-ORD-0001' }, mark: '推測' },
    { system: 'S-INV-0001', text: '在門店預佔庫存', via: { type: 'http', through: 'POST /inventory/v1/reservations', from: 'S-ORD-0001' }, mark: '推測' },
    { system: 'S-ORD-0001', text: '置為待支付', mark: '推測' }
  ];
  const w = await agent('PUT', `/api/v1/usecases/${id}/path`, { etag: c.body.data.etag, overview: '顧客選擇門店自提：鎖定門店庫存後等待支付。', paths: [{ steps }, { id: '3a', name: '門店缺貨', from: 3, steps: [{ system: 'S-ORD-0001', text: '提示改送貨', mark: '推測' }] }] });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.ok(w.body.data.reuse, '寫路徑的回應帶重用情況');

  assert.equal((await agent('POST', `/api/v1/usecases/${id}/extract`, { path: 'main', from: 2, to: 3 })).body.error.code, 'etag_required');
  const etag = (await agent('GET', `/api/v1/usecases/${id}/path?draft=1`)).body.data.etag;
  const x = await agent('POST', `/api/v1/usecases/${id}/extract`, { etag, path: 'main', from: 2, to: 3, title: '門店自提選倉並預佔', result: '門店庫存已預佔', summary: '確認門店可自提並預佔門店庫存。', trigger: '上層用例的自提訂單' });
  assert.equal(x.status, 201, JSON.stringify(x.body));
  const childId = x.body.data.child.id;
  assert.equal(x.body.data.child.fields.entry, '子流程');

  const parent = (await agent('GET', `/api/v1/docs/${id}?draft=1`)).body.data;
  const main = parent.usecase.paths.find(p => p.key === 'main');
  assert.deepEqual(main.steps.map(s => s.kind === 'include' ? `inc:${s.usecase.id}` : s.text), ['建立自提訂單', `inc:${childId}`, '置為待支付']);
  assert.equal(main.steps[1].mark, 'untraced', '子用例還是候選');
  assert.ok(!parent.usecase.paths.some(p => p.key !== 'main'), '從這幾步分出的分支一起搬走');
  const child = (await agent('GET', `/api/v1/docs/${childId}?draft=1`)).body.data;
  assert.deepEqual(child.usecase.paths[0].steps.map(s => s.text), ['確認門店可自提', '在門店預佔庫存']);
  assert.equal(child.usecase.paths[1].from, 2, '分支的起點重新編號');

  // 一併發布：只能一併發布本版包含的、還沒有發布過的用例
  const notIncluded = await s.admin('POST', `/api/v1/docs/${id}/publish`, { dryRun: true, withUsecases: ['DOC-0004'] });
  assert.equal(notIncluded.status, 400);
  const dry = await s.admin('POST', `/api/v1/docs/${id}/publish`, { dryRun: true, withUsecases: [childId] });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.deepEqual(dry.body.data.withUsecases.map(u => u.id), [childId]);
  const pub = await s.admin('POST', `/api/v1/docs/${id}/publish`, { withUsecases: [childId], note: '第一版' });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.deepEqual(pub.body.data.unmarked, ['主路徑·2']);
  const after = (await agent('GET', `/api/v1/docs/${id}`)).body.data;
  assert.equal(after.usecase.includes[0].state, 'ok');
  assert.equal((await agent('GET', `/api/v1/docs/${childId}`)).body.data.version, 1);
  const d6 = (await s.admin('GET', '/api/v1/docs/DOC-0006')).body.data;
  assert.equal((await s.admin('PUT', '/api/v1/docs/DOC-0006/draft', { etag: d6.etag, body: `${d6.body}\n` })).status, 200);
  const again = await s.admin('POST', '/api/v1/docs/DOC-0006/publish', { dryRun: true, withUsecases: ['DOC-0005'] });
  assert.equal(again.status, 409, '已經發布過的子用例不能一併發布');
  assert.equal(again.body.error.code, 'already_published');

  // 子用例體檢不過：錯誤寫明是哪一篇
  const c2 = await agent('POST', '/api/v1/usecases', { title: '門店自提改送貨', domain: 'ORD', summary: '門店缺貨時改為送貨。', fields: { actor: '顧客', entry: '接口', trigger: 'POST /order/v1/pickup-orders/switch', goal: '改為送貨', result: '訂單改為送貨' } });
  const id2 = c2.body.data.id;
  assert.equal((await agent('PUT', `/api/v1/usecases/${id2}/path`, { etag: c2.body.data.etag, overview: '門店缺貨時改為送貨。', paths: [{ steps: [{ system: 'S-ORD-0001', text: '改為送貨', mark: '推測' }, { system: 'S-INV-0002', text: '確認門店可自提', via: { type: 'http', through: 'POST /alloc/v1/pickup', from: 'S-ORD-0001' }, mark: '推測' }] }] })).status, 200);
  const e2 = (await agent('GET', `/api/v1/usecases/${id2}/path?draft=1`)).body.data.etag;
  const x2 = await agent('POST', `/api/v1/usecases/${id2}/extract`, { etag: e2, path: 'main', from: 2, to: 2, result: '門店可自提' });
  assert.equal(x2.status, 201, JSON.stringify(x2.body));
  const noSummary = await s.admin('POST', `/api/v1/docs/${id2}/publish`, { dryRun: true, withUsecases: [x2.body.data.child.id] });
  assert.equal(noSummary.status, 422, JSON.stringify(noSummary.body));
  assert.equal(noSummary.body.error.usecase, x2.body.data.child.id);
  assert.match(noSummary.body.error.message, new RegExp(`^一併發布的子用例 ${x2.body.data.child.id}：.*摘要`));
});
