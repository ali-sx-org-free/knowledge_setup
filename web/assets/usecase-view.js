// 用例頁「怎麼走」：選一種走法，看步驟或時序圖（docs/design/usecase-readability.md）。
// 文檔頁、編輯器預覽、文檔庫預覽欄共用同一個組件；走法和事件在 usecase-model.js，畫圖在 usecase-diagram.js，這裡管互動和步驟列表。
import { $, $$, esc, toast } from './core.js';
import { t, tv } from './i18n.js';
import { waysOf, eventsOf, stepKey, colorer, isSync } from './usecase-model.js';
import { sequenceDiagram, sequenceFile, linesUsed, wayLabel, viaText, fromName, childNote, DIAGRAM_CSS } from './usecase-diagram.js';
import { stepRows, docChip, stateBadge, versionPill, confirmedNote, itemChip } from './usecases.js';

const VIEW_KEY = 'usecase.view';
const IDS_KEY = 'usecase.ids';
const EXPAND_KEY = 'usecase.expand';
const NARROW = 760;
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 隱私模式：不記住就好 */ } }
};
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let seq = 0;

/** 把 SVG 字串存成檔案；png 時先畫到兩倍大的畫布上。 */
async function saveDiagram(svg, name, kind) {
  const save = blob => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  if (kind === 'svg') return save(blob);
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise((ok, fail) => { img.onload = ok; img.onerror = () => fail(new Error(t('瀏覽器不能把這張圖轉成 PNG，請改存 SVG'))); img.src = url; });
    const [, w, h] = /width="(\d+)" height="(\d+)"/.exec(svg).map(Number);
    // 很高的圖按瀏覽器畫布的上限縮小，不要存出一張空白圖
    const k = Math.min(2, 16000 / h, 16000 / w);
    const c = document.createElement('canvas');
    c.width = Math.round(w * k);
    c.height = Math.round(h * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const png = await new Promise(ok => c.toBlob(ok, 'image/png'));
    if (!png) throw new Error(t('瀏覽器不能把這張圖轉成 PNG，請改存 SVG'));
    save(png);
  } finally { URL.revokeObjectURL(url); }
  return null;
}

/**
 * 用例的走法、步驟和時序圖。
 * o：view（GET /docs/{id} 的 usecase 或 /usecases/preview 的結果）、fields、id 文檔編號、title；
 *    way、mode 初始值；onWay(key) 換走法時通知；compact 窄欄（文檔庫預覽）；remember 是否記住顯示方式；state 重畫時沿用的狀態（編輯器）。
 */
