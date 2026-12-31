// Unversioned v1.0.0 databases and empty installations both enter at version 0.
// Keep published steps immutable. Append the next version to the appropriate list.
function checkLegacy(db, required) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").get()) return;
  // Resolve required columns without reading rows or changing an unrecognized database.
  for (const [table, columns] of Object.entries(required)) {
    db.prepare('SELECT ' + columns + ' FROM ' + table + ' LIMIT 0');
  }
}

function addText(db, table, column) {
  if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column))
    db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' TEXT');
}

export const studioMigrations = [
  {
    version: 1,
    up(db) {
      checkLegacy(db, {
        tasks:
          'id,video,title,resolution,voice,status,stage,progress,created,updated,cost,review,duration,width,height,auto,imported,error',
        posts: 'id,task,status,created,updated,config,uid,account,receipt,error,automatic',
      });
      db.exec(`
      CREATE TABLE IF NOT EXISTS tasks(
        id TEXT PRIMARY KEY, video TEXT NOT NULL, title TEXT NOT NULL, resolution INTEGER NOT NULL,
        voice TEXT NOT NULL, status TEXT NOT NULL, stage TEXT NOT NULL, progress INTEGER DEFAULT 0,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, cost REAL, review INTEGER DEFAULT 0,
        duration REAL, width INTEGER, height INTEGER, auto TEXT, imported INTEGER DEFAULT 0,
        error TEXT, UNIQUE(video,resolution,voice)
      );
      CREATE TABLE IF NOT EXISTS posts(
        id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id), status TEXT NOT NULL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, config TEXT NOT NULL, uid TEXT NOT NULL,
        account TEXT NOT NULL, receipt TEXT, error TEXT, automatic INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_post ON posts(task)
        WHERE status IN ('pending','sending','submitted','unknown','verification');
      DROP INDEX IF EXISTS one_submission;
    `);
      addText(db, 'tasks', 'originalTitle');
      addText(db, 'tasks', 'zhTitle');
      addText(db, 'posts', 'visibilityCheck');
    },
  },
  {
    version: 2,
    up(db) {
      db.exec(`
        CREATE INDEX tasks_created ON tasks(created DESC);
        CREATE INDEX posts_created ON posts(created DESC);
      `);
    },
  },
  {
    version: 3,
    up(db) {
      // A submission outlives its local media. Recreating a task must not relink old posts.
      db.exec(`
        CREATE TABLE posts_v3(
          id TEXT PRIMARY KEY, task TEXT REFERENCES tasks(id) ON DELETE SET NULL, status TEXT NOT NULL,
          created INTEGER NOT NULL, updated INTEGER NOT NULL, config TEXT NOT NULL, uid TEXT NOT NULL,
          account TEXT NOT NULL, receipt TEXT, error TEXT, automatic INTEGER NOT NULL,
          visibilityCheck TEXT
        );
        INSERT INTO posts_v3(id,task,status,created,updated,config,uid,account,receipt,error,automatic,visibilityCheck)
          SELECT id,task,status,created,updated,config,uid,account,receipt,error,automatic,visibilityCheck FROM posts;
        DROP TABLE posts;
        ALTER TABLE posts_v3 RENAME TO posts;
        CREATE INDEX posts_created ON posts(created DESC);
        CREATE UNIQUE INDEX one_active_post ON posts(task)
          WHERE status IN ('pending','sending','submitted','unknown','verification');
      `);
    },
  },
  {
    version: 4,
    up(db) {
      db.exec("ALTER TABLE tasks ADD COLUMN originalMix TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    version: 5,
    up(db) {
      db.exec(`
        ALTER TABLE tasks ADD COLUMN retryCount INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE tasks ADD COLUMN nextRetryAt INTEGER;
      `);
    },
  },
];

export const userMigrations = [
  {
    version: 1,
    up(db) {
      checkLegacy(db, {
        users: 'id,username,admin,salt,hash,must_change,disabled,api_key',
        sessions: 'token,user_id,expires',
      });
      db.exec(`
        CREATE TABLE IF NOT EXISTS users(
          id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE,
          admin INTEGER NOT NULL DEFAULT 0, salt BLOB NOT NULL, hash BLOB NOT NULL,
          must_change INTEGER NOT NULL DEFAULT 1, disabled INTEGER NOT NULL DEFAULT 0, api_key BLOB
        );
        CREATE TABLE IF NOT EXISTS sessions(
          token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 2,
    up(db) {
      db.exec(`
        CREATE INDEX sessions_user ON sessions(user_id);
        CREATE INDEX sessions_expires ON sessions(expires);
      `);
    },
  },
  {
    version: 3,
    up(db) {
      db.exec(`
        CREATE TABLE cli_tokens(
          id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL, digest TEXT NOT NULL UNIQUE,
          created INTEGER NOT NULL, expires INTEGER NOT NULL, last_used INTEGER
        );
        CREATE INDEX cli_tokens_owner ON cli_tokens(user_id, created DESC);
        CREATE TRIGGER revoke_cli_tokens AFTER UPDATE OF hash, disabled ON users
        WHEN NEW.disabled=1 OR OLD.hash IS NOT NEW.hash
        BEGIN
          DELETE FROM cli_tokens WHERE user_id=OLD.id;
        END;
      `);
    },
  },
  {
    version: 4,
    up(db) {
      // v3 stores only digests. Never reinterpret old expiration timestamps as permanent.
      db.exec(`
        ALTER TABLE cli_tokens ADD COLUMN permanent INTEGER NOT NULL DEFAULT 0 CHECK(permanent IN (0,1));
        ALTER TABLE cli_tokens ADD COLUMN encrypted_token BLOB;
      `);
    },
  },
];

export const ledgerMigrations = [
  {
    version: 1,
    up(db) {
      checkLegacy(db, {
        calls: 'run,stamp,stage,model,usage,usd,estimated,request_id',
        cache: 'k,data',
      });
      db.exec(`
        CREATE TABLE IF NOT EXISTS calls(
          run, stamp, stage, model, usage, usd REAL, estimated INTEGER, request_id
        );
        CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY,data BLOB);
      `);
    },
  },
  {
    version: 2,
    up(db) {
      db.exec('CREATE INDEX calls_run ON calls(run)');
    },
  },
];
