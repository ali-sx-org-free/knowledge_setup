// 知識圖譜畫布（設計稿 docs/design/graph-canvas.md）：分島排版、名稱不重疊、分欄聚焦、篩選、網址狀態、領域鳥瞰的匯總。
// 這些都是瀏覽器端的純函數，測試裡用估算的文字寬度（沒有 canvas）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { islandLayout, localOf, placeLabels, labelBox, columnLayout } from '../web/assets/graph/layout.js';
import { makeMeasure, radius } from '../web/assets/graph/shared.js';
import { prepare, applyFilters, emptyFilters, toggleFacet, aggregateDomains, parseState, stateHash } from '../web/assets/graph/model.js';

const measure = makeMeasure();
const TYPES = ['系統', '業務對象', '流程', '規則', '指標'];
const RELS = ['依賴', '擁有', '產出', '消費', '約束', '計算自', '組成', '關聯'];
const LV = ['L0', 'L1', 'L1', 'L2'];

/** 固定的假資料：6 個領域、64 個主體、大部分關係在領域內。 */
function sample() {
  let s = 7;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const doms = ['WMS', 'PLN', 'INV', 'ORD', 'TMS', 'PUR'];
  const nodes = [];
  for (let i = 0; i < 64; i++) {
    const d = doms[i % doms.length];
    nodes.push({ id: `S-${d}-${String(i).padStart(4, '0')}`, name: `${d}主體${i}號`, type: TYPES[i % TYPES.length], domain: d, level: LV[i % LV.length], usage: Math.floor(rnd() * 160) });
  }
  const edges = [];
  for (let i = 0; i < 114; i++) {
    const a = nodes[Math.floor(rnd() * nodes.length)];
    const same = nodes.filter(n => n.domain === a.domain && n.id !== a.id);
    const b = rnd() < 0.75 ? same[Math.floor(rnd() * same.length)] : nodes[Math.floor(rnd() * nodes.length)];
    if (a.id === b.id) continue;
    edges.push({ id: `R-${i}`, from: a.id, to: b.id, type: RELS[i % RELS.length], level: LV[i % LV.length] });
  }
  return { nodes, edges };
}
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('分島排版：同樣的輸入每次結果相同，主體都在自己領域的島裡，島和島不重疊', () => {
  const { nodes, edges } = sample();
  const a = islandLayout(nodes, edges, { measure });
  const b = islandLayout(nodes, edges, { measure });
  assert.equal(a.pos.size, nodes.length);
  for (const [id, p] of a.pos) assert.deepEqual(b.pos.get(id), p, `${id} 位置不穩定`);
  assert.equal(a.islands.length, 6);
  for (const is of a.islands) {
    for (const id of is.ids) {
      const p = a.pos.get(id);
      assert.equal(nodes.find(n => n.id === id).domain, is.d);
      assert.ok(p.x >= is.x && p.x <= is.x + is.w && p.y >= is.y && p.y <= is.y + is.h, `${id} 不在 ${is.d} 島內`);
    }
  }
  for (let i = 0; i < a.islands.length; i++) for (let j = i + 1; j < a.islands.length; j++) assert.ok(!overlap(a.islands[i], a.islands[j]), `${a.islands[i].d} 和 ${a.islands[j].d} 重疊`);
});

test('分島排版：釘住的主體位置不變', () => {
  const { nodes, edges } = sample();
  const id = nodes[3].id;
  const L = islandLayout(nodes, edges, { measure, fixed: new Map([[id, { x: 12, y: 34 }]]) });
  const local = localOf(L, id, L.pos.get(id));
  assert.ok(Math.abs(local.x - 12) < 1e-6 && Math.abs(local.y - 34) < 1e-6, `釘住的主體跑到 ${JSON.stringify(local)}`);
});

