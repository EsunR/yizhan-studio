import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { ff, raw, cuesFor, stamp } from './audio.js';
import { downloader } from './paths.js';
import { write } from './ledger.js';
export function probe(file) {
  const { streams, format } = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-of',
      'json',
      '-show_entries',
      'stream=codec_type,duration,width,height:format=duration',
      file,
    ]),
  );
  const v = streams.find((s) => s.codec_type === 'video'),
    a = streams.find((s) => s.codec_type === 'audio');
  if (!v || !a) throw Error('视频缺少音轨或画面');
  const duration = Number(v.duration || format.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw Error('无效视频时长');
  return {
    width: v.width,
    height: v.height,
    duration,
    audioDuration: Number(a.duration || duration),
  };
}
const base = [
  '--ignore-config',
  '--no-playlist',
  '--no-cache-dir',
  '--no-js-runtimes',
  '--js-runtimes',
  'node:' + process.execPath,
];
export function downloadArgs(url, res, folder, start) {
  return [
    ...base,
    '--no-overwrites',
    '--newline',
    '--progress-delta',
    '4',
    '--match-filter',
    '!is_live & !is_upcoming',
    '-f',
    'bv+ba[ext=m4a]/bv+ba/b',
    '-S',
    'res:' + res + ',hdr:sdr,vcodec:h264',
    '--merge-output-format',
    'mp4',
    '--remux-video',
    'mp4',
    '-P',
    folder,
    '-o',
    'source.%(ext)s',
    '--print-to-file',
    'after_move:%(title)s',
    'title.txt',
    '--no-simulate',
    ...(start == null
      ? []
      : ['--download-sections', '*' + start + '-' + (start + 31), '--force-keyframes-at-cuts']),
    url,
  ];
}
export function download(url, res, folder, start) {
  const file = path.join(folder, 'source.mp4');
  if (!fs.existsSync(file))
    execFileSync(downloader, downloadArgs(url, res, folder, start), {
      cwd: folder,
      stdio: 'inherit',
    });
  if (!fs.existsSync(file)) throw Error('未下载到完整视频');
  return file;
}
export async function titles(api, url, folder) {
  const source = path.join(folder, 'title.txt'),
    dest = path.join(folder, 'titles.json');
  let originalTitle = fs.existsSync(source)
    ? fs.readFileSync(source, 'utf8').trim().split(/\r?\n/).at(-1)?.trim()
    : '';
  if (!originalTitle) {
    originalTitle = execFileSync(
      downloader,
      [...base, '--skip-download', '--print', 'title', url],
      { encoding: 'utf8' },
    ).trim();
    if (!originalTitle) throw Error('无法获取视频标题');
    fs.writeFileSync(source, originalTitle + '\n');
  }
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(dest));
  } catch {}
  if (saved?.originalTitle !== originalTitle || !saved.zhTitle?.trim()) {
    console.log('正在翻译视频标题');
    const zhTitle = await api.title(originalTitle);
    if (!zhTitle) throw Error('未取得有效中文标题');
    write(dest, { originalTitle, zhTitle });
  }
  console.log('已记录视频标题');
}
export function excerpt(file, dest, start, pcm) {
  if (start >= probe(file).duration - 0.25) throw Error('试听起点超出视频时长');
  const tmp = fs.mkdtempSync(path.join(path.dirname(dest), '.excerpt-'));
  try {
    const args = [
      '-ss',
      start,
      '-i',
      file,
      '-t',
      30,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0',
      '-vf',
      "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      20,
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      tmp + '/clip.mp4',
    ];
    if (pcm) args.push('-t', 30, '-map', '0:a:0', '-vn', ...raw, tmp + '/clip.pcm');
    ff(args);
    if (probe(tmp + '/clip.mp4').duration < 0.25) throw Error('该位置没有足够音视频');
    if (pcm) fs.renameSync(tmp + '/clip.pcm', pcm);
    fs.renameSync(tmp + '/clip.mp4', dest);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
export function captions(info, font) {
  const { width, height } = info;
  const size = Math.max(12, Math.round(Math.min(width / 20, height / 17.8)));
  const canvas = createCanvas(width, size * 2),
    ctx = canvas.getContext('2d');
  if (font && !GlobalFonts.registerFromPath(font, 'UserFont')) throw Error('字体文件加载失败');
  ctx.font =
    '500 ' +
    size +
    'px UserFont,"PingFang SC","Heiti SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = Math.max(1, size / 20);
  function lines(text) {
    const out = [];
    for (let line of text.split('|')) {
      let part = '';
      for (const word of line.match(/[A-Za-z0-9][A-Za-z0-9._-]*|./gu) || []) {
        if (part && ctx.measureText(part + word).width > width * 0.9) {
          out.push(part);
          part = '';
        }
        part += word;
      }
      if (part) out.push(part);
    }
    return out.map((s) => s.replace(/^[ ，。、；：]+|[ ，。、；：]+$/gu, '')).filter(Boolean);
  }
  return {
    cues(c, a, split) {
      if (!split) return cuesFor(c.start, c.end, a, lines(c.zh));
      const mid = c.start + split.at;
      return [
        ...cuesFor(c.start, mid, a.subarray(0, split.left_size), lines(split.left)),
        ...cuesFor(mid, c.end, a.subarray(split.at), lines(split.right)),
      ];
    },
    draw(text, dest) {
      ctx.clearRect(0, 0, width, size * 2);
      if (text) {
        const w = Math.min(width * 0.94, ctx.measureText(text).width + size * 0.7);
        ctx.fillStyle = 'rgba(0,0,0,.62)';
        ctx.beginPath();
        ctx.roundRect((width - w) / 2, size * 0.2, w, size * 1.6, size / 4);
        ctx.fill();
        ctx.strokeStyle = 'black';
        ctx.strokeText(text, width / 2, size, width * 0.9);
        ctx.fillStyle = 'white';
        ctx.fillText(text, width / 2, size, width * 0.9);
      }
      fs.writeFileSync(dest, canvas.toBuffer('image/png'));
    },
  };
}
export function render({ file, tmp, info, draw, cues, out, audio, srt }) {
  if (!cues.length || cues.some(([a, b], i) => a >= b || (i && a < cues[i - 1][1])))
    throw Error('字幕时间轴校验失败');
  const timeline = new Map([[0, '']]);
  const words = cues
    .map(([a, b, line], i) => {
      timeline.set(a, line);
      timeline.set(b, '');
      return [i + 1, stamp(a) + ' --> ' + stamp(b), line, '\n'].join('\n');
    })
    .join('');
  fs.writeFileSync(tmp + '/zh.srt', '\ufeff' + words);
  const ms = Math.round(info.duration * 1000),
    times = [...timeline.keys()].filter((t) => t < ms);
  const concat = ['ffconcat version 1.0'];
  for (const [i, t] of times.entries()) {
    draw(timeline.get(t), tmp + '/' + i + '.png');
    concat.push(
      'file ' + i + '.png',
      'option framerate 1000',
      'duration ' + ((times[i + 1] ?? ms) - t) / 1000,
    );
  }
  fs.writeFileSync(tmp + '/timeline.ffconcat', concat.join('\n') + '\n');
  console.log('正在合成 ' + cues.length + ' 条字幕与 AI 配音…');
  ff([
    '-i',
    file,
    ...raw,
    '-i',
    audio,
    '-safe',
    '0',
    '-f',
    'concat',
    '-i',
    tmp + '/timeline.ffconcat',
    '-filter_complex',
    '[0:v:0][2:v]overlay=0:H-h-' + Math.round(info.height * 0.055) + ':eof_action=repeat[v]',
    '-map',
    '[v]',
    '-map',
    '1:a:0',
    '-t',
    info.duration,
    '-fps_mode',
    'passthrough',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    18,
    '-pix_fmt',
    'yuv420p',
    '-af',
    'volume=4dB,alimiter=limit=0.84:level=false:latency=true',
    '-c:a',
    'aac',
    '-ar',
    48000,
    '-b:a',
    '128k',
    '-metadata:s:a:0',
    'language=zho',
    '-metadata',
    'comment=OpenAI AI 合成普通话旁白，简体中文字幕',
    '-movflags',
    '+faststart',
    tmp + '/result.mp4',
  ]);
  const p = probe(tmp + '/result.mp4');
  if (
    p.width !== info.width ||
    p.height !== info.height ||
    Math.max(Math.abs(p.duration - info.duration), Math.abs(p.audioDuration - info.duration)) > 0.12
  )
    throw Error('成片尺寸或时长校验失败');
  fs.renameSync(tmp + '/zh.srt', srt);
  fs.renameSync(tmp + '/result.mp4', out);
}
