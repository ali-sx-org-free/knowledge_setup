// 後台「對外問答」各分頁共用的東西：狀態的說法、保存、模型狀態條、答案排版。
// 狀態、結果、知識種類是 API 的值（繁體原文），顯示時一律經 t() 翻譯，不直接把值寫到頁面上。
import { esc, toast, modal, patch, pill, fmtTime } from './core.js';
import { t, tk } from './i18n.js';

export const API = '/api/v1/qa-services';
export const Q = { C: null, ME: null };
export const can = s => !!Q.ME?.scopes?.includes(s);

export const STATUS = { 草稿: [tk('草稿'), ''], 上線: [tk('上線'), 'green'], 暫停: [tk('暫停'), 'amber'] };
// 內容的狀態：[說法, 顏色, 說明]
export const STATE = {
  待確認: [tk('待批准'), 'amber', tk('挑進來了，但還沒有人看過。批准前不會用來回答。')],
  使用中: [tk('可以回答'), 'green', tk('批准過了，正在用來回答外部的問題。內容改了新版本，會自動用新的。')],
  暫停使用: [tk('有問題，已停用'), 'red', tk('批准過，但後來的版本裡出現了不能給外部看的東西，已經自動停用。改好原文會自動恢復。')],
  不會用到: [tk('用不上'), '', tk('在清單裡，但不會用來回答：可能是你設為不公開、還沒發布，或沒有能公開的內容。')]
};
export const RESULT = { 已回答: [tk('已回答'), 'green'], 答不了: [tk('答不了'), 'amber'], 被攔截: [tk('被攔截'), 'red'], 問實時數據: [tk('問實時數據'), 'blue'], 多義: [tk('反問意思'), 'blue'], 超限: [tk('超過次數'), ''] };
export const KIND = { doc: tk('qa|文檔'), subject: tk('主體') };
export const LANGS = [['zh-TW', '繁體中文'], ['zh-CN', '简体中文'], ['en', 'English']];
export const langName = k => LANGS.find(([x]) => x === k)?.[1] || k || '—';
export const FEEDBACK_REASON = { not_answered: tk('沒回答我的問題'), unclear: tk('看不懂'), wrong: tk('內容不對'), other: tk('其他') };

export const sp = (map, k) => (map[k] ? pill(t(map[k][0]), map[k][1]) : pill(k));
export const splitList = v => String(v || '').split(/[\n,，、]+/).map(s => s.trim()).filter(Boolean);
export const splitLines = v => String(v || '').split('\n').map(s => s.trim()).filter(Boolean);
export const joinList = list => list.join(t('、'));
// 引用的名稱：引號和書名號按介面語言
export const quote = x => t('「{text}」', { text: x });
export const docRef = (title, section) => t('《{title}》', { title }) + (section ? ` ${section}` : '');
export const lead = text => `<p class="qa-lead">${esc(text)}</p>`;

