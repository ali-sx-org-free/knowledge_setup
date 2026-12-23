// 對外問答的對話記錄（docs/design/public-qa.md §9.3、§11）：存在本地 DATA_DIR/qa-records/<倉庫>/<服務>/<年-月>.jsonl，
// 不進 Git，不交給任何外部服務。問題在寫入前已遮罩個人資料；IP 只存「IP + 當天日期 + 伺服器密鑰」的雜湊。
// 反饋、記為缺口等後續操作追加一行事件，讀取時合併。預設保留 90 天（每個服務可改），啟動時和每天清理過期的。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const DAY = 86400000;
export const localDate = (iso = new Date().toISOString()) => new Date(iso).toLocaleDateString('sv');
export const newRecordId = () => `QR-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
const normQ = q => String(q || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 120);
export const ANSWERED_RESULTS = new Set(['已回答', '問實時數據']);

export class QaRecords {
  constructor({ dir, logger = console }) {
    this.dir = dir;
    this.logger = logger;
    this.mem = new Map();
    this.queue = Promise.resolve();
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true });
    return this;
  }

  fileOf(serviceId, at) {
    return path.join(this.dir, serviceId, `${String(at).slice(0, 7)}.jsonl`);
  }

  write(serviceId, at, line) {
    this.queue = this.queue.then(async () => {
      const file = this.fileOf(serviceId, at);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.appendFile(file, `${JSON.stringify(line)}\n`);
    }).catch(err => this.logger.warn?.(`[qa] ${err.message}`));
    return this.queue;
  }

  async load(serviceId) {
    if (this.mem.has(serviceId)) return this.mem.get(serviceId);
    const out = new Map();
    let names = [];
    try { names = (await fs.readdir(path.join(this.dir, serviceId))).filter(n => n.endsWith('.jsonl')).sort(); } catch { /* 沒有記錄 */ }
    for (const name of names) {
      const text = await fs.readFile(path.join(this.dir, serviceId, name), 'utf8').catch(() => '');
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let rec;
        try { rec = JSON.parse(line); } catch { continue; }
        if (rec.type === 'event') {
          const target = out.get(rec.recordId);
          if (target) Object.assign(target, rec.patch);
        } else if (rec.id) out.set(rec.id, rec);
      }
    }
    this.mem.set(serviceId, out);
    return out;
  }

  async append(rec) {
    const all = await this.load(rec.serviceId);
    all.set(rec.id, rec);
    await this.write(rec.serviceId, rec.at, rec);
    return rec;
  }

  /** 後續操作（反饋、記為缺口）：追加事件行，寫在記錄所在月份的檔案裡。 */
  async patch(serviceId, id, patch) {
    const all = await this.load(serviceId);
    const rec = all.get(id);
    if (!rec) return null;
    Object.assign(rec, patch);
    await this.write(serviceId, rec.at, { type: 'event', recordId: id, at: new Date().toISOString(), patch });
    return rec;
  }

  async get(serviceId, id) {
    return (await this.load(serviceId)).get(id) || null;
  }

  /** 篩選：result、feedback（helpful / unhelpful / none）、q（問題關鍵詞）、from、to（日期）、session；按時間倒序分頁。 */
  async list(serviceId, { result, feedback, q, from, to, session, offset = 0, limit = 50 } = {}) {
    const all = [...(await this.load(serviceId)).values()].reverse();
    const results = result ? String(result).split(',') : null;
    const rows = all.filter(r => {
      if (results && !results.includes(r.result)) return false;
      if (feedback === 'helpful' && r.feedback?.helpful !== true) return false;
      if (feedback === 'unhelpful' && r.feedback?.helpful !== false) return false;
      if (feedback === 'none' && r.feedback) return false;
      if (q && !String(r.question || '').toLowerCase().includes(String(q).toLowerCase())) return false;
      if (from && localDate(r.at) < from) return false;
      if (to && localDate(r.at) > to) return false;
      if (session && r.session !== session) return false;
      return true;
    });
    const o = Math.max(0, Number(offset) || 0);
    const l = Math.min(200, Math.max(1, Number(limit) || 50));
    return { rows: rows.slice(o, o + l), total: rows.length, offset: o, limit: l };
  }

  /** 按天彙總（最近 days 天）、答不了最多的問題、用得最多的資料。 */
  async stats(serviceId, { days = 7 } = {}) {
    const all = [...(await this.load(serviceId)).values()];
    const n = Math.min(90, Math.max(1, Number(days) || 7));
    const dates = Array.from({ length: n }, (_, i) => localDate(new Date(Date.now() - (n - 1 - i) * DAY).toISOString()));
    const byDate = new Map(dates.map(d => [d, { date: d, asks: 0, answered: 0, unanswered: 0, blocked: 0, realtime: 0, ambiguous: 0, limited: 0, helpful: 0, unhelpful: 0, tokens: 0 }]));
    const unanswered = new Map();
    const sources = new Map();
    // 這段時間的答案是怎麼組織的：model 用了模型、failed 模型失敗改用規則、template 沒配模型、none 沒有內容可答所以沒調用
    const engine = { model: 0, failed: 0, template: 0, none: 0, lastModel: null, lastModelAt: null, lastError: null, lastErrorAt: null };
    let lastAt = null;
    for (const r of all) {
      if (!lastAt || r.at > lastAt) lastAt = r.at;
      const d = byDate.get(localDate(r.at));
      if (!d) continue;
      d.asks += 1;
      if (r.result === '超限') d.limited += 1;
      else if (r.result === '多義') d.ambiguous += 1;
      else if (ANSWERED_RESULTS.has(r.result) && r.answered !== false) d.answered += 1;
      else d.unanswered += 1;
      if (r.result === '被攔截') d.blocked += 1;
      if (r.realtime) d.realtime += 1;
      if (r.feedback?.helpful === true) d.helpful += 1;
      if (r.feedback?.helpful === false) d.unhelpful += 1;
      d.tokens += Number(r.composer?.usage?.total_tokens) || 0;
      if (r.composer) {
        const c = r.composer;
        engine[c.type === 'openrouter' ? 'model' : c.fallback ? 'failed' : c.type === 'template' ? 'template' : 'none'] += 1;
        if (c.type === 'openrouter' && (!engine.lastModelAt || r.at > engine.lastModelAt)) Object.assign(engine, { lastModelAt: r.at, lastModel: c.model });
        if (c.error && (!engine.lastErrorAt || r.at > engine.lastErrorAt)) Object.assign(engine, { lastErrorAt: r.at, lastError: c.error });
      }
      if (r.result === '答不了' || r.result === '被攔截') {
        const k = normQ(r.question);
        const u = unanswered.get(k) || { question: r.question, count: 0, lastAt: r.at, recordId: r.id };
        u.count += 1;
        if (r.at >= u.lastAt) Object.assign(u, { lastAt: r.at, question: r.question, recordId: r.id });
        unanswered.set(k, u);
      }
      for (const u of r.used || []) {
        const key = u.kind === 'doc' ? u.id : u.subjectId || u.id;
        const s = sources.get(key) || { id: key, kind: u.kind === 'doc' ? 'doc' : 'subject', label: u.label || key, count: 0 };
        s.count += 1;
        sources.set(key, s);
      }
    }
    const series = [...byDate.values()];
    engine.lastAt = [engine.lastModelAt, engine.lastErrorAt].filter(Boolean).sort().pop() || null;
    const sum = k => series.reduce((x, d) => x + d[k], 0);
    const rate = (a, b) => (b ? a / b : null);
    const countable = sum('asks') - sum('limited') - sum('ambiguous');
    const today = series.at(-1);
    return {
      engine,
      days: series,
      totals: { asks: sum('asks'), answered: sum('answered'), unanswered: sum('unanswered'), blocked: sum('blocked'), realtime: sum('realtime'), limited: sum('limited'), ambiguous: sum('ambiguous'), helpful: sum('helpful'), unhelpful: sum('unhelpful'), tokens: sum('tokens'), answerRate: rate(sum('answered'), countable), helpfulRate: rate(sum('helpful'), sum('helpful') + sum('unhelpful')) },
      today: { ...today, answerRate: rate(today.answered, today.asks - today.limited - today.ambiguous), helpfulRate: rate(today.helpful, today.helpful + today.unhelpful) },
      topUnanswered: [...unanswered.values()].sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt)).slice(0, 10),
      topSources: [...sources.values()].sort((a, b) => b.count - a.count).slice(0, 10),
      lastAt
    };
  }

  /** 清理過期記錄：retention 是 { 服務 ID: 天數 }（沒寫的用 90 天）。整個月都過期的檔案刪掉，其餘的重寫。 */
  async cleanup(retention = {}) {
    let dirs = [];
    try { dirs = await fs.readdir(this.dir); } catch { return; }
    for (const serviceId of dirs) {
      const days = Number(retention[serviceId]) || 90;
      const cutoff = new Date(Date.now() - days * DAY).toISOString();
      let names = [];
      try { names = (await fs.readdir(path.join(this.dir, serviceId))).filter(n => n.endsWith('.jsonl')); } catch { continue; }
      for (const name of names) {
        const file = path.join(this.dir, serviceId, name);
        const month = name.slice(0, 7);
        const monthEnd = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString();
        if (monthEnd < cutoff) { await fs.rm(file, { force: true }); continue; }
        if (`${month}-01` >= cutoff.slice(0, 10)) continue;
        const text = await fs.readFile(file, 'utf8').catch(() => '');
        const keepIds = new Set();
        const lines = text.split('\n').filter(Boolean).filter(l => {
          try {
            const r = JSON.parse(l);
            if (r.type === 'event') return keepIds.has(r.recordId);
            if (r.at >= cutoff) { keepIds.add(r.id); return true; }
            return false;
          } catch { return false; }
        });
        await fs.writeFile(file, lines.length ? `${lines.join('\n')}\n` : '');
      }
      this.mem.delete(serviceId);
    }
  }

  /** 試問過的標記（上線前檢查「試問過至少一次」）：{ count, lastAt }，存在服務目錄的 trial.json。 */
  async trialInfo(serviceId) {
    try { return JSON.parse(await fs.readFile(path.join(this.dir, serviceId, 'trial.json'), 'utf8')); } catch { return { count: 0, lastAt: null }; }
  }

  async markTrial(serviceId, n = 1) {
    const info = await this.trialInfo(serviceId);
    const next = { count: info.count + n, lastAt: new Date().toISOString() };
    await fs.mkdir(path.join(this.dir, serviceId), { recursive: true });
    await fs.writeFile(path.join(this.dir, serviceId, 'trial.json'), JSON.stringify(next));
    return next;
  }

  /** 刪除一個服務的全部記錄（刪除從未上線的草稿時）。 */
  async remove(serviceId) {
    this.mem.delete(serviceId);
    await fs.rm(path.join(this.dir, serviceId), { recursive: true, force: true });
  }
}
