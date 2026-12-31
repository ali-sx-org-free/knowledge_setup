// 「看原值」的提示框：滑鼠停留、鍵盤聚焦、手指輕觸都看得到。CSV 表格和交互圖表共用。
// 滑鼠可以移進提示框裡捲動長內容、選取和複製；Esc 收起。整頁只有一個提示框，放在頁面最上層（在對話框裡就放進對話框）。
import { copy } from './core.js';
import { t } from './i18n.js';

const OPEN_DELAY = 180; // 滑鼠掃過表格時不要一路閃
const CLOSE_DELAY = 220; // 夠時間把滑鼠移進提示框
let box = null;
let target = null;
let raw = null;
let timer = null;

function ensureBox() {
  if (box) return box;
  box = document.createElement('div');
  box.className = 'value-tip';
  box.id = 'value-tip';
  box.setAttribute('role', 'tooltip');
  box.hidden = true;
  box.addEventListener('pointerenter', () => clearTimeout(timer));
  box.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') later(null, CLOSE_DELAY); });
  box.addEventListener('click', e => { if (e.target.closest('[data-tip-copy]') && raw !== null) copy(raw); });
  document.addEventListener('pointerdown', e => { if (target && !box.contains(e.target) && !target.contains(e.target)) hideTip(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && target) hideTip(); });
  // 捲動時跟著走；目標捲出畫面（或被重畫換掉）就收起
  document.addEventListener('scroll', e => { if (target && !box.contains(e.target)) place(); }, true);
  window.addEventListener('resize', () => { if (target) place(); });
  window.addEventListener('hashchange', hideTip);
  return box;
}

export function hideTip() {
  clearTimeout(timer);
  if (!target) return;
  target.removeAttribute('aria-describedby');
  target = null;
  box.hidden = true;
}

function place() {
  const r = target.getBoundingClientRect();
  const c = target.closest('.table-scroll, .kbc-scroll')?.getBoundingClientRect();
  const gone = !target.isConnected || r.bottom < 0 || r.top > innerHeight || (c && (r.bottom <= c.top || r.top >= c.bottom || r.right <= c.left || r.left >= c.right));
  if (gone) { hideTip(); return; }
  const left = Math.max(8, Math.min(innerWidth - box.offsetWidth - 8, Math.max(r.left, c?.left ?? 0)));
  const below = r.bottom + 4 + box.offsetHeight <= innerHeight - 8 || r.top < box.offsetHeight + 12;
  box.style.left = `${left}px`;
  box.style.top = `${below ? r.bottom + 4 : r.top - 4 - box.offsetHeight}px`;
}

function show(el, content) {
  clearTimeout(timer);
  const tip = content(el);
  if (!tip) { hideTip(); return; }
  if (target && target !== el) target.removeAttribute('aria-describedby');
  ensureBox();
  const home = el.closest('dialog') || document.body;
  if (box.parentElement !== home) home.append(box);
  target = el;
  raw = tip.raw ?? null;
  box.innerHTML = tip.html + (raw === null ? '' : `<button type="button" class="text-btn" data-tip-copy tabindex="-1">${t('複製原值')}</button>`);
  box.scrollTop = 0;
  box.hidden = false;
  el.setAttribute('aria-describedby', box.id);
  place();
}
function later(fn, ms) {
  clearTimeout(timer);
  timer = setTimeout(fn || hideTip, ms);
}

/**
 * root 裡符合 selector 的元素都能看原值（事件掛在 root 上，裡面重畫不用重掛）。
 * content(el) 返回 { html, raw }：raw 是「複製原值」的內容，沒有就不給按鈕；返回 null 不顯示。
 */
export function bindTips(root, selector, content) {
  const hit = e => { const el = e.target.closest?.(selector); return el && root.contains(el) ? el : null; };
  root.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch') return;
    const el = hit(e);
    if (el === target) { clearTimeout(timer); return; }
    if (el) later(() => { if (el.isConnected) show(el, content); }, target ? 60 : OPEN_DELAY);
    else if (target) later(null, CLOSE_DELAY);
  });
  root.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') later(null, CLOSE_DELAY); });
  root.addEventListener('focusin', e => { const el = hit(e); if (el && el === e.target && el.matches(':focus-visible')) show(el, content); });
  root.addEventListener('focusout', () => { if (target && root.contains(target)) hideTip(); });
  root.addEventListener('click', e => {
    if (e.pointerType !== 'touch') return;
    const el = hit(e);
    if (el && !e.target.closest('button, a, select, summary')) show(el, content);
  });
}

/** 表格裡的方向鍵：同一行左右，同一列上下。 */
export function tableMove(selector) {
  return (el, key) => {
    const tr = el.parentElement;
    const row = [...tr.children].filter(x => x.matches(selector));
    const i = row.indexOf(el);
    const side = up => { let r = tr; do r = up ? r.previousElementSibling : r.nextElementSibling; while (r && !r.children[el.cellIndex]?.matches(selector)); return r?.children[el.cellIndex]; };
    return { ArrowLeft: () => row[i - 1], ArrowRight: () => row[i + 1], Home: () => row[0], End: () => row[row.length - 1], ArrowUp: () => side(true), ArrowDown: () => side(false) }[key]?.();
  };
}
const KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);

/** 一組儲存格（或數字）只佔一個 Tab 停靠點，用方向鍵移動。move(el, key) 返回要移到的元素。 */
export function bindRoving(root, selector, move) {
  const focus = el => {
    for (const x of root.querySelectorAll(`${selector}[tabindex="0"]`)) if (x !== el) x.tabIndex = -1;
    el.tabIndex = 0;
    el.focus();
  };
  root.addEventListener('keydown', e => {
    if (!KEYS.has(e.key) || !e.target.matches(selector) || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation(); // 頁面自己的上下鍵（文檔庫換一篇）不要跟著動
    const to = move(e.target, e.key);
    if (to) focus(to);
  });
  // 滑鼠點過的儲存格成為鍵盤的起點，Ctrl+C 複製的就是它；拖選文字時不搶焦點
  root.addEventListener('click', e => {
    const el = e.target.closest?.(selector);
    if (el && root.contains(el) && !e.target.closest('button, a') && getSelection().isCollapsed) focus(el);
  });
}
