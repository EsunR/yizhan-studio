import './tools.js';
import { spawn } from 'node:child_process';
const child = spawn(
  process.execPath,
  ['--watch', '--watch-path=backend/server', '--watch-path=shared', 'backend/server/main.js'],
  { env: { ...process.env, YIZHAN_DEV: '1' }, stdio: 'inherit' },
);
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => child.kill(sig));
child.once('exit', (code) => (process.exitCode = code ?? 0));
