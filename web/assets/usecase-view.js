// 用例頁「怎麼走」：選一種走法，看步驟或時序圖（docs/design/usecase-readability.md）。
// 文檔頁、編輯器預覽、文檔庫預覽欄共用同一個組件；走法和事件在 usecase-model.js，畫圖在 usecase-diagram.js，這裡管互動和步驟列表。
import { $, $$, esc, toast } from './core.js';
import { t, tv } from './i18n.js';
import { waysOf, eventsOf, lanesOf, callersOf, enters, stepKey, colorer, isSync } from './usecase-model.js';
import { sequenceDiagram, sequenceFile, linesUsed, wayLabel, viaText, fromName, childNote, boxText, DIAGRAM_CSS } from './usecase-diagram.js';
import { stepRows, docChip, stateBadge, versionPill, confirmedNote, itemChip } from './usecases.js';

const VIEW_KEY = 'usecase.view';
const IDS_KEY = 'usecase.ids';
const EXPAND_KEY = 'usecase.expand';
const NARROW = 760;
// 比這窄時請求列表不放左側，改放最上面，標題行上給「上一次、下一次」
const SLIM = 760;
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

/** 離開父用例去看子用例時記下從哪裡走的，子用例頁上可以一步回到原位（同一個瀏覽器分頁內）。 */
const TRAIL_KEY = 'usecase.trail';
const trail = {
  get: () => { try { return JSON.parse(sessionStorage.getItem(TRAIL_KEY)); } catch { return null; } },
  set: v => { try { sessionStorage.setItem(TRAIL_KEY, JSON.stringify(v)); } catch { /* 隱私模式：不記住就好 */ } }
};
/** 從父用例點進來的子用例，頁面頂部給「回到《父用例》第幾次請求、第幾步」；不是從那裡來的返回空字串。 */
export function usecaseTrailHtml(id) {
  const x = trail.get();
  return x?.child === id && x.id !== id ? `<div class="doc-queue uc-trail"><a href="${esc(x.hash)}" data-uc-trail>← ${esc(t('回到《{title}》', { title: x.title || x.id }))}</a><span class="muted">${esc(x.where || '')}</span></div>` : '';
}
/** 打開用例頁時要不要接著上次的位置：瀏覽器的返回、前進、重新整理，或點了「回到《父用例》」。 */
export function usecaseResume(id, version) {
  const ok = x => (x?.id === id && String(x.v) === String(version ?? '') ? x : null);
  const back = trail.get();
  if (back?.id === id) { trail.set(null); if (back.armed) return ok(back.state); }
  return ok(history.state?.ucv);
}
document.addEventListener('click', e => { if (e.target.closest?.('[data-uc-trail]')) trail.set({ ...trail.get(), armed: true }); });

