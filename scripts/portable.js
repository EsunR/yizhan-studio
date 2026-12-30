import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
const ext = windows ? '.exe' : '';
const target = (windows ? 'windows' : mac ? 'macos' : 'linux') + '-' + process.arch;
const name = 'yizhan-studio-' + target;
const archive = name + (windows ? '.zip' : '.tar.gz');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yizhan-package-'));
const app = path.join(folder, name);
const runtime = path.join(app, 'runtime');
const node = path.join(runtime, 'node' + ext);

async function check() {
  const env = {
    ...process.env,
    PATH: runtime + path.delimiter + process.env.PATH,
    YIZHAN_HOME: path.join(folder, 'test'),
    PORT: '43928',
  };
  const options = { cwd: app, env, stdio: 'inherit' };
  execFileSync(node, ['backend/server/cli.js', '--help'], options);
  execFileSync(node, ['backend/node_modules/@biliup/cli/bin/biliup.js', '--version'], options);
  execFileSync(path.join(app, 'backend/bin/yt-dlp' + ext), ['--version'], options);
  const server = spawn(node, ['backend/server/main.js'], options);
  const exit = once(server, 'exit');
  try {
    const url = 'http://127.0.0.1:' + env.PORT;
    for (let i = 0; i < 80; i++) {
      if (server.exitCode !== null) throw Error('工作台意外退出');
      const response = await fetch(url + '/api/state').catch(() => null);
      if (response) {
        assert.equal(response.status, 401);
        const login = await fetch(url + '/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio': 'local' },
          body: JSON.stringify({ username: 'admin', password: 'admin' }),
        });
        assert.equal(login.status, 200);
        assert.equal((await login.json()).mustChangePassword, true);
        assert.match(await (await fetch(url)).text(), /译站/);
        assert.ok(fs.existsSync(path.join(env.YIZHAN_HOME, 'data/studio/studio.sqlite3')));
        return;
      }
      await delay(250);
    }
    throw Error('工作台启动超时');
  } finally {
    server.kill();
    await exit;
  }
}

try {
  fs.mkdirSync(app);
  // Only copy generated application files, never a local dist/.env or dist/data.
  for (const part of ['backend', 'frontend', 'package.json'])
    fs.cpSync(path.join('dist', part), path.join(app, part), {
      recursive: true,
      verbatimSymlinks: true,
    });
  fs.cpSync('.runtime', runtime, { recursive: true });
  // Keep the guide and its relative image links usable offline.
  for (const file of [
    'README.md',
    'frontend/public/mark.svg',
    'docs/advanced.md',
    'docs/images/yizhan.webp',
    'docs/images/studio.webp',
    'docs/images/voices.webp',
    'docs/images/publish.webp',
  ]) {
    fs.cpSync(file, path.join(app, file));
  }
  for (const [command, entry] of [
    ['start', 'main'],
    ['transcribe', 'cli'],
  ]) {
    const script = windows
      ? [
          '@echo off',
          'setlocal',
          'cd /d "%~dp0"',
          'set "PATH=%CD%\\runtime;%PATH%"',
          '"%CD%\\runtime\\node.exe" "backend\\server\\' + entry + '.js" %*',
          'if errorlevel 1 pause',
          '',
        ].join('\r\n')
      : [
          '#!/bin/sh',
          'cd "$(dirname "$0")" || exit 1',
          'export PATH="$PWD/runtime:$PATH"',
          'exec "$PWD/runtime/node" "backend/server/' + entry + '.js" "$@"',
          '',
        ].join('\n');
    fs.writeFileSync(
      path.join(app, command + (windows ? '.cmd' : mac ? '.command' : '.sh')),
      script,
      { mode: 0o755 },
    );
  }
  await check();
  fs.mkdirSync('artifacts', { recursive: true });
  execFileSync(
    windows ? 'tar.exe' : 'tar',
    [windows ? '-acf' : '-czf', path.resolve('artifacts', archive), '-C', folder, name],
    { stdio: 'inherit' },
  );
} finally {
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
}