export function mountUsecaseView(root, o) {
  const pre = `uc${++seq}`;
  const view = o.view;
  const fields = o.fields || {};
  const color = colorer();
  const ways = waysOf(view, fields);
  const s = o.state || {};
  s.open ||= new Set();
  s.alts ||= new Set();
  s.inc ||= new Map();
  s.way = o.way || s.way;
  if (s.ids === undefined) s.ids = store.get(IDS_KEY) === '1';
  s.expand ||= ['none', 'one', 'all'].includes(store.get(EXPAND_KEY)) ? store.get(EXPAND_KEY) : 'one';
  const saved = store.get(VIEW_KEY);
  s.mode ||= o.mode || (o.compact ? 'steps' : ['steps', 'sequence'].includes(saved) ? saved : root.clientWidth && root.clientWidth < NARROW ? 'steps' : 'sequence');
  s.pop = null;
  // 顏色按系統在整個用例裡第一次出現的順序登記，換走法時不變
  for (const p of view.paths) for (const x of p.steps) for (const y of x.kind === 'include' ? x.usecase?.systems || [] : [x.system]) if (y?.id) color(y.id);
  const way = () => ways.find(w => w.key === s.way) || ways[0];
  const hasInc = Object.keys(view.children || {}).length > 0;
  const isOpen = (key, depth) => (s.inc.has(key) ? s.inc.get(key) : s.expand === 'all' ? true : s.expand === 'one' ? depth <= 1 : false);
  const altOpen = key => s.all || s.alts.has(key);
  const css = id => { const [c, b] = color(id); return ` style="--c:${c};--b:${b}"`; };

  // ---------------------------------------------------------------- 步驟
  const markHtml = x => (x.mark ? `<span class="ucv-mark ${esc(x.mark)}" title="${esc(x.markNote || '')}">${esc(x.mark === 'guess' ? t('推測') : t('未追蹤'))}</span>` : '');
  const names = list => list.map(x => x.name || x.locator || x.id).join(t('、'));
  const metaHtml = x => {
    const a = [];
    if (x.via) a.push(`<b>${esc(t('經'))}</b> <span class="mono">${esc([x.via.type, x.via.through].filter(Boolean).join(' '))}</span>`);
    if (x.reads?.length) a.push(`<b>${esc(t('讀'))}</b> ${esc(names(x.reads))}`);
    if (x.writes?.length) a.push(`<b>${esc(t('寫'))}</b> ${esc(names(x.writes))}`);
    if (x.rules?.length) a.push(`<b>${esc(t('規則'))}</b> ${esc(names(x.rules))}`);
    if (x.config?.length) a.push(`<b>${esc(t('配置'))}</b> ${esc(names(x.config))}`);
    if (x.code?.length) a.push(`<b>${esc(t('代碼'))}</b> ${x.code.length}`);
    return a.length ? `<span class="mt">${a.join(' · ')}</span>` : '';
  };
  const noteRow = x => (x.markNote ? `<div class="uc-row"><span class="uc-k">${esc(x.mark === 'guess' ? t('推測') : t('未追蹤'))}</span><span class="uc-v">${esc(x.markNote)}</span></div>` : '');
  const stepDetail = x => stepRows(x) + noteRow(x) || `<p class="muted small">${esc(t('這一步沒有寫經、代碼、讀寫、規則或說明。'))}</p>`;
  /** 子用例的一步：版本和狀態、經過的系統（步驟就在下面時不重複列）、結果。 */
  const childDetail = (x, steps = false) => {
    const b = x.usecase;
    const row = (k, html) => (html ? `<div class="uc-row"><span class="uc-k">${esc(k)}</span><span class="uc-v">${html}</span></div>` : '');
    return row(t('子用例'), [docChip(b), versionPill(b), stateBadge(b), confirmedNote(b)].filter(Boolean).join(' ')) + (steps ? '' : row(t('系統'), (b.systems || []).map(itemChip).join(''))) + row(t('結果'), esc(b.result || '')) + stepRows({ ...x, code: [], reads: [], writes: [], rules: [], config: [] }) + noteRow(x);
  };
  const line = ({ uid, key, open, sys, sysId, sub, text, mark, meta, attr = 'data-open', dash }) => `<button type="button" class="line" ${attr}="${esc(uid)}" aria-expanded="${open}"><span class="no${dash ? ' dash' : ''}"${css(sysId)}>${esc(key)}</span><span class="sy"${css(sysId)}>${esc(sys)}${sub}</span><span class="txw"><span class="tx">${text}${mark}</span>${open ? '' : meta}</span><span class="chev" aria-hidden="true">›</span></button>`;
  const idSub = x => (x?.id ? `<small>${esc([x.id, x.level].filter(Boolean).join(' '))}</small>` : '');

  /** 一步；p 是它所在的路徑，key 顯示編號，uid 在頁面上唯一。包含步驟展開時，子用例的步驟接在下面（2.1、2.2）。 */
  function row(x, p, { key, uid, depth = 0, chain = [], prefix = '', all = false }) {
    if (x.kind !== 'include') {
      const open = s.all || s.open.has(uid);
      const sys = x.system;
      return `<li class="row${open ? ' open' : ''}" data-step="${esc(key)}">${line({ uid, key, open, sys: sys?.name || sys?.id || t('缺少執行系統'), sysId: sys?.id, sub: idSub(sys), text: esc(x.text), mark: markHtml(x), meta: metaHtml(x), dash: p.key !== 'main' })}${open ? `<div class="det">${stepDetail(x)}</div>` : ''}</li>`;
    }
    const b = x.usecase || {};
    const child = view.children?.[b.id];
    const can = !!child && !chain.includes(b.id);
    const incKey = `${prefix || depth ? 'inc' : p.key}:${key}`;
    const open = can ? isOpen(incKey, depth + 1) : s.all || s.open.has(uid);
    const note = childNote(b, t);
    const meta = `<span class="mt"><b>${esc(t('子用例'))}</b> ${esc(b.title || b.id || '')}${b.steps ? ` · ${esc(t('{n} 步', { n: b.steps }))}` : ''}${note ? ` · <span class="ucv-warn">${esc(note)}</span>` : ''}</span>`;
    const main = child?.paths.find(q => q.key === 'main');
    const branches = (child?.paths || []).filter(q => q.key !== 'main');
    const loop = child && !can ? `<p class="muted small">${esc(t('〈循環：{id} 已在上層展開〉', { id: b.id }))}</p>` : '';
    const inner = can && open ? `<ol class="rows in">${(main?.steps || []).map((c, j) => row(c, main, { key: `${key}.${c.n}`, uid: `${uid}.${j}`, depth: depth + 1, chain: [...chain, b.id], prefix: key, all }) + (all ? forks(child, c, { prefix: key, uid: `${uid}.${j}`, depth: depth + 1, chain: [...chain, b.id] }) : '')).join('')}</ol>${!all && branches.length ? `<p class="mt sub-br">${esc(t('子用例的分支：'))}${esc(branches.map(q => `${q.id || ''} ${q.name}`).join(t('、')))} · <a href="#doc/${esc(b.id)}">${esc(t('打開子用例'))}</a></p>` : ''}` : '';
    const attr = can ? `data-depth="${depth + 1}" data-uc-inc-toggle` : 'data-open';
    return `<li class="row inc${open ? ' open' : ''}" data-step="${esc(key)}">${line({ uid: can ? incKey : uid, key, open, attr, sys: t('子用例'), sysId: b.systems?.[0]?.id || b.id, sub: `<small>${esc(b.id || '')}</small>`, text: esc(x.text), mark: markHtml(x), meta, dash: p.key !== 'main' })}${open ? `<div class="det">${childDetail(x, can)}${loop}</div>${inner}` : ''}</li>`;
  }
  /** 全部路徑：從這一步分出的分支，直接放在這一步下面，寫明只走其中一條。 */
  function forks(owner, x, { prefix = '', uid, depth = 0, chain = [] }) {
    const list = owner.paths.filter(q => q.key !== 'main' && q.from === x.n);
    if (!list.length) return '';
    const at = prefix ? `${prefix}.${x.n}` : String(x.n);
    return `<li class="br"><p>${esc(list.length > 1 ? t('第 {n} 步之後按情況走其中一條', { n: at }) : t('第 {n} 步可能改走這條', { n: at }))}</p><ol>${list.map(b => branchRow(b, { prefix, uid, depth, chain })).join('')}</ol></li>`;
  }
  function branchRow(b, { prefix = '', uid = '', depth = 0, chain = [] }) {
    const key = prefix ? `${prefix}.${b.id || b.key}` : b.id || b.key;
    const open = altOpen(key);
    const then = b.then === 'end' ? t('走完結束') : b.then ? t('走完回到第 {n} 步', { n: b.then }) : '';
    return `<li class="row${open ? ' open' : ''}" data-step="${esc(key)}"><button type="button" class="line" data-alt="${esc(key)}" aria-expanded="${open}"><span class="no dash">${esc(key)}</span><span class="txw"><span class="tx"><b>${esc(b.name || '')}</b>${b.steps[0] ? markHtml(b.steps[0]) : ''}${then ? `<span class="then">${esc(then)}</span>` : ''}</span>${open ? '' : `<span class="mt">${esc(b.steps.map(x => x.text).join(' → '))}</span>`}</span><span class="chev" aria-hidden="true">›</span></button>${open ? `<ol class="rows in">${b.steps.map((x, j) => row(x, b, { key: prefix ? `${prefix}.${stepKey(b, x.n)}` : stepKey(b, x.n), uid: `${uid}/${key}.${j}`, depth, chain, prefix, all: true })).join('')}</ol>` : ''}</li>`;
  }
  const missing = key => `<li class="row miss" data-step="${esc(key)}"><p>${esc(t('步驟 {key} 不存在：場景要改', { key }))}</p></li>`;
  const stateChip = g => (g.state ? `<span class="st${g.done ? ' end' : ''}">${esc(g.done ? t('已完結 · {v}', { v: g.state }) : t('還沒完結 · {v}', { v: g.state }))}</span>` : '');
  function endHtml(g, w) {
    if (g.open) return `<span class="warn-text">${esc(t('走完這條分支後是結束，還是回到主路徑：作者沒寫'))}</span>`;
    const who = fromName(g.via, t);
    const v = g.result || (g.then === 'end' ? t('走完這條分支，到此結束') : '');
    if (!v && !g.state) return '';
    return `<span>${v ? `${esc(isSync(g.via?.type) ? (w.kind === 'scenario' ? t('返回給{who}：', { who }) : t('結果：')) : t('本次處理結束：'))}<b>${esc(v)}</b>` : ''}</span>${stateChip(g)}`;
  }
  function stepsHtml(w) {
    if (w.kind === 'all') {
      const main = view.paths.find(p => p.key === 'main');
      const lost = view.paths.filter(p => p.key !== 'main' && !main?.steps.some(x => x.n === p.from));
      return `<ol class="rows">${(main?.steps || []).map((x, j) => row(x, main, { key: String(x.n), uid: `all:${j}`, all: true }) + forks(view, x, { uid: `all:${j}` })).join('')}${lost.length ? `<li class="br"><p>${esc(t('這些分支寫的起點不存在'))}</p><ol>${lost.map(b => branchRow(b)).join('')}</ol></li>` : ''}</ol>`;
    }
    return w.segs.map((g, i) => {
      const list = `<ol class="rows">${g.items.map((it, j) => (it.missing ? missing(it.key) : row(it.s, it.p, { key: it.key, uid: `${w.key}:${i}:${j}` }))).join('')}</ol>`;
      const foot = endHtml(g, w);
      if (w.kind !== 'scenario') return `${list}${foot ? `<p class="ucv-end">${foot}</p>` : ''}`;
      return `${g.time ? `<div class="wait">${esc(i ? t('{time} · 中間沒有請求在執行', { time: g.time }) : g.time)}</div>` : i ? '<div class="wait bare"></div>' : ''}<section class="rq" id="${pre}-rq-${i}"><header><b>${esc(t('第 {n} 次請求 · {name}', { n: i + 1, name: g.name }))}</b><span>${esc(t('{who}發起', { who: fromName(g.via, t) }))}${viaText(g.via) ? ` · <span class="mono">${esc(viaText(g.via))}</span>` : ''}</span></header>${g.note ? `<p class="rq-note">${esc(g.note)}</p>` : ''}${list}${foot ? `<footer>${foot}</footer>` : ''}</section>`;
    }).join('');
  }

  // ---------------------------------------------------------------- 總覽、說明
  const stripHtml = w => (w.kind !== 'scenario' ? '' : `<div class="strip" role="group" aria-label="${esc(t('這個場景的幾次請求'))}">${w.segs.map((g, i) => `${i ? `<div class="gap">${esc(g.time || t('之後'))}</div>` : ''}<button type="button" data-jump="${i}"><span class="t"><i>${i + 1}</i>${esc(g.name)}</span><span class="w">${esc(`${t('{who}發起', { who: fromName(g.via, t) })}${g.result ? `${t('，')}${isSync(g.via?.type) ? t('返回「{v}」', { v: g.result }) : t('結果「{v}」', { v: g.result })}` : ''}`)}</span>${g.state ? `<span class="st${g.done ? ' end' : ''}">${esc(g.done ? t('已完結 · {v}', { v: g.state }) : g.state)}</span>` : ''}</button>`).join('')}</div>`);
  const noteHtml = w => [
    w.note ? `<p class="ucv-note">${esc(w.note)}</p>` : '',
    w.problems?.length ? `<p class="ucv-note warn">${esc(t('這個場景還有沒改好的地方，下面只供參考：{list}', { list: w.problems.join(t('；')) }))}</p>` : '',
    w.kind === 'all' && view.scenarios?.length ? `<p class="ucv-note">${esc(t('這裡列出寫過的每一步，方便查全；它們不會在一次請求裡全部走完。要看實際順序，選上面的場景。'))}</p>` : '',
    view.truncated ? `<p class="ucv-note">${esc(t('子用例太多：展開到 200 步為止，其餘只給摘要，打開子用例看。'))}</p>` : ''
  ].join('');
  function legendHtml(w) {
    const used = linesUsed(view, w, { isOpen, altOpen });
    const l = (cls, tip) => `<svg class="ucd" width="34" height="12" aria-hidden="true"><line class="${cls}" x1="1" y1="6" x2="${cls === 'call' ? 25 : 32}" y2="6"/>${tip}</svg>`;
    const item = (k, svg, text) => (used.has(k) ? `<span>${svg}${esc(text)}</span>` : '');
    return `<div class="lg">${item('call', l('call', '<path class="hc" d="M33,6 l-9,-4.5 v9 z"/>'), t('調用'))}${item('ret', l('ret', '<path class="hr" d="M25,1 L33,6 L25,11"/>'), t('返回'))}${item('asy', l('asy', '<path class="ha" d="M25,1 L33,6 L25,11"/>'), t('定時任務或消息，沒有返回'))}${item('unk', l('unk', '<path class="hu" d="M25,1 L33,6 L25,11"/>'), t('沒寫經什麼'))}<span>${esc(t('豎條表示系統正在處理這次請求'))}</span><span>${esc(t('點方框看代碼和讀寫'))}</span><span class="sp"></span><span class="save">${esc(t('存成圖片'))} <button type="button" class="text-btn" data-save="svg">SVG</button> <button type="button" class="text-btn" data-save="png">PNG</button></span></div>`;
  }

  // ---------------------------------------------------------------- 畫
  const pickHtml = w => (ways.length < 2 ? '' : `<div class="pick" role="group" aria-label="${esc(t('選一種走法'))}">${ways.map(x => { const n = wayLabel(x, t); return `<button type="button" data-way="${esc(x.key)}" class="${x.key === w.key ? 'on' : ''}${x.kind === 'all' ? ' all' : ''}${x.problems?.length ? ' bad' : ''}" aria-pressed="${x.key === w.key}">${esc(n.name)}<small>${esc(n.sub)}</small></button>`; }).join('')}</div>`);
  const seg = (attr, list, cur, label) => `<div class="segmented" role="group" aria-label="${esc(label)}">${list.map(([k, l]) => `<button type="button" ${attr}="${k}" class="${cur === k ? 'active' : ''}" aria-pressed="${cur === k}">${esc(l)}</button>`).join('')}</div>`;
  function render() {
    const w = way();
    s.way = w.key;
    const none = !view.paths.some(p => p.steps.length);
    root.classList.add('ucv');
    root.classList.toggle('show-ids', s.ids);
    root.classList.toggle('compact', !!o.compact);
    const bar = `<div class="ucv-bar">${o.compact ? '' : `${s.mode === 'steps' ? `<label class="chk"><input type="checkbox" data-c="all"${s.all ? ' checked' : ''}>${esc(t('展開全部詳情'))}</label>` : ''}<label class="chk"><input type="checkbox" data-c="ids"${s.ids ? ' checked' : ''}>${esc(t('顯示編號和層級'))}</label>`}${hasInc && !o.compact ? `<span class="chk">${esc(t('子用例'))}</span>${seg('data-uc-expand', [['none', t('收起')], ['one', t('展開一層')], ['all', t('全部展開')]], s.expand, t('子用例'))}` : ''}${seg('data-mode', [['steps', t('uc|步驟')], ['sequence', t('時序圖')]], s.mode, t('顯示方式'))}</div>`;
    root.innerHTML = none ? `<p class="notice warn">${esc(t('主路徑還沒有步驟。'))}</p>` : `${bar}${pickHtml(w)}${stripHtml(w)}${noteHtml(w)}${s.mode === 'sequence' ? '<div class="sq"></div><div class="lgw"></div>' : `<div class="ucv-steps">${stepsHtml(w)}</div>`}`;
    if (!none && s.mode === 'sequence') draw();
  }
  let lastW = 0;
  function draw() {
    const el = $('.sq', root);
    if (!el) return;
    const w = way();
    lastW = el.clientWidth;
    const d = sequenceDiagram(view, w, { t, width: Math.max(320, el.clientWidth - 2), ids: s.ids, color, isOpen, altOpen, selected: s.pop?.uid || null, pre });
    const left = $('.sq-b', el)?.scrollLeft || 0;
    el.innerHTML = `<style>${DIAGRAM_CSS}</style><div class="sq-h"><svg class="ucd" width="${d.W}" height="${d.headH}" viewBox="0 0 ${d.W} ${d.headH}" role="presentation">${d.head}</svg></div><div class="sq-b" tabindex="-1"><svg class="ucd" width="${d.W}" height="${d.H}" viewBox="0 0 ${d.W} ${d.H}" role="group" aria-label="${esc(t('時序圖'))}">${d.body}</svg></div>${s.pop ? popHtml(d.headH) : ''}`;
    $('.lgw', root).innerHTML = legendHtml(w);
    const b = $('.sq-b', el);
    const h = $('.sq-h svg', el);
    b.onscroll = () => { h.style.transform = `translateX(${-b.scrollLeft}px)`; };
    b.scrollLeft = left;
  }
  /** 方框對應的步驟：編號可能帶子用例的前綴（2.1、2.2a.1），從事件裡找。 */
  function stepOf(uid) {
    const w = way();
    const i = Number(uid.split(':')[1]);
    let hit = null;
    const scan = list => { for (const e of list) { if (hit) return; if (e.s && `${w.key}:${i}:${e.uid}` === uid && ['box', 'ref'].includes(e.t)) { hit = e; return; } if (e.list) for (const x of e.list) scan(x.events); } };
    if (w.segs[i]) scan(eventsOf(view, w, i, { isOpen, altOpen }));
    return hit;
  }
  function popHtml(headH) {
    const e = stepOf(s.pop.uid);
    if (!e) return '';
    const el = $('.sq', root);
    const x = Math.max(8, Math.min(s.pop.x - s.pop.left, el.clientWidth - 368));
    const inc = e.s.kind === 'include';
    const who = inc ? t('子用例') : e.s.system?.name || e.s.system?.id || '';
    return `<div class="pop" role="dialog" aria-label="${esc(t('步驟詳情'))}" style="left:${x}px;top:${s.pop.y + headH + 8}px"><h3>${esc(e.key)} ${esc(who)}：${esc(e.s.text)}${markHtml(e.s)}</h3><button type="button" class="x" data-close aria-label="${esc(t('關閉'))}">×</button>${inc ? childDetail(e.s) : stepDetail(e.s)}<div class="go">${inc ? `<a class="text-btn" href="#doc/${esc(e.s.usecase.id)}">${esc(t('打開子用例'))}</a>` : ''}<button type="button" class="text-btn" data-go="${esc(e.key)}">${esc(t('在步驟裡看'))}</button></div></div>`;
  }

  // ---------------------------------------------------------------- 互動
  const refocus = sel => $(sel, root)?.focus({ preventScroll: true });
  const q = v => CSS.escape(v);
  const flash = el => { el.scrollIntoView({ block: 'center', behavior: still() ? 'auto' : 'smooth' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1600); };
  const topbar = () => parseInt(getComputedStyle(document.documentElement).getPropertyValue('--header'), 10) || 0;
  function click(e) {
    const hit = sel => e.target.closest(sel);
    let b;
    if ((b = hit('[data-way]'))) { s.way = b.dataset.way; s.pop = null; render(); o.onWay?.(s.way); return refocus(`[data-way="${q(s.way)}"]`); }
    if ((b = hit('[data-mode]'))) { s.mode = b.dataset.mode; s.pop = null; if (!o.compact) store.set(VIEW_KEY, s.mode); render(); return refocus(`[data-mode="${s.mode}"]`); }
    if ((b = hit('[data-uc-expand]'))) { s.expand = b.dataset.ucExpand; store.set(EXPAND_KEY, s.expand); s.inc.clear(); s.pop = null; render(); return refocus(`[data-uc-expand="${s.expand}"]`); }
    if ((b = hit('[data-uc-inc-toggle]'))) { const k = b.dataset.ucIncToggle; s.inc.set(k, !isOpen(k, Number(b.dataset.depth) || 1)); s.pop = null; if (s.mode === 'sequence') draw(); else render(); return refocus(`[data-uc-inc-toggle="${q(k)}"]`); }
    if ((b = hit('[data-alt]'))) { const k = b.dataset.alt; if (s.alts.has(k)) s.alts.delete(k); else s.alts.add(k); s.pop = null; if (s.mode === 'sequence') draw(); else render(); return refocus(`[data-alt="${q(k)}"]`); }
    if ((b = hit('[data-open]'))) { const k = b.dataset.open; if (s.open.has(k)) s.open.delete(k); else s.open.add(k); render(); return refocus(`[data-open="${q(k)}"]`); }
    if ((b = hit('[data-jump]'))) {
      const el = document.getElementById(`${pre}-${s.mode === 'sequence' ? 'sq' : 'rq'}-${b.dataset.jump}`);
      if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - topbar() - (s.mode === 'sequence' ? 64 : 12), behavior: still() ? 'auto' : 'smooth' });
      return null;
    }
    if (hit('[data-close]')) { const u = s.pop?.uid; s.pop = null; draw(); return refocus(`[data-pop="${q(u || '')}"]`); }
    if ((b = hit('[data-go]'))) {
      const k = b.dataset.go;
      Object.assign(s, { mode: 'steps', pop: null });
      const at = k.lastIndexOf('.');
      // 分支收著時先打開，才找得到那一步
      if (way().kind === 'all' && at > 0) s.alts.add(k.slice(0, at));
      render();
      const el = $(`[data-step="${q(k)}"]`, root);
      if (el) flash(el);
      return null;
    }
    if ((b = hit('[data-save]'))) {
      const w = way();
      const name = `${[o.id, w.kind === 'all' ? t('全部路徑') : wayLabel(w, t).name].filter(Boolean).join('-').replace(/[\\/:*?"<>|\s]+/g, '-')}.${b.dataset.save}`;
      return saveDiagram(sequenceFile(view, w, { t, title: o.title || '', ids: s.ids, isOpen, altOpen: () => true, color }), name, b.dataset.save).catch(err => toast(err.message));
    }
    if ((b = hit('[data-pop]'))) {
      const u = b.dataset.pop;
      s.pop = s.pop?.uid === u ? null : { uid: u, x: Number(b.dataset.x), y: Number(b.dataset.y), left: $('.sq-b', root).scrollLeft };
      draw();
      return refocus(`[data-pop="${q(u)}"]`);
    }
    if (s.pop && !hit('.pop')) { s.pop = null; draw(); }
    return null;
  }
  const change = e => {
    const k = e.target.dataset?.c;
    if (!k) return;
    s[k] = e.target.checked;
    if (k === 'ids') store.set(IDS_KEY, s.ids ? '1' : '0');
    render();
    refocus(`[data-c="${k}"]`);
  };
  const key = e => {
    if (e.key === 'Escape' && s.pop) { e.stopPropagation(); const u = s.pop.uid; s.pop = null; draw(); refocus(`[data-pop="${q(u)}"]`); return; }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('svg [role=button]')) { e.preventDefault(); click({ target: e.target }); }
  };
  root.addEventListener('click', click);
  root.addEventListener('change', change);
  root.addEventListener('keydown', key);
  render();
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { const el = $('.sq', root); if (!root.isConnected) { ro.disconnect(); return; } if (el && Math.abs(el.clientWidth - lastW) > 8) { s.pop = null; draw(); } }) : null;
  ro?.observe(root);
  return { state: s, way, destroy: () => { ro?.disconnect(); root.removeEventListener('click', click); root.removeEventListener('change', change); root.removeEventListener('keydown', key); } };
}

