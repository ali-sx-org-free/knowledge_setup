// 用例的場景和時序圖（docs/design/usecase-readability.md）：場景的寫法與解析、分支去向、體檢 U6／U13／U14、抽出子用例時改編號、
// 時序圖的模型（返回、嵌套、互斥分支）、畫出來的 SVG 與 Mermaid，以及用真的智能體金鑰經 API 從零寫完並讀回同一張圖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeStore, ADMIN } from './helpers.js';
import { parseUsecase, pathJson, normalizePathInput, bodyWithPath, lintUsecase, traceCard, traceMarkdown, usecaseView, parseBranchHeading } from '../src/services/usecase.js';
import { waysOf, eventsOf, callersOf, mermaidOf, SCENARIO_LIMITS } from '../web/assets/usecase-model.js';
import { clipText, sequenceDiagram, sequenceFile, mermaidWords, textWidth } from '../web/assets/usecase-diagram.js';
import { webT } from '../src/i18n/web.js';
import { skeleton, USECASE_TEMPLATE } from '../src/store/doc-templates.js';

const t = webT('zh-TW');
const PATHS = `## 概述

參觀者預約展廳，逾時沒有人複核就自動取消。

## 主路徑

1. [[S-ORD-0001]]：受理預約，建立預約單〈推測〉
   - 寫：[[S-ORD-0002]]
2. [[S-ORD-0001]]：登記到期提醒〈推測〉
3. [[S-ORD-0001]]：讀取預約並校驗所處階段〈推測〉
4. [[S-INV-0001]]：釋放預留名額〈推測〉
   - 經：rpc release，從 [[S-ORD-0001]]
5. [[S-ORD-0001]]：更新狀態並記錄結果〈推測〉

## 分支

### 3a 參觀者已確認（從第 3 步，回到第 2 步）

1. [[S-ORD-0001]]：保存確認結果，轉交複核〈推測〉

### 3b 提醒已失效（從第 3 步，結束）

1. [[S-ORD-0001]]：忽略上一階段的提醒〈推測〉
`;
const SCENARIOS = `
## 場景

### 複核逾時，自動取消

參觀者準時確認了，但沒有人複核

1. 提交預約
   - 經：http POST /booking/requests，從 參觀者
   - 走：1、2
   - 返回：預約編號
   - 狀態：等待參觀者確認
2. 參觀者確認
   - 時間：15 分鐘內
   - 經：http POST /booking/confirm，從 參觀者
   - 走：3、3a.1、2
   - 返回：已確認
   - 狀態：等待人工複核
3. 複核到期檢查
   - 時間：再過 20 分鐘
   - 經：job checkDeadline，從 調度服務
   - 走：3、4、5
   - 返回：已釋放名額
   - 狀態：已取消（完結）
`;
const BODY = PATHS + SCENARIOS;
const issuesOf = body => parseUsecase(body).issues.filter(i => i.rule === 'U13').map(i => `${i.level}:${i.message}`);

// 建好主體，正文按用例模板體檢用
async function booking() {
  const { store } = await makeStore();
  await store.tx(ADMIN, '準備', x => {
    for (const [name, type, domain] of [['預約服務', '系統', 'ORD'], ['預約單', '業務對象', 'ORD'], ['名額服務', '系統', 'INV']]) store.createSubject(x, { name, type, domain, definition: `${name}（示例）`, owner: '示例團隊' }, ADMIN);
  });
  return store;
}
const view = (store, body) => usecaseView(store.docs, { id: null }, { meta: { fields: {} }, body }, { drafts: true });

