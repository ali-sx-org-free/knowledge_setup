// 文檔庫附件（第一步：CSV），設計見 docs/design/document-attachments.md §11.3。
// 上傳與編碼、拒絕、同名、隨文檔發布、草稿 etag 涵蓋附件、§5.4 權限推導、讀者可見性、舊版本、JSON 行與差異、
// 在 Git 中直接操作、下載回應頭。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer } from './helpers.js';
import { parseCsv, analyzeCsv, detectDelimiter, isFormulaLike } from '../web/assets/csv.js';
import { csvDiff } from '../src/services/csv-diff.js';

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const SCOPE = 'docs:publish';
const KB_BODY = extra => `## 概述

可售庫存是可以下單佔用的庫存。

## 詳細說明

見 [[S-INV-0012]]，按 SKU + 倉庫計算。
${extra ? `\n${extra}\n` : ''}`;
const TEMPLATE_CSV = '調撥單號,調出倉,調入倉,SKU,數量\nTO-001,SH01,SZ02,SKU-10023,120\nTO-002,SH01,BJ01,SKU-10024,30\n';

async function seeded() {
  const s = await startServer();
  const r = await s.admin('POST', '/admin/api/seed');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return s;
}

/** 發放金鑰：返回 { id, secret, call, send }；send 上傳原始位元組。 */
async function issue(s, body) {
  const r = await s.admin('POST', '/admin/api/keys', body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const secret = r.body.data.secret;
  const auth = { authorization: `Bearer ${secret}` };
  return {
    id: r.body.data.id,
    call: (method, p, b) => s.call(method, p, b, auth),
    send: (p, data, headers = {}) => raw(s, 'POST', p, data, { ...auth, ...headers }),
    get: p => raw(s, 'GET', p, undefined, auth)
  };
}

async function raw(s, method, p, data, headers = {}) {
  const res = await fetch(s.base + p, { method, headers: { 'content-type': 'text/csv', ...headers }, body: data });
  const buf = Buffer.from(await res.arrayBuffer());
  let body;
  try { body = JSON.parse(buf.toString('utf8')); } catch { body = buf; }
  return { status: res.status, body, headers: res.headers, buf };
}

const repoRoot = s => s.srv.ctx.store.root;
const lastCommits = async (s, n = 1) => (await s.admin('GET', `/admin/api/log?limit=${n}`)).body.data;
const enc = encodeURIComponent;

test('CSV 解析：引號、分隔符、儲存格內換行、公式判斷', () => {
  const p = parseCsv('a,b,c\n"x, y","He said ""hi""","line1\nline2"\n1,2,3\n');
  assert.equal(p.error, undefined);
  assert.deepEqual(p.records.map(r => r.cells), [['a', 'b', 'c'], ['x, y', 'He said "hi"', 'line1\nline2'], ['1', '2', '3']]);
  assert.deepEqual(p.records.map(r => r.line), [1, 2, 4]);
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(detectDelimiter('a\tb,c\n'), '\t');
  assert.equal(detectDelimiter('"a;b",c\n'), ',');
  assert.equal(parseCsv('a,b\n"x,1\n2,3\n').error.line, 2);
  assert.ok(isFormulaLike('=SUM(A1:A2)'));
  assert.ok(isFormulaLike('@cmd'));
  assert.ok(!isFormulaLike('-12.5'));
  assert.ok(!isFormulaLike('+86'));
  assert.ok(!isFormulaLike('-'));
  const a = analyzeCsv('a,b\n1,2\n3\n=1+1,x\n');
  assert.equal(a.rows, 3);
  assert.equal(a.columns, 2);
  assert.equal(a.inconsistentCount, 1);
  assert.equal(a.formulaCount, 1);
  const d = csvDiff('id,qty\n1,10\n2,20\n3,30\n', 'id,qty,batch\n1,10,A\n2,25,B\n4,40,C\n');
  assert.deepEqual(d.columns.map(c => [c.name, c.state]), [['id', 'same'], ['qty', 'same'], ['batch', 'added']]);
  assert.equal(d.stats.changed, 2);
  assert.equal(d.stats.unchanged, 1);
  assert.deepEqual(d.rows.find(r => r.op === '~').changed, [1]);
});

test('上傳：UTF-8、帶 BOM、GBK 都保存為 UTF-8 帶 BOM，其餘位元組不變；草稿只有 contributor 看得到', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const writer = await issue(s, { name: '寫手', kind: 'human', role: 'contributor' });
  const reader = await issue(s, { name: '讀者', kind: 'human', role: 'consumer' });

  const plain = Buffer.from(TEMPLATE_CSV, 'utf8');
  const r1 = await writer.send(`/api/v1/files?name=${enc('盤點單導入模板.csv')}&folder=${enc('庫存/SOP')}&summary=${enc('批量建調撥單時導入的模板')}&tags=SOP,模板`, plain);
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  const f1 = r1.body.data;
  assert.match(f1.id, /^FILE-\d{4}$/);
  assert.equal(f1.status, '草稿');
  assert.equal(f1.version, null);
  assert.equal(f1.folder, '庫存/SOP');
  assert.equal(f1.markdown, `[[${f1.id}]]`);
  assert.deepEqual(f1.normalized, { from: 'utf-8', to: 'utf-8', bom: true });
  assert.equal(f1.csv.columns, 5);
  assert.equal(f1.csv.rows, 2);
  assert.deepEqual(f1.csv.header, ['調撥單號', '調出倉', '調入倉', 'SKU', '數量']);
  assert.equal(f1.pending.version, 1);
  assert.match(r1.body.commit, /^[0-9a-f]+$/);
  const stored = await fs.readFile(path.join(repoRoot(s), 'docs/_drafts', `${f1.id}.csv`));
  assert.deepEqual(stored, Buffer.concat([BOM, plain]));
  const meta = await fs.readFile(path.join(repoRoot(s), 'docs/_files', `${f1.id}.yaml`), 'utf8');
  assert.match(meta, /status: 草稿/);
  assert.match(meta, new RegExp(`blob: ${f1.pending.blob}`));
  assert.match((await lastCommits(s))[0].subject, new RegExp(`^\\[附件\\] 上傳 ${f1.id}《盤點單導入模板.csv》`));

  // 帶 BOM 的原樣保存；名稱用 X-File-Name（URL 編碼）
  const withBom = Buffer.concat([BOM, Buffer.from('倉庫代碼,名稱\nSH01,上海一號倉\n', 'utf8')]);
  const r2 = await writer.send(`/api/v1/files?folder=${enc('庫存/SOP')}`, withBom, { 'x-file-name': enc('倉庫代碼對照表.csv') });
  assert.equal(r2.status, 201, JSON.stringify(r2.body));
  assert.equal(r2.body.data.normalized, null);
  assert.deepEqual(await fs.readFile(path.join(repoRoot(s), 'docs/_drafts', `${r2.body.data.id}.csv`)), withBom);

  // GBK（Excel 中文版另存為 CSV 的預設）轉成 UTF-8 帶 BOM
  const gbk = Buffer.from('b2d6bfe2b4fac2eb2cc3fbb3c60a534830312cc9cfbaa3d2bbbac5b2d60a', 'hex'); // 倉庫代碼,名稱\nSH01,上海一號倉\n
  const r3 = await writer.send(`/api/v1/files?name=${enc('倉庫代碼GBK.csv')}`, gbk);
  assert.equal(r3.status, 201, JSON.stringify(r3.body));
  assert.equal(r3.body.data.normalized.from, 'gb18030');
  assert.ok(r3.body.warnings.some(w => /GBK/.test(w)));
  assert.equal(r3.body.data.folder, '通用');
  const g = await fs.readFile(path.join(repoRoot(s), 'docs/_drafts', `${r3.body.data.id}.csv`));
  assert.deepEqual(g, Buffer.concat([BOM, Buffer.from('仓库代码,名称\nSH01,上海一号仓\n', 'utf8')]));

  // 讀者看不到從未發布的附件
  assert.equal((await reader.call('GET', `/api/v1/files/${f1.id}`)).status, 404);
  // 讀者只看到示例裡已發布的《倉庫代碼對照表》；庫存/SOP 裡還有示例的《調撥單導入模板》（隨 DOC-0002 發布）
  assert.deepEqual((await reader.call('GET', '/api/v1/files')).body.data.map(x => x.name), ['倉庫代碼對照表.csv']);
  assert.equal((await writer.call('GET', `/api/v1/files?folder=${enc('庫存/SOP')}`)).body.data.length, 3);
  assert.equal((await reader.get(`/api/v1/files/${f1.id}/download`)).status, 404);
  // contributor 可以下載草稿與讀成 JSON
  const dl = await writer.get(`/api/v1/files/${f1.id}/download`);
  assert.equal(dl.status, 200);
  assert.deepEqual(dl.buf, Buffer.concat([BOM, plain]));
  const rows = await writer.call('GET', `/api/v1/files/${f1.id}/rows?limit=1`);
  assert.deepEqual(rows.body.data.columns, ['調撥單號', '調出倉', '調入倉', 'SKU', '數量']);
  assert.deepEqual(rows.body.data.rows, [['TO-001', 'SH01', 'SZ02', 'SKU-10023', '120']]);
  assert.equal(rows.body.data.next, 1);
  assert.equal(rows.body.data.total, 2);
});

