// 父子用例聯審（docs/design/usecase-review.md）的服務端部分：反向索引（用例頁的「父子聯審」入口）和體檢 D14。
// 配置的解析與定位和前端共用 web/assets/uc-review-core.js。索引只在記憶體，按所有文檔的 etag 簽名快取，不另寫更新鉤子。
import { findReviewBlocks, parseReviewConfig, locateCall } from '../../web/assets/uc-review-core.js';
import { parsedOf, isUsecaseDoc } from './usecase.js';
import { tr } from '../i18n/index.js';

const INDEX = new WeakMap();

/** 每篇文檔（已發布、沒廢止的版本和草稿）的聯審配置：byUsecase 是 用例 ID → [{ reviewId, side, key, label, role }]。 */
export function reviewIndex(lib) {
  const docs = [...lib.docs.values()];
  const sig = docs.map(d => `${d.id}:${d.pub?.etag || ''}:${d.draft?.etag || ''}`).join('|');
  const hit = INDEX.get(lib);
  if (hit && hit.sig === sig) return hit;
  const byUsecase = new Map();
  for (const d of docs) {
    for (const side of ['pub', 'draft']) {
      const e = d[side];
      if (!e || (side === 'pub' && e.meta.status === '已廢止') || !String(e.body || '').includes('uc-review')) continue;
      const blocks = findReviewBlocks(e.body);
      if (!blocks.length) continue;
      const r = parseReviewConfig(blocks[0].text);
      if (!r.ok) continue;
      for (const s of r.config.scenes) {
        for (const [role, uc] of [['parent', s.parent], ['child', s.child]]) {
          if (!byUsecase.has(uc)) byUsecase.set(uc, []);
          byUsecase.get(uc).push({ reviewId: d.id, side, key: s.key, label: s.label, role });
        }
      }
    }
  }
  const out = { sig, byUsecase };
  INDEX.set(lib, out);
  return out;
}

const sceneSig = list => list.map(x => `${x.key}|${x.label}|${x.role}`).join('\n');

/**
 * 用例頁的「父子聯審」入口（GET /docs/{id} 的 ucReviewLinks）：[{ id, title, status, side, scenes: [{ key, label, role }] }]。
 * 讀者只看到已發布、沒廢止的聯審文檔；能看草稿的人另外看到草稿裡的配置（從未發布，或修訂改了這個用例參與的場景時）。
 * principal 為 undefined 時是內部調用，看得到全部。
 */
export function reviewLinksFor(lib, usecaseId, principal) {
  const drafts = principal === undefined || lib.canSeeDrafts(principal);
  const hits = reviewIndex(lib).byUsecase.get(usecaseId) || [];
  const byDoc = new Map();
  for (const h of hits) {
    if (!byDoc.has(h.reviewId)) byDoc.set(h.reviewId, { pub: [], draft: [] });
    byDoc.get(h.reviewId)[h.side].push({ key: h.key, label: h.label, role: h.role });
  }
  const out = [];
  for (const [id, sides] of byDoc) {
    const d = lib.docs.get(id);
    if (!d) continue;
    if (sides.pub.length && d.pub) out.push({ id, title: d.pub.meta.title, status: d.pub.meta.status, side: 'published', scenes: sides.pub });
    if (drafts && sides.draft.length && d.draft && sceneSig(sides.draft) !== sceneSig(sides.pub)) out.push({ id, title: d.draft.meta.title, status: d.draft.meta.status, side: 'draft', scenes: sides.draft });
  }
  return out.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id) || (a.side === 'published' ? -1 : 1));
}

/** 配置錯誤的說明（體檢用；前端在 uc-review.js 有自己的一份）。 */
export function configErrorText(e) {
  switch (e?.code) {
    case 'too_large': return tr('配置超過 {max} 字', { max: e.max });
    case 'json': return tr('不是合法的 JSON');
    case 'shape': return tr('配置要寫成一個 JSON 對象，含 schema 和 scenes');
    case 'unknown_field': return e.n ? tr('第 {n} 個場景有不認識的欄位「{field}」', { n: e.n, field: e.field }) : tr('不認識的欄位「{field}」', { field: e.field });
    case 'schema': return tr('schema 必須是 1');
    case 'scenes_empty': return tr('scenes 至少要有一個場景');
    case 'too_many': return tr('場景不超過 {max} 個', { max: e.max });
    case 'scene_shape': return tr('第 {n} 個場景要寫成 JSON 對象', { n: e.n });
    case 'key': return tr('第 {n} 個場景的 key 只能用小寫字母、數字、- 和 _，最長 32', { n: e.n });
    case 'key_dup': return tr('場景 key「{key}」重複', { key: e.key });
    case 'label': return tr('場景「{key}」的 label 必填，最長 {max} 字', { key: e.key, max: e.max });
    case 'doc_id': return tr('場景「{key}」的 {field} 要寫文檔 ID，例如 DOC-0001', { key: e.key, field: e.field });
    case 'self': return tr('場景「{key}」的父用例和子用例不能是同一篇', { key: e.key });
    case 'path': return tr('場景「{key}」的 path 要寫 main 或分支編號（例如 1a）', { key: e.key });
    case 'step': return tr('場景「{key}」的 step 要寫正整數', { key: e.key });
    case 'branch': return tr('場景「{key}」的 childBranch 要寫分支編號（例如 3a）', { key: e.key });
    default: return tr('格式不正確');
  }
}

