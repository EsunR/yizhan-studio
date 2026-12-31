import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { videoId } from './db.js';
import { defaultVoice, voices } from '../../shared/voices.js';
import { workspacePaths } from './paths.js';
import { originalMix } from './mix.js';
import { run } from './pipeline.js';

process.umask(0o077);
const help =
  'node backend/server/cli.js [YouTube 链接 | --local 视频] [-r 1080p] [--voice ' +
  voices.join('|') +
  '] [--original-mix 8,80|rnnoise:35,80] [--preview --start 秒] [--jobs 1-8] [--render-again] [-o 输出目录] [--font 中文字体]' +
  `\n默认音色为 ${defaultVoice}（智能定制音色）`;
async function main() {
  const str = { type: 'string' },
    flag = { type: 'boolean' };
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { ...flag, short: 'h' },
      resolution: { ...str, short: 'r', default: '1080' },
      voice: { ...str, default: defaultVoice },
      local: str,
      'original-mix': str,
      preview: flag,
      start: { ...str, default: '0' },
      jobs: { ...str, default: '4' },
      font: str,
      'render-again': flag,
      output: { ...str, short: 'o' },
      'user-id': { ...str, default: '1' },
    },
  });
  if (v.help) return console.log(help);
  const userId = Number(v['user-id']);
  const workspace = workspacePaths(userId);
  const r = v.resolution.toLowerCase().replace(/p$/, '');
  const resolution = { '2k': 1440, '4k': 2160, '8k': 4320 }[r] ?? Number(r);
  const start = Number(v.start),
    jobs = Number(v.jobs);
  if (
    !Number.isInteger(resolution) ||
    resolution < 144 ||
    resolution > 4320 ||
    !voices.includes(v.voice) ||
    !Number.isInteger(jobs) ||
    jobs < 1 ||
    jobs > 8 ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    (start && !v.preview) ||
    positionals.length + Number(!!v.local) > 1
  )
    throw Error(help);
  let vid, local;
  if (v.local) {
    local = path.resolve(v.local);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(local)) hash.update(chunk);
    vid = 'local-' + hash.digest('hex').slice(0, 16);
  } else {
    let url = positionals[0];
    if (!url) {
      const reader = createInterface({ input: process.stdin, output: process.stdout });
      try {
        url = await reader.question('请粘贴 YouTube 链接：');
      } finally {
        reader.close();
      }
    }
    vid = videoId(url.trim().replaceAll('\\', ''));
  }
  await run({
    vid,
    local,
    userId,
    output: path.resolve(v.output ?? workspace.output),
    resolution,
    voice: v.voice,
    originalMix: originalMix(v['original-mix']),
    preview: v.preview,
    start,
    font: v.font,
    jobs,
    renderAgain: v['render-again'],
  });
}
main().catch((e) => {
  console.error(
    '处理失败：' +
      e.message
        .replace(/https?:\/\/\S+|sk-[\w-]+/g, '[已隐藏]')
        .split('\n')[0]
        .slice(0, 220),
  );
  process.exitCode = 1;
});
