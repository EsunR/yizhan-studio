import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

export const RATE = 24000;
export const ff = (args, input) =>
  execFileSync(
    'ffmpeg',
    ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args.map(String)],
    { input, maxBuffer: 2 ** 31 - 1 },
  );
export const raw = ['-ar', RATE, '-ac', 1, '-f', 's16le'];
export function pcm16(b) {
  if (b.byteOffset % 2) b = Buffer.from(b);
  return new Int16Array(b.buffer, b.byteOffset, Math.floor(b.length / 2));
}
export const stamp = (ms) =>
  [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
    .map((x) => String(x).padStart(2, '0'))
    .join(':') +
  ',' +
  String(Math.floor(ms) % 1000).padStart(3, '0');
export const clean = (s) => s.toLowerCase().replace(/[^a-z0-9一-鿿]/g, '');
export function similarity(a, b) {
  a = clean(a);
  b = clean(b);
  if (a === b) return 1;
  const row = new Uint32Array(b.length + 1);
  for (const c of a) {
    let last = 0;
    for (let j = 1; j <= b.length; j++) {
      const old = row[j];
      row[j] = c === b[j - 1] ? last + 1 : Math.max(old, row[j - 1]);
      last = old;
    }
  }
  return (2 * row[b.length]) / (a.length + b.length);
}
export function quantile(arr, p) {
  const t =
    arr instanceof Float32Array ? arr.slice().sort() : Array.from(arr).sort((a, b) => a - b);
  const i = (t.length - 1) * p,
    k = Math.floor(i);
  return t[k] + ((t[k + 1] ?? t[k]) - t[k]) * (i - k);
}
// 10 ms frames in dBFS. Clip and subtitle positions are integer PCM sample offsets.
function energy(x) {
  const levels = new Float32Array(Math.floor(x.length / 240));
  for (let i = 0; i < levels.length; i++) {
    let p = 0;
    for (let j = i * 240; j < (i + 1) * 240; j++) p += x[j] * x[j];
    levels[i] = 10 * Math.log10(p / (240 * 32768 ** 2) + 1e-12);
  }
  return levels;
}
function gaps(e, limit, min) {
  const out = [];
  for (let i = 0; i < e.length;) {
    if (e[i] >= limit) {
      i++;
      continue;
    }
    const start = i;
    while (i < e.length && e[i] < limit) i++;
    if (i - start >= min) out.push([start, i]);
  }
  return out;
}
function quietest(e, lo, hi, penalty = 0) {
  let best = Infinity,
    pos = lo;
  for (let i = lo; i <= hi; i++) {
    let score = Math.abs(i - e.length / 2) * penalty;
    for (let j = i - 4; j <= i + 4; j++) score += e[j] / 9;
    if (score < best) {
      pos = i;
      best = score;
    }
  }
  return pos;
}
export function recoveryCut(pcm) {
  const e = energy(pcm16(pcm)),
    margin = Math.max(200, Math.floor(e.length / 3));
  return e.length < margin * 2 ? null : quietest(e, margin, e.length - margin, 0.04) * 240;
}
export function split(pcm) {
  return splitLevels(energy(pcm16(pcm)));
}

// Scan a bounded PCM window at a time. Keep only one energy value per 10 ms.
export function scanSource(fd, samples) {
  const count = Math.min(samples, Math.floor(fs.fstatSync(fd).size / 2));
  const levels = new Float32Array(Math.floor(count / 240));
  const buffer = Buffer.allocUnsafe(RATE * 2 * 10);
  for (let pos = 0; pos < count; pos += buffer.length / 2) {
    const chunk = buffer.subarray(0, (count - pos) * 2);
    readPcm(fd, pos, chunk);
    levels.set(energy(pcm16(chunk)), pos / 240);
  }
  return splitLevels(levels);
}

export function readPcm(fd, start, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const n = fs.readSync(fd, buffer, offset, buffer.length - offset, start * 2 + offset);
    if (!n) throw Error('原音轨读取不完整');
    offset += n;
  }
  return buffer;
}

