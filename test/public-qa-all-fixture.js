// 「全庫」問答的測試資料（docs/design/public-qa.md §16）：合成的採購文檔、草稿、帶長 SQL 的文檔、修改草稿和大 CSV，
// 以及一個照本宣科的假模型：只會從目錄裡按標題挑編號，再按讀到的材料回答，用來檢查系統給它看了什麼、怎麼處理它的輸出。
import assert from 'node:assert/strict';

export const LLM_ENV = { OPENROUTER_API_KEY: 'sk-or-test', OPENROUTER_BASE_URL: 'https://openrouter.test/api/v1', OPENROUTER_MODEL: 'test/model' };

export const SQL = `SELECT d.sku_id, d.warehouse_id,
       CEIL(GREATEST(d.avg_day_qty * (p.lead_days + p.safe_days)
            - s.available_qty - COALESCE(o.on_way_qty, 0), 0) / p.pack_qty) * p.pack_qty AS suggest_qty
  FROM demand_day_avg d
  JOIN purchase_param p ON p.sku_id = d.sku_id

  LEFT JOIN purchase_on_way o ON o.sku_id = d.sku_id  -- 採購在途
 WHERE d.stat_day = CURRENT_DATE - 1
${Array.from({ length: 24 }, (_, i) => `   AND p.flag_${String(i + 1).padStart(2, '0')} = 0  -- 第 ${i + 1} 個排除條件`).join('\n')}`;

const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body.data; };

/** 載入示例資料，再加採購的四篇文檔、一份修改草稿和一張 1,000 行的 CSV。返回各文檔的編號。 */
export async function purchaseFixture(s) {
  ok(await s.admin('POST', '/admin/api/seed'));
  const publish = async d => ok(await s.admin('POST', `/api/v1/docs/${d.id}/publish`, { etag: d.etag, note: '第一版' }));
  const doc = async (input, live = true) => { const d = ok(await s.admin('POST', '/api/v1/docs', { folder: '採購', owner: '示例團隊', ...input })); if (live) await publish(d); return d.id; };
  const flow = await doc({ title: '普通採購單流程', template: 'TPL-0001', summary: '普通採購單從建單到入庫的步驟', body: '## 概述\n\n說明普通採購單怎麼走。\n\n## 詳細說明\n\n1. 採購員選供應商和 SKU，系統帶出建議採購量。\n2. 採購主管審核，審核通過後推給供應商。\n3. 供應商確認交期並發貨。\n4. 倉庫收貨、質檢、上架，採購單變成「已入庫」。\n' });
  const qty = await doc({ title: '建議採購量計算邏輯', template: 'TPL-0001', summary: '採購單上的數量怎麼算出來', body: `## 概述\n\n日均銷量乘以備貨天數，減去可售庫存和採購在途，再按箱規向上取整。\n\n## 詳細說明\n\n每天凌晨跑一次，表 purchase_param 存備貨天數和箱規，可售庫存見 [[S-INV-0012]]。\n\n\`\`\`sql\n${SQL}\n\`\`\`\n` });
  const design = await doc({ title: '缺貨補貨設計', template: 'TPL-0002', summary: '缺貨時先調撥還是先採購', body: '## 背景\n\n倉庫缺貨時要人工判斷怎麼補。\n\n## 目標與非目標\n\n缺貨時自動選擇補貨方式。\n\n## 方案\n\n先看其他倉有沒有多餘庫存：有就建調撥單，沒有或不夠的部分才建採購單。兩張單都帶同一個補貨任務號，可以互相查到。\n\n## 數據與接口\n\n補貨任務號存在 replenish_task.task_no。\n' });
  const draft = await doc({ title: '採購退貨流程', template: 'TPL-0001', summary: '採購退貨怎麼走', body: '## 概述\n\n採購退貨先建退貨單，再通知供應商取貨。\n\n## 詳細說明\n\n待補。\n' }, false);
  // 已發布的流程另有一份還沒發布的修改
  const cur = ok(await s.admin('GET', `/api/v1/docs/${flow}`));
  ok(await s.admin('PUT', `/api/v1/docs/${flow}/draft`, { etag: cur.etag, body: cur.body.replace('採購主管審核', '採購主管和財務都要審核') }));
  const csv = ['單號,供應商,數量', ...Array.from({ length: 1000 }, (_, i) => `PO-${10001 + i},${i === 900 ? '南風五金' : `供應商${i}`},${i}`)].join('\n');
  const res = await fetch(`${s.base}/api/v1/files?name=${encodeURIComponent('採購單清單.csv')}&folder=${encodeURIComponent('採購')}&summary=${encodeURIComponent('最近的採購單')}`, { method: 'POST', headers: { 'content-type': 'text/csv', authorization: `Bearer ${(await s.keyFor('agent', 'contributor', 'csv')).secret}` }, body: csv });
  const file = ok({ status: res.status, body: await res.json() }).id;
  return { flow, qty, design, draft, sop: 'DOC-0002', caliber: 'DOC-0001', stock: 'S-INV-0012', file };
}

