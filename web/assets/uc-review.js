// 父子用例聯審組件（docs/design/usecase-review.md）：文檔正文裡的 ```uc-review 圍欄掛載成只讀組件。
// 切場景、切子用例版本、完整父路徑、展開步驟詳情；數據全部走 GET /docs/{id}（?draft=1、?version=N）和 /history，
// 不發任何寫請求。解析、定位、編號在 uc-review-core.js（服務端體檢共用）。
import { esc, api, pill } from './core.js';
import { t } from './i18n.js';
import { parseReviewConfig, reviewStats, locateCall, parentRows, childRows, executorOf, usecaseIdOf } from './uc-review-core.js';
import { stepRows, stateBadge } from './usecases.js';

const enc = encodeURIComponent;
const MORE_AFTER = 4;
// 執行系統的顏色：按在組件裡第一次出現的順序取（文字色、底色）
const PALETTE = [['#1768ab', '#edf5ff'], ['#9a4b16', '#fdf0e6'], ['#257455', '#e9f7f0'], ['#6b46c1', '#f2edfd'], ['#0f6f7a', '#e6f6f7'], ['#a23b5a', '#fcecf1']];

/** 配置錯誤的說明（服務端體檢 D14 在 src/services/uc-review.js 有自己的一份）。 */
export function configErrorText(e) {
  switch (e?.code) {
    case 'too_large': return t('配置超過 {max} 字', { max: e.max });
    case 'json': return t('不是合法的 JSON');
    case 'shape': return t('配置要寫成一個 JSON 對象，含 schema 和 scenes');
    case 'unknown_field': return e.n ? t('第 {n} 個場景有不認識的欄位「{field}」', { n: e.n, field: e.field }) : t('不認識的欄位「{field}」', { field: e.field });
    case 'schema': return t('schema 必須是 1');
    case 'scenes_empty': return t('scenes 至少要有一個場景');
    case 'too_many': return t('場景不超過 {max} 個', { max: e.max });
    case 'scene_shape': return t('第 {n} 個場景要寫成 JSON 對象', { n: e.n });
    case 'key': return t('第 {n} 個場景的 key 只能用小寫字母、數字、- 和 _，最長 32', { n: e.n });
    case 'key_dup': return t('場景 key「{key}」重複', { key: e.key });
    case 'label': return t('場景「{key}」的 label 必填，最長 {max} 字', { key: e.key, max: e.max });
    case 'doc_id': return t('場景「{key}」的 {field} 要寫文檔 ID，例如 DOC-0001', { key: e.key, field: e.field });
    case 'self': return t('場景「{key}」的父用例和子用例不能是同一篇', { key: e.key });
    case 'path': return t('場景「{key}」的 path 要寫 main 或分支編號（例如 1a）', { key: e.key });
    case 'step': return t('場景「{key}」的 step 要寫正整數', { key: e.key });
    case 'branch': return t('場景「{key}」的 childBranch 要寫分支編號（例如 3a）', { key: e.key });
    default: return t('格式不正確');
  }
}
const whereText = (path, step) => (path === 'main' ? t('主路徑第 {n} 步', { n: step }) : t('分支 {branch} 第 {n} 步', { branch: path, n: step }));

/**
 * 請求快取：url → Promise。文檔頁每次掛載用新的（離開頁面就丟棄）；編輯預覽在編輯會話內共用，ttl 毫秒後重新讀。
 * state 記編輯預覽重畫前選中的場景。
 */
export function reviewCache({ ttl = Infinity } = {}) {
  const map = new Map();
  return {
    state: {},
    get(url) {
      const hit = map.get(url);
      if (hit && Date.now() - hit.at < ttl) return hit.p;
      const p = api('GET', url).then(r => r.data ?? r);
      map.set(url, { p, at: Date.now() });
      p.catch(() => map.delete(url));
      return p;
    }
  };
}

/**
 * 在 container 裡找 pre[data-lang="uc-review"]，第一段掛成組件，其餘顯示「只支持一個」。
 * o：{ docId, canDrafts 能看草稿, draft 預設草稿模式, scene 地址裡的場景, cache, preview 編輯預覽（不改地址） }。
 */
