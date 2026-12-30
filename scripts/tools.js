import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const versions = {
  'win32-x64': ['yt-dlp.exe', '4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6'],
  darwin: ['yt-dlp_macos', '1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619'],
  'linux-x64': ['yt-dlp_linux', '57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a'],
  'linux-arm64': [
    'yt-dlp_linux_aarch64',
    '13bfe554bc33a4c476a57f95484ddc3003a67d57381002ce2193005b84cbb81a',
  ],
};
const spec = versions[process.platform] ?? versions[process.platform + '-' + process.arch];
if (!spec) throw Error('目前支持 macOS、Windows x64 和 Linux x64/arm64');
const [name, sha] = spec;
const dir = fileURLToPath(new URL('../backend/bin/', import.meta.url));
fs.mkdirSync(dir, { recursive: true });
const out = dir + (process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const valid = (file) =>
  fs.existsSync(file) && createHash('sha256').update(fs.readFileSync(file)).digest('hex') === sha;
if (!valid(out)) {
  const tmp = out + '.' + process.pid;
  try {
    execFileSync(
      'curl',
      [
        '-fLsS',
        '--max-time',
        '180',
        '--retry',
        '2',
        '--proto',
        '=https',
        '-o',
        tmp,
        'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/' + name,
      ],
      { stdio: 'inherit' },
    );
    if (!valid(tmp)) throw Error('yt-dlp 校验失败');
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, out);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
for (const tool of ['ffmpeg', 'ffprobe']) execFileSync(tool, ['-version']);
console.log('yt-dlp 2026.12.12 · SHA-256 校验通过');