/**
 * 假模型。script：[{ when, read: [[標題…]…], answer(材料, 訊息) }]，按問題（改寫後的優先）對上第一條；
 * read 的每一項是一輪要讀的標題，編號只能從目錄裡找到；answer 返回要輸出的 JSON。
 * calls 記下每次收到的訊息；其他地址照常發出去。
 */
export function scriptedModel(script, { rewrite = q => q } = {}) {
  const calls = [];
  const reply = (body, out) => new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: typeof out === 'string' ? out : JSON.stringify(out) } }], usage: { total_tokens: 100 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, init) => {
    if (!String(url).startsWith('https://openrouter.test/')) return fetch(url, init);
    const body = JSON.parse(init.body);
    const [system, user] = body.messages;
    const input = JSON.parse(user.content);
    calls.push({ system: system.content, input, messages: body.messages });
    if (!input.materials) return reply(body, { question: rewrite(input.question) });
    const step = script.find(x => x.when.test(input.rewritten || input.question));
    assert.ok(step, `假模型沒有準備這個問題：${input.rewritten || input.question}`);
    const round = 3 - input.left;
    const titles = step.read?.[round];
    if (titles && input.left > 0) {
      const lines = system.content.split('\n');
      return reply(body, { read: titles.map(t => lines.find(l => l.split('｜').some(c => c === t || c.endsWith(`/${t}`)))?.split('｜')[0] || t) });
    }
    return reply(body, step.answer(Object.fromEntries(input.materials.map(m => [m.name + (m.status === '修改草稿' ? '（修改草稿）' : ''), m])), body.messages));
  };
  return { calls, fetchImpl };
}

const markOf = m => /\[\[CODE-\d+\]\]/.exec(m.text)[0];
export const FIVE_QUESTIONS = ['幫我查下某某採購單的採購流程', '幫我查下調撥單的流程', '請問採購單和調撥單是什麼關係', '採購單的量是怎麼算出來', '幫我查詢庫存情況'];
/** 上面 5 個問題，加上追問 SQL 和庫裡沒有的問題：只要材料齊全，假模型就能照著答。 */
export const FIVE = [
  { when: /採購單的採購流程|普通採購單/, read: [['普通採購單流程']], answer: m => ({ answered: true, answer: `普通採購單分四步：\n\n${m['普通採購單流程'].text.match(/^\d\. .+$/gm).join('\n')}`, sources: [m['普通採購單流程'].id], realtime: false }) },
  { when: /調撥單的流程/, read: [['跨倉調撥作業 SOP']], answer: m => ({ answered: true, answer: `這篇還是${m['跨倉調撥作業 SOP'].status}。調撥要先建調撥單，再出庫、在途、入庫。`, sources: [m['跨倉調撥作業 SOP'].id] }) },
  { when: /什麼關係/, read: [['缺貨補貨設計'], ['普通採購單流程', '跨倉調撥作業 SOP']], answer: m => ({ answered: true, answer: `缺貨時先建調撥單，不夠的部分才建採購單，兩張單用同一個補貨任務號（${/replenish_task\.task_no/.exec(m['缺貨補貨設計'].text)[0]}）連起來。`, sources: [m['缺貨補貨設計'].id] }) },
  { when: /SQL/, read: [['建議採購量計算邏輯']], answer: m => ({ answered: true, answer: `這是算建議採購量的 SQL：\n${markOf(m['建議採購量計算邏輯'])}\n備貨天數在 purchase_param。`, sources: [m['建議採購量計算邏輯'].id] }) },
  { when: /怎麼算出來/, read: [['建議採購量計算邏輯']], answer: m => ({ answered: true, answer: '日均銷量乘以備貨天數，減去可售庫存和採購在途，再按箱規向上取整。', sources: [m['建議採購量計算邏輯'].id] }) },
  { when: /庫存情況/, read: [['可售庫存', '庫存口徑定義']], answer: m => ({ answered: true, answer: `這裡查不到現在的數。可售庫存在 ${/[a-z_]+\.[a-z_]+\.[a-z_]+/.exec(m['可售庫存'].text)[0]} 裡查。`, sources: [m['可售庫存'].id], realtime: true }) },
  { when: /年假/, answer: () => ({ answered: false, answer: '知識庫裡沒有找到能回答這個問題的內容。目錄裡都是庫存和採購的資料。', sources: [] }) }
];
