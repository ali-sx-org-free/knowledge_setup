// 用例頁連續閱讀的測試資料（docs/design/usecase-reading.md）：虛構的「雙方確認的申請」，系統、接口和內容都是合成的。
// 主用例有 7 個場景，第一個場景分四次請求完成，兩次超時任務一次被忽略、一次讓業務完結；另有一篇只有一次請求的短用例。
import assert from 'node:assert/strict';

const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body.data; };
const http = (through, from) => ({ type: 'http', through, from });
const job = { type: 'job', through: 'checkWaitDeadline', from: '排程平台' };

const APPLY = { name: '甲方提交申請', via: http('POST /apply/v1/requests', '甲方'), steps: ['1', '2'], result: '已受理，附申請編號', state: '等待乙方確認' };
const FILL = { name: '乙方補充資訊', time: '20 分鐘後', via: http('POST /apply/v1/supplements', '乙方'), steps: ['3', '3a.1', '2'], result: '已收到補充資訊', state: '等待甲方確認' };
const STALE = { name: '乙方之前的超時任務觸發', time: '滿 30 分鐘', via: job, steps: ['3', '3b.1'], result: '現在等的是甲方，忽略舊任務', state: '等待甲方確認' };
const EXPIRE = { name: '甲方的超時任務觸發', time: '再過 20 分鐘', via: job, steps: ['3', '4', '5'], result: '當前等待已到期，處理完成', state: '逾期關閉', done: true };
const CONFIRM = { name: '甲方確認', time: '10 分鐘後', via: http('POST /apply/v1/confirmations', '甲方'), steps: ['3', '3c.1', '3c.2'], result: '確認已保存', state: '已生效', done: true };
const CANCEL = { name: '甲方撤回', time: '5 分鐘後', via: http('POST /apply/v1/withdrawals', '甲方'), steps: ['3', '3d.1'], result: '已撤回', state: '已撤回', done: true };

export const SCENARIOS = [
  { name: '兩次超時：先忽略，後關閉', note: '乙方按時補充了資訊，甲方卻一直沒有確認。兩次超時任務走同一個入口，結果不同。', requests: [APPLY, FILL, STALE, EXPIRE] },
  { name: '雙方按時確認', requests: [APPLY, FILL, CONFIRM] },
  { name: '乙方一直沒有回應', requests: [APPLY, { ...EXPIRE, name: '乙方的超時任務觸發', time: '30 分鐘後' }] },
  { name: '甲方中途撤回申請', requests: [APPLY, FILL, CANCEL] },
  { name: '乙方重複提交補充資訊', requests: [APPLY, FILL, { ...FILL, name: '乙方再次補充資訊', time: '1 分鐘後' }, CONFIRM] },
  { name: '甲方趕在到期前確認', requests: [APPLY, FILL, STALE, CONFIRM, { ...STALE, name: '甲方的超時任務觸發', time: '再過 10 分鐘', result: '申請已生效，不用處理', state: '已生效', done: true }] },
  { name: '提交後立刻撤回', requests: [APPLY, CANCEL] }
];

