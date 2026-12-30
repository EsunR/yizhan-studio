import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

async function harness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yizhan-cli-'));
  const token = 'yz_' + randomBytes(32).toString('base64url');
  const config = path.join(dir, 'config.json');
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const data of req) body += data;
    calls.push({ path: req.url, method: req.method, body: body && JSON.parse(body) });
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer ' + token || req.headers['x-studio'] !== 'local') {
      res.statusCode = 401;
      return res.end('{}');
    }
    if (req.url === '/api/auth/me') return res.end('{"id":1,"username":"demo"}');
    if (req.url === '/api/categories')
      return res.end(
        '[{"id":229,"parent":"知识","name":"设计·创意"},{"id":232,"parent":"科技","name":"科工机械"}]',
      );
    if (req.url === '/api/tasks/t/suggest') return res.end('{"tid":229,"tags":"设计,排版"}');
    if (req.url === '/api/state')
      return res.end(
        JSON.stringify({
          account: { uid: '101', status: 'online' },
          tasks: [{ id: 't', status: 'ready', cost: 0.1 }],
          posts: [{ id: 'p', task: 't', automatic: 1, status: 'submitted', receipt: 'av123' }],
        }),
      );
    if (req.url === '/api/tasks') return res.end('{"id":"t"}');
    if (req.url === '/api/tasks/t/publish') return res.end('{"id":"p"}');
    if (req.url === '/api/tasks/t/captions?download=1') return res.end('中文字幕');
    res.statusCode = 404;
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const flags = ['--endpoint', 'http://127.0.0.1', '--port', String(server.address().port)];
  function run(args, fail = false) {
    return new Promise((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [path.resolve(import.meta.dirname, '../bin/yizhan.js'), ...args],
        {
          cwd: dir,
          env: { ...process.env, HOME: dir, USERPROFILE: dir },
        },
        (error, out, err) => {
          if (out.includes(token) || err.includes(token)) return reject(Error('输出包含令牌'));
          if (Boolean(error) !== fail) return reject(Error(err || '请求意外成功'));
          try {
            resolve(fail ? err : JSON.parse(out));
          } catch (e) {
            reject(e);
          }
        },
      );
      child.stdin.end(args.includes('--token-stdin') ? token + '\n' : '');
    });
  }
  return { dir, config, token, flags, run, calls };
}

test('参数、配置文件、凭据绑定及安全下载', async (t) => {
  const { dir, config, token, flags, run } = await harness(t);
  assert.equal((await run(['whoami', ...flags, '--token', token])).username, 'demo');
  const file = ['--config', config];
  await run(['config', 'set', ...flags, '--token-stdin', ...file]);
  if (process.platform !== 'win32') assert.equal(fs.statSync(config).mode & 0o777, 0o600);
  assert.equal((await run(['config', 'show', ...file])).token, '已配置');
  assert.equal((await run(['tasks', ...file]))[0].id, 't');
  assert.match(
    await run(['tasks', ...file, '--endpoint', 'https://other.invalid'], true),
    /端点或端口/,
  );
  assert.match(await run(['tasks', ...file, '--port', '1'], true), /端点或端口/);
  assert.match(
    await run(['tasks', '--endpoint', 'http://remote.invalid', '--token', token], true),
    /HTTPS/,
  );
  assert.match(await run(['tasks', ...file, '--token', 'yz_' + 'x'.repeat(43)], true), /401/);
  const download = ['download', 't', 'captions', '-o', 'demo.srt', ...file];
  await run(download);
  assert.match(await run(download, true), /EEXIST/);
  assert.equal(fs.readFileSync(path.join(dir, 'demo.srt'), 'utf8'), '中文字幕');
});

test('自动投稿默认使用智能定制音色，手动音色可覆盖默认值', async (t) => {
  const { flags, run, calls } = await harness(t);
  const url = 'https://youtu.be/abcdefghijk';
  await run(['config', 'set', ...flags, '--token-stdin']);
  await run(['transcribe', url, '--publish', '--yes']);
  await run(['transcribe', url, '--voice', 'cedar']);
  assert.deepEqual(
    calls.filter((c) => c.path === '/api/tasks').map((c) => c.body.voice),
    ['custom', 'cedar'],
  );
});

test('转录、自动投稿、手动投稿和状态查询复用工作台接口', async (t) => {
  const { flags, run, calls } = await harness(t);
  const url = 'https://youtu.be/abcdefghijk';
  await run(['config', 'set', ...flags, '--token-stdin']);
  assert.equal((await run(['transcribe', url, '--wait'])).task.cost, 0.1);
  assert.deepEqual(calls.find((c) => c.path === '/api/tasks').body, {
    url,
    voice: 'custom',
    resolution: 1080,
  });
  const auto = await run([
    'transcribe',
    url,
    '--name',
    '示例',
    '--resolution',
    '720',
    '--voice',
    'adaptive',
    '--publish',
    '--visibility',
    'private',
    '--uid',
    '101',
    '--title',
    '测试',
    '--yes',
    '--wait',
  ]);
  assert.equal(auto.post.receipt, 'av123');
  assert.deepEqual(calls.filter((c) => c.path === '/api/tasks').at(-1).body, {
    url,
    title: '示例',
    resolution: 720,
    voice: 'adaptive',
    uid: '101',
    post: {
      title: '测试',
      tid: 0,
      tags: '',
      description: '',
      visibility: 'private',
    },
  });
  assert.match(await run(['publish', 't'], true), /--yes/);
  assert.match(await run(['transcribe', url, '--publish'], true), /--yes/);
  assert.match(await run(['publish', 't', '--uid', '999', '--yes'], true), /不符/);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 2);
  const result = await run(['publish', 't', '--yes', '--wait']);
  assert.equal(result.post.id, 'p');
  const sent = calls.find((c) => c.path === '/api/tasks/t/publish');
  assert.equal(sent.body.post.visibility, 'public');
  assert.equal(sent.body.uid, '101');
  assert.equal((await run(['status', 't'])).posts[0].id, 'p');
  assert.equal((await run(['posts']))[0].receipt, 'av123');
});

test('分区查询与生成预览不会投稿，显式填写的选项原样提交', async (t) => {
  const { flags, run, calls } = await harness(t);
  await run(['config', 'set', ...flags, '--token-stdin']);
  assert.equal((await run(['categories'])).length, 2);
  for (const key of ['设计', '知识', '229'])
    assert.equal((await run(['categories', '--search', key]))[0].id, 229);
  assert.deepEqual(await run(['suggest', 't', '--tid', 'auto', '--tags', '设计,排版']), {
    tid: 229,
    tags: '设计,排版',
  });
  assert.deepEqual(calls.at(-1).body.post, { title: '', tid: 0, tags: '设计,排版' });
  assert.match(await run(['publish', 't', '--tid', 'bad', '--yes'], true), /分区/);
  assert.deepEqual(
    calls.filter((c) => c.method === 'POST').map((c) => c.path),
    ['/api/tasks/t/suggest'],
  );
  await run(['publish', 't', '--tid', '229', '--tags', '设计,排版', '--yes']);
  assert.equal(calls.at(-1).body.post.tid, 229);
  assert.equal(calls.at(-1).body.post.tags, '设计,排版');
});
