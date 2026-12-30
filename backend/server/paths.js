import path from 'node:path';
import fs from 'node:fs';
export const appDir = path.resolve(import.meta.dirname, '../..');
const devRoot = path.dirname(appDir);
const builtHere =
  path.basename(appDir) === 'dist' && fs.existsSync(path.join(devRoot, 'backend/server/paths.js'));
export const root = path.resolve(process.env.YIZHAN_HOME || (builtHere ? devRoot : appDir));
export const dataDir = path.join(root, 'data');
export const studioDir = path.join(dataDir, 'studio');
export const outputDir = path.join(dataDir, 'output');
export function workspacePaths(id) {
  if (!Number.isSafeInteger(id) || id < 1) throw Error('无效的工作台用户');
  const base = id === 1 ? dataDir : path.join(dataDir, 'users', String(id));
  return { folder: path.join(base, 'studio'), output: path.join(base, 'output') };
}
export const worker = path.join(import.meta.dirname, 'cli.js');
export const downloader = path.resolve(
  import.meta.dirname,
  '../bin',
  process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp',
);