test('拒絕：改了擴展名的 Excel、UTF-16、引號不成對、超過上限、含金鑰、含 DDE、不是 .csv；同名', async t => {
  const s = await startServer({ env: { KNOWLEDGE_CSV_MAX_MB: '1' } });
  t.after(() => s.close());
  const w = await issue(s, { name: '寫手', kind: 'human', role: 'contributor' });
  const up = (name, data) => w.send(`/api/v1/files?name=${enc(name)}`, data);
  const xlsx = Buffer.concat([Buffer.from('504b030414000600', 'hex'), Buffer.alloc(64)]);
  let r = await up('假的.csv', xlsx);
  assert.equal(r.status, 415);
  assert.equal(r.body.error.code, 'unsupported_media_type');
  r = await up('utf16.csv', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a,b\r\n', 'utf16le')]));
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, 'invalid_csv');
  r = await up('引號.csv', Buffer.from('a,b\n1,2\n"3,4\n5,6\n'));
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, 'invalid_csv');
  assert.equal(r.body.error.line, 3);
  r = await up('太大.csv', Buffer.alloc(1024 * 1024 + 2048, 'a'));
  assert.equal(r.status, 413);
  assert.equal(r.body.error.code, 'file_too_large');
  r = await up('太多行.csv', Buffer.from(`x\n${'1\n'.repeat(100001)}`));
  assert.equal(r.status, 413);
  assert.equal(r.body.error.code, 'file_too_large');
  r = await up('金鑰.csv', Buffer.from(`name,value\ntoken,ghp_${'a1'.repeat(20)}\n`));
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, 'secret_detected');
  r = await up('dde.csv', Buffer.from(`a,b\n1,"=cmd|' /C calc'!A0"\n`));
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, 'unsafe_content');
  r = await up('表格.xlsx', Buffer.from('a,b\n1,2\n'));
  assert.equal(r.status, 415);
  r = await w.send('/api/v1/files', Buffer.from('a,b\n'));
  assert.equal(r.status, 400);
  r = await up('空.csv', Buffer.from(''));
  assert.equal(r.status, 400);
  // 像公式的儲存格只提醒；列數不一致只提醒
  r = await up('公式.csv', Buffer.from('a,b\n=SUM(A1),2\n3\n'));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.csv.formulas, 1);
  assert.ok(r.body.warnings.some(x => /公式/.test(x)));
  assert.ok(r.body.warnings.some(x => /列數/.test(x)));
  // 同名：內容相同返回已有的；不同 409 並帶編號
  const again = await up('公式.csv', Buffer.from('a,b\n=SUM(A1),2\n3\n'));
  assert.equal(again.status, 200);
  assert.equal(again.body.data.duplicate, true);
  assert.equal(again.body.data.id, r.body.data.id);
  const clash = await up('公式.csv', Buffer.from('a,b\n1,2\n'));
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error.code, 'duplicate_name');
  assert.equal(clash.body.error.existing.id, r.body.data.id);
  assert.equal(clash.body.error.existing.etag, r.body.data.etag);
});

