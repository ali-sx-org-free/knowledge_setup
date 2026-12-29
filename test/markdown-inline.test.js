// 文檔正文的行內語法：粗體、斜體、刪除線和代碼、鏈接、引用互相嵌套；已有文檔的寫法照舊；代碼原樣保留、一律轉義。
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, renderInline, parseSections, extractRefs } from '../web/assets/markdown.js';

const inline = (md, opts) => renderInline(md, opts);
const each = (cases, opts) => { for (const [md, html] of cases) assert.equal(inline(md, opts), html, md); };
const LINK = 'target="_blank" rel="noopener noreferrer"';

test('粗體、斜體、刪除線裡的行內代碼：兩種樣式都有，沒有多餘的星號', () => {
  assert.equal(renderMarkdown('**`demo_order`**\n\n**`demo_order_detail`**').html, '<p><strong><code>demo_order</code></strong></p>\n<p><strong><code>demo_order_detail</code></strong></p>');
  each([
    ['**`a`**、**`b`**', '<strong><code>a</code></strong>、<strong><code>b</code></strong>'],
    ['__`a`__', '<strong><code>a</code></strong>'],
    ['*`a`* 和 _`b`_', '<em><code>a</code></em> 和 <em><code>b</code></em>'],
    ['***`a`***', '<em><strong><code>a</code></strong></em>'],
    ['~~`a`~~', '<del><code>a</code></del>'],
    ['**表 `demo_order` 的說明**：主表', '<strong>表 <code>demo_order</code> 的說明</strong>：主表'],
    ['**先 *再 `a`* 後**', '<strong>先 <em>再 <code>a</code></em> 後</strong>'],
    ['***甲** 乙*', '<em><strong>甲</strong> 乙</em>'],
    ['***甲* 乙**', '<strong><em>甲</em> 乙</strong>']
  ]);
});

