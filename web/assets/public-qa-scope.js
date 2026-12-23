// 「開放範圍」分頁：外部的人只能得到這裡列出的內容。三步：挑內容 → 看過再批准 → 用來回答。
// 內容用挑選框加入，不用填 ID；標籤、文件夾、模板、章節都從現有的裡面勾選。規則寫成一句話，點「修改」才打開一小塊設定。
import { $, $$, esc, toast, modal, showError, api, get, post, pill, idLink, fmtTime, panel, field, input, select } from './core.js';
import { t, tk, tv, td } from './i18n.js';
import { API, Q, can, STATE, KIND, sp, splitList, joinList, lead, quote, renderPublicAnswer, save } from './public-qa-common.js';

// 知識種類（ASSERTION_TYPES）用白話說：公開後外部的人能問到什麼
const TYPES = [['定義', tk('是什麼、怎麼算。例如「可售庫存是什麼」')], ['規則', tk('什麼情況下會怎樣。例如「訂單取消後庫存什麼時候放回去」')], ['約束', tk('不能做什麼、有什麼限制。例如「凍結的貨不能賣」')], ['屬性', tk('具體的取值，例如閾值、負責部門。多半是內部資料，預設不公開')]];
// 體檢發現的問題怎麼處理
const FIX = {
  P1: tk('改掉原文，或打開「看內容」把那一節設為不公開'), P2: tk('改掉原文，或打開「看內容」把那一節設為不公開'),
  P6: tk('到知識庫確認這條知識'), P7: tk('打開文檔完成複審')
};
const STATES = ['待確認', '使用中', '暫停使用', '不會用到'];
const enc = encodeURIComponent;

const viaText = via => joinList((via || []).map(v => (v.startsWith('tag:') ? t('因為標籤「{tag}」自動加入', { tag: v.slice(4) }) : v.startsWith('folder:') ? t('因為在文件夾「{folder}」自動加入', { folder: v.slice(7) }) : v === 'include' ? t('手動挑選') : v)));
const factText = n => (n ? t('{n} 條知識可以公開', { n }) : t('只有一句話說明可以公開'));
const itemSub = i => (i.kind === 'doc' ? [i.templateName, i.version ? `v${i.version}` : ''] : [tv(i.type), i.state === '不會用到' ? '' : factText(i.assertions)]).filter(Boolean).join(' · ');
const lintHtml = list => list.map(l => `<li class="${l.level === 'error' ? 'err' : 'warn'}" title="${esc(l.code)}">${l.section ? `${esc(t('「{section}」一節：', { section: l.section }))}` : ''}${esc(l.message)}${l.level === 'error' || l.code === 'P6' || l.code === 'P7' ? `<small>${esc(t('怎麼辦：{fix}', { fix: t(FIX[l.code] || FIX.P2) }))}</small>` : ''}</li>`).join('');