test('隨文檔發布：從未發布的附件和在本文檔上傳的新版本一起發布，同一提交；其他待發布版本不動；change.files 記版本', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const human = await issue(s, { name: '王五', kind: 'human', role: 'contributor' });
  const other = await issue(s, { name: '趙六', kind: 'human', role: 'contributor' });
  const reader = await issue(s, { name: '讀者', kind: 'human', role: 'consumer' });

  // 已發布的代碼表 A（v1），稍後在文檔裡上傳 v2；另一個已發布的 B，別處上傳了 v2（不隨文檔）
  const a = (await human.send(`/api/v1/files?name=${enc('倉庫代碼表.csv')}&folder=${enc('庫存')}`, Buffer.from('code,name\nSH01,上海\n'))).body.data;
  const b = (await human.send(`/api/v1/files?name=${enc('差異登記表.csv')}&folder=${enc('庫存')}`, Buffer.from('單號,差異\n'))).body.data;
  for (const f of [a, b]) {
    const p = await human.call('POST', `/api/v1/files/${f.id}/publish`, { note: '第一版' });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.data.version, 1);
  }
  const pub = await reader.call('GET', `/api/v1/files/${a.id}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.data.status, '已發布');
  assert.equal(pub.body.data.path, `docs/庫存/${a.id}-倉庫代碼表.csv`);
  assert.equal(pub.body.data.pending, null);
  await fs.access(path.join(repoRoot(s), pub.body.data.path));

  // 文檔草稿
  const doc = (await human.call('POST', '/api/v1/docs', { template: 'TPL-0001', title: '調撥口徑說明', folder: '庫存', summary: '調撥相關的口徑。', body: KB_BODY(), fields: { topic: ['S-INV-0012'] } })).body.data;
  // 在文檔裡上傳：新附件 C（從未發布）、A 的新版本
  const c = await human.send(`/api/v1/files?name=${enc('2026 年調撥記錄.csv')}&docId=${doc.id}`, Buffer.from('單號,數量\nTO-1,5\n'));
  assert.equal(c.status, 201);
  assert.equal(c.body.data.folder, '庫存');
  assert.equal(c.body.data.pending.forDoc, doc.id);
  const a2 = await human.send(`/api/v1/files/${a.id}/versions?base=${a.etag ? (await human.call('GET', `/api/v1/files/${a.id}`)).body.data.etag : ''}&docId=${doc.id}&note=${enc('增加批次號列')}`, Buffer.from('code,name,batch\nSH01,上海,B1\n'));
  assert.equal(a2.status, 201, JSON.stringify(a2.body));
  assert.equal(a2.body.data.pending.version, 2);
  assert.match((await lastCommits(s))[0].subject, new RegExp(`上傳新版本 ${a.id} v2（待發布，隨 ${doc.id}）：增加批次號列`));
  // 別處上傳的 B v2：不隨這篇文檔
  const b2 = await other.send(`/api/v1/files/${b.id}/versions`, Buffer.from('單號,差異,備註\n'));
  assert.equal(b2.status, 201);
  // base 不一致：409 file_conflict
  const conflict = await other.send(`/api/v1/files/${a.id}/versions?base=0000000000000000`, Buffer.from('code\n'));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'file_conflict');

  // 正文引用 A、B、C；保存草稿寫入 withFiles，D13 提示會一併發布
  const draft0 = (await human.call('GET', `/api/v1/docs/${doc.id}?draft=1`)).body.data;
  const saved = await human.call('PUT', `/api/v1/docs/${doc.id}/draft`, { etag: draft0.etag, body: KB_BODY(`## 相關知識\n\n代碼見 [[${a.id}]]，差異登記用 [[${b.id}]]。\n\n[[${c.body.data.id}]]`) });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.problems.filter(p => p.rule === 'D13' && p.level === 'warning').length, 2);
  const draft = (await human.call('GET', `/api/v1/docs/${doc.id}?draft=1`)).body.data;
  assert.deepEqual(Object.keys(draft.withFiles).sort(), [a.id, c.body.data.id].sort());
  const byId = Object.fromEntries(draft.attachments.map(x => [x.id, x]));
  assert.equal(byId[a.id].action, 'publish_version');
  assert.equal(byId[a.id].from, 1);
  assert.equal(byId[a.id].to, 2);
  assert.equal(byId[b.id].action, 'link');
  assert.equal(byId[b.id].version, 1);
  assert.equal(byId[c.body.data.id].action, 'publish_first');
  const raw0 = await fs.readFile(path.join(repoRoot(s), `docs/_drafts/${doc.id}.md`), 'utf8');
  assert.match(raw0, /withFiles:/);

  // dryRun 說明附件會發生什麼
  const dry = await human.call('POST', `/api/v1/docs/${doc.id}/publish`, { dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.data.attachments.length, 3);
  const published = await human.call('POST', `/api/v1/docs/${doc.id}/publish`, { note: '第一版' });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  const [commit] = await lastCommits(s);
  assert.match(commit.subject, new RegExp(`一併發布附件 ${a.id} v2、${c.body.data.id} v1`));
  // 同一提交：附件移到文件夾、草稿區清空、元數據更新
  const files = execFileSync('git', ['show', '--name-only', '--format=', commit.hash], { cwd: path.dirname(repoRoot(s)) }).toString();
  assert.match(files, new RegExp(`docs/庫存/${c.body.data.id}-2026 年調撥記錄.csv`));
  assert.match(files, new RegExp(`docs/_files/${a.id}.yaml`));
  assert.match(files, new RegExp(`docs/_drafts/${a.id}.csv`));
  const docNow = (await reader.call('GET', `/api/v1/docs/${doc.id}`)).body.data;
  assert.deepEqual(docNow.change.files, { [a.id]: 2, [b.id]: 1, [c.body.data.id]: 1 });
  assert.equal(docNow.files.length, 3);
  assert.equal(docNow.files.find(f => f.id === b.id).state, 'ok');
  assert.equal((await reader.call('GET', `/api/v1/files/${a.id}`)).body.data.version, 2);
  assert.equal((await reader.call('GET', `/api/v1/files/${c.body.data.id}`)).body.data.status, '已發布');
  // B 的待發布版本沒有動
  const bNow = (await human.call('GET', `/api/v1/files/${b.id}`)).body.data;
  assert.equal(bNow.version, 1);
  assert.equal(bNow.pending.version, 2);
  // 版本記錄：隨哪篇文檔發布
  assert.equal((await reader.call('GET', `/api/v1/files/${a.id}`)).body.data.versions[0].withDoc, doc.id);

  // 舊版本按 blob 讀出；讀者看不到待發布版本
  const v1 = await reader.get(`/api/v1/files/${a.id}/download?version=1`);
  assert.equal(v1.status, 200);
  assert.deepEqual(v1.buf, Buffer.concat([BOM, Buffer.from('code,name\nSH01,上海\n')]));
  assert.match(v1.headers.get('content-disposition'), /filename\*=UTF-8''%E5%80%89/);
  assert.equal((await reader.get(`/api/v1/files/${b.id}/download?pending=1`)).status, 403);
  // 單獨發布 B v2：更新引用它的文檔，不產生文檔的新版本；文檔頁的 fileUpdates
  const dryB = await human.call('POST', `/api/v1/files/${b.id}/publish`, { dryRun: true });
  assert.deepEqual(dryB.body.data.alsoUpdates, [doc.id]);
  assert.equal((await human.call('POST', `/api/v1/files/${b.id}/publish`, {})).status, 200);
  assert.match((await lastCommits(s))[0].subject, new RegExp(`\\[附件\\] 發布 ${b.id} v2（更新 ${doc.id}[，）]`));
  const after = (await reader.call('GET', `/api/v1/docs/${doc.id}`)).body.data;
  assert.equal(after.version, 1);
  assert.equal(after.fileUpdates[0].fileId, b.id);
  assert.equal(after.fileUpdates[0].version, 2);
  // 歷史版本按 change.files 顯示當時的附件版本
  const hist = (await reader.call('GET', `/api/v1/docs/${doc.id}?version=1`)).body.data;
  assert.equal(hist.files.find(f => f.id === b.id).atVersion, 1);

  // 差異：新增的列
  const diff = await human.call('GET', `/api/v1/files/${a.id}/diff?from=1&to=2`);
  assert.equal(diff.status, 200);
  assert.deepEqual(diff.body.data.table.columns.map(c => c.state), ['same', 'same', 'added']);
  assert.ok(diff.body.data.lines.hunks.length);
  // 全局搜索：附件內容
  const search = await reader.call('GET', `/api/v1/search?q=${enc('TO-1')}`);
  assert.equal(search.body.data.files[0].id, c.body.data.id);
  assert.equal(search.body.data.files[0].match.field, 'content');
  // Markdown 壓縮包含附件
  const zip = await reader.get('/api/v1/docs/export?format=zip');
  assert.equal(zip.status, 200);
  assert.ok(zip.buf.includes(Buffer.from(`${a.id}-倉庫代碼表.csv`)));
});

