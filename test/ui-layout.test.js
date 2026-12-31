// 版面回歸：填入又長又多行的虛構資料，在不同寬度下量每一頁的文字和按鈕實際畫在哪裡。
// 只檢查「頁面沒有橫向溢出」抓不到這類問題：欄被擠成一個字寬、按鈕被推到框外裁掉時，頁面寬度並沒有變。
import assert from 'node:assert/strict';
import { uiSuite } from './ui.js';

const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body.data; };
const NAME = '展覽活動策劃與場地預約協同管理平台的跨區域資源登記及審核狀態同步服務';
const METHOD = 'ExampleExhibitionPlanningCoordinationService.submitPlanAndNotifyReviewersAsync';
const LINES = '第一行：適用於全部門店\n第二行：例外情況見附錄\n  - 縮排的一行\n第四行：由計劃組維護';
const DDL = `CREATE TABLE \`demo_exhibit\` (\n${Array.from({ length: 20 }, (_, i) => `  \`demo_note_${i}\` varchar(64) COMMENT '展項說明 ${i}'`).join(',\n')}\n) ENGINE=InnoDB`;
const SYSTEMS = ['展覽活動管理系統', '場地預約管理系統', '示例內容審核系統', '虛構資源登記系統', '活動消息通知系統'];
const f = {};

const { ui, open } = await uiSuite({
  setup: async s => {
    const add = async (path, body, method = 'POST') => ok(await s.admin(method, `/api/v1${path}`, body));
    const system = async name => (await add('/subjects', { name, type: '系統', domain: 'ORD', definition: `${name}（測試用，虛構）`, owner: '示例團隊' })).id;
    f.subject = (await add('/subjects', { name: NAME, type: '業務對象', domain: 'ORD', definition: LINES, owner: '示例協同小組（虛構）', tags: ['很長的標籤名稱用來測試折行', 'ExampleLongTagNoBreak'] })).id;
    f.method = await system(METHOD);
    f.object = (await add('/objects', { name: `數據表 ${METHOD}`, category: '數字', kind: '數據表', locator: `demo_db.${METHOD}`, description: LINES })).id;
    f.item = (await add(`/subjects/${f.subject}/assertions`, { type: '定義', content: LINES, evidence: { objectIds: [f.object], sourceRef: LINES } })).id;
    f.ddlItem = (await add(`/subjects/${f.subject}/assertions`, { type: '屬性', content: `建表語句：${DDL}`, structured: { key: 'ddl.demo_exhibit', value: DDL }, evidence: { sourceRef: 'https://example.test/runs/demo' } })).id;
    await add(`/subjects/${f.subject}/bindings`, { objectId: f.object, note: LINES });
    await add('/relations', { from: f.subject, type: '關聯', to: f.method, note: LINES });
    await add('/conflicts', { a: f.item, b: f.ddlItem, note: LINES });
    await add('/feedback', { targetId: f.item, comment: `${LINES}\n${DDL}`, question: NAME });
    const pipeline = await add('/pipelines', { name: NAME, type: 'mock', description: LINES, routes: [{ method: 'GET', path: '/x', status: 200, body: { ddl: DDL, n: 3 } }] });
    f.action = (await add('/actions', { name: `${NAME}：${METHOD}`, kind: '取值', pipelineId: pipeline.id, objectKinds: ['數據表'], description: LINES, request: { method: 'GET', path: '/x' }, inputs: [], result: { shape: 'record', primary: 'ddl', fields: [{ name: 'ddl', label: '建表語句', type: 'text' }, { name: 'n', label: '數量', unit: '件' }] }, permission: 'consumer', enabled: true })).id;
    await add(`/objects/${f.object}`, { actionIds: [f.action] }, 'PATCH');
    f.doc = (await add('/docs', { title: `${NAME}手冊`, folder: '示例', summary: LINES, body: `## 目標\n\n${LINES}\n\n| 欄位 | 說明 | 超長 |\n| --- | --- | --- |\n| ${METHOD} | ${NAME} | ${'x'.repeat(200)} |\n\n${'y'.repeat(300)}`, subjects: [f.subject, f.method], tags: ['很長的標籤名稱用來測試折行'] })).id;
    const { secret } = await s.keyFor('human', 'contributor');
    const csv = await fetch(`${s.base}/api/v1/files?name=${encodeURIComponent(`${NAME}.csv`)}`, { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'text/csv' }, body: `欄位名,說明,${METHOD}\n${METHOD},${NAME},"第一行\n第二行"\n` });
    f.file = ok({ status: csv.status, body: await csv.json() }).id;
    const systems = [];
    for (const name of SYSTEMS) systems.push(await system(name));
    const usecase = async (title, fields, ids) => (await add('/usecases', { title, domain: 'ORD', summary: LINES, fields: { entry: '頁面', goal: '完成登記', ...fields }, overview: LINES, paths: [{ steps: ids.map((id, i) => ({ system: id, text: i % 2 ? NAME : `核對 ${METHOD}`, via: { type: 'http', through: `POST /${METHOD}/v1`, from: '甲方' }, code: [`code://demo-service/src/Demo.java#${METHOD}`] })) }] })).id;
    f.usecases = {
      短內容: await usecase('查詢展項', { actor: '甲方', trigger: 'GET /a', result: '已返回' }, systems.slice(0, 1)),
      長中文: await usecase('提交展覽活動計劃', { actor: '展覽活動策劃專員、內容審核員', trigger: '活動編輯頁提交', result: '活動計劃已保存，審核員可查看完整內容。再次打開頁面時顯示最近一次保存的版本。' }, systems),
      長英文方法名: await usecase('同步審核狀態', { actor: 'ExampleReviewCoordinator', trigger: METHOD, result: `${METHOD} 返回 accepted` }, [f.method, ...systems])
    };
  }
});