export function mountUcReviews(container, o = {}) {
  const pres = [...(container?.querySelectorAll('pre[data-lang="uc-review"]') || [])];
  pres.forEach((pre, i) => {
    const text = pre.querySelector('code')?.textContent ?? pre.textContent;
    const root = document.createElement('section');
    root.className = 'ucr';
    root.setAttribute('aria-label', t('父子用例聯審'));
    pre.replaceWith(root);
    if (i > 0) { root.innerHTML = errorBox(t('一篇文檔只支持一個聯審組件，這一段不顯示。'), text); return; }
    const r = parseReviewConfig(text);
    if (!r.ok) { root.innerHTML = errorBox(t('聯審組件的配置有誤：{reason}', { reason: configErrorText(r.error) }), text); return; }
    new Review(root, r.config, o).start();
  });
}
function errorBox(message, raw) {
  return `<div class="notice warn ucr-error">${esc(message)}</div><details class="ucr-raw"><summary>${esc(t('配置原文'))}</summary><pre><code>${esc(raw)}</code></pre></details>`;
}

class Review {
  constructor(root, config, o) {
    this.root = root;
    this.config = config;
    this.o = o;
    this.cache = o.cache || reviewCache();
    this.stats = reviewStats(config);
    this.canDrafts = !!o.canDrafts;
    this.mode = this.canDrafts && o.draft ? 'draft' : 'pub';
    const remembered = o.preview ? this.cache.state.scene : null;
    const want = remembered || o.scene || null;
    this.sceneKey = config.scenes.some(s => s.key === want) ? want : config.scenes[0].key;
    this.badScene = !!(o.scene && !remembered && o.scene !== this.sceneKey) ? o.scene : null;
    this.full = false;
    this.childOpen = true;
    this.childChoice = null;
    this.open = new Set();
    this.seq = 0;
    this.parent = null;
    this.child = null;
    root.addEventListener('click', e => this.onClick(e));
    root.addEventListener('change', e => this.onChange(e));
  }

  scene() { return this.config.scenes.find(s => s.key === this.sceneKey); }
  get(url) { return this.cache.get(url); }
  alive(seq) { return seq === this.seq && this.root.isConnected; }

  start() { this.render(); this.loadScene(); }

  async loadScene() {
    const seq = ++this.seq;
    this.parent = null;
    this.child = null;
    this.render();
    const sc = this.scene();
    const [parent, child] = await Promise.all([this.loadParent(sc), this.loadChild(sc, this.childChoice)]);
    if (!this.alive(seq)) return;
    this.parent = parent;
    this.child = child;
    this.render();
  }

  async reloadChild() {
    const seq = ++this.seq;
    this.child = null;
    this.render();
    const child = await this.loadChild(this.scene(), this.childChoice);
    if (!this.alive(seq)) return;
    this.child = child;
    this.render();
  }

  /** 父用例：正式模式取已發布版本；草稿模式有草稿取草稿，沒有就寫明沿用已發布版。 */
  async loadParent(sc) {
    try {
      const base = await this.get(`/api/v1/docs/${enc(sc.parent)}`);
      if (!base.usecase) return { error: 'not_usecase' };
      if (this.mode === 'pub') return base.side === 'draft' ? { error: 'unpublished' } : { doc: base, source: 'pub' };
      if (base.side === 'draft') return { doc: base, source: 'draft' };
      if (base.draft) return { doc: await this.get(`/api/v1/docs/${enc(sc.parent)}?draft=1`), source: 'draft' };
      return { doc: base, source: 'fallback' };
    } catch (err) { return { error: err?.status === 404 || err?.status === 403 ? 'unavailable' : 'failed' }; }
  }