/** 對外答案的簡單排版：和對外頁面一樣只認段落、列表、粗體和服務端放進來的代碼原文，不出鏈接。 */
export function renderPublicAnswer(text) {
  const out = [];
  const codes = [];
  const plain = String(text || '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/^``` (.+)\n([\s\S]*?)\n```$/gm, (m, from, code) => `\n\n\u0000${codes.push({ from, code }) - 1}\n\n`);
  const inline = s => esc(s).replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  for (const block of plain.split(/\n{2,}/)) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines[0]?.[0] === '\u0000') {
      const c = codes[Number(lines[0].slice(1))];
      out.push(`<small class="muted">${esc(c.from)}</small><pre class="source">${esc(c.code)}</pre>`);
      continue;
    }
    let list = null;
    let para = [];
    const flushPara = () => { if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; };
    const flushList = () => { if (list) out.push(`<${list.tag}${list.start > 1 ? ` start="${list.start}"` : ''}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; };
    for (const l of lines) {
      const ol = /^\d+[.、)]\s*(.+)$/.exec(l);
      const ul = /^[-*·•]\s+(.+)$/.exec(l);
      if (ol || ul) {
        flushPara();
        const tg = ol ? 'ol' : 'ul';
        if (list && list.tag !== tg) flushList();
        list ||= { tag: tg, items: [], start: codes.length && ol ? parseInt(l, 10) : 1 };
        list.items.push((ol || ul)[1]);
      } else { flushList(); para.push(l); }
    }
    flushPara();
    flushList();
  }
  return out.join('');
}

/** PATCH 服務設定：附讀到的 etag；別人先改了（409 stale_service）時提示重新載入。 */
export async function save(st, body, extra = {}) {
  try {
    const r = await patch(`${API}/${st.svc.id}`, { ...body, etag: st.svc.etag, ...extra });
    st.svc = r.data;
    toast(r.changed?.length ? t('已保存') : t('沒有變化'));
    return r;
  } catch (err) {
    if (err.code === 'stale_service') { toast(t('這個服務剛被別人改過：已重新載入，請再改一次'), 6000); Q.C.render(); return null; }
    if (err.code === 'slug_change_needs_confirm') {
      return new Promise(resolve => modal(t('修改鏈接名'), `<p class="notice warn">${esc(t('這個服務上線過：改鏈接名後，舊鏈接會失效，已分享出去的地址打不開。確定要改嗎？'))}</p>`, { label: t('確定修改'), run: async () => resolve(await save(st, body, { confirmSlug: true })) }));
    }
    throw err;
  }
}

/** 這個答案是怎麼來的：用了哪個模型；沒用模型時寫明原因。 */
export function composerText(c) {
  if (!c) return '—';
  if (c.reason === 'model_error' && c.type === 'rule') return t('調用模型 {model} 失敗：{error}', { model: c.model || t('模型'), error: c.error || t('原因不明') });
  if (c.type === 'openrouter') return t('模型 {model}', { model: c.model });
  const lang = c.language ? t('；資料不是這種語言，沒有模型就翻譯不了，所以答不了') : '';
  if (c.type === 'template') return (c.fallback ? t('沒用到模型：調用 {model} 失敗，改用規則摘錄（{error}）', { model: c.model || t('模型'), error: c.error || t('原因不明') }) : t('沒用到模型：還沒填 API Key，用規則摘錄')) + lang;
  if (c.reason === 'greeting') return t('打招呼或道謝：固定回覆，不需要模型');
  if (c.reason === 'realtime') return t('問的是實時數字，這裡查不到：固定回覆，不需要模型');
  if (c.reason === 'ambiguous') return t('說法有幾個意思：先反問，不需要模型');
  if (c.reason === 'empty_scope') return t('沒用到模型：開放範圍裡沒有可以回答的內容，固定回覆「答不了」');
  if (c.reason === 'no_material') return c.error ? t('沒用到模型：按字面沒找到相關內容，請模型幫忙找時又失敗了（{error}）', { error: c.error }) : t('開放範圍裡沒找到相關內容，固定回覆「答不了」（不讓模型憑空回答）');
  return t('固定回覆，沒有調用模型');
}

/** 現在實際用什麼回答：一句話加原因。compact 用在試問、概覽等分頁。 */
export function engineHtml(e, { action = '', here = false } = {}) {
  const from = e.modelFrom === 'service' ? t('這個服務自己指定的') : t('設定 › 自然語言 裡的模型');
  const when = e.last ? fmtTime(e.last.at) : '';
  const V = {
    ok: ['green', t('正在用模型 {model}', { model: e.last?.model || e.model }), t('{from}。最近一次調用成功：{time}', { from, time: when })],
    untested: ['blue', t('會用模型 {model}，但還沒有調用過', { model: e.model }), here ? t('{from}。按「測試模型」確認它真的能用', { from }) : t('{from}。到「回答與模型」按「測試模型」，確認它真的能用', { from })],
    failing: ['red', t('現在沒用到模型：{model} 調用失敗', { model: e.last?.model || e.model }), t('答案改由規則直接摘錄資料。{time} 的錯誤：{error}', { time: when, error: e.last?.error || '' })],
    off: ['amber', t('現在沒用到模型：還沒填 API Key'), t('答案由規則直接摘錄資料：語句生硬、不支持追問，也不能用英文回答中文資料。')]
  };
  // 「全庫」沒有規則可以頂替：模型不能用就答不了
  if (e.all) Object.assign(V, {
    failing: ['red', t('現在答不了：{model} 調用失敗', { model: e.last?.model || e.model }), t('{time} 的錯誤：{error}', { time: when, error: e.last?.error || '' })],
    off: ['amber', t('現在答不了：還沒填 API Key'), t('「全庫」要用模型找資料和回答。')]
  });
  const [color, title, text] = V[e.state] || V.untested;
  const n = e.recent || {};
  const total = (n.model || 0) + (n.failed || 0) + (n.template || 0) + (n.none || 0);
  const parts = [[n.model, t('{n} 個由模型回答', { n: n.model })], [n.failed, t('{n} 個模型失敗、改用規則', { n: n.failed })], [n.template, t('{n} 個沒有模型、用規則', { n: n.template })], [n.none, t('{n} 個不需要模型（沒有內容可答，或固定回覆）', { n: n.none })]].filter(([x]) => x).map(([, x]) => x);
  const recent = total ? `<small>${esc(t('近 7 天外部問了 {total} 個問題：{list}', { total, list: joinList(parts) }))}</small>` : '';
  const link = Q.ME?.isAdmin && (['off', 'failing'].includes(e.state)) ? `<a class="button" href="#llm">${esc(t('去設定模型'))}</a>` : '';
  return `<div class="qa-engine ${color}"><div><strong>${esc(title)}</strong><p>${esc(text)}</p>${recent}</div><div class="actions">${link}${action}</div></div>`;
}
