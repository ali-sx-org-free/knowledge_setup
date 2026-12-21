// 父子用例聯審的測試資料（docs/design/usecase-review.md）：虛構的展廳預約業務，系統、編號和內容都是合成的。
// 七個用例、一篇聯審文檔；C1 有 v1（四步，第一步「核對團體人數」）和 v2（五步，第一步「接收占位請求」）。
import assert from 'node:assert/strict';

const ok = (r, status = [200, 201]) => {
  assert.ok((Array.isArray(status) ? status : [status]).includes(r.status), JSON.stringify(r.body));
  return r.body.data;
};

const FIELDS = (actor, entry, trigger, goal, result) => ({ actor, entry, trigger, goal, result });

/** C1 名額管理·保留名額 v1：預約服務自己核對人數、發起請求，名額服務再生成事件和保留名額。 */
const c1v1 = S => `## 概述

名額服務為預約保留名額（v1：前兩步仍在預約服務裡）。

## 主路徑

1. [[${S.book}]]：核對團體人數〈推測〉
2. [[${S.book}]]：發起占位請求〈推測〉
3. [[${S.quota}]]：生成占位事件〈推測〉
   - 經：http POST /quota/v1/holds，從 [[${S.book}]]
4. [[${S.quota}]]：保留名額〈推測〉

## 分支

### 2a 調用失敗（從第 2 步）

1. [[${S.book}]]：若調用失敗，返回異常〈推測〉

## 規則與約束

- 同一預約只保留一次名額。

## 已知未知

- 占位事件是否重發：未收錄。
`;

/** C1 v2：五步，全部由名額服務執行；名額不足時返回失敗。 */
const c1v2 = S => `## 概述

名額服務接收占位請求、校驗並保留名額，把結果交回調用方。

## 主路徑

1. [[${S.quota}]]：接收占位請求〈推測〉
   - 經：http POST /quota/v1/holds，從 [[${S.book}]]
2. [[${S.quota}]]：校驗可用名額〈推測〉
3. [[${S.quota}]]：生成占位事件〈推測〉
4. [[${S.quota}]]：扣減可用名額，增加已保留名額〈推測〉
   - 說明：按本次請求的人數占位。
5. [[${S.quota}]]：返回占位結果〈推測〉

## 分支

### 2a 名額不足時返回失敗（從第 2 步）

1. [[${S.quota}]]：若名額不足，返回失敗並結束本次占位〈推測〉

## 規則與約束

- 同一預約只保留一次名額。
- 名額不足時不得部分保留。

## 已知未知

- 占位的有效期由誰設定：未收錄。
`;

const c2 = S => `## 概述

到場時核銷保留的名額。

## 主路徑

1. [[${S.quota}]]：接收核銷請求〈推測〉
   - 經：http POST /quota/v1/redeem，從 [[${S.gate}]]
2. [[${S.quota}]]：核對占位記錄〈推測〉
3. [[${S.quota}]]：扣減已保留名額〈推測〉
4. [[${S.quota}]]：返回核銷結果〈推測〉

## 分支

### 2a 沒有占位記錄（從第 2 步）

1. [[${S.quota}]]：返回未預約〈推測〉
`;

const c3 = S => `## 概述

取消預約時釋放名額，部分取消和全部取消各走一個分支。

## 主路徑

1. [[${S.quota}]]：接收釋放請求〈推測〉
   - 經：http POST /quota/v1/release，從 [[${S.book}]]
2. [[${S.quota}]]：核對占位記錄〈推測〉
3. [[${S.quota}]]：計算釋放數量〈推測〉
4. [[${S.quota}]]：返回釋放結果〈推測〉

## 分支

### 3a 部分釋放（從第 3 步）

1. [[${S.quota}]]：按取消人數釋放對應名額〈推測〉
2. [[${S.quota}]]：保留剩餘名額〈推測〉

### 3b 全部釋放（從第 3 步）

1. [[${S.quota}]]：釋放全部已保留名額〈推測〉
2. [[${S.quota}]]：關閉占位記錄〈推測〉
`;

const steps = (S, list) => list.map((x, i) => `${i + 1}. [[${S.book}]]：${x}〈推測〉`).join('\n');
const call = (n, id, text, S, through, note) => `${n}. [[${id}]]：${text}
   - 經：http POST ${through}，從 [[${S.book}]]${note ? `
   - 說明：${note}` : ''}`;

const p12 = (S, c1, { group, version = 1 }) => `## 概述

${group ? '團體' : '個人'}預約提交申請：預約服務準備好占位請求後調用保留名額，再核對結果。

## 主路徑

${steps(S, ['接收預約申請', '校驗預約時段', '校驗參觀者資料', '讀取展廳開放設定', '計算應占名額', '記錄申請草稿', group ? '核對團體人數' : '核對參觀者人數', '組裝占位請求'])}
${call(9, c1, '申請保留名額', S, '/quota/v1/holds', group ? `本次申請 3 個名額。預約服務負責取人數並調用，名額服務接收請求後占位。${version > 1 ? '（第 ' + version + ' 版）' : ''}` : '預約服務帶上參觀者人數調用保留名額。')}
10. [[${S.book}]]：核對占位結果〈推測〉

## 規則與約束

- 占位失敗時不得確認預約。
`;

const p3 = (S, c2id) => `## 概述

參觀者到場簽到，閘機核銷名額。

## 主路徑

1. [[${S.gate}]]：掃描預約碼〈推測〉
2. [[${S.gate}]]：讀取預約〈推測〉
3. [[${S.gate}]]：校驗入館時段〈推測〉
4. [[${S.gate}]]：校驗證件〈推測〉
5. [[${S.gate}]]：組裝核銷請求〈推測〉
6. [[${c2id}]]：核銷名額
   - 經：http POST /quota/v1/redeem，從 [[${S.gate}]]
7. [[${S.gate}]]：放行〈推測〉
`;

