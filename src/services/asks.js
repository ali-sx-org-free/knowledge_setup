// 取值進行中的問答記錄（docs/design/fetch-actions.md §7.5）：/ask 沒有在 wait 內等到 RPA 取值時保存，
// 智能體和後台按 askId 輪詢（GET /api/v1/asks/{askId}）。存 DATA_DIR/asks/<倉庫>/ASK-….json，24 小時後刪除；不進 Git。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { RuleError } from '../store/validity.js';
import { tr } from '../i18n/index.js';

const HOUR = 3600 * 1000;

export function newAskId(ms = Date.now()) {
  const d = new Date(ms);
  const day = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `ASK-${day}-${crypto.randomBytes(3).toString('hex')}`;
}

export class AskRecords {
  constructor({ dir, keepHours = 24, logger = console, now = () => Date.now() }) {
    Object.assign(this, { dir, keepHours, logger, now });
    this.records = new Map();
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true });
    for (const f of (await fs.readdir(this.dir)).filter(x => /^ASK-[\w-]+\.json$/.test(x))) {
      try {
        const r = JSON.parse(await fs.readFile(path.join(this.dir, f), 'utf8'));
        if (r?.id) this.records.set(r.id, r);
      } catch (err) {
        this.logger.warn?.(`[knowledge] 問答記錄 ${f} 無法讀取：${err.message}`);
      }
    }
    await this.prune();
    return this;
  }

  async prune() {
    const cutoff = this.now() - this.keepHours * HOUR;
    for (const r of [...this.records.values()]) {
      if (Date.parse(r.createdAt) >= cutoff) continue;
      this.records.delete(r.id);
      await fs.rm(path.join(this.dir, `${r.id}.json`), { force: true }).catch(() => {});
    }
  }

  async save(record) {
    record.updatedAt = new Date(this.now()).toISOString();
    this.records.set(record.id, record);
    const file = path.join(this.dir, `${record.id}.json`);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(record, null, 2));
      await fs.rename(tmp, file);
    } catch (err) {
      this.logger.warn?.(`[knowledge] 問答記錄 ${record.id} 寫入失敗：${err.message}`);
    }
    if (this.records.size % 50 === 0) this.prune().catch(() => {});
    return record;
  }

  /** 只有提問的金鑰（身份）和管理員能讀。 */
  get(id, principal) {
    const r = this.records.get(id);
    if (!r || Date.parse(r.createdAt) < this.now() - this.keepHours * HOUR) throw new RuleError(tr('找不到問答 {id}（記錄保留 {n} 小時）', { id, n: this.keepHours }), 404, 'not_found');
    if (!principal?.isAdmin && r.principalId !== principal?.id) throw new RuleError(tr('找不到問答 {id}（記錄保留 {n} 小時）', { id, n: this.keepHours }), 404, 'not_found');
    return r;
  }
}
