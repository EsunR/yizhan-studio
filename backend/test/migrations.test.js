import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../server/db.js';
import { Ledger } from '../server/ledger.js';
import { migrate, openDatabase } from '../server/migrations.js';
import { studioMigrations, userMigrations, ledgerMigrations } from '../server/schema.js';

function fixture(t, name = 'studio.sqlite3') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yizhan-migrate-'));
  const file = path.join(dir, name);
  const folder = path.join(dir, 'backups');
  const handles = [];
  function use(db) {
    handles.push(db);
    return db;
  }
  function backups() {
    return fs.existsSync(folder) ? fs.readdirSync(folder).map((f) => path.join(folder, f)) : [];
  }
  t.after(() => {
    for (const db of handles) if (db.isOpen) db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { dir, file, folder, use, backups };
}
const ddl = (kind) =>
  fs.readFileSync(new URL('./fixtures/v1.0.0-' + kind + '.sql', import.meta.url), 'utf8');
const version = (db) => db.prepare('PRAGMA user_version').get().user_version;
const rows = (db) =>
  ['tasks', 'posts'].map((name) => db.prepare('SELECT * FROM ' + name + ' ORDER BY id').all());
const seed = `
  INSERT INTO tasks(id,video,title,resolution,voice,status,stage,created,updated,cost,originalTitle,zhTitle)
  VALUES ('a','abcdefghijk','旧任务',720,'cedar','ready','已完成',1,2,1.25,'Demo','演示');
  INSERT INTO posts(id,task,status,created,updated,config,uid,account,receipt,automatic,visibilityCheck)
  VALUES ('p','a','submitted',1,2,'{"visibility":"private"}','1','旧账号','av123',1,'private');
`;

test('v1.0.0 任务和投稿升级包含尚未写回主库的 WAL 数据，重启不重复备份', (t) => {
  const { file, backups, use } = fixture(t);
  const old = use(new DatabaseSync(file));
  old.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;' + ddl('studio'));
  old.exec('PRAGMA wal_checkpoint(TRUNCATE);' + seed);
  assert.ok(fs.statSync(file + '-wal').size > 0);
  const expected = rows(old);
  assert.equal(version(old), 0);
  const current = use(new Store(file).db);
  assert.equal(version(current), studioMigrations.length);
  const upgraded = rows(current);
  assert.equal(upgraded[0][0].originalMix, '');
  assert.deepEqual(upgraded, [
    [{ __proto__: null, ...expected[0][0], originalMix: '', retryCount: 0, nextRetryAt: null }],
    expected[1],
  ]);
  assert.equal(backups().length, 1);
  const copy = use(new DatabaseSync(backups()[0], { readOnly: true }));
  assert.equal(version(copy), 0);
  assert.deepEqual(rows(copy), expected);
  assert.equal(copy.prepare('pragma integrity_check').get().integrity_check, 'ok');
  assert.equal(
    copy.prepare("SELECT 1 FROM sqlite_schema WHERE name='tasks_created'").get(),
    undefined,
  );
  assert.ok(current.prepare("SELECT 1 FROM sqlite_schema WHERE name='tasks_created'").get());
  assert.deepEqual(rows(use(new Store(file).db)), upgraded);
  assert.equal(backups().length, 1);
});

test('任务库 v2 升到 v3，保留投稿去重约束，删除任务保留投稿及回执', (t) => {
  const { file, backups, use, dir } = fixture(t);
  const old = use(openDatabase(file, studioMigrations.slice(0, 2)));
  old.exec(seed);
  const expected = rows(old);
  old.close();
  const db = use(openDatabase(file, studioMigrations.slice(0, 3)));
  assert.equal(version(db), 3);
  assert.deepEqual(rows(db), expected);
  assert.equal(backups().length, 1);
  const backup = use(new DatabaseSync(backups()[0], { readOnly: true }));
  assert.equal(version(backup), 2);
  assert.deepEqual(rows(backup), expected);
  assert.throws(() => db.exec("UPDATE posts SET task='missing'"), /FOREIGN KEY/);
  assert.throws(
    () =>
      db.exec(`INSERT INTO posts(id,task,status,created,updated,config,uid,account,automatic)
    VALUES('duplicate','a','pending',1,1,'{}','1','test',0)`),
    /UNIQUE/,
  );
  db.exec("DELETE FROM tasks WHERE id='a'");
  const [tasks, [post]] = rows(db);
  assert.deepEqual(tasks, []);
  assert.equal(post.task, null);
  assert.deepEqual({ ...post, task: 'a' }, { ...expected[1][0] });
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const fresh = use(openDatabase(path.join(dir, 'fresh.sqlite3'), studioMigrations));
  assert.deepEqual(
    db.prepare('pragma table_info(posts)').all(),
    fresh.prepare('pragma table_info(posts)').all(),
  );
  assert.equal(backups().length, 1);
});

test('任务库 v3 升级后旧任务关闭混音，新任务保存音量，重启不重复备份', (t) => {
  const { file, use, backups, dir } = fixture(t);
  const old = use(openDatabase(file, studioMigrations.slice(0, 3)));
  old.exec(seed);
  const before = rows(old);
  old.close();
  const store = new Store(file);
  use(store.db);
  assert.equal(version(store.db), studioMigrations.length);
  assert.deepEqual(rows(store.db), [
    [{ __proto__: null, ...before[0][0], originalMix: '', retryCount: 0, nextRetryAt: null }],
    before[1],
  ]);
  assert.equal(backups().length, 1);
  const copy = use(new DatabaseSync(backups()[0], { readOnly: true }));
  assert.equal(version(copy), 3);
  assert.deepEqual(rows(copy), before);
  const task = { video: 'abc12345678', title: '测试', resolution: 720, voice: 'ash' };
  const id = store.add({ ...task, originalMix: '8,80' });
  store.db.close();
  const reopened = new Store(file);
  use(reopened.db);
  assert.equal(reopened.get(id).originalMix, '8,80');
  const fresh = new Store(path.join(dir, 'fresh.sqlite3'));
  use(fresh.db);
  assert.equal(fresh.get(fresh.add(task)).originalMix, '');
  assert.equal(backups().length, 1);
});

test('任务库 v4 升级保留混音与投稿，旧任务和新任务默认没有计划重试', (t) => {
  const { file, use, backups, dir } = fixture(t);
  const old = use(openDatabase(file, studioMigrations.slice(0, -1)));
  old.exec(seed + "UPDATE tasks SET originalMix='8,80'");
  const before = rows(old);
  old.close();
  const fresh = new Store(path.join(dir, 'fresh.sqlite3'));
  use(fresh.db);
  const id = fresh.add({ video: 'abcdefghijk', title: '测试', resolution: 720, voice: 'ash' });
  assert.equal(fresh.get(id).retryCount, 0);
  assert.equal(fresh.get(id).nextRetryAt, null);
  assert.deepEqual(backups(), []);
  const store = new Store(file);
  use(store.db);
  assert.equal(version(store.db), 5);
  assert.deepEqual(rows(store.db), [
    [{ __proto__: null, ...before[0][0], retryCount: 0, nextRetryAt: null }],
    before[1],
  ]);
  store.set('tasks', 'a', { retryCount: 4, nextRetryAt: 123456 });
  store.db.close();
  const reopened = new Store(file);
  use(reopened.db);
  assert.equal(reopened.get('a').retryCount, 4);
  assert.equal(reopened.get('a').nextRetryAt, 123456);
  assert.equal(backups().length, 1);
  const copy = use(new DatabaseSync(backups()[0], { readOnly: true }));
  assert.equal(version(copy), 4);
  assert.deepEqual(rows(copy), before);
});

test('v1.0.0 费用与二进制音频缓存升级后可以直接复用', (t) => {
  const { dir, file, use, backups } = fixture(t, '.api.sqlite3');
  const old = use(new DatabaseSync(file));
  old.exec(
    ddl('ledger') +
      `
    INSERT INTO calls VALUES('r','2026','转写','model','{"seconds":12}',0.25,0,'test');
    INSERT INTO cache VALUES('voice',X'00FF017E'),('text','原字幕');
  `,
  );
  old.close();
  const ledger = new Ledger(dir);
  use(ledger.db);
  assert.equal(version(ledger.db), ledgerMigrations.length);
  assert.equal(ledger.summary('r').usd, 0.25);
  assert.deepEqual(ledger.get('voice'), Buffer.from([0, 255, 1, 126]));
  assert.equal(ledger.get('text'), '原字幕');
  assert.equal(backups().length, 1);
  assert.equal(version(use(new DatabaseSync(backups()[0]))), 0);
});

test('升级用户库不会重建账号、覆盖密钥或清空会话', (t) => {
  const { file, use, backups } = fixture(t, 'users.sqlite3');
  const first = use(new DatabaseSync(file));
  userMigrations[0].up(first);
  first.exec(`
    INSERT INTO users(id,username,salt,hash,admin,must_change,api_key) VALUES(1,'admin',X'1234',X'5678',1,0,X'9ABC');
    INSERT INTO sessions VALUES('test',1,500);
  `);
  const updated = use(openDatabase(file, userMigrations));
  assert.equal(version(updated), userMigrations.length);
  assert.equal(
    updated
      .prepare(
        'SELECT hex(api_key) k FROM users JOIN sessions ON users.id=sessions.user_id WHERE must_change=0',
      )
      .get().k,
    '9ABC',
  );
  assert.equal(backups().length, 1);
});

test('用户库从 v2 升级到 v3，失败后可重试，空库和旧库均支持令牌', (t) => {
  const { file, use, backups, dir } = fixture(t, 'users.sqlite3');
  const steps = userMigrations.slice(0, 3);
  const old = use(openDatabase(file, steps.slice(0, 2)));
  old.exec(`INSERT INTO users(id,username,salt,hash,api_key) VALUES(1,'admin',X'01',X'02',X'03');
    INSERT INTO sessions(token,user_id,expires) VALUES('session',1,123)`);
  const original = old
    .prepare('SELECT * FROM users JOIN sessions ON sessions.user_id=users.id')
    .get();
  old.close();
  const fresh = use(openDatabase(path.join(dir, 'fresh.sqlite3'), steps));
  assert.equal(version(fresh), 3);
  assert.deepEqual(backups(), []);
  assert.throws(
    () =>
      openDatabase(file, [
        ...steps,
        {
          version: 4,
          up(db) {
            db.exec('DELETE FROM sessions');
            throw Error('rollback');
          },
        },
      ]),
    /rollback/,
  );
  const before = use(new DatabaseSync(file));
  assert.equal(version(before), 2);
  assert.equal(
    before.prepare("SELECT 1 FROM sqlite_schema WHERE name='cli_tokens'").get(),
    undefined,
  );
  assert.equal(version(use(new DatabaseSync(backups()[0], { readOnly: true }))), 2);
  const after = use(openDatabase(file, steps));
  assert.equal(version(after), 3);
  assert.deepEqual(
    after.prepare('SELECT * FROM users JOIN sessions ON sessions.user_id=users.id').get(),
    original,
  );
  for (const db of [fresh, after])
    assert.equal(db.prepare('SELECT count(*) n FROM cli_tokens').get().n, 0);
  assert.throws(
    () => after.exec("INSERT INTO cli_tokens VALUES('id',2,'demo','digest',0,1,NULL)"),
    /FOREIGN KEY/,
  );
  use(openDatabase(file, steps));
  assert.equal(backups().length, 2);
});

test('用户库 v3 升级到 v4 保留旧摘要、过期时间和撤销触发器，失败可回滚', (t) => {
  const { file, use, backups, dir } = fixture(t, 'users.sqlite3');
  const steps = userMigrations.slice(0, 4);
  const previous = use(openDatabase(file, steps.slice(0, 3)));
  previous.exec(`
    INSERT INTO users(id,username,salt,hash) VALUES(1,'admin',X'01',X'02');
    INSERT INTO cli_tokens(id,user_id,name,digest,created,expires,last_used)
      VALUES('a',1,'old','aa',1,0,NULL),('b',1,'old2','bb',2,9999999999999,3);
  `);
  const rows = (db) =>
    db
      .prepare(
        'SELECT id,user_id,name,digest,created,expires,last_used FROM cli_tokens ORDER BY id',
      )
      .all();
  const before = rows(previous);
  previous.close();
  assert.throws(
    () =>
      openDatabase(file, [
        ...steps,
        {
          version: 5,
          up(db) {
            db.exec('DELETE FROM cli_tokens');
            throw Error('abort');
          },
        },
      ]),
    /abort/,
  );
  const rollback = use(new DatabaseSync(file));
  assert.equal(version(rollback), 3);
  assert.deepEqual(rows(rollback), before);
  assert.throws(() => rollback.prepare('SELECT permanent FROM cli_tokens'));
  const current = use(openDatabase(file, steps));
  const fresh = use(openDatabase(path.join(dir, 'new.sqlite3'), steps));
  assert.deepEqual(
    current.prepare('PRAGMA table_info(cli_tokens)').all(),
    fresh.prepare('PRAGMA table_info(cli_tokens)').all(),
  );
  assert.equal(version(current), 4);
  assert.deepEqual(rows(current), before);
  assert.equal(
    current
      .prepare('SELECT COUNT(*) n FROM cli_tokens WHERE permanent=0 AND encrypted_token IS NULL')
      .get().n,
    2,
  );
  use(openDatabase(file, steps));
  assert.equal(backups().length, 2);
  for (const backup of backups()) {
    const copy = use(new DatabaseSync(backup, { readOnly: true }));
    assert.equal(version(copy), 3);
    assert.deepEqual(rows(copy), before);
  }
  current.exec('UPDATE users SET disabled=1 WHERE id=1');
  assert.deepEqual(rows(current), []);
});

test('新建空库无备份，仅执行未应用的增量步骤', (t) => {
  const { file, use, backups } = fixture(t);
  const db = use(openDatabase(file, studioMigrations.slice(0, 1)));
  assert.equal(version(db), 1);
  assert.deepEqual(backups(), []);
  db.exec(seed);
  migrate(db, [{ version: 1, up: () => assert.fail('不可重跑步骤 1') }, studioMigrations[1]]);
  assert.equal(version(db), 2);
  assert.equal(version(use(new DatabaseSync(backups()[0]))), 1);
  assert.equal(backups().length, 1);
});

test('后续步骤失败时回滚此前所有 DDL、数据和版本，保留备份并允许重试', (t) => {
  const { file, use, backups } = fixture(t);
  const db = use(new DatabaseSync(file));
  db.exec(ddl('studio') + seed);
  const before = rows(db);
  db.close();
  const invalid = [
    ...studioMigrations,
    {
      version: studioMigrations.length + 1,
      up(conn) {
        conn.exec(
          'DELETE FROM posts; ALTER TABLE tasks ADD COLUMN discarded TEXT; INSERT INTO missing VALUES(0)',
        );
      },
    },
  ];
  assert.throws(() => openDatabase(file, invalid), /迁移到版本.*备份.*missing/);
  const reopened = use(new DatabaseSync(file));
  assert.equal(version(reopened), 0);
  assert.deepEqual(rows(reopened), before);
  assert.equal(
    reopened.prepare("SELECT 1 FROM sqlite_schema WHERE name='tasks_created'").get(),
    undefined,
  );
  assert.equal(backups().length, 1);
  assert.deepEqual(rows(use(new DatabaseSync(backups()[0]))), before);
  migrate(reopened, studioMigrations);
  assert.equal(version(reopened), studioMigrations.length);
  assert.equal(backups().length, 2);
});

test('旧库缺少标题和投稿可见性字段时补齐，无法识别的库保持原样', (t) => {
  const { file, use } = fixture(t);
  const db = use(new DatabaseSync(file));
  db.exec(
    ddl('studio') +
      seed +
      `
    ALTER TABLE tasks DROP COLUMN originalTitle;
    ALTER TABLE tasks DROP COLUMN zhTitle;
    ALTER TABLE posts DROP COLUMN visibilityCheck;
  `,
  );
  assert.throws(() => migrate(db, userMigrations), /no such table: users/);
  assert.equal(version(db), 0);
  migrate(db, studioMigrations);
  const [[task], [post]] = rows(db);
  assert.equal(task.title, '旧任务');
  assert.equal(task.originalTitle, null);
  assert.equal(task.zhTitle, null);
  assert.equal(post.receipt, 'av123');
  assert.equal(post.visibilityCheck, null);
});

test('提交前发现外键异常时回滚全部步骤', (t) => {
  const { file, use } = fixture(t);
  const db = use(new DatabaseSync(file));
  db.exec(ddl('studio') + seed);
  const before = rows(db);
  assert.throws(
    () =>
      migrate(db, [
        ...studioMigrations,
        {
          version: studioMigrations.length + 1,
          up(conn) {
            conn.exec("PRAGMA defer_foreign_keys=ON; UPDATE posts SET task='missing'");
          },
        },
      ]),
    /外键检查未通过/,
  );
  assert.equal(version(db), 0);
  assert.equal(db.isTransaction, false);
  assert.deepEqual(rows(db), before);
});

test('备份目录无法创建时阻止迁移，拒绝更高版本和缺号的迁移序列', (t) => {
  const { file, folder, use } = fixture(t);
  const db = use(new DatabaseSync(file));
  db.exec(ddl('studio') + seed);
  const before = rows(db);
  fs.writeFileSync(folder, 'unavailable');
  assert.throws(() => migrate(db, studioMigrations), /备份失败/);
  assert.equal(db.isTransaction, false);
  assert.equal(version(db), 0);
  assert.deepEqual(rows(db), before);
  assert.throws(() => migrate(db, [studioMigrations[1]]), /连续/);
  db.exec('PRAGMA user_version=999');
  assert.throws(() => new Store(file), /不受支持/);
  assert.equal(version(db), 999);
  assert.deepEqual(rows(db), before);
});
