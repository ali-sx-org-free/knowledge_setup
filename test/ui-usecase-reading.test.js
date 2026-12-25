// 用例頁的連續閱讀（docs/design/usecase-reading.md），用真實瀏覽器走一遍：首屏看得到什麼、點擊以後還留在原處嗎、
// 兩種視圖和返回時是不是接著同一步、窄窗口能不能用。資料是虛構的，見 test/usecase-reading-fixture.js。
import assert from 'node:assert/strict';
import { uiSuite } from './ui.js';
import { longTextFixture, readingFixture, SCENARIOS } from './usecase-reading-fixture.js';

let f = null;
const { ui, open } = await uiSuite({ setup: async s => { f = await readingFixture(s); Object.assign(f, await longTextFixture(s, f.systems)); } });

const LAPTOP = { width: 1440, height: 800 };
/** 打開用例；size 是窗口大小，view 是步驟或時序圖。 */
async function read(t, { id = 'main', size = LAPTOP, view = 'steps', q = '' } = {}) {
  const p = await open(t, 'docs');
  await p.page.setViewportSize(size);
  await p.goto(`doc/${f[id]}?view=${view}${q}`);
  await p.page.waitForSelector('.ucv-main .rq, .ucv-main .sq svg');
  const page = p.page;
  /** 等捲動停下來。 */
  const rest = async () => {
    await page.evaluate(() => { window.count = 0; window.lastY = null; });
    await page.waitForFunction(() => { const y = scrollY; const w = window; const same = w.lastY === y; w.count = same ? (w.count || 0) + 1 : 0; w.lastY = y; return w.count > 12; }, null, { polling: 'raf' });
  };
  const click = async sel => { await page.locator(sel).first().click(); await rest(); };
  const top = sel => page.locator(sel).first().evaluate(e => e.getBoundingClientRect().top);
  const at = () => page.evaluate(() => scrollY);
  /** 每次請求在畫面上的位置（兩種視圖一樣用），固定條的下緣，正在讀的是第幾次、哪一步。 */
  const look = () => page.evaluate(() => {
    const r = e => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; };
    const q = s => document.querySelector(s);
    const lanes = q('.sq-l');
    const bands = [...document.querySelectorAll('.ucd g[id*="-sq-"]')].map(r);
    const end = q('.sq-b') ? r(q('.sq-b')).bottom : 0;
    const now = q('.sq-now:not([hidden])') || [...document.querySelectorAll('.rq > header .now')].find(x => x.textContent);
    return {
      y: Math.round(scrollY), h: innerHeight, over: document.documentElement.scrollWidth - innerWidth,
      bar: r(q('.ucv-top')), head: lanes ? r(lanes).bottom : r(q('.ucv-top')).bottom,
      reqs: lanes ? bands.map((b, i) => ({ top: b.top, bottom: bands[i + 1]?.top ?? end })) : [...document.querySelectorAll('.rq')].map(r),
      rail: [...document.querySelectorAll('.rail button')].map(e => ({ ...r(e), text: e.innerText, on: e.hasAttribute('aria-current') })),
      cur: q('.row.cur, .ucd .cur[data-uid]')?.dataset.uid || null, now: now?.innerText || ''
    };
  });
  return { ...p, rest, click, top, at, look, on: async () => (await look()).rail.findIndex(x => x.on) };
}
const near = (a, b, msg, by = 1.5) => assert.ok(Math.abs(a - b) <= by, `${msg}：${a} → ${b}`);

