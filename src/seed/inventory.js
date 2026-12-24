// 庫存域示例資料：設計文件「示例：可售庫存」的完整演示。系統名、表名、接口名與數值均為示意。
// 走真實流程：先以人身份提交（寫入上限 L1/L2），再由 Action 校驗（→ L0 自動）與負責人確認（→ L0 人工）晉升。
import { RuleError } from '../store/validity.js';
import { docMessages } from '../store/docs.js';
import { settleCandidates, normalizePathInput, bodyWithPath } from '../services/usecase.js';
import { isUsecaseTemplate } from '../store/doc-templates.js';
import { prepareCsv, fileMessages } from '../store/files.js';
import { tr } from '../i18n/index.js';

const SUBJECTS = [
  ['inv-center', '庫存中心', '系統', 'INV', '管理全渠道庫存數量與預佔的權威系統；不負責倉內作業'],
  ['alloc-svc', '分倉服務', '系統', 'INV', '為訂單選擇發貨倉的服務；不直接修改庫存'],
  ['sku', 'SKU', '業務對象', 'INV', '最小庫存管理單元，一個 SKU 對應一個可售規格'],
  ['stock', '庫存', '業務對象', 'INV', '某 SKU 在某倉庫的庫存記錄'],
  ['transfer', '調撥單', '業務對象', 'INV', '在倉庫之間移動庫存的單據'],
  ['stock-doc', '庫存單據', '業務對象', 'INV', '所有引起庫存變化的單據的統稱'],
  ['physical', '實物庫存', '指標', 'INV', '倉庫中實際存在的庫存數量，含已預佔和凍結部分'],
  ['reserved', '已預佔庫存', '指標', 'INV', '已被訂單佔用、尚未出庫的庫存數量'],
  ['frozen', '凍結庫存', '指標', 'INV', '因質檢、盤點等原因暫不可用的庫存數量'],
  ['safety', '安全庫存', '指標', 'INV', '為應對波動保留、不對外售賣的庫存數量'],
  ['reserve-rule', '庫存預佔規則', '規則', 'INV', '下單時佔用可售庫存、超時釋放的規則'],
  ['atp', '可售庫存', '指標', 'INV', '當前可被下單佔用的庫存數量，不含已預佔和凍結部分'],
  ['phys-avail', '實物可用庫存', '指標', 'INV', '倉內可立即揀貨的實物數量，不含凍結部分；不扣減訂單預佔'],
  ['alloc-rule', '分倉規則', '規則', 'INV', '決定訂單由哪個倉庫發貨的策略'],
  ['oos-rate', '缺貨率', '指標', 'INV', '可售庫存為 0 的 SKU 佔在售 SKU 的比例'],
  ['order-center', '訂單中心', '系統', 'ORD', '接收並管理銷售訂單生命週期的系統'],
  ['sales-order', '銷售訂單', '業務對象', 'ORD', '客戶下單後生成的訂單'],
  ['fulfil', '訂單履約', '流程', 'ORD', '從訂單確認到妥投的跨系統過程'],
  ['alloc', '分倉', '流程', 'ORD', '為訂單選定發貨倉的步驟'],
  ['wms', 'WMS', '系統', 'WMS', '倉庫管理系統，負責倉內作業'],
  ['outbound', '出庫流程', '流程', 'WMS', '從接收出庫指令到貨物離倉的倉內流程'],
  ['pick', '揀貨', '流程', 'WMS', '按出庫指令從庫位取出貨品的步驟'],
  ['outbound-cmd', '出庫指令', '業務對象', 'WMS', '下發給倉庫的出庫作業指令'],
  ['putaway', '入庫上架', '流程', 'WMS', '貨品到倉後驗收並放入庫位的步驟']
];