// ------------------------------------------------------------------ 文檔頁的正文
/**
 * 用例正文按「先看懂、再看細」重排：概述、誰從哪進來到最後怎樣、目標和前提、怎麼走、其餘章節。
 * renderMd 渲染 Markdown（沿用文檔頁的引用解析）；「怎麼走」的內容由 mountUsecaseView 填進 [data-ucv]。
 */
export function usecaseArticleHtml(d, renderMd) {
  const view = d.usecase;
  const f = d.fields || {};
  const parts = splitBody(d.body, view);
  const systems = [...new Map(view.paths.flatMap(p => p.steps).flatMap(x => (x.kind === 'include' ? x.usecase?.systems || [] : [x.system])).filter(x => x?.id).map(x => [x.id, x])).values()];
  // 「顧客（經商城 App）」照原文顯示；入口是代碼、接口路徑，用等寬字
  const cell = (label, html) => `<div><small>${esc(label)}</small>${html}</div>`;
  const arrow = '<i aria-hidden="true">→</i>';
  const flow = f.actor || f.trigger || systems.length || f.result ? `<div class="uc-flow">${cell(t('誰發起'), `<b>${esc(f.actor || '—')}</b>`)}${arrow}${cell(f.entry ? t('從哪進來（{kind}）', { kind: tv(f.entry) }) : t('從哪進來'), f.trigger ? `<code>${esc(f.trigger)}</code>` : '<b>—</b>')}${arrow}${cell(t('經過'), `<b>${esc(systems.map(x => x.name || x.id).join(t('、')) || '—')}</b>`)}${arrow}${cell(t('最後'), `<b>${esc(f.result || '—')}</b>`)}</div>` : '';
  const anchor = h => (h ? `<span class="uc-anchor" id="sec-${esc(h)}"></span>` : '');
  const lead = parts.overview.trim() ? `<div class="uc-lead">${anchor(view.sections?.overview?.heading)}${renderMd(parts.overview)}</div>` : d.summary ? `<div class="uc-lead"><p>${esc(d.summary)}</p></div>` : '';
  const brief = [f.goal ? `<div><b>${esc(t('uc|目標'))}</b><div>${esc(f.goal)}</div></div>` : '', parts.preconditions.trim() ? `<div><b>${anchor(view.sections?.preconditions?.heading)}${esc(t('前提'))}</b><div>${renderMd(parts.preconditions)}</div></div>` : ''].join('');
  const text = view.scenarioText ? '' : anchor(view.sections?.scenarios?.heading);
  return `${lead}${flow}${brief ? `<div class="uc-brief">${brief}</div>` : ''}${renderMd(parts.before)}<h2 class="uc-how">${esc(t('怎麼走'))}${anchor(view.sections?.main?.heading)}${anchor(view.sections?.branches?.heading)}${text}</h2><div data-ucv></div>${renderMd(parts.after)}`;
}

