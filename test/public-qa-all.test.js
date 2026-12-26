// 對外問答的「全庫」開關（docs/design/public-qa.md §16）：只有管理員能建和看、必須用訪問碼；模型看目錄挑資料、讀全文；
// SQL 換成原文；編號、表名和憑證檢查；其他服務不受影響。
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { purchaseFixture, scriptedModel, FIVE, SQL, LLM_ENV } from './public-qa-all-fixture.js';
import { readingFixture } from './usecase-reading-fixture.js';
import { directory, readItem, hideSecrets, markCode, placeCode, unknownNames } from '../src/services/qa-library.js';
import { normalizeService, defaultService } from '../src/store/qa-services.js';
import { buildPublicPrompt } from '../src/services/public-prompt.js';
import { renderAnswer } from '../web/public-qa/qa.js';
import { renderPublicAnswer } from '../web/assets/public-qa-common.js';

const API = '/api/v1/qa-services';
const PROMPT_V0200 = ['66f1b4ab7d5f4d92', 'dbc8f38dfec7f678', 'fd6d9557a1415ca5'];
const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body.data; };
const createAll = async (s, extra = {}) => ok(await s.admin('POST', API, { name: '全庫問答', slug: 'all', scope: { all: true }, ...extra }));

async function setup(script = FIVE, opts = {}) {
  const model = scriptedModel(script, opts);
  const s = await startServer({ env: { PUBLIC_QA_PORT: '0', ...LLM_ENV }, fetchImpl: model.fetchImpl });
  const docs = await purchaseFixture(s);
  const svc = await createAll(s);
  const trial = async (question, extra = {}) => ok(await s.admin('POST', `${API}/${svc.id}/trial`, { question, ...extra })).results[0].current;
  return { s, docs, svc, model, trial };
}

test('代碼原文：模型寫標記，系統換成原文方框；模型自己寫的代碼註明不是原文；頁面照樣轉義', () => {
  const codes = [{ from: '甲 › 詳細說明 · v1', code: 'SELECT 1\n\n-- 空行保留' }];
  const text = placeCode(markCode('1. 先看\n2. 用這段 [[CODE-1]]。\n3. 完成 [[CODE-9]]\n[[CODE-1]]', codes, '模型寫的'), codes);
  assert.equal(text, '1. 先看\n2. 用這段。\n\n``` 甲 › 詳細說明 · v1\nSELECT 1\n\n-- 空行保留\n```\n\n3. 完成', '同一段只放一次，不存在的編號去掉');
  for (const render of [renderAnswer, renderPublicAnswer]) {
    const html = render(text);
    assert.ok(html.includes('SELECT 1\n\n-- 空行保留'), html);
    assert.match(html, /<ol start="3"><li>完成<\/li>/, '代碼後面的步驟接著數');
  }
  // 模型抄了原文（空白不同）→ 換回原文；自己寫的 → 註明
  const mine = placeCode(markCode('```sql\nselect  1 -- 空行保留\n```\n\n```sql\nDELETE FROM t <b>\n```', codes, '模型寫的'), codes);
  assert.ok(mine.includes('``` 甲 › 詳細說明 · v1\nSELECT 1'), mine);
  assert.ok(mine.includes('``` 模型寫的\nDELETE FROM t <b>'), mine);
  assert.match(renderAnswer(mine), /<figcaption>模型寫的<\/figcaption><pre tabindex="0"><code>DELETE FROM t &lt;b&gt;/);
  // 其他服務的答案裡沒有「``` 空格 出處」這種寫法，排版和以前一樣
  assert.equal(renderAnswer('```sql\nSELECT 1\n```'), '<p>```sql<br>SELECT 1<br>```</p>');
  assert.equal(renderAnswer('3. 三\n4. 四'), '<ol><li>三</li><li>四</li></ol>');
});