/**
 * 用例的走法、步驟和時序圖。
 * o：view（GET /docs/{id} 的 usecase 或 /usecases/preview 的結果）、fields、id 文檔編號、title；
 *    way、mode 初始值；onWay(key) 換走法時通知；compact 窄欄（文檔庫預覽）；remember 是否記住顯示方式；state 重畫時沿用的狀態（編輯器）；
 *    note 放場景說明的元素；version、keep 只給文檔頁：把讀到的位置記在瀏覽器的這一條歷史裡，resume 是要接著的位置（usecaseResume）。
 *
 * 位置（docs/design/usecase-reading.md）：每一步在頁面上的身份是 uid「走法:第幾次請求:第幾步」，步驟和時序圖用同一個，
 * 所以同名的步驟、同一個子用例出現好幾次也分得清。重畫前後用 uid 對齊，讀的地方不動。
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
  s.at ||= new Map();
  s.way = o.way || s.way;
  if (s.ids === undefined) s.ids = store.get(IDS_KEY) === '1';
  s.expand ||= ['none', 'one', 'all'].includes(store.get(EXPAND_KEY)) ? store.get(EXPAND_KEY) : null;
  const saved = store.get(VIEW_KEY);
  s.mode ||= o.mode || (o.compact ? 'steps' : ['steps', 'sequence'].includes(saved) ? saved : root.clientWidth && root.clientWidth < NARROW ? 'steps' : 'sequence');
  s.pop = null;
  const resume = o.resume || null;
  if (resume) {
    Object.assign(s, { way: resume.way, mode: resume.mode, expand: resume.expand, all: resume.all, open: new Set(resume.open), alts: new Set(resume.alts), inc: new Map(resume.inc) });
  }
  // 讀者點過的地方：{ seg, uid, y }；捲開以後改由畫面上的內容決定
  let focus = null;
  // 顏色按系統在整個用例裡第一次出現的順序登記，換走法時不變
  for (const p of view.paths) for (const x of p.steps) for (const y of x.kind === 'include' ? x.usecase?.systems || [] : [x.system]) if (y?.id) color(y.id);
  const way = () => ways.find(w => w.key === s.way) || ways[0];
  const hasInc = Object.keys(view.children || {}).length > 0;
  /** 分幾次請求完成的場景先看整件事，子用例預設收成一步；其他走法照舊展開一層。讀者自己選過的優先。 */
  const expand = () => s.expand || (way().kind === 'scenario' && way().segs.length > 1 ? 'none' : 'one');
  const isOpen = (key, depth) => (s.inc.has(key) ? s.inc.get(key) : expand() === 'all' ? true : expand() === 'one' ? depth <= 1 : false);
  const altOpen = key => s.all || s.alts.has(key);
  const css = id => { const [c, b] = color(id); return ` style="--c:${c};--b:${b}"`; };

  // ---------------------------------------------------------------- 誰發給誰
  // 每次重畫時算好：泳道的名稱、每次請求從誰到誰、每一步是在哪一次調用裡做的
  let who = { names: new Map(), segs: [] };
  function people(w) {
    const names = new Map(lanesOf(w, view).lanes.map(l => [l.id, l.name || t('調用方')]));
    who = { names, segs: w.segs.map((_, i) => { const ev = eventsOf(view, w, i, { isOpen, altOpen }); const a = ev.find(e => e.t === 'enter'); return { from: a?.from, to: a?.to, by: callersOf(ev) }; }) };
  }
  const pair = f => (!f?.to ? '' : !f.from || f.from === f.to ? who.names.get(f.to) || '' : `${who.names.get(f.from) || ''} → ${who.names.get(f.to) || ''}`);
  const localUid = uid => uid.split(':').slice(2).join(':');
  const segOf = uid => Number(uid.split(':')[1]);

  // ---------------------------------------------------------------- 步驟
  const markHtml = x => (x.mark ? `<span class="ucv-mark ${esc(x.mark)}" title="${esc(x.markNote || '')}">${esc(x.mark === 'guess' ? t('推測') : t('未追蹤'))}</span>` : '');
  const names = list => list.map(x => x.name || x.locator || x.id).join(t('、'));
  const metaHtml = x => {
    const a = [];
    if (x.via) a.push(`<b>${esc(t('經'))}</b> <span class="mono">${esc(viaText(x.via))}</span>`);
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
  const line = ({ uid, key, open, sys, sysId, sub, text, mark, meta, cond, attr = 'data-open', dash }) => `<button type="button" class="line" ${attr}="${esc(uid)}" aria-expanded="${open}"><span class="no${dash ? ' dash' : ''}"${css(sysId)}>${esc(key)}</span><span class="sy"${css(sysId)}>${esc(sys)}${sub}</span><span class="txw"><span class="tx">${cond ? `<span class="cond"><span class="sr">${esc(t('情況：{v}', { v: '' }))}</span>${esc(cond)}</span>` : ''}${text}${mark}</span>${open ? '' : meta}</span><span class="chev" aria-hidden="true">›</span></button>`;
  const idSub = x => (x?.id ? `<small>${esc([x.id, x.level].filter(Boolean).join(' '))}</small>` : '');

  /** 一步；p 是它所在的路徑，key 顯示編號，uid 在頁面上唯一。包含步驟展開時，子用例的步驟接在下面（2.1、2.2）。 */
  function row(x, p, { key, uid, depth = 0, chain = [], prefix = '', all = false, cond = null }) {
    if (x.kind !== 'include') {
      const open = s.all || s.open.has(uid);
      const sys = x.system;
      return `<li class="row${open ? ' open' : ''}" data-step="${esc(key)}" data-uid="${esc(uid)}">${line({ uid, key, open, cond, sys: sys?.name || sys?.id || t('缺少執行系統'), sysId: sys?.id, sub: idSub(sys), text: esc(x.text), mark: markHtml(x), meta: metaHtml(x), dash: p.key !== 'main' })}${open ? `<div class="det">${stepDetail(x)}</div>` : ''}</li>`;
    }
    const b = x.usecase || {};
    const child = view.children?.[b.id];
    const can = !!child && !chain.includes(b.id);
    const open = can ? isOpen(uid, depth + 1) : s.all || s.open.has(uid);
    const note = childNote(b, t);
    const meta = `<span class="mt">${esc(b.title || b.id || '')}${b.steps ? ` · ${esc(t('{n} 步', { n: b.steps }))}` : ''}${note ? ` · <span class="ucv-warn">${esc(note)}</span>` : ''}</span>`;
    const main = child?.paths.find(q => q.key === 'main');
    const branches = (child?.paths || []).filter(q => q.key !== 'main');
    const loop = child && !can ? `<p class="muted small">${esc(t('〈循環：{id} 已在上層展開〉', { id: b.id }))}</p>` : '';
    const inner = can && open ? `<ol class="rows in">${(main?.steps || []).map((c, j) => row(c, main, { key: `${key}.${c.n}`, uid: `${uid}.${j}`, depth: depth + 1, chain: [...chain, b.id], prefix: key, all }) + (all ? forks(child, c, { prefix: key, uid: `${uid}.${j}`, depth: depth + 1, chain: [...chain, b.id] }) : '')).join('')}</ol>${!all && branches.length ? `<p class="mt sub-br">${esc(t('子用例的分支：'))}${esc(branches.map(q => `${q.id || ''} ${q.name}`).join(t('、')))} · <a href="#doc/${esc(b.id)}" data-child="${esc(b.id)}">${esc(t('打開子用例'))}</a></p>` : ''}` : '';
    const attr = can ? `data-depth="${depth + 1}" data-uc-inc-toggle` : 'data-open';
    return `<li class="row inc${open ? ' open' : ''}" data-step="${esc(key)}" data-uid="${esc(uid)}">${line({ uid, key, open, attr, cond, sys: t('子用例'), sysId: b.systems?.[0]?.id || b.id, sub: `<small>${esc(b.id || '')}</small>`, text: esc(x.text), mark: markHtml(x), meta, dash: p.key !== 'main' })}${open ? `<div class="det">${childDetail(x, can)}${loop}</div>${inner}` : ''}</li>`;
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
    return `<li class="row${open ? ' open' : ''}" data-step="${esc(key)}"><button type="button" class="line" data-alt="${esc(key)}" aria-expanded="${open}"><span class="no dash">${esc(key)}</span><span class="txw"><span class="tx"><b>${esc(b.name || '')}</b>${b.steps[0] ? markHtml(b.steps[0]) : ''}${then ? `<span class="then">${esc(then)}</span>` : ''}</span>${open ? '' : `<span class="mt">${esc(b.steps.map(x => x.text).join(' → '))}</span>`}</span><span class="chev" aria-hidden="true">›</span></button>${open ? `<ol class="rows in">${b.steps.map((x, j) => row(x, b, { key: prefix ? `${prefix}.${stepKey(b, x.n)}` : stepKey(b, x.n), uid: `${uid}/${b.id || b.key}.${j}`, depth, chain, prefix, all: true })).join('')}</ol>` : ''}</li>`;
  }
  const missing = (key, uid) => `<li class="row miss" data-step="${esc(key)}" data-uid="${esc(uid)}"><p>${esc(t('步驟 {key} 不存在：場景要改', { key }))}</p></li>`;
  const stateChip = g => (g.state ? `<span class="st${g.done ? ' end' : ''}">${esc(g.done ? t('已完結 · {v}', { v: g.state }) : t('還沒完結 · {v}', { v: g.state }))}</span>` : '');
  function endHtml(g, w) {
    if (g.open) return `<span class="warn-text">${esc(t('走完這條分支後是結束，還是回到主路徑：作者沒寫'))}</span>`;
    const to = fromName(g.via, t);
    const v = g.result || (g.then === 'end' ? t('走完這條分支，到此結束') : '');
    if (!v && !g.state) return '';
    return `<span>${v ? `${esc(isSync(g.via?.type) ? (w.kind === 'scenario' ? t('返回給{who}：', { who: to }) : t('結果：')) : t('本次處理結束：'))}<b>${esc(v)}</b>` : ''}</span>${stateChip(g)}`;
  }
  // 上一次、下一次：窄屏沒有左側的請求列表，按鈕放在固定的標題行上
  const navHtml = (i, n) => (n < 2 ? '' : `<span class="nav"><button type="button" data-jump="${i - 1}"${i ? '' : ' disabled'} aria-label="${esc(t('上一次請求'))}" title="${esc(t('上一次請求'))}">‹</button><small>${i + 1} / ${n}</small><button type="button" data-jump="${i + 1}"${i < n - 1 ? '' : ' disabled'} aria-label="${esc(t('下一次請求'))}" title="${esc(t('下一次請求'))}">›</button></span>`);
  const segName = (w, i) => (w.kind === 'scenario' ? t('第 {n} 次請求 · {name}', { n: i + 1, name: w.segs[i].name }) : wayLabel(w, t).name);
  const segHead = (w, i) => `<b>${esc(segName(w, i))}</b><span class="fl">${esc(pair(who.segs[i]) || t('{who}發起', { who: fromName(w.segs[i].via, t) }))}${viaText(w.segs[i].via) ? ` · <span class="mono">${esc(viaText(w.segs[i].via))}</span>` : ''}</span>`;
  function stepsHtml(w) {
    const wrap = (g, i, list) => {
      const foot = w.kind === 'all' ? '' : endHtml(g, w);
      return `<section class="rq" data-seg="${i}" id="${pre}-rq-${i}"><header>${segHead(w, i)}<span class="now"></span>${navHtml(i, w.segs.length)}</header>${g.note ? `<p class="rq-note">${esc(g.note)}</p>` : ''}${list}${foot ? `<footer>${foot}</footer>` : ''}</section>`;
    };
    if (w.kind === 'all') {
      const main = view.paths.find(p => p.key === 'main');
      const lost = view.paths.filter(p => p.key !== 'main' && !main?.steps.some(x => x.n === p.from));
      return wrap(w.segs[0], 0, `<ol class="rows">${(main?.steps || []).map((x, j) => row(x, main, { key: String(x.n), uid: `all:0:${j}`, all: true }) + forks(view, x, { uid: `all:0:${j}` })).join('')}${lost.length ? `<li class="br"><p>${esc(t('這些分支寫的起點不存在'))}</p><ol>${lost.map(b => branchRow(b, { uid: 'all:0:x' })).join('')}</ol></li>` : ''}</ol>`);
    }
    return w.segs.map((g, i) => `${g.time ? `<div class="wait">${esc(i ? t('{time} · 中間沒有請求在執行', { time: g.time }) : g.time)}</div>` : i ? '<div class="wait bare"></div>' : ''}${wrap(g, i, `<ol class="rows">${g.items.map((it, j) => { const uid = `${w.key}:${i}:${j}`; return it.missing ? missing(it.key, uid) : row(it.s, it.p, { key: it.key, uid, cond: enters(w, g.items, j) }); }).join('')}</ol>`)}`).join('');
  }

  // ---------------------------------------------------------------- 請求列表、說明
  /** 左側一直看得到的請求列表：每次請求發生了什麼、返回以後停在哪裡，中間隔多久。發起方已經寫在名稱裡時不重複，否則和時間寫在一起。 */
  const railHtml = w => `<nav class="rail" aria-label="${esc(t('這個場景的幾次請求'))}"><ol>${w.segs.map((g, i) => {
    const by = fromName(g.via, t);
    const gap = [i ? g.time || t('之後') : g.time, g.name.includes(by) ? '' : t('{who}發起', { who: by })].filter(Boolean).join(' · ');
    return `<li>${gap ? `<span class="gap${i ? '' : ' first'}">${esc(gap)}</span>` : ''}<button type="button" data-jump="${i}"><i>${i + 1}</i><span class="t">${esc(g.name)}</span><span class="w">${esc(g.result || '')}${g.state ? ` <span class="s${g.done ? ' end' : ''}">${esc(g.done ? t('已完結 · {v}', { v: g.state }) : g.state)}</span>` : ''}</span></button></li>`;
  }).join('')}</ol></nav>`;
  const hasRail = w => !o.compact && w.kind === 'scenario' && w.segs.length > 1;
  const noteHtml = w => [
    w.note && !o.note ? `<p class="ucv-note">${esc(w.note)}</p>` : '',
    w.problems?.length ? `<p class="ucv-note warn">${esc(t('這個場景還有沒改好的地方，下面只供參考：{list}', { list: w.problems.join(t('；')) }))}</p>` : '',
    w.kind === 'all' && view.scenarios?.length ? `<p class="ucv-note">${esc(t('這裡列出寫過的每一步，方便查全；它們不會在一次請求裡全部走完。要看實際順序，選上面的場景。'))}</p>` : '',
    view.truncated ? `<p class="ucv-note">${esc(t('子用例太多：展開到 200 步為止，其餘只給摘要，打開子用例看。'))}</p>` : ''
  ].join('');
  function legendHtml(w) {
    const used = linesUsed(view, w, { isOpen, altOpen });
    const l = (cls, tip) => `<svg class="ucd" width="34" height="12" aria-hidden="true"><line class="${cls}" x1="1" y1="6" x2="${cls === 'call' ? 25 : 32}" y2="6"/>${tip}</svg>`;
    const item = (k, svg, text) => (used.has(k) ? `<span>${svg}${esc(text)}</span>` : '');
    return `<div class="lg">${item('call', l('call', '<path class="hc" d="M33,6 l-9,-4.5 v9 z"/>'), t('調用'))}${item('ret', l('ret', '<path class="hr" d="M25,1 L33,6 L25,11"/>'), t('返回'))}${item('asy', l('asy', '<path class="ha" d="M25,1 L33,6 L25,11"/>'), t('定時任務或消息，沒有返回'))}${item('unk', l('unk', '<path class="hu" d="M25,1 L33,6 L25,11"/>'), t('沒寫經什麼'))}<span>${esc(t('豎條表示系統正在處理這次請求'))}</span><span>${esc(t('懸停看省略的字，點方框看代碼和讀寫'))}</span></div>`;
  }

  // ---------------------------------------------------------------- 畫
  // 走法排成一行；放不下的收進「另 n 種」，選中的那一種一直看得到。清單裡列出每一種的請求次數和最後狀態
  const wayBtn = (x, w, sub) => { const n = wayLabel(x, t); return `<button type="button" data-way="${esc(x.key)}" class="${x.key === w.key ? 'on' : ''}${x.kind === 'all' ? ' all' : ''}${x.problems?.length ? ' bad' : ''}" aria-pressed="${x.key === w.key}"${sub ? '' : ` title="${esc(`${n.name} · ${n.sub}`)}"`}><span>${esc(n.name)}</span>${sub ? `<small>${esc(n.sub)}</small>` : ''}</button>`; };
  const pickHtml = w => (ways.length < 2 ? '<div class="ways"></div>' : `<div class="ways"><div class="pick" role="group" aria-label="${esc(t('選一種走法'))}">${ways.map(x => wayBtn(x, w)).join('')}</div>${ways.length > 2 ? `<details class="menu ways-all" name="${pre}"><summary class="button">${esc(t('共 {n} 種', { n: ways.length }))}</summary><div class="menu-list">${ways.map(x => wayBtn(x, w, true)).join('')}</div></details>` : ''}</div>`);
  const seg = (attr, list, cur, label) => `<div class="segmented" role="group" aria-label="${esc(label)}">${list.map(([k, l]) => `<button type="button" ${attr}="${k}" class="${cur === k ? 'active' : ''}" aria-pressed="${cur === k}">${esc(l)}</button>`).join('')}</div>`;
  const setHtml = () => `<details class="menu ucv-set" name="${pre}"${s.menu ? ' open' : ''}><summary class="button">${esc(t('顯示'))}</summary><div class="menu-list">${hasInc ? `<div class="set"><span>${esc(t('子用例'))}</span>${seg('data-uc-expand', [['none', t('收起')], ['one', t('展開一層')], ['all', t('全部展開')]], expand(), t('子用例'))}</div>` : ''}${s.mode === 'steps' ? `<label class="chk"><input type="checkbox" data-c="all"${s.all ? ' checked' : ''}>${esc(t('展開全部詳情'))}</label>` : ''}<label class="chk"><input type="checkbox" data-c="ids"${s.ids ? ' checked' : ''}>${esc(t('顯示編號和層級'))}</label>${s.mode === 'sequence' ? `<div class="set"><span>${esc(t('存成圖片'))}</span><button type="button" class="text-btn" data-save="svg">SVG</button><button type="button" class="text-btn" data-save="png">PNG</button></div>` : ''}</div></details>`;
  function render() {
    const w = way();
    s.way = w.key;
    const none = !view.paths.some(p => p.steps.length);
    people(w);
    root.classList.add('ucv');
    root.classList.toggle('show-ids', s.ids);
    root.classList.toggle('compact', !!o.compact);
    slim();
    if (o.note) o.note.textContent = w.note || '';
    const top = `<div class="ucv-top">${pickHtml(w)}<div class="ucv-tools">${seg('data-mode', [['steps', t('uc|步驟')], ['sequence', t('時序圖')]], s.mode, t('顯示方式'))}${o.compact ? '' : setHtml()}</div></div>`;
    root.innerHTML = none ? `<p class="notice warn">${esc(t('主路徑還沒有步驟。'))}</p>` : `${top}<div class="ucv-body${hasRail(w) ? ' has-rail' : ''}">${hasRail(w) ? railHtml(w) : ''}<div class="ucv-main">${noteHtml(w)}${s.mode === 'sequence' ? '<div class="sq"></div><div class="lgw"></div>' : `<div class="ucv-steps">${stepsHtml(w)}</div>`}</div></div>`;
    fitWays();
    if (!none && s.mode === 'sequence') draw();
    paint();
  }
  const slim = () => { const w = root.clientWidth; if (!w || o.compact) return; root.classList.toggle('slim', w < SLIM); root.classList.toggle('tiny', w < 520); };
  /** 一行放不下的走法先藏起來；選中的排在後面時，讓出位置給它。固定條的高度同時記下，請求列表和標題行接在它下面。 */
  function fitWays() {
    const box = $('.ucv-top .ways', root);
    const row1 = $('.pick', box);
    if (row1 && box.clientWidth) {
      const all = $$('button', row1);
      all.forEach(b => { b.hidden = false; });
      const more = $('.ways-all', box);
      const room = box.clientWidth - (more ? more.offsetWidth + 8 : 0);
      const wide = all.map(b => b.offsetWidth + 6);
      const on = all.findIndex(b => b.classList.contains('on'));
      let left = room - (wide[on] || 0);
      let full = false;
      all.forEach((b, i) => { if (i === on) return; if (!full && wide[i] <= left) left -= wide[i]; else { full = true; b.hidden = true; } });
      const n = all.filter(b => b.hidden).length;
      if (more) $('summary', more).textContent = n ? t('另 {n} 種', { n }) : t('共 {n} 種', { n: all.length });
    }
    const bar = $('.ucv-top', root);
    if (bar) root.style.setProperty('--bar', `${o.compact ? 0 : bar.offsetHeight}px`);
  }
  let lastW = 0;
  let segY = [];
  function draw() {
    const el = $('.sq', root);
    if (!el) return;
    const w = way();
    people(w);
    lastW = el.clientWidth;
    const d = sequenceDiagram(view, w, { t, width: Math.max(320, el.clientWidth - 2), ids: s.ids, color, isOpen, altOpen, selected: s.pop?.uid || null, pre });
    segY = d.segs;
    const left = $('.sq-b', el)?.scrollLeft || 0;
    el.innerHTML = `<style>${DIAGRAM_CSS}</style><div class="sq-h"><div class="sq-l"><svg class="ucd" width="${d.W}" height="${d.headH}" viewBox="0 0 ${d.W} ${d.headH}" role="presentation">${d.head}</svg></div><div class="sq-now" hidden></div></div><div class="sq-b" tabindex="-1"><svg class="ucd" width="${d.W}" height="${d.H}" viewBox="0 0 ${d.W} ${d.H}" role="group" aria-label="${esc(t('時序圖'))}">${d.body}</svg></div>${s.pop ? popHtml(d.headH) : ''}<div class="tip" role="tooltip" hidden></div>`;
    tipOf = null;
    $('.lgw', root).innerHTML = legendHtml(w);
    const b = $('.sq-b', el);
    const h = $('.sq-l svg', el);
    b.onscroll = () => { h.style.transform = `translateX(${-b.scrollLeft}px)`; };
    b.scrollLeft = left;
    b.onscroll();
    fitText();
    fitPop();
  }
  /** 圖按估計的字寬排版。這台電腦的字實際更寬時（字形微調把每個字湊成整數像素、連續的大寫字母），把超出的那一行壓回方框裡。 */
  function fitText() {
    const wide = $$('.sq .box [data-room]', root).filter(x => x.getComputedTextLength() > Number(x.dataset.room));
    for (const x of wide) { x.setAttribute('textLength', x.dataset.room); x.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
  }
  /** 方框對應的步驟：編號可能帶子用例的前綴（2.1、2.2a.1），從事件裡找。 */
  function stepOf(uid) {
    const i = segOf(uid);
    let hit = null;
    const scan = list => { for (const e of list) { if (hit) return; if (e.s && e.uid === localUid(uid) && ['box', 'ref', 'open'].includes(e.t)) { hit = e; return; } if (e.list) for (const x of e.list) scan(x.events); } };
    if (way().segs[i]) scan(eventsOf(view, way(), i, { isOpen, altOpen }));
    return hit;
  }
  // 詳情放在方框旁邊，不蓋住同一個系統的前後步驟；旁邊放不下才放下面
  const POP_W = 340;
  function popHtml(headH) {
    const e = stepOf(s.pop.uid);
    if (!e) return '';
    const cw = $('.sq', root).clientWidth;
    const p = s.pop;
    const x = p.x - p.left;
    const side = x + p.w + 10 + POP_W <= cw ? x + p.w + 10 : x - 10 - POP_W >= 4 ? x - 10 - POP_W : null;
    const left = side ?? Math.max(8, Math.min(x, cw - POP_W - 8));
    const top = side === null ? p.y + p.h + headH + 8 : p.y + headH;
    const inc = e.s.kind === 'include';
    const on = inc ? t('子用例') : e.s.system?.name || e.s.system?.id || '';
    const f = pair(who.segs[segOf(p.uid)]?.by.get(localUid(p.uid)));
    return `<div class="pop" role="dialog" aria-label="${esc(t('步驟詳情'))}" data-below="${side === null ? 1 : 0}" style="left:${left}px;top:${top}px"><h3>${esc(e.key)} ${esc(on)}：${esc(e.s.text)}${markHtml(e.s)}</h3><button type="button" class="x" data-close aria-label="${esc(t('關閉'))}">×</button>${e.cond ? `<p class="cond">${esc(t('情況：{v}', { v: e.cond }))}</p>` : ''}${f.includes('→') ? `<div class="uc-row"><span class="uc-k">${esc(t('調用'))}</span><span class="uc-v">${esc(f)}</span></div>` : ''}${inc ? childDetail(e.s) : stepDetail(e.s)}<div class="go">${inc ? `<a class="text-btn" href="#doc/${esc(e.s.usecase.id)}" data-child="${esc(e.s.usecase.id)}">${esc(t('打開子用例'))}</a>` : ''}<button type="button" class="text-btn" data-go="${esc(p.uid)}">${esc(t('在步驟裡看'))}</button></div></div>`;
  }
  /** 詳情超出畫面下緣時往上挪，但不蓋到固定條；放在下面的改放到方框上面。 */
  function fitPop() {
    const p = $('.pop', root);
    if (!p || !s.pop) return;
    const r = p.getBoundingClientRect();
    const over = r.bottom - viewBottom() + 8;
    if (over <= 0) return;
    const y = parseFloat(p.style.top);
    if (p.dataset.below === '1') { if (r.top - s.pop.h - r.height - 16 >= headBottom()) p.style.top = `${y - s.pop.h - r.height - 16}px`; } else p.style.top = `${y - Math.max(0, Math.min(over, r.top - headBottom() - 4))}px`;
  }

  // ---- 懸停（或鍵盤移到方框上）看全文：只有省略過字的方框才顯示。浮在圖上面、不接滑鼠，方框和頁面都不動，點擊照舊
  let tipOf = null;
  let tipTimer = 0;
  function hideTip() {
    clearTimeout(tipTimer);
    tipOf = null;
    const el = $('.tip', root);
    if (el) el.hidden = true;
  }
  function wantTip(b) {
    if (b === tipOf) return;
    hideTip();
    // 詳情已經打開的那一步不重複顯示
    if (!b || b.dataset.uid === s.pop?.uid) return;
    tipOf = b;
    // 滑鼠只是經過時不閃
    tipTimer = setTimeout(() => { if (tipOf === b && b.isConnected) showTip(b); }, 120);
  }
  function showTip(b) {
    const el = $('.tip', root);
    const e = stepOf(b.dataset.uid);
    if (!el || !e) return;
    const v = boxText(e, t);
    el.innerHTML = `${v.cond ? `<p class="cond">${esc(v.cond)}</p>` : ''}<p><b>${esc(e.key)}</b> ${esc(v.text)}</p>${v.child ? `<p class="sub">${esc(v.child)}</p>` : ''}${v.mark ? `<p class="mark">${esc(v.mark)}</p>` : ''}`;
    el.style.cssText = 'left:0;top:0';
    el.hidden = false;
    const sq = el.parentElement.getBoundingClientRect();
    const r = $('rect', b).getBoundingClientRect();
    // 和詳情一樣先放旁邊的空處，不蓋住同一個系統的前後步驟；兩邊都窄時放下面，下面不夠放上面
    const GAP = 8;
    const right = sq.right - r.right - GAP * 2;
    const before = r.left - sq.left - GAP * 2;
    const w = el.offsetWidth;
    const side = right >= w ? 'right' : before >= w ? 'left' : Math.max(right, before) < 220 ? '' : right >= before ? 'right' : 'left';
    const room = side === 'right' ? right : side === 'left' ? before : w;
    if (room < w) el.style.maxWidth = `${room}px`;
    const x = side === 'right' ? r.right + GAP : side === 'left' ? r.left - GAP - el.offsetWidth : Math.max(sq.left + GAP, Math.min(r.left, sq.right - GAP - w));
    const h = el.offsetHeight;
    const lowest = viewBottom() - GAP - h;
    const y = side ? Math.max(headBottom() + 4, Math.min(r.top, lowest)) : r.bottom + 6 <= lowest ? r.bottom + 6 : r.top - 6 - h;
    // 絕對定位從邊框內側算起
    el.style.left = `${Math.round(x - sq.left - el.parentElement.clientLeft)}px`;
    el.style.top = `${Math.round(y - sq.top - el.parentElement.clientTop)}px`;
  }
  const cutBox = x => x.closest?.('.sq .box[data-cut]') || null;
  const over = e => { if (e.pointerType !== 'touch') wantTip(cutBox(e.target)); };
  const focusin = e => wantTip(e.target.matches?.(':focus-visible') ? cutBox(e.target) : null);

  // ---------------------------------------------------------------- 位置：讀到哪裡、重畫後對齊
  // 捲動的可能是整頁，也可能是編輯器的預覽欄
  const box = (() => { for (let e = root.parentElement; e && e !== document.body && e !== document.documentElement; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e; return null; })();
  const topbar = () => parseInt(getComputedStyle(document.documentElement).getPropertyValue('--header'), 10) || 0;
  const viewTop = () => (box ? box.getBoundingClientRect().top : topbar());
  const viewBottom = () => (box ? box.getBoundingClientRect().bottom : window.innerHeight);
  const scrollY = () => (box ? box.scrollTop : window.scrollY);
  const scrollBy = (d, smooth) => (box || window).scrollBy({ top: d, behavior: smooth && !still() ? 'smooth' : 'instant' });
  const remaining = () => (box ? box.scrollHeight - box.clientHeight - box.scrollTop : document.documentElement.scrollHeight - window.innerHeight - window.scrollY);
  const bar = () => $('.ucv-top', root);
  const stuck = () => { const b = bar(); return !!b && !o.compact && b.getBoundingClientRect().top <= viewTop() + 1; };
  /** 固定的內容佔到哪裡：請求對齊到這裡，不會被遮住。時序圖另外固定參與方一行。 */
  const headBottom = () => viewTop() + (o.compact ? 0 : bar()?.offsetHeight || 0) + (s.mode === 'sequence' ? $('.sq-l', root)?.offsetHeight || 0 : 0);
  /** 一次請求的標題行有多高：步驟不能藏在它下面。 */
  const headH = () => (s.mode === 'steps' ? $('.rq > header', root)?.offsetHeight : $('.sq-now:not([hidden])', root)?.offsetHeight) || 28;
  const segBox = i => {
    if (s.mode === 'steps') { const r = $(`[data-seg="${i}"]`, root)?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom } : null; }
    const r = $('.sq-b', root)?.getBoundingClientRect();
    return r && segY[i] ? { top: r.top + segY[i].y0, bottom: r.top + segY[i].y1 } : null;
  };
  const uidEl = uid => $(`[data-uid="${CSS.escape(uid)}"]`, root);
  const lineEl = el => el?.querySelector?.(':scope > .line') || el;
  /** 眼前正在讀的：點過的優先，捲開一段以後看畫面最上面的那一次請求、那一步；頁尾捲不動時依次輪到後面的。 */
  function reading() {
    const w = way();
    const n = w.segs.length;
    const lo = headBottom();
    const hi = viewBottom();
    if (focus) {
      const b = focus.uid ? lineEl(uidEl(focus.uid))?.getBoundingClientRect() : segBox(focus.seg);
      if (b && b.bottom > lo && b.top < hi - 20 && Math.abs(scrollY() - focus.y) < 100) return { seg: focus.seg, uid: focus.uid, picked: true };
      if (!moving) focus = null;
    }
    // 第一次請求的標題還在：就是剛開始讀，不因為整個場景一屏放得下而算到最後一次
    const begin = (segBox(0)?.top ?? 0) >= lo - 1;
    const edge = lo + 12 + (!begin && stuck() ? Math.max(0, hi - lo - 12 - Math.max(0, remaining())) : 0);
    let i = 0;
    for (let k = 0; k < n; k++) { const b = segBox(k); if (b && b.top <= (edge > hi - 1 ? hi : edge)) i = k; }
    const top = headH();
    const step = $$('[data-uid]', root).find(el => segOf(el.dataset.uid) === i && lineEl(el).getBoundingClientRect().bottom > lo + top + 6);
    return { seg: i, uid: step?.dataset.uid || null, picked: false };
  }
  /** 把「正在讀的」標在請求列表、固定的標題行和正文上。只改樣式和一行字，不動版面。 */
  function paint() {
    if (!root.isConnected || !bar()) return;
    const w = way();
    const c = reading();
    const on = stuck();
    const uid = on || c.picked ? c.uid : null;
    $$('.rail [data-jump]', root).forEach(b => { const x = Number(b.dataset.jump) === c.seg; if (x) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current'); });
    const rail = $('.rail', root);
    const cur = $('.rail [aria-current]', root);
    if (rail && cur && rail.scrollHeight > rail.clientHeight) { const r = rail.getBoundingClientRect(); const b = cur.getBoundingClientRect(); if (b.top < r.top) rail.scrollTop -= r.top - b.top + 8; else if (b.bottom > r.bottom) rail.scrollTop += b.bottom - r.bottom + 8; }
    $$('.cur', root).forEach(x => x.classList.remove('cur'));
    if (uid) uidEl(uid)?.classList.add('cur');
    if (w.segs.length > 1 && (on || c.picked)) (s.mode === 'steps' ? $(`[data-seg="${c.seg}"]`, root) : document.getElementById(`${pre}-sq-${c.seg}`))?.classList.add('cur');
    const e = uid ? who.segs[c.seg]?.by.get(localUid(uid)) : null;
    const key = uid ? uidEl(uid)?.dataset.step || uidEl(uid)?.dataset.key || stepOf(uid)?.key || '' : '';
    const flow = e && pair(e) !== pair(who.segs[c.seg]) ? ` · ${pair(e)}` : '';
    const now = key ? `${t('正在看 {key}', { key })}${flow}` : '';
    if (s.mode === 'steps') {
      $$('.rq > header .now', root).forEach((x, i) => { const v = i === c.seg ? now : ''; if (x.textContent !== v) x.textContent = v; });
      return;
    }
    // 時序圖的請求標題畫在圖裡，捲上去以後用一行同樣的字接著顯示，被下一次請求的標題推走
    const el = $('.sq-now', root);
    if (!el) return;
    const lo = headBottom();
    let i = -1;
    // 窄屏上這一行帶著「上一次、下一次」，標題剛好對齊時也要在
    const near = root.classList.contains('slim') && stuck() ? 2 : -1;
    w.segs.forEach((_, k) => { const b = segBox(k); if (b && b.top < lo + near) i = k; });
    const b = i >= 0 ? segBox(i) : null;
    if (!b || b.bottom < lo) { el.hidden = true; el.dataset.k = ''; return; }
    const k = `${w.key}:${i}`;
    if (el.dataset.k !== k) { el.innerHTML = `${segHead(w, i)}<span class="now"></span>${navHtml(i, w.segs.length)}`; el.dataset.k = k; }
    const v = i === c.seg ? now : '';
    if ($('.now', el).textContent !== v) $('.now', el).textContent = v;
    el.hidden = false;
    const next = segBox(i + 1);
    el.style.transform = `translateY(${Math.min(0, next ? next.top - lo - el.offsetHeight : 0)}px)`;
  }
  /** 重畫前記下讀到的地方：哪一步（或哪一次請求），離固定條多遠。 */
  function anchor() {
    if (!bar()) return null;
    const c = reading();
    const b = (c.uid && lineEl(uidEl(c.uid))?.getBoundingClientRect()) || segBox(c.seg);
    return { ...c, off: b ? b.top - headBottom() : 0, stuck: stuck(), y: scrollY() };
  }
  /** 找回同一步；子用例收起了就退到包含它的那一步，再不行退到那一次請求。 */
  function find(a) {
    for (let u = a.uid; u; u = /[./][^./]*$/.test(localUid(u)) ? u.replace(/[./][^./:]*$/, '') : null) if (uidEl(u)) return u;
    return null;
  }
  // 內容變短、頁尾捲不動時，在頁尾補一段空白讓讀的地方留在原位；捲開後收掉
  let pad = 0;
  const padEl = () => root.closest('.doc-page') || root;
  const setPad = v => { pad = v; padEl().style.paddingBottom = v ? `${v}px` : ''; };
  function shift(d) {
    if (Math.abs(d) < 1) return;
    if (d > remaining()) setPad(pad + Math.ceil(d - Math.max(0, remaining())));
    scrollBy(d);
  }
  function place(a, { exact = false } = {}) {
    if (!a) return;
    const uid = find(a);
    const b = uid ? lineEl(uidEl(uid)).getBoundingClientRect() : segBox(Math.min(a.seg, way().segs.length - 1));
    if (!b) return;
    const lo = headBottom();
    const off = exact ? a.off : Math.max(uid ? headH() + 4 : 0, Math.min(a.off, (viewBottom() - lo) * 0.6));
    shift(b.top - lo - off);
    focus = { seg: a.seg, uid, y: scrollY() };
    paint();
  }
  /** 畫面上某個元素前後都在時，重畫後讓它留在原位。 */
  function keep(sel, fn) {
    const a = $(sel, root)?.getBoundingClientRect().top;
    fn();
    const b = $(sel, root)?.getBoundingClientRect().top;
    if (a !== undefined && b !== undefined) shift(b - a);
    refocus(sel);
    paint();
  }
  const mark = (seg0, uid) => { focus = { seg: seg0, uid, y: scrollY() }; };

  // 選另一次請求：整段已經看得到就不動，看不到才捲到固定條下面；再點正在讀的那一次也不動
  let moving = 0;
  const settle = () => { if (!moving) return; clearTimeout(moving); moving = 0; if (focus) focus.y = scrollY(); paint(); remember(); };
  // align：時序圖固定標題行上的「上一次、下一次」。整段看得到也對齊到最上面，標題行才會換成那一次，可以接著按
  function jump(i, align = false) {
    const b = segBox(i);
    if (!b) return;
    const lo = headBottom();
    const hi = viewBottom();
    const same = reading().seg === i && b.top < hi - 60 && b.bottom > lo + 60;
    const whole = b.top >= lo - 1 && b.bottom <= hi + 1;
    if (s.pop) { s.pop = null; draw(); }
    let d = !align && (same || whole) ? 0 : b.top - lo;
    if (align && d > remaining()) setPad(pad + Math.ceil(d - Math.max(0, remaining())));
    // 請求列表比剩下的正文高時會被推上去；目標整段還看得到的話就少捲一點，讓列表也完整
    const rail = $('.has-rail > .rail', root);
    if (d > 0 && rail && !root.classList.contains('slim')) { const most = rail.parentElement.getBoundingClientRect().bottom - viewTop() - bar().offsetHeight - rail.offsetHeight; if (most < d && b.bottom - most <= hi && most >= 0) d = most; }
    focus = { seg: i, uid: null, y: scrollY() + Math.min(d, Math.max(0, remaining())) };
    if (Math.abs(d) >= 1) { clearTimeout(moving); moving = setTimeout(settle, 1200); scrollBy(d, true); }
    paint();
    const el = s.mode === 'steps' ? $(`[data-seg="${i}"]`, root) : document.getElementById(`${pre}-sq-${i}`);
    if (el) { el.classList.remove('flash'); void el.getBoundingClientRect(); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400); }
  }
  /** 換一種走法：記下這一種讀到哪裡，換回來時接著讀；第一次看的從第一次請求開始。固定條還沒吸頂時頁面不動。 */
  function choose(key) {
    if (key === way().key) return;
    const a = anchor();
    if (a) s.at.set(way().key, a);
    s.way = key;
    s.pop = null;
    focus = null;
    render();
    if (a?.stuck) { const b = s.at.get(key); if (b?.stuck) place(b); else { const r = segBox(0); if (r) shift(r.top - headBottom()); mark(0, null); paint(); } }
    o.onWay?.(s.way);
    remember();
  }
  function setMode(m, a = anchor()) {
    s.mode = m;
    s.pop = null;
    if (!o.compact) store.set(VIEW_KEY, m);
    render();
    if (a && (a.stuck || a.picked)) {
      // 還沒吸頂、那一步本來就看得到：頁面不動，只標出來
      const u = find(a);
      const b = u && lineEl(uidEl(u)).getBoundingClientRect();
      if (!a.stuck && b && b.top > headBottom() && b.bottom < viewBottom()) { mark(a.seg, u); paint(); } else place(a);
    }
    remember();
  }

  // ---------------------------------------------------------------- 記在瀏覽器的歷史裡：返回、前進、重新整理時接著讀
  const snapshot = () => ({ id: o.id, v: o.version ?? '', way: s.way, mode: s.mode, expand: s.expand, all: !!s.all, open: [...s.open], alts: [...s.alts], inc: [...s.inc], at: anchor() });
  let timer = 0;
  function remember(now = false) {
    if (!o.keep) return;
    clearTimeout(timer);
    const write = () => { if (root.isConnected && location.hash.startsWith(`#doc/${o.id}`)) try { history.replaceState({ ...history.state, ucv: snapshot() }, ''); } catch { /* 瀏覽器限制了寫入次數：下次再記 */ } };
    if (now) write(); else timer = setTimeout(write, 200);
  }

  // ---------------------------------------------------------------- 互動
  const refocus = sel => $(sel, root)?.focus({ preventScroll: true });
  const q = v => CSS.escape(v);
  function click(e) {
    const hit = sel => e.target.closest(sel);
    let b;
    if (!hit('.ucv-set')) s.menu = false;
    if ((b = hit('a[href^="#doc/"]'))) {
      // 從哪一步點的就回到哪一步：以鏈接所在的步驟為準，不看捲到哪裡
      const u = s.pop?.uid || b.closest('[data-uid]')?.dataset.uid;
      if (u) mark(segOf(u), u);
      remember(true);
      const to = b.dataset.child || /^#doc\/([^?/]+)/.exec(b.getAttribute('href'))?.[1];
      if (o.keep && view.children?.[to]) { const c = reading(); const k = c.uid ? stepOf(c.uid)?.key : null; trail.set({ id: o.id, title: o.title, child: to, hash: location.hash, state: snapshot(), where: [segName(way(), c.seg), k ? t('第 {n} 步', { n: k }) : ''].filter(Boolean).join(' · ') }); }
      return null;
    }
    if ((b = hit('[data-way]'))) { choose(b.dataset.way); return refocus(`.pick [data-way="${q(s.way)}"]`); }
    if ((b = hit('[data-mode]'))) { if (b.dataset.mode !== s.mode) setMode(b.dataset.mode); return refocus(`[data-mode="${s.mode}"]`); }
    if ((b = hit('[data-uc-expand]'))) { const a = anchor(); s.menu = true; s.expand = b.dataset.ucExpand; store.set(EXPAND_KEY, s.expand); s.inc.clear(); s.pop = null; render(); if (a?.stuck || a?.picked) place(a, { exact: true }); remember(); return refocus(`[data-uc-expand="${s.expand}"]`); }
    if ((b = hit('[data-uc-inc-toggle]'))) {
      const k = b.dataset.ucIncToggle;
      keep(`[data-uc-inc-toggle="${q(k)}"]`, () => { s.inc.set(k, !isOpen(k, Number(b.dataset.depth) || 1)); s.pop = null; mark(segOf(k), k); if (s.mode === 'sequence') draw(); else render(); });
      mark(segOf(k), k); paint(); return remember();
    }
    if ((b = hit('[data-alt]'))) { const k = b.dataset.alt; keep(`[data-alt="${q(k)}"]`, () => { if (s.alts.has(k)) s.alts.delete(k); else s.alts.add(k); s.pop = null; if (s.mode === 'sequence') draw(); else render(); }); return remember(); }
    if ((b = hit('[data-open]'))) {
      const k = b.dataset.open;
      keep(`[data-open="${q(k)}"]`, () => { if (s.open.has(k)) s.open.delete(k); else s.open.add(k); mark(segOf(k), k); render(); });
      mark(segOf(k), k); paint(); return remember();
    }
    if ((b = hit('[data-jump]'))) {
      const i = Number(b.dataset.jump);
      const inHead = b.closest('.nav');
      jump(i, !!inHead && s.mode === 'sequence');
      // 標題行上的「上一次、下一次」：焦點跟到新的標題行，可以接著按
      if (inHead) { const d = i > segOfHead(inHead) ? 1 : -1; requestAnimationFrame(() => { const h = s.mode === 'steps' ? $(`[data-seg="${i}"] .nav`, root) : null; const x = h && ($(`[data-jump="${i + d}"]:not(:disabled)`, h) || $('button:not(:disabled)', h)); x?.focus({ preventScroll: true }); }); }
      return null;
    }
    if (hit('[data-close]')) { const u = s.pop?.uid; s.pop = null; draw(); paint(); return refocus(`[data-pop="${q(u || '')}"]`); }
    if ((b = hit('[data-go]'))) {
      const k = b.dataset.go;
      const a = { ...anchor(), seg: segOf(k), uid: k, off: (uidEl(k)?.getBoundingClientRect().top ?? 0) - headBottom(), stuck: true };
      if (stepOf(k)?.s.kind !== 'include') s.open.add(k);
      setMode('steps', a);
      return refocus(`[data-uid="${q(k)}"] > .line`);
    }
    if ((b = hit('[data-save]'))) {
      const w = way();
      const name = `${[o.id, w.kind === 'all' ? t('全部路徑') : wayLabel(w, t).name].filter(Boolean).join('-').replace(/[\\/:*?"<>|\s]+/g, '-')}.${b.dataset.save}`;
      return saveDiagram(sequenceFile(view, w, { t, title: o.title || '', ids: s.ids, isOpen, altOpen: () => true, color }), name, b.dataset.save).catch(err => toast(err.message));
    }
    if ((b = hit('[data-pop]'))) {
      const u = b.dataset.pop;
      const n = k => Number(b.dataset[k]);
      s.pop = s.pop?.uid === u ? null : { uid: u, x: n('x'), y: n('y'), w: n('w'), h: n('h'), left: $('.sq-b', root).scrollLeft };
      mark(segOf(u), u);
      draw();
      paint();
      remember();
      return refocus(`[data-pop="${q(u)}"]`);
    }
    if (s.pop && !hit('.pop')) { s.pop = null; draw(); paint(); }
    return null;
  }
  const segOfHead = nav => { const x = nav.closest('[data-seg]'); return x ? Number(x.dataset.seg) : Number($('.sq-now', root)?.dataset.k?.split(':')[1] || 0); };
  const change = e => {
    const k = e.target.dataset?.c;
    if (!k) return;
    const a = anchor();
    s.menu = true;
    s[k] = e.target.checked;
    if (k === 'ids') store.set(IDS_KEY, s.ids ? '1' : '0');
    render();
    if (a?.stuck || a?.picked) place(a, { exact: true });
    refocus(`[data-c="${k}"]`);
    remember();
  };
  const key = e => {
    if (e.key === 'Escape' && s.pop) { e.stopPropagation(); const u = s.pop.uid; s.pop = null; draw(); paint(); refocus(`[data-pop="${q(u)}"]`); return; }
    if (e.key === 'Escape' && !$('.tip', root)?.hidden) hideTip();
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('svg [role=button]')) { e.preventDefault(); click({ target: e.target }); }
  };
  let raf = 0;
  const target = box || window;
  const scroll = () => {
    if (!root.isConnected) return off();
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (moving && focus && Math.abs(scrollY() - focus.y) < 1) settle();
      if (pad && !moving && remaining() > pad) setPad(0);
      paint();
      if (!moving) remember();
    });
  };
  // 讀者自己滾動：不再等捲到選中的請求
  const wheel = () => { if (moving) { clearTimeout(moving); moving = 0; } };
  const off = () => { target.removeEventListener('scroll', scroll); target.removeEventListener('wheel', wheel); target.removeEventListener('touchmove', wheel); };
  if (!o.compact) { target.addEventListener('scroll', scroll, { passive: true }); target.addEventListener('wheel', wheel, { passive: true }); target.addEventListener('touchmove', wheel, { passive: true }); }
  root.addEventListener('click', click);
  root.addEventListener('change', change);
  root.addEventListener('keydown', key);
  root.addEventListener('pointerover', over);
  root.addEventListener('pointerleave', hideTip);
  root.addEventListener('focusin', focusin);
  root.addEventListener('focusout', hideTip);
  root.style.setProperty('--ucv-top', box ? '0px' : 'var(--header)');
  render();
  if (resume?.at) { if (resume.at.stuck) place(resume.at, { exact: true }); else { shift(resume.at.y - scrollY()); if (resume.at.picked) { mark(resume.at.seg, find(resume.at)); paint(); } } }
  let lastRoot = root.clientWidth;
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (!root.isConnected) { ro.disconnect(); return; }
    const el = $('.sq', root);
    if (Math.abs(root.clientWidth - lastRoot) < 2 && !(el && Math.abs(el.clientWidth - lastW) > 8)) return;
    const a = anchor();
    lastRoot = root.clientWidth;
    slim();
    fitWays();
    if (el && Math.abs(el.clientWidth - lastW) > 8) { s.pop = null; draw(); }
    if (a?.stuck) place(a, { exact: true }); else paint();
  }) : null;
  ro?.observe(root);
  return { state: s, way, destroy: () => { ro?.disconnect(); off(); clearTimeout(timer); clearTimeout(moving); clearTimeout(tipTimer); root.removeEventListener('click', click); root.removeEventListener('change', change); root.removeEventListener('keydown', key); root.removeEventListener('pointerover', over); root.removeEventListener('pointerleave', hideTip); root.removeEventListener('focusin', focusin); root.removeEventListener('focusout', hideTip); } };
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
  const flow = f.actor || f.trigger || systems.length || f.result ? `<div class="uc-flow-box"><div class="uc-flow">${cell(t('誰發起'), `<b>${esc(f.actor || '—')}</b>`)}${arrow}${cell(f.entry ? t('從哪進來（{kind}）', { kind: tv(f.entry) }) : t('從哪進來'), f.trigger ? `<code>${esc(f.trigger)}</code>` : '<b>—</b>')}${arrow}${cell(t('經過'), `<b>${esc(systems.map(x => x.name || x.id).join(t('、')) || '—')}</b>`)}${arrow}${cell(t('最後'), `<b>${esc(f.result || '—')}</b>`)}</div></div>` : '';
  const anchor = h => (h ? `<span class="uc-anchor" id="sec-${esc(h)}"></span>` : '');
  const lead = parts.overview.trim() ? `<div class="uc-lead">${anchor(view.sections?.overview?.heading)}${renderMd(parts.overview)}</div>` : d.summary ? `<div class="uc-lead"><p>${esc(d.summary)}</p></div>` : '';
  const brief = [f.goal ? `<div><b>${esc(t('uc|目標'))}</b><div>${esc(f.goal)}</div></div>` : '', parts.preconditions.trim() ? `<div><b>${anchor(view.sections?.preconditions?.heading)}${esc(t('前提'))}</b><div>${renderMd(parts.preconditions)}</div></div>` : ''].join('');
  const text = view.scenarioText ? '' : anchor(view.sections?.scenarios?.heading);
  return `${lead}${flow}${brief ? `<div class="uc-brief">${brief}</div>` : ''}${renderMd(parts.before)}<div class="uc-how-row"><h2 class="uc-how">${esc(t('怎麼走'))}${anchor(view.sections?.main?.heading)}${anchor(view.sections?.branches?.heading)}${text}</h2><p class="uc-how-note" data-ucv-note></p></div><div data-ucv></div>${renderMd(parts.after)}`;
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
