// 對外頁面上的文字（docs/design/public-qa.md §7.4）：每一種語言各取各的，不混用。
// 設定裡頂層的 page.* 是預設語言的文字；其他語言放在 page.translations[語言]。取某種語言的一段文字：
//   ① 那種語言自己填的 → ② 預設語言的文字能直接用或能轉換繁簡 → ③ 內置的說法（歡迎語、免責聲明、三句固定回覆）→ ④ 沒有。
// 標題和聯繫方式沒有內置說法：缺了，這種語言就「還沒準備好」，對外頁面不提供它，後台寫明缺什麼。
import { QA_LANGS, LEGACY_DISCLAIMER, PAGE_TEXT_FIELDS, REPLY_FIELDS } from '../store/qa-services.js';
import { textFor, isZh } from './qa-lang.js';

const BUILTIN = {
  'zh-TW': { welcome: '你好！有什麼可以幫你？', disclaimer: '回答由 AI 根據公開資料整理，僅供參考。', thanks: '不客氣，有其他問題可以繼續問。' },
  'zh-CN': { welcome: '你好！有什么可以帮你？', disclaimer: '回答由 AI 根据公开资料整理，仅供参考。', thanks: '不客气，有其他问题可以继续问。' },
  en: { welcome: 'Hello! How can I help?', disclaimer: 'Answers are written by AI from published material and are for reference only.', thanks: 'You\'re welcome. Feel free to ask anything else.' }
};
// 「全庫」服務讀的是內部資料，還有草稿：聲明不說「公開資料」
const ALL_DISCLAIMER = { 'zh-TW': '回答由 AI 根據知識庫整理，重要的決定請核對原文。', 'zh-CN': '回答由 AI 根据知识库整理，重要的决定请核对原文。', en: 'Answers are written by AI from the knowledge base. Check the original before any important decision.' };
export const builtinTexts = lang => BUILTIN[lang] || BUILTIN['zh-TW'];

const given = v => (Array.isArray(v) ? v.length > 0 : typeof v === 'string' && v.trim() !== '');

/** 一個欄位的原文：頂層是預設語言，三句固定回覆的預設語言放在 prompt 裡。 */
function sourceOfField(svc, field, prompt) {
  const p = svc.page || {};
  if (REPLY_FIELDS.includes(field)) return (prompt || svc.prompt || {})[field] || '';
  if (field === 'title') return p.title || svc.name || '';
  if (field === 'disclaimer') return p.disclaimer === LEGACY_DISCLAIMER ? '' : p.disclaimer || '';
  return p[field] || (field === 'suggestions' ? [] : '');
}

/** 一個欄位在某種語言下的文字。from：own 自己填的、default 預設語言的原文、converted 由另一種中文轉換、builtin 內置、missing 沒有、empty 本來就沒填。 */
export function fieldText(svc, field, lang, prompt = null) {
  const def = svc.page?.defaultLanguage || 'zh-TW';
  const list = field === 'suggestions';
  const conv = (value, from) => {
    if (!list) return textFor(value, from, lang);
    const out = value.map(x => textFor(x, from, lang));
    return out.some(x => x === null) ? null : out;
  };
  const tr = svc.page?.translations || {};
  if (lang !== def && given(tr[lang]?.[field])) return { value: conv(tr[lang][field], lang) ?? tr[lang][field], from: 'own' };
  const src = sourceOfField(svc, field, prompt);
  if (given(src)) {
    const v = conv(src, def);
    if (v !== null) return { value: v, from: lang === def ? 'default' : isZh(def) && isZh(lang) ? 'converted' : 'default' };
  }
  // 預設語言是英文、只有另一種中文填了：用它轉換
  if (isZh(lang)) {
    const other = lang === 'zh-TW' ? 'zh-CN' : 'zh-TW';
    if (other !== def && given(tr[other]?.[field])) return { value: conv(tr[other][field], other), from: 'converted' };
  }
  if (field === 'disclaimer' && svc.scope?.all) return { value: ALL_DISCLAIMER[lang], from: 'builtin' };
  if (builtinTexts(lang)[field]) return { value: builtinTexts(lang)[field], from: 'builtin' };
  if (!given(src) || REPLY_FIELDS.includes(field)) return { value: list ? [] : '', from: REPLY_FIELDS.includes(field) ? 'builtin' : 'empty' };
  return { value: list ? [] : '', from: 'missing' };
}

/** 某種語言的全部頁面文字；missing 列出缺的欄位；ready 表示可以提供給外部的人選。 */
export function pageTexts(svc, lang, prompt = null) {
  const out = { from: {}, missing: [] };
  for (const f of [...PAGE_TEXT_FIELDS, ...REPLY_FIELDS]) {
    const { value, from } = fieldText(svc, f, lang, prompt);
    out[f] = value;
    out.from[f] = from;
    if (from === 'missing') out.missing.push(f);
  }
  out.ready = !out.missing.includes('title') && !out.missing.includes('contact');
  return out;
}

/** 對外頁面實際提供的語言：開了而且準備好的；至少有預設語言。 */
export function readyLanguages(svc) {
  const on = QA_LANGS.filter(l => svc.page.languages.includes(l));
  const ready = on.filter(l => l === svc.page.defaultLanguage || pageTexts(svc, l).ready);
  return ready.length ? ready : [svc.page.defaultLanguage];
}

/** 對外頁面用的語言：不提供的語言退回預設語言。 */
export const visitorLang = (svc, lang) => (readyLanguages(svc).includes(lang) ? lang : svc.page.defaultLanguage);

/** 每種語言的狀態（後台「頁面文字」分頁和 API 用）。 */
export const languageStatus = svc => Object.fromEntries(QA_LANGS.map(l => {
  const x = pageTexts(svc, l);
  const enabled = svc.page.languages.includes(l);
  return [l, { enabled, ready: enabled && (x.ready || l === svc.page.defaultLanguage), offered: readyLanguages(svc).includes(l) && enabled, missing: x.missing, from: x.from, texts: Object.fromEntries([...PAGE_TEXT_FIELDS, ...REPLY_FIELDS].map(f => [f, x[f]])) }];
}));

/** 某種語言要給外部看的聯繫方式；沒有對應語言的寫法時不給（不拿別的語言頂替）。 */
export const contactFor = (svc, lang) => fieldText(svc, 'contact', visitorLang(svc, lang)).value || null;