test('草稿 etag 涵蓋附件：在本文檔上傳新版本後授權發布帶舊 etag 返回 stale_draft；別處換了版本返回 stale_attachment', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const human = await issue(s, { name: '王五', kind: 'human', role: 'owner' });
  const agent = await issue(s, { name: '文檔助手', kind: 'agent', role: 'contributor', scopes: [SCOPE] });
  const plainAgent = await issue(s, { name: '寫手', kind: 'agent', role: 'contributor' });
  const doc = (await agent.call('POST', '/api/v1/docs', { template: 'TPL-0001', title: '授權發布帶附件', folder: '庫存', summary: '帶附件的條目。', body: KB_BODY(), fields: { topic: ['S-INV-0012'] } })).body.data;
  const f = (await agent.send(`/api/v1/files?name=${enc('明細.csv')}&docId=${doc.id}`, Buffer.from('a,b\n1,2\n'))).body.data;
  const put = await agent.call('PUT', `/api/v1/docs/${doc.id}/draft`, { etag: doc.etag, body: KB_BODY(`[[${f.id}]]`) });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const reviewed = put.body.data.etag;
  // 沒有發布權限的智能體：附件也不能單獨發布
  const no = await plainAgent.call('POST', `/api/v1/files/${f.id}/publish`, { dryRun: true });
  assert.equal(no.status, 403);
  assert.equal(no.body.error.code, 'agent_cannot_publish');
  // 用戶審閱後，附件換了內容（在本文檔上傳）：草稿 etag 跟著變
  const up = await agent.send(`/api/v1/files/${f.id}/versions?docId=${doc.id}`, Buffer.from('a,b\n1,3\n'));
  const now = (await agent.call('GET', `/api/v1/docs/${doc.id}?draft=1`)).body.data;
  assert.notEqual(now.etag, reviewed);
  // 回應告訴編輯器：草稿只因 withFiles 改寫，從哪個 etag 變成哪個（正文沒變，可以接著保存）
  assert.deepEqual(up.body.data.draft, { id: doc.id, from: reviewed, etag: now.etag });
  const stale = await agent.call('POST', `/api/v1/docs/${doc.id}/publish`, { etag: reviewed, note: '用戶已審閱' });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'stale_draft');
  // 別人替換了在本文檔上傳的待發布版本：草稿記下的附件跟著更新，草稿 etag 再變
  await human.send(`/api/v1/files/${f.id}/versions`, Buffer.from('a,b\n1,4\n'));
  const stale2 = await agent.call('POST', `/api/v1/docs/${doc.id}/publish`, { etag: now.etag, note: '用戶已審閱' });
  assert.equal(stale2.status, 409);
  assert.equal(stale2.body.error.code, 'stale_draft');
  // 引用了別處上傳、從未發布的附件；有人繞過這篇文檔換了它的內容：草稿記下的附件版本過期
  const g = (await human.send(`/api/v1/files?name=${enc('對照.csv')}`, Buffer.from('k,v\n1,2\n'))).body.data;
  const cur0 = (await agent.call('GET', `/api/v1/docs/${doc.id}?draft=1`)).body.data;
  const withG = await agent.call('PUT', `/api/v1/docs/${doc.id}/draft`, { etag: cur0.etag, body: KB_BODY(`[[${f.id}]] [[${g.id}]]`) });
  assert.equal(withG.status, 200, JSON.stringify(withG.body));
  assert.ok(withG.body.data.withFiles[g.id]);
  await human.send(`/api/v1/files/${g.id}/versions`, Buffer.from('k,v\n1,3\n'));
  const stale3 = await agent.call('POST', `/api/v1/docs/${doc.id}/publish`, { etag: withG.body.data.etag, note: '用戶已審閱' });
  assert.equal(stale3.status, 409);
  assert.equal(stale3.body.error.code, 'stale_attachment');
  // 重新保存後：附件不再隨文檔發布（待發布版本不是在本文檔上傳的），但從未發布的附件仍要一起發布
  const cur = (await agent.call('GET', `/api/v1/docs/${doc.id}?draft=1`)).body.data;
  const resaved = await agent.call('PUT', `/api/v1/docs/${doc.id}/draft`, { etag: cur.etag, body: cur.body });
  assert.equal(resaved.status, 200);
  const dry = await agent.call('POST', `/api/v1/docs/${doc.id}/publish`, { dryRun: true });
  assert.equal(dry.body.data.attachments[0].action, 'publish_first');
  const ok = await agent.call('POST', `/api/v1/docs/${doc.id}/publish`, { etag: dry.body.data.etag, note: '用戶已審閱並同意' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.data.method, 'delegated');
  const meta = (await human.call('GET', `/api/v1/files/${f.id}`)).body.data;
  assert.equal(meta.versions[0].method, 'delegated');
  assert.equal(meta.versions[0].scope, SCOPE);
  assert.equal(meta.versions[0].withDoc, doc.id);
  assert.equal(meta.versions[0].via, 'api');
  // 單獨發布：授權發布要附附件的 etag
  const v2 = await agent.send(`/api/v1/files/${f.id}/versions?base=${meta.etag}`, Buffer.from('a,b\n9,9\n'));
  assert.equal(v2.status, 201);
  const need = await agent.call('POST', `/api/v1/files/${f.id}/publish`, {});
  assert.equal(need.status, 400);
  assert.equal(need.body.error.code, 'etag_required');
  const wrong = await agent.call('POST', `/api/v1/files/${f.id}/publish`, { etag: 'ffffffffffffffff' });
  assert.equal(wrong.status, 409);
  assert.equal(wrong.body.error.code, 'stale_attachment');
  const good = await agent.call('POST', `/api/v1/files/${f.id}/publish`, { etag: v2.body.data.etag, note: '用戶已審閱' });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  assert.match((await lastCommits(s))[0].subject, /授權金鑰 文檔助手/);
});