export async function seedInventory(ctx, principal) {
  const store = ctx.store;
  if ([...store.subjects.values()].some(s => s.name === '可售庫存')) {
    // 舊版示例沒有文檔庫。沿用實際 ID，只補文檔，不重建或重新確認已有知識。
    const { ids, made } = existingInventory(store);
    const before = store.docs.docs.size;
    const docs = await seedDocuments(store, principal, ids, made);
    return { subjects: 0, focus: ids.atp, ids, docs, docsAdded: store.docs.docs.size - before };
  }
  const ids = {};

  // 1. 動力層：管道與 Action（示意管道，不連真實系統）
  const { result: dyn } = await store.tx(principal, '[示例] 動力層：示意管道與 Action', t => {
    const gw = store.upsertPipeline(t, {
      name: 'API 網關（示意）', type: 'mock', description: '示意管道：模擬庫存查詢接口。接入真實 API 網關時改為 http 類型並配置 baseUrl。',
      routes: [{ method: 'GET', path: '/inventory/v1/availability', status: 200, body: { sku: '{query.sku}', warehouse: '{query.warehouse}', available_qty: '{rand:0:500}', unit: '件', source: 'mock' } }]
    }, principal);
    const meta = store.upsertPipeline(t, {
      name: '業務數據庫元數據（示意）', type: 'mock', description: '示意管道：模擬讀取表結構，校驗字段是否存在。',
      routes: [{ method: 'GET', path: '/schema/inventory.sku_stock.available_qty', status: 200, body: { exists: true, type: 'decimal(18,2)' } }]
    }, principal);
    const cfg = store.upsertPipeline(t, {
      name: '配置中心（示意）', type: 'mock', description: '示意管道：模擬讀取配置項當前值。',
      routes: [{ method: 'GET', path: '/config/reserve.ttl', status: 200, body: { key: 'reserve.ttl', value: '30m' } }]
    }, principal);
    const vField = store.upsertAction(t, { name: '校驗表字段存在', kind: '校驗', pipelineId: meta.id, objectKinds: ['表字段'], request: { method: 'GET', path: '/schema/{object.locator}' }, check: { mode: 'exists' }, description: '讀取表結構，確認字段仍存在' }, principal);
    const vApi = store.upsertAction(t, { name: '校驗接口可調用', kind: '校驗', pipelineId: gw.id, objectKinds: ['API'], request: { method: 'GET', path: '{object.locator}', query: { sku: 'SKU-PROBE', warehouse: 'PROBE' } }, check: { mode: 'exists' }, description: '探測接口可正常返回' }, principal);
    const vCfg = store.upsertAction(t, { name: '校驗配置項取值', kind: '校驗', pipelineId: cfg.id, objectKinds: ['配置項'], request: { method: 'GET', path: '/config/{object.locator}' }, output: { path: 'value' }, check: { mode: 'equals' }, description: '讀取配置項，確認與斷言的結構化值一致' }, principal);
    const fAtp = store.upsertAction(t, {
      name: '查詢可售庫存（SKU，倉庫）', kind: '取值', pipelineId: gw.id, objectKinds: ['API'],
      request: { method: 'GET', path: '/inventory/v1/availability', query: { sku: '{input.sku}', warehouse: '{input.warehouse}' } },
      inputs: [{ name: 'sku', label: 'SKU', required: true, pattern: 'SKU-\\d+', example: 'SKU-123' }, { name: 'warehouse', label: '倉庫', required: true, from: { objects: '物理' } }],
      output: { path: 'available_qty', unit: '件', label: '可售庫存' },
      result: { shape: 'value', fields: [{ name: 'available_qty', label: '可售庫存', type: 'integer', unit: '件' }] },
      answers: { questions: ['SKU-123 在上海一號倉還有多少可售？', '某個 SKU 現在還有多少可售庫存？'], keywords: ['可售', '還有多少', '庫存數量'] },
      permission: 'consumer', description: '經 API 網關實時查詢某 SKU 在某倉的可售庫存'
    }, principal);
    return { vField: vField.id, vApi: vApi.id, vCfg: vCfg.id, fAtp: fAtp.id };
  });

  // 2. 客體、主體、綁定、斷言、關係（以人身份提交：有證據 L1，無證據 L2）
  const { result: made } = await store.tx(principal, '[示例] 庫存域：主體、客體、斷言與關係', t => {
    const o = {};
    o.doc = store.createObject(t, { name: '《庫存口徑定義 v3》', category: '制度', kind: '口徑定義', locator: 'wiki://inventory/metrics/v3', description: '庫存相關指標的統一口徑' }, principal).id;
    o.field = store.createObject(t, { name: '表字段 inventory.sku_stock.available_qty', category: '數字', kind: '表字段', locator: 'inventory.sku_stock.available_qty', actionIds: [dyn.vField] }, principal).id;
    o.api = store.createObject(t, { name: '接口 GET /inventory/v1/availability', category: '數字', kind: 'API', locator: '/inventory/v1/availability', actionIds: [dyn.vApi, dyn.fAtp] }, principal).id;
    o.ttl = store.createObject(t, { name: '配置項 reserve.ttl', category: '數字', kind: '配置項', locator: 'reserve.ttl', actionIds: [dyn.vCfg] }, principal).id;
    o.sh01 = store.createObject(t, { name: '上海一號倉', category: '物理', kind: '倉庫', locator: 'SH01' }, principal).id;
    o.bj01 = store.createObject(t, { name: '北京一號倉', category: '物理', kind: '倉庫', locator: 'BJ01' }, principal).id;
    o.repo = store.createObject(t, { name: '代碼模塊 inventory-center', category: '數字', kind: '代碼模塊', locator: 'git://inventory/inventory-center' }, principal).id;
    o.trace = store.createObject(t, { name: '調用鏈追蹤：allocation → inventory', category: '數字', kind: '監控指標', locator: 'apm://trace/allocation-service/inventory-center' }, principal).id;

    for (const [key, name, type, domain, definition] of SUBJECTS) ids[key] = store.createSubject(t, { name, type, domain, definition, owner: domain === 'INV' ? '庫存域架構師' : domain === 'ORD' ? '訂單域架構師' : '倉儲域架構師', errorCost: key === 'atp' ? 5 : 3 }, principal).id;
    ids.aliasAtp = store.createSubject(t, { name: 'ATP', type: '別名', domain: 'INV', aliasOf: [ids.atp], evidence: { objectIds: [o.doc] } }, principal).id;
    ids.aliasAvail = store.createSubject(t, { name: '可用庫存', type: '別名', domain: 'INV', aliasOf: [ids.atp, ids['phys-avail']], evidence: { objectIds: [o.doc] } }, principal).id;

    const b = {};
    b.doc = store.createBinding(t, ids.atp, { objectId: o.doc }, principal).id;
    b.field = store.createBinding(t, ids.atp, { objectId: o.field }, principal).id;
    b.api = store.createBinding(t, ids.atp, { objectId: o.api }, principal).id;
    store.createBinding(t, ids['inv-center'], { objectId: o.repo }, principal);
    store.createBinding(t, ids.physical, { objectId: o.doc }, principal);
    store.createBinding(t, ids['reserve-rule'], { objectId: o.ttl }, principal);

    const a = {};
    a.def = store.createAssertion(t, ids.atp, { type: '定義', content: '可售庫存 = 實物庫存 − 已預佔 − 凍結 − 安全庫存', evidence: { objectIds: [o.doc] } }, principal).id;
    a.ttl = store.createAssertion(t, ids.atp, { type: '規則', content: '預佔 30 分鐘未支付，自動釋放', structured: { key: 'reserve.ttl', value: '30m' }, evidence: { objectIds: [o.ttl] } }, principal).id;
    a.neg = store.createAssertion(t, ids.atp, { type: '約束', content: '計算結果為負時，對外按 0 展示', evidence: { sourceRef: 'wiki://inventory/edge-cases#negative' } }, principal).id;
    a.old = store.createAssertion(t, ids.atp, { type: '定義', content: '可售庫存 = 實物庫存 − 已預佔 − 凍結，不扣安全庫存', level: 'E1', invalidReason: '《庫存口徑定義 v3》起扣減安全庫存，舊口徑作廢', replacedBy: a.def, evidence: { objectIds: [o.doc] } }, principal).id;
    a.refresh = store.createAssertion(t, ids.atp, { type: '屬性', content: '刷新方式：事件驅動，準實時', evidence: { objectIds: [o.api] } }, principal).id;
    store.createAssertion(t, ids['reserve-rule'], { type: '規則', content: '下單時按 SKU + 倉庫預佔可售庫存', evidence: { objectIds: [o.ttl] } }, principal);
    store.createAssertion(t, ids.physical, { type: '定義', content: '實物庫存 = 倉庫中實際存在的庫存數量，含已預佔和凍結部分', evidence: { objectIds: [o.doc] } }, principal);
    store.createAssertion(t, ids.safety, { type: '約束', content: '安全庫存不參與對外售賣', evidence: { objectIds: [o.doc] } }, principal);
    store.createAssertion(t, ids['alloc-rule'], { type: '規則', content: '優先選擇距離收貨地址最近且可售庫存充足的倉庫' }, principal);

    const rel = (from, type, to, evidence) => store.createRelation(t, { from: ids[from], type, to: ids[to], evidence }, principal).id;
    const r = {};
    r.own = rel('inv-center', '擁有', 'atp', { objectIds: [o.api] });
    r.calc = rel('atp', '計算自', 'physical', { objectIds: [o.doc] });
    r.constrain = rel('reserve-rule', '約束', 'atp', { objectIds: [o.ttl] });
    rel('alloc-svc', '依賴', 'inv-center', { objectIds: [o.trace] });
    rel('inv-center', '擁有', 'physical', { objectIds: [o.repo] });
    rel('atp', '計算自', 'reserved', { objectIds: [o.doc] });
    rel('atp', '計算自', 'frozen', { objectIds: [o.doc] });
    rel('atp', '計算自', 'safety', { objectIds: [o.doc] });
    rel('transfer', '是一種', 'stock-doc', { sourceRef: 'wiki://inventory/documents' });
    rel('pick', '組成', 'outbound', { sourceRef: 'wiki://wms/outbound-sop' });
    rel('alloc', '後續', 'outbound', { sourceRef: 'wiki://ord/fulfilment' });
    rel('alloc', '組成', 'fulfil', { sourceRef: 'wiki://ord/fulfilment' });
    rel('order-center', '產出', 'sales-order', { sourceRef: 'wiki://ord/order-center' });
    rel('wms', '消費', 'outbound-cmd', { sourceRef: 'wiki://wms/outbound-sop' });
    rel('fulfil', '消費', 'sales-order', undefined);
    rel('alloc-rule', '約束', 'fulfil', undefined);
    rel('oos-rate', '計算自', 'atp', undefined);
    rel('alloc-svc', '依賴', 'order-center', undefined);
    return { o, b, a, r };
  });

  // 3. Action 校驗（→ L0 自動）
  for (const id of [made.b.field, made.b.api, made.a.ttl]) await ctx.actions.validateItem(id, principal);

  // 4. 負責人確認（→ L0 人工）
  await store.tx(principal, '[示例] 負責人確認高頻、高風險知識', t => {
    for (const id of [made.b.doc, made.a.def, made.r.own, made.r.calc, made.r.constrain]) store.confirm(t, id, { note: '示例資料：負責人確認' }, principal);
    for (const rid of [...store.relations.values()].filter(x => x.type === '別名').map(x => x.id)) store.confirm(t, rid, { note: '示例資料：別名確認' }, principal);
  });

  // 5. 文檔庫：初始文件夾與標籤；DOC-0001 接管 O-0001（從 v3 起算，v4 小修）；SOP 草稿 DOC-0002；《知識庫寫作指南》DOC-0003
  const docs = await seedDocuments(store, principal, ids, made);
  // 取值 Action 的倉庫參數：已登記的物理客體只有兩個倉，附件《倉庫代碼對照表》裡有六個，兩邊合併（設計 fetch-actions.md §6.2）。
  // 只在新載入時加；補齊舊版示例時不改已有的 Action。
  const codes = store.docs.files.findByName('庫存', '倉庫代碼對照表.csv');
  const atp = store.actions.get(dyn.fAtp);
  if (codes && atp) {
    const inputs = atp.inputs.map(d => (d.name === 'warehouse' ? { ...d, from: { objects: '物理', file: codes.id, match: ['倉庫名稱', '倉庫代碼'], value: '倉庫代碼' } } : d));
    await store.tx(principal, `[示例] 取值 Action ${atp.id}：倉庫參數的可選值加上附件 ${codes.id}《倉庫代碼對照表》`, t => store.upsertAction(t, { ...atp, inputs }, principal));
  }

  return { subjects: Object.keys(ids).length, focus: ids.atp, ids, docs, docsAdded: Object.keys(docs).length };
}

