// 取值授權（docs/api/fetch-grants.md）：給一把「智能體 + 消費者」金鑰逐個增加或收回取值 Action 的調用權。
// 只送出有變的項目；能不能授權、為什麼不能，都由伺服器判斷，這裡只顯示。
import { $, esc, modal, get, patch, pill, tag, table, fmtTime } from './core.js';
import { t, tk } from './i18n.js';

const STATUS = {
  available: [tk('可授權'), 'blue'],
  granted: [tk('已單獨授權'), 'green'],
  review: [tk('要重新確認'), 'amber'],
  role: [tk('角色已有'), ''],
  blocked: [tk('不可授權'), '']
};
const ORDER = ['review', 'granted', 'available', 'role', 'blocked'];
const partial = x => x.status === 'granted' && (x.objects || []).some(o => !o.granted);
/** 現在能用這把金鑰調用的：角色原本就有的，加上單獨授權而且沒有暫停的。 */
export const usable = items => items.filter(x => x.status === 'role' || x.status === 'granted');
export const canHoldGrants = k => k.kind === 'agent' && k.role === 'consumer';

/** 金鑰列表裡的一格：單獨授權了幾個、有沒有要處理的。 */
export function grantCountHtml(k) {
  const c = k.fetchGrantCounts;
  if (!c?.total) return '';
  return [
    pill(t('取值授權 {n}', { n: c.total }), 'green'),
    c.review ? pill(t('{n} 個要重新確認', { n: c.review }), 'amber') : '',
    c.paused ? pill(t('{n} 個已暫停', { n: c.paused }), 'amber') : ''
  ].filter(Boolean).join(' ');
}

