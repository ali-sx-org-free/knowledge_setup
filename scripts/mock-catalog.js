// 模擬一個「通用只讀調用」場景（docs/api/structured-inputs.md）：入參說明調用哪個接口的哪個方法、參數是什麼、
// 從響應的哪個位置取值。服務、方法、編碼都是虛構的，只在記憶體裡查表，不連任何真實服務。
// 演示環境（scripts/rpa-demo.js）和測試（test/fetch-structured*.test.js）共用。
import { isDeepStrictEqual } from 'node:util';

export const CATALOG_SCENE = 'demo-catalog-read';
const SERVICE = 'demo.catalog.ReadService';
const STRING = 'java.lang.String';

export const CATALOG = {
  '0042': { key: '0042', label: '示例項', status: 'ACTIVE', alias: 'sample-item' },
  '0043': { key: '0043', label: '備用項', status: 'RETIRED', alias: 'spare-item' }
};
/** 分頁查詢返回的游標：288 個字，內容沒有意義，調用者原樣帶回來就是下一頁。 */
export const PAGE_CURSOR = 'Ab09_-+='.repeat(36);
const one = entry => (entry ? { success: true, code: 200, data: { ...entry } } : { success: false, code: 404, data: null });
/** 模擬服務：方法名（參數類型）→ 業務響應。echo* 只把收到的參數原樣放進 data，用來核對型別。 */
const METHODS = {
  'findMany(java.util.List)': keys => ({ success: true, code: 200, data: Object.fromEntries(keys.filter(k => CATALOG[k]).map(k => [k, { label: CATALOG[k].label, status: CATALOG[k].status }])) }),
  'findByKey(java.lang.String)': key => one(CATALOG[key]),
  'findByAlias(java.lang.String)': alias => one(Object.values(CATALOG).find(x => x.alias === alias)),
  'findPage(demo.catalog.Query,java.util.List,java.lang.String)': (query, ids, cursor) => {
    const start = cursor === null ? 0 : cursor === PAGE_CURSOR ? 1 : -1;
    if (start < 0) return { success: false, code: 410, data: null };
    const entry = Object.values(CATALOG)[start];
    // received 把收到的參數原樣帶回來，用來核對有沒有截斷或改變型別
    return { success: true, code: 200, data: { items: [{ ...entry }], total: Object.keys(CATALOG).length, nextCursor: start === 0 ? PAGE_CURSOR : null, received: [query, ids, cursor] } };
  },
  'countAll()': () => ({ success: true, code: 200, data: Object.keys(CATALOG).length }),
  'echoPair(java.lang.String,java.lang.String)': (...args) => ({ success: true, code: 200, data: args.join('|') }),
  'echoAll(java.lang.String,java.util.Map,java.util.List,java.lang.Integer,java.lang.Boolean)': (...args) => ({ success: true, code: 200, data: JSON.stringify(args) })
};