function existingInventory(store) {
  const missing = [];
  const uniqueId = (items, matches, label) => {
    const found = [...items].filter(matches);
    if (found.length !== 1) missing.push(label);
    return found.length === 1 ? found[0].id : undefined;
  };
  const required = ['atp', 'inv-center', 'physical', 'reserved', 'frozen', 'safety', 'transfer', 'outbound', 'outbound-cmd', 'putaway'];
  const ids = Object.fromEntries(SUBJECTS.filter(([key]) => required.includes(key)).map(([key, name, type, domain]) =>
    [key, uniqueId(store.subjects.values(), s => s.name === name && s.type === type && s.domain === domain, name)]));
  const o = Object.fromEntries(Object.entries({ doc: 'wiki://inventory/metrics/v3', field: 'inventory.sku_stock.available_qty', api: '/inventory/v1/availability' }).map(([key, locator]) =>
    [key, uniqueId(store.objects.values(), item => item.locator === locator, locator)]));
  const assertions = store.subjects.get(ids.atp)?.assertions || [];
  const a = Object.fromEntries(Object.entries({ neg: '計算結果為負時，對外按 0 展示', old: '可售庫存 = 實物庫存 − 已預佔 − 凍結，不扣安全庫存' }).map(([key, content]) =>
    [key, uniqueId(assertions, item => item.content === content, content)]));
  if (missing.length) throw new RuleError(tr('無法補齊文檔示例，舊示例的依據缺失或不唯一：{items}。請改用新的測試目錄載入完整示例。', { items: missing.join('、') }), 409, 'seed_dependencies_missing');
  return { ids, made: { o, a } };
}

async function createSeedDocument(store, principal, input) {
  const lib = store.docs;
  // 接管客體是穩定標識；其餘文檔按模板與標題識別，移動文件夾不會重複建立。
  const existing = [...lib.docs.values()].find(d => {
    const meta = lib.head(d).meta;
    return input.takeOverObjectId ? meta.objectId === input.takeOverObjectId : meta.template === input.template && meta.title === input.title;
  });
  if (existing) return { id: existing.id, created: false };
  const { result } = await store.tx(principal, docMessages.create, t => lib.create(t, input, principal));
  return { ...result, created: true };
}