test('粗體裡的鏈接和引用、鏈接文字裡的代碼', () => {
  each([
    ['**[說明](https://a.test/x)**', `<strong><a href="https://a.test/x" ${LINK}>說明</a></strong>`],
    ['[`order_id`](https://a.test/x)', `<a href="https://a.test/x" ${LINK}><code>order_id</code></a>`],
    ['[**`order_id`**](#doc/DOC-0001)', '<a href="#doc/DOC-0001"><strong><code>order_id</code></strong></a>'],
    ['[<https://b.test>](https://a.test)', `<a href="https://a.test" ${LINK}>&lt;https://b.test&gt;</a>`],
    ['[`a`](javascript:x)', '<span class="unsafe-link" title="javascript:x"><code>a</code></span>']
  ]);
  const resolveRef = (id, anchor) => ({ label: '可售<庫存>', state: 'ok', href: `#x/${id}${anchor ? `/${anchor}` : ''}` });
  assert.match(inline('**見 [[S-INV-0012]]**', { resolveRef }), /^<strong>見 <a class="ref ref-ok" href="#x\/S-INV-0012"[^>]*>.*可售&lt;庫存&gt;<\/a><\/strong>$/);
  const file = () => ({ label: '對照表.csv', file: { version: 'v1' } });
  assert.match(inline('**[[FILE-0001]]**', { resolveRef: file }), /^<strong><span class="file-ref [^]*<\/span><\/strong>$/);
  assert.match(renderMarkdown('[[FILE-0001]]', { resolveRef: file }).html, /^<div class="file-card /, '單獨成段的附件還是卡片');
  assert.equal(inline('**![圖](assets/a.png)**', { assetUrl: n => `/f/${n}` }), '<strong><img src="/f/a.png" alt="圖" loading="lazy"></strong>');
});

test('行內代碼原樣保留 Markdown 符號，HTML 一律轉義', () => {
  each([
    ['`a ** b` 和 `c ** d`', '<code>a ** b</code> 和 <code>c ** d</code>'],
    ['`**x**` `_y_` `[z](https://a.test)` `[[S-INV-0012]]`', '<code>**x**</code> <code>_y_</code> <code>[z](https://a.test)</code> <code>[[S-INV-0012]]</code>'],
    ['``a ` b``', '<code>a ` b</code>'],
    ['`` `a` ``', '<code>`a`</code>'],
    ['**`<b>&"`**', '<strong><code>&lt;b&gt;&amp;&quot;</code></strong>'],
    ['**<img src=x onerror=alert(1)>**', '<strong>&lt;img src=x onerror=alert(1)&gt;</strong>'],
    ['`<script>x()</script>`', '<code>&lt;script&gt;x()&lt;/script&gt;</code>'],
    ['[甲 `](https://a.test)` 乙](https://b.test)', '[甲 <code>](https://a.test)</code> 乙](https://b.test)']
  ]);
  assert.equal(renderMarkdown('寫成 `<!-- 提示 -->`<!-- 真的提示 -->，``<!-- ` -->``。\n\n<!-- 多行 `a\n提示` -->完').html, '<p>寫成 <code>&lt;!-- 提示 --&gt;</code>，<code>&lt;!-- ` --&gt;</code>。</p>\n<p>完</p>', '代碼裡的註釋是正文，其他註釋不顯示');
});

test('已有文檔的寫法照舊；沒配上的標記照原樣顯示', () => {
  each([
    ['**重點**是', '<strong>重點</strong>是'],
    ['這是**「重點」**。', '這是<strong>「重點」</strong>。'],
    ['**甲****乙**', '<strong>甲</strong><strong>乙</strong>'],
    ['** 標題： **內容', '<strong> 標題： </strong>內容'],
    ['這是*重點*和_重點_', '這是<em>重點</em>和<em>重點</em>'],
    ['demo_order_detail、a*b*c', 'demo_order_detail、a*b*c'],
    ['**沒有結尾 `a`', '**沒有結尾 <code>a</code>'],
    ['`沒有結尾 **甲**', '`沒有結尾 <strong>甲</strong>'],
    ['手機 138****1234', '手機 138****1234'],
    ['**甲 ~~乙** 丙~~', '<strong>甲 ~~乙</strong> 丙~~'],
    // 運算符、通配符和欄位名不是標記
    ['3 * 4 * 5', '3 * 4 * 5'],
    ['`a` * `b` * `c`', '<code>a</code> * <code>b</code> * <code>c</code>'],
    ['2 ** 3，見 `pow`，或 2 ** 4', '2 ** 3，見 <code>pow</code>，或 2 ** 4'],
    ['user__name__id', 'user__name__id']
  ]);
});

test('標題、列表、引用塊、表格用同一套行內語法；錨點、目錄、章節切分和引用提取不變', () => {
  const md = '## 表 **`demo_order`**\n\n- **`id`**：主鍵\n  - *`no`*\n\n> **`a`**\n\n| 表 | 欄位 |\n| --- | --- |\n| **`demo_order`** | `a \\| b` |\n\n```sql\nSELECT **`a`**, b\n```\n\n見 [[S-INV-0012]]、`[[A-0001]]`';
  const { html, toc } = renderMarkdown(md);
  assert.ok(html.includes('<h2 id="sec-表-demo_order" data-anchor="表-demo_order">表 <strong><code>demo_order</code></strong></h2>'));
  assert.ok(html.includes('<li><strong><code>id</code></strong>：主鍵<ul><li><em><code>no</code></em></li></ul></li>'));
  assert.ok(html.includes('<blockquote><p><strong><code>a</code></strong></p></blockquote>'));
  assert.ok(html.includes('<td><strong><code>demo_order</code></strong></td><td><code>a | b</code></td>'));
  assert.ok(html.includes('<pre data-lang="sql"><code>SELECT **`a`**, b</code></pre>'), '代碼塊原樣');
  assert.deepEqual(toc, [{ level: 2, text: '表 demo_order', anchor: '表-demo_order' }]);
  assert.deepEqual(parseSections(md).map(s => s.anchor), ['表-demo_order']);
  assert.deepEqual(extractRefs(md).map(r => r.id), ['S-INV-0012']);
});

test('長的欄位清單：逗號後可以換行，文字不變；整段都是時顯示成一個框', () => {
  const list = Array.from({ length: 12 }, (_, i) => `demo_field_${i}`);
  const text = h => h.replace(/<[^>]+>/g, '');
  const packed = inline(`\`${list.join(',')}\``);
  assert.ok(packed.startsWith('<code class="code-long code-box">demo_field_0,<wbr>demo_field_1,<wbr>'));
  assert.equal(text(packed), list.join(','));
  const spaced = inline(`\`${list.join(', ')}\``);
  assert.ok(!spaced.includes('<wbr>'), '逗號後已經有空格');
  assert.equal(text(spaced), list.join(', '));
  assert.ok(inline(`欄位：\`${list.join(',')}\``).startsWith('欄位：<code class="code-long">'), '夾在文字裡的不成框');
  assert.equal(inline('`a&b;c`'), '<code>a&amp;b;<wbr>c</code>', '轉義出來的分號不算');
});

test('任意組合的標記：標籤都正確嵌套，也不會多出 HTML', () => {
  const parts = ['甲', 'b', ' ', '**', '*', '_', '__', '~~', '***', '`', '``', '<b>', '&', '[x](https://a.test)', '[', '](#q)', '[[S-INV-0012]]', '<https://a.test>', ','];
  let seed = 7;
  const next = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  for (let i = 0; i < 20000; i++) {
    const md = Array.from({ length: 1 + next(14) }, () => parts[next(parts.length)]).join('');
    const html = inline(md);
    const open = [];
    for (const [, close, name] of html.matchAll(/<(\/?)([a-z]+)[^>]*>/g)) {
      assert.ok(['strong', 'em', 'del', 'code', 'a', 'span', 'wbr'].includes(name), `${md} → ${html}`);
      if (name === 'wbr') continue;
      if (close) assert.equal(open.pop(), name, `${md} → ${html}`);
      else { assert.ok(name !== 'a' || !open.includes('a'), `鏈接裡沒有鏈接：${md} → ${html}`); open.push(name); }
    }
    assert.deepEqual(open, [], `${md} → ${html}`);
  }
});

test('很長的一行、很多沒配上的標記：不會越來越慢', () => {
  const start = performance.now();
  for (const s of ['*a '.repeat(40000), '*a '.repeat(30000) + 'b** '.repeat(30000), '_a '.repeat(30000) + 'b* '.repeat(30000), '`a'.repeat(40000)]) inline(s);
  assert.ok(performance.now() - start < 3000);
});
