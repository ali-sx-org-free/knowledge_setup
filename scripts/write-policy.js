// 寫入策略檔的檢查和增量合併，在伺服器上由維護人執行（docs/api/action-write.md §10）。
//   node scripts/write-policy.js check <策略檔>                     只讀：格式、摘要、位置、檔案權限、有沒有留著示例值
//   node scripts/write-policy.js merge <策略檔> --add <片段>        只讀：顯示合併後會多出什麼、新的 SHA-256
//   node scripts/write-policy.js merge <策略檔> --add <片段> --apply 備份原檔，再整檔替換
//   KB_KEY=… node scripts/write-policy.js scenes --base <地址> --pipeline P-0009              列出場景，挑出看起來會寫入的
//   KB_KEY=… node scripts/write-policy.js scenes --base <地址> --pipeline P-0009 --scene <ID>  按目前的發布版本產生策略片段
// 選項：--data-dir <目錄>（預設讀 DATA_DIR）、--pin <SHA-256>（預設讀 KNOWLEDGE_WRITE_POLICY_SHA256）、--demo（允許示例值，只給測試用）
// 解析用的就是服務自己的 parsePolicy，這裡通過的檔案，同一版本的服務也讀得懂。輸出不含專案名和表名。
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import YAML from 'yaml';
import { parsePolicy, sha256, WRITE_REFS } from '../src/store/write-policy.js';

class Stop extends Error {}
const stop = text => { throw new Stop(text); };
const PLACEHOLDER = /TODO|DEMO_ONLY|REPLACE_WITH|請填|请填/;
const DEMO = /^\^?demo[-_]|^P-900000001$/i;
/** 看起來像寫入的場景：只用來提醒，要由人逐個確認。 */
const WRITES = /建表|建立|創建|创建|新建|寫入|写入|刪|删|清空|覆蓋|覆盖|更新|修改|插入|導入|导入|提交|發布|发布|create|insert|update|delete|drop|truncate|write|overwrite|merge|import|submit|publish/i;

const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch (err) { return stop(`讀不到 ${file}（${err.code}）`); } };
function parse(raw, label) {
  try { return parsePolicy(raw); } catch (err) { return stop(`${label}格式不對，服務會拒絕整份策略：${err.message}`); }
}

/** 策略裡還沒換掉的佔位和示例值；返回路徑，不返回值。 */
function leftovers(raw, demo) {
  let doc;
  try { doc = YAML.parse(raw); } catch { return []; } // 語法錯誤由 parse 報
  const out = [];
  const walk = (v, at) => {
    if (typeof v === 'string') { if (PLACEHOLDER.test(v) || (!demo && DEMO.test(v))) out.push(at); } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k);
  };
  walk(doc, '');
  return out;
}