const FOLDERS = [
  { path: '庫存', domain: 'INV', description: '庫存域：可售庫存、預佔、調撥等' },
  { path: '庫存/口徑', defaultTemplate: 'TPL-0004', defaultTags: ['口徑'], description: '庫存指標的計算口徑' },
  { path: '庫存/SOP', defaultTemplate: 'TPL-0003', defaultTags: ['SOP'], description: '庫存相關的標準作業程序' },
  { path: '訂單', domain: 'ORD', description: '訂單域：訂單、履約、分倉' },
  { path: '倉儲', domain: 'WMS', description: '倉儲域：倉內作業' },
  { path: '運輸', domain: 'TMS', description: '運輸域：承運與配送' },
  { path: '計劃補貨', domain: 'PLN', description: '計劃與補貨' }
];
const TAGS = { 口徑: { group: '主題', color: 'blue', description: '指標的計算口徑' }, 對外: { group: '受眾', color: 'green', description: '可以給業務方和外部系統看的文檔' }, SOP: { group: '類型', color: 'amber', description: '標準作業程序' }, 指南: { group: '類型', color: 'purple', description: '寫作與使用指南' } };

async function seedDocuments(store, principal, ids, made) {
  const lib = store.docs;
  await store.tx(principal, '[示例] 文檔庫：初始文件夾與標籤', t => {
    for (const f of FOLDERS) if (!lib.findFolder(f.path)) lib.createFolder(t, f, principal);
    for (const [name, info] of Object.entries(TAGS)) if (!Object.hasOwn(lib.tags, lib.canonicalTag(name))) lib.updateTag(t, name, info, principal);
  });

  // DOC-0001：接管原來登記在 wiki 上的《庫存口徑定義 v3》（O-0001），版本從 v3 起算
  const S = ids;
  const v3 = `## 定義

[[${S.atp}]] 指可被下單佔用的庫存數量：不含已預佔和凍結部分，也不含 [[${S.safety}]]。它是對外承諾能賣多少的唯一依據。

## 計算公式

本口徑下，可售庫存（ATP）按 SKU + 倉庫計算：

\`\`\`
可售庫存 = 實物庫存 − 已預佔 − 凍結 − 安全庫存
\`\`\`

- [[${S.physical}]]：倉庫中實際存在的數量，含已預佔和凍結部分
- [[${S.reserved}]]：已被訂單佔用、尚未出庫的數量
- [[${S.frozen}]]：因質檢、盤點等原因暫不可用的數量
- [[${S.safety}]]：為應對波動保留、不對外售賣的數量

## 數據來源

| 項目 | 權威來源 | 說明 |
| --- | --- | --- |
| 實物庫存 | [[${made.o.field}]] | [[${S['inv-center']}]] 按 SKU + 倉庫維護 |
| 可售庫存 | [[${made.o.api}]] | 動態值：經取值 Action 實時讀取，文檔中不寫具體數字 |

## 邊界情況

- 計算結果為負時，對外按 0 展示（見 [[${made.a.neg}]]）。
- 在途調撥的數量不計入任何一倉的可售庫存。

## 示例

SKU-123 在上海一號倉：實物 120、已預佔 30、凍結 5、安全庫存 10，可售庫存為 75。數字僅為示意。

## 變更說明

v3 起扣減安全庫存，舊口徑 [[${made.a.old}]] 作廢。
`;
  const v4 = v3.replace('SKU-123 在上海一號倉：實物 120、已預佔 30、凍結 5、安全庫存 10，可售庫存為 75。數字僅為示意。', `SKU-123 在上海一號倉：實物 120、已預佔 30、凍結 5、安全庫存 10，可售庫存為 75。數字僅為示意。

跨倉調撥：上海一號倉調往北京一號倉的 20 件，出庫後到上架前為在途，兩個倉都不計入；在北京一號倉上架後才計入北京一號倉的可售庫存。`).replace('v3 起扣減安全庫存，舊口徑', 'v4 補充跨倉調撥示例。v3 起扣減安全庫存，舊口徑');
  const d1 = await createSeedDocument(store, principal, {
    template: 'TPL-0004', title: '庫存口徑定義', folder: '庫存/口徑', owner: '庫存域架構師',
    summary: '可售庫存、實物庫存、安全庫存等庫存指標的統一計算口徑；自 v3 起可售庫存扣減安全庫存。',
    tags: ['口徑', '對外'], subjects: [S.atp, S.physical, S.safety, S.reserved, S.frozen],
    fields: { metric: S.atp, ownerSystem: S['inv-center'], effectiveFrom: '2026-06-01', scope: '全渠道' },
    takeOverObjectId: made.o.doc, startVersion: 3, body: v3
  });
  if (d1.created) {
    await store.tx(principal, docMessages.publish, t => lib.publish(t, d1.id, { note: `從 wiki 接管《庫存口徑定義 v3》（${made.o.doc}）` }, principal));
    await store.tx(principal, docMessages.save, t => lib.saveDraft(t, d1.id, { etag: lib.get(d1.id).pub.etag, body: v4 }, principal));
    await store.tx(principal, docMessages.publish, t => lib.publish(t, d1.id, { major: false, note: '補充跨倉調撥示例' }, principal));
  }

  // DOC-0002：SOP 草稿，還差異常處理（體檢會提示）
  const d2 = await createSeedDocument(store, principal, {
    template: 'TPL-0003', title: '跨倉調撥作業 SOP', folder: '庫存/SOP', owner: '倉儲域架構師',
    summary: '庫存在倉庫之間調撥時，從建單、出庫、在途到入庫上架的作業步驟與異常處理。',
    tags: ['SOP'], subjects: [S.transfer],
    fields: { process: S.outbound, roles: '庫存計劃員、倉庫主管、揀貨員', effectiveFrom: '2026-12-01' },
    body: `## 目的

保證調撥期間 [[${S.atp}]] 準確：在途數量不被重複售賣，到倉後及時可售。

## 適用範圍

全部自營倉之間的 [[${S.transfer}]]。不適用於供應商直送和退貨入庫。

## 角色與職責

- 庫存計劃員：建調撥單，確認調出倉的可售庫存足夠
- 倉庫主管：審核調撥單，安排出庫和收貨
- 揀貨員：按出庫指令揀貨

## 操作步驟

1. 庫存計劃員在庫存中心建調撥單，選擇調出倉、調入倉和 SKU 數量。
2. 倉庫主管審核；審核通過後系統下發 [[${S['outbound-cmd']}]]。
3. 調出倉按 [[${S.outbound}]] 揀貨出庫；出庫後數量轉為在途。
4. 調入倉收貨驗收後按 [[${S.putaway}]] 上架；上架完成後計入調入倉可售庫存。

## 異常處理

<!-- 提示：常見異常、處理方式和升級對象 -->

`
  });

  // DOC-0003：《知識庫寫作指南》，知識條目，貢獻者可直接發布
  const d3 = await createSeedDocument(store, principal, {
    template: 'TPL-0001', title: '知識庫寫作指南', folder: '通用', owner: '知識庫管理員',
    summary: '什麼時候寫斷言、什麼時候寫文檔，以及怎樣寫出智能體和人都能準確引用的文檔。',
    tags: ['指南'],
    body: `## 概述

一句話能說清、要單獨驗證的知識寫成斷言；需要背景、步驟和上下文的寫成文檔。文檔發布後登記為制度客體，可以作為主體的依據和斷言的證據。

## 詳細說明

- **分章節**：用 \`##\` 和 \`###\` 分章節。檢索和智能體按章節切分、按章節引用，例如 〔${d1.id}§計算公式·v4〕。
- **用引用代替複述**：講到已登記的主體、知識或其他文檔時寫 \`[[ID]]\`，例如 [[${S.atp}]]、[[${d1.id}#計算公式]]。被引用的知識失效時，體檢會提醒你更新。
- **動態值不寫數字**：庫存數量、單據狀態這類會變的值，寫明以哪個系統為準、怎麼取，不寫具體數字。
- **寫明日期**：不寫「最近」「目前」，寫成具體日期，日後才讀得懂。
- **不放機密**：金鑰、密碼、權杖不進知識倉庫；疑似機密的內容會被拒絕保存。

## 示例

口徑定義的寫法可以參考 [[${d1.id}]]：定義、計算公式、數據來源分節，涉及的指標都用 [[S-…]] 引用。

## 常見問題

**修訂已發布的文檔會影響知識嗎？** 小修不影響；重大修訂時，發布者勾選的知識降為 L1 並排入重驗。

**智能體能發布文檔嗎？** 默認不能。智能體可以建草稿、按體檢結果修改、提交審閱，由人發布；管理員給它的金鑰疊加發布權限 docs:publish 後，它可以在用戶審閱並同意後代為發布。

## 相關知識

- [[${d1.id}]]
`
  });
  if (d3.created) await store.tx(principal, docMessages.publish, t => lib.publish(t, d3.id, { note: '第一版' }, principal));
  await seedFiles(store, principal, d2);
  return { [d1.id]: '庫存口徑定義', [d2.id]: '跨倉調撥作業 SOP', [d3.id]: '知識庫寫作指南' };
}