test('權限推導：被 SOP（負責人審閱）引用的附件，貢獻者不能發布新版本；指定審閱人和四眼生效；丟棄與廢止', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const owner = await issue(s, { name: '倉儲域架構師', kind: 'human', role: 'owner' });
  const owner2 = await issue(s, { name: '另一位負責人', kind: 'human', role: 'owner' });
  const contributor = await issue(s, { name: '貢獻者', kind: 'human', role: 'contributor' });
  const reader = await issue(s, { name: '讀者', kind: 'human', role: 'consumer' });
  const f = (await contributor.send(`/api/v1/files?name=${enc('SOP 表單.csv')}&folder=${enc('庫存/SOP')}`, Buffer.from('a\n1\n'))).body.data;
  // 沒有被引用：貢獻者可以發布
  assert.equal((await contributor.call('POST', `/api/v1/files/${f.id}/publish`, {})).status, 200);
  // 負責人建一篇 SOP（approval: owner）引用它並發布
  const sop = await owner.call('GET', '/api/v1/docs?q=' + enc('跨倉調撥作業 SOP') + '&drafts=1');
  const sopId = sop.body.data[0].id;
  const d = (await owner.call('GET', `/api/v1/docs/${sopId}?draft=1`)).body.data;
  const body = d.body.replace('<!-- 提示：常見異常、處理方式和升級對象 -->', '- 數量不符：倉庫主管在差異表登記，計劃員核對後補單。').replace(/\s*$/, `\n\n## 記錄與表單\n\n[[${f.id}]]\n`);
  const saved = await owner.call('PUT', `/api/v1/docs/${sopId}/draft`, { etag: d.etag, body });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const p = await owner.call('POST', `/api/v1/docs/${sopId}/publish`, { note: '首次發布' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  // 貢獻者上傳新版本可以，發布不行（要 SOP 的審閱人）
  const v2 = await contributor.send(`/api/v1/files/${f.id}/versions`, Buffer.from('a\n2\n'));
  assert.equal(v2.status, 201);
  const denied = await contributor.call('POST', `/api/v1/files/${f.id}/publish`, {});
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, 'approval_required');
  assert.equal(denied.body.error.blocked[0].id, sopId);
  // 指定審閱人：只有名單上的負責人能發布
  await s.admin('PATCH', `/api/v1/docs/${sopId}`, { ownerIds: [owner.id] });
  const notListed = await owner2.call('POST', `/api/v1/files/${f.id}/publish`, {});
  assert.equal(notListed.status, 403);
  assert.equal((await owner.call('POST', `/api/v1/files/${f.id}/publish`, { note: '審閱通過' })).status, 200);
  // 四眼：模板要求另一位負責人時，上傳這一版的負責人不能自己發布
  const tpl = await s.admin('PUT', '/api/v1/doc-templates/TPL-0003', { requireOtherApprover: true });
  assert.equal(tpl.status, 200, JSON.stringify(tpl.body));
  await s.admin('PATCH', `/api/v1/docs/${sopId}`, { ownerIds: [] });
  await owner.send(`/api/v1/files/${f.id}/versions`, Buffer.from('a\n3\n'));
  const fourEyes = await owner.call('POST', `/api/v1/files/${f.id}/publish`, {});
  assert.equal(fourEyes.status, 403);
  assert.equal(fourEyes.body.error.code, 'four_eyes_required');
  assert.equal((await owner2.call('POST', `/api/v1/files/${f.id}/publish`, {})).status, 200);
  // 丟棄：上傳者本人或負責人
  await owner.send(`/api/v1/files/${f.id}/versions`, Buffer.from('a\n4\n'));
  const notMine = await contributor.call('DELETE', `/api/v1/files/${f.id}/pending`);
  assert.equal(notMine.status, 403);
  const dropped = await owner2.call('DELETE', `/api/v1/files/${f.id}/pending`);
  assert.equal(dropped.status, 200);
  assert.equal(dropped.body.data.deleted, false);
  assert.equal(dropped.body.data.discarded, 4);
  // 廢止：負責人；讀者仍看得到，引用它的文檔 D6 提醒
  assert.equal((await contributor.call('POST', `/api/v1/files/${f.id}/obsolete`, { reason: '表單停用' })).status, 403);
  const ob = await owner.call('POST', `/api/v1/files/${f.id}/obsolete`, { reason: '表單停用' });
  assert.equal(ob.status, 200, JSON.stringify(ob.body));
  const seen = await reader.call('GET', `/api/v1/files/${f.id}`);
  assert.equal(seen.body.data.status, '已廢止');
  const lint = await owner.call('POST', '/api/v1/docs/lint', { id: sopId, template: 'TPL-0003', title: 'x', body: `[[${f.id}]]` });
  assert.ok(lint.body.data.some(x => x.rule === 'D6' && x.level === 'warning'));
  const upAfter = await owner.send(`/api/v1/files/${f.id}/versions`, Buffer.from('a\n5\n'));
  assert.equal(upAfter.status, 409);
  assert.equal(upAfter.body.error.code, 'file_obsolete');
});