test('憑證和名稱：疑似密碼的行去掉，其餘原樣；沒讀到過的編號和表名挑得出來', () => {
  const pem = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEabc', '-----END RSA PRIVATE KEY-----'].join('\n');
  const out = hideSecrets(`第一行\npassword=abc12345x\n${pem}\n最後一行`);
  assert.ok(!/abc12345x|MIIEabc/.test(out), out);
  assert.match(out, /^第一行\n.+\n.+\n最後一行$/);
  assert.equal(hideSecrets('單號 123456789012345678，電話 13912345678'), '單號 123456789012345678，電話 13912345678');
  const known = 'DOC-0001 purchase_param 有 lead_days；ApplyService.create';
  assert.deepEqual(unknownNames('DOC-0001、purchase_param.lead_days、ApplyService.create、v1.0', known), []);
  assert.deepEqual(unknownNames('DOC-0009 和 stock_real.qty', known), ['DOC-0009', 'stock_real.qty']);
});

test('目錄和全文：草稿、修改草稿、用例、設計文檔、客體、CSV 都在；全文不截短，狀態寫明', async () => {
  const s = await startServer();
  try {
    const d = await purchaseFixture(s);
    const uc = await readingFixture(s);
    const st = s.srv.ctx.store;
    const dir = directory(st);
    const lineOf = id => dir.split('\n').find(l => l.startsWith(`${id}｜`)) || '';
    assert.match(lineOf(d.draft), /｜文檔｜草稿｜採購\/採購退貨流程｜採購退貨怎麼走$/);
    assert.match(lineOf(d.flow), /已發布，另有修改草稿/);
    assert.match(lineOf(uc.main), /｜用例｜/);
    assert.match(lineOf(d.stock), /可售庫存/);
    assert.match(lineOf(d.file), /採購單清單\.csv｜最近的採購單/);
    assert.ok(dir.includes('inventory.sku_stock'), '表和字段在目錄裡');

    const codes = [];
    const [qty] = await readItem(st, d.qty, { codes });
    assert.ok(qty.material.text.includes(`[[CODE-1]]\n\`\`\`sql\n${SQL}\n\`\`\``), 'SQL 前面有標記，內容一字不差');
    assert.deepEqual(codes, [{ from: '建議採購量計算邏輯 › 詳細說明 · v1', code: SQL }]);
    assert.ok(qty.material.text.includes('可售庫存（S-INV-0012）'), '[[編號]] 補上名稱');
    const flow = await readItem(st, d.flow);
    assert.deepEqual(flow.map(x => [x.material.id, x.material.status]), [[d.flow, '已發布'], [`${d.flow}-draft`, '修改草稿']]);
    assert.ok(!flow[0].material.text.includes('財務') && flow[1].material.text.includes('財務'));
    assert.match((await readItem(st, d.design))[0].material.text, /replenish_task\.task_no/, '設計文檔的「數據與接口」也給');
    const [main] = await readItem(st, uc.main);
    assert.ok(['ApplyService.create', 'WaitService.schedule', '前置條件', '兩次超時'].every(x => main.material.text.includes(x)), '用例：步驟、子用例的代碼位置、場景和其餘章節都在');
    const [stock] = await readItem(st, d.stock);
    assert.match(stock.material.text, /inventory\.sku_stock\.available_qty/);
    assert.match(stock.material.text, /A-0001/);
    const [csv] = await readItem(st, d.file, { question: '南風五金的採購單' });
    assert.match(csv.material.text, /一共 1000 行，這裡只有和問題最對得上的 200 行，沒有給全/);
    assert.ok(csv.material.text.includes('PO-10901,南風五金,900'));
    assert.deepEqual(await readItem(st, 'DOC-9999'), []);
    // 在 Git 裡直接寫進去的密碼：不給模型
    st.docs.docs.get(d.design).pub.body += '\n連接 mysql://app:Passw0rd1@db.example.com/x\n';
    assert.ok(!(await readItem(st, d.design))[0].material.text.includes('Passw0rd1'));
  } finally { await s.close(); }
});