/** 建好主體和三篇用例，全部發布。返回 { main, child, short, systems }。 */
export async function readingFixture(s) {
  const subject = async (name, type = '系統') => ok(await s.admin('POST', '/api/v1/subjects', { name, type, domain: 'ORD', definition: `${name}（測試用，虛構）`, owner: '示例團隊' })).id;
  const apply = await subject('申請服務');
  const wait = await subject('等待服務');
  const notify = await subject('通知服務');
  const form = await subject('申請單', '業務對象');
  const code = (repo, file, symbol) => [`code://${repo}/src/main/java/com/example/${file}.java#${file}.${symbol}`];
  for (const name of ['apply-service', 'wait-service', 'notify-service']) ok(await s.admin('PUT', `/api/v1/code/repos/${name}`, { url: `https://git.example.com/demo/${name}` }));
  const make = async (input, withUsecases) => {
    const d = ok(await s.admin('POST', '/api/v1/usecases', { domain: 'ORD', ...input }));
    ok(await s.admin('POST', `/api/v1/docs/${d.id}/publish`, { etag: d.etag, note: '第一版', ...(withUsecases ? { withUsecases } : {}) }));
    return d.id;
  };
  const child = await make({
    title: '登記等待並通知對方', summary: '記下現在等哪一方、等到什麼時候，並通知這一方。',
    fields: { actor: '申請服務', entry: '接口', trigger: 'POST /wait/v1/waits', goal: '讓對方知道輪到自己', result: '等待已登記，對方收到通知' },
    overview: '記下現在等哪一方、等到什麼時候，建立一個超時任務，再通知這一方。',
    paths: [
      { steps: [
        { system: wait, text: '登記現在等哪一方、等到什麼時候', via: http('POST /wait/v1/waits', apply), code: code('wait-service', 'WaitService', 'open'), writes: [form] },
        { system: wait, text: '建立超時任務，到期時回來檢查', code: code('wait-service', 'WaitService', 'schedule') },
        { system: notify, text: '通知要處理的一方', via: { type: 'rpc', through: 'NotifyApi.send', from: wait }, code: code('notify-service', 'NotifyApi', 'send') }
      ] },
      { id: '3a', name: '通知失敗', from: 3, then: 'end', steps: [{ system: notify, text: '記下失敗，稍後重發；等待照樣有效', code: code('notify-service', 'NotifyApi', 'retry') }] }
    ]
  });
  const main = await make({
    title: '處理需要雙方確認的申請', summary: '甲方提交申請，乙方補充資訊，再由甲方確認；任何一方超時都由定時任務處理。',
    fields: { actor: '甲方、乙方、排程平台', entry: '接口', trigger: 'POST /apply/v1/requests', goal: '在期限內得到雙方確認', result: '申請單為「已生效」、「已撤回」或「逾期關閉」' },
    overview: `甲方提交申請後，[[${apply}]] 輪流等乙方和甲方。每次換一方等待，都重新登記期限；到期時由定時任務回來檢查。`,
    preconditions: ['甲方和乙方都已經登記'],
    paths: [
      { steps: [
        { system: apply, text: '核對申請內容，建立申請單', code: code('apply-service', 'ApplyService', 'create'), writes: [form] },
        { usecase: child, text: '登記等待，並通知要處理的一方' },
        { system: apply, text: '讀取申請單，核對現在等的是哪一方', code: code('apply-service', 'ApplyService', 'load'), reads: [form], notes: ['超時任務帶著建立時等的那一方；和申請單現在等的一方不同，就是舊任務'] },
        { system: apply, text: '任務等的就是現在這一方：把申請單置為「逾期關閉」', code: code('apply-service', 'ApplyService', 'expire'), writes: [form] },
        { system: notify, text: '通知雙方處理結果', via: { type: 'rpc', through: 'NotifyApi.send', from: apply }, code: code('notify-service', 'NotifyApi', 'send') }
      ] },
      { id: '3a', name: '乙方補充了資訊', from: 3, then: 2, steps: [{ system: apply, text: '保存補充的資訊，把等待對象改為甲方', code: code('apply-service', 'ApplyService', 'supplement'), writes: [form] }] },
      { id: '3b', name: '任務等的已經不是現在這一方', from: 3, then: 'end', steps: [{ system: apply, text: '忽略這個舊任務，申請單狀態不變', code: code('apply-service', 'ApplyService', 'ignore') }] },
      { id: '3c', name: '甲方確認', from: 3, then: 'end', steps: [
        { system: apply, text: '記錄甲方的確認，把申請單置為「已生效」', code: code('apply-service', 'ApplyService', 'confirm'), writes: [form] },
        { system: notify, text: '通知雙方申請已生效', via: { type: 'rpc', through: 'NotifyApi.send', from: apply }, code: code('notify-service', 'NotifyApi', 'send') }
      ] },
      { id: '3d', name: '甲方撤回', from: 3, then: 'end', steps: [{ system: apply, text: '把申請單置為「已撤回」，作廢還沒到期的等待', code: code('apply-service', 'ApplyService', 'withdraw'), writes: [form] }] }
    ],
    scenarios: SCENARIOS,
    constraints: ['同一時間只等一方；換一方等待時，之前的等待作廢。'],
    unknowns: ['逾期關閉以後能不能重新打開：未收錄。']
  });
  const short = await make({
    title: '查詢申請進度', summary: '甲方或乙方查詢申請單現在等誰。',
    fields: { actor: '甲方', entry: '接口', trigger: 'GET /apply/v1/requests/{id}', goal: '知道現在輪到誰', result: '申請單的狀態和等待的一方' },
    overview: '讀取申請單，返回現在的狀態和等待的一方。',
    paths: [{ steps: [
      { system: apply, text: '核對查詢的人是不是這張申請單的甲方或乙方', code: code('apply-service', 'ApplyQuery', 'check'), reads: [form] },
      { system: apply, text: '返回申請單的狀態和等待的一方', code: code('apply-service', 'ApplyQuery', 'get'), reads: [form] }
    ] }],
    scenarios: [{ name: '查詢一次', requests: [{ name: '查詢進度', via: http('GET /apply/v1/requests/{id}', '甲方'), steps: ['1', '2'], result: '等待乙方確認，還剩 12 分鐘' }] }]
  });
  return { main, child, short, systems: { apply, wait, notify } };
}