test('刪除從未發布的文檔草稿：在它裡面上傳、沒被其他文檔引用的附件一起刪除；整理與管理員刪除', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const human = await issue(s, { name: '王五', kind: 'human', role: 'contributor' });
  const agent = await issue(s, { name: '智能體', kind: 'agent', role: 'contributor' });
  const doc = (await human.call('POST', '/api/v1/docs', { template: 'TPL-0001', title: '要刪的草稿', folder: '庫存', body: KB_BODY() })).body.data;
  const f = (await human.send(`/api/v1/files?name=x.csv&docId=${doc.id}`, Buffer.from('a\n1\n'))).body.data;
  const keep = (await human.send(`/api/v1/files?name=y.csv&docId=${doc.id}`, Buffer.from('a\n2\n'))).body.data;
  const other = (await human.call('POST', '/api/v1/docs', { template: 'TPL-0001', title: '另一篇', folder: '庫存', body: KB_BODY(`[[${keep.id}]]`) })).body.data;
  assert.ok(other.id);
  const r = await human.call('DELETE', `/api/v1/docs/${doc.id}/draft`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.files, [f.id]);
  assert.equal((await human.call('GET', `/api/v1/files/${f.id}`)).status, 404);
  assert.equal((await human.call('GET', `/api/v1/files/${keep.id}`)).status, 200);
  // 整理：智能體可以改說明和標籤，不能改名或移動
  assert.equal((await agent.call('PATCH', `/api/v1/files/${keep.id}`, { summary: '說明', tags: ['模板'] })).status, 200);
  const mv = await agent.call('PATCH', `/api/v1/files/${keep.id}`, { folder: '訂單' });
  assert.equal(mv.status, 403);
  const pubKeep = await human.call('POST', `/api/v1/files/${keep.id}/publish`, {});
  assert.equal(pubKeep.status, 200);
  const moved = await human.call('PATCH', `/api/v1/files/${keep.id}`, { folder: '訂單', name: '新名.csv' });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const after = (await human.call('GET', `/api/v1/files/${keep.id}`)).body.data;
  assert.equal(after.path, `docs/訂單/${keep.id}-新名.csv`);
  assert.equal(after.name, '新名.csv');
  // 管理員刪除
  assert.equal((await human.call('DELETE', `/api/v1/files/${keep.id}`)).status, 403);
  const del = await s.admin('DELETE', `/api/v1/files/${keep.id}`);
  assert.equal(del.status, 200, JSON.stringify(del.body));
  const lint = await human.call('GET', `/api/v1/docs/${other.id}`);
  assert.ok(lint.body.data.problems.some(p => p.rule === 'D6' && p.level === 'error'));
});