/** JSON Pointer（RFC 6901）；找不到返回 undefined。 */
const pointer = (doc, path) => path.split('/').slice(1).reduce((o, k) => (o !== null && typeof o === 'object' && Object.hasOwn(o, k.replace(/~1/g, '/').replace(/~0/g, '~')) ? o[k.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined), doc);

const INPUTS = {
  interfaceName: { type: 'string', description: '接口全名' },
  version: { type: 'string', default: '1.0.0', description: '服務版本' },
  group: { type: 'string', default: 'DEMO', description: '服務分組' },
  method: { type: 'string', description: '方法名' },
  paramTypes: { type: 'array', default: [], description: '方法簽名：按順序列出參數類型' },
  args: { type: 'array', default: [], description: '按位置傳的參數，一個元素對應一個參數' },
  requiredPaths: { type: 'array', default: [], description: '響應裡必須有的位置（JSON Pointer）' },
  expected: { type: 'object', default: { '/success': true }, description: '響應裡必須等於的值：位置 → 值' },
  resultPath: { type: 'string', default: '', description: '從響應的哪個位置取值；空字串是整個響應' }
};

/** 運行一次：和真的場景一樣，方法不存在、業務失敗或缺少必要位置時運行失敗，不返回業務值。 */
export function runCatalog(given) {
  const input = Object.fromEntries(Object.entries(INPUTS).map(([k, s]) => [k, Object.hasOwn(given, k) ? given[k] : s.default]));
  for (const [k, s] of Object.entries(INPUTS)) {
    const v = input[k];
    if (s.type === 'array' ? !Array.isArray(v) : s.type === 'object' ? !v || typeof v !== 'object' || Array.isArray(v) : typeof v !== s.type) throw new Error(`input ${k} must be ${s.type}`);
  }
  if (input.interfaceName !== SERVICE || input.version !== '1.0.0' || input.group !== 'DEMO') throw new Error('service not found');
  const signature = `${input.method}(${input.paramTypes.join(',')})`;
  const call = Object.hasOwn(METHODS, signature) ? METHODS[signature] : null;
  if (!call || input.args.length !== input.paramTypes.length) throw new Error(`no such method: ${signature}`);
  const response = call(...input.args);
  for (const [p, want] of Object.entries(input.expected)) if (!isDeepStrictEqual(pointer(response, p), want)) throw new Error(`unexpected response at ${p}`);
  for (const p of input.requiredPaths) if (pointer(response, p) === undefined) throw new Error(`response has no ${p}`);
  const value = pointer(response, input.resultPath);
  if (value === undefined) throw new Error(`response has no ${input.resultPath}`);
  return { interfaceName: input.interfaceName, method: input.method, response: { value } };
}

const contract = (inputs = INPUTS) => ({ deadline: 60000, verify: 1, inputs, outputs: { interfaceName: { type: 'string' }, method: { type: 'string', description: '實際調用的方法' }, response: { type: 'object', description: '取到的值在 value 裡' } } });
/** v2 把 args 改成了對象：示範升級後型別不相容，不能直接沿用舊映射。 */
export const catalogScene = () => ({
  id: CATALOG_SCENE, name: '示例目錄-通用只讀調用', category: 'demo', domainId: 'demo', published: 1, run: runCatalog,
  description: '按接口、方法和參數調用示例目錄服務，返回響應裡指定位置的值。虛構數據。',
  revisions: { 1: contract(), 2: contract({ ...INPUTS, args: { type: 'object', default: {}, description: '按名稱傳的參數' } }) }
});

/** 這個場景裡決定「調用什麼」的入參：登記在管道的 rpa.operationInputs。 */
export const CATALOG_OPERATION = ['interfaceName', 'version', 'group', 'method', 'paramTypes'];

/** 「1 通用 + 3 專用」四個取值 Action（預設已確認只讀並啟用；extra 可以覆蓋任何欄位）。 */
export function catalogActions(pipelineId, extra = {}) {
  const service = { interfaceName: SERVICE, version: '1.0.0', group: 'DEMO' };
  const expected = { '/success': true, '/code': 200 };
  const key = { name: 'key', label: '編碼', type: 'string', required: true, pattern: '[0-9]{4}', example: '0042' };
  const action = (name, method, { inputs, rpa, combinations, label, description, questions }) => ({
    name, kind: '取值', pipelineId, objectKinds: ['接口'], permission: 'consumer', enabled: true, review: { readOnly: true }, description,
    rpa: { sceneId: CATALOG_SCENE, revision: 1, contentHash: `hash-${CATALOG_SCENE}-v1`, inputs: { ...service, method, ...rpa, expected }, ...(combinations ? { combinations } : {}) },
    check: { mode: 'exists', expect: [{ output: 'interfaceName', equals: SERVICE }, { output: 'method', equals: method }] },
    inputs, result: { shape: 'value', primary: 'response.value', fields: [{ name: 'response.value', label }] },
    answers: { questions, keywords: ['示例目錄'] }, cacheSec: 0, ...extra
  });
  const pick = (method, field) => ({ method, paramTypes: [STRING], resultPath: `/data/${field}` });
  return {
    general: action('示例目錄：通用只讀查詢', '{input.by}', {
      description: '按編碼或別名查一個目錄項的名稱或狀態。只能用列出的四種組合。', label: '結果', questions: ['示例目錄裡 0042 現在的狀態是什麼？'],
      inputs: [
        { name: 'by', label: '查詢方式', type: 'string', required: true, enum: ['findByKey', 'findByAlias'] },
        { name: 'value', label: '查詢值', type: 'string', required: true, pattern: '[0-9A-Za-z-]{1,32}', example: '0042' },
        { name: 'field', label: '返回欄位', type: 'string', required: true, enum: ['label', 'status'] }
      ],
      rpa: { paramTypes: [STRING], args: ['{input.value}'], requiredPaths: ['/data/{input.field}'], resultPath: '/data/{input.field}' },
      combinations: [pick('findByKey', 'label'), pick('findByKey', 'status'), pick('findByAlias', 'label'), pick('findByAlias', 'status')]
    }),
    nameByKey: action('示例目錄：按編碼查名稱', 'findMany', {
      description: '按 4 位編碼查目錄項的名稱。', label: '名稱', questions: ['示例目錄編碼 0042 現在叫什麼名稱？'], inputs: [key],
      rpa: { paramTypes: ['java.util.List'], args: [['{input.key}']], requiredPaths: ['/data/{input.key}'], resultPath: '/data/{input.key}/label' }
    }),
    statusByKey: action('示例目錄：按編碼查狀態', 'findByKey', {
      description: '按 4 位編碼查目錄項的狀態。', label: '狀態', questions: ['示例目錄編碼 0042 現在是什麼狀態？'], inputs: [key],
      rpa: { paramTypes: [STRING], args: ['{input.key}'], requiredPaths: ['/data/status'], resultPath: '/data/status' }
    }),
    keyByAlias: action('示例目錄：按別名查編碼', 'findByAlias', {
      description: '按別名反查目錄項的編碼。', label: '編碼', questions: ['示例目錄別名 sample-item 現在的編碼是多少？'],
      inputs: [{ name: 'alias', label: '別名', type: 'string', required: true, pattern: '[a-z]+(-[a-z]+)*', example: 'sample-item' }],
      rpa: { paramTypes: [STRING], args: ['{input.alias}'], requiredPaths: ['/data/key'], resultPath: '/data/key' }
    })
  };
}

/**
 * 分頁查詢：查詢條件是對象、編碼是整數陣列、游標是長文字，三個都由調用者原樣給（docs/api/input-contracts.md）。
 * 省略游標時傳 null，參數的個數固定；接口和方法仍然寫死。
 */
export const pagedAction = (pipelineId, extra = {}) => ({
  name: '示例目錄：分頁查詢', kind: '取值', pipelineId, objectKinds: ['接口'], permission: 'consumer', enabled: true, review: { readOnly: true },
  description: '按查詢條件和編碼分頁列出目錄項；翻頁時把返回的 nextCursor 原樣帶回來。',
  rpa: {
    sceneId: CATALOG_SCENE, revision: 1, contentHash: `hash-${CATALOG_SCENE}-v1`,
    inputs: { interfaceName: SERVICE, version: '1.0.0', group: 'DEMO', method: 'findPage', paramTypes: ['demo.catalog.Query', 'java.util.List', STRING], args: ['{input.query}', '{input.ids}', '{input.cursor}'], resultPath: '/data', expected: { '/success': true, '/code': 200 } }
  },
  check: { mode: 'exists', expect: [{ output: 'interfaceName', equals: SERVICE }, { output: 'method', equals: 'findPage' }] },
  inputs: [
    {
      name: 'query', label: '查詢條件', type: 'object', required: true,
      schema: {
        type: 'object', additionalProperties: false, required: ['code', 'options', 'pad'],
        properties: {
          code: { type: 'string', pattern: '^D[0-9]{3}$' },
          options: {
            type: 'object', additionalProperties: false, required: ['limit', 'active', 'note', 'labels'],
            properties: { limit: { type: 'integer', minimum: 0, maximum: 100 }, active: { type: 'boolean' }, note: { type: ['string', 'null'], maxLength: 64 }, labels: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 16 } } }
          },
          pad: { type: 'string', maxLength: 1024, pattern: '^x+$' }
        }
      },
      example: { code: 'D001', options: { limit: 0, active: false, note: null, labels: ['A', 'A'] }, pad: 'x' }
    },
    { name: 'ids', label: '編碼', type: 'array', required: true, schema: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'integer', minimum: 1 } }, example: [1, 1, 2] },
    { name: 'cursor', label: '續傳游標', type: 'string', required: false, nullable: true, default: null, maxLength: 1024, pattern: '^[A-Za-z0-9_+=/-]+$' }
  ],
  result: { shape: 'record', primary: 'response.value.total', fields: [{ name: 'response.value.total', label: '總數', type: 'integer' }, { name: 'response.value.items', label: '本頁內容' }, { name: 'response.value.nextCursor', label: '下一頁游標', private: true }] },
  answers: { questions: ['示例目錄現在一共有多少項？'], keywords: ['示例目錄', '分頁'] }, cacheSec: 0, ...extra
});

