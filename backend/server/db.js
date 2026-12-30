import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { postTitle, titleBody, titleLimit } from '../../shared/titles.js';

export function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
export function videoId(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    check(false, '请填写完整的 YouTube 视频链接');
  }
  const { hostname: h, pathname: p, searchParams: q } = url;
  let id;
  if (['youtu.be', 'www.youtu.be'].includes(h)) id = p.slice(1).split('/')[0];
  if (
    [
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
      'music.youtube.com',
      'www.youtube-nocookie.com',
    ].includes(h)
  ) {
    if (p === '/watch') id = q.get('v')?.replaceAll('\\', '');
    else id = p.match(/^\/(?:shorts|live|embed|v)\/([^/]+)/)?.[1];
  }
  check(
    ['https:', 'http:'].includes(url.protocol) &&
      typeof id === 'string' &&
      /^[a-zA-Z\d_-]{11}$/.test(id),
    '只支持单个 YouTube 视频链接',
  );
  return id;
}
export function postData(input) {
  check(input && (input.title == null || typeof input.title === 'string'), '投稿标题无效');
  const body = titleBody(input.title ?? '');
  check([...body].length <= titleLimit, '投稿标题加上【中配】后不能超过 80 字');
  check(!input.title?.trim() || body, '请填写前缀后的标题内容');
  const tags = String(input.tags ?? '')
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);
  check(
    tags.length >= 1 && tags.length <= 10 && tags.every((x) => x.length <= 20),
    '请填写 1–10 个标签，每个不超过 20 字',
  );
  const description = String(input.description ?? '').trim();
  check(description.length <= 1800, '简介请控制在 1800 字内');
  const tid = Number(input.tid);
  check(Number.isInteger(tid) && tid > 0 && tid < 100000, '分区编号无效');
  check(![body, description, ...tags].some((t) => t.includes('\x00')), '包含无效字符');
  const { visibility = 'private' } = input;
  check(['private', 'public'].includes(visibility), '请选择有效的可见范围');
  // Empty means "use the translation" when the task is ready to enqueue.
  return { title: postTitle(body), tags: tags.join(','), description, tid, visibility };
}

export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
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
    const columns = this.db.prepare('PRAGMA table_info(tasks)').all();
    for (const name of ['originalTitle', 'zhTitle']) {
      if (!columns.some((c) => c.name === name))
        this.db.exec('ALTER TABLE tasks ADD COLUMN ' + name + ' TEXT');
    }
    if (
      !this.db
        .prepare('PRAGMA table_info(posts)')
        .all()
        .some((c) => c.name === 'visibilityCheck')
    ) {
      this.db.exec('ALTER TABLE posts ADD COLUMN visibilityCheck TEXT');
    }
  }
  recover() {
    this.db.exec(`
      UPDATE tasks SET status='failed', stage='已中断', error='服务中断，点击重试可使用缓存继续。' WHERE status='running';
      UPDATE posts SET status='unknown',error='投稿中断，请先到创作中心核实结果。' WHERE status='sending';
    `);
  }
  get(id) {
    return this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
  }
  all() {
    return this.db.prepare('SELECT * FROM tasks ORDER BY created DESC').all();
  }
  posts() {
    return this.db
      .prepare('SELECT * FROM posts ORDER BY created DESC')
      .all()
      .map((p) => ({ ...p, config: JSON.parse(p.config) }));
  }
  add({ video, title, resolution, voice, auto = null, imported = 0, created = Date.now() }) {
    const id = randomUUID();
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO tasks
      (id,video,title,resolution,voice,status,stage,created,updated,auto,imported)
      VALUES(?,?,?,?,?,'queued','等待处理',?,?,?,?)`,
      )
      .run(
        id,
        video,
        title,
        resolution,
        voice,
        created,
        created,
        auto ? JSON.stringify(auto) : null,
        imported,
      );
    check(result.changes, '相同视频、分辨率和音色的任务已存在，请打开原任务。', 409);
    return id;
  }
  set(table, id, fields) {
    // Table names and fields are internal constants, never request properties.
    const patch = { ...fields, updated: Date.now() };
    this.db
      .prepare(
        `UPDATE ${table} SET ${Object.keys(patch)
          .map((k) => k + '=?')
          .join(',')} WHERE id=?`,
      )
      .run(...Object.values(patch), id);
  }
  enqueue(task, config, account, automatic = false) {
    check(task.status === 'ready', '转录尚未完成', 409);
    const title = postTitle(config.title || task.zhTitle || '');
    check(title, '未取得中文译名，请填写投稿标题');
    const now = Date.now();
    const id = randomUUID();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO posts
      (id,task,status,created,updated,config,uid,account,automatic)
      VALUES(?,?,'pending',?,?,?,?,?,?)`,
      )
      .run(
        id,
        task.id,
        now,
        now,
        JSON.stringify({ ...config, title }),
        account.uid,
        account.name,
        +automatic,
      );
    check(res.changes, '该任务已有投稿记录，请勿重复提交。', 409);
    return id;
  }
  complete(id, fields) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const task = this.get(id);
      check(task.status === 'running', '任务状态已改变', 409);
      this.set('tasks', id, { ...fields, status: 'ready', progress: 100, stage: '转录完成' });
      if (task.auto) {
        const { config, account } = JSON.parse(task.auto);
        this.enqueue(this.get(id), config, account, true);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}