  /** 子用例：版本選項（草稿只在草稿模式）、預設的版本、選中版本的內容。讀不到時不換成別的版本。 */
  async loadChild(sc, choice) {
    let base;
    let history;
    try {
      [base, history] = await Promise.all([this.get(`/api/v1/docs/${enc(sc.child)}`), this.get(`/api/v1/docs/${enc(sc.child)}/history`).catch(() => ({ versions: [] }))]);
    } catch (err) { return { error: err?.status === 404 || err?.status === 403 ? 'unavailable' : 'failed' }; }
    if (!base.usecase) return { error: 'not_usecase' };
    const current = base.side === 'draft' ? null : Number(base.version) || null;
    const options = [];
    const hasDraft = base.side === 'draft' || !!base.draft;
    if (this.mode === 'draft' && hasDraft) options.push({ id: 'draft', kind: 'draft', label: t('v{v} 草稿', { v: base.nextVersion }) });
    const versions = [...new Set((history.versions || []).map(v => Number(v.version)).filter(Boolean))].sort((a, b) => b - a);
    if (current && !versions.includes(current)) versions.unshift(current);
    for (const v of versions) options.push({ id: v, kind: v === current ? 'pub' : 'history', label: v === current ? t('v{v} 已發布', { v }) : t('v{v} 歷史', { v }) });
    const fallback = this.mode === 'draft' && !hasDraft;
    const pick = choice !== null && options.some(x => x.id === choice) ? choice : this.mode === 'draft' && hasDraft ? 'draft' : current;
    if (pick === null || pick === undefined) return { error: 'unpublished', options };
    const opt = options.find(x => x.id === pick);
    try {
      let doc;
      if (pick === 'draft') doc = base.side === 'draft' ? base : await this.get(`/api/v1/docs/${enc(sc.child)}?draft=1`);
      else if (pick === current) doc = base;
      else doc = await this.get(`/api/v1/docs/${enc(sc.child)}?version=${enc(pick)}`);
      const defaultChoice = this.mode === 'draft' && hasDraft ? 'draft' : current;
      return { doc, options, choice: pick, defaultChoice, kind: opt.kind, label: opt.label, fallback: fallback && pick === current };
    } catch (err) { return { error: err?.status === 404 || err?.status === 403 ? 'unavailable' : 'failed', options, choice: pick }; }
  }

  // ------------------------------------------------------------ 事件
  onClick(e) {
    const b = e.target.closest('button[data-ucr]');
    if (!b || !this.root.contains(b)) return;
    const act = b.dataset.ucr;
    if (act === 'scene') { this.refocus = `[data-ucr="scene"][data-key="${CSS.escape(b.dataset.key)}"]`; return this.setScene(b.dataset.key); }
    if (act === 'mode') { if (this.mode === b.dataset.mode) return; this.refocus = `[data-ucr="mode"][data-mode="${CSS.escape(b.dataset.mode)}"]`; this.mode = b.dataset.mode; this.childChoice = null; this.open.clear(); return this.loadScene(); }
    if (act === 'version') { this.refocus = `[data-ucr="version"][data-v="${CSS.escape(b.dataset.v)}"]`; return this.setVersion(b.dataset.v); }
    if (act === 'row') {
      const k = b.dataset.key;
      if (this.open.has(k)) this.open.delete(k); else this.open.add(k);
      return this.render(`[data-ucr="row"][data-key="${CSS.escape(k)}"]`);
    }
    if (act === 'child') { this.childOpen = !this.childOpen; return this.render('[data-ucr="child"]'); }
    if (act === 'retry') { this.cache = reviewCache(); return this.loadScene(); }
    return null;
  }
  onChange(e) {
    if (e.target.matches('[data-ucr="full"]')) { this.full = e.target.checked; return this.render('[data-ucr="full"]'); }
    if (e.target.matches('[data-ucr="more"]') && e.target.value) { this.refocus = '[data-ucr="more"]'; return this.setVersion(e.target.value); }
    return null;
  }
  setScene(key) {
    if (key === this.sceneKey) return;
    this.sceneKey = key;
    this.badScene = null;
    this.childChoice = null;
    this.open.clear();
    if (this.o.preview) this.cache.state.scene = key;
    else {
      // 替換地址狀態（不新增瀏覽記錄）：刷新、返回時恢復這個場景
      const [path, q = ''] = location.hash.slice(1).split('?');
      const p = new URLSearchParams(q);
      p.set('scene', key);
      history.replaceState(history.state, '', `#${path}?${p.toString()}`);
    }
    this.loadScene();
  }
  setVersion(v) {
    const id = v === 'draft' ? 'draft' : Number(v);
    if (id === this.child?.choice) return;
    this.childChoice = id;
    this.open = new Set([...this.open].filter(k => k.startsWith('p:')));
    this.reloadChild();
  }

