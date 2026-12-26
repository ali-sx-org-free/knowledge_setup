// 「全庫」問答的資料（docs/design/public-qa.md §16）：給管理員自己用的服務不挑內容、不批准、不清洗，
// 由模型看目錄挑編號，這裡把那一份的全文讀出來；草稿、用例、設計文檔、客體和 CSV 都在內，狀態寫在材料上。
// SQL 和代碼不讓模型抄：每段代碼前面放 [[CODE-n]] 標記，模型在答案裡寫標記，這裡換回原文和出處。
import { REF_RE } from '../../web/assets/markdown.js';
import { parseCsv } from '../../web/assets/csv.js';
import { findSecrets } from './doc-lint.js';
import { tokenize } from './doc-search.js';
import { fold } from './qa-lang.js';
import { KNOWLEDGE_ID_RE, ownObjects } from './qa-scope.js';
import { isUsecaseDoc, traceCard, traceMarkdown, UC_SECTIONS } from './usecase.js';

export const CSV_WHOLE_ROWS = 200;
const HIDDEN = '（這裡疑似有密碼或密鑰，沒有提供）';
const LEVEL_STATUS = { L1: '待核實', L2: '推測，沒有證據', E1: '已失效' };
// 參考資料的名稱後面要寫明的狀態；英文頁面用右邊的說法
export const STATUS_EN = { 草稿: 'draft', 待審: 'in review', 修改草稿: 'unpublished revision', 已廢止: 'withdrawn', 下線: 'offline', 待核實: 'unverified', '推測，沒有證據': 'speculative', 已失效: 'no longer valid' };
const FENCE = /^[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^[ \t]*\1[`~]*[ \t]*$/gm;
const MARK = /\[{1,2}CODE-(\d+)\]{1,2}/g;
// 用例卡已經包含的章節；其餘章節（概述、前置條件、自己加的）另外附上原文
const IN_TRACE = new Set(['main', 'branches', 'scenarios', 'constraints', 'unknowns'].flatMap(k => UC_SECTIONS[k].map(h => h.toLowerCase())));

/** 疑似密碼、密鑰的那幾行不發給模型，也不寫進答案和記錄。 */
export function hideSecrets(text) {
  const s = String(text ?? '').replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN);
  const bad = new Set(findSecrets(s).map(x => x.line));
  return bad.size ? s.split('\n').map((l, i) => (bad.has(i + 1) ? HIDDEN : l)).join('\n') : s;
}

/** 全庫目錄：每一份資料一行，寫明編號、狀態、名稱和摘要。 */
export function directory(store) {
  const lib = store.docs;
  const row = (...cells) => cells.map(c => String(c ?? '').replace(/\s+/g, ' ').trim()).join('｜');
  const out = ['# 文檔和用例（編號｜類型｜狀態｜文件夾/標題｜摘要）'];
  for (const d of lib.docs.values()) {
    const m = lib.head(d).meta;
    const revision = lib.revisionOf(d) ? '，另有修改草稿' : '';
    out.push(row(d.id, isUsecaseDoc(lib, d) ? '用例' : '文檔', `${lib.statusOf(d)}${revision}`, `${lib.folderOf(d)}/${m.title}`, m.summary));
  }
  out.push('# 主體（編號｜類型｜名稱｜又名）');
  for (const s of store.subjects.values()) if (s.type !== '別名') out.push(row(s.id, s.type, s.name, store.aliasesOf(s.id).map(a => a.name).join('、')));
  out.push('# 表、字段、接口、代碼和其他客體（編號｜類型｜名稱）');
  for (const o of ownObjects(store)) out.push(row(o.id, o.kind || o.category, o.name));
  out.push('# CSV 附件（編號｜狀態｜名稱｜說明）');
  for (const f of lib.files.files.values()) out.push(row(f.id, f.meta.status, f.meta.name, f.meta.summary));
  return hideSecrets(out.join('\n'));
}

function refName(store, id) {
  if (store.docs.docs.has(id)) return `《${store.docs.head(store.docs.docs.get(id)).meta.title}》（${id}）`;
  if (id.startsWith('A-')) { try { return `${store.getItem(id).item.content}（${id}）`; } catch { return id; } }
  const name = store.subjects.get(id)?.name || store.objects.get(id)?.name || store.docs.files.files.get(id)?.meta.name;
  return name ? `${name}（${id}）` : id;
}

/** 一段原文：代碼塊編號記進 codes（前面加標記，內容原樣），其餘文字裡的 [[編號]] 補上名稱。 */
function prepare(store, raw, from, codes) {
  const first = codes.length;
  const held = [];
  return raw
    .replace(FENCE, (all, fence, body) => { held.push(all); codes.push({ from, code: body.replace(/\n$/, '') }); return `[[CODE-${codes.length}]]`; })
    .replace(REF_RE, (all, id) => (id.startsWith('CODE-') ? all : refName(store, id)))
    .replace(MARK, (all, n) => (held[n - first - 1] === undefined ? all : `${all}\n${held[n - first - 1]}`));
}

function docMaterial(store, doc, side, codes) {
  const lib = store.docs;
  const e = side === 'draft' ? doc.draft : doc.pub;
  const status = side === 'pub' ? e.meta.status : doc.pub ? '修改草稿' : e.meta.status;
  const version = side === 'pub' ? `v${e.meta.version}` : status;
  const usecase = isUsecaseDoc(lib, doc, e);
  const sections = lib.sections(doc, { side }).filter(s => !usecase || !IN_TRACE.has(String(s.path[0] || '').toLowerCase()));
  const parts = sections.map(s => {
    const text = prepare(store, hideSecrets(s.text), `${e.meta.title}${s.heading ? ` › ${s.heading}` : ''} · ${version}`, codes);
    return s.heading ? `${'#'.repeat(s.level)} ${s.heading}\n${text}` : text;
  });
  if (usecase) parts.unshift(hideSecrets(traceMarkdown(traceCard(lib, doc, { side, expand: 'all' }))));
  return {
    material: { id: side === 'draft' && doc.pub ? `${doc.id}-draft` : doc.id, type: usecase ? '用例' : '文檔', name: e.meta.title, status, ...(side === 'pub' ? { version } : {}), ...(e.meta.summary ? { summary: e.meta.summary } : {}), text: parts.join('\n\n') },
    ref: { kind: 'doc', id: doc.id, label: e.meta.title, version: side === 'pub' ? e.meta.version : null, section: status === '修改草稿' ? status : null, status: status === '已發布' ? null : status }
  };
}

function subjectMaterial(store, id) {
  const c = store.card(id);
  if (c.alias) return { material: { id, type: '別名', name: c.subject.name, status: '', text: `${c.subject.name}指：${c.alias.targets.map(x => `${x.name}（${x.id}）`).join('、')}` }, ref: { kind: 'subject', id, subjectId: id, label: c.subject.name, type: '別名', status: null } };
  const mark = level => (LEVEL_STATUS[level] ? `【${LEVEL_STATUS[level]}】` : '');
  const list = (title, rows) => (rows.length ? `${title}：\n${rows.map(x => `- ${x}`).join('\n')}` : '');
  const status = LEVEL_STATUS[c.subject.level] || '';
  const text = [
    c.aliases.length ? `又名：${c.aliases.map(a => a.name).join('、')}` : '',
    c.subject.definition ? `定義：${c.subject.definition}` : '',
    list('知識', c.assertions.map(a => `${a.type}${mark(a.level)}：${a.content}（${a.id}）${a.invalidReason ? `，失效原因：${a.invalidReason}` : ''}`)),
    list('關係', [...c.relations.outgoing, ...c.relations.incoming].filter(r => r.type !== '別名').map(r => `${r.from?.name}（${r.from?.id}）${r.type}${r.to?.name}（${r.to?.id}）${mark(r.level)}${r.note ? `：${r.note}` : ''}`)),
    list('對應的表、接口、代碼', c.bindings.map(b => `${b.object.kind || ''} ${b.object.name || b.object.id}（${b.object.id}）${b.object.locator ? ` ${b.object.locator}` : ''}${mark(b.level)}${b.note ? `：${b.note}` : ''}`)),
    list('可以查現在的值的 Action', c.actions.filter(a => a.kind === '取值').map(a => `${a.name}（${a.id}）${a.description ? `：${a.description}` : ''}`)),
    list('相關文檔', c.documents.map(d => `《${d.title}》（${d.id}）`)),
    list('相關用例', c.usecases.map(u => `《${u.title}》（${u.id}）`))
  ].filter(Boolean).join('\n');
  return { material: { id, type: c.subject.type, name: c.subject.name, status, text }, ref: { kind: 'subject', id, subjectId: id, label: c.subject.name, type: c.subject.type, status: status || null } };
}

function objectMaterial(store, o) {
  const status = o.status === '下線' ? '下線' : '';
  const subjects = store.bindingsOfObject(o.id).map(({ subject }) => `${subject.name}（${subject.id}）`);
  const text = [o.locator ? `定位：${o.locator}` : '', o.description ? `說明：${o.description}` : '', subjects.length ? `對應的主體：${subjects.join('、')}` : ''].filter(Boolean).join('\n');
  return { material: { id: o.id, type: o.kind || o.category, name: o.name, status, text }, ref: { kind: 'object', id: o.id, label: o.name, type: o.kind || o.category, status: status || null } };
}

/** CSV：不超過 200 行整張給；更大的先給和問題對得上的行，並寫明沒有給全。 */
async function fileMaterial(store, f, question) {
  const m = f.meta;
  const { records } = parseCsv(await store.docs.files.textOf(f, f.pub ? {} : { pending: true }));
  const line = r => r.cells.map(c => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',');
  const [head, ...rows] = records;
  let picked = rows;
  if (rows.length > CSV_WHOLE_ROWS) {
    const terms = [...new Set(tokenize(fold(question)).key)];
    const hits = r => { const s = fold(r.cells.join(' ')); return terms.filter(x => s.includes(x)).length; };
    picked = rows.map((r, i) => ({ r, i, n: hits(r) })).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, CSV_WHOLE_ROWS).sort((a, b) => a.i - b.i).map(x => x.r);
  }
  const note = picked.length < rows.length ? `一共 ${rows.length} 行，這裡只有和問題最對得上的 ${picked.length} 行，沒有給全：不能用來算總數，也不能說「沒有」。` : `一共 ${rows.length} 行，全部在這裡。`;
  const status = m.status === '已發布' ? null : m.status;
  return { material: { id: f.id, type: 'CSV', name: m.name, status: m.status, ...(m.summary ? { summary: m.summary } : {}), text: hideSecrets([note, ...(head ? [line(head)] : []), ...picked.map(line)].join('\n')) }, ref: { kind: 'file', id: f.id, label: m.name, type: '附件', status } };
}

/**
 * 讀一份資料的全文，返回 [{ material 給模型看的, ref 記錄和參考資料用的 }]；沒有這個編號時是空的。
 * 已發布的文檔另有修改草稿時，兩份都給。代碼塊依次記進 codes。
 */
export async function readItem(store, id, { question = '', codes = [] } = {}) {
  const doc = store.docs.docs.get(id);
  if (doc) return ['pub', 'draft'].filter(side => doc[side]).map(side => docMaterial(store, doc, side, codes));
  if (store.subjects.has(id)) return [subjectMaterial(store, id)].map(secretless);
  if (store.objects.has(id)) return [objectMaterial(store, store.objects.get(id))].map(secretless);
  const file = store.docs.files.files.get(id);
  return file ? [await fileMaterial(store, file, question)] : [];
}
const secretless = x => ({ ...x, material: { ...x.material, text: hideSecrets(x.material.text) } });

// ------------------------------------------------------------------ 答案裡的代碼和名稱
/** 模型自己寫了代碼塊：和原文一樣的換成標記，不一樣的留著、註明不是原文。 */
export function markCode(answer, codes, notOriginal) {
  const norm = s => fold(s).replace(/\s+/g, '');
  return String(answer || '').replace(/\r\n?/g, '\n').replace(FENCE, (all, fence, body) => {
    const n = codes.findIndex(c => norm(c.code) === norm(body)) + 1;
    return `[[CODE-${n || codes.push({ from: notOriginal, code: body.replace(/\n$/, '') })}]]`;
  });
}

/** 把標記換成原文方框（三個反引號、空格、出處；對外頁面認這個寫法）；同一段只放一次，不存在的編號去掉。 */
export function placeCode(text, codes, caption = s => s) {
  const seen = new Set();
  return text.split('\n').flatMap(line => {
    if (!line.includes('CODE-')) return [line];
    const here = [...line.matchAll(MARK)].map(m => Number(m[1])).filter(n => codes[n - 1] && !seen.has(n) && seen.add(n));
    const rest = line.replace(MARK, '').replace(/[ \t]+(?=[。，；：、,.;:]|$)/g, '');
    return [...(/[\p{L}\p{N}]/u.test(rest) ? [rest] : []), ...here.map(n => `\n\`\`\` ${caption(codes[n - 1].from)}\n${codes[n - 1].code}\n\`\`\`\n`)];
  }).join('\n').trim();
}

/** 記進對話歷史的答案：代碼只留出處，追問時不用把整段 SQL 再發一遍。 */
export const withoutCode = text => text.replace(/^``` (.+)\n[\s\S]*?\n```$/gm, '（已給出代碼：$1）');

const NAME_RE = /[A-Za-z][A-Za-z0-9]*(?:[._][A-Za-z0-9]+)+/g;
/** 答案裡的編號、表名和代碼名稱，在目錄、讀過的原文和對話裡都沒有出現過的。 */
export function unknownNames(text, known) {
  const k = known.toLowerCase();
  const plain = text.replace(MARK, '');
  const names = (plain.match(NAME_RE) || []).filter(n => n.split('.').some(part => part.length > 2 && !k.includes(part.toLowerCase())));
  return [...new Set([...itemIds(plain).filter(id => !known.includes(id)), ...names])];
}

/** 文字裡的知識編號。 */
export const itemIds = v => [...new Set((Array.isArray(v) ? v.join(' ') : String(v ?? '')).match(KNOWLEDGE_ID_RE) || [])];
