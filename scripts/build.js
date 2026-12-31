import './tools.js';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const stage = fs.mkdtempSync(path.resolve('.build-'));
try {
  execFileSync(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'build', '--outDir', path.join(stage, 'frontend')],
    { cwd: 'frontend', stdio: 'inherit' },
  );
  await build({
    entryPoints: ['backend/server/main.js', 'backend/server/cli.js'],
    outdir: stage + '/backend/server',
    format: 'esm',
    platform: 'node',
    target: 'node24',
    bundle: true,
    packages: 'external',
    splitting: true,
    chunkNames: 'lib-[hash]',
    logLevel: 'info',
  });
  for (const name of ['package.json', 'node_modules', 'bin', 'models'])
    fs.cpSync('backend/' + name, stage + '/backend/' + name, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (p) =>
        !p.endsWith('.py') &&
        !p.endsWith('.pyc') &&
        path.basename(p) !== 'node_gyp_bins' &&
        (path.basename(path.dirname(p)) !== 'prebuilds' ||
          path.basename(p) === process.platform + '-' + process.arch),
    });
  fs.writeFileSync(
    stage + '/package.json',
    JSON.stringify(
      {
        name: 'yizhan',
        private: true,
        type: 'module',
        scripts: { start: 'node backend/server/main.js', transcribe: 'node backend/server/cli.js' },
      },
      null,
      2,
    ),
  );
  fs.mkdirSync('dist', { recursive: true });
  for (const file of ['frontend', 'backend', 'package.json']) {
    const target = 'dist/' + file;
    if (fs.existsSync(target)) fs.renameSync(target, stage + '/prior-' + file);
    fs.renameSync(stage + '/' + file, target);
  }
  console.log('应用已生成到 dist，可运行 npm start');
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
