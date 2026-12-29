// 文檔正文的行內代碼（真實瀏覽器）：加粗、斜體的代碼兩種樣式都看得到；長的欄位清單在逗號後換行、不超出也不被裁掉。
// 閱讀頁、編輯器預覽、文檔庫的預覽欄用同一個渲染器，三處一起量。資料是虛構的。
import assert from 'node:assert/strict';
import { uiSuite } from './ui.js';

const FIELDS = Array.from({ length: 24 }, (_, i) => `demo_field_${['id', 'name', 'status', 'created_at', 'warehouse_code', 'quantity'][i % 6]}_${i}`);
const PACKED = FIELDS.join(',');
const BODY = [
  '## 數據表', '**`demo_order`**', `\`${FIELDS.join(', ')}\``, '**`demo_order_detail`**', `\`${PACKED}\``,
  `唯一鍵由 \`${PACKED}\` 組成，*\`demo_order_log\`* 是日誌表。`, `- \`${PACKED}\`\n- 索引 \`idx_order\``,
  `| 表 | 欄位 | 說明 |\n| --- | --- | --- |\n| **\`demo_order_detail\`** | \`${PACKED}\` | 明細 |`,
  `\`${'x'.repeat(300)}\``, '```sql\nSELECT **a** FROM demo_order;\n```'
].join('\n\n');
let id = '';

const { server, ui, open } = await uiSuite({
  setup: async s => {
    const r = await s.admin('POST', '/api/v1/docs', { title: '示例數據表說明', folder: '示例', summary: '虛構資料', body: BODY });
    assert.ok(r.status < 300, JSON.stringify(r.body));
    id = r.body.data.id;
  }
});
/** 三個顯示正文的地方：[頁面, 正文所在的元素] */
const PLACES = () => ({ 閱讀頁: [`doc/${id}`, '#doc-prose'], 編輯器預覽: [`doc-edit/${id}`, '#md-preview'], 預覽欄: [`docs?sel=${id}`, '.preview-prose'] });

const show = async (p, [hash, root]) => {
  await p.goto(hash);
  const box = p.page.locator(root);
  await box.waitFor({ state: 'attached' });
  if (root === '.preview-prose') await box.evaluate(e => { e.closest('details').open = true; });
  await box.locator('code').first().waitFor();
  return box;
};

/** 畫歪的地方：代碼超出正文（表格可以橫向捲動，量到捲動框為止）、欄位名放得下卻被拆成兩行。在瀏覽器裡執行。 */
function problems(root) {
  const out = [];
  if (document.scrollingElement.scrollWidth > document.documentElement.clientWidth + 1) out.push('整頁橫向溢出');
  for (const code of root.querySelectorAll('code')) {
    const cell = code.closest('td');
    const box = (cell || root).getBoundingClientRect();
    const range = document.createRange();
    const name = code.textContent.slice(0, 24);
    range.selectNodeContents(code);
    if (Math.max(...[...range.getClientRects()].map(r => r.right)) > box.right + 1) out.push(`超出${cell ? '格子' : '正文'}：${name}`);
    if (code.closest('pre')) continue;
    // 一行最多能放多寬：框的內容寬，或所在段落的內容寬減去代碼左右的留白
    const holder = code.matches('.code-box') ? code : code.closest('p,li,td');
    const css = getComputedStyle(holder);
    const room = holder.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) - (holder === code ? 0 : 10);
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      for (const m of walker.currentNode.data.matchAll(/[a-w]\w+,?/g)) {
        range.setStart(walker.currentNode, m.index);
        range.setEnd(walker.currentNode, m.index + m[0].length);
        const rects = [...range.getClientRects()];
        if (new Set(rects.map(r => Math.round(r.top))).size > 1 && rects.reduce((n, r) => n + r.width, 0) <= room) out.push(`拆成兩行：${m[0]}（${cell ? '表格' : '正文'}）`);
      }
    }
  }
  return out;
}

ui('加粗、斜體的行內代碼：三處都同時有兩種樣式，沒有多餘的星號，樣子一致', async t => {
  const p = await open(t, 'docs');
  const seen = {};
  for (const [name, place] of Object.entries(PLACES())) {
    const box = await show(p, place);
    const got = await box.evaluate(root => {
      const css = (sel, ...keys) => { const c = getComputedStyle(root.querySelector(sel)); return Object.fromEntries(keys.map(k => [k, c[k]])); };
      return {
        strong: css('strong > code', 'fontWeight', 'fontFamily', 'backgroundColor'),
        em: css('em > code', 'fontStyle', 'fontFamily', 'backgroundColor'),
        box: css('p > .code-box', 'display', 'backgroundColor', 'borderTopWidth'),
        stars: [...root.querySelectorAll('p,li,td')].filter(e => e.textContent.includes('*')).length,
        pre: root.querySelector('pre').textContent
      };
    });
    assert.ok(Number(got.strong.fontWeight) >= 600 && /mono/i.test(got.strong.fontFamily), name);
    assert.equal(got.em.fontStyle, 'italic', name);
    assert.notEqual(got.strong.backgroundColor, 'rgba(0, 0, 0, 0)', `${name}：代碼有底色`);
    assert.equal(got.stars, 0, name);
    assert.equal(got.pre, 'SELECT **a** FROM demo_order;', '代碼塊原樣');
    seen[name] = got;
  }
  assert.deepEqual(seen.編輯器預覽, seen.閱讀頁);
  assert.deepEqual(seen.預覽欄, seen.閱讀頁);
});

ui('長的欄位清單：1440 到 320 寬（含放大到 200% 時的寬度）都不超出、不裁掉，也不把欄位名拆開', async t => {
  const p = await open(t, 'docs');
  const found = [];
  for (const [name, place] of Object.entries(PLACES())) {
    for (const width of [1440, 1100, 820, 720, 390, 320]) {
      await p.page.setViewportSize({ width, height: 900 });
      const box = await show(p, place);
      found.push(...(await box.evaluate(problems)).map(x => `${name} @${width} ${x}`));
    }
  }
  assert.deepEqual(found, []);
});

ui('換行的位置不進複製的文字；原文和 API 返回的正文不變', async t => {
  const p = await open(t, `doc/${id}`);
  const copied = await p.page.locator('#doc-prose p > .code-box').nth(1).evaluate(e => { const s = getSelection(); s.selectAllChildren(e); return s.toString(); });
  assert.equal(copied, PACKED);
  const r = await server().admin('GET', `/api/v1/docs/${id}`);
  assert.equal(r.body.data.body.trim(), BODY);
});