for (const view of ['steps', 'sequence']) {
  ui(`首屏（${view}）：不滾動就看到四次請求的先後和結果，讀完第一次請求，也看得到下一次是誰`, async t => {
    const p = await read(t, { view });
    const v = await p.look();
    assert.equal(v.y, 0);
    assert.equal(v.rail.length, 4);
    for (const [i, x] of v.rail.entries()) {
      assert.ok(x.bottom <= v.h, `第 ${i + 1} 次請求在首屏`);
      const r = SCENARIOS[0].requests[i];
      for (const k of [r.name, r.result, r.state]) assert.ok(x.text.includes(k), `${x.text} 缺少 ${k}`);
    }
    assert.ok(v.reqs[0].bottom < v.h && v.reqs[1].top + 26 < v.h, '第一次請求整段和第二次的標題都在首屏');
    // 常用的筆記本寬度下，三個發起方加三個系統不用橫向捲動；標題不只剩一個字換行
    if (view === 'sequence') assert.equal(await p.page.evaluate(() => { const b = document.querySelector('.sq-b'); return b.scrollWidth - b.clientWidth; }), 0);
    assert.ok(await p.page.locator('.pick button:visible').evaluateAll(l => l.every(b => b.offsetTop === l[0].offsetTop)), '場景只佔一行');
  });

  ui(`連續點第三次、第四次、再回第三次（${view}）：同一屏對照，頁面不再跳，入口一直在`, async t => {
    const p = await read(t, { view, size: { width: 1366, height: 700 } });
    await p.click('.rail [data-jump="2"]');
    const a = await p.look();
    assert.ok(a.reqs[2].top >= a.head - 1 && a.reqs[2].bottom <= a.h, '第三次請求沒有被固定條遮住，整段看得到');
    assert.ok(a.bar.top >= 0 && a.rail.every(x => x.top >= a.bar.bottom - 1 && x.bottom <= a.h), '場景、視圖切換和四次請求的入口都還在');
    assert.ok(a.reqs[3].bottom <= a.h, '第四次請求也在同一屏：兩次超時可以直接對照');
    for (const [i, who] of [[3, '第四次'], [2, '第三次'], [2, '重複點第三次']]) {
      await p.click(`.rail [data-jump="${i}"]`);
      const b = await p.look();
      assert.equal(b.y, a.y, `${who}：頁面沒有再動`);
      assert.equal(await p.on(), i, who);
    }
    // 兩次處理為什麼不同：走進哪條分支寫在步驟上
    const text = await p.page.locator('.ucv-main').innerText();
    assert.match(text, /任務等的已經不是現在這一方/);
    // 時序圖的方框只有一行：條件太長時省略條件，動作留著
    assert.match(text, view === 'steps' ? /任務等的就是現在這一方：把申請單置為「逾期關閉」/ : /任務等.*…把申請單置為「逾期關閉」/);
  });
}

ui('捲到哪裡，提示就說哪裡：請求列表、固定標題行和眼前的正文一致', async t => {
  for (const view of ['steps', 'sequence']) {
    const p = await read(t, { view, size: { width: 1280, height: 520 } });
    const max = await p.page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    const seen = new Set();
    for (let y = 260; y < max; y += 90) {
      await p.page.evaluate(v => scrollTo({ top: v, behavior: 'instant' }), y);
      await p.rest();
      const v = await p.look();
      const i = v.rail.findIndex(x => x.on);
      seen.add(i);
      assert.ok(v.reqs[i].bottom > v.head - 60 && v.reqs[i].top < v.h, `${view} ${y}：標出的第 ${i + 1} 次請求在畫面上`);
      const row = v.cur && await p.page.locator(`[data-uid="${v.cur}"]`).evaluate(e => { const b = (e.querySelector(':scope > .line') || e).getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; });
      if (row) assert.ok(v.cur.startsWith(`s1:${i}:`) && row.bottom > v.head && row.top < v.h, `${view} ${y}：標出的步驟 ${v.cur} 屬於這一次請求，而且看得到`);
      if (v.reqs[i].top < v.head - 2 && v.reqs[i].bottom > v.head + 40) {
        if (view === 'sequence') assert.match(v.now, new RegExp(`第 ${i + 1} 次請求`), `${view} ${y}`);
        // 只剩這次請求的結果那一行時，沒有正在看的步驟
        if (v.cur) assert.match(v.now, /正在看/, `${view} ${y}`);
      }
    }
    assert.deepEqual([...seen].sort(), [0, 1, 2, 3], `${view}：每次請求都輪到過`);
  }
});

