import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { voices } from '../../shared/voices.js';
import { renderName } from './mix.js';
import { check } from './db.js';
import { root } from './paths.js';

// Only descend into real directories. In particular, never follow a linked resolution
// or preview folder to a location outside this user's workspace.
function directory(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  check(!stat || stat.isDirectory(), '资产路径不是普通目录，请先检查本地文件', 409);
  return !!stat;
}
function entries(dir) {
  return directory(dir) ? fs.readdirSync(dir) : [];
}

// A standalone "npm run transcribe" worker can also be writing to this directory.
function checkWorker(dir) {
  const file = path.join(dir, '.job-lock.sqlite3');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  check(stat.isFile(), '任务锁文件异常', 409);
  const db = new DatabaseSync(file);
  try {
    db.exec('BEGIN IMMEDIATE; ROLLBACK');
  } finally {
    db.close();
  }
}

export function removeAssets(queue, previews, task, siblings, posts, legacy) {
  const { video, resolution, voice, id } = task;
  check(
    /^[\w-]{11}$/.test(video) &&
      /^[\w-]+$/.test(id) &&
      Number.isSafeInteger(resolution) &&
      voices.includes(voice),
    '任务文件路径无效',
    409,
  );
  directory(queue.output);
  directory(queue.folder);
  const base = path.join(queue.output, video);
  const size = resolution + 'p';
  const dir = path.join(base, size);
  const items = entries(base);
  checkWorker(base);
  const trials = path.join(base, 'previews');
  const starts = entries(trials)
    .filter((s) => /^\d+$/.test(s))
    .map((s) => path.join(trials, s));
  for (const start of starts) {
    directory(start);
    checkWorker(start);
  }

  // The local CLI can have other renders here without a corresponding Web task.
  const others = [...siblings];
  for (const folder of items.filter((s) => /^\d+p$/.test(s))) {
    const names = entries(path.join(base, folder));
    for (const name of names) {
      const match = name.match(
        /^(?:普通话AI配音|文稿与校验|中文字幕)-([a-z]+)(-(?:原声|RNNoise)\d+-\d+)?\.(?:mp4|srt|json)$/,
      );
      if (!match || !voices.includes(match[1])) continue;
      const [, v, suffix = ''] = match;
      if (folder === size && v + suffix === renderName(voice, task.originalMix)) continue;
      others.push({ resolution: Number(folder.slice(0, -1)), voice: v });
    }
    if (folder !== size && names.includes('source.mp4'))
      others.push({ resolution: Number(folder.slice(0, -1)) });
  }
  const sameSize = others.some((t) => t.resolution === resolution);
  const sameVoice = others.some((t) => t.voice === voice);
  const files = queue.files(task);
  const targets = new Set([files.poster, files.poster + '.tmp.jpg']);
  const directories = new Set();
  if (posts.length && fs.existsSync(files.dubbed) && queue.bili.uploadManifest) {
    directory(queue.bili.cwd);
    for (const { uid } of posts) targets.add(queue.bili.uploadManifest(files.dubbed, uid));
  }
  // Only these fixed names were ever imported from outside data/output.
  if (
    task.imported &&
    queue.userId === 1 &&
    video === 'rvPxbwVfRdk' &&
    resolution === 720 &&
    voice === 'cedar'
  ) {
    for (const [key, name] of Object.entries(legacy)) {
      const file = path.join(root, name);
      if (files[key] === file) targets.add(file);
    }
  }
  if (!others.length) {
    directories.add(base);
  } else {
    if (!sameSize) directories.add(dir);
    else {
      targets.add(files.dubbed);
      targets.add(files.captions);
      targets.add(files.report);
      // A cancelled worker may leave a temporary render with a partial audio track.
      for (const name of entries(dir)) {
        if (/^\.render-[\w-]+$/.test(name)) directories.add(path.join(dir, name));
      }
    }
    if (!sameVoice) {
      for (const start of starts) directories.add(path.join(start, voice));
      if (voice === 'custom') {
        targets.add(path.join(base, '.custom-voice.json'));
        targets.add(path.join(base, '.custom-voice.pending'));
      }
    }
  }
  for (const file of targets)
    check(
      !fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory(),
      '文件路径异常，删除已中止',
      409,
    );
  for (const file of targets) fs.rmSync(file, { force: true });
  for (const folder of directories) fs.rmSync(folder, { force: true, recursive: true });
  if (!others.length) previews.forget(video);
  else if (!sameVoice) previews.forget(video, voice);
}