test('五個問題、追問 SQL、庫裡沒有的問題：在真實的對外頁面接口上走一遍', async () => {
  const { s, docs, svc, model } = await setup(FIVE, { rewrite: q => (q === '把 SQL 給我看' ? '把建議採購量的 SQL 給我看' : q) });
  try {
    assert.deepEqual([svc.access.mode, svc.access.retentionDays, svc.answer.length, svc.answer.recordGaps, svc.languageStatus['zh-TW'].texts.disclaimer], ['code', 365, 800, false, '回答由 AI 根據知識庫整理，重要的決定請核對原文。']);
    // 上線前檢查：不用挑內容，也不用填聯繫方式
    let check = ok(await s.admin('GET', `${API}/${svc.id}/launch-check`));
    assert.deepEqual(check.problems.map(p => p.code).sort(), ['code_missing', 'not_tried']);
    ok(await s.admin('POST', `${API}/${svc.id}/trial`, { question: '幫我查下調撥單的流程' }));
    const code = ok(await s.admin('PUT', `${API}/${svc.id}/access`, { regenerate: true, perIpPerMinute: 60 })).code;
    assert.ok(code.length >= 8);
    ok(await s.admin('POST', `${API}/${svc.id}/status`, { status: '上線' }));

    const page = `http://127.0.0.1:${s.srv.ctx.publicQa.port}/all`;
    const post = async (p, body, cookie = '') => { const r = await fetch(page + p, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) }); return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], body: await r.json() }; };
    assert.equal((await post('/ask', { question: '普通採購單' })).status, 401, '沒有訪問碼問不了');
    const { cookie } = await post('/code', { code });
    const ask = async (question, session = 'session-0001') => { const r = await post('/ask', { question, session, lang: 'zh-TW' }, cookie); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.data; };

    let a = await ask('幫我查下某某採購單的採購流程', 'session-a001');
    assert.equal(a.result, 'answered', '「幫我查」不當成問實時數據');
    assert.match(a.answer, /4\. 倉庫收貨、質檢、上架/);
    assert.deepEqual(a.sources, ['《普通採購單流程》']);
    a = await ask('幫我查下調撥單的流程', 'session-a002');
    assert.deepEqual(a.sources, ['《跨倉調撥作業 SOP》（草稿）'], '引用草稿要寫明');
    a = await ask('請問採購單和調撥單是什麼關係', 'session-a003');
    assert.match(a.answer, /replenish_task\.task_no/, '可以說表名');
    const third = model.calls.filter(c => c.input.materials).slice(-3);
    assert.deepEqual(third.map(c => [c.input.left, c.input.materials.length]), [[3, 0], [2, 1], [1, 4]], '不夠再挑一輪；修改草稿也給');
    a = await ask('採購單的量是怎麼算出來');
    assert.match(a.answer, /箱規向上取整/);
    a = await ask('把 SQL 給我看');
    assert.ok(a.answer.includes(`\`\`\` 建議採購量計算邏輯 › 詳細說明 · v1\n${SQL}\n\`\`\``), 'SQL 和原文一字不差');
    const follow = model.calls.at(-1).input;
    assert.equal(follow.rewritten, '把建議採購量的 SQL 給我看');
    assert.deepEqual(follow.history.map(h => h.used), [[docs.qty]], '追問帶上前一題看過的資料');
    a = await ask('再給一次 SQL');
    assert.ok(!model.calls.at(-1).input.history.at(-1).a.includes('SELECT'), '歷史裡不重複帶整段 SQL');
    a = await ask('幫我查詢庫存情況', 'session-a005');
    assert.equal(a.result, 'realtime');
    assert.match(a.answer, /inventory\.sku_stock\.available_qty/, '說明到哪裡查');
    assert.deepEqual(a.sources, ['可售庫存']);
    a = await ask('單號 123456789012345678 的年假怎麼請', 'session-a006');
    assert.equal(a.result, 'unanswerable');
    assert.deepEqual(a.sources, []);

    const records = ok(await s.admin('GET', `${API}/${svc.id}/records`));
    assert.equal(records.length, 8);
    assert.equal(records[0].question, '單號 123456789012345678 的年假怎麼請', '長單號不遮');
    assert.equal(ok(await s.admin('GET', '/api/v1/gaps')).filter(g => g.source === '對外').length, 0, '不自動記知識缺口');
  } finally { await s.close(); }
});