/**
 * 頁面（或打開的對話框）裡畫歪的文字。跳過能捲動看到的、滑鼠移上去看得到全文的（title，或 CSV 表格的「看原值」提示）、收起來的。
 * 在瀏覽器裡執行，不能引用外面的變量。
 */
function layoutProblems() {
  const out = new Set();
  const FULL = '[title],[data-csv-table] td[data-c]';
  const over = document.scrollingElement.scrollWidth - document.documentElement.clientWidth;
  if (over > 1) out.add(`整頁橫向溢出 ${over}px`);
  const walker = document.createTreeWalker(document.querySelector('dialog[open]') || document.querySelector('main'), NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const el = node.parentElement;
    const text = node.data.trim();
    if (!text || el.closest('script,style,option,textarea,svg,.sr') || (el.closest('details:not([open])') && !el.closest('summary'))) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter(r => r.width || r.height);
    if (!rects.length) continue;
    const css = getComputedStyle(el);
    const size = parseFloat(css.fontSize);
    const say = what => out.add(`${what}：${el.tagName.toLowerCase()}.${el.className} 「${text.replace(/\s+/g, ' ').slice(0, 30)}」`);
    const lines = new Set(rects.map(r => Math.round(r.top))).size;
    if (text.length >= 6 && lines >= 4 && Math.max(...rects.map(r => r.width)) < size * 4.2) say(`擠成豎排（${lines} 行）`);
    if (size >= 22 && text.length > 60) say(`${size}px 的大字顯示 ${text.length} 個字`);
    if (/\S[ \t]*\n[ \t]*\S/.test(node.data) && !/pre|break-spaces/.test(css.whiteSpace) && !el.closest(FULL)) say('換行沒有保留');
    const right = Math.max(...rects.map(r => r.right));
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const c = getComputedStyle(p);
      if (/auto|scroll/.test(c.overflowX)) break;
      const box = p.getBoundingClientRect();
      if (/hidden|clip/.test(c.overflowX)) {
        if (right > box.right + 1.5 && !(c.textOverflow === 'ellipsis' && (p.closest(FULL) || p.querySelector('[title]')))) say(`被裁掉 ${Math.round(right - box.right)}px`);
        break;
      }
      if (p.matches('.panel,td,th,dd,button,.badge,.notice') && right > box.right + 1.5) { say(`超出框外 ${Math.round(right - box.right)}px`); break; }
    }
  }
  return [...out];
}