ui('點開一步、展開子用例再收起：點的那一行不動，同名的另一處不受影響；切到時序圖再切回來還是同一步', async t => {
  const p = await read(t, { size: { width: 1366, height: 650 } });
  await p.click('.rail [data-jump="1"]');
  await p.page.evaluate(() => scrollBy({ top: 40, behavior: 'instant' }));
  await p.rest();
  // 主路徑第 2 步在第一、二次請求裡各走一次：只展開第二次的
  const inc = '.line[data-uc-inc-toggle="s1:1:2"]';
  const y0 = await p.top(inc);
  await p.click(inc);
  near(y0, await p.top(inc), '展開子用例時點的那一行');
  assert.deepEqual(await p.page.locator('.row.inc').evaluateAll(l => l.map(x => [x.dataset.uid, x.classList.contains('open')])), [['s1:0:1', false], ['s1:1:2', true]]);
  assert.equal(await p.page.locator('[data-uid="s1:1:2"] .rows.in > .row').count(), 3);
  const step = '.line[data-open="s1:1:1"]';
  const y1 = await p.top(step);
  await p.click(step);
  near(y1, await p.top(step), '點開一步時點的那一行');
  assert.ok(await p.page.locator('[data-uid="s1:1:0"]').isVisible() && await p.page.locator('[data-uid="s1:1:2"] > .line').isVisible(), '前後的步驟還看得到');
  const y2 = await p.top(inc);
  await p.click(inc);
  near(y2, await p.top(inc), '收起子用例時點的那一行');

  await p.click('[data-mode=sequence]');
  let v = await p.look();
  assert.equal(v.cur, 's1:1:2', '時序圖標出剛才讀的那一步');
  assert.equal(await p.on(), 1);
  const box = await p.page.locator('.ucd .cur[data-uid]').evaluate(e => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; });
  assert.ok(box.top >= v.head && box.bottom <= v.h, '那一步在畫面上，沒有被遮住');
  await p.click('[data-mode=steps]');
  v = await p.look();
  assert.equal(v.cur, 's1:1:2');
  assert.ok(await p.page.locator('[data-uid="s1:1:1"].open').count(), '展開狀態還在');
});

ui('時序圖點方框看詳情，「在步驟裡看」去的是同一次請求的那一步', async t => {
  const p = await read(t, { view: 'sequence' });
  await p.click('.rail [data-jump="2"]');
  // 第 3 步在第二、三、四次請求裡都有
  const y = await p.at();
  await p.click('.ucd [data-pop="s1:2:0"]');
  assert.equal(await p.at(), y, '打開詳情時頁面不動');
  const pop = await p.page.locator('.pop').boundingBox();
  assert.ok(pop.y + pop.height <= 800, '詳情整塊在畫面上');
  assert.match(await p.page.locator('.pop').innerText(), /排程平台 → 申請服務/);
  await p.click('.pop [data-go]');
  const v = await p.look();
  assert.equal(v.cur, 's1:2:0');
  assert.equal(await p.on(), 2);
  assert.ok(await p.page.locator('[data-uid="s1:2:0"].open').count(), '詳情在步驟裡也是打開的');
});

