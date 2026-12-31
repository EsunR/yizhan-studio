import path from 'node:path';
import fs from 'node:fs';
import { voices } from '../../shared/voices.js';
import { RATE, raw, ff, stamp, clean, scanSource, readPcm } from './audio.js';
import { usesRNNoise } from '../../shared/mix.js';
import { checkRNNoise } from './rnnoise.js';
import { renderName } from './mix.js';
import { Ledger, write } from './ledger.js';
import { OpenAI } from './openai.js';
import { adaptive, audit, bindVoice, locked, narrate } from './dub.js';
import { probe, download, excerpt, titles, render, captions } from './media.js';

async function parallel(items, jobs, label, fn) {
  let next = 0,
    done = 0,
    failure;
  async function worker() {
    while (!failure && next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
        console.log(label + '  ' + ++done + '/' + items.length);
      } catch (e) {
        failure ??= e;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, worker));
  if (failure) throw failure;
}
const batches = (items, n) =>
  Array.from({ length: Math.ceil(items.length / n) }, (_, i) => items.slice(i * n, i * n + n));
const dubbed = (voice, mix) => '普通话AI配音-' + renderName(voice, mix) + '.mp4';

export async function processVideo(api, file, folder, root, opts, sourceAudio) {
  const { voice, jobs, font, renderAgain } = opts;
  const info = probe(file);
  console.log(
    '实际画面 ' + info.width + '×' + info.height + '，时长 ' + info.duration.toFixed(2) + ' 秒',
  );
  const name = renderName(voice, opts.originalMix);
  const out = path.join(folder, dubbed(voice, opts.originalMix)),
    srt = path.join(folder, '中文字幕-' + name + '.srt'),
    report = path.join(folder, '文稿与校验-' + name + '.json');
  if (!renderAgain && [out, srt, report].every((f) => fs.existsSync(f))) {
    console.log('已有成片，跳过处理。');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(folder, '.render-'));
  const audio = tmp + '/dub.pcm';
  let fd, input;
  try {
    const samples = Math.round(info.duration * RATE);
    const pcm = sourceAudio || tmp + '/source.pcm';
    if (!sourceAudio) ff(['-i', file, '-map', '0:a:0', '-vn', ...raw, pcm]);
    input = fs.openSync(pcm, 'r');
    const source = (c) => readPcm(input, c.start, Buffer.allocUnsafe((c.end - c.start) * 2));
    let clips = scanSource(input, samples);
    console.log('分出 ' + clips.length + ' 个语音片段');
    if (voice !== 'adaptive') {
      await parallel(clips, jobs, '原声转写', async (c) => {
        c.original = await api.transcribe(source(c), '原声转写');
      });
      clips = clips.filter((c) => c.original);
      await parallel(batches(clips, 18), jobs, '中文翻译', (batch) => api.translate(batch));
      clips = clips.filter((c) => clean(c.zh));
    }
    if (!clips.length) throw Error('没有检测到可配音的解说内容');
    if (voice === 'custom') await bindVoice(api, root, clips, source);
    const subs = captions(info, font);
    fd = fs.openSync(audio, 'w');
    fs.ftruncateSync(fd, samples * 2);
    const label =
      voice === 'custom' ? '智能定制配音' : voice === 'adaptive' ? '原声自适应' : '普通话配音';
    await parallel(
      clips,
      voice === 'custom' ? Math.min(jobs, 2) : jobs,
      label + '及回听校验',
      async (c) => {
        try {
          const { samples: a, details } =
            voice === 'adaptive' ? await adaptive(api, c, source(c)) : await narrate(api, c);
          c.details = details;
          c.hasDub = a.length > 0;
          if (a.length) fs.writeSync(fd, a, 0, a.byteLength, c.start * 2);
          c.cues = subs.cues(c, a, details.split);
        } catch (e) {
          throw Error('第 ' + (c.index + 1) + ' 段 ' + stamp(c.start / 24) + ' ' + e.message);
        }
      },
    );
    fs.closeSync(input);
    input = null;
    if (!sourceAudio) fs.unlinkSync(pcm);
    fs.closeSync(fd);
    fd = null;
    if (voice === 'adaptive')
      await parallel(batches(clips, 12), jobs, '译文核对', (group) => audit(api, group));
    const records = clips.map((c) => ({
      start: stamp(c.start / 24),
      end: stamp(c.end / 24),
      original: c.original,
      zh: c.zh,
      ...c.details,
    }));
    write(report, records);
    const count = records.filter((c) => c.review).length;
    if (count) console.log(count + ' 段建议人工复核，详见 ' + report);
    await render({
      file,
      tmp,
      info,
      draw: subs.draw,
      cues: clips.flatMap((c) => c.cues),
      out,
      audio,
      clips: clips.filter((c) => c.hasDub),
      originalMix: opts.originalMix,
      srt,
    });
    console.log('成片  ' + out + '\n字幕  ' + srt);
  } finally {
    if (input != null) fs.closeSync(input);
    if (fd != null) fs.closeSync(fd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
async function preview(api, url, root, folder, work, opts) {
  const { local, start, voice } = opts;
  const dest = path.dirname(work),
    file = dest + '/original.mp4',
    pcm = dest + '/original.pcm';
  const sources = [
    folder,
    ...fs
      .globSync('[0-9]*p', { cwd: root })
      .sort()
      .map((p) => path.join(root, p)),
  ];
  const existing = (name) => sources.map((p) => path.join(p, name)).find((p) => fs.existsSync(p));
  if (!fs.existsSync(file) || !fs.existsSync(pcm)) {
    console.log('正在截取原片');
    const src = local || existing('source.mp4');
    if (src) excerpt(src, file, start, pcm);
    else {
      const tmp = fs.mkdtempSync(dest + '/.download-');
      try {
        excerpt(download(url, 720, tmp, start), file, 0, pcm);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  }
  for (const id of voices) {
    const name = dubbed(id, opts.originalMix),
      source = existing(name),
      target = path.join(dest, id, name);
    if (source && !fs.existsSync(target)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      excerpt(source, target, start);
    }
  }
  if (opts.renderAgain || !fs.existsSync(path.join(work, dubbed(voice, opts.originalMix))))
    await processVideo(api, file, work, root, opts, pcm);
  console.log('试听目录  ' + dest);
}
export async function run(
  opts,
  makeApi = (ledger, voice) => new OpenAI(ledger, voice, undefined, opts.userId),
) {
  if (usesRNNoise(opts.originalMix)) checkRNNoise();
  const { output, vid, local, resolution, voice, start } = opts;
  const root = path.join(output, vid),
    folder = path.join(root, local ? 'original' : resolution + 'p');
  const url = 'https://www.youtube.com/watch?v=' + vid;
  const work = opts.preview ? path.join(root, 'previews', String(start), voice) : root;
  fs.mkdirSync(opts.preview ? work : folder, { recursive: true });
  return locked(opts.preview ? path.dirname(work) : root, 'job-lock', async () => {
    const ledger = new Ledger(work);
    let status = 'interrupted';
    try {
      const api = makeApi(ledger, voice);
      if (opts.preview) await preview(api, url, root, folder, work, opts);
      else {
        const file = local || download(url, resolution, folder);
        if (!local) await titles(api, url, folder);
        await processVideo(api, file, folder, root, opts);
      }
      status = 'completed';
    } finally {
      ledger.report(status);
    }
  });
}
