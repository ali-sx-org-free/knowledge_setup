// 用例的顯示模型（docs/design/usecase-readability.md）：把主路徑、分支和場景排成「幾種走法」，每種走法是一段或幾段請求，
// 再把每一段請求排成調用、處理、返回的順序。純函數，不依賴 DOM：文檔頁、編輯器預覽、導出、服務端體檢和測試共用。
// 步驟可以是服務端 parseUsecase 的結果（system、usecase 是字串），也可以是 GET /docs/{id} 的 usecase（是對象）。

/** 有返回的調用；其餘（mq、job）是發出後不等的，畫開放箭頭，不補返回線。 */
export const SYNC_TYPES = ['http', 'rpc', 'call'];
export const SCENARIO_LIMITS = { scenarios: 10, requests: 20, refs: 300, name: 40 };
/** 名稱長度：漢字算一個字，英文字母、數字和空格算半個。 */
export const nameLength = s => Math.ceil([...String(s ?? '')].reduce((n, c) => n + (c.codePointAt(0) > 0x2e7f ? 1 : 0.5), 0));
export const isSync = type => !type || SYNC_TYPES.includes(type);

/** 步驟在頁面上的編號，也是場景「走」裡的寫法：主路徑 3；分支 3a.1。 */
export const stepKey = (p, n) => (p.key === 'main' ? String(n) : `${p.id || p.key}.${n}`);

const idOf = x => (x && typeof x === 'object' ? x.id : x) || null;
const nameOf = x => (x && typeof x === 'object' ? x.name || x.id : x) || '';
const mainOf = view => (view.paths || []).find(p => p.key === 'main') || { key: 'main', id: null, name: '', steps: [] };
const branchesOf = view => (view.paths || []).filter(p => p.key !== 'main');

/** 編號 → { key, p, s }；同一編號寫了兩次時取第一個。 */
export function stepIndex(paths) {
  const m = new Map();
  for (const p of paths || []) for (const s of p.steps || []) { const key = stepKey(p, s.n); if (!m.has(key)) m.set(key, { key, p, s }); }
  return m;
}