test('場景的寫法：請求、時間、經、走、返回、狀態；JSON 往返和三種語言一致', () => {
  const p = parseUsecase(BODY);
  assert.deepEqual(p.issues.filter(i => i.level === 'error'), []);
  const [s] = p.scenarios;
  assert.deepEqual([s.name, s.note, s.requests.length], ['複核逾時，自動取消', '參觀者準時確認了，但沒有人複核', 3]);
  assert.deepEqual(s.requests.map(r => r.steps), [['1', '2'], ['3', '3a.1', '2'], ['3', '4', '5']]);
  assert.deepEqual(s.requests[2].via, { type: 'job', through: 'checkDeadline', from: { name: '調度服務' } });
  assert.deepEqual(s.requests.map(r => [r.time, r.state, r.done]), [[null, '等待參觀者確認', false], ['15 分鐘內', '等待人工複核', false], ['再過 20 分鐘', '已取消', true]]);

  const json = pathJson(p);
  assert.deepEqual(json.paths.map(x => x.steps.map(y => y.ref)), [['1', '2', '3', '4', '5'], ['3a.1'], ['3b.1']], '每步的 ref 就是場景用的編號');
  for (const loc of ['zh-TW', 'zh-CN', 'en']) assert.deepEqual(pathJson(parseUsecase(bodyWithPath(BODY, normalizePathInput(json), loc))), json, loc);
  assert.match(bodyWithPath('', normalizePathInput(json), 'en'), /## Scenarios\n\n### .*\n\n.*\n\n1\. 提交預約\n   - via: http POST \/booking\/requests, from 參觀者\n   - steps: 1, 2\n/);

  // 分支走完去哪裡
  assert.deepEqual(p.paths.map(x => x.then ?? null), [null, 2, 'end']);
  assert.deepEqual(parseBranchHeading('2a No stock (from step 2, back to step 3)'), { id: '2a', name: 'No stock', from: 2, then: 3 });
  assert.equal(parseBranchHeading('2a 無倉可用（從第 2 步）').then, undefined, '沒寫就是沒寫，不替作者推斷');
});

test('只改場景：其他章節一字不動；[] 刪掉整節；普通文字的舊「場景」不當成錯誤', () => {
  const only = normalizePathInput({ scenarios: pathJson(parseUsecase(BODY)).scenarios });
  assert.equal(only.paths, null);
  const added = bodyWithPath(PATHS, only);
  assert.ok(added.startsWith(PATHS.trimEnd()), '主路徑、分支原樣');
  assert.equal(bodyWithPath(added, normalizePathInput({ scenarios: [] })).trimEnd(), PATHS.trimEnd());
  const old = parseUsecase(`${PATHS}\n## 場景\n\n大促期間使用。\n`);
  assert.deepEqual([old.scenarios, old.scenarioText], [[], true]);
  assert.deepEqual(old.issues.filter(i => i.rule === 'U13').map(i => i.level), ['info']);
  assert.equal(pathJson(old).scenarios, undefined, '不給 scenarios：原樣寫回時不會把那段文字清掉');
  assert.deepEqual(issuesOf(PATHS), [], '沒有場景的舊用例不受影響');
});

test('從模板建立、一次請求就走完的用例：寫入路徑時去掉還是模板提示的空「場景」；寫了內容的保留', () => {
  const paths = [{ steps: [{ system: 'S-ORD-0001', text: '建立訂單' }] }];
  for (const [locale, heading] of [['zh-TW', '## 場景'], ['zh-CN', '## 场景'], ['en', '## Scenarios']]) {
    const blank = skeleton(USECASE_TEMPLATE, locale);
    assert.ok(blank.includes(heading), locale);
    const out = bodyWithPath(blank, normalizePathInput({ paths }), locale);
    assert.ok(!out.includes(heading), locale);
    assert.ok(out.includes('S-ORD-0001'), locale);
  }
  const noted = skeleton(USECASE_TEMPLATE).replace(/(## 場景\n\n)<!--[\s\S]*?-->/, '$1待補：退款的幾次請求。');
  assert.ok(bodyWithPath(noted, normalizePathInput({ paths })).includes('待補：退款的幾次請求。'));
});

test('體檢 U13：缺什麼、引用錯在哪裡都說清楚；合併的「場景」JSON 錯誤一次列全', () => {
  const broken = PATHS + `
## 場景

### 壞例子

1. 提交
   - 經：http POST /a，從 參觀者
   - 走：1、3a、9
   - 返回：編號
2. 確認
   - 走：3a.4
   - 備註：不認識的子項
`;
  const got = issuesOf(broken).join('\n');
  for (const re of [/「3a」要寫到分支裡的第幾步，例如 3a\.1/, /走的 9 不存在：主路徑只有 5 步/, /走的 3a\.4 不存在/, /第 2 次請求缺少「經」/, /第 2 次請求缺少「返回」/, /第 1 次請求缺少「狀態」/, /子項「備註」不認識/]) assert.match(got, re);
  assert.ok(issuesOf(broken).every(x => x.startsWith('error:')));
  const early = BODY.replace('等待人工複核', '已完成（完結）');
  assert.deepEqual(issuesOf(early).map(x => x.split(':')[0]), ['warning'], '提前標完結只提醒');

  assert.throws(() => normalizePathInput({ scenarios: [{ name: '', request: [], requests: [{ name: 'x', via: 'S-ORD-0001', steps: ['3a'], status: 1 }] }] }), err => {
    assert.equal(err.code, 'invalid_scenarios');
    assert.deepEqual(err.problems.map(p => p.path).sort(), ['scenarios[0].name', 'scenarios[0].request', 'scenarios[0].requests[0].status', 'scenarios[0].requests[0].steps', 'scenarios[0].requests[0].via.type']);
    return true;
  });
  const many = Array.from({ length: SCENARIO_LIMITS.scenarios + 1 }, (_, i) => ({ name: `場景 ${i}`, requests: [{ name: '提交', via: { type: 'http', through: 'POST /a', from: '甲' }, steps: ['1'], result: '好' }] }));
  assert.match(issuesOf(bodyWithPath(PATHS, normalizePathInput({ scenarios: many }))).join('\n'), /最多 10 個場景/);
});

test('體檢 U6：回到還在等返回的上層系統不用寫「經」；換到沒來過的系統才提醒', async () => {
  const store = await booking();
  const u6 = body => lintUsecase(store.docs, { body, parsed: parseUsecase(body), phase: 'save', meta: { fields: {} } }).filter(p => p.rule === 'U6');
  assert.deepEqual(u6(PATHS), [], '第 5 步回到預約服務：名額服務的調用已經返回');
  assert.equal(u6(PATHS.replace('   - 經：rpc release，從 [[S-ORD-0001]]\n', '')).length, 1);
});

test('時序圖：同步請求有返回，定時任務沒有；執行條配對；業務只在最後一次完結', async () => {
  const store = await booking();
  const v = view(store, BODY);
  const ways = waysOf(v, {});
  assert.deepEqual(ways.map(w => w.key), ['s1', 'all'], '先畫第一個場景');
  assert.deepEqual(waysOf(view(store, PATHS), {}).map(w => w.key), ['main', '3a', '3b', 'all'], '沒寫場景時列出主路徑和分支');
  const way = ways[0];
  const ev = way.segs.map((_, i) => eventsOf(v, way, i));
  const kinds = ev.map(list => list.map(e => e.t));
  // 第 1、2 次是 http：最後返回給參觀者；第 3 次是 job：沒有返回給調度服務，只有一次嵌套調用的返回
  assert.deepEqual(kinds, [['enter', 'box', 'box', 'end'], ['enter', 'box', 'box', 'box', 'end'], ['enter', 'box', 'call', 'box', 'ret', 'box', 'end']]);
  assert.deepEqual(ev.map(list => list.at(-1)).map(e => [e.sync, e.result, e.state, e.done]), [[true, '預約編號', '等待參觀者確認', false], [true, '已確認', '等待人工複核', false], [false, '已釋放名額', '已取消', true]]);
  const text = mermaidOf(v, way, mermaidWords(t));
  assert.match(text, /^sequenceDiagram/);
  assert.deepEqual(text.match(/-->>.*/g).map(x => x.split(': ')[1]), ['預約編號', '已確認', '返回'], '定時任務沒有返回給調度服務');
  assert.match(text, /本次處理結束：已釋放名額/);
  // 執行條：開始和結束的位置配對，不會畫到畫布外
  const d = sequenceDiagram(v, way, { t, width: 900 });
  const bars = [...d.body.matchAll(/<rect x="[\d.-]+" y="([\d.-]+)" width="10" height="([\d.-]+)"/g)];
  assert.ok(bars.length >= 4, '三次請求各一條，加上名額服務的一條');
  for (const m of bars) assert.ok(Number(m[2]) > 0 && Number(m[1]) + Number(m[2]) <= d.H, m[0]);
  assert.equal((text.match(/業務已完結/g) || []).length, 1);
  assert.equal((text.match(/業務還沒完結/g) || []).length, 2);
});

test('讀圖的線索：走進分支時寫明是哪種情況，每一步知道是誰調用誰；同一步、同一個子用例出現好幾次也分得清', async () => {
  const v = view(await booking(), BODY);
  const way = waysOf(v, {})[0];
  const conds = i => eventsOf(v, way, i).filter(e => e.t === 'box').map(e => [e.key, e.cond ?? null]);
  assert.deepEqual(conds(1), [['3', null], ['3a.1', '參觀者已確認'], ['2', null]], '只寫在走進分支的第一步');
  assert.deepEqual(conds(2).map(x => x[1]), [null, null, null]);
  const all = waysOf(v, {}).find(w => w.key === 'all');
  assert.ok(!JSON.stringify(eventsOf(v, all, 0, { altOpen: () => true })).includes('"cond"'), '全部路徑另外標了分支，不重複');
  const svg = sequenceDiagram(v, way, { t, width: 900 }).body;
  assert.equal((svg.match(/class="cd"/g) || []).length, 1);
  assert.match(svg, /參觀者已確認/);

  // 誰 → 誰：入口來的算發起方調用；嵌套調用裡的一步算上一個系統調用；返回以後回到入口那一次
  const name = id => ({ 'S-ORD-0001': '預約服務', 'S-INV-0001': '名額服務' })[id] || (/調度服務/.test(id) ? '調度服務' : id);
  const by = callersOf(eventsOf(v, way, 2));
  assert.deepEqual([...by.values()].map(x => `${name(x.from)}→${name(x.to)}`), ['調度服務→預約服務', '預約服務→名額服務', '調度服務→預約服務']);

  // 同一個子用例在兩次請求裡各走一次：展開其中一次，另一次還是一步
  const child = { id: 'DOC-1', paths: [{ key: 'main', steps: [{ n: 1, kind: 'step', system: { id: 'S-B', name: '乙' }, text: '子步驟' }] }] };
  const inc = { n: 2, kind: 'include', usecase: { id: 'DOC-1', title: '子', systems: [{ id: 'S-B', name: '乙' }] }, text: '子用例' };
  const twice = { paths: [{ key: 'main', steps: [{ n: 1, kind: 'step', system: { id: 'S-A', name: '甲' }, text: '一步' }, inc] }], children: { 'DOC-1': child }, scenarios: [{ name: '兩次', requests: ['第一次', '第二次'].map(x => ({ name: x, steps: ['1', '2'], path: null })) }] };
  const w = waysOf(twice, {})[0];
  const keys = w.segs.map((_, i) => eventsOf(twice, w, i).find(e => e.t === 'ref').incKey);
  assert.deepEqual(keys, ['s1:0:1', 's1:1:1']);
  const isOpen = k => k === keys[1];
  assert.deepEqual(w.segs.map((_, i) => eventsOf(twice, w, i, { isOpen }).some(e => e.t === 'open')), [false, true]);
});

test('全部路徑：同一步分出的分支互斥；去向按作者寫的畫，沒寫就說沒寫', async () => {
  const store = await booking();
  const all = body => { const v = view(store, body); return mermaidOf(v, waysOf(v, {}).find(w => w.key === 'all'), mermaidWords(t)); };
  const text = all(BODY);
  assert.match(text, /\balt\b[\s\S]*3a[\s\S]*\belse\b[\s\S]*3b[\s\S]*\bend\b/, '放在同一個 alt 裡，不是先後順序');
  assert.match(text, /alt 3a 參觀者已確認（走完回到第 2 步）/);
  assert.match(text, /else 3b 提醒已失效（走完結束）/);
  const one = body => { const v = view(store, body); return mermaidOf(v, waysOf(v, {}).find(w => w.key === '3a'), mermaidWords(t)); };
  assert.match(one(PATHS.replace('，回到第 2 步', '')), /作者沒寫/);
  assert.ok(!/作者沒寫/.test(one(PATHS)));
});

test('U14：步驟改了內容、場景沒跟著改時提醒，並指出原來那一步搬到哪裡', async t0 => {
  const s = await startServer();
  t0.after(() => s.close());
  await s.admin('POST', '/admin/api/seed');
  const made = await s.admin('POST', '/api/v1/usecases', { title: '展廳預約（演練）', domain: 'ORD', summary: '預約、確認、複核。', fields: { actor: '參觀者', entry: '接口', trigger: 'POST /booking/requests', goal: '完成預約', result: '生效或取消' }, body: BODY });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.data.id;
  const pub = await s.admin('POST', `/api/v1/docs/${id}/publish`, { etag: made.body.data.etag, note: '首次' });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const p = (await s.admin('GET', `/api/v1/usecases/${id}/path`)).body.data;
  const [main, ...rest] = p.paths;
  // 在第 2 步前插入一步：場景的 2 現在是新的一步
  const steps = [main.steps[0], { system: 'S-ORD-0001', text: '核對黑名單', mark: '推測' }, ...main.steps.slice(1)];
  const dry = await s.admin('PUT', `/api/v1/usecases/${id}/path`, { etag: p.etag, dryRun: true, paths: [{ ...main, steps }, ...rest.map(b => ({ ...b, from: b.from + 1, id: undefined, ...(typeof b.then === 'number' ? { then: b.then + 1 } : {}) }))] });
  const u14 = dry.body.problems.filter(x => x.rule === 'U14');
  assert.ok(u14.length, JSON.stringify(dry.body.problems));
  assert.match(u14[0].message, /登記到期提醒.*現在是第 3 步/);
  assert.equal(u14[0].level, 'warning');
});

test('抽出子用例：場景的編號一起改；只走了其中幾步的地方標問號要求核對', async t0 => {
  const s = await startServer();
  t0.after(() => s.close());
  await s.admin('POST', '/admin/api/seed');
  const made = (await s.admin('POST', '/api/v1/usecases', { title: '抽出演練', domain: 'ORD', summary: '演練。', fields: { actor: '參觀者', entry: '接口', trigger: 'POST /a', goal: '完成', result: '完成' }, body: BODY })).body.data;
  const out = await s.admin('POST', `/api/v1/usecases/${made.id}/extract`, { etag: made.etag, path: 'main', from: 4, to: 5, title: '釋放名額並結束' });
  assert.equal(out.status, 201, JSON.stringify(out.body));
  const after = (await s.admin('GET', `/api/v1/usecases/${made.id}/path?draft=1`)).body.data;
  assert.deepEqual(after.scenarios[0].requests.map(r => r.steps), [['1', '2'], ['3', '3a.1', '2'], ['3', '4']]);
  assert.deepEqual(parseUsecase((await s.admin('GET', `/api/v1/docs/${made.id}?draft=1`)).body.data.body).issues.filter(i => i.rule === 'U13'), []);
});

test('畫出來的圖：內容都轉義、寬度不溢出、三種語言都有字；獨立 SVG 不含腳本和外部引用', async () => {
  const store = await booking();
  const evil = BODY.replace('受理預約，建立預約單', '受理 <img src=x onerror=alert(1)> & "引號"').replace('等待參觀者確認', '等待 <script>alert(2)</script>');
  const v = view(store, evil);
  const way = waysOf(v, {})[0];
  for (const loc of ['zh-TW', 'zh-CN', 'en']) {
    const svg = sequenceFile(v, way, { t: webT(loc), title: '<b>標題</b>', width: 960 });
    assert.match(svg, /^<svg[\s\S]*<\/svg>\s*$/);
    assert.ok(!/<img|<script|<b>|<foreignObject/i.test(svg), loc);
    assert.ok(![...svg.matchAll(/<[a-z][^>]*>/gi)].some(m => /\son\w+=/i.test(m[0])), `${loc}：沒有事件屬性`);
    assert.ok(!/(?:href|src)="(?!#)|url\((?!#)/.test(svg), `${loc}：沒有外部引用`);
    if (loc === 'en') assert.match(svg, /Request 1/);
  }
  for (const width of [360, 720, 1200]) {
    const d = sequenceDiagram(v, way, { t, width });
    for (const m of d.body.matchAll(/<rect[^>]*\bx="([\d.]+)"[^>]*\bwidth="([\d.]+)"/g)) assert.ok(Number(m[1]) + Number(m[2]) <= d.W + 0.5, `${width}：方框在畫布內`);
  }
});

test('方框裡省略文字：條件太長先省略條件，留住動作；存成檔案的圖字寫全', async () => {
  const clip = (v, n) => clipText(v, n * 12.6);
  assert.deepEqual(clip('讀取申請單', 8), { s: '讀取申請單', cut: false });
  assert.deepEqual(clip('任務等的就是現在這一方：把申請單置為「逾期關閉」', 17), { s: '任務等的…把申請單置為「逾期關閉」', cut: true });
  assert.deepEqual(clip('如果內容沒有變化，保持原來的狀態', 13), { s: '如果內容…保持原來的狀態', cut: true });
  assert.equal(clip('通知雙方：短信和郵件都發，內容帶申請編號', 14).s, '通知雙方：短信和郵件都發…', '冒號前面很短就照原文從後面省略');
  assert.equal(clip('保存補充的資訊，把等待對象改為甲方', 11).s, '保存補充的資訊…', '最後一個分句只剩半截時停在分句邊上');
  assert.equal(clip('記錄甲方的確認，把申請單置為「已生效」', 16).s, '記錄甲方的確認，把申…「已生效」', '以狀態結尾的留住狀態');
  assert.equal(clip('把申請單置為「逾期關閉」並通知', 8).s, '把申請單置為…', '不留下沒有內容的左括號');
  assert.equal(clip('Save the supplied information and wait for the other party', 14).s, 'Save the supplied…', '不留半個單詞');
  assert.equal(clip('If nothing changed, keep the current state', 14).s, 'If…keep the current…');
  for (const v of ['任務等的就是現在這一方：把申請單置為「逾期關閉」', '逐項比對更正前後的內容，記下改了哪些欄位', 'If nothing changed, keep the current state of the request']) for (let n = 6; n < 30; n++) assert.ok(textWidth(clip(v, n).s) <= n * 12.6, `${n}：${clip(v, n).s}`);

  const long = '受理預約，核對時段、人數和聯絡方式，記下是誰在什麼時候提交的，並保留原始內容供之後查閱';
  const v = view(await booking(), BODY.replace('受理預約，建立預約單', long));
  const way = waysOf(v, {})[0];
  const body = sequenceDiagram(v, way, { t, width: 900 }).body;
  assert.match(body, /data-cut="1"[^>]*aria-label="1 受理預約，核對時段、人數和聯絡方式，記下是誰在什麼時候提交的，並保留原始內容供之後查閱/);
  const file = sequenceFile(v, way, { t, width: 900 });
  assert.ok(!/…|data-cut/.test(file), '沒有懸停可用的圖不省略');
  assert.ok(file.replace(/<[^>]+>/g, '').includes(long));
});

test('智能體用自己的金鑰：試寫 → 一次建立 → 只改場景 → 讀用例卡和同一張圖 → 提交', async t0 => {
  const s = await startServer();
  t0.after(() => s.close());
  await s.admin('POST', '/admin/api/seed');
  const agent = await s.keyFor('agent', 'contributor');
  const reader = await s.keyFor('agent', 'consumer');
  const { paths, scenarios } = pathJson(parseUsecase(BODY));
  const input = { title: '展廳預約', domain: 'ORD', summary: '預約、確認、複核，逾時自動取消。', fields: { actor: '參觀者', entry: '接口', trigger: 'POST /booking/requests', goal: '在期限內確認和複核', result: '預約生效或取消' }, overview: '參觀者預約展廳，逾時沒有人複核就自動取消。', preconditions: ['該時段仍有名額'], constraints: ['確認後 20 分鐘內要複核'], unknowns: ['重複提交如何去重'], paths, scenarios };
  const count = async () => (await agent('GET', '/api/v1/usecases?limit=100&drafts=1')).body.data.length;
  const before = await count();

  // 寫法不對：什麼都不建立
  const bad = await agent('POST', '/api/v1/usecases', { ...input, scenarios: [{ name: '錯的', requests: [{ name: '提交', steps: ['1'] }] }] });
  assert.deepEqual([bad.status, bad.body.error.code, bad.body.error.problems[0].path], [400, 'invalid_scenarios', 'scenarios[0].requests[0].via']);
  assert.equal((await agent('POST', '/api/v1/usecases', { ...input, body: '## 概述' })).status, 400, 'body 和 paths 只能給一種');
  const dry = await agent('POST', '/api/v1/usecases', { ...input, dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.deepEqual(dry.body.problems.filter(p => p.level === 'error'), []);
  assert.equal(dry.body.data.preview.ways[0].key, 's1');
  assert.match(JSON.stringify(dry.body.data.preview.text), /複核逾時，自動取消/);
  assert.equal(await count(), before, 'dryRun 和寫法不對都不建立文檔');

  const made = await agent('POST', '/api/v1/usecases', input);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.data.id;
  const read = (await agent('GET', `/api/v1/usecases/${id}/path?draft=1`)).body.data;
  assert.deepEqual([read.paths, read.scenarios], [paths, scenarios], '讀回來和寫進去的一致');

  // 只改一處：場景名和欄位；主路徑不用重傳
  const next = [{ ...read.scenarios[0], name: '沒有人複核，自動取消' }];
  const put = await agent('PUT', `/api/v1/usecases/${id}/path`, { etag: read.etag, scenarios: next, fields: { result: '預約生效，或逾時取消並釋放名額' } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal((await agent('PUT', `/api/v1/usecases/${id}/path`, { etag: read.etag, scenarios: next })).body.error.code, 'stale_draft');
  const again = (await agent('GET', `/api/v1/usecases/${id}/path?draft=1`)).body.data;
  assert.deepEqual([again.scenarios[0].name, again.paths, again.fields.result, again.fields.actor], ['沒有人複核，自動取消', paths, '預約生效，或逾時取消並釋放名額', '參觀者']);

  // 讀到的和人看到的是同一張
  const seq = (await agent('GET', `/api/v1/usecases/${id}/sequence?draft=1`)).body.data;
  assert.deepEqual([seq.ways[0].key, seq.way, seq.requests.length], ['s1', 's1', 3]);
  assert.match(seq.mermaid, /^sequenceDiagram/);
  const svg = await agent('GET', `/api/v1/usecases/${id}/sequence?draft=1&format=svg&way=all`);
  assert.match(svg.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(svg.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(svg.body, /^<svg/);
  assert.equal((await agent('GET', `/api/v1/usecases/${id}/sequence?draft=1&way=s9`)).status, 404);
  assert.notEqual((await reader('GET', `/api/v1/usecases/${id}/sequence?draft=1`)).status, 200, '只讀金鑰看不到草稿');
  const card = await agent('GET', `/api/v1/usecases/${id}/trace?draft=1&format=md`);
  assert.match(card.body, /沒有人複核，自動取消/);
  assert.match(card.body, /請求結束，業務還沒完結：等待參觀者確認/);
  assert.equal((await agent('POST', `/api/v1/docs/${id}/submit`)).status, 200);
});

test('教程教的寫法真的能用：三種語言的 Markdown 和 JSON 示例都解析得通；OpenAPI 列出新端點', async t0 => {
  const s = await startServer();
  t0.after(() => s.close());
  for (const lang of ['zh-TW', 'zh-CN', 'en']) {
    const text = (await s.call('GET', `/api/v1/prompt/tracer?lang=${lang}`)).body;
    const md = [...text.matchAll(/```markdown\n([\s\S]*?)```/g)].map(m => m[1]).find(x => /2a\.1/.test(x));
    const p = parseUsecase(md);
    assert.deepEqual(p.issues, [], lang);
    assert.deepEqual([p.scenarios.length, p.scenarios[0].requests.map(r => r.steps), p.scenarios[0].requests[1].done], [1, [['1', '2', '2a.1'], ['2', '3']], true], lang);
    const json = JSON.parse([...text.matchAll(/```json\nPUT [^\n]+\n([\s\S]*?)```/g)].map(m => m[1]).find(x => x.includes('"scenarios"')));
    assert.equal(normalizePathInput(json).scenarios[0].requests.length, 2, lang);
    assert.match(text, /U14/);
  }
  const spec = (await s.call('GET', '/api/v1/openapi.json')).body;
  assert.ok(spec.paths['/usecases/{id}/sequence']?.get);
  assert.match(JSON.stringify(spec.paths['/usecases'].post), /scenarios/);
  assert.match(JSON.stringify(spec.paths['/code/repos/{name}'].put), /docs:manage/);
});

test('用例卡（給智能體讀）：場景說清每次請求和業務停在哪裡；分支標明互斥', async () => {
  const store = await booking();
  const { result } = await store.tx(ADMIN, '建立', x => { const lib = store.docs; const tpl = lib.usecaseTemplate(x); return lib.create(x, { template: tpl.id, title: '卡片', folder: '通用', body: BODY, fields: {} }, ADMIN); });
  const card = traceCard(store.docs, store.docs.get(result.id), { depth: 'full', side: 'draft' });
  assert.equal(card.scenarios[0].requests[2].done, true);
  const md = traceMarkdown(card);
  assert.match(md, /互斥/);
  assert.match(md, /兩次之間沒有請求在執行/);
});

test('場景示例：單獨載入，體檢沒有錯誤和提醒；重複載入不重複寫入', async t0 => {
  const s = await startServer();
  t0.after(() => s.close());
  assert.equal((await s.admin('POST', '/admin/api/seed/usecases/scenarios')).body.error.code, 'seed_required');
  await s.admin('POST', '/admin/api/seed');
  const r = await s.admin('POST', '/admin/api/seed/usecases/scenarios');
  assert.deepEqual([r.status, r.body.data], [201, { id: 'DOC-0005', created: true }], JSON.stringify(r.body));
  assert.deepEqual((await s.admin('POST', '/admin/api/seed/usecases/scenarios')).body.data, { id: 'DOC-0005', created: false });
  const p = (await s.admin('GET', '/api/v1/usecases/DOC-0005/path')).body.data;
  assert.deepEqual(p.scenarios.map(x => x.requests.length), [2, 3]);
  const lint = await s.admin('POST', '/api/v1/docs/lint', { id: 'DOC-0005', body: (await s.admin('GET', '/api/v1/docs/DOC-0005')).body.data.body, title: p.title, summary: p.summary, fields: p.fields, owner: '訂單域架構師' });
  assert.deepEqual(lint.body.data.filter(x => x.level !== 'info'), []);
});
