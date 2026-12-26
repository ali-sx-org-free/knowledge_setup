// 對外問答頁面（docs/design/public-qa.md §7）：獨立的一小份腳本，不 import 後台任何模組；三語文字內嵌。
// 整頁只用一種語言：標題、歡迎語、建議問題、聯繫方式和聲明由服務端按語言各給一份（config.texts）；
// 每種語言各有自己的一段對話，切換語言時整頁一起換，切回來還在。
// 答案只按純文字渲染：段落、編號列表、短列表和粗體；不渲染鏈接、圖片和 HTML。
const TEXT = {
  'zh-TW': {
    name: '繁體中文', placeholder: '輸入你的問題…', send: '發送', privacy: '請不要輸入密碼、身份證號等個人資料', newChat: '新對話', lang: '語言',
    often: '大家常問', cantDo: '這裡查不到的：', cantDoText: '某張單、某件貨現在的即時數字。', contactLead: '需要的話請聯繫：',
    refs: '參考資料：', helpfulQ: '有幫助嗎？', helpful: '有幫助', notHelpful: '沒幫助', thanks: '謝謝你的回饋',
    fbTitle: '哪裡沒幫上忙？', reasons: { not_answered: '沒回答到我的問題', unclear: '看不懂', wrong: '內容好像不對', other: '其他' }, fbPlaceholder: '想補充的話（選填，200 字內）', fbSend: '送出', fbThanks: '謝謝，我們會改進',
    ambiguous: '你說的「{term}」可能有幾個意思，想問哪一個？', rate_minute: '提問太頻繁了，請稍等一分鐘再試', rate_day: '今天的提問次數已用完，請明天再來', daily_cap: '今天的提問人數太多了，請明天再來',
    net: '沒有連上，請檢查網絡後重試', retry: '重試', draft: '服務尚未開放', paused: '服務暫停中', codeTitle: '請輸入訪問碼', codeText: '這個服務需要訪問碼，請向提供鏈接的人索取。', codeEnter: '進入',
    code_wrong: '訪問碼不正確', code_locked: '輸錯太多次了，請 10 分鐘後再試', too_long: '問題太長了，請控制在 {n} 字以內', error: '出了點問題，請稍後再試', missing: '服務不存在'
  },
  'zh-CN': {
    name: '简体中文', placeholder: '输入你的问题…', send: '发送', privacy: '请不要输入密码、身份证号等个人信息', newChat: '新对话', lang: '语言',
    often: '大家常问', cantDo: '这里查不到的：', cantDoText: '某张单、某件货现在的实时数字。', contactLead: '需要的话请联系：',
    refs: '参考资料：', helpfulQ: '有帮助吗？', helpful: '有帮助', notHelpful: '没帮助', thanks: '谢谢你的反馈',
    fbTitle: '哪里没帮上忙？', reasons: { not_answered: '没回答到我的问题', unclear: '看不懂', wrong: '内容好像不对', other: '其他' }, fbPlaceholder: '想补充的话（选填，200 字内）', fbSend: '提交', fbThanks: '谢谢，我们会改进',
    ambiguous: '你说的「{term}」可能有几个意思，想问哪一个？', rate_minute: '提问太频繁了，请稍等一分钟再试', rate_day: '今天的提问次数已用完，请明天再来', daily_cap: '今天的提问人数太多了，请明天再来',
    net: '没有连上，请检查网络后重试', retry: '重试', draft: '服务尚未开放', paused: '服务暂停中', codeTitle: '请输入访问码', codeText: '这个服务需要访问码，请向提供链接的人索取。', codeEnter: '进入',
    code_wrong: '访问码不正确', code_locked: '输错太多次了，请 10 分钟后再试', too_long: '问题太长了，请控制在 {n} 字以内', error: '出了点问题，请稍后再试', missing: '服务不存在'
  },
  en: {
    name: 'English', placeholder: 'Type your question…', send: 'Send', privacy: 'Please do not enter passwords, ID numbers or other personal details', newChat: 'New chat', lang: 'Language',
    often: 'Common questions', cantDo: 'Not available here: ', cantDoText: 'live figures for a particular order or item.', contactLead: 'If you need them, contact: ',
    refs: 'Sources: ', helpfulQ: 'Was this helpful?', helpful: 'Helpful', notHelpful: 'Not helpful', thanks: 'Thanks for your feedback',
    fbTitle: 'What went wrong?', reasons: { not_answered: 'It didn\'t answer my question', unclear: 'Hard to understand', wrong: 'Looks incorrect', other: 'Other' }, fbPlaceholder: 'Anything to add (optional, up to 200 characters)', fbSend: 'Send', fbThanks: 'Thank you, we\'ll use this to improve',
    ambiguous: '"{term}" can mean more than one thing. Which one do you mean?', rate_minute: 'You\'re asking too quickly. Please wait a minute and try again', rate_day: 'You\'ve used today\'s questions. Please come back tomorrow', daily_cap: 'Too many questions today. Please come back tomorrow',
    net: 'Couldn\'t connect. Check your network and try again', retry: 'Retry', draft: 'This service is not open yet', paused: 'This service is paused', codeTitle: 'Enter the access code', codeText: 'This service needs an access code. Ask the person who gave you the link.', codeEnter: 'Enter',
    code_wrong: 'That access code is not correct', code_locked: 'Too many wrong attempts. Please try again in 10 minutes', too_long: 'Your question is too long. Please keep it under {n} characters', error: 'Something went wrong. Please try again later', missing: 'Service not found'
  }
};
const ICON = {
  bot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M9 10h6M9 13.5h4"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 11v9H4v-9zM7 11l4-8a2.5 2.5 0 0 1 2.5 3l-.7 4H19a2 2 0 0 1 2 2.3l-1.2 6.4A2 2 0 0 1 17.8 20H7"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 13V4h3v9zM17 13l-4 8a2.5 2.5 0 0 1-2.5-3l.7-4H5a2 2 0 0 1-2-2.3l1.2-6.4A2 2 0 0 1 6.2 4H17"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/></svg>'
};

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BASE = typeof location === 'undefined' ? '' : location.pathname.replace(/\/+$/, '');
const state = { config: null, lang: 'zh-TW', chats: {}, busy: false };
/** 現在這種語言的對話：{ session, messages }。 */
const chat = () => (state.chats[state.lang] ||= { session: sessionFor(state.lang), messages: [] });
const page = () => state.config?.texts?.[state.lang] || {};