test('答案檢查：編造的編號或表名先讓模型改一次，還有就寫明；讀不完的資料寫明沒有放全；模型失敗時寫明原因', async () => {
  let mode = 'fix';
  const script = [
    { when: /編造/, read: [['普通採購單流程']], answer: (m, messages) => ({ answered: true, answer: mode === 'fix' && messages.length > 2 ? '看 purchase_param。' : '看 stock_fake.qty 和 DOC-9999。', sources: ['DOC-9999'] }) },
    { when: /一直挑/, read: [['普通採購單流程'], ['缺貨補貨設計'], ['建議採購量計算邏輯']], answer: m => ({ answered: true, answer: `讀了 ${Object.keys(m).length} 份。`, sources: [] }) },
    { when: /亂挑/, read: [['DOC-9999', '沒有這一篇']], answer: () => ({ answered: false, answer: '沒有找到。', sources: [] }) },
    { when: /不守格式/, read: [['普通採購單流程']], answer: () => '{"answered": true' }
  ];
  const { s, svc, model, trial } = await setup(script);
  try {
    // purchase_param 只在另一篇裡，這次沒有讀：仍然算沒有出處
    let x = await trial('編造一下');
    assert.equal(x.internal.check.retried, true);
    assert.match(x.public.answer, /看 purchase_param。\n\n（這些名稱在讀過的資料裡沒有找到，用之前請先核對：purchase_param）/);
    mode = 'keep';
    x = await trial('編造一下');
    assert.equal(x.internal.check.passed, false);
    assert.match(x.public.answer, /請先核對：DOC-9999、stock_fake\.qty/);
    assert.deepEqual(x.public.sources, ['《普通採購單流程》', '《普通採購單流程》（修改草稿）'], '寫錯的出處不算，列出實際讀過的');
    x = await trial('一直挑');
    assert.match(x.public.answer, /讀了 4 份/, '最多三輪，第四次一定要回答');
    assert.equal(model.calls.at(-1).input.left, 0);
    x = await trial('亂挑');
    assert.equal(x.public.result, 'unanswerable');
    x = await trial('不守格式');
    assert.match(x.public.answer, /^這次沒有答成：/);
    assert.equal(x.internal.composer.reason, 'model_error');
    const engine = ok(await s.admin('GET', `${API}/${svc.id}/engine`));
    assert.deepEqual([engine.state, engine.uses], ['failing', 'none'], '沒有規則頂替');
  } finally { await s.close(); }
});

