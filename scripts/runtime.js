// Prepare the native release runtime in CI, separate from local dependencies.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const target = process.platform + '-' + process.arch;
const hashes = {
  'darwin-arm64': [
    'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584',
    'bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64',
  ],
  'win32-x64': [
    '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00',
    '3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4',
  ],
  'linux-x64': [
    'e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99',
    '4f231a1960d83e403d08f7971e271707bec278a9ae18e21b8b5b03186668450d',
  ],
};
if (!hashes[target]) throw Error('未配置该平台的便携包 ' + target);
const runtime = path.resolve('.runtime');
const ext = process.platform === 'win32' ? '.exe' : '';
const releases = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/';
fs.mkdirSync(runtime, { recursive: true });
function download(url, name, digest) {
  const file = path.join(runtime, name);
  execFileSync(
    'curl',
    ['-fsSL', '--proto', '=https', '--retry', '3', '--max-time', '180', '-o', file, url],
    { stdio: 'inherit' },
  );
  if (digest) {
    if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== digest)
      throw Error(name + ' SHA-256 校验失败');
    fs.chmodSync(file, 0o755);
    execFileSync(file, ['-version']);
  }
}
for (const [index, name] of ['ffmpeg', 'ffprobe'].entries())
  download(releases + name + '-' + target, name + ext, hashes[target][index]);
for (const suffix of ['LICENSE', 'README'])
  download(releases + target + '.' + suffix, 'FFmpeg.' + suffix);
fs.copyFileSync(process.execPath, path.join(runtime, 'node' + ext));
download(
  'https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE',
  'Node.LICENSE',
);
download('https://raw.githubusercontent.com/yt-dlp/yt-dlp/2026.12.12/LICENSE', 'yt-dlp.LICENSE');
if (process.env.GITHUB_PATH) fs.appendFileSync(process.env.GITHUB_PATH, runtime + '\n');