/** 演示資料：在管道上登記 operationInputs，建四個 Action 和一個分頁查詢，掛到接口客體，再綁到主體「示例目錄」。返回各個 Action 的 ID。 */
export async function seedCatalogDemo(ctx, principal, pipelineId) {
  const S = ctx.store;
  return (await S.tx(principal, '[演示] 結構化入參：示例目錄', t => {
    const p = S.pipelines.get(pipelineId);
    S.upsertPipeline(t, { ...p, rpa: { ...p.rpa, operationInputs: { ...p.rpa.operationInputs, [CATALOG_SCENE]: CATALOG_OPERATION } } }, principal);
    const ids = Object.fromEntries(Object.entries({ ...catalogActions(pipelineId), paged: pagedAction(pipelineId) }).map(([k, a]) => [k, S.upsertAction(t, a, principal).id]));
    const object = S.createObject(t, { name: '示例目錄讀取接口', category: '數字', kind: '接口', locator: SERVICE, actionIds: Object.values(ids), description: '虛構的只讀接口' }, principal);
    const subject = S.createSubject(t, { name: '示例目錄', type: '業務對象', domain: 'PLN', definition: '虛構的編碼目錄：4 位編碼對應名稱、狀態和別名', owner: '示例組' }, principal);
    S.createBinding(t, subject.id, { objectId: object.id, note: '目錄讀取接口', level: 'L1' }, principal);
    return ids;
  })).result;
}
