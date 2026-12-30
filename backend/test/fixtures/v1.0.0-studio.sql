-- Actual sqlite_schema from v1.0.0 (5e75954), without application data.
CREATE TABLE tasks(
        id TEXT PRIMARY KEY, video TEXT NOT NULL, title TEXT NOT NULL, resolution INTEGER NOT NULL,
        voice TEXT NOT NULL, status TEXT NOT NULL, stage TEXT NOT NULL, progress INTEGER DEFAULT 0,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, cost REAL, review INTEGER DEFAULT 0,
        duration REAL, width INTEGER, height INTEGER, auto TEXT, imported INTEGER DEFAULT 0,
        error TEXT, originalTitle TEXT, zhTitle TEXT, UNIQUE(video,resolution,voice)
      );
CREATE TABLE posts(
        id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id), status TEXT NOT NULL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, config TEXT NOT NULL, uid TEXT NOT NULL,
        account TEXT NOT NULL, receipt TEXT, error TEXT, automatic INTEGER NOT NULL
      , visibilityCheck TEXT);
CREATE UNIQUE INDEX one_active_post ON posts(task)
        WHERE status IN ('pending','sending','submitted','unknown','verification');
