import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const ASR = 'gpt-transcribe',
  TEXT = 'gpt-6-luna',
  VOICE = 'gpt-realtime-2.1-mini',
  LIVE = 'gpt-live-1.2',
  ADAPT = 'gpt-realtime-translate';
export const rates = {
  [ASR]: { minute: 0.0045 },
  [ADAPT]: { minute: 0.034 },
  [LIVE]: { minute: 0.05 },
  [TEXT]: { input: 0.1, cached_input: 0.01, output: 0.5 },
  [VOICE]: {
    input: 0.6,
    cached_input: 0.06,
    output: 2.4,
    audio_input: 10,
    cached_audio: 0.3,
    audio_output: 20,
  },
};
export function write(file, value) {
  const temp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}
export function hash(...chunks) {
  const h = createHash('sha256');
  for (const chunk of chunks) h.update(chunk);
  return h.digest('hex');
}
// Existing .api.sqlite3 keys use sorted JSON with spaces after separators.
export function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(', ') + ']';
  if (v && typeof v === 'object')
    return (
      '{' +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ': ' + canonical(v[k]))
        .join(', ') +
      '}'
    );
  return JSON.stringify(v);
}
export function cost(model, usage, seconds = 0) {
  const p = rates[model];
  if (p.minute)
    return { usd: ((usage.seconds ?? seconds) * p.minute) / 60, estimated: usage.seconds == null };
  const { input_tokens: i, output_tokens: o } = usage;
  if (i == null || o == null) return { usd: null, estimated: true };
  const d = usage.input_token_details ?? usage.input_tokens_details ?? {};
  const out = usage.output_token_details ?? usage.output_tokens_details ?? {};
  const cached = d.cached_tokens || 0,
    audio = d.audio_tokens || 0,
    cacheAudio = d.cached_tokens_details?.audio_tokens || 0;
  const estimated = model === VOICE && out.audio_tokens == null;
  const spoken = out.audio_tokens ?? (estimated ? o : 0);
  const usd =
    ((i - audio - cached + cacheAudio) * p.input +
      (cached - cacheAudio) * p.cached_input +
      (audio - cacheAudio) * (p.audio_input || 0) +
      cacheAudio * (p.cached_audio || 0) +
      (o - spoken) * p.output +
      spoken * (p.audio_output || 0)) /
    1e6;
  return { usd, estimated };
}
function merge(dst, src) {
  for (const [k, v] of Object.entries(src)) {
    if (typeof v === 'number') dst[k] = (dst[k] || 0) + v;
    else if (v && typeof v === 'object' && !Object.hasOwn(Object.prototype, k))
      merge((dst[k] ??= {}), v);
  }
}
export class Ledger {
  constructor(folder) {
    this.folder = folder;
    this.run = randomUUID();
    this.hits = 0;
    this.db = new DatabaseSync(path.join(folder, '.api.sqlite3'));
    this.db.exec(
      'PRAGMA busy_timeout=10000; CREATE TABLE IF NOT EXISTS calls(run,stamp,stage,model,usage,usd REAL,estimated INTEGER,request_id); CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY,data BLOB)',
    );
  }
  get(k) {
    const row = this.db.prepare('SELECT data FROM cache WHERE k=?').get(k);
    if (!row) return;
    this.hits++;
    return typeof row.data === 'string' ? row.data : Buffer.from(row.data);
  }
  save(k, data) {
    this.db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?)').run(k, data);
  }
  record(stage, model, usage = {}, id, seconds, key, data) {
    const { usd, estimated } = cost(model, usage, seconds);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare('INSERT INTO calls VALUES(?,?,?,?,?,?,?,?)')
        .run(
          this.run,
          new Date().toISOString(),
          stage,
          model,
          JSON.stringify(usage),
          usd,
          Number(estimated),
          id ?? null,
        );
      if (key && data != null) this.save(key, data);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  summary(run = null) {
    const map = new Map();
    for (const row of this.db
      .prepare(
        'SELECT stage,model,usage,usd,estimated FROM calls WHERE ? IS NULL OR run=? ORDER BY rowid',
      )
      .iterate(run, run)) {
      const { stage, model } = row,
        k = stage + ':' + model;
      if (!map.has(k))
        map.set(k, { stage, model, calls: 0, usd: 0, approximate: 0, unpriced: 0, usage: {} });
      const item = map.get(k);
      item.calls++;
      item.usd = +(item.usd + (row.usd || 0)).toFixed(10);
      item.approximate += row.estimated;
      item.unpriced += Number(row.usd == null);
      merge(item.usage, JSON.parse(row.usage));
    }
    const items = [...map.values()];
    return {
      items,
      usd: +items.reduce((n, i) => n + i.usd, 0).toFixed(8),
      unpriced: items.reduce((n, i) => n + i.unpriced, 0),
    };
  }
  report(status) {
    const current = this.summary(this.run),
      cumulative = this.summary();
    write(path.join(this.folder, 'costs.json'), {
      currency: 'USD',
      status,
      run: this.run,
      rates,
      cache_hits: this.hits,
      current,
      cumulative,
      note: '按 API 回报用量估算，未含税费、优惠及未计价请求。',
    });
    this.db.close();
    for (const i of current.items) console.log(i.stage, i.calls + ' 次  $' + i.usd.toFixed(6));
    console.log(
      'API 费用估算（美元） 本次 $' +
        current.usd.toFixed(6) +
        '  累计 $' +
        cumulative.usd.toFixed(6) +
        '  缓存命中 ' +
        this.hits,
    );
    if (cumulative.unpriced) console.warn('未计价请求数', cumulative.unpriced);
  }
}
