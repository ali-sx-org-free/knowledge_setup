// 對外問答的語言和模型狀態（docs/design/public-qa.md §7.4、§8）：
// 三種語言各用各的文字和答案、簡體和英文提問找得到繁體資料、模型出錯時怎麼處理和怎麼說明、挑內容、翻譯。
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { LlmClient } from '../src/services/llm.js';
import { fold, hasHan, toScript, textFor, languageOk } from '../src/services/qa-lang.js';
import { fieldText, pageTexts, readyLanguages } from '../src/services/qa-page.js';
import { blockedHits } from '../src/services/qa-scope.js';
import { buildPublicPrompt } from '../src/services/public-prompt.js';
import { defaultService, normalizeService, mergeService, LEGACY_DISCLAIMER } from '../src/store/qa-services.js';

const LLM_ENV = { OPENROUTER_API_KEY: 'sk-or-test', OPENROUTER_BASE_URL: 'https://openrouter.test/api/v1', OPENROUTER_MODEL: 'test/model' };
const TRAD = /[們個這裡來對開內問還說後過請點實會當時應該無觀頁設語測庫數據賣倉]/;
const EN = { 可售庫存: 'Available-to-sell stock', 庫存口徑定義: 'Stock definitions', 庫存小幫手: 'Stock helper', '客服電話 400-000-0000': 'Support: 400-000-0000', '可售庫存是什麼意思？': 'What does available-to-sell stock mean?' };

