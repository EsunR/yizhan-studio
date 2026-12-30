import { openDatabase } from './migrations.js';
import { userMigrations } from './schema.js';
import { DatabaseSync } from 'node:sqlite';
import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import { studioDir } from './paths.js';
import { check } from './db.js';

const database = path.join(studioDir, 'users.sqlite3');
const keyFile = path.join(studioDir, '.settings-key');
const lifetime = 7 * 86400 * 1000;
const derive = promisify(scrypt);
const digest = (value) => createHash('sha256').update(value).digest('hex');
const hash = (password, salt) =>
  derive(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 });
const userColumns = 'id, username, admin, must_change, disabled, api_key IS NOT NULL AS configured';
const profile = (row) => ({
  id: row.id,
  username: row.username,
  isAdmin: !!row.admin,
  mustChangePassword: !!row.must_change,
  hasApiKey: !!row.configured,
});

function encryptSecret(context, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', fs.readFileSync(keyFile), iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

function decryptSecret(context, data) {
  const cipher = createDecipheriv('aes-256-gcm', fs.readFileSync(keyFile), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8');
}

const tokenContext = (userId, id) => 'cli-token:' + userId + ':' + id;

// Workers receive only the owner's numeric ID. Never fall back to another account's key.
export function readApiKey(id) {
  const missing = '请先在译站「设置」中保存 OpenAI API Key';
  if (!fs.existsSync(database)) throw Error(missing);
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const data = db
      .prepare('SELECT api_key FROM users WHERE id=? AND disabled=0 AND must_change=0')
      .get(id)?.api_key;
    if (!data) throw Error(missing);
    try {
      return decryptSecret(String(id), data);
    } catch {
      throw Error('无法解密 OpenAI API Key，请恢复完整的数据目录或在设置中重新保存');
    }
  } finally {
    db.close();
  }
}

function validatePassword(password) {
  check(
    typeof password === 'string' && password.trim().length >= 8 && password.length <= 128,
    '密码需为 8–128 个字符',
  );
}

export async function installAccounts(app, port, canDisable) {
  fs.mkdirSync(studioDir, { recursive: true, mode: 0o700 });
  const db = openDatabase(database, userMigrations, { wal: true });
  db.exec('PRAGMA secure_delete=ON');
  if (!db.prepare('SELECT id FROM users LIMIT 1').get()) {
    const salt = randomBytes(16);
    db.prepare('INSERT OR IGNORE INTO users(id,username,admin,salt,hash) VALUES(1,?,1,?,?)').run(
      'admin',
      salt,
      await hash('admin', salt),
    );
  }
  if (!fs.existsSync(keyFile)) {
    if (
      db.prepare('SELECT id FROM users WHERE api_key IS NOT NULL LIMIT 1').get() ||
      db.prepare('SELECT id FROM cli_tokens WHERE encrypted_token IS NOT NULL LIMIT 1').get()
    )
      throw Error('缺少 data/studio/.settings-key，请从备份恢复加密密钥。');
    fs.writeFileSync(keyFile, randomBytes(32), { mode: 0o600, flag: 'wx' });
  }
  const cookie = 'yizhan_' + port;
  const cookieOpts = (res) => ({
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    secure: res.locals.viaProxy,
  });
  const lookup = db.prepare(
    'SELECT ' +
      userColumns +
      ' FROM users WHERE disabled=0 AND id=(SELECT user_id FROM sessions WHERE token=? AND expires>?)',
  );
  const who = (id) => db.prepare('SELECT ' + userColumns + ' FROM users WHERE id=?').get(id);
  function session(res, id) {
    const token = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token), id, Date.now() + lifetime);
    res.cookie(cookie, token, { ...cookieOpts(res), maxAge: lifetime });
    res.json(profile(who(id)));
  }
  // Keep simultaneous memory-intensive password checks bounded.
  let pending = 0;
  async function passwordWork(fn) {
    check(pending < 2, '登录请求较多，请稍后重试', 429);
    pending++;
    try {
      return await fn();
    } finally {
      pending--;
    }
  }
  let attempts = [];
  async function verify(username, password) {
    const now = Date.now();
    attempts = attempts.filter((a) => a.time > now - 60000);
    check(
      attempts.length < 25 && attempts.filter((a) => a.name === username.toLowerCase()).length < 8,
      '尝试次数过多，请一分钟后重试',
      429,
    );
    const attempt = { name: username.toLowerCase(), time: now };
    attempts.push(attempt);
    const user = db
      .prepare('SELECT id, salt, hash, must_change FROM users WHERE username=? AND disabled=0')
      .get(username);
    const result = await passwordWork(() => hash(password, user?.salt ?? randomBytes(16)));
    check(
      user &&
        timingSafeEqual(result, user.hash) &&
        db
          .prepare('SELECT id FROM users WHERE id=? AND hash=? AND disabled=0')
          .get(user.id, user.hash),
      '用户名或密码错误',
      401,
    );
    attempts = attempts.filter((a) => a !== attempt);
    return user;
  }
  // Accept Bearer credentials only on the exact workspace routes used by the CLI.
  // Never fall back to a browser session for a failed or out-of-scope token.
  app.use((req, res, next) => {
    const authorization = req.get('Authorization');
    if (authorization === undefined) return next();
    const match = /^Bearer (yz_[A-Za-z0-9_-]{43})$/i.exec(authorization);
    const now = Date.now();
    const key =
      match &&
      db
        .prepare(
          'SELECT id,user_id,last_used FROM cli_tokens WHERE digest=? AND (permanent=1 OR expires>?)',
        )
        .get(digest(match[1]), now);
    const user = key && who(key.user_id);
    check(user && !user.disabled && !user.must_change, 'CLI 令牌无效、已撤销或已过期', 401);
    const allowed =
      req.method === 'GET'
        ? /^\/api\/(?:auth\/me|state|categories|tasks\/[\w-]+\/(?:original|dubbed|captions|report))$/
        : /^\/api\/tasks(?:\/[\w-]+\/(?:publish|suggest))?$/;
    check(['GET', 'POST'].includes(req.method) && allowed.test(req.path), 'CLI 令牌无此权限', 403);
    if (!key.last_used || now - key.last_used >= 60000)
      db.prepare('UPDATE cli_tokens SET last_used=? WHERE id=?').run(now, key.id);
    req.user = profile(user);
    next();
  });
  app.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body ?? {};
    check(
      typeof username === 'string' &&
        username.length <= 64 &&
        typeof password === 'string' &&
        password.length <= 128,
      '请填写用户名和密码',
    );
    const user = await verify(username.trim(), password);
    check(
      !res.locals.viaProxy || user.id !== 1 || !user.must_change,
      '请先在本机修改管理员初始密码',
      403,
    );
    session(res, user.id);
  });
  app.use(['/api', '/elnino-voice'], (req, res, next) => {
    if (req.user) return next();
    const token = req.headers.cookie
      ?.split(/;\s*/)
      .find((c) => c.startsWith(cookie + '='))
      ?.slice(cookie.length + 1);
    req.sessionId = digest(token || '');
    const row = lookup.get(req.sessionId, Date.now());
    if (!row) return res.status(401).json({ error: '请登录译站' });
    if (req.get('X-Studio-User') && req.get('X-Studio-User') !== String(row.id))
      return res.status(401).json({ error: '当前账号已切换，请重新登录' });
    req.user = profile(row);
    next();
  });
  app.get('/api/auth/me', (req, res) => res.json(req.user));
  app.post('/api/auth/logout', (req, res) => {
    db.prepare('DELETE FROM sessions WHERE token=?').run(req.sessionId);
    res.clearCookie(cookie, cookieOpts(res)).json({ ok: true });
  });
  app.post('/api/auth/password', async (req, res) => {
    const { currentPassword, password } = req.body ?? {};
    validatePassword(password);
    check(typeof currentPassword === 'string' && currentPassword.length <= 128, '请输入当前密码');
    check(currentPassword !== password, '新密码不能和原密码相同');
    const user = await verify(req.user.username, currentPassword);
    const salt = randomBytes(16);
    const next = await passwordWork(() => hash(password, salt));
    check(
      lookup.get(req.sessionId, Date.now()) &&
        db
          .prepare(
            'UPDATE users SET salt=?,hash=?,must_change=0 WHERE id=? AND hash=? AND disabled=0',
          )
          .run(salt, next, user.id, user.hash).changes,
      '登录状态已改变，请重新登录',
      409,
    );
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
    session(res, user.id);
  });
  app.use(['/api', '/elnino-voice'], (req, res, next) => {
    check(!req.user.mustChangePassword, '初次登录请先修改密码', 403);
    next();
  });
  app.get('/api/settings/tokens', (req, res) => {
    res.json(
      db
        .prepare(
          `SELECT id,name,created,CASE WHEN permanent=0 THEN expires END AS expires,
          last_used AS lastUsed,encrypted_token IS NOT NULL AS canReveal
      FROM cli_tokens WHERE user_id=? ORDER BY created DESC`,
        )
        .all(req.user.id)
        .map((row) => ({ ...row, canReveal: !!row.canReveal })),
    );
  });
  app.post('/api/settings/tokens', (req, res) => {
    const { name, days = 90 } = req.body ?? {};
    check(
      typeof name === 'string' && name.trim() && name.length <= 48,
      '请填写 1–48 个字符的令牌名称',
    );
    check([30, 90, 365, 'permanent'].includes(days), '请选择有效期');
    const token = 'yz_' + randomBytes(32).toString('base64url');
    const created = Date.now();
    const item = {
      id: randomUUID(),
      name: name.trim(),
      created,
      expires: days === 'permanent' ? null : created + days * 86400000,
      canReveal: true,
      lastUsed: null,
    };
    db.prepare(
      'INSERT INTO cli_tokens(id,user_id,name,digest,created,expires,permanent,encrypted_token) VALUES(?,?,?,?,?,?,?,?)',
    ).run(
      item.id,
      req.user.id,
      item.name,
      digest(token),
      created,
      item.expires ?? 0,
      Number(item.expires === null),
      encryptSecret(tokenContext(req.user.id, item.id), token),
    );
    res.status(201).json({ item, token });
  });
  app.post('/api/settings/tokens/:id/reveal', (req, res) => {
    const { id } = req.params;
    const row = db
      .prepare(
        `SELECT encrypted_token FROM cli_tokens
      WHERE user_id=? AND id=? AND (permanent=1 OR expires>?)`,
      )
      .get(req.user.id, id, Date.now());
    check(row, '找不到有效令牌', 404);
    check(row.encrypted_token, '旧版令牌无法回看，请创建新令牌', 409);
    let token;
    try {
      token = decryptSecret(tokenContext(req.user.id, id), row.encrypted_token);
    } catch {
      throw Object.assign(Error('无法解密令牌，请检查设置密钥或重新创建令牌'), { status: 409 });
    }
    res.json({ token });
  });
  app.delete('/api/settings/tokens/:id', (req, res) => {
    const result = db
      .prepare('DELETE FROM cli_tokens WHERE user_id=? AND id=?')
      .run(req.user.id, req.params.id);
    check(result.changes, '找不到该令牌', 404);
    res.json({ ok: true });
  });
  app.put('/api/settings/openai', (req, res) => {
    const key = req.body?.apiKey;
    check(
      typeof key === 'string' && /^sk-[\x21-\x7e]{12,1024}$/.test(key.trim()),
      '请输入以 sk- 开头的有效 OpenAI API Key',
    );
    db.prepare('UPDATE users SET api_key=? WHERE id=?').run(
      encryptSecret(String(req.user.id), key.trim()),
      req.user.id,
    );
    res.json(profile(who(req.user.id)));
  });
  app.delete('/api/settings/openai', (req, res) => {
    db.prepare('UPDATE users SET api_key=NULL WHERE id=?').run(req.user.id);
    res.json(profile(who(req.user.id)));
  });
  app.use(['/api/users', '/elnino-voice'], (req, res, next) => {
    check(req.user.isAdmin, '仅管理员可操作', 403);
    next();
  });
  app.get('/api/users', (req, res) =>
    res.json(db.prepare('SELECT id,username,admin,disabled FROM users ORDER BY id').all()),
  );
  app.post('/api/users', async (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    check(/^[\p{L}\p{N}_.-]{2,32}$/u.test(username), '用户名需为 2–32 个字母、汉字、数字或 _ . -');
    validatePassword(req.body.password);
    const salt = randomBytes(16);
    const value = await passwordWork(() => hash(req.body.password, salt));
    check(lookup.get(req.sessionId, Date.now())?.admin, '登录已失效', 401);
    const created = db
      .prepare('INSERT OR IGNORE INTO users(username,salt,hash) VALUES(?,?,?)')
      .run(username, salt, value);
    check(created.changes, '用户名已存在', 409);
    res.status(201).json({ id: created.lastInsertRowid });
  });
  app.patch('/api/users/:userId', (req, res) => {
    const id = Number(req.params.userId);
    check(Number.isSafeInteger(id) && typeof req.body?.disabled === 'boolean', '无效的用户设置');
    const user = who(id);
    check(user, '用户不存在', 404);
    check(!user.admin, '不能停用管理员', 403);
    if (req.body.disabled) check(canDisable(id), '该用户有进行中的任务或投稿，请稍后重试', 409);
    db.prepare('UPDATE users SET disabled=? WHERE id=?').run(+req.body.disabled, id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    res.json({ ok: true });
  });
  return db.prepare('SELECT id FROM users WHERE disabled=0').all();
}
