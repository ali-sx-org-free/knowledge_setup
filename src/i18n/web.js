// 用介面的字典翻譯：服務端畫的時序圖（GET /usecases/{id}/sequence）和頁面用同一個畫圖函數、同一份字典，文字才會一樣。
// 用法和 web/assets/i18n.js 的 t() 相同；不讀瀏覽器狀態，語言由調用方給。
import zhCN from '../../web/assets/locales/zh-CN.js';
import en from '../../web/assets/locales/en.js';

const DICTS = { 'zh-CN': zhCN, en };

export const webT = locale => {
  const dict = DICTS[locale] || null;
  return (key, params) => {
    let s = dict && Object.hasOwn(dict, key) ? dict[key] : key.replace(/^[a-z]+\|/, '');
    if (s && typeof s === 'object') s = params?.n === 1 && s.one ? s.one : s.other;
    return params ? s.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(params, k) ? String(params[k] ?? '') : m)) : s;
  };
};