/** 假模型：按請求的種類回答；mode 決定出什麼錯。calls 記下每次請求。 */
function fakeLlm() {
  const m = { mode: 'ok', calls: [] };
  m.fetch = async (url, init) => {
    if (!String(url).startsWith('https://openrouter.test/')) return fetch(url, init);
    const body = JSON.parse(init.body);
    m.calls.push(body);
    const send = (status, o) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    const say = (content, finish = 'stop') => send(200, { model: body.model, choices: [{ finish_reason: finish, message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    if (m.mode === '401') return send(401, { error: { message: 'No auth credentials found' } });
    if (m.mode === '200err') return send(200, { error: { code: 503, message: 'Provider returned error' } });
    const sys = body.messages[0].content;
    const user = JSON.parse(body.messages[1].content);
    const en = /English/.test(sys);
    if (user.texts) return say(JSON.stringify({ texts: user.texts.map(t => (en ? EN[t] || 'Translated' : t)) }));
    if (user.names) return say(JSON.stringify({ names: /sell/i.test(user.question) ? user.names.filter(n => n === '可售庫存') : [] }));
    if (user.history && !user.materials) return say(JSON.stringify({ question: user.question }));
    if (m.mode === 'trunc' && body.max_tokens < 2000) return say('{"answered": true, "answer": "可售', 'length');
    if (m.mode === 'text') return say('可售庫存就是現在能賣的貨。');
    if (m.mode === 'empty') return say('');
    if (m.mode === 'wronglang' && body.messages.length <= 2) return say(JSON.stringify({ answered: true, answer: '可售庫存就是現在能賣的貨。', sources: [1] }));
    return say(JSON.stringify({ answered: true, answer: en ? 'It is the stock a store can sell right now.' : '可售庫存就是現在能賣的貨。', sources: [1] }));
  };
  return m;
}

async function setup({ env = LLM_ENV } = {}) {
  const llm = fakeLlm();
  const s = await startServer({ env: { PUBLIC_QA_PORT: '0', ...env }, fetchImpl: llm.fetch });
  await s.admin('POST', '/admin/api/seed');
  const created = await s.admin('POST', '/api/v1/qa-services', { name: '庫存小幫手', slug: 'stock', page: { suggestions: ['可售庫存是什麼意思？'], contact: '客服電話 400-000-0000' }, scope: { docs: { tags: [], include: ['DOC-0001'] }, subjects: { tags: [], include: ['S-INV-0012'] } } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  const url = `/api/v1/qa-services/${id}`;
  const items = (await s.admin('GET', `${url}/scope`)).body.data.items.filter(i => i.state === '待確認').map(i => ({ id: i.id, reviewVersion: i.reviewVersion }));
  assert.equal(items.length, 2);
  assert.equal((await s.admin('POST', `${url}/scope/confirm`, { items })).status, 200);
  const trial = async (question, lang = 'zh-TW', extra = {}) => {
    const r = await s.admin('POST', `${url}/trial`, { question, lang, ...extra });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.data.results[0].current;
  };
  const patch = async body => s.admin('PATCH', url, { ...body, etag: (await s.admin('GET', url)).body.data.etag });
  return { s, id, url, llm, trial, patch, pub: `http://127.0.0.1:${s.srv.ctx.publicQa.port}` };
}

test('語言工具：比較時不分繁簡大小寫；轉換保留原來就對的字；需要翻譯時不硬轉；判斷答案是不是所選的語言', () => {
  assert.equal(fold('可售庫存 ATP'), fold('可售库存 atp'));
  assert.equal(toScript('库存', 'zh-TW'), '庫存');
  assert.equal(toScript('庫存', 'zh-CN'), '库存');
  assert.equal(toScript('台北倉', 'zh-TW'), '台北倉', '已經是繁體的不動');
  assert.equal(textFor('庫存', 'zh-TW', 'zh-CN'), '库存');
  assert.equal(textFor('庫存', 'zh-TW', 'en'), null, '中文到英文要翻譯');
  assert.equal(textFor('400-000-0000', 'zh-TW', 'en'), '400-000-0000', '沒有文字的電話可以直接用');
  assert.ok(languageOk('It is the stock you can sell.', 'en'));
  assert.ok(!languageOk('可售庫存就是能賣的貨。', 'en'));
  assert.ok(!languageOk('It is the stock you can sell right now in a store.', 'zh-TW'));
  assert.deepEqual(blockedHits(['天眼系統'], '数据来自天眼系统。'), ['天眼系統'], '屏蔽詞填繁體，簡體的內容也攔');
});

test('頁面文字：每種語言各取各的；中文互相轉換，英文沒填就不提供，不拿中文頂替', () => {
  const svc = normalizeService({ ...defaultService(), id: 'SVC-0001', name: '庫存小幫手', slug: 'stock' });
  svc.page.contact = '客服電話 400-000-0000';
  svc.page.suggestions = ['可售庫存是什麼？'];
  const cn = pageTexts(svc, 'zh-CN');
  assert.equal(cn.title, '库存小帮手');
  assert.equal(cn.contact, '客服电话 400-000-0000');
  assert.deepEqual(cn.suggestions, ['可售库存是什么？']);
  assert.ok(!TRAD.test(JSON.stringify([cn.title, cn.welcome, cn.disclaimer, cn.suggestions, cn.contact, cn.unanswerable, cn.realtime])));
  const en = pageTexts(svc, 'en');
  assert.deepEqual(en.missing.sort(), ['contact', 'suggestions', 'title']);
  assert.equal(en.ready, false);
  assert.equal(en.title, '');
  assert.ok(!hasHan(en.welcome) && !hasHan(en.disclaimer));
  assert.deepEqual(readyLanguages(svc), ['zh-TW', 'zh-CN']);
  const filled = mergeService(svc, { page: { translations: { en: { title: 'Stock helper', contact: 'Support: 400' } } } }, null);
  assert.deepEqual(readyLanguages(filled), ['zh-TW', 'zh-CN', 'en']);
  assert.equal(fieldText(filled, 'title', 'en').value, 'Stock helper');
  // 換預設語言時，兩邊的文字對調，不會丟
  const swapped = mergeService(filled, { page: { defaultLanguage: 'en' } }, null);
  assert.equal(swapped.page.title, 'Stock helper');
  assert.equal(fieldText(swapped, 'contact', 'zh-TW').value, '客服電話 400-000-0000');
  assert.equal(fieldText(swapped, 'contact', 'zh-CN').value, '客服电话 400-000-0000');
  // 早期版本寫進服務裡的內置聲明當成沒填，英文頁面用英文的
  const old = normalizeService({ ...defaultService(), id: 'SVC-0002', name: 'x', page: { ...defaultService().page, disclaimer: LEGACY_DISCLAIMER } });
  assert.equal(old.page.disclaimer, '');
  assert.ok(!hasHan(pageTexts(old, 'en').disclaimer));
  // 英文的提示詞裡不夾中文說明
  assert.ok(!hasHan(buildPublicPrompt(filled, filled.prompt, 'en').system));
});

test('三種語言提問：都找得到繁體寫的資料，答案、來源、材料只用所選的語言；寫錯語言時讓模型重答', async () => {
  const { s, trial, llm } = await setup();
  try {
    const tw = await trial('可售庫存是什麼意思？');
    assert.equal(tw.internal.result, '已回答');
    assert.equal(tw.internal.composer.model, 'test/model');
    const cn = await trial('可售库存是什么意思？', 'zh-CN');
    assert.equal(cn.internal.result, '已回答', JSON.stringify(cn.internal.composer));
    assert.ok(!TRAD.test(cn.public.answer + cn.public.sources.join('')), cn.public.answer);
    const sent = JSON.parse(llm.calls.at(-1).messages[1].content);
    assert.ok(!TRAD.test(JSON.stringify(sent.materials)), '交給模型的材料也先轉成簡體');
    llm.calls.length = 0;
    const en = await trial('What can a store sell?', 'en');
    assert.equal(en.internal.result, '已回答', JSON.stringify(en.internal.composer));
    assert.ok(!hasHan(en.public.answer + en.public.sources.join('')));
    assert.deepEqual(en.public.sources, ['Available-to-sell stock'], '來源名稱用英文');
    assert.ok(llm.calls.some(c => JSON.parse(c.messages[1].content).names), '按字面找不到時請模型從公開的名稱裡挑');
    // 沒點名主體，按知識的內容找
    const fact = await trial('預佔未支付會釋放嗎？');
    assert.ok(fact.internal.materials.some(m => /30 分鐘/.test(m.text)), JSON.stringify(fact.internal.materials));
    llm.mode = 'wronglang';
    const again = await trial('What can a store sell?', 'en');
    assert.equal(again.internal.check.retried, true);
    assert.deepEqual(again.internal.check.hits, ['lang']);
    assert.ok(!hasHan(again.public.answer));
  } finally { await s.close(); }
});

test('模型輸出被截斷、不是 JSON 時照樣用得上；真的失敗時改用規則並寫明原因，後台狀態跟著變', async () => {
  const { s, url, trial, llm } = await setup();
  const engine = async () => (await s.admin('GET', `${url}/engine`)).body.data;
  try {
    let e = await engine();
    assert.equal(e.state, 'untested');
    assert.equal(e.model, 'test/model');
    assert.equal(e.modelFrom, 'settings');
    for (const mode of ['trunc', 'text']) {
      llm.mode = mode;
      const x = await trial('可售庫存是什麼意思？');
      assert.equal(x.internal.composer.type, 'openrouter', `${mode}: ${JSON.stringify(x.internal.composer)}`);
    }
    assert.equal((await engine()).state, 'ok');
    for (const [mode, re] of [['401', /No auth credentials/], ['200err', /Provider returned error/], ['empty', /空內容/]]) {
      llm.mode = mode;
      const x = await trial('可售庫存是什麼意思？');
      assert.equal(x.internal.result, '已回答', '規則模板頂上');
      assert.equal(x.internal.composer.type, 'template');
      assert.equal(x.internal.composer.fallback, true);
      assert.match(x.internal.composer.error, re);
    }
    e = await engine();
    assert.equal(e.state, 'failing');
    assert.equal(e.uses, 'template');
    const check = (await s.admin('GET', `${url}/launch-check`)).body.data;
    assert.ok(check.hints.some(h => h.code === 'llm_failing'));
    // 英文提問、資料是中文，沒有模型就翻譯不了：不照抄中文
    const en = await trial('可售庫存?', 'en');
    assert.equal(en.internal.result, '答不了');
    assert.equal(en.internal.composer.language, true);
    assert.ok(!hasHan(en.public.answer));
    let r = await s.admin('POST', `${url}/engine/test`, {});
    assert.equal(r.body.data.ok, false);
    llm.mode = 'ok';
    r = await s.admin('POST', `${url}/engine/test`, {});
    assert.equal(r.body.data.ok, true);
    assert.equal(r.body.data.engine.state, 'ok');
    r = await s.admin('POST', `${url}/engine/test`, { model: 'other/model' });
    assert.equal(r.body.data.model, 'other/model', '可以先測還沒保存的模型');
    // 打招呼不調用模型，也不算答不了
    llm.calls.length = 0;
    const hi = await trial('你好');
    assert.equal(hi.internal.composer.reason, 'greeting');
    assert.equal(llm.calls.length, 0);
  } finally { await s.close(); }
});

test('沒有填 API Key：狀態是 off，試問寫明沒用模型；測試和翻譯返回說明', async () => {
  const { s, url, trial } = await setup({ env: {} });
  try {
    const e = (await s.admin('GET', `${url}/engine`)).body.data;
    assert.equal(e.state, 'off');
    assert.equal(e.uses, 'template');
    const x = await trial('可售庫存是什麼意思？');
    assert.equal(x.internal.composer.reason, 'not_configured');
    let r = await s.admin('POST', `${url}/engine/test`, {});
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'llm_not_configured');
    r = await s.admin('POST', `${url}/translate`, { lang: 'en' });
    assert.equal(r.body.error.code, 'llm_not_configured');
    r = await s.admin('POST', `${url}/translate`, { lang: 'zh-CN' });
    assert.equal(r.status, 200, '繁簡轉換不需要模型');
    assert.equal(r.body.data.texts.title, '库存小帮手');
    assert.equal(r.body.data.byModel, false);
  } finally { await s.close(); }
});

test('對外頁面：只提供文字齊全的語言，每種語言的文字各自一份；補齊英文後才能選英文', async () => {
  const { s, url, trial, patch, pub } = await setup();
  const get = async (p, headers = {}) => { const r = await fetch(pub + p, { headers }); return { status: r.status, text: await r.text() }; };
  const config = async () => JSON.parse((await get('/stock/config')).text);
  try {
    await trial('可售庫存是什麼意思？');
    await s.admin('PUT', `${url}/access`, { mode: 'public' });
    assert.equal((await s.admin('POST', `${url}/status`, { status: '上線' })).status, 200);
    let c = await config();
    const data = x => x.data || x;
    assert.deepEqual(data(c).languages, ['zh-TW', 'zh-CN']);
    assert.deepEqual(Object.keys(data(c).texts), ['zh-TW', 'zh-CN']);
    assert.ok(!TRAD.test(JSON.stringify(data(c).texts['zh-CN'])), JSON.stringify(data(c).texts['zh-CN']));
    const draft = (await s.admin('POST', `${url}/translate`, { lang: 'en' })).body.data;
    assert.equal(draft.byModel, true);
    assert.equal(draft.texts.title, 'Stock helper');
    assert.deepEqual(data(await config()).languages, ['zh-TW', 'zh-CN'], '翻譯只是草稿，不保存');
    const saved = await patch({ page: { translations: { en: draft.texts } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.languageStatus.en.offered, true);
    c = await config();
    assert.deepEqual(data(c).languages, ['zh-TW', 'zh-CN', 'en']);
    assert.ok(!hasHan(JSON.stringify(data(c).texts.en)), JSON.stringify(data(c).texts.en));
    // 打不開的地址：提示只用對方瀏覽器的語言
    const en404 = await get('/nothing', { 'accept-language': 'en-US' });
    assert.equal(en404.status, 404);
    assert.ok(!hasHan(en404.text));
    const cn404 = await get('/nothing', { 'accept-language': 'zh-CN' });
    assert.ok(hasHan(cn404.text) && !TRAD.test(cn404.text));
  } finally { await s.close(); }
});

test('挑內容：列出現有文檔和主體、能不能用和原因；選項來自現有的標籤、文件夾、模板；沒有可公開內容的不進待批准', async () => {
  const { s, url, patch } = await setup();
  try {
    let r = await s.admin('GET', `${url}/candidates?kind=subject&limit=100`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const rows = r.body.data;
    assert.equal(rows.find(x => x.id === 'S-INV-0012').inScope, true);
    const firstBad = rows.findIndex(x => !x.usable);
    assert.ok(firstBad > 0 && rows.slice(firstBad).every(x => !x.usable), '能用的排前面');
    assert.ok(rows.filter(x => !x.usable).every(x => x.reason || x.lint.length), '不能用的都有原因');
    r = await s.admin('GET', `${url}/candidates?kind=subject&q=${encodeURIComponent('可售库存')}`);
    assert.ok(r.body.data.some(x => x.id === 'S-INV-0012'), '用簡體也搜得到');
    r = await s.admin('GET', `${url}/candidates?kind=nope`);
    assert.equal(r.status, 400);
    const o = (await s.admin('GET', '/api/v1/qa-services/options')).body.data;
    assert.ok(o.folders.length && o.templates.length && o.templates.every(x => Array.isArray(x.sections)));
    // 沒有已確認知識的主體：直接標明用不上，不佔著待批准
    const none = rows.find(x => !x.usable && !x.inScope);
    r = await patch({ scope: { subjects: { include: ['S-INV-0012', none.id] } } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const item = (await s.admin('GET', `${url}/scope`)).body.data.items.find(i => i.id === none.id);
    assert.equal(item.state, '不會用到');
    assert.ok(item.reason);
    // 「事實」不是知識的種類
    r = await patch({ scope: { subjects: { assertionTypes: ['定義', '屬性'] } } });
    assert.equal(r.status, 200);
    r = await patch({ scope: { subjects: { assertionTypes: ['事實'] } } });
    assert.equal(r.status, 400);
  } finally { await s.close(); }
});

test('換成其他模型服務（例如 DeepSeek）：對外問答關掉先思考，免得字數被思考用完；錯誤寫明是哪個服務', async () => {
  const run = async (baseUrl, think) => {
    let sent;
    const client = new LlmClient({
      settings: { section: () => ({ apiKey: 'sk-test', baseUrl, model: 'm' }), value: () => null },
      fetchImpl: async (url, init) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 }); }
    });
    const error = await client.chat({ messages: [], think }).then(() => null, e => e.message);
    return { sent, error };
  };
  const ds = await run('https://api.deepseek.com', false);
  assert.deepEqual(ds.sent.thinking, { type: 'disabled' });
  assert.match(ds.error, /^api\.deepseek\.com 返回 401：bad key/);
  assert.equal((await run('https://api.deepseek.com/v1', true)).sent.thinking, undefined, '其他功能照模型的預設');
  const or = await run('https://openrouter.ai/api/v1', false);
  assert.equal(or.sent.thinking, undefined, '其他服務不傳這個參數');
  assert.match(or.error, /^OpenRouter 返回 401/);
});

test('保存被擋下時不丟剛記的知識缺口：編號不會再給別的問題用', async () => {
  const { s, id, url, pub } = await setup({ env: {} });
  try {
    await s.admin('PUT', `${url}/access`, { mode: 'public' });
    await s.admin('POST', `${url}/trial`, { question: '可售庫存是什麼意思？' });
    assert.equal((await s.admin('POST', `${url}/status`, { status: '上線' })).status, 200);
    const ask = async question => (await fetch(`${pub}/stock/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question }) })).json();
    await ask('退貨要怎麼辦？');
    const gaps = async () => (await s.admin('GET', `/api/v1/gaps?serviceId=${id}`)).body.data.map(g => [g.id, g.question]);
    const before = await gaps();
    assert.equal(before.length, 1);
    assert.equal((await s.admin('PATCH', url, { etag: '0000000000000000', page: { welcome: '你好' } })).status, 409);
    assert.deepEqual(await gaps(), before, '修改失敗會從磁碟重新載入，還沒寫進檔案的缺口要留著');
    await ask('發票怎麼開？');
    assert.equal(new Set((await gaps()).map(g => g[0])).size, 2, '新的缺口用新的編號');
  } finally { await s.close(); }
});