ui('去看另一個場景、子用例再回來：回到原來的位置和展開狀態', async t => {
  const p = await read(t, { size: { width: 1366, height: 650 } });
  await p.click('.rail [data-jump="2"]');
  await p.click('.line[data-open="s1:2:1"]');
  const step = '[data-uid="s1:2:1"] > .line';
  const y = await p.top(step);
  await p.click('.pick [data-way=s2]');
  let v = await p.look();
  assert.ok(v.bar.top >= 0 && v.reqs[0].top >= v.head - 1 && v.reqs[0].top < v.head + 40, '換場景：從第一次請求開始，入口還在');
  assert.match(p.page.url(), /way=s2/);
  await p.click('.pick [data-way=s1]');
  near(y, await p.top(step), '換回來時那一步的位置', 4);
  assert.ok(await p.page.locator('[data-uid="s1:2:1"].open').count());

  // 子用例頁：瀏覽器的返回，和頁面上的「回到《父用例》」
  await p.click('.rail [data-jump="1"]');
  await p.click('.line[data-uc-inc-toggle="s1:1:2"]');
  const inc = '[data-uid="s1:1:2"] > .line';
  await p.page.locator('[data-uid="s1:1:2"] a[data-child]').first().scrollIntoViewIfNeeded();
  await p.rest();
  for (const back of ['browser', 'link', 'reload']) {
    const y0 = await p.top(inc);
    await p.page.waitForTimeout(250);
    if (back === 'reload') await p.page.reload();
    else {
      await p.page.locator('[data-uid="s1:1:2"] a[data-child]').click();
      await p.page.waitForFunction(id => document.querySelector('#description')?.textContent.startsWith(id) && document.querySelector('.uc-trail'), f.child);
      assert.match(await p.page.locator('.uc-trail').innerText(), /回到《處理需要雙方確認的申請》[\s\S]*第 2 次請求 · 乙方補充資訊 · 第 2 步/);
      if (back === 'browser') await p.page.goBack(); else await p.page.click('.uc-trail a');
    }
    await p.page.waitForFunction(id => document.querySelector('#description')?.textContent.startsWith(id) && document.querySelector('.row.inc.open'), f.main);
    await p.rest();
    near(y0, await p.top(inc), `${back}：回來時那一步的位置`, 4);
    assert.equal(await p.on(), 1, back);
  }
  // 從別處重新打開：從頭讀
  await p.goto(`doc/${f.main}`);
  await p.rest();
  assert.equal(await p.at(), 0);
});

ui('窄窗口：請求列表在上面，標題行給上一次、下一次；目標不被遮住，頁面不橫向溢出', async t => {
  for (const view of ['steps', 'sequence']) {
    const p = await read(t, { view, size: { width: 480, height: 800 } });
    let v = await p.look();
    assert.ok(v.over <= 0, `${view}：頁面沒有橫向溢出`);
    assert.ok(v.rail.every((x, i) => x.text.includes(SCENARIOS[0].requests[i].state)), '概覽讀得全');
    const on = p.page.locator('.pick .on span');
    assert.ok(await on.evaluate(e => e.offsetWidth <= e.parentElement.clientWidth), `${view}：選中的場景名稱讀得全`);
    await p.click('.rail [data-jump="0"]');
    await p.page.evaluate(() => scrollBy({ top: document.querySelector('.ucv-main').getBoundingClientRect().top - document.querySelector('.ucv-top').offsetHeight - 90, behavior: 'instant' }));
    await p.rest();
    for (const i of [1, 2, 3]) {
      const nav = view === 'steps' ? `[data-seg="${i - 1}"] .nav [data-jump="${i}"]` : `.sq-now .nav [data-jump="${i}"]`;
      await p.click(nav);
      v = await p.look();
      assert.ok(v.reqs[i].top >= v.head - 1 && v.reqs[i].top < v.h - 100, `${view}：第 ${i + 1} 次請求的標題看得到（${v.reqs[i].top}，固定條到 ${v.head}）`);
      assert.equal(await p.on(), i);
    }
  }
});

ui('場景多的時候：一行放不下的在清單裡，選了以後在那一行看得到；短用例沒有多餘的列表', async t => {
  const p = await read(t, { size: { width: 1100, height: 700 } });
  assert.match(await p.page.locator('.ways-all summary').innerText(), /^另 \d 種$/);
  await p.page.click('.ways-all summary');
  const list = p.page.locator('.ways-all [data-way]');
  assert.equal(await list.count(), SCENARIOS.length + 1);
  assert.match(await list.nth(5).innerText(), /甲方趕在到期前確認\s+5 次請求 · 最後已生效/);
  await list.nth(5).click();
  assert.equal(await p.page.locator('.pick .on:visible').innerText(), '甲方趕在到期前確認');
  assert.equal((await p.look()).rail.length, 5);

  await p.page.setViewportSize({ width: 1366, height: 650 });
  await p.goto(`doc/${f.short}?view=steps`);
  const v = await p.look();
  assert.equal(v.rail.length, 0);
  assert.ok(v.reqs[0].bottom < v.h, '一次請求的短用例一屏讀完');
});