test('權限：只有管理員能建、看、試問和讀記錄；不能改成公開，訪問碼至少 8 個字元，開關建好後不能改；其他服務照舊', async () => {
  const { s, svc } = await setup();
  try {
    const key = async (kind, role, scopes) => { const secret = ok(await s.admin('POST', '/admin/api/keys', { name: `${kind}-${role}`, kind, role, scopes })).secret; return (m, p, b) => s.call(m, p, b, { authorization: `Bearer ${secret}` }); };
    const owner = await key('human', 'owner', []);
    const manager = await key('agent', 'contributor', ['qa:read', 'qa:manage', 'qa:confirm']);
    const normal = ok(await s.admin('POST', API, { name: '門店', slug: 'store' }));
    assert.equal(normal.scope.all, false);
    for (const call of [owner, manager]) {
      assert.deepEqual((await call('GET', API)).body.data.map(x => x.id), [normal.id], '列表裡看不到');
      for (const [m, p, b] of [['GET', ''], ['GET', '/records'], ['GET', '/stats'], ['GET', '/prompt'], ['GET', '/launch-check'], ['GET', '/engine'], ['POST', '/trial', { question: '調撥單的流程' }], ['PATCH', '', { name: 'x', etag: svc.etag }], ['PUT', '/access', { regenerate: true }], ['POST', '/status', { status: '上線' }], ['DELETE', '']]) {
        const r = await call(m, `${API}/${svc.id}${p}`, b);
        assert.equal(r.status, 403, `${m} ${p} ${JSON.stringify(r.body)}`);
        assert.equal(r.body.error.code, 'admin_only');
      }
      assert.equal((await call('GET', `${API}/${normal.id}`)).status, 200);
    }
    assert.equal((await s.call('GET', `${API}/${svc.id}`)).status, 401);
    assert.equal((await manager('POST', API, { name: 'x', slug: 'xyz', scope: { all: true } })).body.error.code, 'admin_only');
    assert.deepEqual(ok(await manager('GET', `${API}/membership?ids=DOC-0001`))['DOC-0001'], [], '文檔頁不寫它在全庫服務裡');

    // 管理員自己也不能放開
    const etagOf = async id => ok(await s.admin('GET', `${API}/${id}`)).etag;
    assert.equal((await s.admin('PUT', `${API}/${svc.id}/access`, { mode: 'public' })).body.error.code, 'scope_all_needs_code');
    assert.equal((await s.admin('POST', API, { name: 'x', slug: 'xyz', scope: { all: true }, access: { mode: 'public' } })).status, 400);
    assert.equal((await s.admin('PUT', `${API}/${svc.id}/access`, { code: 'abc123' })).status, 400);
    assert.equal((await s.admin('POST', API, { name: 'x', slug: 'xyz', scope: { all: true }, access: { code: 'abc123' } })).status, 400);
    assert.equal((await s.admin('PATCH', `${API}/${svc.id}`, { scope: { all: false }, etag: await etagOf(svc.id) })).body.error.code, 'scope_all_fixed');
    assert.equal((await s.admin('PATCH', `${API}/${normal.id}`, { scope: { all: true }, etag: normal.etag })).body.error.code, 'scope_all_fixed');
    assert.equal((await s.admin('PATCH', `${API}/${svc.id}`, { answer: { length: 2000 }, etag: await etagOf(svc.id) })).status, 200);
    assert.equal((await s.admin('PATCH', `${API}/${normal.id}`, { answer: { length: 2000 }, etag: normal.etag })).status, 400, '其他服務的長度上限不變');
    // 在 Git 裡把訪問方式改成公開：載入時改回訪問碼
    const raw = { ...defaultService(), id: 'SVC-0009', name: 'x', slug: 'xyz' };
    assert.equal(normalizeService({ ...structuredClone(raw), scope: { all: true }, access: { mode: 'public' } }).access.mode, 'code');
    assert.equal(normalizeService({ ...structuredClone(raw), access: { mode: 'public' } }).access.mode, 'public');
  } finally { await s.close(); }
});

test('提示詞：全庫版三種語言都說清楚怎麼挑、怎麼放代碼；其他服務的提示詞一個字都沒變', () => {
  const svc = { ...defaultService(), id: 'SVC-0001', name: '門店庫存問答', slug: 'stock' };
  const all = { ...structuredClone(svc), scope: { ...svc.scope, all: true } };
  // 沒有開「全庫」的服務：v0.20.0 的提示詞版本
  assert.deepEqual(['zh-TW', 'zh-CN', 'en'].map(l => buildPublicPrompt(svc, svc.prompt, l).version), PROMPT_V0200);
  for (const l of ['zh-TW', 'zh-CN', 'en']) {
    const p = buildPublicPrompt(all, all.prompt, l);
    assert.ok(['"read"', '[[CODE-n]]', 'left', '"sources"', 'realtime'].every(x => p.system.includes(x)), l);
    assert.ok(!/\{(頁面標題|受眾|答案長度|页面标题|受众|答案长度|title|audience|length)\}/.test(p.system), l);
  }
});
