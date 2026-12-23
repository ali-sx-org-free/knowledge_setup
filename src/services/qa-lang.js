// 對外問答的語言（docs/design/public-qa.md §7.4）：外部的人選了哪種語言，頁面上看得到的每一段文字都只用那種語言。
//   繁體 ↔ 簡體：用 OpenCC 字典轉換（不需要模型），所以後台只填一種中文就夠。
//   中文 ↔ 英文：要有對應語言的文字（後台填，或用模型翻譯）；沒有時不拿別的語言頂替。
// 檢索時繁體和簡體先統一成同一種寫法再比較：用簡體提問也能找到繁體寫的資料，屏蔽詞換一種寫法也攔得住。
import { Converter } from 'opencc-js';
import ST from 'opencc-js/dict/STCharacters';

const toCn = Converter({ from: 'tw', to: 'cn' });
const toTw = Converter({ from: 'cn', to: 'tw' });
const HAN = /\p{Script=Han}/u;
const HAN_ALL = /\p{Script=Han}/gu;

// 只在簡體裡出現的字（繁體也用的「后、里、台、只」等不算）：整段都是繁體時不轉換，避免改掉原來就對的字
const SIMPLIFIED_ONLY = new Set(String(ST).split('|').map(x => x.split(' ')).filter(([from, ...to]) => from && !to.includes(from)).map(([from]) => from));
// OpenCC 的台灣用字把「台」一律寫成「臺」；本專案的繁體寫法是「平台、後台」，保持一致
const TAI = /臺/g;

const foldCache = new Map();
/** 統一寫法（逐字轉成簡體、小寫）：只用來比較，不用來顯示。逐字轉換，長度不變。 */
export function fold(text) {
  let out = '';
  for (const ch of String(text ?? '').toLowerCase()) {
    if (ch < '㐀') { out += ch; continue; }
    let v = foldCache.get(ch);
    if (v === undefined) { v = toCn(ch); foldCache.set(ch, v); }
    out += v;
  }
  return out;
}

export const hasHan = text => HAN.test(String(text ?? ''));
export const hanCount = text => (String(text ?? '').match(HAN_ALL) || []).length;
export const isZh = lang => String(lang || '').startsWith('zh');

/** 把中文文字轉成所選的寫法（zh-CN 全部簡體，zh-TW 全部繁體）；英文原樣返回。 */
export function toScript(text, lang) {
  const s = String(text ?? '');
  if (!s || !HAN.test(s)) return s;
  if (lang === 'zh-CN') return toCn(s);
  if (lang !== 'zh-TW') return s;
  return s.split('\n').map(line => ([...line].some(ch => SIMPLIFIED_ONLY.has(ch)) ? (/臺/.test(line) ? toTw(line) : toTw(line).replace(TAI, '台')) : line)).join('\n');
}

/**
 * 用 from 語言寫的文字能不能直接給 to 語言的人看：能就返回（中文按需要轉換寫法），不能返回 null。
 * 沒有漢字的內容（電話、郵箱、英文名稱）給英文頁面用沒問題；英文句子不能給中文頁面用，但電話、郵箱可以。
 */
export function textFor(text, from, to) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  if (isZh(to)) {
    if (from === to || isZh(from) || hasHan(s)) return toScript(s, to);
    return neutral(s) ? s : null;
  }
  return hasHan(s) ? null : s;
}

/** 沒有單詞的內容：電話、郵箱、網址、數字。 */
const neutral = s => !/[A-Za-z]{2,}/.test(s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, '').replace(/https?:\/\/\S+/gi, ''));

/** 一段答案是不是用所選的語言寫的（中文的繁簡由 toScript 保證，這裡只看中文和英文有沒有混）。 */
export function languageOk(text, lang, { strict = true } = {}) {
  const s = String(text ?? '');
  const han = hanCount(s);
  const words = (s.match(/[A-Za-z]{2,}/g) || []).length;
  if (isZh(lang)) return han > 0 || words < 3;
  if (strict) return han === 0;
  return han <= 8 && han < words;
}