  // ------------------------------------------------------------ 渲染
  /** 重畫；focus 是重畫後要還原焦點的元素（鍵盤操作不丟焦點）。 */
  render(focus = null) {
    const sc = this.scene();
    const sel = focus || this.refocus;
    const active = sel && (this.refocus || (document.activeElement && this.root.contains(document.activeElement)));
    this.colors = new Map();
    this.root.innerHTML = `${this.headHtml(sc)}<div class="ucr-body" aria-live="polite" aria-busy="${!this.parent || !this.child}">${this.bodyHtml(sc)}</div>`;
    if (active) this.root.querySelector(sel)?.focus({ preventScroll: true });
    if (this.parent && this.child) this.refocus = null;
  }

  headHtml(sc) {
    const modeText = this.mode === 'draft' ? t('聯審草稿') : t('正式');
    const modes = this.canDrafts ? `<div class="segmented ucr-mode" role="group" aria-label="${esc(t('讀取的版本'))}">${[['pub', t('正式')], ['draft', t('草稿')]].map(([k, l]) => `<button type="button" data-ucr="mode" data-mode="${k}" class="${this.mode === k ? 'active' : ''}" aria-pressed="${this.mode === k}">${esc(l)}</button>`).join('')}</div>` : '';
    const scenes = `<div class="ucr-scenes" role="group" aria-label="${esc(t('場景'))}">${this.config.scenes.map(s => `<button type="button" class="ucr-pill${s.key === sc.key ? ' active' : ''}" data-ucr="scene" data-key="${esc(s.key)}" aria-pressed="${s.key === sc.key}">${esc(s.label)}</button>`).join('')}</div>`;
    const opts = this.child?.options || [];
    const shown = opts.slice(0, MORE_AFTER);
    const more = opts.slice(MORE_AFTER);
    const cur = this.child?.choice;
    const versions = opts.length ? `<div class="ucr-versions" role="group" aria-label="${esc(t('子用例的版本'))}">${shown.map(x => `<button type="button" class="ucr-pill small${x.id === cur ? ' active' : ''}" data-ucr="version" data-v="${esc(x.id)}" aria-pressed="${x.id === cur}">${esc(x.label)}</button>`).join('')}${more.length ? `<select data-ucr="more" aria-label="${esc(t('更早的版本'))}"><option value="">${esc(t('更早的版本…'))}</option>${more.map(x => `<option value="${esc(x.id)}"${x.id === cur ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</select>` : ''}</div>` : `<span class="muted small">${this.child ? '—' : esc(t('載入中…'))}</span>`;
    return `<div class="ucr-top"><p class="ucr-meta"><b>${esc(t('父子用例聯審'))}</b><span>${esc(t('{n} 個用例', { n: this.stats.usecases }))}</span><span>${esc(t('{n} 處調用', { n: this.stats.calls }))}</span><span>${esc(modeText)}</span></p>${modes}</div>
      ${scenes}
      <div class="ucr-controls"><span class="ucr-k">${esc(t('子用例'))}</span>${versions}<label class="ucr-full"><input type="checkbox" data-ucr="full"${this.full ? ' checked' : ''}> ${esc(t('完整父路徑'))}</label></div>
      ${this.badScene ? `<p class="notice warn">${esc(t('場景「{key}」不在這篇文檔裡，已顯示第一個場景。', { key: this.badScene }))}</p>` : ''}`;
  }

  bodyHtml(sc) {
    if (!this.parent || !this.child) return `<p class="muted ucr-loading">${esc(t('載入中…'))}</p>`;
    const p = this.parent;
    if (p.error) return this.unavailable(p.error, 'parent', sc.parent) + this.footHtml(sc);
    const pd = p.doc;
    const loc = locateCall(pd.usecase.paths, sc);
    const head = `<div class="ucr-doc-head"><h3>${esc(pd.title)}</h3><span class="ucr-ver">${esc(pd.id)} · ${esc(this.parentVersion())}</span></div>`;
    if (!loc.ok) {
      const now = loc.candidates.map(x => whereText(x.path, x.step)).join(t('、')) || t('沒有');
      return `<div class="ucr-parent">${head}<div class="notice warn">${esc(t('調用位置已變化：{id} 在{where}不再調用 {child}。它現在調用 {child} 的位置：{now}。請修改配置裡的 path、step。', { id: pd.id, where: whereText(sc.path, sc.step), child: sc.child, now }))}</div></div>${this.footHtml(sc)}`;
    }
    const win = parentRows(pd.usecase.paths, loc, { full: this.full });
    const rows = [];
    if (win.hiddenBefore) rows.push(`<li class="ucr-gap">${esc(t('前面還有 {n} 步（勾選「完整父路徑」查看）', { n: win.hiddenBefore }))}</li>`);
    for (const r of win.rows) {
      rows.push(this.rowHtml(r, 'p', { call: r.call ? loc : null }));
      if (r.call) rows.push(this.childHtml(sc, loc));
    }
    if (win.hiddenAfter) rows.push(`<li class="ucr-gap">${esc(t('後面還有 {n} 步', { n: win.hiddenAfter }))}</li>`);
    return `<div class="ucr-parent">${head}${this.summaryHtml(sc, loc)}<ol class="ucr-rows"${numWidth(win.rows)}>${rows.join('')}</ol></div>${this.footHtml(sc)}`;
  }

  parentVersion() {
    const { doc, source } = this.parent;
    if (source === 'draft') return t('v{v} 草稿', { v: doc.nextVersion });
    if (source === 'fallback') return t('v{v} 已發布（沒有草稿，沿用已發布版）', { v: doc.version });
    return t('v{v} 已發布', { v: doc.version });
  }

  summaryHtml(sc, loc) {
    const c = this.child;
    const note = (loc.step.notes || []).join(' ') || loc.step.text;
    const result = c.doc?.fields?.result;
    // 選了預設以外的子用例版本（舊版本，或草稿模式下的已發布版），才寫明版本對照
    const compare = c.choice !== c.defaultChoice ? t('版本對照：父用例仍為 {p}，子用例是 {c}。', { p: this.parentVersion(), c: c.label }) : '';
    const text = [compare, note, result ? t('子用例的結果：{text}', { text: result }) : ''].filter(Boolean).join(' ');
    return `<p class="ucr-summary${compare ? ' compare' : ''}">${esc(text)}</p>`;
  }

  unavailable(code, role, id) {
    const text = {
      unavailable: role === 'parent' ? t('讀不到父用例（不存在、已刪除或沒有權限）。') : t('讀不到子用例的這個版本（不存在、已刪除或沒有權限）。'),
      unpublished: role === 'parent' ? t('父用例還沒有發布。') : t('子用例還沒有發布。'),
      not_usecase: t('{id} 不是用例文檔。', { id }),
      failed: t('讀取失敗。')
    }[code] || t('讀取失敗。');
    const hint = code === 'unpublished' && this.canDrafts && this.mode === 'pub' ? t('切到「草稿」查看。') : '';
    return `<div class="notice warn ucr-unavailable">${esc(text)} ${esc(hint)}${code === 'failed' ? ` <button type="button" class="text-btn" data-ucr="retry">${esc(t('重試'))}</button>` : ''}</div>`;
  }

  color(sys) {
    if (!sys?.id) return '';
    if (!this.colors.has(sys.id)) this.colors.set(sys.id, PALETTE[this.colors.size % PALETTE.length]);
    const [c, bg] = this.colors.get(sys.id);
    return ` style="--ucr-c:${c};--ucr-bg:${bg}"`;
  }

  /** 一行：編號、執行系統、動作；點開看詳情。side 是 p（父用例）或 c（子用例）。 */
  rowHtml(r, side, { call = null } = {}) {
    const key = `${side}:${r.type}:${r.label}`;
    const open = this.open.has(key);
    const detailId = `ucr-d-${side}-${r.type}-${r.label}`.replace(/[^\w-]/g, '_');
    if (r.type === 'branch') {
      const first = r.branch.steps[0];
      const sys = executorOf(first);
      const detail = `<ol class="ucr-sub">${r.branch.steps.map(s => `<li><span class="ucr-n small">${esc(s.n)}</span><span class="ucr-sys"${this.color(executorOf(s))}>${esc(sysName(executorOf(s)))}</span><span>${esc(s.text)}</span></li>`).join('')}</ol>`;
      const fromText = r.branch.from ? t('從第 {n} 步', { n: r.branch.from }) : '';
      return `<li class="ucr-row is-branch${r.selected ? ' selected' : ''}${open ? ' is-open' : ''}"><button type="button" class="ucr-line" data-ucr="row" data-key="${esc(key)}" aria-expanded="${open}" aria-controls="${detailId}"><span class="ucr-n dashed"${this.color(sys)}>${esc(r.label)}</span><span class="ucr-sys"${this.color(sys)}>${esc(sysName(sys))}</span><span class="ucr-act">${esc(r.branch.name || r.branch.id || '')} <small class="muted">${esc(fromText)}</small></span><span class="ucr-chev" aria-hidden="true"></span></button><div class="ucr-detail" id="${detailId}"${open ? '' : ' hidden'}>${detail}</div></li>`;
    }
    const s = r.step;
    if (r.type === 'entry') {
      const b = r.branch;
      const text = s ? t('分支 {id}「{name}」從這一步分出：{text}', { id: b.id || b.key, name: b.name, text: s.text }) : t('分支 {id}「{name}」', { id: b.id || b.key, name: b.name });
      return `<li class="ucr-row is-entry"><div class="ucr-line static"><span class="ucr-n"${this.color(executorOf(s))}>${esc(r.label)}</span><span class="ucr-sys"${this.color(executorOf(s))}>${esc(sysName(executorOf(s)))}</span><span class="ucr-act">${esc(text)}</span></div></li>`;
    }
    const sys = executorOf(s);
    const inc = s.kind === 'include';
    const childId = usecaseIdOf(s);
    const suffix = inc ? ` <span class="ucr-to">→ ${esc(childId)}${s.via?.through ? ` · ${esc(s.via.through)}` : ''}</span>` : '';
    const nested = inc && side === 'c' ? ` <small class="muted">${esc(t('（再下一層不展開）'))}</small>` : '';
    const detail = inc
      ? `<div class="uc-row"><span class="uc-k">${esc(t('子用例'))}</span><span class="uc-v"><a class="ref ref-doc" href="#doc/${esc(childId)}"><span class="ref-id">${esc(childId)}</span>${esc(s.usecase?.title || '')}</a></span></div>${stepRows({ ...s, code: [], reads: [], writes: [], rules: [], config: [] })}`
      : stepRows(s);
    const cls = ['ucr-row', call ? 'is-call' : '', inc && !call ? 'is-inc' : '', r.after ? 'is-after' : '', r.inBranch ? 'in-branch' : '', open ? 'is-open' : ''].filter(Boolean).join(' ');
    return `<li class="${cls}"><button type="button" class="ucr-line" data-ucr="row" data-key="${esc(key)}" aria-expanded="${open}" aria-controls="${detailId}"><span class="ucr-n"${this.color(sys)}>${esc(r.label)}</span><span class="ucr-sys"${this.color(sys)}>${esc(sysName(sys))}</span><span class="ucr-act">${esc(s.text)}${suffix}${nested}</span><span class="ucr-chev" aria-hidden="true"></span></button><div class="ucr-detail" id="${detailId}"${open ? '' : ' hidden'}>${detail || `<p class="muted small">${esc(t('這一步沒有寫經、代碼、讀寫、規則或說明。'))}</p>`}</div></li>`;
  }

  childHtml(sc, loc) {
    const c = this.child;
    if (c.error) return `<li class="ucr-child"><div class="ucr-child-box">${this.unavailable(c.error, 'child', sc.child)}</div></li>`;
    const d = c.doc;
    const cr = childRows(d.usecase.paths, { prefix: loc.label, childBranch: sc.childBranch });
    const inc = (this.parent.doc.usecase.includes || []).find(x => x.id === sc.child && x.path === sc.path && x.n === sc.step);
    const notes = [];
    if (c.fallback) notes.push(t('子用例沒有草稿，沿用已發布版。'));
    if (inc?.recorded && this.parent.source !== 'draft') notes.push(inc.recorded.version ? t('父用例發布時按子用例 v{v} 審閱。', { v: inc.recorded.version }) : t('父用例發布時子用例還是候選。'));
    if (inc && !inc.recorded && this.parent.source !== 'draft' && inc.state === 'unrecorded') notes.push(t('父用例發布時沒有記下審閱的子用例版本。'));
    const badge = inc && this.parent.source !== 'draft' ? stateBadge(inc) : '';
    const missing = cr.missingBranch ? `<p class="notice warn">${esc(t('這個版本沒有分支 {id}。', { id: cr.missingBranch }))} <a href="${esc(childHref(d, c))}">${esc(t('看這個版本的原始路徑'))}</a></p>` : '';
    const cls = c.kind === 'history' ? ' history' : c.kind === 'draft' ? ' draft' : '';
    return `<li class="ucr-child"><div class="ucr-child-box${cls}">
      <button type="button" class="ucr-child-head" data-ucr="child" aria-expanded="${this.childOpen}"><span class="ucr-caret" aria-hidden="true"></span><span class="ucr-child-title">${esc(d.title)}</span><span class="ucr-ver">${esc(d.id)} · ${esc(c.label)}</span></button>
      <div class="ucr-child-body"${this.childOpen ? '' : ' hidden'}>
        ${notes.length || badge ? `<p class="ucr-child-note">${esc(notes.join(' '))} ${badge}</p>` : ''}${missing}
        <ol class="ucr-rows"${numWidth(cr.rows)}>${cr.rows.map(r => this.rowHtml(r, 'c')).join('') || `<li class="ucr-gap">${esc(t('子用例的主路徑還沒有步驟'))}</li>`}</ol>
      </div></div></li>`;
  }

  footHtml(sc) {
    const p = this.parent?.doc;
    const c = this.child?.doc;
    const list = (title, items) => `<h4>${esc(title)}</h4>${items?.length ? `<ul>${items.map(x => `<li>${esc(x.text)}</li>`).join('')}</ul>` : `<p class="muted small">${esc(t('無'))}</p>`}`;
    const col = (label, d) => (d?.usecase ? `<div><h3>${esc(label)} · <span class="ref-id">${esc(d.id)}</span></h3>${list(t('規則與約束'), d.usecase.constraints)}${list(t('已知未知'), d.usecase.unknowns)}</div>` : '');
    const fold = p || c ? `<details class="ucr-fold"><summary>${esc(t('規則與核實範圍 · {p} / {c}', { p: sc.parent, c: sc.child }))}</summary><div class="ucr-fold-body">${col(t('父用例'), p)}${col(t('子用例'), c)}</div></details>` : '';
    const links = [p ? `<a href="${esc(parentHref(p, this.parent))}">${esc(t('查看父用例'))}</a>` : '', c ? `<a href="${esc(childHref(c, this.child))}">${esc(t('查看子用例'))}</a>` : ''].filter(Boolean).join('');
    return `${fold}<div class="ucr-foot"><span class="ucr-links">${links}</span><span class="muted small">${esc(t('當前組合只用於查看'))}</span></div>`;
  }
}

const sysName = sys => (sys ? sys.name || sys.id : '—');
/** 同一個列表的編號列等寬：按最長的編號（如 1a.4.3a.1）算，各行的執行系統和動作才對得齊。 */
const numWidth = rows => {
  const n = Math.max(2, ...rows.map(r => String(r.label || '').length));
  // 用 em 不用 ch：調用行加粗時 ch 會變寬，列就錯開了
  return ` style="--ucr-nw:max(48px, calc(${(n * 0.62).toFixed(2)}em + 18px))"`;
};
/** 打開當前看到的版本：草稿 ?draft=1，歷史 ?version=N，已發布直接打開。 */
const parentHref = (d, p) => `#doc/${enc(d.id)}${p.source === 'draft' && d.version ? '?draft=1' : ''}`;
const childHref = (d, c) => `#doc/${enc(d.id)}${c.kind === 'draft' && d.side === 'draft' && d.version ? '?draft=1' : c.kind === 'history' ? `?version=${enc(c.choice)}` : ''}`;

/** 用例頁「標籤與關聯」裡的「父子聯審」：聯審文檔和本用例參與的場景（直達 ?scene=）；草稿裡的配置標「草稿」。 */
export function reviewLinksHtml(list = []) {
  return `<div class="ucr-entry-list">${list.map(x => {
    const q = x.side === 'draft' ? 'draft=1&' : '';
    const scenes = x.scenes.map(s => `<a class="ucr-scene-chip" href="#doc/${enc(x.id)}?${q}scene=${enc(s.key)}" title="${esc(s.role === 'parent' ? t('本用例是父用例') : t('本用例是子用例'))}">${esc(s.label)}</a>`).join('');
    return `<div class="ucr-entry"><div><a class="ref ref-doc" href="#doc/${enc(x.id)}${x.side === 'draft' ? '?draft=1' : ''}"><span class="ref-id">${esc(x.id)}</span>${esc(x.title)}</a>${x.side === 'draft' ? ` ${pill(t('草稿'), 'amber')}` : ''}</div><div class="ucr-entry-scenes">${scenes}</div></div>`;
  }).join('')}</div>`;
}