const T = (key, params) => {
  const s = (TEXT[state.lang] || TEXT['zh-TW'])[key] ?? TEXT['zh-TW'][key] ?? key;
  return typeof s === 'string' && params ? s.replace(/\{(\w+)\}/g, (m, k) => params[k] ?? m) : s;
};

/** 答案的純文字渲染：先轉義，再認段落、編號列表、短列表、粗體，和服務端放進來的代碼原文（``` 空格 出處）。 */
export function renderAnswer(text) {
  const codes = [];
  const plain = String(text || '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/^``` (.+)\n([\s\S]*?)\n```$/gm, (m, from, code) => `\n\n\u0000${codes.push({ from, code }) - 1}\n\n`);
  const blocks = plain.split(/\n{2,}/);
  const inline = s => esc(s).replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  const out = [];
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    if (lines[0][0] === '\u0000') {
      const c = codes[Number(lines[0].slice(1))];
      out.push(`<figure><figcaption>${esc(c.from)}</figcaption><pre tabindex="0"><code>${esc(c.code)}</code></pre></figure>`);
      continue;
    }
    let list = null;
    let para = [];
    const flushPara = () => { if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; };
    const flushList = () => { if (list) out.push(`<${list.tag}${list.start > 1 ? ` start="${list.start}"` : ''}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; };
    for (const l of lines) {
      const ol = /^\d+[.、)]\s*(.+)$/.exec(l);
      const ul = /^[-*·•]\s+(.+)$/.exec(l);
      const m = ol || ul;
      if (m) {
        flushPara();
        const tag = ol ? 'ol' : 'ul';
        if (list && list.tag !== tag) flushList();
        // 步驟中間放了代碼時，後面的編號接著數
        list ||= { tag, items: [], start: codes.length && ol ? parseInt(l, 10) : 1 };
        list.items.push(m[1]);
      } else {
        flushList();
        para.push(l);
      }
    }
    flushPara();
    flushList();
  }
  return out.join('');
}

function newSession() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return [...a].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 24);
}

function sessionFor(lang, fresh = false) {
  const key = `qa-session:${BASE}:${lang}`;
  const id = (!fresh && sessionStorage.getItem(key)) || newSession();
  sessionStorage.setItem(key, id);
  return id;
}

/** 頁面語言：網址 ?lang= → 上次選的 → 瀏覽器語言 → 服務的預設語言；只在服務提供的語言裡選。 */
function pickLang(cfg) {
  const asked = new URLSearchParams(location.search).get('lang');
  if (asked && cfg.languages.includes(asked)) return asked;
  const saved = localStorage.getItem('qa-lang');
  if (saved && cfg.languages.includes(saved)) return saved;
  for (const l of navigator.languages || [navigator.language]) {
    const s = String(l).toLowerCase();
    const m = s.startsWith('zh') ? (/^zh-(tw|hk|mo|hant)/.test(s) ? 'zh-TW' : 'zh-CN') : s.startsWith('en') ? 'en' : null;
    if (m && cfg.languages.includes(m)) return m;
  }
  return cfg.defaultLanguage || cfg.languages[0] || 'zh-TW';
}

function applyTheme(color) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color || '');
  if (!m) return;
  const [r, g, b] = m.slice(1).map(h => parseInt(h, 16));
  const mix = (c, w) => Math.round(c + (255 - c) * w);
  const root = document.documentElement.style;
  root.setProperty('--brand', color);
  root.setProperty('--brand-soft', `rgb(${mix(r, 0.9)},${mix(g, 0.9)},${mix(b, 0.9)})`);
  root.setProperty('--brand-line', `rgb(${mix(r, 0.8)},${mix(g, 0.8)},${mix(b, 0.8)})`);
  root.setProperty('--brand-ink', `rgb(${Math.round(r * 0.75)},${Math.round(g * 0.75)},${Math.round(b * 0.75)})`);
}

async function call(path, body) {
  const res = await fetch(`${BASE}${path}`, body === undefined ? { headers: { accept: 'application/json' } } : { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON */ }
  if (!res.ok) throw Object.assign(new Error(json?.error?.code || 'error'), { status: res.status, code: json?.error?.code || 'error', contact: json?.error?.contact, max: json?.error?.max });
  return json.data;
}

const contactBox = contact => (contact ? `<div class="contact">${ICON.phone}<div>${esc(contact)}</div></div>` : '');

function staticText() {
  document.documentElement.lang = state.lang === 'en' ? 'en' : state.lang === 'zh-CN' ? 'zh-Hans' : 'zh-Hant';
  $('#q').placeholder = T('placeholder');
  $('#go').setAttribute('aria-label', T('send'));
  $('#hint').textContent = [T('privacy'), page().disclaimer].filter(Boolean).join(' · ');
  $('#newchat').textContent = T('newChat');
  $('#lang-label').textContent = T('lang');
  const sel = $('#lang');
  const langs = state.config?.languages || [state.lang];
  sel.innerHTML = langs.map(l => `<option value="${l}" ${l === state.lang ? 'selected' : ''}>${esc(TEXT[l].name)}</option>`).join('');
  sel.parentElement.hidden = langs.length < 2;
}

function welcomeHtml() {
  const c = page();
  const sugg = (c.suggestions || []).map((q, i) => `<button type="button" data-sugg="${i}">${esc(q)}</button>`).join('');
  return `<section class="card"><h1>${esc(c.welcome)}</h1>
    ${sugg ? `<div class="sugg-h">${esc(T('often'))}</div><div class="sugg">${sugg}</div>` : ''}
    <p class="can"><b>${esc(T('cantDo'))}</b>${esc(T('cantDoText'))}${c.contact ? `${state.lang === 'en' ? ' ' : ''}${esc(T('contactLead'))}${esc(c.contact)}` : ''}</p></section>`;
}

function botHtml(m, i) {
  if (m.typing) return `<div class="msg bot"><span class="av">${ICON.bot}</span><div class="bubble"><span class="typing" aria-label="…"><i></i><i></i><i></i></span></div></div>`;
  if (m.error) return `<div class="msg bot"><span class="av">${ICON.bot}</span><div class="bubble"><p class="error">${esc(m.error)}</p>${m.retry ? `<div class="fb"><button type="button" data-retry="${i}" ${state.busy ? 'disabled' : ''}>${esc(T('retry'))}</button></div>` : ''}${contactBox(m.contact)}</div></div>`;
  const d = m.data;
  let body = '';
  if (d.result === 'ambiguous') {
    body = `<p>${esc(T('ambiguous', { term: d.term }))}</p><div class="choices">${d.options.map(o => `<button type="button" data-choice="${esc(o.key)}" data-msg="${i}" ${m.chosen || state.busy ? 'disabled' : ''} class="${m.chosen === o.key ? 'on' : ''}"><b>${esc(o.name)}</b>${o.hint ? `<span>${esc(o.hint)}</span>` : ''}</button>`).join('')}</div>`;
  } else {
    body = renderAnswer(d.answer);
    if (d.sources?.length) body += `<div class="refs">${ICON.book}<span>${esc(T('refs'))}${esc(d.sources.join(state.lang === 'en' ? ', ' : '、'))}</span></div>`;
    if (d.result !== 'answered' && d.contact && !String(d.answer || '').includes(d.contact)) body += contactBox(d.contact);
    if (d.recordId) {
      const fb = m.feedback;
      body += `<div class="fb"><span>${esc(T('helpfulQ'))}</span><button type="button" class="${fb === 'up' ? 'on' : ''}" data-fb="up" data-msg="${i}" ${fb ? 'disabled' : ''}>${ICON.up}${esc(T('helpful'))}</button><button type="button" class="${fb === 'down' || fb === 'down-sent' ? 'on' : ''}" data-fb="down" data-msg="${i}" ${fb ? 'disabled' : ''}>${ICON.down}${esc(T('notHelpful'))}</button>${fb === 'up' ? `<span class="thanks">${esc(T('thanks'))}</span>` : ''}${fb === 'down-sent' ? `<span class="thanks">${esc(T('fbThanks'))}</span>` : ''}</div>`;
      if (fb === 'down') {
        const reasons = Object.entries(T('reasons')).map(([k, v]) => `<button type="button" data-reason="${k}" class="${m.reason === k ? 'on' : ''}">${esc(v)}</button>`).join('');
        body += `<div class="fbx" data-fbx="${i}"><div class="h">${esc(T('fbTitle'))}</div><div class="opts">${reasons}</div><textarea maxlength="200" placeholder="${esc(T('fbPlaceholder'))}"></textarea><div class="row"><span></span><button type="button" class="btn" data-fbsend="${i}">${esc(T('fbSend'))}</button></div></div>`;
      }
    }
  }
  return `<div class="msg bot"><span class="av">${ICON.bot}</span><div class="bubble">${body}</div></div>`;
}

function render() {
  const c = state.config;
  const p = page();
  const { messages } = chat();
  const wrap = $('#wrap');
  if (!c) return;
  staticText();
  $('#title').textContent = p.title || '';
  document.title = p.title || T(c.status === 'draft' ? 'draft' : 'paused');
  if (c.status === 'draft' || c.status === 'paused') {
    $('#bar').hidden = true;
    wrap.innerHTML = `<section class="card"><h1>${esc(T(c.status))}</h1>${contactBox(p.contact)}</section>`;
    return;
  }
  if (c.needCode) {
    $('#bar').hidden = true;
    wrap.innerHTML = `<section class="card"><h1>${esc(T('codeTitle'))}</h1><p>${esc(T('codeText'))}</p><form class="code-form" id="code-form"><input id="code" autocomplete="off" autocapitalize="characters" maxlength="32" required aria-label="${esc(T('codeTitle'))}"><button class="btn" type="submit">${esc(T('codeEnter'))}</button></form><p class="error" id="code-error" hidden></p>${contactBox(p.contact)}</section>`;
    $('#code-form').onsubmit = submitCode;
    return;
  }
  $('#bar').hidden = false;
  $('#newchat').hidden = !messages.length;
  $('#newchat').disabled = state.busy;
  wrap.innerHTML = (messages.length ? '' : welcomeHtml()) + messages.map((m, i) => (m.me ? `<div class="msg me"><div class="bubble">${esc(m.text)}</div></div>` : botHtml(m, i))).join('');
}

async function submitCode(e) {
  e.preventDefault();
  const err = $('#code-error');
  try {
    await call('/code', { code: $('#code').value.trim() });
    state.config = await call('/config');
    render();
  } catch (x) {
    err.hidden = false;
    err.textContent = T(['code_wrong', 'code_locked'].includes(x.code) ? x.code : x.status ? 'error' : 'net');
  }
}

const setInput = text => { const q = $('#q'); q.value = text; q.style.height = 'auto'; if (text) q.style.height = `${Math.min(132, q.scrollHeight)}px`; };
const toBottom = () => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });

/** 提問。choice：多義時選的那一項 { key, name }，對話裡顯示選了什麼。 */
async function ask(question, choice = null) {
  if (state.busy || !question) return;
  const { messages, session } = chat();
  const lang = state.lang;
  const max = state.config.maxLength || 300;
  if ([...question].length > max) { messages.push({ error: T('too_long', { n: max }) }); render(); return; }
  state.busy = true;
  $('#go').disabled = true;
  const typed = $('#q').value;
  if (!choice && typed.trim() === question) setInput('');
  messages.push({ me: true, text: choice ? choice.name : question }, { typing: true });
  render();
  toBottom();
  try {
    const data = await call('/ask', { question, session, lang, ...(choice ? { choice: choice.key } : {}) });
    messages.pop();
    messages.push({ data, question });
  } catch (x) {
    messages.pop();
    if (['code_required', 'paused', 'not_open'].includes(x.code)) {
      // 訪問碼換了或服務暫停：收回這一問，問題放回輸入框，處理完可以直接再送
      messages.pop();
      if (!choice && !$('#q').value) setInput(question);
      state.config = await call('/config').catch(() => state.config);
      return;
    }
    const known = ['rate_minute', 'rate_day', 'daily_cap', 'too_long'];
    if (known.includes(x.code)) messages.push({ error: T(x.code, { n: x.max || max }), contact: x.code === 'rate_day' || x.code === 'daily_cap' ? page().contact : null });
    else messages.push({ error: T(x.status ? 'error' : 'net'), retry: { question, choice } });
  } finally {
    state.busy = false;
    $('#go').disabled = false;
    render();
    toBottom();
  }
}

async function feedback(i, helpful, reason = null, comment = null) {
  const m = chat().messages[i];
  try {
    await call('/feedback', { recordId: m.data.recordId, helpful, ...(reason ? { reason } : {}), ...(comment ? { comment } : {}) });
  } catch { /* 反饋失敗不打擾用戶 */ }
}

function onClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  const { messages } = chat();
  if (t.dataset.sugg !== undefined) ask(page().suggestions[Number(t.dataset.sugg)]);
  else if (t.dataset.choice) {
    const m = messages[Number(t.dataset.msg)];
    if (state.busy || m.chosen) return;
    m.chosen = t.dataset.choice;
    ask(m.question, { key: t.dataset.choice, name: m.data.options.find(o => o.key === t.dataset.choice)?.name || '' });
  } else if (t.dataset.fb) {
    const i = Number(t.dataset.msg);
    if (t.dataset.fb === 'up') { messages[i].feedback = 'up'; feedback(i, true); } else messages[i].feedback = 'down';
    render();
  } else if (t.dataset.reason) {
    const box = t.closest('.fbx');
    const i = Number(box.dataset.fbx);
    messages[i].reason = t.dataset.reason;
    box.querySelectorAll('[data-reason]').forEach(b => b.classList.toggle('on', b === t));
  } else if (t.dataset.fbsend) {
    const i = Number(t.dataset.fbsend);
    const box = t.closest('.fbx');
    feedback(i, false, messages[i].reason || 'other', box.querySelector('textarea').value.trim() || null);
    messages[i].feedback = 'down-sent';
    render();
  } else if (t.dataset.retry !== undefined) {
    if (state.busy) return;
    const i = Number(t.dataset.retry);
    const { question, choice } = messages[i].retry;
    messages.splice(i - 1, 2);
    ask(question, choice);
  } else if (t.id === 'newchat') {
    state.chats[state.lang] = { session: sessionFor(state.lang, true), messages: [] };
    render();
  } else if (t.id === 'reload') location.reload();
}

async function boot() {
  document.addEventListener('click', onClick);
  try {
    state.config = await call('/config');
  } catch (x) {
    state.lang = pickLang({ languages: Object.keys(TEXT) });
    staticText();
    document.title = T(x.status === 404 ? 'missing' : 'error');
    $('#wrap').innerHTML = `<section class="card"><h1>${esc(T(x.status === 404 ? 'missing' : x.status ? 'error' : 'net'))}</h1>${x.status === 404 ? '' : `<p><button type="button" class="btn" id="reload">${esc(T('retry'))}</button></p>`}</section>`;
    return;
  }
  state.lang = pickLang(state.config);
  applyTheme(state.config.color);
  $('#lang').onchange = e => { state.lang = e.target.value; localStorage.setItem('qa-lang', state.lang); render(); };
  const q = $('#q');
  q.addEventListener('input', () => { q.style.height = 'auto'; q.style.height = `${Math.min(132, q.scrollHeight)}px`; });
  q.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#form').requestSubmit(); } });
  $('#form').onsubmit = e => { e.preventDefault(); ask(q.value.trim()); };
  render();
}

if (typeof document !== 'undefined' && document.querySelector('#wrap')) boot();
