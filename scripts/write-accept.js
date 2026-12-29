// 受控寫入的聯合驗收，止於預檢：不保存、不發布、不試跑、不執行（docs/api/action-write.md §10）。單檔，不依賴其他檔案。
//   KB_KEY=… node write-accept.js --base <地址> --policy <策略 id> [--draft ACT-0012] [--digest <策略檔 SHA-256>] [--need-execute] [--body 定義.json]
// 用要驗收的那把項目金鑰跑：管理員的結果證明不了項目金鑰已生效，這裡也只認金鑰，不支持密碼登入。
//   --draft         原來的取值草稿，核對它沒有變
//   --digest        核對服務載入的就是這一份策略檔
//   --need-execute  缺寫入執行權限也算不通過；不加時只報告有沒有
//   --body          寫入定義；策略不是 callerSql 時必填（要有 write.sql）。不帶時按策略自動組成
// 標準輸出不含金鑰、場景 ID、專案名、表名和 SQL，可以直接當回執；服務返回的錯誤說明可能含真實名稱，只寫到標準錯誤。
// 有一項不通過時退出碼是 1。
import fs from 'node:fs';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({ options: { base: { type: 'string' }, policy: { type: 'string' }, draft: { type: 'string' }, digest: { type: 'string' }, body: { type: 'string' }, 'need-execute': { type: 'boolean' } } });
const key = process.env.KB_KEY;
if (!o.base || !o.policy || !key) {
  console.error('用法：KB_KEY=<項目金鑰> node write-accept.js --base <地址> --policy <策略 id> [--draft ACT-0012] [--digest <SHA-256>] [--need-execute] [--body 定義.json]');
  process.exit(1);
}

const rows = [];
let failed = false;
const note = text => console.error(`（不要貼進回執）${text}`);
const row = (mark, name, text) => { rows.push(`| ${name} | ${mark} ${String(text).replace(/\|/g, '／')} |`); if (mark === '✗') failed = true; };
const must = (ok, name, good, bad = good) => { row(ok ? '✓' : '✗', name, ok ? good : bad); return ok; };
const hash = v => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');

async function call(method, path, body) {
  const res = await fetch(new URL(`/api/v1${path}`, o.base), { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(90000) });
  const json = await res.json().catch(() => null);
  return { status: res.status, data: json?.data, code: json?.error?.code || null, message: json?.error?.message || null, warnings: json?.warnings || [] };
}
const get = async path => { const r = await call('GET', path); if (r.status !== 200) throw new Error(`GET ${path.split('?')[0]} → ${r.status} ${r.code || ''}`); return r.data; };
/** 這支腳本唯一會送出的 POST：dryRun 不是布林值 true、或帶了 version、id 就不送。 */
async function preview(body) {
  if (body?.dryRun !== true || Object.hasOwn(body, 'version') || Object.hasOwn(body, 'id')) throw new Error('定義必須是新建的預檢：dryRun 要是布林值 true，不能帶 version 或 id。沒有送出請求');
  return call('POST', '/actions', body);
}
const snapshot = async () => {
  const [actions, writes] = [await get('/actions'), await get('/action-executions?kind=write&limit=500')];
  return { actions: new Map(actions.map(a => [a.id, { kind: a.kind, enabled: a.enabled !== false, hash: hash(a) }])), writes: new Set(writes.map(e => e.id)) };
};

async function main() {
  const version = (await get('/status')).version;
  const w = await get('/write-policy');
  const loaded = w.configured && !w.error;
  must(loaded, '策略載入', `成功，v${version}，SHA-256 ${String(w.digest).slice(0, 12)}…`, w.configured ? `策略檔不能用（v${version}）` : `服務沒有設定策略檔（v${version}）`);
  if (w.error) note(w.error);
  if (o.digest) must(w.digest === o.digest.trim().toLowerCase(), '策略檔內容', '和指定的 SHA-256 一致', '和指定的 SHA-256 不一致：這個節點讀的不是同一份檔案');
  const p = (w.policies || []).find(x => x.id === o.policy);
  if (loaded) must(p, '目標策略', '在已載入的策略裡', '不在已載入的策略裡');
  must(w.can.publish, '寫入發布權限', '有', '沒有 actions:publish-write');
  if (w.can.execute || o['need-execute']) must(w.can.execute, '寫入執行權限', '有', '沒有 actions:execute-write');
  else row('–', '寫入執行權限', '沒有（這次預檢不需要，實際建表前再授予）');

  let body = o.body ? JSON.parse(fs.readFileSync(o.body, 'utf8')) : null;
  if (!body && p && !p.query.callerSql) throw new Error('這條策略的查詢寫在定義裡：請用 --body 提供含 write.sql 的定義');
  body ||= p && { name: '寫入預檢（不保存）', kind: '寫入', pipelineId: p.pipelineId, permission: 'contributor', rpa: { sceneId: p.sceneId, revision: p.revision, contentHash: p.contentHash }, enabled: true, review: { controlledWrite: true, readOnly: false }, dryRun: true };
  if (body) {
    const before = await snapshot();
    const r = await preview(body);
    const d = r.data || {};
    const ok = r.status === 200 && d.dryRun === true && d.created === true && d.publish === true && typeof d.reviewVersion === 'string' && !!d.reviewVersion;
    must(ok, '聯合預檢', `HTTP 200，取得審核版本 ${String(d.reviewVersion).slice(0, 12)}…`, `HTTP ${r.status} ${r.code || ''} ${r.code ? '' : '返回的欄位不符合預期'}`);
    if (r.message) note(r.message);
    r.warnings.forEach(note);
    if (ok) must(d.policy?.id === o.policy, '預檢用的策略', '就是目標策略', '不是目標策略');
    row(r.warnings.length ? '!' : '✓', '警告', r.warnings.length ? `${r.warnings.length} 條，內容在標準錯誤` : '無');
    const after = await snapshot();
    const added = [...after.actions.keys()].filter(id => !before.actions.has(id));
    const writes = [...after.writes].filter(id => !before.writes.has(id));
    must(!added.length, '新增 Action', '0', `${added.length}（${added.join('、')}）：請確認是不是別人同時建的`);
    must(!writes.length, '新增寫入執行', '0，知識庫沒有派發建表', `${writes.length}（${writes.join('、')}）：請確認是不是別人同時執行的`);
    if (o.draft) {
      const [a, b] = [before.actions.get(o.draft), after.actions.get(o.draft)];
      must(a && b && a.hash === b.hash, '原草稿', `沒有變（${b?.kind}，${b?.enabled ? '已啟用' : '未啟用'}）`, a ? '在驗收期間變了' : '找不到這個 Action');
      if (b?.enabled && b.kind !== '寫入') row('!', '原草稿狀態', '它是啟用的只讀 Action：策略載入後會被擋下，請停用');
    }
  } else row('–', '聯合預檢', '未執行：先處理上面的問題');
  console.log(`| 回執項 | 結果 |\n|---|---|\n${rows.join('\n')}\n\n${failed ? '不通過' : '通過'}。這次只讀取和預檢，沒有保存、發布或執行。`);
  if (failed) process.exitCode = 1;
}

main().catch(err => { console.error(`✗ ${err.message}`); process.exitCode = 1; });