// 附件（CSV）：《倉庫代碼對照表》已發布；《調撥單導入模板》在 DOC-0002 裡上傳，隨 SOP 一起發布。數據為示意。
const WAREHOUSE_CSV = `倉庫代碼,倉庫名稱,城市,類型
SH01,上海一號倉,上海,自營
SH02,上海二號倉,上海,自營
BJ01,北京一號倉,北京,自營
GZ01,廣州一號倉,廣州,自營
CD01,成都一號倉,成都,自營
WH01,武漢一號倉,武漢,自營
`;
const TRANSFER_CSV = `調出倉代碼,調入倉代碼,SKU,數量,計劃出庫日,備註
SH01,BJ01,SKU-10023,20,2026-12-15,示例行：導入前刪除
`;

async function seedFiles(store, principal, d2) {
  const lib = store.docs;
  const files = lib.files;
  let codes = files.findByName('庫存', '倉庫代碼對照表.csv');
  if (!codes) {
    const prep = prepareCsv(Buffer.from(WAREHOUSE_CSV), { maxBytes: Infinity });
    const { result } = await store.tx(principal, fileMessages.upload, t => files.create(t, prep, { name: '倉庫代碼對照表.csv', folder: '庫存', summary: '倉庫代碼、名稱和所在城市；填寫調撥單、查詢庫存時用。', tags: ['對外'] }, principal));
    await store.tx(principal, fileMessages.publish, t => files.publish(t, result.id, { note: '第一版' }, principal));
    codes = files.get(result.id);
  }
  // 只在剛建立的 SOP 草稿裡上傳導入模板並引用（已有的文檔不改）
  if (!d2.created || files.findByName('庫存/SOP', '調撥單導入模板.csv')) return;
  const prep = prepareCsv(Buffer.from(TRANSFER_CSV), { maxBytes: Infinity });
  await store.tx(principal, `[示例] 附件：在 ${d2.id}《跨倉調撥作業 SOP》裡上傳《調撥單導入模板》並引用`, async t => {
    const f = files.create(t, prep, { name: '調撥單導入模板.csv', folder: '庫存/SOP', docId: d2.id, summary: '批量建調撥單時導入的模板：調出倉、調入倉、SKU、數量和計劃出庫日。' }, principal);
    const doc = lib.get(d2.id);
    const body = `${doc.draft.body.replace(/\s*$/, '')}

## 記錄與表單

批量建調撥單時用導入模板，一行一個 SKU；倉庫代碼按 [[${codes.id}]] 填寫。

[[${f.id}]]
`;
    return lib.saveDraft(t, d2.id, { etag: doc.draft.etag, body }, principal);
  });
}

// 用例示例（代碼知識）：單獨載入（POST /admin/api/seed/usecases），不改「載入示例資料」的結果和 ID。
// 《顧客提交訂單：預佔庫存並分倉》已發布，發布時沉澱系統依賴和規則的代碼證據。
// 代碼倉庫 order-center、alloc-service、inventory-center 登記在規則參數 codeRepos（還沒有登記任何倉庫時才寫入）。倉庫地址和代碼路徑為示意。
const USECASE_TITLE = '顧客提交訂單：預佔庫存並分倉';
const CODE_REPOS = [
  { name: 'order-center', system: 'order-center', service: 'order-center', url: 'https://gitlab.example.com/ord/order-center.git', web: 'https://gitlab.example.com/ord/order-center/-/blob/{branch}/{path}' },
  { name: 'alloc-service', system: 'alloc-svc', service: 'alloc-service', url: 'https://gitlab.example.com/inv/alloc-service.git', web: 'https://gitlab.example.com/inv/alloc-service/-/blob/{branch}/{path}' },
  { name: 'inventory-center', system: 'inv-center', service: 'inventory-center', url: 'https://gitlab.example.com/inv/inventory-center.git', web: 'https://gitlab.example.com/inv/inventory-center/-/blob/{branch}/{path}' }
];

