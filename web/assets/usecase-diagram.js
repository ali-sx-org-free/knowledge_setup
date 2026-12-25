// 用例的時序圖：把一種走法畫成 SVG 字串（docs/design/usecase-readability.md）。
// 純函數，不依賴 DOM：文檔頁、編輯器預覽、導出和服務端 GET /usecases/{id}/sequence 共用，所以人和智能體看到的是同一張圖。
// 文字由調用方給的 t() 翻譯。圖裡的字不截斷：放不下就折行，方框跟著變高。
import { lanesOf, eventsOf, colorer, isSync, SYNC_TYPES } from './usecase-model.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ------------------------------------------------------------------ 折行
const cw = ch => (/[\u0000-ÿ]/.test(ch) ? 7.1 : 12.6);
export const textWidth = s => [...String(s || '')].reduce((w, c) => w + cw(c), 0);
const NO_HEAD = /^[，。；：、）」』！？\s]/;
/** 按寬度折行：標點不放行首，左括號不留在行尾，英文單詞和接口路徑盡量不拆開；一個詞比一行還長時才拆。 */
export function wrapText(text, max) {
  const toks = (String(text || '').match(/[A-Za-z0-9_$./#:{}-]+|\s+|./gu) || []).flatMap(k => {
    if (textWidth(k) <= max) return [k];
    // 路徑和類名在 / . _ 後面斷開，還是太長就按字斷
    return k.split(/(?<=[/._#:-])/).flatMap(p => (textWidth(p) <= max ? [p] : [...p]));
  });
  const out = [];
  let cur = '';
  for (const k of toks) {
    if (cur && textWidth(cur + k) > max && !NO_HEAD.test(k)) {
      const open = /[（「『]$/.exec(cur)?.[0] || '';
      out.push(open ? cur.slice(0, -1) : cur);
      cur = open + k;
    } else cur += k;
  }
  if (cur.trim()) out.push(cur);
  return out.map(l => l.trim()).filter(Boolean);
}

/** 折行以後最後一行只剩一兩個字時，在行數不變的前提下收窄一點，讓各行長短接近。 */
function wrapEven(text, max) {
  const lines = wrapText(text, max);
  if (lines.length < 2 || textWidth(lines[lines.length - 1]) > max * 0.3) return lines;
  for (let k = 0.6; k < 1; k += 0.08) { const a = wrapText(text, max * k); if (a.length === lines.length) return a; }
  return lines;
}

// ------------------------------------------------------------------ 走法的名稱
/** 走法按鈕上的字：{ name, sub }。 */
export function wayLabel(way, t) {
  if (way.kind === 'scenario') {
    const last = way.segs[way.segs.length - 1]?.state;
    return { name: way.name, sub: last ? t('{n} 次請求 · 最後{state}', { n: way.segs.length, state: last }) : t('{n} 次請求', { n: way.segs.length }) };
  }
  if (way.kind === 'main') return { name: t('主路徑'), sub: t('{n} 步', { n: way.segs[0].items.length }) };
  if (way.kind === 'branch') return { name: `${way.id || way.key} ${way.name}`, sub: way.then === 'end' ? t('從第 {n} 步分出，走完結束', { n: way.from ?? '?' }) : way.then ? t('從第 {n} 步分出，回到第 {to} 步', { n: way.from ?? '?', to: way.then }) : t('從第 {n} 步分出', { n: way.from ?? '?' }) };
  return { name: t('全部路徑'), sub: way.branches ? t('{n} 步 · 分支 {b} 條', { n: way.steps, b: way.branches }) : t('{n} 步', { n: way.steps }) };
}
/** 發起方的名字；沒寫參與者時用「調用方」。 */
export const fromName = (via, t) => via?.from?.name || via?.from?.id || t('調用方');
/** 請求怎麼進來：http 接口只寫方法和路徑，其他寫「種類 名稱」。 */
export const viaText = via => {
  const through = via?.through || '';
  return via?.type === 'http' && /^[A-Z]+\s+\//i.test(through) ? through : [via?.type, through && through.replace(new RegExp(`^${via?.type}://`), '')].filter(Boolean).join(' ');
};
const BROKEN = ['missing', 'not_usecase', 'obsolete'];
/** 子用例的狀態，一兩個字；正常時是空字串。 */
export const childNote = (b, t) => (b?.state === 'changed' ? t('已變更') : b?.state === 'unpublished' ? t('草稿') : BROKEN.includes(b?.state) ? t('已失效') : '');

// ------------------------------------------------------------------ 畫圖
const PAD = 14;
/** 畫圖用的樣式：跟著 SVG 走，單獨存成檔案時顏色和字體不變。互動時的樣式（懸停、焦點）在 app.css。 */
export const DIAGRAM_CSS = `.ucd{font-family:system-ui,-apple-system,"PingFang TC","Microsoft JhengHei","Noto Sans CJK TC",sans-serif}
.ucd text{font-size:12.5px;fill:#24334a}.ucd .ln{font-weight:600;font-size:13px}.ucd .lk{font-size:11px;fill:#64758b}
.ucd .life{stroke:#d3dce8;stroke-dasharray:3 5}.ucd .band{fill:#f3f6fb}.ucd .bt{font-weight:600;font-size:13px}.ucd .bs{fill:#64758b;font-size:12px}
.ucd .call{stroke:#3d5a80;stroke-width:1.5;fill:none}.ucd .ret{stroke:#7f90a6;stroke-width:1.3;stroke-dasharray:5 4;fill:none}.ucd .asy{stroke:#6b46c1;stroke-width:1.5;stroke-dasharray:2 4;fill:none}.ucd .unk{stroke:#9aa8ba;stroke-width:1.4;stroke-dasharray:5 4;fill:none}
.ucd .hc{fill:#3d5a80}.ucd .hr{fill:none;stroke:#7f90a6;stroke-width:1.4}.ucd .ha{fill:none;stroke:#6b46c1;stroke-width:1.6}.ucd .hu{fill:none;stroke:#9aa8ba;stroke-width:1.5}
.ucd .al{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;fill:#3d5a80}.ucd .rl{font-size:12px;fill:#51637a}
.ucd .halo{paint-order:stroke;stroke:#fff;stroke-width:4px;stroke-linejoin:round}
.ucd .box rect{stroke-width:1.2}.ucd .box .no{font-size:11px;font-weight:700;fill:#fff}.ucd .mk{font-size:11px;fill:#966516}
.ucd .gapt{font-size:12px;fill:#64758b;paint-order:stroke;stroke:#fff;stroke-width:16px}.ucd .gapl{stroke:#b9c5d4;stroke-dasharray:5 5}
.ucd .alt{fill:#fcfcfe;stroke:#aab7c8;stroke-dasharray:6 4}.ucd .altbg{fill:transparent}.ucd .altt{font-weight:600}.ucd .alts{fill:#64758b}.ucd .altx{fill:#0b69c4;font-size:12px}
.ucd .fr{fill:#eef0ff;fill-opacity:.35;stroke:#8f93e0;stroke-width:1.2}.ucd .frh{fill:#eef0ff}.ucd .frt{fill:#4b4fb8;font-size:12px;font-weight:600}
.ucd .cd{font-size:11.5px;fill:#7d5410}
.ucd .miss{fill:#fff6f4;stroke:#d98b7f;stroke-dasharray:4 3}.ucd .misst{fill:#a13d2d}`;

/**
 * 一種走法 → SVG 的泳道頭和正文。
 * o：t 翻譯；width 可用寬度；ids 顯示編號；color(id) 系統的顏色；isOpen(incKey, depth) 子用例展開了沒有；altOpen(key) 全部路徑裡的分支點開了沒有；
 *    selected 選中的方框；pre DOM id 的前綴；live 是否帶互動用的屬性（單獨存檔時關掉）。
 * 返回 { W, headH, H, head, body, segs }：head、body 是 svg 元素裡面的內容；segs 是每次請求在圖上的位置 { y0, y1 }。
 */
export function sequenceDiagram(view, way, { t, width = 960, ids = false, color = colorer(), isOpen, altOpen, selected = null, pre = 'uc', live = true } = {}) {
  const { lanes } = lanesOf(way, view);
  const named = lanes.map(l => ({ ...l, name: l.name || t('調用方') }));
  // 發起方只有箭頭，泳道窄一點；系統的泳道放步驟，分掉剩下的寬度。常用的筆記本寬度下，三個發起方加三個系統不用橫向捲動
  const na = named.filter(l => l.actor).length;
  const ns = Math.max(1, named.length - na);
  const AW = Math.max(76, Math.min(190, (width - PAD * 2) * 0.5 / (na * 0.5 + ns)));
  const LW = Math.max(144, Math.min(360, (width - PAD * 2 - AW * na) / ns));
  // 泳道少的時候不把箭頭拉得很長：保持間距，整組放在中間
  const inner = PAD * 2 + AW * na + LW * ns;
  const W = Math.round(Math.max(inner, width));
  const X0 = PAD + (W - inner) / 2;
  const BW = Math.min(LW - 22, 270);
  const at = new Map(named.map((l, i) => [l.id, X0 + (i < na ? AW * (i + 0.5) : AW * na + LW * (i - na + 0.5))]));
  const X = id => at.get(id) ?? W / 2;
  const under = [];
  const P = [];
  // 展開的子用例的框；裡面的方框和分支框畫在它裡面，不蓋住它的邊
  const frames = [];
  let y = 0;

  // ---- 泳道頭
  const heads = named.map(l => ({ l, lines: wrapText(l.name, (l.actor ? AW : LW) - 30) }));
  const headH = 20 + Math.max(1, ...heads.map(h => h.lines.length)) * 17 + (ids ? 13 : 0);
  const head = heads.map(({ l, lines }) => {
    const [c, b] = l.actor ? ['#51637a', '#f1f4f8'] : color(l.id);
    const x = X(l.id);
    const hw = Math.min((l.actor ? AW : LW) - 12, Math.max(80, ...lines.map(k => textWidth(k) + 34))) / 2;
    const withId = ids && !l.actor;
    const top = headH / 2 - (lines.length * 17 + (withId ? 13 : 0)) / 2;
    return `<rect x="${x - hw}" y="5" width="${hw * 2}" height="${headH - 10}" rx="${l.actor ? 16 : 6}" fill="${b}" stroke="${c}" stroke-opacity=".45"/>${lines.map((k, i) => `<text class="ln" x="${x}" y="${top + 13 + i * 17}" text-anchor="middle" style="fill:${c}">${esc(k)}</text>`).join('')}${withId ? `<text class="lk" x="${x}" y="${top + 12 + lines.length * 17}" text-anchor="middle">${esc(l.id)}</text>` : ''}`;
  }).join('');

  // ---- 部件
  const TIP = { call: 'hc', ret: 'hr', asy: 'ha', unk: 'hu' };
  const arrow = (a, b, label, cls, lab = 'al') => {
    if (Math.abs(a - b) < 1) {
      // 自己發起、自己處理：畫一個折返的箭頭
      const x = a + 5;
      const lines = wrapText(label, BW / 2 + 30);
      P.push(`<path class="${cls}" d="M${x},${y - 8} h26 v14 h-18"/><path class="${TIP[cls]}" d="M${x + 1},${y + 6} l9,-4.5 v9 z"/>${lines.map((k, i) => `<text class="${lab} halo" x="${x + 34}" y="${y + 3 + i * 14}">${esc(k)}</text>`).join('')}`);
      y += 8 + Math.max(0, lines.length - 1) * 14;
      return;
    }
    const dir = b > a ? 1 : -1;
    const x1 = a + dir * 5;
    const x2 = b - dir * 5;
    // 名稱比箭頭稍長時靠右對齊、往左伸出一點，不從詞中間斷開
    const len = Math.abs(x2 - x1);
    const lean = label && textWidth(label) > Math.max(120, len - 22) && textWidth(label) <= Math.min(len + 50, Math.max(x1, x2) - 12);
    const lines = !label ? [] : lean ? [label] : wrapText(label, Math.max(120, len - 22));
    y += Math.max(0, lines.length - 1) * 14;
    const tip = cls === 'call' ? `<path class="hc" d="M${x2},${y} l${-dir * 9},-4.5 v9 z"/>` : `<path class="${TIP[cls]}" d="M${x2 - dir * 8},${y - 5} L${x2},${y} L${x2 - dir * 8},${y + 5}"/>`;
    P.push(`<line class="${cls}" x1="${x1}" y1="${y}" x2="${x2 - dir * (cls === 'call' ? 7 : 1)}" y2="${y}"/>${tip}${lines.map((k, i) => `<text class="${lab} halo" x="${lean ? Math.max(x1, x2) - 6 : (x1 + x2) / 2}" y="${y - 6 - (lines.length - 1 - i) * 14}" text-anchor="${lean ? 'end' : 'middle'}">${esc(k)}</text>`).join('')}`);
  };
  // 激活條：同一個系統在一次請求裡可以重入，按先進後出收
  const start = (on, id) => { if (!on.has(id)) on.set(id, []); on.get(id).push(y - 4); };
  const stop = (on, id, y2) => {
    const y1 = on.get(id)?.pop();
    if (y1 === undefined) return;
    const [c, b] = color(id);
    const x = X(id) - 5 + on.get(id).length * 3;
    under.push(`<rect x="${x}" y="${y1}" width="10" height="${Math.max(8, y2 - y1)}" fill="${b}" stroke="${c}" stroke-opacity=".55"/>`);
  };
  const hit = (cls, attrs, label, inner) => (live ? `<g class="${cls}" ${attrs} tabindex="0" role="button" aria-label="${esc(label)}">${inner}</g>` : `<g class="${cls}">${inner}</g>`);
  const markText = s => (s.mark === 'guess' ? t('推測，沒有代碼依據') : t('未追蹤'));
  const numW = e => 14 + e.key.length * 7;
  const condText = e => (e.cond ? t('情況：{v}', { v: e.cond }) : '');
  // 一個方框：x、寬度、顏色由調用方定；cond 是走進這條分支的條件，寫在最上面；sub 是下面的小字
  const card = (e, uid, { x, w, c, b, dashed, sub = [], right = '' }) => {
    const nw = numW(e);
    const max = w - nw - 30;
    const rows = [
      ...wrapText(condText(e), max).map(k => ['cd', k, 15]),
      ...wrapEven(e.s.text || '—', max).map(k => ['', k, 17]),
      ...sub.flatMap(k => wrapText(k, max)).map(k => ['lk', k, 15]),
      ...(e.s.mark ? [['mk', markText(e.s), 15]] : [])
    ];
    const h = 11 + rows.reduce((n, k) => n + k[2], 0);
    const tx = x + nw + 14;
    let ty = y + 1;
    const text = rows.map(([cls, k, rh]) => { ty += rh; return `<text${cls ? ` class="${cls}"` : ''} x="${tx}" y="${ty}">${esc(k)}</text>`; }).join('');
    P.push(hit(`box${selected === uid ? ' on' : ''}`, `data-pop="${esc(uid)}" data-uid="${esc(uid)}" data-key="${esc(e.key)}" data-x="${Math.round(x)}" data-y="${Math.round(y)}" data-w="${Math.round(w)}" data-h="${Math.round(h)}"`, [e.key, condText(e), e.s.text].filter(Boolean).join(' '),
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${b}" stroke="${c}"${dashed ? ' stroke-dasharray="5 3"' : ''} stroke-opacity=".7"/><rect x="${x + 6}" y="${y + 5}" width="${nw}" height="18" rx="5" fill="${c}" style="stroke:none"/><text class="no" x="${x + 6 + nw / 2}" y="${y + 18}" text-anchor="middle">${esc(e.key)}</text>${text}`) + right);
    y += h;
  };
  // 字比泳道寬時，方框往兩邊的空處伸，少折幾行；不碰到鄰居的線，也不伸出子用例的框，看得出是誰在做
  const roomy = (e, ids, x, w) => {
    const xs = ids.map(id => named.findIndex(l => l.id === id)).filter(i => i >= 0).sort((a, b) => a - b);
    const f = frames[frames.length - 1];
    const want = Math.min(BW + 170, Math.ceil(Math.max(textWidth(e.s.text) * 1.03, textWidth(condText(e)))) + numW(e) + 32);
    if (!xs.length || want <= w) return { x, w };
    const prev = named[xs[0] - 1];
    const next = named[xs[xs.length - 1] + 1];
    const lo = Math.min(x, Math.max(prev ? X(prev.id) + 12 : PAD, f ? f.x + 6 : PAD));
    const hi = Math.max(x + w, Math.min(next ? X(next.id) - 12 : W - PAD, f ? f.x + f.w - 6 : W - PAD));
    const x1 = Math.max(lo, Math.min(x - (want - w) / 2, hi - want));
    return { x: x1, w: Math.min(hi, x1 + want) - x1 };
  };
  const box = (e, uid) => { const [c, b] = color(e.on); card(e, uid, { ...roomy(e, [e.on], X(e.on) - BW / 2, BW), c, b, dashed: !!e.s.mark || e.branch }); y += 7; };
  const span = (e, list) => {
    const xs = [...new Set([e.on, ...list])].filter(id => at.has(id)).map(X);
    const inset = Math.min(e.depth || 0, 4) * 4;
    const x1 = Math.min(...(xs.length ? xs : [W / 2])) - BW / 2 - 6 + inset;
    const x2 = Math.max(...(xs.length ? xs : [W / 2])) + BW / 2 + 6 - inset;
    return { x: x1, w: x2 - x1 };
  };
  const toggle = (e, uid, x, ty, open) => (live && e.can ? `<g class="tg" data-uc-inc-toggle="${esc(e.incKey)}"${open ? ` data-uid="${esc(uid)}"` : ''} data-depth="${(e.depth || 0) + 1}" tabindex="0" role="button" aria-expanded="${open}" aria-label="${esc(`${open ? t('收起') : t('展開')} ${e.key} ${e.s.text}`)}"><rect class="altbg" x="${x - 58}" y="${ty - 15}" width="58" height="22" rx="4"/><text class="altx" x="${x - 6}" y="${ty}" text-anchor="end">${esc(open ? t('收起 ▴') : t('展開 ▾'))}</text></g>` : '');
  const childText = u => [t('子用例'), u?.title || u?.id, childNote(u, t)].filter(Boolean).join(' · ') + (u?.steps ? `（${t('{n} 步', { n: u.steps })}）` : '');
  const sysIds = u => (u?.systems || []).map(x => (typeof x === 'object' ? x.id : x));
  const ref = (e, uid) => {
    const { x, w } = roomy(e, e.lanes, span(e, e.lanes).x, span(e, e.lanes).w);
    const y0 = y;
    card(e, uid, { x, w, c: '#4b4fb8', b: '#f7f7ff', dashed: !!e.s.mark || e.branch, sub: [childText(e.s.usecase)] });
    // 寬度夠時放在右上角；窄的時候放在下一行，不壓住字
    const wide = w > 330;
    if (live && e.can) { if (!wide) y += 18; P.push(toggle(e, uid, x + w - 4, wide ? y - 8 : y - 5, false)); }
    if (y < y0 + 28) y = y0 + 28;
    y += 7;
  };

  // ---- 事件
  const draw = (events, on, uid) => {
    for (const e of events) {
      if (e.t === 'enter') { arrow(X(e.from), X(e.to), viaText(seg.via) || e.label || t('發起'), e.sync ? 'call' : 'asy'); start(on, e.to); y += 9; }
      else if (e.t === 'call') {
        if (e.hidden) { start(on, e.to); continue; }
        y += 21;
        arrow(X(e.from), X(e.to), e.label.replace(/^http (?=[A-Z]+ \/)/, '') || (e.known ? '' : t('沒寫經什麼')), e.known ? (e.sync ? 'call' : 'asy') : 'unk', e.known ? 'al' : 'lk');
        start(on, e.to);
        y += 8;
      } else if (e.t === 'ret') {
        if (e.silent) { stop(on, e.from, y + 2); y += 4; continue; }
        y += 8;
        arrow(X(e.from), X(e.to), '', 'ret');
        stop(on, e.from, y + 4);
        y += 9;
      } else if (e.t === 'box') box(e, `${uid}:${e.uid}`);
      else if (e.t === 'ref') ref(e, `${uid}:${e.uid}`);
      else if (e.t === 'open') {
        y += 2;
        const { x, w } = span(e, sysIds(e.s.usecase));
        const lines = wrapText(`${e.key} ${childText(e.s.usecase)}`, w - 90);
        const hh = 8 + lines.length * 17;
        frames.push({ x, w, y0: y, at: under.length });
        under.push('');
        P.push(`<rect class="frh" x="${x + 1}" y="${y + 1}" width="${w - 2}" height="${hh}" rx="5"/>${lines.map((k, i) => `<text class="frt" x="${x + 10}" y="${y + 17 + i * 17}">${esc(k)}</text>`).join('')}${toggle(e, `${uid}:${e.uid}`, x + w - 4, y + 17, true)}`);
        y += hh + 7;
      } else if (e.t === 'close') {
        const f = frames.pop();
        if (!f) continue;
        y += 2;
        under[f.at] = `<rect class="fr" x="${f.x}" y="${f.y0}" width="${f.w}" height="${y - f.y0}" rx="6"/>`;
        y += 8;
      } else if (e.t === 'missing') {
        const x = e.on ? X(e.on) : W / 2;
        const lines = wrapText(t('步驟 {key} 不存在：場景要改', { key: e.key }), BW - 24);
        const h = 12 + lines.length * 17;
        P.push(`<rect class="miss" x="${x - BW / 2}" y="${y}" width="${BW}" height="${h}" rx="6"/>${lines.map((k, i) => `<text class="misst" x="${x}" y="${y + 20 + i * 17}" text-anchor="middle">${esc(k)}</text>`).join('')}`);
        y += h + 10;
      } else if (e.t === 'alts') alts(e, on, uid);
      else if (e.t === 'end') end(e, on);
    }
  };
  // 從同一步分出的分支：互斥，只走其中一條，放在一個虛線框裡，點開才看步驟
  const alts = (e, on, uid) => {
    y += 12;
    const y0 = y;
    const slot = under.length;
    under.push('');
    const outer = frames[frames.length - 1];
    const x0 = outer ? outer.x + 5 : PAD;
    const w0 = outer ? outer.w - 10 : W - PAD * 2;
    const title = e.after === null ? t('這些分支寫的起點不存在') : e.list.length > 1 ? t('第 {n} 步之後按情況走其中一條', { n: e.after }) : t('第 {n} 步可能改走這條', { n: e.after });
    for (const k of wrapText(title, w0 - 24)) { P.push(`<text class="lk" x="${x0 + 12}" y="${y + 17}">${esc(k)}</text>`); y += 15; }
    y += 10;
    for (const { key, b, open, events } of e.list) {
      const name = `${key} ${b.name || ''}`.trim();
      const first = b.steps[0];
      const mark = first?.mark ? `（${first.mark === 'guess' ? t('推測') : t('未追蹤')}）` : '';
      const back = b.then === 'end' ? t('走完結束') : b.then ? t('走完回到第 {n} 步', { n: b.then }) : '';
      const desc = open ? back : [`${b.steps.map(s => s.text).join(' → ')}${mark}`, back].filter(Boolean).join(' · ');
      const room = w0 - 110;
      const one = textWidth(name) * 1.06 + textWidth(desc) + 24 <= room;
      const nl = one ? [name] : wrapText(name, room);
      const dl = one ? [] : wrapText(desc, room);
      const h = 11 + (nl.length + dl.length) * 17;
      P.push(hit('altr', `data-alt="${esc(key)}" aria-expanded="${open}"`, name, `<rect class="altbg" x="${x0 + 4}" y="${y}" width="${w0 - 8}" height="${h}" rx="5"/>${nl.map((k, i) => `<text class="altt" x="${x0 + 14}" y="${y + 19 + i * 17}">${esc(k)}</text>`).join('')}${one ? `<text class="alts" x="${x0 + 30 + textWidth(name) * 1.06}" y="${y + 19}">${esc(desc)}</text>` : dl.map((k, i) => `<text class="alts" x="${x0 + 14}" y="${y + 19 + (nl.length + i) * 17}">${esc(k)}</text>`).join('')}${live ? `<text class="altx" x="${x0 + w0 - 14}" y="${y + 19}" text-anchor="end">${esc(open ? t('收起 ▴') : t('展開 ▾'))}</text>` : ''}`));
      y += h + 2;
      if (open) { y += 6; draw(events, new Map([...on].map(([k, v]) => [k, v.map(() => y)])), uid); }
    }
    y += 4;
    under[slot] = `<rect class="alt" x="${x0}" y="${y0}" width="${w0}" height="${y - y0}" rx="6"/>`;
    y += 10;
  };
  const end = (e, on) => {
    if (!e.from) return;
    if (way.kind === 'all') { stop(on, e.from, y + 6); y += 16; return; }
    const x = X(e.from);
    if (e.open) {
      y += 18;
      stop(on, e.from, y - 6);
      const lines = wrapText(t('走完這條分支後是結束，還是回到主路徑：作者沒寫'), Math.max(BW, 240));
      for (const k of lines) { P.push(`<text class="rl halo" x="${x}" y="${y + 12}" text-anchor="middle">${esc(k)}</text>`); y += 16; }
      y += 12;
      return;
    }
    y += 21;
    const result = e.result || (e.then === 'end' ? t('走完這條分支，到此結束') : '');
    if (e.sync && Math.abs(x - X(e.to)) > 1) {
      arrow(x, X(e.to), result ? (way.kind === 'scenario' ? t('返回：{v}', { v: result }) : e.result ? t('結果：{v}', { v: result }) : result) : t('返回'), 'ret', 'rl');
      stop(on, e.from, y + 4);
    } else {
      y -= 8;
      stop(on, e.from, y);
      P.push(`<line x1="${x - 13}" y1="${y}" x2="${x + 13}" y2="${y}" stroke="#51637a" stroke-width="2.5"/>`);
      const v = result ? t('本次處理結束：{v}', { v: result }) : t('本次處理結束');
      // 右邊放得下就和橫線並排，放不下再折到下面
      if (x + 22 + textWidth(v) <= W - PAD) P.push(`<text class="rl halo" x="${x + 20}" y="${y + 4}">${esc(v)}</text>`);
      else for (const k of wrapText(v, Math.max(BW, 240))) { y += 16; P.push(`<text class="rl halo" x="${x}" y="${y + 2}" text-anchor="middle">${esc(k)}</text>`); }
    }
    y += 10;
    if (e.state) {
      const lines = wrapText(e.done ? t('業務已完結 · {v}', { v: e.state }) : t('請求結束，業務還沒完結 · {v}', { v: e.state }), W - PAD * 2 - 24);
      const tw = Math.max(...lines.map(k => textWidth(k) * 1.04)) + 24;
      const h = 7 + lines.length * 17;
      P.push(`<rect x="${PAD}" y="${y}" width="${tw}" height="${h}" rx="6" fill="${e.done ? '#24334a' : '#fffaf0'}" stroke="${e.done ? '#24334a' : '#e3c98e'}"/>${lines.map((k, i) => `<text x="${PAD + tw / 2}" y="${y + 16.5 + i * 17}" text-anchor="middle" style="fill:${e.done ? '#fff' : '#7d5410'};font-weight:600">${esc(k)}</text>`).join('')}`);
      chip = { x: PAD + tw, y, h };
      y += h;
    }
    y += 8;
  };

  // ---- 一段一段畫：兩次請求之間是等待，沒有激活條
  let seg = null;
  // 上一次請求結束時的狀態；等待的時間寫在它右邊，同一行看完「停在哪裡、多久以後有下一次」
  let chip = null;
  const segs = [];
  way.segs.forEach((g, i) => {
    seg = g;
    if (way.kind === 'scenario') {
      if (g.time) {
        const text = i ? t('{time} · 中間沒有請求在執行', { time: g.time }) : g.time;
        const beside = chip && W - PAD - chip.x >= textWidth(text) + 60;
        const x1 = beside ? chip.x + 10 : PAD;
        const lines = beside ? [text] : wrapText(text, W - 80);
        const h = beside ? chip.h : 8 + lines.length * 16;
        const y1 = beside ? chip.y : y;
        P.push(`<line class="gapl" x1="${x1}" y1="${y1 + h / 2}" x2="${W - PAD}" y2="${y1 + h / 2}"/>${lines.map((k, j) => `<text class="gapt" x="${(x1 + W - PAD) / 2}" y="${y1 + h / 2 + 4 + (j - (lines.length - 1) / 2) * 16}" text-anchor="middle">${esc(k)}</text>`).join('')}`);
        if (!beside) y += h;
      } else if (i) y += 4;
      chip = null;
      segs.push({ y0: y, y1: y });
      const who = t('{who}發起', { who: fromName(g.via, t) });
      const lines = wrapText(t('第 {n} 次請求 · {name}', { n: i + 1, name: g.name }), W - PAD * 2 - textWidth(who) - 30);
      const note = g.note ? wrapText(g.note, W - PAD * 2) : [];
      const h = 10 + lines.length * 17 + note.length * 16;
      P.push(`<g${live ? ` id="${esc(pre)}-sq-${i}"` : ''}><rect class="band" x="0" y="${y}" width="${W}" height="${h}"/>${lines.map((k, j) => `<text class="bt" x="${PAD}" y="${y + 18 + j * 17}">${esc(k)}</text>`).join('')}<text class="bs" x="${W - PAD}" y="${y + 18}" text-anchor="end">${esc(who)}</text>${note.map((k, j) => `<text class="bs" x="${PAD}" y="${y + 18 + lines.length * 17 + j * 16}">${esc(k)}</text>`).join('')}</g>`);
      y += h;
    } else segs.push({ y0: y, y1: y });
    y += 25;
    draw(eventsOf(view, way, i, { isOpen, altOpen }), new Map(), `${way.key}:${i}`);
    segs[i].y1 = y;
  });
  const H = Math.ceil(y + 4);
  const life = named.map(l => `<line class="life" x1="${X(l.id)}" y1="0" x2="${X(l.id)}" y2="${H}"/>`).join('');
  return { W, headH, H, head, body: `${life}${under.join('')}${P.join('')}`, segs };
}

/** 圖裡出現了哪幾種線：圖例只列用到的。 */
export function linesUsed(view, way, opts) {
  const used = new Set();
  const scan = events => {
    for (const e of events) {
      if (e.t === 'enter') used.add(e.sync ? 'call' : 'asy');
      if (e.t === 'call' && !e.hidden) used.add(e.known ? (e.sync ? 'call' : 'asy') : 'unk');
      if (e.t === 'ret' && !e.silent) used.add('ret');
      if (e.t === 'end' && e.from && e.sync && !e.open && e.from !== e.to && way.kind !== 'all') used.add('ret');
      if (e.t === 'ref' || e.t === 'open') used.add('sub');
      if (e.t === 'alts') for (const x of e.list) scan(x.events);
    }
  };
  way.segs.forEach((_, i) => scan(eventsOf(view, way, i, opts)));
  return used;
}

/** 單獨一張 SVG（導出、GET /usecases/{id}/sequence?format=svg）：標題、泳道頭、正文和樣式都在裡面，子用例和分支按 o 展開。 */
export function sequenceFile(view, way, { t, title = '', width = 960, ids = false, isOpen = () => true, altOpen = () => true, color } = {}) {
  const d = sequenceDiagram(view, way, { t, width, ids, isOpen, altOpen, color, live: false });
  const name = wayLabel(way, t).name;
  const lines = wrapText([title, name].filter(Boolean).join(' · '), d.W - PAD * 2);
  const top = 16 + lines.length * 20;
  const H = top + d.headH + d.H + 8;
  return `<svg xmlns="http://www.w3.org/2000/svg" class="ucd" width="${d.W}" height="${H}" viewBox="0 0 ${d.W} ${H}" role="img" aria-label="${esc(`${title} ${name}`.trim())}"><style>${DIAGRAM_CSS.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</style><rect width="${d.W}" height="${H}" fill="#fff"/>${lines.map((k, i) => `<text x="${PAD}" y="${24 + i * 20}" style="font-size:15px;font-weight:600">${esc(k)}</text>`).join('')}<g transform="translate(0,${top})">${d.head}</g><g transform="translate(0,${top + d.headH})">${d.body}</g></svg>`;
}

/** Mermaid 的短語（usecase-model.js 的 mermaidOf）。 */
export const mermaidWords = t => ({
  actor: t('調用方'), enter: t('發起'), unknown: t('沒寫經什麼'), back: t('返回'), sub: t('子用例'), open: t('走完這條分支後是結束，還是回到主路徑：作者沒寫'),
  finished: t('本次處理結束：{v}', { v: '' }).trim(), done: t('業務已完結'), waiting: t('請求結束，業務還沒完結'),
  mark: m => (m === 'guess' ? t('推測') : t('未追蹤')), missing: key => t('步驟 {key} 不存在：場景要改', { key }), gap: time => time, ends: t('走完這條分支，到此結束'), then: b => (b === 'end' ? t('走完結束') : b ? t('走完回到第 {n} 步', { n: b }) : ''), request: (n, name) => t('第 {n} 次請求 · {name}', { n, name })
});
export { isSync, SYNC_TYPES };