ui('資訊欄：筆記本寬度預設收起，把寬度讓給正文；打開以後記住', async t => {
  const p = await read(t);
  const side = p.page.locator('.doc-side');
  assert.equal(await side.isVisible(), false);
  await p.page.click('#doc-side-toggle');
  assert.ok(await side.isVisible());
  assert.match(await side.innerText(), /可信度/);
  await p.goto(`doc/${f.short}`);
  assert.ok(await side.isVisible(), '換一篇還是打開的');
});

/** 時序圖裡的方框：畫在哪條線上、位置和大小、寫了什麼；type 相同的方框內容種類一樣（有沒有條件、是不是子用例）。 */
const boxesOf = p => p.page.evaluate(() => {
  const lanes = [...document.querySelectorAll('.sq-b .life')].map(l => Number(l.getAttribute('x1')));
  return [...document.querySelectorAll('.sq .box')].map(g => {
    const b = g.querySelector('rect').getBBox();
    const texts = [...g.querySelectorAll('text:not(.no)')];
    const mid = b.x + b.width / 2;
    return {
      key: g.dataset.key, x: b.x, w: b.width, h: b.height, lane: lanes.findIndex(x => Math.abs(x - mid) < 1), cut: g.hasAttribute('data-cut'),
      type: `${g.querySelector('.lk') ? '子用例' : '步驟'}${g.querySelector('.cd') ? '帶條件' : ''}`, text: texts.map(x => x.textContent).join('|'), label: g.getAttribute('aria-label'),
      inside: texts.every(x => { const q = x.getBBox(); return q.x >= b.x && q.x + q.width <= b.x + b.width; }), near: lanes.filter(x => Math.abs(x - mid) >= 1 && x > b.x && x < b.x + b.width).length
    };
  });
});

ui('時序圖的方框：同一條泳道同寬對齊，同一類同高，放不下的用 … 省略並留住動作', async t => {
  // 各台電腦的字寬不同：再用每個字寬 1 像素的樣式走一遍，字照樣在框裡
  const WIDE = '.ucd .box text{letter-spacing:1px}';
  for (const [width, css] of [[1440], [1100], [480], [1440, WIDE]]) {
    const p = await read(t, { id: 'long', view: 'sequence', size: { width, height: 800 } });
    if (css) await p.page.addStyleTag({ content: css });
    await p.page.evaluate(() => document.querySelector('[data-uc-expand="all"]').click());
    const list = await boxesOf(p);
    assert.deepEqual(list.map(b => b.key), ['1', '2', '3a.1', '1', '2', '3', '4.1', '4.2', '5']);
    assert.equal(new Set(list.map(b => b.w)).size, 1, `${width}：長短不一的步驟都一樣寬`);
    for (const lane of new Set(list.map(b => b.lane))) assert.equal(new Set(list.filter(b => b.lane === lane).map(b => b.x)).size, 1, `${width}：同一條泳道上下對齊`);
    assert.deepEqual([...new Set(list.map(b => b.lane))], [1, 2, 3], '方框以自己系統的線為中心');
    assert.ok(list.every(b => b.inside && !b.near), `${width}：字不出框，框不碰鄰居的線`);
    for (const type of ['步驟', '步驟帶條件']) assert.equal(new Set(list.filter(b => b.type === type).map(b => b.h)).size, 1, `${width}：${type}同高`);
    // 省略過的才標記；讀屏讀到的是全文
    assert.ok(list.every(b => b.cut === b.text.includes('…')), JSON.stringify(list.map(b => [b.text, b.cut])));
    assert.ok(!list.some(b => b.label.includes('…')));
    const third = list.find(b => b.key === '3');
    assert.match(third.text, /^如果改….*把申請單退回/);
    assert.match(third.label, /如果改動涉及金額、日期或參與方這三類關鍵欄位，把申請單退回「等待乙方確認」並作廢之前的確認/);
    assert.match(list.find(b => b.key === '3a.1').label, /情況：只改了備註或聯絡方式，不影響乙方已經確認過的內容/);
  }
});