function detailHtml(x) {
  const names = list => list.map(f => `<span class="mono">${esc(f.name)}</span>${f.label && f.label !== f.name ? ` ${esc(f.label)}` : ''}${f.private ? `<span class="muted">${esc(t('（不交給語言模型）'))}</span>` : ''}`).join(t('、'));
  const q = x.query;
  const rows = [
    [t('管道'), `${esc(x.pipeline?.name || '—')} <span class="mono muted">${esc(x.pipeline?.id || '')}</span>`],
    q && [t('查詢'), q.sceneId ? `<span class="mono">${esc(q.sceneId)}</span> v${esc(q.revision)}${q.sql ? `<pre class="mono-block">${esc(q.sql)}</pre>` : ''}` : `<span class="mono">${esc(`${q.method} ${q.path}`)}</span>`],
    [t('參數'), x.inputs.length ? names(x.inputs) : esc(t('不用參數'))],
    [t('返回的欄位'), x.fields.length ? names(x.fields) : '—'],
    x.objects && [t('客體'), x.objects.length ? x.objects.map(o => `${esc(o.id)} ${esc(o.name)} <span class="mono muted">${esc(o.locator || '')}</span>${x.held && !o.granted ? ` ${pill(t('不在授權內'), 'amber')}` : ''}`).join('<br>') : '—'],
    x.review && [t('只讀確認'), esc(`${x.review.by || '—'} · ${fmtTime(x.review.at)}`)],
    x.grant && [t('授權'), esc(`${x.grant.by?.name || x.grant.by?.id || '—'} · ${fmtTime(x.grant.at)}`)],
    x.description && [t('說明'), esc(x.description)]
  ].filter(Boolean);
  return `<dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
}

/**
 * 可搜尋、可多選的清單。記住的是「要改什麼」，重新載入清單後選擇還在。
 * 返回 { load(items), change(), resetConfirm() }；change() 沒有變更時返回 null，要授予又沒勾核對時拋錯。
 */
export function grantPicker(root, items = []) {
  const picked = { add: new Set(), redo: new Set(), drop: new Set() };
  let filter = 'all';
  let query = '';
  root.innerHTML = `<div class="fg-tools"><input type="search" name="fg-search" placeholder="${esc(t('按名稱或 ID 搜索'))}" aria-label="${esc(t('按名稱或 ID 搜索'))}" autocomplete="off"><div class="act-filters" data-part="filters"></div></div><div class="fg-list" data-part="list"></div><div data-part="summary"></div>`;
  const part = n => root.querySelector(`[data-part="${n}"]`);
  const matches = x => (filter === 'all' || x.status === filter || (filter === 'review' && partial(x))) && (!query || `${x.id} ${x.name}`.toLowerCase().includes(query));
  const shown = () => items.filter(matches).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.id.localeCompare(b.id));
  const needsRedo = x => x.status === 'review' || partial(x);

  function row(x) {
    const on = picked.add.has(x.id) || (x.held && !picked.drop.has(x.id));
    const can = x.held || x.status === 'available';
    const why = x.status === 'role' ? t('消費者本來就能調用')
      : x.status === 'blocked' ? (x.held ? t('授權已暫停：{reason}', { reason: x.reason }) : x.reason)
        : x.status === 'review' ? t('授權之後查詢、欄位、管道或客體變了，現在不能調用')
          : partial(x) ? t('有客體是授權之後才掛上或改過的，這把金鑰不能查它們') : '';
    const redo = needsRedo(x) && on ? `<label class="check fg-redo"><input type="checkbox" data-redo="${esc(x.id)}" ${picked.redo.has(x.id) ? 'checked' : ''}> ${esc(t('按目前的內容重新授權'))}</label>` : '';
    return `<div class="fg-row" data-id="${esc(x.id)}" data-status="${esc(x.status)}"><input type="checkbox" data-pick="${esc(x.id)}" aria-label="${esc(t('授權 {id} {name}', { id: x.id, name: x.name }))}" ${on ? 'checked' : ''} ${can ? '' : 'disabled'}><div class="fg-main"><div><strong>${esc(x.name)}</strong> ${tag(x.id)} ${pill(t(STATUS[x.status][0]), STATUS[x.status][1])}</div>${why ? `<p class="fg-why">${esc(why)}</p>` : ''}${redo}${x.reasonCode === 'not_found' ? '' : `<details><summary>${esc(t('看查詢和返回的欄位'))}</summary>${detailHtml(x)}</details>`}</div></div>`;
  }

  function drawList() {
    const count = s => (s === 'all' ? items.length : items.filter(x => x.status === s || (s === 'review' && partial(x))).length);
    part('filters').innerHTML = [['all', t('全部')], ...['available', 'granted', 'review', 'role', 'blocked'].map(s => [s, t(STATUS[s][0])])].filter(([s]) => s === 'all' || count(s)).map(([s, label]) => `<button type="button" class="filter-chip ${filter === s ? 'active' : ''}" data-filter="${s}" aria-pressed="${filter === s}">${esc(label)} <b>${count(s)}</b></button>`).join('');
    const rows = shown();
    const open = new Set([...root.querySelectorAll('.fg-row details[open]')].map(d => d.closest('.fg-row').dataset.id));
    const more = rows.filter(x => x.status === 'available' && !picked.add.has(x.id)).length;
    part('list').innerHTML = `${more > 1 ? `<button type="button" class="text-btn" data-all>${esc(t('勾選列出的 {n} 個可授權項目', { n: more }))}</button>` : ''}${rows.map(row).join('') || `<p class="muted fg-empty">${esc(t('沒有相符項目'))}</p>`}`;
    for (const id of open) root.querySelector(`.fg-row[data-id="${CSS.escape(id)}"] details`)?.setAttribute('open', '');
  }

  function drawSummary() {
    const of = set => items.filter(x => set.has(x.id));
    const grants = [...of(picked.add), ...of(picked.redo)];
    const lines = [[t('增加'), 'add', 'green'], [t('重新授權'), 'redo', 'amber'], [t('收回'), 'drop', 'red']].filter(([, k]) => picked[k].size).map(([label, k, color]) => `<li>${pill(label, color)} ${of(picked[k]).map(x => `${esc(x.name)} <span class="mono muted">${esc(x.id)}</span>`).join(t('、'))}</li>`);
    const notes = new Map();
    for (const x of grants) for (const n of x.attention || []) notes.set(n, [...(notes.get(n) || []), x.id]);
    const checked = !!root.querySelector('[data-confirm]')?.checked;
    part('summary').innerHTML = lines.length ? `<div class="fg-summary"><h4 class="dialog-h">${esc(t('這次的變更'))}</h4><ul>${lines.join('')}</ul>${[...notes].map(([n, ids]) => `<p class="notice warn">${esc(n)} <span class="mono">${esc(ids.join(', '))}</span></p>`).join('')}${grants.length ? `<label class="check"><input type="checkbox" data-confirm ${checked ? 'checked' : ''}> <span class="check-text">${esc(t('我已核對：這些查詢只讀，返回的欄位可以給這把金鑰看'))}</span></label>` : ''}</div>` : '';
  }
  const uncheck = () => { const c = root.querySelector('[data-confirm]'); if (c) c.checked = false; };
  const toggle = (id, on) => {
    const x = items.find(i => i.id === id);
    if (x.held) { if (on) picked.drop.delete(id); else { picked.drop.add(id); picked.redo.delete(id); } } else if (on) picked.add.add(id); else picked.add.delete(id);
  };
  root.addEventListener('input', e => { if (e.target.name === 'fg-search') { query = e.target.value.trim().toLowerCase(); drawList(); } });
  root.addEventListener('change', e => {
    const { pick, redo } = e.target.dataset;
    if (!pick && !redo) return;
    if (pick) toggle(pick, e.target.checked);
    else if (e.target.checked) picked.redo.add(redo); else picked.redo.delete(redo);
    if (e.target.checked) uncheck(); // 多選了一項：核對的內容變了，要重新勾
    drawList();
    drawSummary();
    root.querySelector(pick ? `[data-pick="${CSS.escape(pick)}"]` : `[data-redo="${CSS.escape(redo)}"]`)?.focus();
  });
  root.addEventListener('click', e => {
    const f = e.target.closest('[data-filter]');
    if (f) { filter = f.dataset.filter; drawList(); root.querySelector(`[data-filter="${filter}"]`)?.focus(); }
    if (e.target.closest('[data-all]')) { for (const x of shown()) if (x.status === 'available') picked.add.add(x.id); uncheck(); drawList(); drawSummary(); }
  });
  const load = list => {
    items = list;
    const keep = (set, fn) => { for (const id of set) { const x = items.find(i => i.id === id); if (!x || !fn(x)) set.delete(id); } };
    keep(picked.add, x => x.status === 'available');
    keep(picked.redo, needsRedo);
    keep(picked.drop, x => x.held);
    drawList();
    drawSummary();
  };
  load(items);
  return {
    load,
    resetConfirm: uncheck,
    change() {
      const grant = [...picked.add, ...picked.redo].map(id => ({ id, version: items.find(x => x.id === id).version }));
      if (!grant.length && !picked.drop.size) return null;
      if (grant.length && !root.querySelector('[data-confirm]').checked) throw new Error(t('請先核對這些查詢，再勾選「我已核對」'));
      return { ...(grant.length ? { grant, confirmReadOnly: true } : {}), ...(picked.drop.size ? { revoke: [...picked.drop] } : {}) };
    }
  };
}

const rangeHtml = items => table(['Action', t('來源'), t('返回的欄位')], usable(items).map(x => `<tr><td>${esc(x.name)}<span class="cell-sub mono">${esc(x.id)}</span></td><td>${esc(t(STATUS[x.status][0]))}</td><td class="wrap">${esc(x.fields.map(f => f.label || f.name).join(t('、')) || '—')}</td></tr>`), t('現在沒有能調用的取值 Action'));

/** 「取值授權」對話框：勾選、看差異、核對後保存，保存後列出這把金鑰現在能用的範圍。 */
export async function openFetchGrants(k, { render }) {
  const url = `/admin/api/keys/${k.id}`;
  let data = await get(`${url}/fetch-grants`);
  modal(t('取值授權'), `<p>${esc(t('「{name}」（{id}）除了角色原本能用的，還可以調用哪些取值 Action？只影響這一把金鑰，不改它的角色和 Action 的門檻，保存後下一次請求就生效。', { name: k.name, id: k.id }))}</p>${k.disabled ? `<p class="notice warn">${esc(t('這把金鑰已停用：授權可以改，重新啟用後才用得到。'))}</p>` : ''}<div id="fg-root"></div>`, {
    label: t('保存'),
    run: async () => {
      const change = picker.change();
      if (!change) throw new Error(t('還沒有要保存的變更'));
      try {
        await patch(url, { fetchActionGrants: { ...change, etag: data.etag } });
      } catch (err) {
        // 別人先改過授權，或者 Action 在審閱後變了：換成目前的清單，保留還適用的勾選，重新核對
        if (err.status === 409) { data = await get(`${url}/fetch-grants`); picker.load(data.items); picker.resetConfirm(); }
        throw err;
      }
      const { items } = await get(`${url}/fetch-grants`);
      render();
      modal(t('取值授權已保存'), `<p>${esc(t('「{name}」現在能調用 {n} 個取值 Action，下一次請求就生效，不用換金鑰：', { name: k.name, n: usable(items).length }))}</p><div class="fg-saved">${rangeHtml(items)}</div><p class="muted small">${esc(t('用這把金鑰請求 {path} 可以核對，結果應該和上面一致。', { path: 'GET /api/v1/actions/catalog' }))}</p>`);
      return true;
    }
  }, { wide: true, note: t('只保存這次勾選的變更，其他授權不動'), secondary: { label: t('變更記錄'), run: async () => { await openHistory(k, { render }); return true; } } });
  const picker = grantPicker($('#fg-root'), data.items);
  $('#fg-root [name=fg-search]').focus();
}

const EVENT = { grant: [tk('授權'), 'green'], reconfirm: [tk('重新授權'), 'amber'], revoke: [tk('收回'), 'red'], key_deleted: [tk('金鑰已刪除'), 'red'] };
async function openHistory(k, ctx) {
  const rows = await get(`/admin/api/keys/${k.id}/fetch-grants/history`);
  modal(t('取值授權的變更記錄'), `<p>${esc(`${k.name}（${k.id}）`)}</p>${table([t('時間'), t('變更'), 'Action', t('操作人')], rows.map(h => `<tr><td>${fmtTime(h.at)}</td><td>${pill(t(EVENT[h.event]?.[0] || h.event), EVENT[h.event]?.[1])}</td><td>${esc(h.actionName || '')}<span class="cell-sub mono">${esc(h.actionId)}</span></td><td>${esc(h.by?.name || h.by?.id || '—')}</td></tr>`), t('還沒有變更'))}`, { label: t('返回'), run: async () => { await openFetchGrants(k, ctx); return true; } }, { wide: true });
}

/** 執行記錄裡的調用者：靠什麼權限調用，還有哪些金鑰用了同一個結果。 */
export function callersHtml(e) {
  const by = a => (a === 'grant' ? ` ${pill(t('單獨授權'), 'green')}` : '');
  const shared = (e.sharedWith || []).map(x => `<span class="cell-sub">${esc(x.name || x.id)}${by(x.access)} · ${esc(x.via === 'cache' ? t('用了快取，{n} 次', { n: x.count }) : t('合併到這次運行，{n} 次', { n: x.count }))} · ${fmtTime(x.lastAt)}</span>`).join('');
  return `${by(e.access?.by)}${shared}`;
}
