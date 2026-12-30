import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';

test('首次改密、会话注销、用户隔离及独立的 OpenAI 设置', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yizhan-users-'));
  const studio = path.join(home, 'data/studio');
  fs.mkdirSync(studio, { recursive: true });
  const legacy = new DatabaseSync(path.join(studio, 'studio.sqlite3'));
  legacy.exec(fs.readFileSync(new URL('./fixtures/v1.0.0-studio.sql', import.meta.url), 'utf8'));
  const video = 'abcdefghijk';
  const id = 'legacy-task';
  legacy
    .prepare(
      `INSERT INTO tasks(id,video,title,resolution,voice,status,stage,created,updated)
    VALUES(?,?,'admin only',720,'cedar','cancelled','已取消',1,2)`,
    )
    .run(id, video);
  legacy.close();
  const preview = path.join(home, 'data/output', video, 'previews/0');
  fs.mkdirSync(preview, { recursive: true });
  fs.writeFileSync(path.join(preview, 'original.mp4'), 'test');
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = String(listener.address().port);
  await new Promise((resolve) => listener.close(resolve));
  const base = 'http://127.0.0.1:' + port + '/api/';
  const env = {
    ...process.env,
    PORT: port,
    YIZHAN_HOME: home,
    YIZHAN_DEV: '0',
    YIZHAN_CONTAINER: '0',
    YIZHAN_ALLOW_LAN: '0',
    YIZHAN_PUBLIC_ORIGIN: 'https://studio.example.com',
    OPENAI_API_KEY: 'ignore-me',
  };
  fs.writeFileSync(path.join(home, '.env'), 'OPENAI_API_KEY=ignore-me');
  const server = spawn(process.execPath, [path.resolve(import.meta.dirname, '../server/main.js')], {
    env,
    stdio: 'inherit',
  });
  const stopped = once(server, 'exit');
  t.after(async () => {
    server.kill();
    await stopped;
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) throw Error('server exited');
    if (await fetch(base + 'auth/me').catch(() => null)) break;
    await delay(100);
  }
  async function call(
    endpoint,
    cookie = '',
    data,
    expected = 200,
    method = data ? 'POST' : 'GET',
    bearer,
  ) {
    const res = await fetch(base + endpoint, {
      method,
      headers: {
        Cookie: cookie,
        'X-Studio': 'local',
        'Content-Type': 'application/json',
        ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    assert.equal(res.status, expected, endpoint);
    const set = res.headers.get('set-cookie');
    if (set) assert.match(set, /HttpOnly.*SameSite=Strict/);
    return { cookie: set?.split(';')[0], data: await res.json() };
  }
  const login = (username, password, status) =>
    call('auth/login', '', { username, password }, status);
  function proxyLogin(password, origin = env.YIZHAN_PUBLIC_ORIGIN) {
    return new Promise((resolve, reject) => {
      const headers = {
        Host: 'studio.example.com',
        Origin: origin,
        'X-Forwarded-Proto': 'https',
        'X-Studio': 'local',
        'Content-Type': 'application/json',
      };
      const req = request(base + 'auth/login', { method: 'POST', headers }, (res) => {
        res.resume();
        resolve(res);
      });
      req.on('error', reject);
      req.end(JSON.stringify({ username: 'admin', password }));
    });
  }
  const change = (cookie, currentPassword, password) =>
    call('auth/password', cookie, { currentPassword, password });
  const key = (cookie, apiKey) => call('settings/openai', cookie, { apiKey }, 200, 'PUT');
  const workerKey = (id) =>
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import {readApiKey} from './accounts.js';try {process.stdout.write(readApiKey(" +
          id +
          "))} catch {process.stdout.write('missing')}",
      ],
      { cwd: path.resolve(import.meta.dirname, '../server'), env, encoding: 'utf8' },
    );
  await call('state', '', null, 401);
  await call('login', '', {}, 401);
  await call('tasks/' + id + '/poster', '', null, 401);
  await login('admin', 'wrong', 401);
  assert.equal((await proxyLogin('admin')).statusCode, 403);
  const first = await login('admin', 'admin');
  assert.equal(first.data.mustChangePassword, true);
  await call('state', first.cookie, null, 403);
  await call('settings/tokens', first.cookie, { name: 'blocked' }, 403);
  const admin = (await change(first.cookie, 'admin', 'not-default-01')).cookie;
  assert.equal((await proxyLogin('not-default-01', 'https://other.example.com')).statusCode, 403);
  const proxied = await proxyLogin('not-default-01');
  assert.equal(proxied.statusCode, 200);
  assert.match(proxied.headers['set-cookie'][0], /HttpOnly.*Secure.*SameSite=Strict/);
  await call('auth/me', first.cookie, null, 401);
  assert.equal((await call('state', admin)).data.tasks[0].id, id);
  assert.equal(fs.readdirSync(path.join(studio, 'backups')).length, 1);
  assert.equal(workerKey(1), 'missing');
  await call('tasks', admin, { url: 'https://youtu.be/' + video }, 409);
  await call('previews', admin, { url: 'https://youtu.be/' + video, voice: 'ash' }, 409);
  const firstKey = 'sk-test-only-for-first';
  const saved = await key(admin, firstKey);
  assert.equal(saved.data.hasApiKey, true);
  assert.ok(!JSON.stringify(saved).includes(firstKey));
  assert.equal(workerKey(1), firstKey);
  const name = '测试用户';
  const member = (await call('users', admin, { username: name, password: 'starting-pass' }, 201))
    .data.id;
  await call('users', admin, { username: name, password: 'starting-pass' }, 409);
  const initial = (await login(name, 'starting-pass')).cookie;
  const other = (await change(initial, 'starting-pass', 'new-user-pass')).cookie;
  const issue = async (cookie, days = 30) =>
    (await call('settings/tokens', cookie, { name: '工作电脑', days }, 201)).data;
  const reveal = (item) => 'settings/tokens/' + item.id + '/reveal';
  await call('settings/tokens', admin, { name: 'invalid', days: 0 }, 400);
  const own = await issue(admin, 'permanent');
  assert.equal(own.item.expires, null);
  const second = await issue(other);
  assert.ok(second.item.expires > Date.now());
  assert.ok((await call(reveal(own.item), admin, {})).data.token === own.token);
  assert.ok((await call(reveal(second.item), other, {})).data.token === second.token);
  await call(reveal(own.item), other, {}, 404);
  await call(reveal(second.item), admin, {}, 404);
  await call(reveal(own.item), '', {}, 401);
  const bearer = async (
    token,
    endpoint,
    expected = 200,
    data = null,
    method = data ? 'POST' : 'GET',
  ) => (await call(endpoint, '', data, expected, method, token)).data;
  const cli = (...args) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.resolve(import.meta.dirname, '../../cli/bin/yizhan.js'),
          ...args,
          '--config',
          path.join(home, 'client.json'),
        ],
        { input: own.token, encoding: 'utf8' },
      ),
    );
  cli('config', 'set', '--endpoint', '127.0.0.1', '--port', port, '--token-stdin');
  assert.equal(cli('whoami').username, 'admin');
  assert.equal(cli('status', id).task.id, id);
  assert.equal(cli('categories', '--search', '设计')[0].id, 229);
  await bearer(second.token, 'tasks/' + id + '/suggest', 404, {});
  assert.equal((await bearer(second.token, 'state')).tasks.length, 0);
  await bearer(second.token, 'tasks/' + id + '/publish', 404, {});
  await bearer(second.token, 'tasks', 409, { url: 'https://youtu.be/' + video });
  await bearer(own.token, 'tasks', 409, {
    url: 'https://youtu.be/' + video,
    resolution: 720,
    voice: 'cedar',
  });
  await bearer(own.token, 'tasks/' + id + '/publish', 409, {
    post: { title: '测试', tags: '测试', tid: 231 },
  });
  await bearer(own.token, 'users', 403);
  await bearer(own.token, 'settings/tokens', 403, { name: 'blocked' });
  await bearer(own.token, reveal(own.item), 403, {});
  await bearer(own.token, 'settings/openai', 403, null, 'DELETE');
  await bearer(own.token, 'tasks/' + id, 403, null, 'DELETE');
  await bearer(own.token, 'login', 403, {});
  await call('state', admin, null, 401, 'GET', 'invalid');
  const tokens = (await call('settings/tokens', admin)).data;
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].id, own.item.id);
  assert.equal(tokens[0].expires, null);
  assert.equal(tokens[0].canReveal, true);
  assert.ok(!('encrypted_token' in tokens[0]));
  assert.ok(tokens[0].lastUsed);
  assert.ok(!('token' in tokens[0]) && !('digest' in tokens[0]));
  const tokenDb = new DatabaseSync(path.join(studio, 'users.sqlite3'));
  const expiring = await issue(admin);
  tokenDb.prepare('UPDATE cli_tokens SET expires=0 WHERE id=?').run(expiring.item.id);
  const legacyToken = await issue(admin);
  tokenDb.prepare('UPDATE cli_tokens SET encrypted_token=NULL WHERE id=?').run(legacyToken.item.id);
  assert.equal(
    (await call('settings/tokens', admin)).data.find((t) => t.id === legacyToken.item.id).canReveal,
    false,
  );
  await bearer(legacyToken.token, 'state');
  await call(reveal(legacyToken.item), admin, {}, 409);
  const tampered = await issue(admin);
  tokenDb
    .prepare(
      'UPDATE cli_tokens SET encrypted_token=(SELECT encrypted_token FROM cli_tokens WHERE id=?) WHERE id=?',
    )
    .run(own.item.id, tampered.item.id);
  await call(reveal(tampered.item), admin, {}, 409);
  tokenDb.close();
  await bearer(expiring.token, 'state', 401);
  await call(reveal(expiring.item), admin, {}, 404);
  for (const f of fs.readdirSync(studio).filter((x) => x.startsWith('users.sqlite3')))
    assert.ok(!fs.readFileSync(path.join(studio, f)).includes(own.token));
  await call('settings/tokens/' + own.item.id, other, null, 404, 'DELETE');
  await call('settings/tokens/' + own.item.id, admin, null, 200, 'DELETE');
  await call(reveal(own.item), admin, {}, 404);
  await bearer(own.token, 'state', 401);
  const state = (await call('state', other)).data;
  assert.deepEqual(state.tasks, []);
  assert.equal(state.hasApiKey, false);
  await call('users', other, null, 403);
  await call('users', other, { username: 'no', password: 'no-access' }, 403);
  await call('tasks/' + id + '/poster', other, null, 404);
  await call('tasks/' + id + '/publish', other, {}, 404);
  await call('tasks/' + id, other, null, 404, 'DELETE');
  assert.ok(fs.existsSync(preview));
  await call('tasks/' + id, admin, null, 200, 'DELETE');
  assert.deepEqual((await call('state', admin)).data.tasks, []);
  assert.equal(fs.existsSync(preview), false);
  await call('tasks/' + id, admin, null, 404, 'DELETE');
  await call('previews/' + video + '/0/original', other, null, 404);
  assert.equal(workerKey(member), 'missing');
  await key(other, 'sk-test-only-for-member');
  assert.equal(workerKey(member), 'sk-test-only-for-member');
  assert.equal(workerKey(1), firstKey);
  for (const f of fs.readdirSync(studio).filter((x) => x.startsWith('users.sqlite3')))
    assert.ok(!fs.readFileSync(path.join(studio, f)).includes(firstKey));
  await call('users/' + member, admin, { disabled: true }, 200, 'PATCH');
  await call('state', other, null, 401);
  await login(name, 'new-user-pass', 401);
  await call('users/' + member, admin, { disabled: false }, 200, 'PATCH');
  await bearer(second.token, 'state', 401);
  await call('state', other, null, 401);
  await call('settings/openai', admin, null, 200, 'DELETE');
  assert.equal(workerKey(1), 'missing');
  const beforeChange = await issue(admin, 'permanent');
  const updated = (await change(admin, 'not-default-01', 'updated-pass-02')).cookie;
  await bearer(beforeChange.token, 'state', 401);
  await call('auth/logout', updated, {});
  await call('state', updated, null, 401);
  await call('state', admin, null, 401);
});