const whereText = (path, step) => (path === 'main' ? tr('主路徑第 {n} 步', { n: step }) : tr('分支 {branch} 第 {n} 步', { branch: path, n: step }));

/**
 * 體檢 D14：聯審組件的配置。不合法、寫了多段、引用的文檔不存在或不是用例：保存時提醒，提交和發布時是錯誤。
 * 調用位置已變化、子用例沒有指定的分支：只提醒（組件本身會顯示），帶上子用例現在所在的位置。
 * 返回 [{ rule, level, message, line }]。
 */
export function lintReview(lib, { body, strict = false }) {
  const blocks = findReviewBlocks(body);
  if (!blocks.length) return [];
  const out = [];
  const lvl = strict ? 'error' : 'warning';
  const add = (level, message, line) => out.push({ rule: 'D14', level, message, line });
  for (const b of blocks.slice(1)) add(lvl, tr('一篇文檔只支持一個聯審組件：第 {line} 行的 uc-review 不會顯示', { line: b.line }), b.line);
  const line = blocks[0].line;
  const r = parseReviewConfig(blocks[0].text);
  if (!r.ok) { add(lvl, tr('聯審組件的配置有誤：{reason}', { reason: configErrorText(r.error) }), line); return out; }
  for (const sc of r.config.scenes) {
    const p = lib.docs.get(sc.parent);
    const c = lib.docs.get(sc.child);
    if (!p) add(lvl, tr('聯審場景「{scene}」的父用例 {id} 不存在', { scene: sc.label, id: sc.parent }), line);
    else if (!isUsecaseDoc(lib, p)) add(lvl, tr('聯審場景「{scene}」的父用例 {id} 不是用例文檔', { scene: sc.label, id: sc.parent }), line);
    if (!c) add(lvl, tr('聯審場景「{scene}」的子用例 {id} 不存在', { scene: sc.label, id: sc.child }), line);
    else if (!isUsecaseDoc(lib, c)) add(lvl, tr('聯審場景「{scene}」的子用例 {id} 不是用例文檔', { scene: sc.label, id: sc.child }), line);
    if (p && isUsecaseDoc(lib, p)) {
      for (const [side, e] of [['pub', p.pub], ['draft', p.draft]]) {
        if (!e || (side === 'pub' && e.meta.status === '已廢止')) continue;
        const loc = locateCall(parsedOf(e).paths, sc);
        if (loc.ok) continue;
        const now = loc.candidates.map(x => whereText(x.path, x.step)).join(tr('、')) || tr('沒有');
        add('warning', side === 'pub'
          ? tr('聯審場景「{scene}」：{id} 的已發布版本在{where}不再調用 {child}（調用位置已變化）。它現在調用 {child} 的位置：{now}', { scene: sc.label, id: sc.parent, where: whereText(sc.path, sc.step), child: sc.child, now })
          : tr('聯審場景「{scene}」：{id} 的草稿在{where}不再調用 {child}（調用位置已變化）。它現在調用 {child} 的位置：{now}', { scene: sc.label, id: sc.parent, where: whereText(sc.path, sc.step), child: sc.child, now }), line);
      }
    }
    if (c && isUsecaseDoc(lib, c) && sc.childBranch) {
      const has = [c.pub, c.draft].some(e => e && parsedOf(e).paths.some(x => x.key !== 'main' && (x.id || x.key) === sc.childBranch));
      if (!has) add('warning', tr('聯審場景「{scene}」：子用例 {id} 沒有分支 {branch}', { scene: sc.label, id: sc.child, branch: sc.childBranch }), line);
    }
  }
  return out;
}