/** 正文按章節拆開：概述、前置條件、主路徑之前的其他章節、之後的；主路徑、分支、結構化的場景不留在文字裡。 */
export function splitBody(body, view) {
  const sec = view.sections || {};
  const of = k => sec[k]?.heading?.toLowerCase();
  const drop = new Set([of('main'), of('branches'), view.scenarioText ? null : of('scenarios')].filter(Boolean));
  const out = { overview: [], preconditions: [], before: [], after: [] };
  let into = 'before';
  let rest = 'before';
  let fence = null;
  for (const line of String(body || '').split('\n')) {
    const f = /^\s*(```|~~~)/.exec(line);
    const h = fence ? null : /^#{1,2}\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      const key = h[1].trim().toLowerCase();
      if (drop.has(key)) { rest = 'after'; into = null; continue; }
      if (key === of('overview')) { into = 'overview'; continue; }
      if (key === of('preconditions')) { into = 'preconditions'; continue; }
      into = rest;
    }
    if (f) fence = fence ? (f[1] === fence ? null : fence) : f[1];
    if (into) out[into].push(line);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, dropEmpty(v).join('\n')]));
}
/** 模板留下、還沒寫內容的章節不顯示空標題。 */
function dropEmpty(lines) {
  const isHead = l => /^#{1,2}\s+\S/.test(l);
  const blocks = [[]];
  let fence = null;
  for (const l of lines) {
    if (!fence && isHead(l)) blocks.push([]);
    const f = /^\s*(```|~~~)/.exec(l)?.[1];
    if (f) fence = fence ? (f === fence ? null : fence) : f;
    blocks[blocks.length - 1].push(l);
  }
  return blocks.filter((b, i) => !i || b.slice(1).join('\n').replace(/<!--[\s\S]*?-->/g, '').trim()).flat();
}

/** 打印：每種走法的時序圖和全部步驟的詳情都展開，不留要點開的東西。 */
export function usecasePrintHtml(d, renderMd) {
  const view = d.usecase;
  const fields = d.fields || {};
  const color = colorer();
  const ways = waysOf(view, fields);
  const figures = ways.filter(w => w.kind === 'scenario' || (w.kind === 'all' && !view.scenarios?.length)).map(w => `<figure>${sequenceFile(view, w, { t, width: 720, color })}</figure>`).join('');
  const box = document.createElement('div');
  const all = mountUsecaseView(box, { view, fields, compact: true, mode: 'steps', way: 'all', state: { all: true, expand: 'all', ids: true } });
  all.destroy();
  const steps = $('.ucv-steps', box)?.innerHTML || '';
  const root = document.createElement('div');
  root.innerHTML = usecaseArticleHtml(d, renderMd);
  $('[data-ucv]', root).innerHTML = `${figures}<h3>${esc(t('全部路徑'))}</h3><div class="ucv show-ids">${steps}</div>`;
  $$('button', root).forEach(b => { const x = document.createElement('div'); x.className = b.className; x.innerHTML = b.innerHTML; b.replaceWith(x); });
  return root.innerHTML;
}