// ------------------------------------------------------------------ 走法
/** 用例的入口：欄位「入口」「入口種類」「參與者」→ { type, through, from }。 */
export function entryOf(fields = {}) {
  const raw = String(fields.trigger || '').replace(/`/g, '').trim();
  const scheme = /^(job|mq):\/\//.exec(raw)?.[1] || null;
  const type = scheme || (/^(GET|POST|PUT|PATCH|DELETE|HEAD)\s+\//i.test(raw) ? 'http' : fields.entry === '定時任務' ? 'job' : fields.entry === '消息' ? 'mq' : null);
  // 參與者常寫成「顧客（經商城 App）」：泳道只放前面的名字
  const actor = String(fields.actor || '').trim();
  const short = actor.replace(/\s*[（(].*$/, '').trim();
  return { type, through: raw || null, from: actor ? { id: null, name: short || actor, full: actor } : null };
}

/**
 * 可以選的走法。寫了場景：每個場景，加「全部路徑」；沒寫：主路徑、每條分支，加「全部路徑」；只有主路徑時就一種。
 * 每種 { key, kind: scenario|main|branch|all, name, segs, … }；segs 每段是一次請求：
 * { n, name, time, via, items: [{ key, p, s } | { key, missing }], result, state, done, open, then }。
 */
export function waysOf(view, fields = {}) {
  const main = mainOf(view);
  const branches = branchesOf(view);
  const entry = entryOf(fields);
  const ix = stepIndex(view.paths);
  const items = (p, steps = p.steps) => steps.map(s => ({ key: stepKey(p, s.n), p, s }));
  const result = String(fields.result || '').trim() || null;
  const all = { key: 'all', kind: 'all', name: '', steps: main.steps.length, branches: branches.length, segs: [{ n: 1, via: entry, items: items(main), result }] };
  const scenarios = view.scenarios || [];
  if (scenarios.length) {
    return [...scenarios.map((s, i) => ({
      key: `s${i + 1}`, kind: 'scenario', name: s.name, note: s.note || null, problems: s.problems || [],
      segs: s.requests.map((r, j) => ({
        n: j + 1, name: r.name, time: r.time || null, note: r.note || null, result: r.result || null, state: r.state || null, done: !!r.done,
        via: { type: r.via?.type || null, through: r.via?.through || null, from: r.via?.from || entry.from },
        items: r.steps.map(k => { const key = String(k).replace(/\?$/, ''); return ix.get(key) || { key, missing: true }; })
      }))
    })), all];
  }
  const ways = [{ key: 'main', kind: 'main', name: main.name || '', segs: [{ n: 1, via: entry, items: items(main), result }] }];
  if (!branches.length) return ways;
  for (const b of branches) {
    const until = b.from ? main.steps.filter(s => s.n <= b.from) : [];
    const back = typeof b.then === 'number' ? main.steps.filter(s => s.n >= b.then) : [];
    ways.push({
      key: b.id || b.key, kind: 'branch', id: b.id, name: b.name, from: b.from, then: b.then ?? null,
      segs: [{ n: 1, via: entry, items: [...items(main, until), ...items(b), ...items(main, back)], result: back.length ? result : null, then: b.then ?? null, open: b.then === undefined || b.then === null }]
    });
  }
  return [...ways, all];
}

// ------------------------------------------------------------------ 調用棧
const viaLabel = via => [via?.type, via?.through].filter(Boolean).join(' ');
/**
 * 一次請求裡「現在輪到哪個系統」。reach(to, via) 走到下一步的系統，返回途中發生的事件：
 *   call  { from, to, label, sync, known }   known 為 false：換了系統卻沒寫「經」，又不是回到調用方
 *   ret   { from, to, silent }               被調用方做完，回到調用方；消息和定時任務沒有返回，silent 為 true
 * covers(ids)：剛走完一個子用例，它經過的系統接著往下做時不算「沒寫經」（call 帶 hidden，不畫箭頭）。
 */
export function callStack(root) {
  const stack = [{ id: root, from: null, sync: true, label: null }];
  const popTo = i => {
    const out = [];
    while (stack.length - 1 > i) { const f = stack.pop(); out.push({ t: 'ret', from: f.id, to: f.from, silent: !f.sync }); }
    return out;
  };
  const last = id => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].id === id) return i; return -1; };
  const push = (from, to, via, known) => {
    const sync = known && isSync(via?.type);
    stack.push({ id: to, from, sync, label: viaLabel(via) });
    return { t: 'call', from, to, label: viaLabel(via), sync: isSync(via?.type), known };
  };
  const api = {
    top: () => stack[stack.length - 1].id,
    depth: () => stack.length,
    popTo: depth => popTo(depth - 1),
    covers: ids => { stack[stack.length - 1].also = ids; },
    clone: () => { const c = callStack(root); c.load(stack); return c; },
    load: frames => { stack.splice(0, stack.length, ...frames.map(f => ({ ...f }))); },
    reach(to, via = null) {
      const top = stack[stack.length - 1];
      const from = idOf(via?.from);
      if (from && from !== to) {
        // 同一次調用裡的下一步重複寫了「經」：不是又調用一次
        if (top.id === to && top.from === from && top.label === viaLabel(via)) return [];
        const back = last(from);
        const out = back >= 0 ? popTo(back) : [];
        return [...out, push(from, to, via, true)];
      }
      if (to === top.id) return [];
      if (via && !from && (via.type || via.through)) return [push(top.id, to, via, true)];
      const back = last(to);
      if (back >= 0) return popTo(back);
      if (top.also?.includes(to)) return [{ ...push(top.id, to, null, false), known: true, hidden: true }];
      return [push(top.id, to, null, false)];
    }
  };
  return api;
}

// ------------------------------------------------------------------ 泳道
const includeLane = u => idOf(u?.systems?.[0]) || `@${idOf(u)}`;
const laneOfStep = s => (s.kind === 'include' ? includeLane(s.usecase) : idOf(s.system) || '@?');
const childMain = (view, id) => (view.children?.[id]?.paths || []).find(p => p.key === 'main') || null;

/**
 * 泳道：只發起請求的在左邊（actor），做事的系統按第一次出現的順序排在右邊。
 * 發起方就是某個系統（ID 或名稱相同）時用那個系統的泳道。包含步驟按全部展開算，展開、收起時泳道不變。
 * 返回 { lanes: [{ id, name, actor }], laneId(from) }。
 */
export function lanesOf(way, view) {
  const systems = [];
  const add = (id, name) => { if (id && !systems.some(l => l.id === id)) systems.push({ id, name: name || id, actor: false }); };
  const visit = (s, chain, withBranches) => {
    if (s.via?.from) add(idOf(s.via.from), nameOf(s.via.from));
    if (s.kind !== 'include') { add(laneOfStep(s), nameOf(s.system) || '?'); return; }
    const u = s.usecase;
    for (const x of u?.systems || []) add(idOf(x), nameOf(x));
    if (!u?.systems?.length) add(includeLane(u), nameOf(u));
    const c = view.children?.[idOf(u)];
    if (!c || chain.includes(idOf(u))) return;
    for (const p of c.paths) if (p.key === 'main' || withBranches) for (const x of p.steps) visit(x, [...chain, idOf(u)], withBranches);
  };
  const all = way.kind === 'all';
  for (const g of way.segs) for (const it of g.items) if (it.s) visit(it.s, [], all);
  if (all) for (const p of branchesOf(view)) for (const s of p.steps) visit(s, [], true);
  const laneId = from => {
    if (!from) return '@actor';
    const hit = systems.find(l => l.id === from.id) || systems.find(l => l.name === from.name);
    return hit ? hit.id : from.id || `@${from.name}`;
  };
  const actors = [];
  for (const g of way.segs) {
    const id = laneId(g.via?.from);
    if (!systems.some(l => l.id === id) && !actors.some(l => l.id === id)) actors.push({ id, name: g.via?.from?.name || g.via?.from?.id || '', actor: true });
  }
  return { lanes: [...actors, ...systems], laneId };
}

// ------------------------------------------------------------------ 一段請求 → 事件
/** 一串步驟走到第 j 步時剛進入一條分支：返回分支的名稱，否則 null。 */
export const enters = (way, items, j) => { const p = items[j]?.p; return way.kind !== 'all' && p && p.key !== 'main' && p.name && items[j - 1]?.p !== p ? p.name : null; };
/** 每一步是哪一次調用裡做的：Map(uid → { from, to })，都是泳道 ID。頁面用來寫「誰 → 誰」。 */
export function callersOf(events) {
  const out = new Map();
  const walk = (list, stack) => {
    for (const e of list) {
      if (e.t === 'enter' || e.t === 'call') stack.push({ from: e.from, to: e.to });
      else if (e.t === 'ret') { const i = stack.map(f => f.to).lastIndexOf(e.from); if (i > 0) stack.length = i; }
      else if (e.s && !out.has(e.uid)) out.set(e.uid, [...stack].reverse().find(f => f.to === e.on) || stack[stack.length - 1] || null);
      if (e.list) for (const x of e.list) walk(x.events, [...stack]);
    }
  };
  walk(events, []);
  return out;
}
/**
 * 事件：enter 入口、call 調用、ret 返回、box 一步、ref 收起的子用例、open / close 展開的子用例、alts 分支（只在全部路徑）、missing 找不到的步驟、end 請求結束。
 * 每段重新開始，不接著上一段。o.isOpen(key, depth)：子用例展開了沒有；o.altOpen(key)：分支點開了沒有。
 * uid 在一段裡唯一（同一步可以走好幾次）；key 是顯示編號。incKey 是「走法:第幾段:uid」：同一個子用例出現好幾次時，展開其中一次不影響別的。
 * cond：剛走進一條分支時，這條分支的名稱（為什麼走這裡）；全部路徑另外標了分支，不重複。
 */
export function eventsOf(view, way, segIndex, { isOpen = () => false, altOpen = () => false } = {}) {
  const seg = way.segs[segIndex];
  const { laneId } = lanesOf(way, view);
  const from = laneId(seg.via?.from);
  const label = viaLabel(seg.via);
  const first = seg.items.find(it => it.s)?.s || null;
  const via0 = first ? first.via || (first.kind === 'include' ? childMain(view, idOf(first.usecase))?.steps[0]?.via : null) || null : null;
  const to0 = first ? laneOfStep(first) : null;
  // 第一步自己寫的「經」和入口是同一件事時不重複畫；是別的系統轉過來的，先進那個系統
  const same = !via0?.from || laneId(via0.from) === from || (via0.through && via0.through === seg.via?.through) || !isSync(via0.type);
  const root = !first ? null : same ? to0 : idOf(via0.from);
  const sync = isSync(seg.via?.type);
  const out = [];
  if (root) out.push({ t: 'enter', from, to: root, label: seg.via?.type === 'http' && /^[A-Z]+\s+\//i.test(seg.via.through || '') ? seg.via.through : label, sync });
  const run = (list, stack, { prefix = '', uid = '', depth = 0, chain = [], skipVia = false }, sink) => {
    list.forEach((it, j) => {
      const id = `${uid}${j}`;
      if (it.missing) { sink.push({ t: 'missing', key: it.key, uid: id, on: stack.top() }); return; }
      const { s, p } = it;
      const key = prefix ? `${prefix}.${p.key === 'main' ? s.n : `${p.id || p.key}.${s.n}`}` : it.key;
      const lane = laneOfStep(s);
      const own = j === 0 && skipVia ? null : s.via;
      const cond = enters(way, list, j);
      if (s.kind !== 'include') {
        sink.push(...stack.reach(lane, own));
        sink.push({ t: 'box', on: lane, s, key, uid: id, branch: p.key !== 'main', depth, ...(cond ? { cond } : {}) });
      } else {
        const cid = idOf(s.usecase);
        const c = view.children?.[cid];
        const can = !!c && !chain.includes(cid);
        const incKey = `${way.key}:${segIndex}:${id}`;
        const m = can ? childMain(view, cid) : null;
        const open = can && isOpen(incKey, depth + 1);
        sink.push(...stack.reach(lane, own || (j === 0 && skipVia ? null : m?.steps[0]?.via) || null));
        const e = { on: lane, s, key, uid: id, incKey, depth, can, branch: p.key !== 'main', ...(cond ? { cond } : {}) };
        if (!open) sink.push({ t: 'ref', lanes: s.usecase?.systems?.length ? s.usecase.systems.map(idOf) : [lane], ...e });
        else {
          sink.push({ t: 'open', ...e });
          const base = stack.depth();
          run((m?.steps || []).map(x => ({ key: String(x.n), p: m, s: x })), stack, { prefix: key, uid: `${id}.`, depth: depth + 1, chain: [...chain, cid], skipVia: true }, sink);
          sink.push(...stack.popTo(base), { t: 'close', ...e });
        }
        stack.covers((s.usecase?.systems || []).map(idOf));
      }
      if (way.kind !== 'all' || p.key !== 'main') return;
      // 全部路徑：從這一步分出的分支收在一個框裡，寫明只走其中一條
      const owner = depth ? view.children?.[chain[chain.length - 1]] : view;
      const list2 = branchesOf(owner || { paths: [] }).filter(b => b.from === s.n);
      if (!list2.length) return;
      sink.push({
        t: 'alts', after: key, on: stack.top(), list: list2.map(b => {
          const bkey = prefix ? `${prefix}.${b.id || b.key}` : b.id || b.key;
          const o = altOpen(bkey);
          const events = [];
          if (o) { const c = stack.clone(); const base = c.depth(); run(b.steps.map(x => ({ key: stepKey(b, x.n), p: b, s: x })), c, { prefix, uid: `${id}/${b.id || b.key}.`, depth, chain }, events); events.push(...c.popTo(base)); }
          return { key: bkey, b, open: o, events };
        })
      });
    });
  };
  if (root) {
    const stack = callStack(root);
    run(seg.items, stack, { skipVia: same }, out);
    out.push(...stack.popTo(1));
    // 從不存在的步驟分出的分支，全部路徑裡放在最後，不丟
    if (way.kind === 'all') {
      const main = mainOf(view);
      const lost = branchesOf(view).filter(b => !main.steps.some(s => s.n === b.from));
      if (lost.length) out.push({ t: 'alts', after: null, on: root, list: lost.map(b => { const o = altOpen(b.id || b.key); const events = []; if (o) { const c = callStack(root); run(b.steps.map(x => ({ key: stepKey(b, x.n), p: b, s: x })), c, { uid: `x/${b.id || b.key}.` }, events); events.push(...c.popTo(1)); } return { key: b.id || b.key, b, open: o, events }; }) });
    }
  } else for (const it of seg.items) out.push({ t: 'missing', key: it.key, uid: it.key, on: null });
  out.push({ t: 'end', from: root, to: from, sync, result: seg.result || null, state: seg.state || null, done: !!seg.done, open: !!seg.open, then: seg.then ?? null });
  return out;
}

// ------------------------------------------------------------------ 顏色
/** 執行系統的顏色 [文字和線, 底色]；用例頁和父子聯審共用。 */
export const PALETTE = [['#1768ab', '#edf5ff'], ['#9a4b16', '#fdf0e6'], ['#257455', '#e9f7f0'], ['#6b46c1', '#f2edfd'], ['#0f6f7a', '#e6f6f7'], ['#a23b5a', '#fcecf1'], ['#6b5a10', '#faf5dc'], ['#3f4fa8', '#eceefc']];
const hash = s => { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.codePointAt(0)) >>> 0; return h; };
/** 每個系統一種顏色：按 ID 固定，同一頁撞色時往後挪，所以同一個系統在不同頁面多半是同一種。 */
export function colorer() {
  const seen = new Map();
  return id => {
    const k = String(id || '?');
    if (!seen.has(k)) {
      const used = new Set(seen.values());
      let i = hash(k) % PALETTE.length;
      for (let n = 0; n < PALETTE.length && used.has(i); n++) i = (i + 1) % PALETTE.length;
      seen.set(k, i);
    }
    return PALETTE[seen.get(k)];
  };
}

// ------------------------------------------------------------------ 時序圖的文字版（Mermaid）
const mm = s => String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/[;#]/g, c => (c === ';' ? '；' : '＃')).trim();
/** 一種走法 → Mermaid sequenceDiagram：給不顯示 SVG 的地方（聊天、工單、Markdown）用。words 是翻譯好的短語。 */
export function mermaidOf(view, way, words, opts = {}) {
  const { lanes } = lanesOf(way, view);
  const alias = new Map(lanes.map((l, i) => [l.id, `L${i + 1}`]));
  const out = ['sequenceDiagram'];
  for (const l of lanes) out.push(`  ${l.actor ? 'actor' : 'participant'} ${alias.get(l.id)} as ${mm(l.name) || words.actor}`);
  const over = ids => ids.map(id => alias.get(id)).filter(Boolean);
  const span = ids => { const xs = over(ids).map(a => Number(a.slice(1))).sort((a, b) => a - b); return xs.length > 1 ? `L${xs[0]},L${xs[xs.length - 1]}` : `L${xs[0] || 1}`; };
  const text = e => `${e.key} ${mm(e.s.text)}${e.s.mark ? `（${words.mark(e.s.mark)}）` : ''}`;
  const everyone = span(lanes.map(l => l.id));
  const draw = (events, pad) => {
    for (const e of events) {
      if (e.hidden) continue;
      if (e.t === 'enter' || e.t === 'call') out.push(`${pad}${alias.get(e.from)}${e.sync ? '->>' : '-)'}${alias.get(e.to)}: ${mm(e.label) || (e.t === 'enter' ? words.enter : words.unknown)}`);
      else if (e.t === 'ret' && !e.silent) out.push(`${pad}${alias.get(e.from)}-->>${alias.get(e.to)}: ${words.back}`);
      else if (e.t === 'box') out.push(`${pad}Note over ${alias.get(e.on)}: ${text(e)}`);
      else if (e.t === 'ref') out.push(`${pad}Note over ${span(e.lanes)}: ${text(e)}（${words.sub} ${mm(idOf(e.s.usecase))}）`);
      else if (e.t === 'open') out.push(`${pad}Note over ${span([e.on, ...(e.s.usecase?.systems || []).map(idOf)])}: ${text(e)}（${words.sub} ${mm(idOf(e.s.usecase))}）`);
      else if (e.t === 'missing') out.push(`${pad}Note over ${everyone}: ${words.missing(e.key)}`);
      else if (e.t === 'alts') {
        // 互斥的分支用 alt 塊，不連成先後順序
        e.list.forEach((x, i) => {
          const then = words.then(x.b.then);
          out.push(`${pad}${i ? 'else' : 'alt'} ${mm(`${x.key} ${x.b.name}`)}${then ? `（${then}）` : ''}`);
          for (const s of x.b.steps) out.push(`${pad}  Note over ${alias.get(laneOfStep(s)) || 'L1'}: ${text({ key: `${x.key}.${s.n}`, s })}`);
        });
        out.push(`${pad}end`);
      } else if (e.t === 'end' && e.from) {
        if (e.open) out.push(`${pad}Note over ${alias.get(e.from)}: ${words.open}`);
        else if (e.sync && e.from !== e.to && (way.kind !== 'all')) out.push(`${pad}${alias.get(e.from)}-->>${alias.get(e.to)}: ${mm(e.result) || (e.then === 'end' ? words.ends : words.back)}`);
        else if (e.result && way.kind !== 'all') out.push(`${pad}Note over ${alias.get(e.from)}: ${words.finished}${mm(e.result)}`);
        if (e.state) out.push(`${pad}Note over ${everyone}: ${e.done ? words.done : words.waiting} · ${mm(e.state)}`);
      }
    }
  };
  way.segs.forEach((g, i) => {
    const scenario = way.kind === 'scenario';
    if (scenario && g.time) out.push(`  Note over ${everyone}: ${words.gap(mm(g.time))}`);
    if (scenario) out.push('  rect rgb(243, 246, 251)', `  Note over ${everyone}: ${words.request(i + 1, mm(g.name))}`);
    draw(eventsOf(view, way, i, opts), '  ');
    if (scenario) out.push('  end');
  });
  return `${out.join('\n')}\n`;
}
