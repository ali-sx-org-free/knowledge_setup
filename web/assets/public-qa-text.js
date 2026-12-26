// 「頁面文字」和「回答與模型」兩個分頁。
// 頁面文字：外部的人看到的每一段字，按語言分開填；沒填的寫明會顯示什麼（自動轉換、內置說法，或缺著、這種語言先不提供）。
// 回答與模型：現在實際用什麼回答、答多長、要不要列來源；改提示詞放在進階裡。
import { $, $$, esc, toast, showError, get, post, pill, panel, field, input, select, textarea } from './core.js';
import { t, tk, locale } from './i18n.js';
import { API, can, LANGS, langName, lead, joinList, splitLines, save, sp, RESULT, renderPublicAnswer, engineHtml, composerText } from './public-qa-common.js';

// [欄位, 標題, 說明, 行數, 最長]
const TEXTS = [
  ['title', tk('標題'), tk('頁面最上面的名字'), 1, 40],
  ['welcome', tk('歡迎語'), tk('打開頁面看到的第一句話'), 2, 300],
  ['suggestions', tk('建議問題'), tk('點一下就能問的例子，每行一個，最多 6 個'), 4, 100],
  ['contact', tk('聯繫方式'), tk('答不了的時候告訴對方找誰，例如客服電話、郵箱'), 1, 200],
  ['disclaimer', tk('聲明'), tk('頁面最下面的小字'), 1, 200]
];
const REPLIES = [
  ['unanswerable', tk('答不了的時候說'), tk('公開的內容裡沒有答案時，原樣發給對方'), 2, 1000],
  ['realtime', tk('問實時數字的時候說'), tk('例如「某件貨現在還有多少」：這裡查不到，請對方聯繫你們'), 2, 1000],
  ['pending', tk('還沒確認的內容怎麼標明'), tk('只有允許使用還沒確認的知識時才會出現'), 1, 200]
];

const CONTACT_VAR = { 'zh-TW': '{聯繫方式}', 'zh-CN': '{联系方式}', en: '{contact}' };

