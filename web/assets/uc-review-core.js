// 父子用例聯審（docs/design/usecase-review.md）的純函數：找出 ```uc-review 圍欄、解析和校驗配置、計數、
// 定位父用例的調用點、父用例的顯示窗口、子用例的步驟與分支、顯示編號。
// 前後端共用（不依賴 DOM）：服務端體檢 D14、反向索引和測試直接 import。
// 路徑可以是服務端 parseUsecase 的結果（system、usecase 是字串），也可以是 GET /docs/{id} 的 usecase.paths（是對象）。

export const UCR_LANG = 'uc-review';
export const UCR_LIMITS = { chars: 8000, scenes: 20, label: 40, key: 32, step: 999 };
const FENCE = /^\s*(```|~~~)/;
const KEY_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const DOC_RE = /^DOC-[A-Za-z0-9]{1,30}$/;
const PATH_RE = /^(main|\d{1,3}[a-z])$/;
const BRANCH_RE = /^\d{1,3}[a-z]$/;
const TOP_FIELDS = ['schema', 'scenes'];
const SCENE_FIELDS = ['key', 'label', 'parent', 'path', 'step', 'child', 'childBranch'];

/** 正文裡的 ```uc-review 圍欄：[{ text, line }]（line 是開頭那一行，從 1 起算）。和 markdown.js 的圍欄規則一致。 */
export function findReviewBlocks(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const f = FENCE.exec(lines[i]);
    if (!f) continue;
    const lang = lines[i].trim().slice(3).trim().split(/\s+/)[0];
    const start = i;
    const buf = [];
    i++;
    while (i < lines.length && !(FENCE.exec(lines[i]) && FENCE.exec(lines[i])[1] === f[1])) buf.push(lines[i++]);
    if (lang === UCR_LANG) out.push({ text: buf.join('\n'), line: start + 1 });
  }
  return out;
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const bad = (code, params = {}) => ({ ok: false, error: { code, ...params } });

/**
 * 解析並校驗配置。返回 { ok: true, config } 或 { ok: false, error: { code, ...參數 } }（只報第一個問題）。
 * code：too_large、json、shape、unknown_field、schema、scenes_empty、too_many、scene_shape、key、key_dup、label、doc_id、self、path、step、branch。
 */
export function parseReviewConfig(text) {
  const raw = String(text ?? '');
  if (raw.length > UCR_LIMITS.chars) return bad('too_large', { max: UCR_LIMITS.chars });
  let data;
  try { data = JSON.parse(raw); } catch { return bad('json'); }
  if (!isObj(data)) return bad('shape');
  for (const k of Object.keys(data)) if (!TOP_FIELDS.includes(k)) return bad('unknown_field', { field: k });
  if (data.schema !== 1) return bad('schema');
  if (!Array.isArray(data.scenes) || !data.scenes.length) return bad('scenes_empty');
  if (data.scenes.length > UCR_LIMITS.scenes) return bad('too_many', { max: UCR_LIMITS.scenes });
  const keys = new Set();
  const scenes = [];
  for (let i = 0; i < data.scenes.length; i++) {
    const s = data.scenes[i];
    const n = i + 1;
    if (!isObj(s)) return bad('scene_shape', { n });
    for (const k of Object.keys(s)) if (!SCENE_FIELDS.includes(k)) return bad('unknown_field', { field: k, n });
    if (typeof s.key !== 'string' || !KEY_RE.test(s.key)) return bad('key', { n });
    if (keys.has(s.key)) return bad('key_dup', { key: s.key });
    keys.add(s.key);
    const label = typeof s.label === 'string' ? s.label.trim() : '';
    if (!label || [...label].length > UCR_LIMITS.label) return bad('label', { key: s.key, max: UCR_LIMITS.label });
    for (const f of ['parent', 'child']) if (typeof s[f] !== 'string' || !DOC_RE.test(s[f])) return bad('doc_id', { key: s.key, field: f });
    if (s.parent === s.child) return bad('self', { key: s.key });
    if (typeof s.path !== 'string' || !PATH_RE.test(s.path)) return bad('path', { key: s.key });
    if (!Number.isInteger(s.step) || s.step < 1 || s.step > UCR_LIMITS.step) return bad('step', { key: s.key });
    if (s.childBranch !== undefined && s.childBranch !== null && (typeof s.childBranch !== 'string' || !BRANCH_RE.test(s.childBranch))) return bad('branch', { key: s.key });
    scenes.push({ key: s.key, label, parent: s.parent, path: s.path, step: s.step, child: s.child, childBranch: s.childBranch || null });
  }
  return { ok: true, config: { schema: 1, scenes } };
}

/** 參與的用例數（按文檔 ID 去重）和調用處數（按父用例 + 路徑 + 步驟 + 子用例去重）。 */
export function reviewStats(config) {
  const ids = new Set();
  const calls = new Set();
  for (const s of config?.scenes || []) {
    ids.add(s.parent);
    ids.add(s.child);
    calls.add(`${s.parent}|${s.path}|${s.step}|${s.child}`);
  }
  return { usecases: ids.size, calls: calls.size };
}

/** 包含步驟包含的用例 ID（解析結果是字串，GET /docs 的結果是 childBrief 對象）。 */
export const usecaseIdOf = step => (step?.kind !== 'include' ? null : typeof step.usecase === 'string' ? step.usecase : step.usecase?.id || null);
/** 執行者：普通步驟是 system；包含步驟是調用方 via.from。返回 { id, name? } 或 null。 */
export function executorOf(step) {
  const x = step?.kind === 'include' ? step.via?.from : step?.system;
  if (!x) return null;
  return typeof x === 'string' ? { id: x } : x;
}
const branchIdOf = p => p.id || p.key;
/** 父用例裡的步驟編號：主路徑 9；分支 1a.4。 */
export const stepLabel = (pathKey, n) => (pathKey === 'main' ? String(n) : `${pathKey}.${n}`);

/** 父用例裡包含 child 的所有位置：[{ path, step, label }]（調用位置變了時給作者的候選）。 */
export function callCandidates(paths, child) {
  const out = [];
  for (const p of paths || []) for (const s of p.steps || []) if (usecaseIdOf(s) === child) out.push({ path: p.key, step: s.n, label: stepLabel(p.key, s.n) });
  return out;
}

/**
 * 在父用例的路徑裡找調用點。成功：{ ok: true, path, step, label }；
 * 失敗：{ ok: false, reason: 'path'|'step'|'not_include'|'other_child', other?, candidates }。不按最近的步驟或同一個子用例自動改綁。
 */
export function locateCall(paths, { path, step, child }) {
  const candidates = callCandidates(paths, child);
  const p = (paths || []).find(x => x.key === path);
  if (!p) return { ok: false, reason: 'path', candidates };
  const s = p.steps.find(x => x.n === step);
  if (!s) return { ok: false, reason: 'step', candidates };
  if (s.kind !== 'include') return { ok: false, reason: 'not_include', candidates };
  if (usecaseIdOf(s) !== child) return { ok: false, reason: 'other_child', other: usecaseIdOf(s), candidates };
  return { ok: true, path: p, step: s, label: stepLabel(p.key, s.n), candidates };
}

/**
 * 父用例要顯示的行。預設：調用前兩步、調用點、返回後一步（邊界不足時按實際）；full：調用所在路徑的全部步驟，
 * 主路徑時每個分支一行條件，放在它的來源步之後。調用在分支裡時，最前面一行是分支的來源主步驟（type entry）。
 * 返回 { rows: [{ type: 'entry'|'step'|'branch', label, step?, branch?, call? }], hiddenBefore, hiddenAfter }。
 */
export function parentRows(paths, loc, { full = false } = {}) {
  const p = loc.path;
  const idx = p.steps.indexOf(loc.step);
  const rows = [];
  if (p.key !== 'main') {
    const src = (paths.find(x => x.key === 'main')?.steps || []).find(s => s.n === p.from) || null;
    rows.push({ type: 'entry', label: src ? String(src.n) : '—', step: src, branch: p });
  }
  const start = full ? 0 : Math.max(0, idx - 2);
  const end = full ? p.steps.length : Math.min(p.steps.length, idx + 2);
  const branches = full && p.key === 'main' ? paths.filter(x => x.key !== 'main') : [];
  const placed = new Set();
  for (const s of p.steps.slice(start, end)) {
    rows.push({ type: 'step', label: stepLabel(p.key, s.n), step: s, call: s === loc.step });
    for (const b of branches.filter(x => x.from === s.n)) { rows.push({ type: 'branch', label: branchIdOf(b), branch: b }); placed.add(b); }
  }
  for (const b of branches) if (!placed.has(b)) rows.push({ type: 'branch', label: branchIdOf(b), branch: b });
  return { rows, hiddenBefore: start, hiddenAfter: p.steps.length - end };
}

/**
 * 子用例在調用點下面的行，編號接在調用點後面（prefix 是調用點的編號）。
 * childBranch：主路徑第 1 步到分支的來源步 → 選中分支（條件行和它的步驟）→ 主路徑來源步之後的步驟（公共返回），其他分支不顯示；
 * 所選版本沒有這個分支時 missingBranch 是它，只給主路徑。沒配時每個分支是一行條件，放在它的來源步之後。
 * 返回 { rows: [{ type: 'step'|'branch', label, step?, branch?, selected?, inBranch?, after? }], missingBranch }。
 */
export function childRows(paths, { prefix, childBranch = null } = {}) {
  const main = (paths || []).find(p => p.key === 'main') || { steps: [] };
  const branches = (paths || []).filter(p => p.key !== 'main');
  const rows = [];
  const mainRow = (s, extra = {}) => rows.push({ type: 'step', label: `${prefix}.${s.n}`, step: s, ...extra });
  if (childBranch) {
    const b = branches.find(x => branchIdOf(x) === childBranch);
    if (!b) { main.steps.forEach(s => mainRow(s)); return { rows, missingBranch: childBranch }; }
    const from = Number.isInteger(b.from) ? b.from : Infinity;
    main.steps.filter(s => s.n <= from).forEach(s => mainRow(s));
    rows.push({ type: 'branch', label: `${prefix}.${branchIdOf(b)}`, branch: b, selected: true });
    for (const s of b.steps) rows.push({ type: 'step', label: `${prefix}.${branchIdOf(b)}.${s.n}`, step: s, inBranch: branchIdOf(b) });
    main.steps.filter(s => s.n > from).forEach(s => mainRow(s, { after: true }));
    return { rows, missingBranch: null };
  }
  const placed = new Set();
  for (const s of main.steps) {
    mainRow(s);
    for (const b of branches.filter(x => x.from === s.n)) { rows.push({ type: 'branch', label: `${prefix}.${branchIdOf(b)}`, branch: b }); placed.add(b); }
  }
  for (const b of branches) if (!placed.has(b)) rows.push({ type: 'branch', label: `${prefix}.${branchIdOf(b)}`, branch: b });
  return { rows, missingBranch: null };
}
