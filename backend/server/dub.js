import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { clean, EmptyDub, fit, pitchRange, recoveryCut, similarity, stamp, RATE } from './audio.js';
import { write, ADAPT, VOICE, LIVE, hash } from './ledger.js';
import { prompts } from './prompts.js';

// Separate renders have separate worker processes. SQLite rolls back this lock on exit.
export async function locked(folder, name, fn, wait = 0) {
  const db = new DatabaseSync(path.join(folder, '.' + name + '.sqlite3'));
  const deadline = Date.now() + wait;
  try {
    for (;;)
      try {
        db.exec('BEGIN IMMEDIATE');
        break;
      } catch (e) {
        if (e.errcode !== 5) throw e;
        if (Date.now() >= deadline) throw Error('此视频已在处理中，请稍后重试');
        await delay(250);
      }
    return await fn();
  } finally {
    db.close();
  }
}
function valid(p) {
  return (
    p.type === 'prompt' &&
    /^voice_[\w-]+$/.test(p.id) &&
    typeof p.prompt === 'string' &&
    p.prompt.trim()
  );
}
function describe(clips, pcm) {
  const parts = [];
  let count = 0,
    chars = 0;
  for (const c of clips) {
    parts.push(pcm.subarray(2 * c.start, 2 * c.end));
    count += c.end - c.start;
    chars += clean(c.zh).length;
    if (count >= 25 * RATE) break;
  }
  const pitch = pitchRange(Buffer.concat(parts)),
    mid = pitch?.[1];
  let prompt =
    mid < 160
      ? 'An adult male baritone with a resonant, grounded chest voice. 成年男性，沉稳男中音。'
      : mid >= 180
        ? 'An adult woman with a clear, warm speaking voice. 成年女性，自然明亮。'
        : 'An adult with a clear, balanced mid-range voice.';
  if (pitch)
    prompt +=
      ' Typical pitch around ' +
      mid +
      ' Hz, moving naturally from ' +
      pitch[0] +
      ' to ' +
      pitch[2] +
      ' Hz.';
  prompt +=
    ' Native Standard Mandarin Chinese. A ' +
    ((chars * RATE) / count >= 4 ? 'brisk' : 'measured') +
    ', conversational pace. An engaging presenter speaking to a colleague. Relaxed vowels, precise consonants, brief natural pauses and subtle emphasis. Keep a consistent timbre.';
  return { type: 'prompt', prompt, pitch_hz: pitch };
}
export async function bindVoice(api, folder, clips, pcm) {
  return locked(
    folder,
    'voice-lock',
    async () => {
      const file = path.join(folder, '.custom-voice.json'),
        pending = path.join(folder, '.custom-voice.pending');
      if (fs.existsSync(file)) {
        const p = JSON.parse(fs.readFileSync(file));
        if (!valid(p)) throw Error('定制音色记录损坏，请恢复原音色文件');
        api.profile = p;
        console.log('智能定制 · 复用已保存音色');
        return;
      }
      if (
        fs.globSync(['previews/*/custom/普通话AI配音-custom.mp4', '*/普通话AI配音-custom.mp4'], {
          cwd: folder,
        }).length
      )
        throw Error('定制音色记录丢失，请恢复 .custom-voice.json');
      console.log('智能定制 · 分析原声音高与语速');
      const description = describe(clips, pcm);
      for (let attempt = 0; attempt < 2; attempt++) {
        console.log(attempt ? '智能定制 · 音高偏差过大，重新选声' : '智能定制 · 创建并试听音色');
        let p;
        if (fs.existsSync(pending)) {
          p = JSON.parse(fs.readFileSync(pending));
          if (!p.id) {
            const { data } = await api.request('audio/voices');
            p.id = data.data.find(
              (x) => x.name === p.name && x.type === 'prompt' && x.prompt === p.prompt,
            )?.id;
          }
        } else {
          p = { ...description, name: 'Yizhan-' + randomBytes(8).toString('hex') };
          write(pending, p);
        }
        if (!p.id) {
          const { data } = await api.request('audio/voices', {
            type: 'prompt',
            name: p.name,
            prompt: p.prompt,
            model: 'auto',
            script_hint: prompts.example,
          });
          p.id = data.id;
        }
        if (!valid(p)) throw Error('无法确认定制音色');
        write(pending, p);
        api.profile = p;
        const probe = clips.find((c) => c.duration >= 3) || clips[0];
        const measured = pitchRange(await api.speak(probe.zh));
        const a = p.pitch_hz?.[1],
          b = measured?.[1];
        if (!((a < 155 && b > 185) || (a > 185 && b < 150))) {
          write(file, { ...p, measured_hz: measured });
          fs.unlinkSync(pending);
          return;
        }
        fs.unlinkSync(pending);
        description.prompt += ' Keep within the stated pitch range throughout the greeting.';
      }
      throw Error('音高偏差过大，请换一段清晰人声试听');
    },
    300000,
  );
}
const numbers = (text) => (text.replaceAll(',', '').match(/\d+(?:\.\d+)?/g) || []).join('|');
export async function narrate(api, c, voice = api.voice) {
  let best;
  for (let i = 0; i < 2; i++) {
    const text = i
      ? c.zh.replace(/(?<!\d)\d{4}(?=年)/g, (y) =>
          [...y].map((d) => '零一二三四五六七八九'[d]).join(''),
        )
      : c.zh;
    const pcm = await api.speak(text, !!i, voice);
    const heard = await api.transcribe(pcm, '配音校验');
    const { samples, speed } = fit(pcm, c.end - c.start);
    const score = similarity(c.zh, heard),
      mismatch = !!numbers(c.zh) && numbers(c.zh) !== numbers(heard);
    const rank = score - 0.18 * Math.max(0, speed - 1.3) - 0.16 * Number(mismatch);
    const review = score < 0.82 || speed > 1.4 || mismatch;
    if (!best || rank > best.rank)
      best = {
        samples,
        rank,
        details: { similarity: +score.toFixed(3), speed: +speed.toFixed(3), heard, review },
      };
    best.details.retries = i;
    if (!review) break;
  }
  if (voice === 'custom') Object.assign(best.details, { model: LIVE, voice });
  return best;
}
async function interpretWindow(api, pcm, refresh = false) {
  const r = await api.interpret(Buffer.concat([pcm, Buffer.alloc(3 * RATE)]), refresh);
  const { samples, speed } = fit(r.pcm, pcm.length / 2, true);
  const heard = await api.transcribe(
    Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength),
    '配音校验',
  );
  const text = r.text.trim() || heard.trim();
  if (!clean(text)) throw new EmptyDub('没有识别到配音');
  return {
    samples,
    speed,
    heard,
    zh: text
      .replaceAll('\n', ' ')
      .replace(/(?<!\d),\s*/g, '，')
      .replace(/(?<=[。！？；])\s*(?=.)/g, '|'),
  };
}
function adaptiveResult(c, { samples, speed, heard, zh }) {
  c.zh = zh;
  const score = similarity(zh, heard);
  const mismatch = numbers(c.original) !== numbers(zh) || numbers(zh) !== numbers(heard);
  const short = samples.length < (c.end - c.start) * 0.76 && c.duration - samples.length / RATE > 2;
  return {
    samples,
    details: {
      similarity: +score.toFixed(3),
      speed: +speed.toFixed(3),
      heard,
      model: ADAPT,
      review: score < 0.82 || speed > 1.2 || short || mismatch || !/[一-鿿]/.test(zh),
    },
  };
}
export async function adaptive(api, c, source) {
  c.original = await api.transcribe(source, '原声转写');
  if (!c.original.trim())
    return { samples: new Int16Array(), details: { review: false, model: ADAPT } };
  const key = hash('recovery-v1:' + ADAPT + ':zh:cedar:', source);
  const route = api.ledger.get(key);
  const log = (s) =>
    console.log(
      '配音恢复 第 ' + (c.index + 1) + ' 段 ' + stamp(c.start / 24).slice(0, 8) + ' · ' + s,
    );
  if (!route)
    for (let i = 0; i <= 2; i++) {
      if (i) log('自适应重试 ' + i + '/2');
      try {
        const result = adaptiveResult(c, await interpretWindow(api, source, i > 0));
        if (i) Object.assign(result.details, { recovery: 'retry', adaptive_retries: i });
        return result;
      } catch (e) {
        if (!(e instanceof EmptyDub)) throw e;
      }
    }
  const at = recoveryCut(source);
  if (at && route !== 'fixed') {
    log('按停顿重新切分');
    try {
      const a = await interpretWindow(api, source.subarray(0, 2 * at));
      const b = await interpretWindow(api, source.subarray(2 * at));
      const samples = new Int16Array(at + b.samples.length);
      samples.set(a.samples);
      samples.set(b.samples, at);
      const result = adaptiveResult(c, {
        samples,
        speed: Math.max(a.speed, b.speed),
        heard: a.heard + ' ' + b.heard,
        zh: a.zh + '|' + b.zh,
      });
      Object.assign(result.details, {
        review: true,
        recovery: 'split',
        adaptive_retries: 2,
        note: '自适应重新切分了本段，请复听衔接处。',
        split: { at, left_size: a.samples.length, left: a.zh, right: b.zh },
      });
      api.ledger.save(key, 'split');
      return result;
    } catch (e) {
      if (!(e instanceof EmptyDub)) throw e;
    }
  }
  log('改用 Cedar 配音');
  await api.translate([c]);
  if (!clean(c.zh)) throw Error('没有可朗读的译文');
  const result = await narrate(api, c, 'cedar');
  Object.assign(result.details, {
    review: true,
    recovery: 'fixed',
    adaptive_retries: 2,
    voice: 'cedar',
    model: VOICE,
    note: '本段已用 Cedar 补配，请复听音色与内容。',
  });
  api.ledger.save(key, 'fixed');
  return result;
}
export async function audit(api, clips) {
  const src = Object.fromEntries(
    clips
      .filter((c) => c.zh)
      .map((c) => [c.index, { source: c.original, translation: c.zh, heard: c.details.heard }]),
  );
  if (!Object.keys(src).length) return;
  const notes = await api.fields(src, prompts.audit, '译文核对', 'translation_audit');
  for (const c of clips)
    if (notes[c.index]?.trim()) {
      c.details.review = true;
      c.details.note = (c.details.note || '') + notes[c.index].trim().slice(0, 160);
    }
}