/**
 * 步驟寫得長短不一的用例（docs/design/usecase-reading.md「時序圖的方框」）：有的一句話，有的一整段，另有推測的步驟、名稱很長的分支和子用例。
 * systems 是 readingFixture 返回的主體編號；sub 是子用例的編號。返回 { long, longChild }。
 */
export async function longTextFixture(s, { apply, wait, notify }) {
  const make = async input => {
    const d = ok(await s.admin('POST', '/api/v1/usecases', { domain: 'ORD', ...input }));
    ok(await s.admin('POST', `/api/v1/docs/${d.id}/publish`, { etag: d.etag, note: '第一版' }));
    return d.id;
  };
  const rpc = (through, from) => ({ type: 'rpc', through, from });
  const longChild = await make({
    title: '重新計算等待期限，並把提醒發給目前需要處理的那一方', summary: '重算期限，再發提醒。',
    fields: { actor: '申請服務', entry: '接口', trigger: 'POST /wait/v1/deadlines', goal: '期限和提醒一致', result: '期限已更新，提醒已排程' },
    overview: '按申請單現在等的一方重算期限，再安排提醒。',
    paths: [{ steps: [
      { system: wait, text: '按最新的等待對象重算期限，節假日順延到下一個工作日的上午九點', via: http('POST /wait/v1/deadlines', apply) },
      { system: notify, text: '安排提醒', via: rpc('NotifyApi.schedule', wait) }
    ] }]
  });
  const long = await make({
    title: '更正已受理的申請', summary: '甲方更正申請內容，乙方重新確認。',
    fields: { actor: '甲方、乙方', entry: '接口', trigger: 'POST /apply/v1/corrections', goal: '更正後的內容得到乙方確認', result: '申請單按更正後的內容生效' },
    overview: '甲方更正申請內容以後，乙方要重新確認；內容沒有實際變化時不打擾乙方。',
    paths: [
      { steps: [
        { system: apply, text: '讀取申請單' },
        { system: apply, text: '逐項比對更正前後的內容，記下改了哪些欄位、由誰在什麼時候改的，並保留更正前的版本供雙方查閱' },
        { system: apply, text: '如果改動涉及金額、日期或參與方這三類關鍵欄位，把申請單退回「等待乙方確認」並作廢之前的確認' },
        { usecase: longChild, text: '重新登記等待期限，並提醒目前需要處理的那一方儘快確認' },
        { system: notify, text: '通知乙方查看更正內容', via: rpc('NotifyApi.send', apply), mark: '推測' }
      ] },
      { id: '3a', name: '只改了備註或聯絡方式，不影響乙方已經確認過的內容', from: 3, then: 'end', steps: [{ system: apply, text: '只更新備註和聯絡方式，申請單維持原來的狀態，也不再通知乙方重新確認' }] }
    ],
    scenarios: [{ name: '先改備註，再改日期', requests: [
      { name: '甲方更正備註', via: http('POST /apply/v1/corrections', '甲方'), steps: ['1', '2', '3a.1'], result: '更正已保存', state: '已受理' },
      { name: '甲方更正日期', time: '1 天後', via: http('POST /apply/v1/corrections', '甲方'), steps: ['1', '2', '3', '4', '5'], result: '等待乙方重新確認', state: '等待乙方確認' }
    ] }]
  });
  return { long, longChild };
}
