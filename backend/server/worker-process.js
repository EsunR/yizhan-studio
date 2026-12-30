import { execFileSync } from 'node:child_process';

export const workerOptions = {
  detached: process.platform !== 'win32',
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
};

// The worker may be waiting on ffmpeg or yt-dlp. Stop the whole process tree.
export function stopWorker(child) {
  if (!child?.pid || child.exitCode != null || child.signalCode != null) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } else {
      process.kill(-child.pid, 'SIGTERM');
    }
  } catch {
    child.kill();
  }
}