const inside = (file, dir) => { const r = path.relative(dir, file); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

function check(file, { dataDir, pin, demo }) {
  const raw = read(file);
  const left = leftovers(raw, demo);
  if (left.length) stop(`還有佔位或示例值，不能上線：${left.join('、')}`);
  const policy = parse(raw, '');
  const digest = sha256(raw);
  const rows = [['✓', `格式正確：批准 ${policy.entries.length} 個場景（${policy.entries.map(e => e.id).join('、') || '無'}），另列 ${policy.writeScenes.length} 個不批准的寫入場景`], ['✓', `SHA-256 ${digest}`]];
  if (!path.isAbsolute(file)) rows.push(['!', 'KNOWLEDGE_WRITE_POLICY_FILE 請填絕對路徑']);
  if (!dataDir) rows.push(['!', '沒有給 DATA_DIR，沒核對策略檔是不是放在資料目錄之外（加 --data-dir）']);
  else if (inside(real(file), real(dataDir))) rows.push(['✗', '策略檔在資料目錄或知識倉庫裡：請移到外面']);
  else rows.push(['✓', '在資料目錄和知識倉庫之外']);
  const mode = fs.statSync(file).mode & 0o777;
  if (process.platform !== 'win32') rows.push(mode & 0o022 ? ['✗', `同組或其他帳號可以改這個檔案（${mode.toString(8)}）：請收緊成 640`] : ['✓', `檔案權限 ${mode.toString(8)}`]);
  if (process.getuid?.() === 0) rows.push(['!', '現在是 root，看不出服務帳號能不能讀、能不能改；請用服務帳號再跑一次']);
  else { try { fs.accessSync(file, fs.constants.W_OK); rows.push(['!', '目前這個帳號可以改策略檔；如果它就是服務帳號，請改成只讀']); } catch { rows.push(['✓', '目前這個帳號只能讀']); } }
  if (pin) rows.push(pin.trim().toLowerCase() === digest ? ['✓', '和 KNOWLEDGE_WRITE_POLICY_SHA256 一致'] : ['✗', '和 KNOWLEDGE_WRITE_POLICY_SHA256 不一致：服務會拒絕所有寫入']);
  if (!policy.writeScenes.length) rows.push(['!', 'writeScenes 是空的：請確認 RPA 上沒有其他會寫入的場景。沒列出的，知識庫認不出來']);
  return rows;
}

/** 把片段加進策略：原有的一條都不能變。返回 { text, added }。 */
function merged(liveRaw, addRaw, demo) {
  const left = leftovers(addRaw, demo);
  if (left.length) stop(`片段還有佔位或示例值：${left.join('、')}`);
  const add = parse(addRaw, '片段');
  if (liveRaw === null) return { text: addRaw, before: null, after: add, added: { policies: add.entries.map(e => e.id), scenes: add.writeScenes } };
  const before = parse(liveRaw, '目前的策略');
  for (const e of add.entries) {
    const same = before.entries.find(x => x.id === e.id || x.sceneId === e.sceneId);
    if (same && same.hash !== e.hash) stop(`目前的策略已有 ${same.id}（同一個 id 或場景），內容不同。增量合併不改原有的策略：要換版本請人工編輯，再用 check 核對`);
  }
  const doc = YAML.parseDocument(liveRaw); // 保留原檔的註解和順序
  const source = YAML.parse(addRaw);
  const added = { policies: [], scenes: [] };
  const append = (key, value) => (doc.has(key) && doc.get(key) ? doc.addIn([key], doc.createNode(value)) : doc.set(key, doc.createNode([value])));
  for (const [i, e] of add.entries.entries()) if (!before.entries.some(x => x.id === e.id)) { append('policies', source.policies[i]); added.policies.push(e.id); }
  for (const s of add.writeScenes) if (!before.writeScenes.includes(s)) { append('writeScenes', s); added.scenes.push(s); }
  const text = added.policies.length || added.scenes.length ? doc.toString({ lineWidth: 0 }) : liveRaw;
  const after = parse(text, '合併結果');
  for (const e of before.entries) if (after.entries.find(x => x.id === e.id)?.hash !== e.hash) stop(`合併後原有的策略 ${e.id} 變了，沒有寫入`);
  for (const s of before.writeScenes) if (!after.writeScenes.includes(s)) stop('合併後少了原有的 writeScenes，沒有寫入');
  return { text, before, after, added };
}

/** 同目錄寫臨時檔再改名：服務任何時候讀到的都是完整的檔案。 */
function replace(file, text) {
  let old = null;
  try { old = fs.statSync(file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const backup = old ? `${file}.bak-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, 'Z')}` : null;
  if (backup) fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  const mode = old ? old.mode & 0o777 : 0o640;
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    const h = fs.openSync(tmp, 'wx', mode);
    try { fs.writeFileSync(h, text); fs.fsyncSync(h); } finally { fs.closeSync(h); }
    fs.chmodSync(tmp, mode);
    if (old && process.getuid && (old.uid !== process.getuid() || old.gid !== process.getgid())) fs.chownSync(tmp, old.uid, old.gid);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  return backup;
}

async function api(base, p) {
  if (!process.env.KB_KEY) stop('請用環境變數 KB_KEY 提供有 actions:register 的金鑰（不要寫在命令列）');
  const res = await fetch(new URL(`/api/v1${p}`, base), { headers: { authorization: `Bearer ${process.env.KB_KEY}` }, signal: AbortSignal.timeout(60000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) stop(`GET ${p.split('?')[0].replace(/\/scenes\/.+/, '/scenes/…')} → ${res.status} ${body?.error?.code || ''} ${body?.error?.message || ''}`);
  return body.data;
}

/** 按場景目前的發布版本產生片段；要由人決定的都留 TODO，沒填完 check 和 merge 都不接受。 */
function fragment(pipelineId, d) {
  const c = d.contract;
  const shape = spec => [spec.type, spec.default !== undefined ? `預設 ${JSON.stringify(spec.default)}` : null].filter(Boolean).join('，');
  const outs = Object.entries(c.outputs || {}).map(([k, v]) => `${k}（${shape(v)}）`).join('、');
  const q = JSON.stringify;
  return `# 場景目前發布的是 v${d.revision.number}。填完所有 TODO 再合併；多餘的入參刪掉就用場景的預設值。
version: 1
writeScenes: []            # 其他會寫入、這次不批准的場景 ID
policies:
  - id: TODO               # 自己取，英數、連字號
    pipelineId: ${q(pipelineId)}
    sceneId: ${q(d.scene.id)}
    revision: ${d.revision.number}
    contentHash: ${q(d.revision.contentHash)}
    inputs:                # ${WRITE_REFS.map(r => `{${r}}`).join(' ')} 都必須用到；其他填固定值
${Object.entries(c.inputs || {}).map(([k, v]) => `      ${q(k)}: TODO        # ${shape(v)}`).join('\n')}
    outputs:               # 場景的出參：${outs}
      project: TODO
      tableName: TODO
      lifecycleDays: TODO
      instanceId: TODO
      accepted: { output: TODO, equals: TODO }   # 代表「已受理」的出參和它的值
    target:
      project: TODO
      tablePattern: TODO   # 例如 "^tmp_xxx_[a-z0-9_]{1,32}$"：^ 開頭、$ 結尾，前面至少 4 個固定字元
      lifecycleDays: TODO
    query:
      callerSql: false     # true：由調用者在執行時提交查詢
      sources:
        - { table: TODO, partition: TODO, partitionPattern: "^20[0-9]{6}$" }
      maxLength: TODO
      maxRows: TODO
      functions: []        # 允許的函數；整行刪掉就用內置的純計算函數
      # sqlPattern: "…"    # 選填：整條 SQL 還要符合的正則
    timeoutSec: TODO       # 10 到 86400
`;
}

async function scenes({ base, pipeline, scene }) {
  if (!base || !pipeline) stop('scenes 要帶 --base <地址> 和 --pipeline <管道編號>');
  if (scene) {
    const d = await api(base, `/pipelines/${encodeURIComponent(pipeline)}/scenes/${encodeURIComponent(scene)}`);
    if (!d.revision) stop('這個場景沒有發布的版本，不能批准');
    return process.stdout.write(fragment(pipeline, d));
  }
  const list = await api(base, `/pipelines/${encodeURIComponent(pipeline)}/scenes?all=1`);
  const [maybe, rest] = [[], []];
  for (const s of list) (s.writeScene || WRITES.test(`${s.id} ${s.name} ${s.description || ''}`) ? maybe : rest).push(s);
  const line = s => `  ${{ approved: '[已批准]', blocked: '[已列出]' }[s.writeScene] || '[未列出]'} ${s.id}  ${s.name}${s.archived ? '（已歸檔）' : ''}${s.actions.length ? `  已登記：${s.actions.map(a => `${a.id}${a.enabled ? '' : ' 草稿'}`).join('、')}` : ''}`;
  console.log(`看起來會寫入（${maybe.length}，按名稱和說明猜的，請逐個確認）：\n${maybe.map(line).join('\n') || '  無'}\n\n其餘（${rest.length}，也請過一遍）：\n${rest.map(line).join('\n') || '  無'}`);
}

async function main() {
  const { values: o, positionals: [cmd, file] } = parseArgs({ allowPositionals: true, options: { add: { type: 'string' }, apply: { type: 'boolean' }, demo: { type: 'boolean' }, 'data-dir': { type: 'string' }, pin: { type: 'string' }, base: { type: 'string' }, pipeline: { type: 'string' }, scene: { type: 'string' } } });
  const opts = { dataDir: o['data-dir'] || process.env.DATA_DIR, pin: o.pin || process.env.KNOWLEDGE_WRITE_POLICY_SHA256, demo: o.demo };
  if (cmd === 'scenes') return scenes(o);
  if (cmd === 'check' && file) {
    const rows = check(file, opts);
    rows.forEach(r => console.log(r.join(' ')));
    if (rows.some(r => r[0] === '✗')) process.exitCode = 1;
    return;
  }
  if (cmd === 'merge' && file && o.add) {
    const liveRaw = fs.existsSync(file) ? read(file) : null;
    const r = merged(liveRaw, read(o.add), o.demo);
    console.log(`原有：${r.before ? `${r.before.entries.length} 個批准的場景、${r.before.writeScenes.length} 個不批准的，全部不變` : '沒有策略檔'}`);
    console.log(`新增：批准 ${r.added.policies.join('、') || '無'}；不批准的寫入場景 ${r.added.scenes.length} 個`);
    if (r.text === liveRaw) return console.log('沒有要改的，檔案保持原樣');
    console.log(`新的 SHA-256：${sha256(r.text)}`);
    if (!o.apply) return console.log('這是預覽，沒有改任何檔案。加 --apply 才會寫入');
    const backup = replace(file, r.text);
    console.log(`已寫入 ${file}${backup ? `，原檔備份在 ${backup}` : ''}`);
    if (opts.pin) console.log('設了 KNOWLEDGE_WRITE_POLICY_SHA256：請把它改成上面的新值並重啟。改好之前服務會拒絕所有寫入');
    else console.log('首次設定 KNOWLEDGE_WRITE_POLICY_FILE 要重啟；已經設過的不用，下一個請求就會讀新檔');
    return;
  }
  stop('用法：write-policy.js check <策略檔> | merge <策略檔> --add <片段> [--apply] | scenes --base <地址> --pipeline <管道> [--scene <場景>]');
}

main().catch(err => { console.error(err instanceof Stop ? `✗ ${err.message}` : err); process.exitCode = 1; });