// 用例嵌套示例（docs/design/usecase-nesting.md）：單獨載入（POST /admin/api/seed/usecases/nesting），不改用例示例和驗收教程 U 節的編號。
// DOC-0004 不改；追加子用例《為訂單選倉並預佔庫存》（入口種類「子流程」）和父用例《客服代客下單》（第 2 步包含前者）。
// 父用例發布時一併發布子用例，包含步驟上的〈未追蹤〉隨之去掉。
const CHILD_TITLE = '為訂單選倉並預佔庫存';
const PARENT_TITLE = '客服代客下單';

// 用例場景示例（docs/design/usecase-readability.md）：單獨載入（POST /admin/api/seed/usecases/scenarios），不改上面兩個示例的編號。
// 一筆訂單要好幾次請求才走完：下單、付款通知、支付到期檢查。用 API 的 JSON 寫法生成正文，和智能體寫的一樣。
const SCENARIO_TITLE = '等待支付：付款或逾時取消';

/** 載入用例示例。要先載入示例資料；已經有這篇用例時不重複寫入。返回 { id, created, settled }。 */
export const seedUsecaseSample = (ctx, principal) => seedMainUsecase(ctx, principal);

/**
 * 載入用例嵌套示例。要先載入示例資料；還沒有用例示例時先載入它。已經有《客服代客下單》時不重複寫入。
 * 返回 { child, parent, created, withUsecases }。
 */
export async function seedUsecaseNesting(ctx, principal) {
  await seedMainUsecase(ctx, principal);
  const lib = ctx.store.docs;
  const parent = findUsecase(lib, PARENT_TITLE);
  if (parent) return { child: findUsecase(lib, CHILD_TITLE)?.id || null, parent: parent.id, created: false, withUsecases: [] };
  return { ...(await seedNestingSample(ctx, principal)), created: true };
}

/** 載入用例場景示例。要先載入示例資料；還沒有用例示例時先載入它。已經有這篇用例時不重複寫入。返回 { id, created }。 */
export async function seedUsecaseScenarios(ctx, principal) {
  await seedMainUsecase(ctx, principal);
  const existing = findUsecase(ctx.store.docs, SCENARIO_TITLE);
  if (existing) return { id: existing.id, created: false };
  return { id: await seedScenarioSample(ctx, principal), created: true };
}

/** 示例資料裡的主體：按名稱、類型、領域找到 ID；缺少時要求先載入示例資料。 */
function sampleSubjects(store) {
  const S = {};
  for (const [key, name, type, domain] of SUBJECTS) {
    const found = [...store.subjects.values()].filter(x => x.name === name && x.type === type && x.domain === domain);
    if (found.length === 1) S[key] = found[0].id;
  }
  const need = ['order-center', 'alloc-svc', 'inv-center', 'sales-order', 'atp', 'reserved', 'alloc-rule', 'reserve-rule', 'fulfil'];
  const missing = need.filter(k => !S[k]);
  if (missing.length) {
    const names = missing.map(k => SUBJECTS.find(x => x[0] === k)[1]).join(tr('、'));
    throw new RuleError(tr('用例示例要用到示例資料裡的主體（{names}）：先載入示例資料', { names }), 409, 'seed_required');
  }
  return S;
}
const findUsecase = (lib, title) => [...lib.docs.values()].find(d => { const m = lib.head(d).meta; return m.title === title && isUsecaseTemplate(lib.templates.get(m.template)); }) || null;
const javaRef = (repo, file, symbol) => `\`code://${repo}/src/main/java/com/example/${file}#${symbol}\``;

async function seedMainUsecase(ctx, principal) {
  const store = ctx.store;
  const lib = store.docs;
  const existing = findUsecase(lib, USECASE_TITLE);
  if (existing) return { id: existing.id, created: false, settled: [] };
  const S = sampleSubjects(store);
  const objectByLocator = locator => [...store.objects.values()].find(o => o.locator === locator)?.id || null;
  const api = objectByLocator('/inventory/v1/availability');
  const ttl = objectByLocator('reserve.ttl');
  const ttlRule = store.subjects.get(S.atp).assertions.find(a => a.content === '預佔 30 分鐘未支付，自動釋放' && a.validity.level !== 'E1')?.id;

  let tplId = null;
  await store.tx(principal, '[示例] 用例：模板、文件夾與代碼倉庫', t => {
    const tpl = lib.usecaseTemplate(t);
    tplId = tpl.id;
    if (!lib.findFolder('訂單/用例')) lib.createFolder(t, { path: '訂單/用例', defaultTemplate: tpl.id, description: '訂單域的用例：一件事在系統裡怎麼走' }, principal);
    if (!(store.config.codeRepos || []).length && principal?.isAdmin) store.updateConfig(t, { codeRepos: CODE_REPOS.map(r => ({ ...r, system: S[r.system] })) }, principal);
  });

  const code = (repo, file, symbol) => `\`code://${repo}/src/main/java/com/example/${file}#${symbol}\``;
  const body = `## 概述

顧客在商城提交訂單時，[[${S['order-center']}]] 先建立訂單，再請 [[${S['alloc-svc']}]] 選發貨倉、請 [[${S['inv-center']}]] 預佔庫存；兩者都成功後訂單進入待支付。

## 前置條件

- SKU 在售
- 收貨地址有效

## 主路徑

1. [[${S['order-center']}]]：校驗 SKU 在售和收貨地址後建立訂單，狀態「待預佔」
   - 代碼：${code('order-center', 'order/api/OrderController.java', 'OrderController.create')}、${code('order-center', 'order/submit/OrderSubmitService.java', 'OrderSubmitService.submit')}
   - 寫：[[${S['sales-order']}]]
2. [[${S['alloc-svc']}]]：為訂單選定發貨倉
   - 經：http POST /alloc/v1/choose，從 [[${S['order-center']}]]
   - 代碼：${code('alloc-service', 'alloc/AllocService.java', 'AllocService.chooseWarehouse')}
   - 讀：[[${S.atp}]]${api ? `、[[${api}]]` : ''}
   - 規則：[[${S['alloc-rule']}]]
3. [[${S['inv-center']}]]：在選定的倉為訂單預佔庫存
   - 經：http POST /inventory/v1/reservations，從 [[${S['order-center']}]]
   - 代碼：${code('inventory-center', 'inv/reserve/ReserveService.java', 'ReserveService.reserve')}
   - 寫：[[${S.reserved}]]
   - 規則：[[${S['reserve-rule']}]]${ttl ? `
   - 配置：[[${ttl}]]` : ''}
4. [[${S['order-center']}]]：預佔成功後把訂單置為「待支付」，發出訂單已建立消息
   - 代碼：${code('order-center', 'order/submit/OrderSubmitService.java', 'OrderSubmitService.onReserved')}
   - 寫：[[${S['sales-order']}]]、\`mq://order.created\`

## 分支

### 2a 無倉可用（從第 2 步）

1. [[${S['alloc-svc']}]]：沒有倉可以滿足時的處理〈未追蹤：分倉服務的降級策略還沒讀〉

### 3a 預佔失敗（從第 3 步）

1. [[${S['order-center']}]]：取消訂單並提示庫存不足〈推測〉
   - 說明：來自客服經驗，還沒找到對應的代碼

## 規則與約束

- 預佔失敗時不得把訂單置為待支付。${ttlRule ? `
- 預佔 30 分鐘未支付自動釋放，見 [[${ttlRule}]]。` : ''}

## 已知未知

- 跨境訂單是否走同一條路徑：未收錄。

## 變更說明

- 第一版：主路徑四步，2a 未追蹤，3a 只憑客服經驗。
`;
  const { result } = await store.tx(principal, docMessages.usecaseCreate, t => lib.create(t, {
    template: tplId, title: USECASE_TITLE, folder: '訂單/用例', owner: '訂單域架構師',
    summary: '顧客在商城提交訂單時，訂單中心請分倉服務選倉、請庫存中心預佔庫存，成功後訂單進入待支付並發出訂單已建立消息。',
    tags: [], fields: { actor: '顧客（經商城 App）', entry: '接口', trigger: 'POST /order/v1/orders', goal: '訂單建立並鎖定庫存，等待支付', result: '銷售訂單為「待支付」；選定倉的已預佔庫存增加', process: S.fulfil },
    body
  }, principal));
  // 發布：沉澱預設勾選的候選（訂單中心依賴分倉服務、庫存中心，規則的代碼證據，新的約束）
  const settle = settleCandidates(lib, lib.get(result.id)).filter(c => c.checked).map(c => c.key);
  const { result: pub } = await store.tx(principal, docMessages.publish, t => lib.publish(t, result.id, { note: '第一版', settle }, principal));
  return { id: result.id, created: true, settled: pub.settled || [] };
}