const PAGES = {
  知識: () => ['subjects', `subject/${f.subject}`, `subject/${f.method}`, 'assertions', `item/${f.item}`, `item/${f.ddlItem}`, 'objects', `object/${f.object}`, 'relations'],
  文檔: () => ['docs', `docs?sel=${f.doc}`, `file/${f.file}`, `doc/${f.doc}`, `doc-edit/${f.doc}`, `doc/${f.usecases.長英文方法名}`, `doc-edit/${f.usecases.長英文方法名}`],
  治理和動力層: () => ['queue', 'conflicts', 'feedback', 'levels', 'actions', 'pipelines', 'prompt']
};
for (const [group, pages] of Object.entries(PAGES)) {
  ui(`長名稱、長標識和多行說明：${group}的頁面在 1440、1100、820、390 寬都看得到全部文字和按鈕`, async t => {
    const p = await open(t, pages()[0]);
    const found = [];
    for (const hash of pages()) {
      await p.page.setViewportSize({ width: 1440, height: 900 });
      await p.goto(hash);
      await p.page.waitForLoadState('networkidle');
      for (const width of [1440, 1100, 820, 390]) {
        await p.page.setViewportSize({ width, height: 900 });
        found.push(...(await p.page.evaluate(layoutProblems)).map(x => `${hash.split('/')[0]} @${width} ${x}`));
      }
    }
    assert.deepEqual(found, []);
  });
}

ui('裁決衝突：雙方的多行內容保留換行，選項按鈕不佔掉文字的位置', async t => {
  const p = await open(t, 'conflicts');
  for (const width of [1280, 390]) {
    await p.page.setViewportSize({ width, height: 900 });
    await p.goto();
    await p.page.click('[data-op=resolveConflict]');
    await p.page.locator('dialog[open] .check-text').first().waitFor();
    assert.deepEqual(await p.page.evaluate(layoutProblems), [], `${width}px`);
  }
});

ui('實時取值：Action 名稱很長、返回建表語句，桌面和手機寬度都看得全，也沒有大字', async t => {
  const p = await open(t, `subject/${f.subject}`);
  for (const width of [1280, 390]) {
    await p.page.setViewportSize({ width, height: 900 });
    await p.goto();
    await p.page.click('.rt-section [data-op=invoke]');
    await p.page.click('#dialog-action');
    await p.page.locator('#invoke-result .rt-card pre').waitFor();
    assert.equal(await p.page.locator('#invoke-result .rt-card pre').textContent(), DDL, '原文不變');
    assert.deepEqual(await p.page.evaluate(layoutProblems), [], `${width}px`);
  }
});

/** 用例頁頭「誰發起 → 從哪進來 → 經過 → 最後」四格的位置；boxWidth 是它所在容器的寬度。 */
const header = page => page.locator('.uc-flow').first().evaluate(flow => {
  const cells = [...flow.children].filter(e => e.tagName === 'DIV').map(e => {
    const r = e.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(e);
    return { label: e.querySelector('small').textContent, text: e.lastElementChild.textContent, left: Math.round(r.left), top: Math.round(r.top), width: r.width, height: r.height, out: e.scrollWidth - e.clientWidth, textRight: Math.max(...[...range.getClientRects()].map(x => x.right)) - r.right };
  });
  const c = getComputedStyle(flow);
  return { boxWidth: flow.parentElement.clientWidth, tracks: c.gridTemplateColumns.split(' ').length, columns: new Set(cells.map(x => x.left)).size, rows: new Set(cells.map(x => x.top)).size, arrows: [...flow.querySelectorAll('i')].filter(e => e.offsetParent).length, clipped: /hidden|clip/.test(c.overflow), cells };
});
/** 把頁頭所在的容器設成指定寬度，和窗口寬度無關：正文欄變窄（開著側欄、並排預覽）時窗口可以很寬。 */
const setBox = (page, width) => page.locator('.uc-flow-box').first().evaluate((e, w) => { e.style.width = `${w}px`; }, width);
const intact = (h, what) => {
  assert.equal(h.clipped, false, `${what}：不裁剪`);
  assert.deepEqual(h.cells.map(x => x.label.split('（')[0]), ['誰發起', '從哪進來', '經過', '最後'], `${what}：四格都在，先後不變`);
  for (const x of h.cells) {
    assert.ok(x.out <= 1 && x.textRight <= 1, `${what}：「${x.label}」的文字沒有跑出格子`);
    assert.ok(x.width >= 100, `${what}：「${x.label}」寬 ${Math.round(x.width)}px`);
    if (x.text.length > 12) assert.ok(x.height < x.text.length * 13, `${what}：「${x.label}」沒有逐字換行（高 ${Math.round(x.height)}px）`);
  }
};

