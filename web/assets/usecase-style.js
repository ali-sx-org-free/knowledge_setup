// 用例頁的兩種風格（docs/design/usecase-style.md）：原版 classic（usecase-classic.js）、新版 new（usecase-view.js）。
// 這裡只有純函數：一篇用例預設用哪一種，讀者選過以後怎麼記。頁面和測試共用。

/** 新版上正式服務器的時間（v0.17.0）：在這之前建立的用例是「舊用例」。 */
export const NEW_SINCE = '2026-12-24T05:17:14Z';
export const STYLES = ['classic', 'new'];

/**
 * 預設風格。d 是文檔（createdAt、usecase）：
 * 寫了場景的用新版，因為原版畫不出一次次請求；其他的按建立時間，舊用例用原版。沒有建立時間的（直接在 Git 裡寫的舊檔案）當作舊用例。
 * 按正在顯示的那一份內容判斷，所以已發布版本和修訂草稿可以不同。
 */
export function defaultStyle(d) {
  if (d?.usecase?.scenarios?.length) return 'new';
  return Date.parse(d?.createdAt || '') >= Date.parse(NEW_SINCE) ? 'new' : 'classic';
}

/** 現在用哪一種：地址裡帶走法（?way=，只有新版有）的先算，其次是讀者選過的，最後是預設。chosen 是個人偏好 { 文檔編號: 風格 }。 */
export function styleOf(d, { chosen = {}, way = null } = {}) {
  if (way) return 'new';
  return STYLES.includes(chosen?.[d?.id]) ? chosen[d.id] : defaultStyle(d);
}