ui('懸停看全文：步驟、條件、子用例名稱都寫全；圖、方框和頁面都不動，點擊照舊看詳情、展開子用例', async t => {
  const p = await read(t, { id: 'long', view: 'sequence', size: { width: 1100, height: 700 } });
  const page = p.page;
  const tip = page.locator('.sq .tip');
  const box = i => page.locator('.sq .box').nth(i).locator('rect').first();
  // 捲動位置、整頁高度、每個方框的位置和大小、圖的內容：懸停前後要一模一樣
  const shape = () => page.evaluate(() => ({
    y: scrollY, x: document.querySelector('.sq-b').scrollLeft, page: [document.documentElement.scrollHeight, document.documentElement.scrollWidth], sq: document.querySelector('.sq').getBoundingClientRect().toJSON(),
    boxes: [...document.querySelectorAll('.sq .box, .sq .box rect, .sq .box text')].map(e => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].join(); }), svg: document.querySelector('.sq-b').innerHTML
  }));
  const FULL = [
    [1, ['2 逐項比對更正前後的內容，記下改了哪些欄位、由誰在什麼時候改的，並保留更正前的版本供雙方查閱']],
    [2, ['情況：只改了備註或聯絡方式，不影響乙方已經確認過的內容', '3a.1 只更新備註和聯絡方式，申請單維持原來的狀態，也不再通知乙方重新確認']],
    [6, ['4 重新登記等待期限，並提醒目前需要處理的那一方儘快確認', '子用例 · 重新計算等待期限，並把提醒發給目前需要處理的那一方（2 步）']]
  ];
  for (const [i, lines] of FULL) {
    await box(i).scrollIntoViewIfNeeded();
    await page.mouse.move(5, 300);
    await p.rest();
    const before = await shape();
    await box(i).hover({ position: { x: 90, y: 10 } });
    await tip.waitFor({ state: 'visible' });
    assert.deepEqual((await tip.innerText()).split(/\n+/), lines);
    assert.deepEqual(await shape(), before, `第 ${i} 個方框：懸停時什麼都不動`);
    const at = await page.evaluate(n => { const r = e => e.getBoundingClientRect(); const a = r(document.querySelector('.sq .tip')); const b = r(document.querySelectorAll('.sq .box')[n].querySelector('rect')); return { over: a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top, seen: a.top >= 0 && a.bottom <= innerHeight && a.left >= 0 && a.right <= innerWidth }; }, i);
    assert.deepEqual(at, { over: false, seen: true }, '全文不蓋住方框本身，整段在畫面裡');
    await page.mouse.move(5, 300);
    await tip.waitFor({ state: 'hidden' });
    assert.deepEqual(await shape(), before, `第 ${i} 個方框：移出後和原來一樣`);
  }

  // 字都寫全了的方框不彈
  for (const i of [7, 0]) {
    await box(i).scrollIntoViewIfNeeded();
    await box(i).hover();
    await page.waitForTimeout(250);
    assert.ok(await tip.isHidden());
  }

  // 點擊照舊：詳情換掉全文；關掉詳情再移上去又有
  await box(1).hover();
  await tip.waitFor({ state: 'visible' });
  await box(1).click();
  await page.waitForSelector('.pop');
  await page.waitForTimeout(250);
  assert.ok(await tip.isHidden(), '詳情打開時不重複顯示');
  assert.match(await page.locator('.pop h3').innerText(), /2 申請服務：逐項比對更正前後的內容.*供雙方查閱/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.pop').count(), 0);

  // 鍵盤移到方框上也看得到全文，Esc 收起；子用例照舊展開、收起
  await page.mouse.move(5, 300);
  await page.locator('.sq .box').nth(0).focus();
  await page.keyboard.press('Tab');
  await tip.waitFor({ state: 'visible' });
  assert.match(await tip.innerText(), /^2 逐項比對/);
  await page.keyboard.press('Escape');
  assert.ok(await tip.isHidden());
  await page.locator('.sq .tg').click();
  assert.deepEqual((await boxesOf(p)).slice(-3).map(b => b.key), ['4.1', '4.2', '5']);
  await page.locator('.sq .tg').click();
  assert.equal((await boxesOf(p)).at(-2).key, '4');
});