test('在 Git 中直接操作：保留前綴的移動照常載入；直接改內容被識別並可確認為新版本；沒有前綴的 .csv 進待登記', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const human = await issue(s, { name: '王五', kind: 'human', role: 'owner' });
  const f = (await human.send(`/api/v1/files?name=${enc('代碼表.csv')}&folder=${enc('庫存')}`, Buffer.from('a\n1\n'))).body.data;
  await human.call('POST', `/api/v1/files/${f.id}/publish`, {});
  const root = repoRoot(s);
  const repo = path.dirname(root);
  const git = (...args) => execFileSync('git', args, { cwd: repo }).toString();
  // 移動並改名，保留 FILE- 前綴
  await fs.mkdir(path.join(root, 'docs/倉儲'), { recursive: true });
  git('mv', `knowledge/docs/庫存/${f.id}-代碼表.csv`, `knowledge/docs/倉儲/${f.id}-倉庫代碼.csv`);
  // 直接改內容
  await fs.writeFile(path.join(root, `docs/倉儲/${f.id}-倉庫代碼.csv`), Buffer.concat([BOM, Buffer.from('a\n1\n2\n')]));
  // 沒有前綴的 .csv
  await fs.writeFile(path.join(root, 'docs/倉儲/盤點記錄.csv'), 'sku,qty\nA,1\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', '在 Git 中直接修改');
  await s.srv.ctx.store.load();
  const now = (await human.call('GET', `/api/v1/files/${f.id}`)).body.data;
  assert.equal(now.folder, '倉儲');
  assert.equal(now.editedInGit, true);
  assert.equal(now.version, 1);
  const confirm = await human.call('POST', `/api/v1/files/${f.id}/publish`, { confirmGitEdit: true, note: '確認 Git 中的修改' });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
  assert.equal(confirm.body.data.version, 2);
  assert.equal((await human.call('GET', `/api/v1/files/${f.id}`)).body.data.editedInGit, false);
  const un = await human.call('GET', '/api/v1/docs?view=unregistered');
  const csv = un.body.unregistered.find(u => u.type === 'csv');
  assert.equal(csv.path, 'docs/倉儲/盤點記錄.csv');
  const reg = await human.call('POST', '/api/v1/files/register', { path: csv.path });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  assert.equal(reg.body.data.status, '草稿');
  assert.equal(reg.body.data.folder, '倉儲');
  await assert.rejects(fs.access(path.join(root, 'docs/倉儲/盤點記錄.csv')));
});

test('下載回應頭：attachment、nosniff、CSP；壞名稱不會變成路徑', async t => {
  const s = await seeded();
  t.after(() => s.close());
  const human = await issue(s, { name: '王五', kind: 'human', role: 'contributor' });
  const f = (await human.send(`/api/v1/files?name=${enc('../../etc/<x>.csv')}`, Buffer.from('a\n<script>\n'))).body.data;
  assert.equal(f.name, '-x-.csv');
  assert.equal(f.path, `docs/_drafts/${f.id}.csv`);
  const r = await human.get(`/api/v1/files/${f.id}/download`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.match(r.headers.get('content-disposition'), /^attachment; filename="-x-\.csv"; filename\*=UTF-8''-x-\.csv$/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'; sandbox/);
});