ui('用例頁頭：容器 1020 寬時四格並排，880 換成兩欄，480 換成一欄；短、長中文、長英文方法名都不逐字換行', async t => {
  const p = await open(t, 'docs');
  await p.page.setViewportSize({ width: 1600, height: 900 });
  for (const [name, id] of Object.entries(f.usecases)) {
    await p.goto(`doc/${id}?view=steps`);
    await p.page.locator('.uc-flow').first().waitFor();
    for (const [width, columns] of [[1020, 4], [881, 4], [880, 2], [481, 2], [480, 1], [320, 1]]) {
      await setBox(p.page, width);
      const h = await header(p.page);
      const what = `${name}，容器 ${width}px`;
      assert.equal(h.boxWidth, width);
      assert.equal(h.columns, columns, `${what}：${columns} 欄`);
      assert.equal(h.rows, 4 / columns === 1 ? h.rows : 4 / columns, `${what}：沒有空的欄或行`);
      assert.equal(h.tracks, columns === 4 ? 7 : columns, `${what}：箭頭收起時不留空欄`);
      assert.equal(h.arrows, columns === 4 ? 3 : 0, `${what}：箭頭`);
      intact(h, what);
      if (width === 1020) {
        const last = h.cells.at(-1);
        assert.ok(last.width >= 180 && last.height < 160, `${what}：「最後」寬 ${Math.round(last.width)}、高 ${Math.round(last.height)}`);
      }
    }
  }
});

ui('用例頁頭：窗口寬而正文窄、手機寬度、編輯器並排預覽裡都看得全；原版和列印不受影響', async t => {
  const id = f.usecases.長中文;
  const p = await open(t, `doc/${id}?view=steps`);
  for (const width of [1440, 1100, 820, 390]) {
    await p.page.setViewportSize({ width, height: 900 });
    await p.goto();
    await p.page.locator('.uc-flow').first().waitFor();
    intact(await header(p.page), `閱讀頁，窗口 ${width}px`);
    assert.ok(await p.page.evaluate(() => document.scrollingElement.scrollWidth <= document.documentElement.clientWidth), `窗口 ${width}px 沒有橫向溢出`);
  }
  for (const width of [1440, 390]) {
    await p.page.setViewportSize({ width, height: 900 });
    await p.goto(`doc-edit/${id}`);
    await p.page.locator('.md-preview .uc-flow').waitFor();
    const h = await header(p.page);
    assert.ok(h.columns < 4, `預覽寬 ${h.boxWidth}px，換成 ${h.columns} 欄`);
    intact(h, `編輯器預覽，窗口 ${width}px`);
  }
  await p.page.setViewportSize({ width: 1440, height: 900 });
  await p.goto(`doc/${id}`);
  await p.page.evaluate(() => { window.open = () => { const e = document.body.appendChild(document.createElement('iframe')); e.id = 'printed'; e.style.width = '794px'; e.contentWindow.print = () => {}; return e.contentWindow; }; });
  await p.page.locator('#doc-actions [data-act=print]').evaluate(b => b.click());
  const sheet = p.page.frameLocator('#printed');
  await sheet.locator('.uc-flow').waitFor();
  assert.match(await sheet.locator('.uc-flow').innerText(), /誰發起[^]*活動編輯頁提交[^]*活動消息通知系統[^]*再次打開頁面時顯示最近一次保存的版本/);
  assert.ok(await sheet.locator('html').evaluate(e => e.scrollWidth <= e.clientWidth), 'A4 寬度下沒有橫向溢出');
  await p.goto(`doc/${id}`);
  await p.page.click('[data-uc-style=classic]');
  await p.page.locator('[data-ucc] .uc-main-head').first().waitFor();
  assert.equal(await p.page.locator('.uc-flow').count(), 0, '原版沒有這個頁頭');
  assert.match(await p.page.locator('#doc-prose').innerText(), /再次打開頁面時顯示最近一次保存的版本/);
});