async function seedNestingSample(ctx, principal) {
  const store = ctx.store;
  const lib = store.docs;
  const S = sampleSubjects(store);
  const tplId = lib.usecaseTemplate().id;
  const objectByLocator = locator => [...store.objects.values()].find(o => o.locator === locator)?.id || null;
  const api = objectByLocator('/inventory/v1/availability');
  const ttl = objectByLocator('reserve.ttl');
  const code = javaRef;

  // 子用例：分倉和預佔，入口種類「子流程」；已經有同名的（例如之前抽出過）就直接包含它
  let child = findUsecase(lib, CHILD_TITLE);
  if (!child) {
    const body = `## 概述

訂單建立後，[[${S['order-center']}]] 請 [[${S['alloc-svc']}]] 選發貨倉、請 [[${S['inv-center']}]] 在選定的倉預佔庫存。顧客下單、客服代客下單都走這一段。

## 前置條件

- 訂單已建立，狀態「待預佔」

## 主路徑

1. [[${S['alloc-svc']}]]：為訂單選定發貨倉
   - 經：http POST /alloc/v1/choose，從 [[${S['order-center']}]]
   - 代碼：${code('alloc-service', 'alloc/AllocService.java', 'AllocService.chooseWarehouse')}
   - 讀：[[${S.atp}]]${api ? `、[[${api}]]` : ''}
   - 規則：[[${S['alloc-rule']}]]
2. [[${S['inv-center']}]]：在選定的倉為訂單預佔庫存
   - 經：http POST /inventory/v1/reservations，從 [[${S['order-center']}]]
   - 代碼：${code('inventory-center', 'inv/reserve/ReserveService.java', 'ReserveService.reserve')}
   - 寫：[[${S.reserved}]]
   - 規則：[[${S['reserve-rule']}]]${ttl ? `
   - 配置：[[${ttl}]]` : ''}

## 分支

### 1a 無倉可用（從第 1 步）

1. [[${S['alloc-svc']}]]：沒有倉可以滿足時返回缺貨原因〈未追蹤：分倉服務的降級策略還沒讀〉

## 已知未知

- 預佔失敗時是否換倉重試：未收錄。

## 變更說明

- 第一版：從顧客下單的第 2、3 步整理出來，給代客下單共用。
`;
    const { result } = await store.tx(principal, docMessages.usecaseCreate, t => lib.create(t, {
      template: tplId, title: CHILD_TITLE, folder: '訂單/用例', owner: '訂單域架構師',
      summary: '訂單建立後，分倉服務選定發貨倉，庫存中心在選定的倉預佔庫存；無倉可用時返回缺貨原因。',
      tags: [], fields: { actor: '上層用例（訂單中心）', entry: '子流程', trigger: '訂單已建立，狀態「待預佔」', goal: '為訂單選定發貨倉並鎖定庫存', result: '選定發貨倉；選定倉的已預佔庫存增加；無倉可用時返回缺貨原因', process: S.fulfil },
      body
    }, principal));
    child = lib.get(result.id);
  }
  const childPublished = !!child.pub;

  // 父用例：客服代客下單，第 2 步包含子用例；子用例還沒有發布時先標〈未追蹤〉，發布父用例時一併發布
  const body = `## 概述

客服在客服工作台替顧客下單：[[${S['order-center']}]] 建立代客訂單，走《${CHILD_TITLE}》選倉並預佔庫存，成功後給顧客發支付鏈接。

## 前置條件

- 顧客已在電話或在線客服裡確認商品、數量和收貨地址

## 主路徑

1. [[${S['order-center']}]]：客服提交代客訂單，校驗 SKU 在售和收貨地址後建立訂單，狀態「待預佔」
   - 代碼：${code('order-center', 'order/agent/AgentOrderController.java', 'AgentOrderController.create')}
   - 寫：[[${S['sales-order']}]]
2. [[${child.id}]]：為代客訂單選倉並預佔庫存${childPublished ? '' : '〈未追蹤〉'}
3. [[${S['order-center']}]]：預佔成功後把訂單置為「待支付」，給顧客發支付鏈接短信
   - 代碼：${code('order-center', 'order/agent/AgentOrderService.java', 'AgentOrderService.sendPayLink')}
   - 寫：[[${S['sales-order']}]]

## 分支

### 2a 預佔失敗（從第 2 步）

1. [[${S['order-center']}]]：提示客服庫存不足，訂單保留為「待預佔」由客服改單〈推測〉
   - 說明：來自客服組長的描述，還沒找到對應的代碼

## 已知未知

- 支付鏈接的有效期以哪個配置為準：未收錄。

## 變更說明

- 第一版：第 2 步包含《${CHILD_TITLE}》。
`;
  const { result } = await store.tx(principal, docMessages.usecaseCreate, t => lib.create(t, {
    template: tplId, title: PARENT_TITLE, folder: '訂單/用例', owner: '訂單域架構師',
    summary: '客服在客服工作台替顧客下單：訂單中心建立代客訂單，選倉並預佔庫存後給顧客發支付鏈接。',
    tags: [], fields: { actor: '客服（經客服工作台）', entry: '頁面', trigger: '客服工作台 › 代客下單 › 提交', goal: '替顧客建立訂單並鎖定庫存，等顧客支付', result: '銷售訂單為「待支付」；顧客收到支付鏈接短信', process: S.fulfil },
    body
  }, principal));
  const withUsecases = childPublished ? [] : [child.id];
  const { result: pub } = await store.tx(principal, docMessages.publish, t => lib.publish(t, result.id, { note: '第一版', ...(withUsecases.length ? { withUsecases } : {}) }, principal));
  return { child: child.id, parent: result.id, withUsecases: (pub.withUsecases || []).map(x => x.id) };
}