test('名稱：100% 時擺出來的名稱互不重疊、不蓋住別的圓點，大多數名稱擺得下', () => {
  const { nodes, edges } = sample();
  const L = islandLayout(nodes, edges, { measure });
  const items = nodes.map(n => { const p = L.pos.get(n.id); return { id: n.id, x: p.x, y: p.y, r: radius(n), w: Math.min(116, measure(n.name, '11px system-ui')), h: 14, pri: n.usage }; });
  const placed = placeLabels(items);
  const boxes = items.filter(it => placed.get(it.id)).map(it => ({ id: it.id, ...labelBox(it, placed.get(it.id)) }));
  assert.ok(boxes.length >= nodes.length * 0.9, `只擺下 ${boxes.length}/${nodes.length} 個名稱`);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(boxes[i], boxes[j]), `${boxes[i].id} 和 ${boxes[j].id} 的名稱重疊`);
  for (const b of boxes) for (const it of items) if (it.id !== b.id) assert.ok(!overlap(b, { x: it.x - it.r, y: it.y - it.r, w: it.r * 2, h: it.r * 2 }), `${b.id} 的名稱蓋住 ${it.id}`);
});

test('聚焦分欄：指向它的在左、它指向的在右，按關係類型分組，超過上限收成「另外 N 個」，展開的鄰居排到外側一欄', () => {
  const nodes = [{ id: 'C', name: '中心', type: '系統', domain: 'WMS' }];
  const edges = [];
  for (let i = 0; i < 11; i++) { nodes.push({ id: `D${i}`, name: `依賴${i}`, type: '系統', domain: 'INV', usage: i }); edges.push({ id: `e${i}`, from: 'C', to: `D${i}`, type: '依賴', level: 'L1' }); }
  nodes.push({ id: 'P', name: '產出物', type: '業務對象', domain: 'WMS' }); edges.push({ id: 'ep', from: 'C', to: 'P', type: '產出', level: 'L1' });
  nodes.push({ id: 'I', name: '上游', type: '系統', domain: 'PLN' }); edges.push({ id: 'ei', from: 'I', to: 'C', type: '依賴', level: 'L1' });
  nodes.push({ id: 'X', name: '第二層', type: '指標', domain: 'PLN' }); edges.push({ id: 'ex', from: 'P', to: 'X', type: '計算自', level: 'L2' });
  const g = { nodes, edges };
  const c = columnLayout(g, { center: 'C', measure });
  const row = id => c.rows.find(r => r.id === id);
  assert.equal(row('I').side, 'L');
  assert.equal(row('P').side, 'R');
  assert.equal(c.heads.filter(h => h.col === 1 && h.side === 'R').map(h => h.type).join(','), '依賴,產出', '按關係類型的固定順序分組');
  assert.equal(c.rows.filter(r => r.type === '依賴' && r.side === 'R').length, 8);
  assert.deepEqual(c.more.map(m => m.n), [3]);
  assert.equal(row('D10').id, 'D10', '被問最多的排前面');
  assert.equal(row('P').hidden, 1, '產出物還有 1 個沒顯示的鄰居');
  assert.equal(row('X'), undefined);
  const opened = columnLayout(g, { center: 'C', measure, openGroups: new Set([c.more[0].key]) });
  assert.equal(opened.more.length, 0);
  assert.equal(opened.rows.filter(r => r.type === '依賴' && r.side === 'R').length, 11);
  const ex = columnLayout(g, { center: 'C', measure, expanded: new Set(['P']) });
  const x = ex.rows.find(r => r.id === 'X');
  assert.equal(x.col, 2);
  assert.equal(x.parent, 'P');
  assert.ok(x.x > ex.rows.find(r => r.id === 'P').x);
  assert.equal(ex.lines.find(l => l.id === 'ex').kind, 'expand');
  assert.equal(ex.lines.find(l => l.id === 'ep').kind, 'center');
});

test('篩選：點選只看它、加選、排除；計數按其他條件算', () => {
  const { nodes, edges } = sample();
  const g = prepare({ nodes, edges });
  const f = emptyFilters();
  toggleFacet(f, 'domain', 'WMS');
  let r = applyFilters(g, f);
  assert.ok([...r.visible].every(id => id.startsWith('S-WMS')));
  assert.equal(r.counts.domain.get('INV'), nodes.filter(n => n.domain === 'INV').length, '領域的計數不受領域篩選影響');
  toggleFacet(f, 'domain', 'INV', { mod: true });
  r = applyFilters(g, f);
  assert.ok([...r.visible].every(id => /^S-(WMS|INV)/.test(id)));
  toggleFacet(f, 'domain', 'WMS');
  assert.deepEqual([...f.domain.inc], ['WMS'], '不加修飾鍵點選 = 只看它');
  toggleFacet(f, 'domain', 'WMS');
  assert.equal(f.domain.inc.size, 0, '再點一次取消');
  toggleFacet(f, 'type', '規則', { alt: true });
  r = applyFilters(g, f);
  assert.ok([...r.visible].every(id => nodes.find(n => n.id === id).type !== '規則'));
  assert.ok(r.edges.every(e => r.visible.has(e.from) && r.visible.has(e.to)));
});

