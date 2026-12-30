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
export const worker = path.join(import.meta.dirname, 'cli.js');
export const downloader = path.resolve(
  import.meta.dirname,
  '../bin',
  process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp',
);
