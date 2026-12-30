import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function version(db) {
  return db.prepare('PRAGMA user_version').get().user_version;
}

function checkIntegrity(db) {
  if (db.prepare('PRAGMA integrity_check(1)').get().integrity_check !== 'ok')
    throw Error('SQLite 完整性检查未通过');
  if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('SQLite 外键检查未通过');
}

// The caller holds BEGIN IMMEDIATE. A separate reader sees the last committed
// snapshot (including WAL frames) and no other writer can change it underneath us.
function snapshot(file, from, to) {
  const dir = path.join(path.dirname(file), 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replaceAll(':', '-');
  const name = path.basename(file, '.sqlite3').replace(/^\./, '');
  const dest = path.join(
    dir,
    name + '-v' + from + '-to-v' + to + '-' + stamp + '-' + randomUUID() + '.sqlite3',
  );
  const tmp = dest + '.tmp';
  fs.closeSync(fs.openSync(tmp, 'wx', 0o600));
  try {
    const reader = new DatabaseSync(file, { readOnly: true });
    try {
      reader.prepare('VACUUM INTO ?').run(tmp);
    } finally {
      reader.close();
    }
    const copy = new DatabaseSync(tmp, { readOnly: true });
    try {
      if (version(copy) !== from) throw Error('备份版本不一致');
      checkIntegrity(copy);
    } finally {
      copy.close();
    }
    const fd = fs.openSync(tmp, 'r+');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, dest);
    return dest;
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

// Steps are synchronous and append-only. Never start or commit a transaction in a step.
export function migrate(db, steps) {
  if (!steps.length || steps.some((step, i) => step.version !== i + 1))
    throw Error('数据库迁移版本必须从 1 开始连续递增');
  const file = db.location();
  const target = steps.length;
  const current = () => {
    const v = version(db);
    if (v < 0 || v > target)
      throw Error((file ?? 'SQLite') + ' 数据库版本 ' + v + ' 不受支持，当前最高版本为 ' + target);
    return v;
  };
  if (current() === target) return;
  let backup;
  let phase = '获取写锁';
  try {
    db.exec('BEGIN IMMEDIATE');
    const from = current(); // Another instance may have completed the upgrade while we waited.
    if (from === target) {
      db.exec('ROLLBACK');
      return;
    }
    if (file && (from || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())) {
      phase = '备份';
      backup = snapshot(file, from, target);
    }
    for (const { version: next, up } of steps.slice(from)) {
      phase = '迁移到版本 ' + next;
      up(db);
      db.exec('PRAGMA user_version = ' + next);
    }
    phase = '校验并提交';
    checkIntegrity(db);
    db.exec('COMMIT');
  } catch (cause) {
    if (db.isTransaction) db.exec('ROLLBACK');
    const location = backup ? '，迁移前备份在 ' + backup : '';
    throw Error(
      (file ?? 'SQLite') + ' ' + phase + '失败，未提交更改' + location + '。' + cause.message,
      { cause },
    );
  }
  if (backup) console.log('数据库已升级到版本 ' + target + '，备份在 ' + backup);
}

export function openDatabase(file, steps, { wal = false, timeout = 5000 } = {}) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=' + timeout + '; PRAGMA foreign_keys=ON');
    migrate(db, steps);
    if (wal) db.exec('PRAGMA journal_mode=WAL');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