export async function scopeTab(box, st) {
  const want = new URLSearchParams(location.hash.split('?')[1] || '').get('state');
  let data = await get(`${API}/${st.svc.id}/scope`);
  const count = s => data.items.filter(i => i.state === s).length;
  let state = STATE[want] ? want : count('待確認') ? '待確認' : count('使用中') ? '使用中' : '';
  const manage = can('qa:manage');
  const confirm = can('qa:confirm');

  const reload = async (next = state) => { st.svc = await get(`${API}/${st.svc.id}`); data = await get(`${API}/${st.svc.id}/scope`); state = next; draw(); };
  const patchScope = async (scope, next) => { const r = await save(st, { scope }); if (r) await reload(next); return r; };

  const draw = () => {
    const pending = data.items.filter(i => i.state === '待確認');
    const ready = pending.filter(i => !i.errors);
    const step = (n, on, title, value, text, button) => `<li class="${on ? 'on' : ''}"><b>${n}</b><div><strong>${esc(title)}</strong><span class="qa-step-n">${esc(value)}</span><p>${esc(text)}</p>${button}</div></li>`;
    const inUse = count('使用中');
    const steps = `<section class="panel"><div class="panel-body">${lead(t('外部的人只能得到你在這裡公開的內容。沒公開的，問到了也只會回答「答不了」，不會洩漏。'))}<ol class="qa-steps">
      ${step(1, !data.items.length, t('挑內容'), t('已挑 {n} 項', { n: data.items.length }), t('從知識庫裡挑可以給外部看的文檔和主體（術語、指標、規則等）。'), manage ? `<button type="button" class="button ${data.items.length ? '' : 'primary'}" data-act="pick">${esc(t('挑內容'))}</button>` : '')}
      ${step(2, ready.length > 0, t('看過再批准'), t('{n} 項等你批准', { n: ready.length }) + (pending.length > ready.length ? t('；') + t('{n} 項有問題，要先處理', { n: pending.length - ready.length }) : ''), t('系統會先刪掉內部編號、鏈接和不公開的章節。你看一遍外部會看到的文字，沒問題再批准。'), ready.length && confirm ? `<button type="button" class="button primary" data-act="review">${esc(t('開始查看（{n}）', { n: ready.length }))}</button>` : '')}
      ${step(3, !ready.length && inUse > 0, t('用來回答'), t('{n} 項正在用', { n: inUse }), t('批准後馬上生效。到「試問」用外部的人的說法問幾句，看答得對不對。'), inUse ? `<a class="button" href="#public-qa/${esc(st.svc.id)}/trial">${esc(t('去試問'))}</a>` : '')}
    </ol></div></section>`;

    const rows = data.items.filter(i => !state || i.state === state);
    const seg = `<div class="segmented" id="qa-state">${['', ...STATES].map(s => `<button type="button" data-state="${esc(s)}" class="${state === s ? 'active' : ''}">${esc(s ? t(STATE[s][0]) : t('全部'))} <small>${s ? count(s) : data.items.length}</small></button>`).join('')}</div>`;
    const list = rows.map(i => {
      const pick = (i.state === '待確認' && !i.errors && confirm) || (i.state === '使用中' && (manage || confirm));
      const who = i.confirmed ? t('{who} 於 {time} 批准', { who: td(i.confirmed.by?.name) || i.confirmed.by?.id || '', time: fmtTime(i.confirmed.at) }) : i.held ? t('{who} 撤下', { who: td(i.held.name) || i.held.id || '' }) : i.enteredBy ? t('{who} 加入', { who: td(i.enteredBy.name) || i.enteredBy.id || '' }) : '';
      const btn = (act, label, cls = '') => `<button type="button" class="text-btn ${cls}" data-act="${act}" data-id="${esc(i.id)}">${esc(label)}</button>`;
      const acts = [btn('peek', i.state === '待確認' && !i.errors && confirm ? t('查看並批准') : t('看內容'))];
      if (i.state === '使用中' && (manage || confirm)) acts.push(btn('revoke', t('撤下')));
      if (manage) acts.push(i.by === 'self' ? btn('restore', t('恢復公開')) : btn('remove', t('移出清單')));
      return `<li class="qa-row"><label class="qa-row-pick">${pick ? `<input type="checkbox" data-pick="${esc(i.id)}" aria-label="${esc(i.label)}">` : ''}</label><div class="qa-row-main"><div>${pill(t(KIND[i.kind]))} ${idLink(i.id, i.label)} ${state ? '' : sp(STATE, i.state)}</div><small>${esc([itemSub(i), viaText(i.via), who].filter(Boolean).join(' · '))}</small>${i.reason ? `<small class="qa-why">${esc(t('用不上的原因：{reason}', { reason: i.reason }))}</small>` : ''}${i.excludedSections?.length ? `<small>${esc(t('這些章節不公開：{list}', { list: joinList(i.excludedSections) }))}</small>` : ''}${i.lint.length ? `<ul class="qa-check">${lintHtml(i.lint)}</ul>` : ''}</div><div class="qa-row-acts">${acts.join('')}</div></li>`;
    }).join('');
    const empty = data.items.length ? t('這一類現在沒有內容') : t('還沒有挑任何內容，所以現在問什麼都會回答「答不了」。按「挑內容」開始。');
    const content = panel(esc(t('內容清單')), `<div class="toolbar">${seg}</div>${state ? `<p class="qa-state-tip">${esc(t(STATE[state][2]))}</p>` : ''}<div id="qa-sel" class="qa-selbar" hidden></div>${list ? `<ul class="qa-rows">${list}</ul>` : `<p class="empty-cell qa-empty">${esc(empty)}</p>`}`, manage ? `<button type="button" class="button primary" data-act="pick">${esc(t('挑內容'))}</button>` : '');
    box.innerHTML = `<div class="stack">${steps}${content}${rulesPanel()}</div>`;
  };

  // ---- 規則：每條一句話說清現在的設定，點「修改」打開
  const tplName = id => st.opts?.templates.find(x => x.id === id)?.name || id;
  const rulesPanel = () => {
    const d = st.svc.scope.docs;
    const s = st.svc.scope.subjects;
    const sc = st.svc.scope;
    const quoted = list => joinList(list.map(quote));
    const auto = [d.tags.length ? t('貼了標籤{list}的文檔', { list: quoted(d.tags) }) : '', d.folders.length ? t('放在文件夾{list}裡的文檔', { list: quoted(d.folders) }) : '', s.tags.length ? t('貼了標籤{list}的主體', { list: quoted(s.tags) }) : ''].filter(Boolean);
    const secs = Object.entries(d.excludeSections || {}).filter(([, v]) => v.length);
    const cards = [
      ['auto', t('自動加入'), t('以後新寫的內容，只要符合條件就自動進清單，等你批准，不用回來一篇一篇挑。'), auto.length ? joinList(auto) : t('沒有設定，只用手動挑選的內容')],
      ['hide', t('哪些部分不公開'), t('有些文檔和章節本來就是寫給內部看的，挑進來也不會拿去回答。'), [d.excludeTemplates.length ? t('整類不公開：{list}', { list: joinList(d.excludeTemplates.map(tplName)) }) : '', secs.length ? t('只有這些章節不公開：{list}', { list: joinList(secs.map(([k, v]) => t('{template}的{sections}', { template: tplName(k), sections: quoted(v) }))) }) : ''].filter(Boolean).join(t('；')) || t('沒有設定，挑進來的文檔全文都公開')],
      ['types', t('主體的哪些知識公開'), t('一個主體下面有好幾種知識，選可以給外部看的。'), t('公開：{list}', { list: joinList(s.assertionTypes.map(x => tv(x))) || t('（一種都沒選）') }) + (s.allowL1 ? t('；還沒確認的知識也用，並標明「僅供參考」') : t('；只用已經確認（L0）的知識'))],
      ['blocked', t('屏蔽詞'), t('不想讓外部知道的說法，例如內部系統名、供應商代號。'), sc.blockedTerms.length ? quoted(sc.blockedTerms) : t('沒有設定')],
      ['guard', t('批准的規則'), t('新內容進清單後要不要先經過批准，誰可以批准。'), (sc.confirmNew ? t('新內容要先批准才用') : t('新內容不用批准，直接用來回答')) + (sc.humanConfirmOnly ? t('；只能由人批准') : t('；人和有權限的智能體都可以批准'))]
    ];
    return panel(esc(t('範圍規則')), `<ul class="qa-rules2">${cards.map(([k, title, why, now]) => `<li><div><strong>${esc(title)}</strong><p>${esc(why)}</p><p class="now">${esc(t('現在：{text}', { text: now }))}</p></div>${manage ? `<button type="button" class="button" data-rule="${k}">${esc(t('修改'))}</button>` : ''}</li>`).join('')}</ul>`);
  };

  const picked = () => $$('[data-pick]:checked', box).map(b => data.items.find(i => i.id === b.dataset.pick)).filter(Boolean);
  const syncSel = () => {
    const list = picked();
    const bar = $('#qa-sel');
    bar.hidden = !list.length;
    if (!list.length) return;
    const a = list.filter(i => i.state === '待確認');
    const b = list.filter(i => i.state === '使用中');
    bar.innerHTML = `<span>${esc(t('已選 {n} 項', { n: list.length }))}</span><span class="grow"></span>${a.length && confirm ? `<button type="button" class="button primary" data-act="bulk-confirm">${esc(t('批准公開（{n}）', { n: a.length }))}</button>` : ''}${b.length ? `<button type="button" class="button danger" data-act="bulk-revoke">${esc(t('撤下（{n}）', { n: b.length }))}</button>` : ''}`;
  };

  const removeItem = async i => {
    const sc = st.svc.scope;
    const key = i.kind === 'doc' ? 'docs' : 'subjects';
    const include = sc[key].include.filter(x => x !== i.id);
    const auto = i.via.some(v => v !== 'include');
    await patchScope({ [key]: { include, ...(auto ? { exclude: [...new Set([...sc[key].exclude, i.id])] } : {}) } }, state);
  };

  box.onclick = async e => {
    const seg = e.target.closest('[data-state]');
    if (seg) { state = seg.dataset.state; return draw(); }
    const rule = e.target.closest('[data-rule]');
    if (rule) return ruleDialog(rule.dataset.rule).catch(err => showError(err));
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const i = b.dataset.id ? data.items.find(x => x.id === b.dataset.id) : null;
    try {
      if (b.dataset.act === 'pick') pickDialog();
      if (b.dataset.act === 'review') reviewDialog(data.items.filter(x => x.state === '待確認' && !x.errors).map(x => x.id));
      if (b.dataset.act === 'peek') await reviewDialog([i.id]);
      if (b.dataset.act === 'revoke') revokeDialog([i]);
      if (b.dataset.act === 'bulk-revoke') revokeDialog(picked().filter(x => x.state === '使用中'));
      if (b.dataset.act === 'bulk-confirm') confirmDialog(picked().filter(x => x.state === '待確認'));
      if (b.dataset.act === 'restore') await patchScope({ [i.kind === 'doc' ? 'docs' : 'subjects']: { exclude: st.svc.scope[i.kind === 'doc' ? 'docs' : 'subjects'].exclude.filter(x => x !== i.id) } });
      if (b.dataset.act === 'remove') {
        const auto = i.via.some(v => v !== 'include');
        if (i.state !== '使用中' && !auto) return await removeItem(i);
        modal(t('移出清單'), `<p>${esc(t('「{name}」移出後不再用來回答。', { name: i.label }))}</p>${auto ? `<p class="muted">${esc(t('它是{via}的，所以會標成「你設為不公開」留在「用不上」裡；想再用時按「恢復公開」。', { via: viaText(i.via) }))}</p>` : ''}`, { label: t('移出'), run: () => removeItem(i) });
      }
    } catch (err) { showError(err); }
  };
  box.onchange = e => { if (e.target.matches('[data-pick]')) syncSel(); };

  // ---- 挑內容
  const pickDialog = () => {
    const f = { kind: 'doc', q: '', group: '', offset: 0 };
    const chosen = new Map();
    const html = `${lead(t('勾選可以給外部看的內容。加入後還要經過批准才會用來回答，所以先多挑一些也沒關係。'))}<div class="qa-pick-bar"><div class="segmented" id="qa-pk">${Object.entries(KIND).map(([k, l]) => `<button type="button" data-kind="${k}" class="${k === f.kind ? 'active' : ''}">${esc(t(l))}</button>`).join('')}</div>${input('q', '', `type="search" placeholder="${esc(t('搜索標題、名稱、標籤'))}" aria-label="${esc(t('搜索標題、名稱、標籤'))}"`)}<span id="qa-pg"></span></div><p class="muted qa-pick-tip" id="qa-pt"></p><ul class="qa-pick" id="qa-pl"></ul><div class="actions" id="qa-pm"></div>`;
    modal(t('挑內容'), html, { label: t('加入清單'), run: async () => {
      if (!chosen.size) throw new Error(t('先勾選要加入的內容'));
      const sc = st.svc.scope;
      const ids = kind => [...chosen.values()].filter(x => x.kind === kind).map(x => x.id);
      const next = key => { const add = ids(key === 'docs' ? 'doc' : 'subject'); return add.length ? { [key]: { include: [...new Set([...sc[key].include, ...add])], exclude: sc[key].exclude.filter(x => !add.includes(x)) } } : {}; };
      await patchScope({ ...next('docs'), ...next('subjects') }, st.svc.scope.confirmNew ? '待確認' : '使用中');
    } }, { wide: true, note: t('勾選的內容只是進清單，不會馬上公開。') });
    const root = $('#dialog-content');
    const syncButton = () => { $('#dialog-action').textContent = chosen.size ? t('加入清單（{n}）', { n: chosen.size }) : t('加入清單'); };
    const load = async (more = false) => {
      if (!more) f.offset = 0;
      const qs = new URLSearchParams({ kind: f.kind, q: f.q, offset: f.offset, limit: 30, ...(f.group ? { [f.kind === 'doc' ? 'folder' : 'type']: f.group } : {}) });
      const r = await api('GET', `${API}/${st.svc.id}/candidates?${qs}`);
      const li = r.data.map(x => {
        const off = x.inScope || !x.usable;
        const badge = x.inScope ? pill(t('已在清單'), 'green') : !x.usable ? pill(t('現在用不上')) : x.errors ? pill(t('有 {n} 處要先處理', { n: x.errors }), 'amber') : pill(x.kind === 'doc' ? t('{n} 節可以公開', { n: x.pieces }) : factText(x.pieces), 'blue');
        const why = !x.inScope && !x.usable ? `<small class="qa-why">${esc(x.lint.find(l => l.code === 'P6')?.message || x.reason || '')}</small>` : '';
        return `<li><label class="${off ? 'off' : ''}"><input type="checkbox" value="${esc(x.id)}" ${off ? 'disabled' : ''} ${chosen.has(x.id) ? 'checked' : ''}><span><b>${esc(x.label)}</b><small>${esc([x.kind === 'doc' ? x.templateName : tv(x.type), x.folder, x.tags.map(g => `#${g}`).join(' ')].filter(Boolean).join(' · '))}</small>${why}</span>${badge}</label></li>`;
      }).join('');
      if (more) $('#qa-pl').insertAdjacentHTML('beforeend', li); else $('#qa-pl').innerHTML = li || `<li class="empty-cell">${esc(t('沒有找到，換個詞試試'))}</li>`;
      $('#qa-pt').textContent = f.kind === 'doc' ? t('共 {n} 篇文檔。挑已經發布、外部的人用得到的。', { n: r.page.total }) : t('共 {n} 個主體。主體是知識庫裡的術語、指標、流程和規則；只有已經確認的知識才能公開。', { n: r.page.total });
      f.offset += r.data.length;
      $('#qa-pm').innerHTML = f.offset < r.page.total ? `<button type="button" class="button" id="qa-more">${esc(t('再顯示一些（還有 {n}）', { n: r.page.total - f.offset }))}</button>` : '';
      r.data.forEach(x => (st.cand ||= new Map()).set(x.id, x));
    };
    const drawGroup = () => {
      const list = f.kind === 'doc' ? st.opts.folders : st.opts.subjectTypes;
      $('#qa-pg').innerHTML = select('group', [['', f.kind === 'doc' ? t('全部文件夾') : t('全部類型')], ...list.map(x => [x.value, t('{name}（{n}）', { name: f.kind === 'doc' ? x.value : tv(x.value), n: x.count })])], f.group, `aria-label="${esc(t('篩選'))}"`);
    };
    let timer = null;
    root.oninput = e => { if (e.target.name === 'q') { clearTimeout(timer); timer = setTimeout(() => { f.q = e.target.value.trim(); load().catch(err => showError(err, root)); }, 250); } };
    root.onchange = e => {
      if (e.target.name === 'group') { f.group = e.target.value; load().catch(err => showError(err, root)); }
      if (e.target.type === 'checkbox') { if (e.target.checked) chosen.set(e.target.value, st.cand.get(e.target.value)); else chosen.delete(e.target.value); syncButton(); }
    };
    root.onclick = e => {
      const k = e.target.closest('[data-kind]');
      if (k) { Object.assign(f, { kind: k.dataset.kind, group: '' }); $$('#qa-pk button').forEach(b => b.classList.toggle('active', b === k)); drawGroup(); load().catch(err => showError(err, root)); }
      if (e.target.id === 'qa-more') load(true).catch(err => showError(err, root));
    };
    drawGroup();
    load().catch(err => showError(err, root));
  };

  // ---- 看外部會看到的樣子，看完批准；有多項時一項接一項
  const reviewDialog = async (queue, total = queue.length) => {
    const v = await get(`${API}/${st.svc.id}/scope/${enc(queue[0])}`);
    const name = v.title || v.name;
    let body;
    if (v.kind === 'doc') {
      body = v.sections.filter(s => s.used || s.by !== 'blank').map(s => {
        const title = s.heading || t('（開頭）');
        const toggle = manage && s.heading && s.by !== 'template' ? `<button type="button" class="text-btn" data-sec="${esc(s.cause || s.heading)}" data-on="${s.used ? 0 : 1}">${esc(s.used ? t('不公開這一節') : t('公開這一節'))}</button>` : '';
        return `<section class="${s.used ? '' : 'off'}"><h4>${esc(title)}${s.example ? ` ${pill(t('示例'))}` : ''}<span class="grow"></span>${toggle}</h4>${s.used ? renderPublicAnswer(s.text) : `<p class="muted">${esc(t('外部看不到：{reason}', { reason: s.reason }))}</p>`}</section>`;
      }).join('');
    } else {
      const li = (label, x) => `<section class="${x.used ? '' : 'off'}"><h4>${esc(label)}</h4>${x.used ? `<p>${esc(x.text)}</p>` : `<p class="muted">${esc(t('外部看不到：{reason}', { reason: x.reason || '' }))}</p>`}${x.pending ? pill(t('還沒確認，會標明「僅供參考」'), 'amber') : ''}</section>`;
      body = `${v.definition ? li(t('一句話說明'), v.definition) : ''}${v.assertions.map(a => li(tv(a.type), a)).join('')}${v.relations?.length ? `<section><h4>${esc(t('和其他主體的關係'))}</h4><ul>${v.relations.map(r => `<li>${esc(r.text)}</li>`).join('')}</ul></section>` : ''}`;
    }
    const changes = (v.rewrites?.length || v.removed?.length) ? `<details class="qa-changes"><summary>${esc(t('系統替你改了 {n} 處', { n: (v.rewrites?.length || 0) + (v.removed?.length || 0) }))}</summary><ul>${(v.rewrites || []).map(r => `<li><span class="qa-del">${esc(r.from)}</span> → <span class="qa-rw">${esc(r.to)}</span></li>`).join('')}${(v.removed || []).map(r => `<li>${esc(t('刪去{what}', { what: r.reason }))} <span class="qa-del">${esc(r.ref)}</span></li>`).join('')}</ul></details>` : '';
    const ok = v.state === '待確認' && !v.errors && confirm;
    const top = `${total > 1 ? `<p class="qa-lead">${esc(t('第 {i} 項，共 {n} 項', { i: total - queue.length + 1, n: total }))}</p>` : ''}<p class="qa-lead">${sp(STATE, v.state)} ${esc(v.reason ? t('用不上的原因：{reason}', { reason: v.reason }) : t('下面白底的文字，就是外部的人可能從答案裡得到的全部內容；灰底的部分他們看不到。'))}</p>${v.lint.length ? `<ul class="qa-check">${lintHtml(v.lint)}</ul>` : ''}`;
    const approve = async () => { await post(`${API}/${st.svc.id}/scope/confirm`, { items: [{ id: v.id, reviewVersion: v.reviewVersion }] }); toast(t('已批准「{name}」', { name })); };
    const rest = queue.slice(1);
    const next = async () => { if (rest.length) { await reviewDialog(rest, total); return true; } await reload(count('待確認') ? '待確認' : '使用中'); return false; };
    modal(name, `${top}<div class="qa-view">${body || `<p class="muted">${esc(t('沒有能公開的文字'))}</p>`}</div>${changes}`,
      ok ? { label: rest.length ? t('批准，看下一項') : t('批准公開'), run: async () => { await approve(); await reload(state); return next(); } } : null,
      { wide: true, ...(total > 1 && rest.length ? { secondary: { label: t('先跳過'), run: next } } : {}), note: ok ? t('批准後馬上用來回答；之後隨時可以撤下。') : '' });
    $('#dialog-content').onclick = async e => {
      const b = e.target.closest('[data-sec]');
      if (!b) return;
      const cur = st.svc.scope.docs.sections || {};
      const list = (cur[v.id] || []).filter(x => x.toLowerCase() !== b.dataset.sec.toLowerCase());
      if (b.dataset.on === '0') list.push(b.dataset.sec);
      try { if (await patchScope({ docs: { sections: { ...cur, [v.id]: list } } })) await reviewDialog(queue, total); } catch (err) { showError(err, $('#dialog-content')); }
    };
  };

  const confirmDialog = items => modal(t('批准公開（{n} 項）', { n: items.length }), `<p class="notice warn">${esc(t('批准後，外部的人馬上能從答案裡得到這些內容。還沒看過的，建議先按「查看並批准」一項一項看。'))}</p><ul>${items.map(i => `<li>${esc(t(KIND[i.kind]))} ${esc(i.label)}</li>`).join('')}</ul>${field(t('說明（選填）'), input('note'))}`, {
    label: t('批准公開'),
    run: async () => { await post(`${API}/${st.svc.id}/scope/confirm`, { items: items.map(i => ({ id: i.id, reviewVersion: i.reviewVersion })), note: $('#dialog-content [name=note]').value }); toast(t('已批准公開 {n} 項', { n: items.length })); await reload('使用中'); }
  });
  const revokeDialog = items => modal(t('撤下（{n} 項）', { n: items.length }), `<p class="notice warn">${esc(t('撤下後馬上不再用來回答，回到「待批准」；要再用需要重新批准。'))}</p><ul>${items.map(i => `<li>${esc(i.label)}</li>`).join('')}</ul>${field(t('原因（選填）'), input('note'))}`, {
    label: t('撤下'),
    run: async () => { await post(`${API}/${st.svc.id}/scope/revoke`, { ids: items.map(i => i.id), note: $('#dialog-content [name=note]').value }); toast(t('已撤下 {n} 項', { n: items.length })); await reload('待確認'); }
  });

  // ---- 規則的修改框：一次只改一件事
  const checks = (name, options, on, cls = '') => `<div class="qa-checks ${cls}">${options.map(o => `<label class="check"><input type="checkbox" name="${name}" value="${esc(o.value)}" ${on.includes(o.value) ? 'checked' : ''}> ${esc(o.label || o.value)}${o.count === undefined ? '' : ` <small>${o.count}</small>`}</label>`).join('')}</div>`;
  const withMissing = (options, on) => [...options, ...on.filter(x => !options.some(o => o.value.toLowerCase() === x.toLowerCase())).map(value => ({ value, count: 0 }))];
  const vals = name => $$(`#dialog-content [name="${name}"]:checked`).map(x => x.value);
  const ruleDialog = async kind => {
    const sc = st.svc.scope;
    const d = sc.docs;
    const s = sc.subjects;
    const admin = !!Q.ME?.isAdmin;
    const run = body => async () => { const b = body(); await patchScope(b); };
    if (kind === 'auto') {
      const tagBox = (name, list, on) => (list.length || on.length ? checks(name, withMissing(list, on), on) : `<p class="muted">${esc(t('還沒有用過標籤'))}</p>`);
      modal(t('自動加入'), `${lead(t('符合下面任何一條的內容會自動進清單，等你批准。數字是現在有幾項。'))}
        <h3 class="dialog-h">${esc(t('文檔：貼了這些標籤'))}</h3>${tagBox('docTags', st.opts.docTags, d.tags)}${field(t('其他標籤（還沒有人用過的，用頓號或逗號分開）'), input('docTagsNew'))}
        <h3 class="dialog-h">${esc(t('文檔：放在這些文件夾裡（包括子文件夾）'))}</h3>${st.opts.folders.length ? checks('folders', withMissing(st.opts.folders, d.folders), d.folders, 'col') : `<p class="muted">${esc(t('還沒有文件夾'))}</p>`}
        <h3 class="dialog-h">${esc(t('主體：貼了這些標籤'))}</h3>${tagBox('subjTags', st.opts.subjectTags, s.tags)}${field(t('其他標籤（還沒有人用過的，用頓號或逗號分開）'), input('subjTagsNew'))}`,
      { label: t('保存'), run: run(() => ({ docs: { tags: [...vals('docTags'), ...splitList($('#dialog-content [name=docTagsNew]').value)], folders: vals('folders') }, subjects: { tags: [...vals('subjTags'), ...splitList($('#dialog-content [name=subjTagsNew]').value)] } })) }, { wide: true });
    }
    if (kind === 'hide') {
      const list = st.opts.templates.map(x => {
        const off = d.excludeTemplates.includes(x.id);
        const secs = d.excludeSections[x.id] || [];
        const extra = secs.filter(h => !x.sections.some(q => q.heading === h)).map(h => ({ heading: h, label: h }));
        return `<li data-tpl="${esc(x.id)}"><div class="head"><strong>${esc(x.name)}</strong> <small>${esc(t('{n} 篇', { n: x.count }))}</small><span class="grow"></span><label class="check"><input type="checkbox" name="tplOff" value="${esc(x.id)}" ${off ? 'checked' : ''}> ${esc(t('整類不公開'))}</label></div><div class="secs" ${off ? 'hidden' : ''}><small>${esc(t('只有勾選的章節不公開：'))}</small>${checks(`sec:${x.id}`, [...x.sections, ...extra].map(q => ({ value: q.heading, label: q.label })), secs)}</div></li>`;
      }).join('');
      modal(t('哪些部分不公開'), `${lead(t('按文檔的種類設定，對這個服務裡所有這種文檔都生效。只想藏某一篇的某一節，到清單裡按「看內容」，在那一節旁邊按「不公開這一節」。'))}<ul class="qa-tpls">${list}</ul>`,
        { label: t('保存'), run: run(() => ({ docs: { excludeTemplates: vals('tplOff'), excludeSections: Object.fromEntries(st.opts.templates.map(x => [x.id, vals(`sec:${x.id}`)]).filter(([, v]) => v.length)) } })) }, { wide: true });
      $('#dialog-content').onchange = e => { if (e.target.name === 'tplOff') $('.secs', e.target.closest('li')).hidden = e.target.checked; };
    }
    if (kind === 'types') {
      modal(t('主體的哪些知識公開'), `${lead(t('主體是知識庫裡的術語、指標、流程和規則，每個主體下面有幾條知識。勾選外部的人可以知道的種類。'))}<div class="qa-opts">${TYPES.map(([x, why]) => `<label><input type="checkbox" name="atype" value="${esc(x)}" ${s.assertionTypes.includes(x) ? 'checked' : ''}><span><b>${esc(tv(x))}</b><small>${esc(t(why))}</small></span></label>`).join('')}</div>
        <h3 class="dialog-h">${esc(t('還沒確認的知識'))}</h3><div class="qa-opts"><label><input type="checkbox" name="allowL1" ${s.allowL1 ? 'checked' : ''}><span><b>${esc(t('也用還沒確認（L1）的知識'))}</b><small>${esc(t('答案裡會標明「這一點還在確認中，僅供參考」。不勾就只用負責人確認過（L0）的。'))}</small></span></label></div>`,
      { label: t('保存'), run: run(() => { const types = vals('atype'); if (!types.length) throw new Error(t('至少選一種知識；完全不想公開主體時，把主體移出清單')); return { subjects: { assertionTypes: types, allowL1: $('#dialog-content [name=allowL1]').checked } }; }) });
    }
    if (kind === 'blocked') {
      modal(t('屏蔽詞'), `${lead(t('資料裡出現屏蔽詞，那份資料就不會用來回答；萬一答案裡出現，也會攔下不發。'))}${field(t('屏蔽詞（每行一個）'), `<textarea name="blocked" rows="6" placeholder="${esc(t('例如：天眼系統'))}">${esc(sc.blockedTerms.join('\n'))}</textarea>`, t('繁體和簡體當成同一個詞，填一種就行；英文名稱要另外加一行。'))}`,
        { label: t('保存'), run: run(() => ({ blockedTerms: splitList($('#dialog-content [name=blocked]').value) })) });
    }
    if (kind === 'guard') {
      const lock = v => (!admin && v ? 'disabled' : '');
      modal(t('批准的規則'), `<div class="qa-opts"><label><input type="checkbox" name="confirmNew" ${sc.confirmNew ? 'checked' : ''} ${lock(sc.confirmNew)}><span><b>${esc(t('新內容要先批准才用（建議打開）'))}</b><small>${esc(t('關掉後，符合「自動加入」條件的內容會直接給外部看，沒有人把關。'))}</small></span></label>
        <label><input type="checkbox" name="humanConfirmOnly" ${sc.humanConfirmOnly ? 'checked' : ''} ${lock(sc.humanConfirmOnly)}><span><b>${esc(t('只能由人批准'))}</b><small>${esc(t('打開後，經 API 工作的智能體即使有批准權限（qa:confirm）也不能批准。'))}</small></span></label></div>${admin ? '' : `<p class="muted">${esc(t('這兩項打開後，只有管理員能關掉。'))}</p>`}`,
      { label: t('保存'), run: run(() => ({ confirmNew: $('#dialog-content [name=confirmNew]').checked, humanConfirmOnly: $('#dialog-content [name=humanConfirmOnly]').checked })) });
    }
  };

  st.opts = await get(`${API}/options`);
  draw();
}