test('別名：預設收進主體，選「畫成點」才出現；失效關係預設不畫', () => {
  const data = {
    nodes: [{ id: 'A', name: '可售庫存', type: '指標', domain: 'INV' }, { id: 'B', name: 'ATP', type: '別名', domain: 'INV' }, { id: 'C', name: '庫存中心', type: '系統', domain: 'INV' }],
    edges: [{ id: 'r1', from: 'B', to: 'A', type: '別名', level: 'L1' }, { id: 'r2', from: 'C', to: 'A', type: '產出', level: 'E1' }]
  };
  const fold = prepare(data);
  assert.deepEqual(fold.nodes.map(n => n.id), ['A', 'C']);
  assert.deepEqual(fold.aliasesOf.get('A'), ['ATP']);
  assert.equal(fold.edges.length, 0);
  const all = prepare(data, { aliases: 'nodes', e1: true });
  assert.equal(all.nodes.length, 3);
  assert.equal(all.edges.length, 2);
});

test('網址狀態：看法、中心、展開、篩選、選中能來回轉換；舊的 #graph/ID 仍然打開聚焦', () => {
  const s = parseState('#graph?view=focus&center=S-WMS-0001&expand=S-PLN-0001,S-INV-0002&domain=WMS,INV&xrel=%E4%BE%9D%E8%B3%B4&sel=S-WMS-0003');
  assert.equal(s.view, 'focus');
  assert.equal(s.center, 'S-WMS-0001');
  assert.deepEqual([...s.filters.domain.inc], ['WMS', 'INV']);
  assert.deepEqual([...s.filters.rel.exc], ['依賴']);
  // 頁面裡展開的主體是 Set
  const again = parseState('#' + stateHash({ ...s, expand: new Set(s.expand) }));
  assert.deepEqual(again.expand, ['S-PLN-0001', 'S-INV-0002']);
  assert.deepEqual([...again.filters.rel.exc], ['依賴']);
  assert.equal(again.sel, 'S-WMS-0003');
  const legacy = parseState('#graph/S-INV-0001');
  assert.equal(legacy.view, 'focus');
  assert.equal(legacy.center, 'S-INV-0001');
});

test('領域鳥瞰：每個領域的數量、內部關係，領域之間的關係按方向和類型計數', () => {
  const nodes = [
    { id: 'a1', name: 'a1', type: '系統', domain: 'A', level: 'L0', usage: 5 }, { id: 'a2', name: 'a2', type: '規則', domain: 'A', usage: 9 },
    { id: 'b0', name: 'b0', type: '指標', domain: 'B' }, { id: 'b1', name: 'b1', type: '指標', domain: 'B' }
  ];
  const edges = [
    { id: 'e1', from: 'a1', to: 'a2', type: '約束' }, { id: 'e2', from: 'a1', to: 'b1', type: '依賴' },
    { id: 'e3', from: 'b1', to: 'a2', type: '依賴' }, { id: 'e4', from: 'a2', to: 'b1', type: '產出' }
  ];
  const agg = aggregateDomains(nodes, edges);
  const A = agg.domains.get('A');
  assert.equal(A.n, 2);
  assert.equal(A.inner, 1);
  assert.equal(A.levels.L0, 1);
  assert.equal(A.top[0].id, 'a2', '被問最多的排前面');
  assert.equal(agg.domains.get('B').top[0].id, 'b1', '都沒被問過時，關係多的排前面');
  assert.equal(agg.pairs.length, 1);
  const p = agg.pairs[0];
  assert.equal(p.n, 3);
  assert.deepEqual(p.dir, { 'A→B': 2, 'B→A': 1 });
  assert.deepEqual(p.types, { 依賴: 2, 產出: 1 });
});