function splitLevels(e) {
  const clips = [];
  if (!e.length) return clips;
  const pauses = gaps(e, Math.min(-30, Math.max(-55, quantile(e, 0.8) - 22)), 12);
  function add(start, end) {
    clips.push({
      index: clips.length,
      start: start * 240,
      end: end * 240,
      duration: (end - start) / 100,
      original: '',
      zh: '',
    });
  }
  function block(start, end) {
    if (!e.subarray(start, end).some((v) => v >= -55)) return;
    while (end - start > 1750) {
      const lo = start + 720,
        hi = Math.min(start + 1550, end - 450);
      let best = Infinity,
        cut;
      for (const [l, r] of pauses) {
        if (l > hi) break;
        const mid = Math.floor((l + r) / 2);
        if (mid < lo || mid > hi) continue;
        const score = Math.abs(mid - start - 1150) - Math.min(70, r - l) * 7;
        if (score < best) {
          best = score;
          cut = mid;
        }
      }
      cut ??= quietest(e, lo + 4, hi - 4);
      add(start, cut);
      start = cut;
    }
    add(start, end);
  }
  let start = 0;
  for (const [l, r] of pauses)
    if (r - l >= 120) {
      if (l - start >= 15) block(start, l + 16);
      start = r - 12;
    }
  if (e.length - start >= 15) block(start, e.length);
  return clips;
}
export class EmptyDub extends Error {}
export function audible(pcm) {
  return pcm.length >= 480 && pcm.length % 2 === 0 && energy(pcm16(pcm)).some((db) => db > -54);
}
export function fit(pcm, size, adaptive = false) {
  if (!audible(pcm)) throw new EmptyDub('配音为空或静音');
  let a = pcm16(pcm);
  const db = energy(a),
    gate = Math.max(-54, quantile(db, 0.85) - 28);
  a = a.slice(
    Math.max(0, db.findIndex((x) => x > gate) - 5) * 240,
    (db.findLastIndex((x) => x > gate) + 9) * 240,
  );
  const target = Math.max(Math.round(0.85 * size), size - 4320);
  const pauses = gaps(energy(a), gate, 19);
  const trim = Math.min(
    0.8,
    Math.max(0, a.length - target) /
      Math.max(
        1,
        pauses.reduce((sum, [l, r]) => sum + (r - l - 14) * 240, 0),
      ),
  );
  let at = 0,
    prev = 0;
  for (const [l, r] of pauses) {
    const cut = Math.floor((r - l - 14) * trim) * 240;
    if (!cut) continue;
    const end = ((l + r) * 240 - cut) / 2;
    for (let i = 0; i < 120; i++) {
      a[end - i - 1] *= i / 120;
      a[end + cut + i] *= i / 120;
    }
    a.copyWithin(at, prev, end);
    at += end - prev;
    prev = end + cut;
  }
  a.copyWithin(at, prev);
  a = a.subarray(0, at + a.length - prev);
  const speed = Math.max(adaptive ? 0.94 : 0.92, a.length / target);
  if (Math.abs(speed - 1) > 0.005) {
    const n = Math.max(1, Math.ceil(Math.log2(speed)));
    a = pcm16(
      ff(
        [
          ...raw,
          '-i',
          'pipe:0',
          '-af',
          Array(n)
            .fill('atempo=' + Math.pow(speed, 1 / n))
            .join(','),
          ...raw,
          'pipe:1',
        ],
        a,
      ),
    );
  }
  a = a.subarray(0, size);
  if (a.length < 240) throw new EmptyDub('配音过短');
  const gain = Math.min(5, 10 ** ((-18 - quantile(energy(a), 0.8)) / 20));
  for (let i = 0; i < a.length; i++) {
    const x = (a[i] / 32768) * gain * Math.min(1, i / 120, (a.length - 1 - i) / 240);
    const out =
      Math.abs(x) > 0.7 ? Math.sign(x) * (0.7 + 0.25 * Math.tanh((Math.abs(x) - 0.7) / 0.25)) : x;
    a[i] = Math.round(out * 32767);
  }
  return { samples: a, speed };
}
export function cuesFor(start, end, samples, lines) {
  if (!lines.length) return [];
  const e = energy(samples),
    speech = [];
  let total = 0;
  for (const db of e) speech.push((total += db > -42 ? 1 : 0.14));
  const near = gaps(e, -42, 7).map(([l, r]) => Math.floor((l + r) / 2));
  const weights = lines.map((s) => Math.max(1, clean(s).replace(/[a-zA-Z]{3,}/g, 'aa').length));
  const sum = weights.reduce((a, b) => a + b, 0);
  const min = Math.min(90, Math.floor(e.length / (lines.length + 1)));
  const ticks = [0];
  let w = 0;
  for (let i = 1; i < lines.length; i++) {
    w += weights[i - 1];
    const aim = speech.findIndex((s) => s >= (total * w) / sum);
    const match =
      near
        .filter((n) => Math.abs(n - aim) <= 42)
        .sort((a, b) => Math.abs(a - aim) - Math.abs(b - aim))[0] ?? aim;
    ticks.push(Math.min(Math.max(ticks.at(-1) + min, match), e.length - (lines.length - i) * min));
  }
  ticks.push(Math.min((end - start) / 240, e.length + 28));
  return lines.map((text, i) => [start / 24 + ticks[i] * 10, start / 24 + ticks[i + 1] * 10, text]);
}
// Normalized autocorrelation on 50 ms frames at 8 kHz.
export function pitchRange(buf) {
  const pcm = pcm16(buf),
    values = [],
    frame = new Float64Array(400);
  for (let offset = 0; offset + 1200 <= pcm.length; offset += 480) {
    let mean = 0;
    for (let i = 0, j = offset; i < 400; i++, j += 3)
      mean += frame[i] = (pcm[j] + pcm[j + 1] + pcm[j + 2]) / 3;
    mean /= 400;
    let power = 0;
    for (let i = 0; i < 400; i++) power += (frame[i] -= mean) ** 2;
    if (power / 400 < 100 ** 2) continue;
    const scores = [];
    let left = power,
      right = power;
    for (let k = 1; k < 124; k++) {
      left -= frame[400 - k] ** 2;
      right -= frame[k - 1] ** 2;
      if (k < 20) continue;
      let r = 0;
      for (let i = 0; i < 400 - k; i++) r += frame[i] * frame[i + k];
      scores[k] = r / Math.sqrt(left * right + 1e-10);
    }
    const peaks = [];
    for (let k = 21; k <= 122; k++)
      if (scores[k] > 0.6 && scores[k] > scores[k - 1] && scores[k] > scores[k + 1]) peaks.push(k);
    if (peaks.length) {
      const best = Math.max(...peaks.map((k) => scores[k]));
      values.push(8000 / peaks.find((k) => scores[k] >= best * 0.88));
    }
  }
  return values.length < 20 ? null : [0.1, 0.5, 0.9].map((p) => Math.round(quantile(values, p)));
}