export async function pageTab(box, st) {
  const ro = can('qa:manage') ? '' : 'disabled';
  let lang = st.pageLang && st.svc.page.languages.includes(st.pageLang) ? st.pageLang : st.svc.page.defaultLanguage;
  // 每種語言自己填的內容（預設語言在 page 頂層，三句固定回覆在 prompt）
  const own = (svc, l) => (l === svc.page.defaultLanguage
    ? { ...Object.fromEntries(TEXTS.map(([k]) => [k, svc.page[k]])), ...Object.fromEntries(REPLIES.map(([k]) => [k, svc.prompt[k] || ''])) }
    : svc.page.translations?.[l] || {});
  let edits = {};
  // 右邊基本設定裡還沒保存的值：切換語言、翻譯都會重畫表單，重畫前由 collect() 記下
  let basics = null;
  const builtin = {};
  for (const [l] of LANGS) builtin[l] = (await get(`${API}/${st.svc.id}/prompt?lang=${l}`)).defaults;
  const isDef = l => l === st.svc.page.defaultLanguage;
  const cur = l => ({ ...own(st.svc, l), ...(edits[l] || {}) });
  const text = v => (Array.isArray(v) ? v.join('\n') : v || '');
  const dirty = () => Object.keys(edits).length > 0;

  // 沒填時頁面上會顯示什麼
  const fallback = (l, k) => {
    const x = st.svc.languageStatus[l];
    const from = x.from[k];
    if (['unanswerable', 'realtime', 'pending'].includes(k)) return { value: text(x.texts[k]) || builtin[l][k], note: x.texts[k] ? t('留空就用上面灰字：由另一種中文自動轉換') : t('留空就用灰字這句') };
    if (own(st.svc, l)[k] && String(own(st.svc, l)[k]).length) return { value: k === 'title' ? st.svc.name : '', note: '' };
    if (from === 'missing' || (k === 'contact' && !isDef(l) && !text(x.texts[k]) && (l === 'en') !== (st.svc.page.defaultLanguage === 'en'))) return { value: '', note: k === 'suggestions' ? t('還沒填：這種語言的頁面不顯示建議問題') : t('還沒填：補上之前，外部的人選不到 {lang}', { lang: langName(l) }), miss: k !== 'suggestions' };
    if (from === 'converted') return { value: text(x.texts[k]), note: t('留空就用灰字：由另一種中文自動轉換') };
    if (from === 'builtin') return { value: text(x.texts[k]), note: t('留空就用灰字這句') };
    if (k === 'title') return { value: st.svc.name, note: t('留空就用服務名稱') };
    if (k === 'contact' && st.svc.scope.all) return { value: text(x.texts[k]), note: t('可以不填') };
    return { value: text(x.texts[k]), note: k !== 'contact' || text(x.texts[k]) ? '' : isDef(l) ? t('上線前必須填') : t('預設語言填好後會自動轉換'), miss: k === 'contact' && isDef(l) && !text(x.texts[k]) };
  };

  const status = l => {
    const x = st.svc.languageStatus[l];
    if (!x.enabled) return ['', t('沒有開')];
    if (isDef(l)) return x.missing.length ? ['red', t('還缺 {n} 項', { n: x.missing.length })] : ['green', t('預設語言')];
    if (!x.offered) return ['red', t('還缺 {n} 項，外部選不到', { n: x.missing.filter(m => m !== 'suggestions').length })];
    return ['green', Object.keys(st.svc.page.translations?.[l] || {}).length ? t('已填') : t('自動轉換')];
  };

  const draw = () => {
    const svc = st.svc;
    const p = svc.page;
    const vals = cur(lang);
    const def = isDef(lang);
    const b = basics || { name: svc.name, slug: svc.slug, color: p.color, languages: p.languages, defaultLanguage: p.defaultLanguage };
    const row = ([k, label, why, rows, max]) => {
      const fb = fallback(lang, k);
      const attrs = `data-text="${k}" placeholder="${esc(fb.value)}" ${ro}`;
      const el = rows > 1 ? `<textarea name="${k}" rows="${rows}" ${attrs}>${esc(text(vals[k]))}</textarea>` : `<input name="${k}" value="${esc(text(vals[k]))}" maxlength="${max}" ${attrs}>`;
      return `<label class="field qa-text ${text(vals[k]) ? 'has' : ''} ${fb.miss && !text(vals[k]) ? 'miss' : ''}"><b>${esc(t(label))}</b><small>${esc(t(why))}</small>${el}${fb.note ? `<small class="note">${esc(fb.note)}</small>` : ''}</label>`;
    };
    const tabs = `<div class="qa-langs" role="tablist">${LANGS.filter(([l]) => p.languages.includes(l)).map(([l, n]) => { const [c, s] = status(l); return `<button type="button" role="tab" data-lang="${l}" class="${l === lang ? 'on' : ''}" aria-selected="${l === lang}"><b>${esc(n)}</b> ${pill(s, c)}</button>`; }).join('')}</div>`;
    const tip = def ? t('這是預設語言：先把這一種填好。另一種中文會自動轉換，不用再填。')
      : lang === 'en' ? t('英文要單獨填。可以先按「用模型翻譯」生成一份，看過再保存。頁面上不會拿中文頂替。') : t('這種中文會由預設語言自動轉換，通常不用填；想用不同說法時才填。');
    box.innerHTML = `<form id="qa-page" class="two-col"><div class="stack">${panel(esc(t('外部的人看到的文字')), `<div class="panel-body">${tabs}${lead(tip)}${!def && can('qa:manage') ? `<div class="actions"><button type="button" class="button" id="qa-tr">${esc(lang === 'en' || p.defaultLanguage === 'en' ? t('用模型翻譯') : t('自動轉換成{lang}', { lang: langName(lang) }))}</button></div>` : ''}${TEXTS.map(row).join('')}<details class="qa-more" ${REPLIES.some(([k]) => text(vals[k])) ? 'open' : ''}><summary>${esc(t('固定回覆（通常不用改）'))}</summary><p class="muted">${esc(t('寫 {name} 的地方會換成上面填的聯繫方式。', { name: CONTACT_VAR[locale()] || CONTACT_VAR['zh-TW'] }))}</p>${REPLIES.map(row).join('')}</details></div>`)}</div>
      <div class="stack">${panel(esc(t('手機上的樣子')), `<div class="panel-body"><div class="qa-phone" id="qa-phone"></div></div>`)}${panel(esc(t('基本設定')), `<div class="panel-body">
        ${field(t('服務名稱（只有後台看得到）'), input('name', b.name, `required ${ro}`))}
        ${field(t('鏈接名（網址最後一段）'), input('slug', b.slug, `required ${ro}`), svc.everLive ? t('已經上線過：改了以後，之前發出去的鏈接會打不開') : t('只能用小寫字母、數字和 -，3～32 字'))}
        ${field(t('主色'), input('color', b.color, `type="color" ${ro}`))}
        <fieldset class="field-set"><legend>${esc(t('提供哪些語言'))}</legend>${LANGS.map(([k, n]) => `<label class="check"><input type="checkbox" name="lang" value="${k}" ${b.languages.includes(k) ? 'checked' : ''} ${ro}> ${esc(n)}</label>`).join('')}</fieldset>
        ${field(t('預設語言'), select('defaultLanguage', LANGS.filter(([k]) => p.languages.includes(k)), b.defaultLanguage, ro), t('對方瀏覽器的語言不在上面幾種裡時，用這一種'))}
      </div>`)}</div>
      ${can('qa:manage') ? `<div class="qa-savebar"><button class="button primary">${esc(t('保存'))}</button><span id="qa-dirty"></span></div>` : ''}</form>`;
    preview();
    markDirty();
  };

  const collect = () => {
    const f = $('#qa-page');
    const base = own(st.svc, lang);
    const next = {};
    for (const [k] of [...TEXTS, ...REPLIES]) {
      const v = k === 'suggestions' ? splitLines(f.elements[k].value) : f.elements[k].value.trim();
      if (text(v) !== text(base[k])) next[k] = v;
    }
    if (Object.keys(next).length) edits[lang] = next; else delete edits[lang];
    basics = { ...Object.fromEntries(['name', 'slug', 'color', 'defaultLanguage'].map(k => [k, f.elements[k].value])), languages: $$('input[name=lang]:checked', f).map(x => x.value) };
  };
  const markDirty = () => { const el = $('#qa-dirty'); if (el) el.textContent = dirty() ? t('有還沒保存的修改：{list}', { list: joinList(Object.keys(edits).map(langName)) }) : ''; };
  const preview = () => {
    const f = $('#qa-page');
    const show = k => text(cur(lang)[k]) || fallback(lang, k).value;
    const W = { 'zh-TW': ['大家常問', '輸入你的問題…', '請不要輸入密碼、身份證號等個人資料'], 'zh-CN': ['大家常问', '输入你的问题…', '请不要输入密码、身份证号等个人信息'], en: ['Common questions', 'Type your question…', 'Please do not enter passwords, ID numbers or other personal details'] }[lang];
    const phone = $('#qa-phone');
    phone.style.setProperty('--qa-color', /^#[0-9a-f]{6}$/i.test(f.elements.color.value) ? f.elements.color.value : '#1F6FEB');
    const sugg = splitLines(show('suggestions')).slice(0, 6);
    phone.innerHTML = `<div class="qa-ph-top">${esc(show('title'))}</div><div class="qa-ph-body"><div class="qa-ph-bubble">${esc(show('welcome'))}${sugg.length ? `<small>${esc(W[0])}</small>${sugg.map(q => `<span class="qa-ph-chip">${esc(q)}</span>`).join('')}` : ''}${show('contact') ? `<small>${esc(show('contact'))}</small>` : ''}</div></div><div class="qa-ph-input">${esc(W[1])}</div><div class="qa-ph-foot">${esc(W[2])} · ${esc(show('disclaimer'))}</div>`;
  };

  box.onclick = async e => {
    const b = e.target.closest('[data-lang]');
    if (b) { collect(); lang = b.dataset.lang; st.pageLang = lang; return draw(); }
    if (e.target.id === 'qa-tr') {
      collect();
      e.target.disabled = true;
      e.target.textContent = t('翻譯中…');
      const def = st.svc.page.defaultLanguage;
      const src = cur(def);
      try {
        const r = (await post(`${API}/${st.svc.id}/translate`, { lang, page: Object.fromEntries(TEXTS.map(([k]) => [k, src[k] || (k === 'suggestions' ? [] : '')])), prompt: Object.fromEntries(REPLIES.map(([k]) => [k, src[k] || null])) })).data;
        edits[lang] = { ...(edits[lang] || {}), ...r.texts };
        toast(t('已填好，請看一遍再保存'), 5000);
      } catch (err) { draw(); return showError(err, $('#qa-page')); }
      draw();
    }
  };
  box.oninput = e => { if (e.target.dataset.text) { collect(); markDirty(); const w = e.target.closest('.qa-text'); w?.classList.toggle('has', !!e.target.value.trim()); w?.classList.toggle('miss', !e.target.value.trim() && !!fallback(lang, e.target.name).miss); } preview(); };
  box.onsubmit = async e => {
    e.preventDefault();
    collect();
    const f = e.target;
    const def = st.svc.page.defaultLanguage;
    const top = edits[def] || {};
    const pick = keys => Object.fromEntries(keys.map(([k]) => k).filter(k => top[k] !== undefined).map(k => [k, top[k]]));
    const translations = Object.fromEntries(Object.entries(edits).filter(([l]) => l !== def));
    const nextDef = f.elements.defaultLanguage.value;
    const page = { ...pick(TEXTS), color: f.elements.color.value, languages: $$('input[name=lang]:checked', f).map(x => x.value) };
    const prompt = Object.fromEntries(Object.entries(pick(REPLIES)).map(([k, v]) => [k, v || null]));
    if (!page.languages.length) return showError(new Error(t('至少選一種語言')), f);
    try {
      const r = await save(st, { name: f.elements.name.value.trim(), slug: f.elements.slug.value.trim(), page: { ...page, ...(Object.keys(translations).length ? { translations } : {}) }, ...(Object.keys(prompt).length ? { prompt } : {}) });
      if (!r) return;
      // 換預設語言放在文字保存之後：這時每段文字都已經歸到自己的語言名下
      if (nextDef !== st.svc.page.defaultLanguage && page.languages.includes(nextDef)) await save(st, { page: { defaultLanguage: nextDef } });
      edits = {};
      basics = null;
      if (!st.svc.page.languages.includes(lang)) lang = st.svc.page.defaultLanguage;
      draw();
    } catch (err) { showError(err, f); }
  };
  draw();
}

// ------------------------------------------------------------------ 回答與模型
const PROMPT_FIELDS = [
  ['role', tk('角色'), tk('告訴模型它是誰、在跟誰說話'), 3], ['style', tk('說話方式'), tk('語氣、長短、要不要分點'), 5],
  ['extra', tk('補充要求'), tk('其他要注意的事，例如「提到退貨時請對方保留發票」'), 3]
];
// 提示詞變數三種寫法都認（public-prompt.js）；按介面語言顯示
const PROMPT_VARS = { 'zh-TW': '{頁面標題}、{受眾}、{答案長度}、{聯繫方式}', 'zh-CN': '{页面标题}、{受众}、{答案长度}、{联系方式}', en: '{title}, {audience}, {length}, {contact}' };
// 「全庫」服務的答案可以更長
const LENGTHS_ALL = [[400, tk('長：可以分步驟說明')], [800, tk('詳細：步驟多也寫得下')], [2000, tk('很長：盡量寫全')]];
const LENGTHS = [[100, tk('短：一兩句話')], [200, tk('適中：一小段')], [400, tk('長：可以分步驟說明')]];

export async function answerTab(box, st) {
  const svc = st.svc;
  let [view, engine] = await Promise.all([get(`${API}/${svc.id}/prompt`), get(`${API}/${svc.id}/engine`)]);
  const manage = can('qa:manage');
  const ro = manage ? '' : 'disabled';
  const c = view.custom;
  const a = svc.answer;
  const termsText = Object.entries(c.terms || {}).map(([k, v]) => `${k} = ${v}`).join('\n');
  const customized = PROMPT_FIELDS.some(([k]) => c[k]) || termsText;
  const all = svc.scope.all;
  const base = all ? LENGTHS_ALL : LENGTHS;
  const lengths = base.some(([n]) => n === a.length) ? base.map(([n, l]) => [n, t(l)]) : [...base.map(([n, l]) => [n, t(l)]), [a.length, t('自訂：大約 {n} 字', { n: a.length })]];
  box.innerHTML = `<div class="stack">${panel(esc(t('現在用什麼回答')), `<div class="panel-body"><div id="qa-eng"></div><div id="qa-engtest"></div></div>`)}
  <form id="qa-prompt" class="two-col"><div class="stack">
    ${panel(esc(t('怎麼回答')), `<div class="panel-body">
      ${field(t('對方是誰'), input('audience', svc.audience, `${ro} placeholder="${esc(t('例如：門店店員、供應商'))}"`), t('寫給模型看的，讓它用對方聽得懂的話回答'))}
      ${field(t('答案長度'), select('length', lengths, a.length, ro))}
      ${field(t('答案下面要不要列出處'), select('citations', [['names', t('列出參考了哪些內容（只有名稱，沒有鏈接）')], ['none', t('不列')]], a.citations, ro))}
      ${field(t('對方追問時'), select('followUps', [[0, t('不記得前面說過的話，每個問題單獨回答')], ...[1, 2, 3, 4, 5].map(n => [n, t('記得前面 {n} 個問題', { n })])], a.followUps, ro), t('需要模型'))}
      <label class="check"><input type="checkbox" name="recordGaps" ${a.recordGaps ? 'checked' : ''} ${ro}> ${esc(t('答不了的問題自動記到 治理 › 知識缺口，方便補內容'))}</label>
      ${field(t('模型'), input('model', c.model || '', `placeholder="${esc(t('留空：跟著 設定 › 自然語言 走，現在是 {model}', { model: engine.settingsModel }))}" ${ro}`), t('只有這個服務想用不同的模型時才填；要是 設定 › 自然語言 裡那個模型服務有的名稱'))}
    </div>`)}
    <details class="panel qa-adv" ${customized ? 'open' : ''}><summary>${esc(t('進階：改提示詞'))}<small>${esc(customized ? t('已經改過') : t('用的是預設的，一般不用改'))}</small></summary><div class="panel-body">
      ${lead((all ? t('提示詞是發給模型的指示。留空就用灰字的預設。可以用的變數：{vars}。「只根據知識庫回答、SQL 和代碼放原文」是固定的，改不掉。', { vars: PROMPT_VARS[locale()] || PROMPT_VARS['zh-TW'] }) : t('提示詞是發給模型的指示。留空就用灰字的預設。可以用的變數：{vars}。「只根據公開的內容回答、不給鏈接和內部編號」是固定的，改不掉。', { vars: PROMPT_VARS[locale()] || PROMPT_VARS['zh-TW'] })))}
      ${PROMPT_FIELDS.map(([k, label, why, rows]) => field(t(label), `<textarea name="${k}" rows="${rows}" placeholder="${esc(view.defaults[k] || '')}" ${ro}>${esc(c[k] || '')}</textarea>`, t(why))).join('')}
      ${field(t('換個說法'), textarea('terms', termsText, `rows="3" placeholder="${esc(t('例如：ATP = 可承諾量'))}" ${ro}`), t('每行一條：左邊是內部的叫法，右邊是要對外部說的'))}
      <div id="qa-plint"></div></div></details>
    ${manage ? `<div class="qa-savebar"><button class="button primary">${esc(t('保存'))}</button></div>` : ''}
  </div><div class="stack">
    ${panel(esc(t('改之前先比一比')), `<div class="panel-body">${lead(t('用同樣的問題，分別按現在的設定和你正在改的設定各答一次。不會影響外部，也不算進統計。'))}${field(t('問題（每行一個，最多 10 個）'), textarea('testQuestions', (c.testQuestions || []).join('\n') || svc.page.suggestions.slice(0, 3).join('\n'), `rows="3" ${ro}`))}<div class="actions"><button type="button" class="button" id="qa-compare">${esc(t('比一比'))}</button></div><div id="qa-pcompare"></div></div>`)}
    <details class="panel qa-adv"><summary>${esc(t('看發給模型的完整提示詞'))}</summary><div class="panel-body" id="qa-peff"></div></details>
  </div></form></div>`;
  const form = $('#qa-prompt');
  const drawEngine = () => { $('#qa-eng').innerHTML = engineHtml(engine, { here: true, action: manage && engine.keySet ? `<button type="button" class="button" id="qa-test">${esc(t('測試模型'))}</button>` : '' }); };
  drawEngine();
  const draft = () => {
    const v = n => form.elements[n].value.trim() || null;
    const terms = {};
    for (const line of splitLines(form.elements.terms.value)) {
      const m = /^(.+?)\s*[=＝→]\s*(.+)$/.exec(line);
      if (!m) throw new Error(t('「換個說法」裡這一行看不懂：{line}。請寫成「內部的叫法 = 對外的說法」', { line }));
      terms[m[1].trim()] = m[2].trim();
    }
    return { ...Object.fromEntries(PROMPT_FIELDS.map(([k]) => [k, v(k)])), terms, model: v('model'), testQuestions: splitLines(form.elements.testQuestions.value) };
  };
  const drawEffective = () => {
    const e = view.effective;
    $('#qa-plint').innerHTML = view.lint.length ? `<ul class="qa-check">${view.lint.map(l => `<li class="${l.level === 'error' ? 'err' : 'warn'}" title="${esc(l.code)}">${esc(l.message)}</li>`).join('')}</ul>` : '';
    $('#qa-peff').innerHTML = `<p class="qa-lead">${esc(t('外部的人選哪種語言，就用哪種語言的版本。這裡是{lang}版。', { lang: langName(view.language) }))}</p>${e.sections.map(s => `<h4 class="qa-sec">${esc(s.title)}${s.locked ? ` ${pill(t('固定，不能改'), 'blue')}` : s.customized ? ` ${pill(t('你改過'), 'amber')}` : ''}</h4><pre class="source">${esc(s.text)}</pre>`).join('')}`;
  };
  drawEffective();
  // 編輯時更新右邊的全文和體檢（停手 0.6 秒後）
  let timer = null;
  form.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(async () => { try { view = (await post(`${API}/${svc.id}/prompt/preview`, { prompt: draft() })).data; if (form.isConnected) drawEffective(); } catch { /* 寫到一半的內容，保存時再提示 */ } }, 600); });
  box.onclick = async e => {
    if (e.target.id === 'qa-test') {
      const out = $('#qa-engtest');
      out.innerHTML = `<p class="muted">${esc(t('正在調用模型…'))}</p>`;
      e.target.disabled = true;
      const typed = form.elements.model.value.trim();
      try {
        const r = (await post(`${API}/${svc.id}/engine/test`, typed !== (svc.prompt.model || '') ? { model: typed } : {})).data;
        engine = r.engine;
        drawEngine();
        $('#qa-engtest').innerHTML = r.ok ? `<p class="notice success">${esc(t('可以用：{model}，用了 {s} 秒', { model: r.model, s: (r.ms / 1000).toFixed(1) }))}</p>` : `<p class="notice warn">${esc(t('不能用：{model}。{error}', { model: r.model, error: r.error }))}</p>`;
      } catch (err) { drawEngine(); out.innerHTML = ''; showError(err); }
    }
    if (e.target.id === 'qa-compare') {
      const out = $('#qa-pcompare');
      try {
        const d = draft();
        if (!d.testQuestions.length) throw new Error(t('先填幾個問題'));
        out.innerHTML = `<p class="muted">${esc(t('正在回答…'))}</p>`;
        const r = (await post(`${API}/${svc.id}/trial`, { questions: d.testQuestions.slice(0, 10), prompt: d, compare: true })).data;
        out.innerHTML = r.results.map(x => `<section class="qa-cmp"><h4>${esc(x.question)}</h4><div><div><small>${esc(t('現在'))}</small>${answerCell(x.current)}</div><div><small>${esc(t('改了以後'))}</small>${answerCell(x.draft || x.current)}</div></div></section>`).join('');
      } catch (err) { out.innerHTML = ''; showError(err, out); }
    }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    try {
      const el = form.elements;
      const r = await save(st, { audience: el.audience.value.trim(), answer: { length: Number(el.namedItem('length').value), citations: el.citations.value, followUps: Number(el.followUps.value), recordGaps: el.recordGaps.checked }, prompt: draft() });
      if (r) await answerTab(box, st);
    } catch (err) {
      showError(err, form);
      if (err.body?.error?.problems) { view.lint = err.body.error.problems; drawEffective(); }
    }
  };
}

export const answerCell = x => `<p>${sp(RESULT, x.internal.result)}</p><div class="qa-answer">${renderPublicAnswer(x.public.answer || '')}</div>${x.public.sources?.length ? `<small class="muted">${esc(t('來源：{list}', { list: joinList(x.public.sources) }))}</small>` : ''}<small class="muted">${esc(composerText(x.internal.composer))}</small>`;
