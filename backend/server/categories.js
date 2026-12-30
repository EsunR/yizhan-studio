import path from 'node:path';
import fs from 'node:fs';
import { fallbackCategories } from '../../shared/categories.js';
import { write } from './ledger.js';

function normalize(rows) {
  const seen = new Set();
  if (!Array.isArray(rows) || !rows.length) throw Error('未获取到投稿分区');
  return rows.map(({ id, name, parent_name: parent }) => {
    if (
      !Number.isInteger(id) ||
      id <= 0 ||
      id >= 100000 ||
      seen.has(id) ||
      ![name, parent].every((x) => typeof x === 'string' && x.trim() && x.length <= 80)
    )
      throw Error('投稿分区无效');
    seen.add(id);
    return { id, name: name.trim(), parent: parent.trim() };
  });
}

export class Categories {
  constructor(bili, folder) {
    this.bili = bili;
    this.file = path.join(folder, 'categories.json');
    try {
      const { uid, time, rows } = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Number.isFinite(time) && time <= Date.now())
        this.cache = { uid, expires: time + 86400000, items: normalize(rows) };
    } catch {
      // First use or damaged cache. The bundled list is always available.
    }
  }
  async list() {
    const { uid, status } = this.bili.state || {};
    const cached = this.cache?.uid === uid ? this.cache : undefined;
    if (!uid || status !== 'online') return fallbackCategories;
    if (cached && cached.expires > Date.now()) return cached.items;
    if (this.pending?.uid === uid) return this.pending.promise;
    const promise = this.refresh(uid, cached?.items || fallbackCategories);
    this.pending = { uid, promise };
    try {
      return await promise;
    } finally {
      if (this.pending?.promise === promise) this.pending = null;
    }
  }
  async refresh(uid, fallback) {
    let rows, items;
    try {
      const result = await this.bili.call(
        this.bili.file,
        ['--json', '--no-interactive', '--read-only', 'video', 'categories'],
        10000,
      );
      if (!result.success) throw Error('查询分区失败');
      rows = result.data.items.map(({ id, name, parent_name }) => ({ id, name, parent_name }));
      items = normalize(rows);
    } catch {
      if (this.bili.state.uid === uid)
        this.cache = { uid, expires: Date.now() + 300000, items: fallback };
      return fallback;
    }
    if (this.bili.state.uid !== uid) return fallbackCategories;
    const time = Date.now();
    this.cache = { uid, expires: time + 86400000, items };
    try {
      write(this.file, { uid, time, rows });
    } catch {
      console.warn('分区缓存写入失败，本次使用内存缓存');
    }
    return items;
  }
}