const p4 = (S, c3id) => `## 概述

取消預約：全部取消走主路徑，部分取消走分支 1a。

## 主路徑

${steps(S, ['接收取消申請', '讀取預約', '校驗取消時限', '計算退款', '記錄取消原因', '組裝釋放請求'])}
${call(7, c3id, '釋放全部名額', S, '/quota/v1/release')}
8. [[${S.book}]]：關閉預約〈推測〉

## 分支

### 1a 部分取消（從第 1 步）

1. [[${S.book}]]：選擇取消的參觀者〈推測〉
2. [[${S.book}]]：重算應占名額〈推測〉
3. [[${S.book}]]：組裝部分釋放請求〈推測〉
${call(4, c3id, '釋放部分名額', S, '/quota/v1/release')}
5. [[${S.book}]]：更新預約人數〈推測〉
`;

/** 聯審文檔的配置：七個用例、五處調用。 */
export const reviewConfig = ids => ({
  schema: 1,
  scenes: [
    { key: 'single', label: '個人預約', parent: ids.P1, path: 'main', step: 9, child: ids.C1 },
    { key: 'group', label: '團體預約', parent: ids.P2, path: 'main', step: 9, child: ids.C1 },
    { key: 'checkin', label: '到場簽到', parent: ids.P3, path: 'main', step: 6, child: ids.C2 },
    { key: 'partial', label: '部分取消', parent: ids.P4, path: '1a', step: 4, child: ids.C3, childBranch: '3a' },
    { key: 'cancel', label: '全部取消', parent: ids.P4, path: 'main', step: 7, child: ids.C3, childBranch: '3b' }
  ]
});
export const reviewBody = ids => `## 概述

展廳預約的父子用例聯審：五個場景、七個用例。示例為虛構數據。

## 詳細說明

\`\`\`uc-review
${JSON.stringify(reviewConfig(ids))}
\`\`\`

切換場景看調用前的準備、子用例的步驟和返回後的檢查；切換子版本核對兩邊是否重複做了同一件事。
`;

/**
 * 建立測試資料。call 是有發布權限的身份（後台管理員）。返回 { S, ids, review }。
 * c1Draft：C1 停在 v2 草稿（否則 v2 已發布）；p2Draft：P2 發布兩版後再留一份 v3 草稿（截圖用）；publishReview：聯審文檔是否發布。
 */
export async function buildReviewFixture(call, { c1Draft = true, p2Draft = false, publishReview = true } = {}) {
  const S = {};
  for (const [k, name] of [['book', '預約服務'], ['quota', '名額服務'], ['gate', '入館閘機']]) {
    S[k] = ok(await call('POST', '/api/v1/subjects', { name, type: '系統', domain: 'ORD', definition: `${name}（虛構示例）` })).id;
  }
  const create = async (title, fields, body) => ok(await call('POST', '/api/v1/usecases', { title, folder: '示例/展廳預約', summary: `${title}（虛構示例）`, fields, body }), 201).id;
  const publish = async (id, note = '第一版') => ok(await call('POST', `/api/v1/docs/${id}/publish`, { note }));
  const revise = async (id, body, { publishIt = true, major = false } = {}) => {
    const d = ok(await call('GET', `/api/v1/docs/${id}`));
    ok(await call('PUT', `/api/v1/docs/${id}/draft`, { etag: d.etag, body }));
    if (publishIt) await publish(id, major ? '重大修訂' : '小修');
  };
  const ids = {};
  const sub = (t, r) => FIELDS('上層用例（預約服務）', '子流程', '預約服務發起請求', t, r);
  ids.C1 = await create('名額管理·保留名額', sub('為預約保留名額', '返回占位結果'), c1v1(S));
  ids.C2 = await create('名額管理·核銷名額', sub('到場核銷名額', '返回核銷結果'), c2(S));
  ids.C3 = await create('名額管理·釋放名額', sub('取消時釋放名額', '返回釋放結果'), c3(S));
  for (const id of [ids.C1, ids.C2, ids.C3]) await publish(id);
  const top = (t, r) => FIELDS('參觀者（經預約小程序）', '接口', 'POST /booking/v1/requests', t, r);
  ids.P1 = await create('個人預約·提交申請', top('個人預約展廳', '預約成功並保留名額'), p12(S, ids.C1, { group: false }));
  ids.P2 = await create('團體預約·提交申請', top('團體預約展廳', '預約成功並保留名額'), p12(S, ids.C1, { group: true }));
  ids.P3 = await create('到場簽到', FIELDS('參觀者', '接口', 'POST /gate/v1/checkin', '入館', '核銷名額並放行'), p3(S, ids.C2));
  ids.P4 = await create('取消預約', top('取消預約', '釋放名額並關閉預約'), p4(S, ids.C3));
  for (const id of [ids.P1, ids.P2, ids.P3, ids.P4]) await publish(id);
  await revise(ids.C1, c1v2(S), { publishIt: !c1Draft, major: true });
  if (p2Draft) {
    await revise(ids.P2, p12(S, ids.C1, { group: true, version: 2 }));
    await revise(ids.P2, p12(S, ids.C1, { group: true, version: 3 }), { publishIt: false });
  }
  const review = ok(await call('POST', '/api/v1/docs', { title: '展廳預約·父子用例聯審', folder: '示例/展廳預約', summary: '展廳預約的五個場景、七個用例：父子用例聯審（虛構示例）。', body: reviewBody(ids), subjects: [S.book, S.quota] }), 201).id;
  if (publishReview) await publish(review);
  return { S, ids, review };
}