async function seedScenarioSample(ctx, principal) {
  const store = ctx.store;
  const lib = store.docs;
  const S = sampleSubjects(store);
  const tpl = lib.usecaseTemplate();
  const code = (repo, file, symbol) => [`code://${repo}/src/main/java/com/example/${file}#${symbol}`];
  const order = (text, symbol, extra = {}) => ({ system: S['order-center'], text, code: code('order-center', `order/pay/${symbol.split('.')[0]}.java`, symbol), ...extra });
  const submit = { name: '提交訂單', via: { type: 'http', through: 'POST /order/v1/orders', from: '顧客' }, steps: ['1'], result: '訂單號和應付金額', state: '等待支付' };
  const norm = normalizePathInput({
    overview: `訂單預佔庫存後等顧客付款。[[${S['order-center']}]] 收到支付結果就轉為待發貨；30 分鐘內沒有付款，由定時任務取消訂單，並請 [[${S['inv-center']}]] 釋放已預佔的庫存。`,
    preconditions: ['選倉和預佔庫存已經成功，見《顧客提交訂單：預佔庫存並分倉》'],
    paths: [
      { steps: [
        order('把訂單置為「待支付」，登記 30 分鐘後的支付到期檢查', 'PayWaitService.open', { writes: [S['sales-order']] }),
        order('讀取訂單，核對現在的狀態', 'PayWaitService.load', { reads: [S['sales-order']], notes: ['付款通知和到期檢查都從這一步開始，按訂單狀態決定走哪一條'] }),
        order('仍是「待支付」：把訂單置為「已取消」', 'PayWaitService.cancel', { writes: [S['sales-order']] }),
        { system: S['inv-center'], text: '釋放這筆訂單預佔的庫存', via: { type: 'http', through: 'POST /inventory/v1/releases', from: S['order-center'] }, code: code('inventory-center', 'inv/reserve/ReserveService.java', 'ReserveService.release'), writes: [S.reserved] }
      ] },
      { id: '2a', name: '收到付款', from: 2, then: 'end', steps: [order('記錄支付結果，把訂單置為「待發貨」', 'PayWaitService.paid', { writes: [S['sales-order']] })] },
      { id: '2b', name: '訂單已經付款或取消', from: 2, then: 'end', steps: [order('忽略這次檢查，狀態不變', 'PayWaitService.ignore')] }
    ],
    scenarios: [
      { name: '逾時未付，自動取消', note: '顧客下單後沒有付款', requests: [
        submit,
        { name: '支付到期檢查', time: '30 分鐘後', via: { type: 'job', through: 'checkPayDeadline', from: '定時任務平台' }, steps: ['2', '3', '4'], result: '已釋放預佔庫存', state: '已取消', done: true }
      ] },
      { name: '準時付款', note: '付款以後，到期檢查照樣會來，但什麼都不改', requests: [
        submit,
        { name: '支付結果通知', time: '30 分鐘內', via: { type: 'http', through: 'POST /order/v1/payments/callback', from: '支付平台' }, steps: ['2', '2a.1'], result: '已收到', state: '待發貨' },
        { name: '支付到期檢查', time: '下單滿 30 分鐘', via: { type: 'job', through: 'checkPayDeadline', from: '定時任務平台' }, steps: ['2', '2b.1'], result: '不用處理', state: '待發貨', done: true }
      ] }
    ],
    constraints: ['取消和付款同時發生時，以先寫入的狀態為準。'],
    unknowns: ['取消以後才到的付款如何退款：未收錄。'],
    changes: ['第一版：主路徑是逾時取消，付款和重複檢查是分支。']
  });
  const { result } = await store.tx(principal, docMessages.usecaseCreate, t => lib.create(t, {
    template: tpl.id, title: SCENARIO_TITLE, folder: '訂單/用例', owner: '訂單域架構師',
    summary: '訂單預佔庫存後等待支付：準時付款轉為待發貨；30 分鐘未支付由定時任務取消，並釋放已預佔的庫存。',
    tags: [], fields: { actor: '顧客、支付平台、定時任務平台', entry: '接口', trigger: 'POST /order/v1/orders', goal: '在期限內收到付款；收不到就取消訂單、放回庫存', result: '訂單為「待發貨」；或「已取消」，預佔的庫存已釋放', process: S.fulfil },
    body: bodyWithPath('', norm, 'zh-TW')
  }, principal));
  await store.tx(principal, docMessages.publish, t => lib.publish(t, result.id, { note: '第一版' }, principal));
  return result.id;
}
