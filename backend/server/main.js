import { appDir, workspacePaths } from './paths.js';
import { installAccounts } from './accounts.js';
import path from 'node:path';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { networkAccess } from './access.js';
import express from 'express';
import { Bili } from './bili.js';
import { Store, check, postData, videoId } from './db.js';
import { Queue } from './queue.js';
import { validateCategory } from './post-metadata.js';
import { postTitle } from '../../shared/titles.js';
import { Previews } from './previews.js';
import { stopWorker } from './worker-process.js';
import { defaultVoice, voices } from '../../shared/voices.js';

process.umask(0o077);
const port = Number(process.env.PORT || 3928);
const dev = process.env.YIZHAN_DEV === '1';
const { lan, listenHost, accepts } = networkAccess(port, process.env);
const app = express();
const server = createServer({ shouldUpgradeCallback: (req) => dev && lan && accepts(req) }, app);
app.disable('x-powered-by');
app.use((req, res, next) => {
  if (!accepts(req)) return res.status(403).end();
  res.locals.viaProxy = req.headers['x-forwarded-proto'] === 'https';
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('X-Studio') !== 'local')
    return res.status(403).end();
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      (dev ? `connect-src 'self' ws://${lan ? req.headers.host : '127.0.0.1:24678'}; ` : '') +
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'",
  });
  if (/^\/(api|elnino-voice)(\/|$)/i.test(req.path)) res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '24kb' }));

function requireKey(req) {
  check(req.user.hasApiKey, '请先在设置中保存 OpenAI API Key', 409);
}
function createWorkspace(id) {
  const { folder, output } = workspacePaths(id);
  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  fs.chmodSync(folder, 0o700);
  const router = express.Router();
  const store = new Store(path.join(folder, 'studio.sqlite3'));
  const bili = new Bili(path.join(folder, 'biliup'));
  const queue = new Queue(store, bili, folder, output, id);
  const previews = new Previews(output, undefined, id);
  const kick = () => queue.run().catch(() => console.error('任务队列遇到异常，请检查本地数据库。'));
  function accountFor(uid) {
    const a = bili.state;
    check(
      a.status === 'online' && a.uid === uid && !bili.session,
      '请先登录并确认当前投稿账号',
      409,
    );
    return { name: a.name, uid: a.uid };
  }
  function notSending() {
    check(
      !store.posts().some((p) => p.status === 'sending' || p.status === 'pending'),
      '投稿进行中，请稍后切换账号',
      409,
    );
  }
  router.get('/categories', async (req, res) => res.json(await queue.categories.list()));
  router.get('/state', (req, res) =>
    res.json({
      tasks: queue.list(),
      posts: store.posts(),
      account: bili.state,
      previewCost: previews.total,
      hasApiKey: req.user.hasApiKey,
    }),
  );
  router.get('/previews', (req, res) => res.json(previews.state(req.query)));
  router.post('/previews', (req, res) =>
    res.json(previews.generate(req.body, () => requireKey(req))),
  );
  router.get('/previews/:video/:start/:voice', (req, res) => {
    const { video, start, voice } = req.params;
    const file = previews.file(video, start, voice);
    check(fs.existsSync(file), '试听尚未生成', 404);
    res.sendFile(file);
  });
  router.post('/login', (req, res) => {
    notSending();
    bili.login();
    res.json({ ok: true });
  });
  router.get('/login', (req, res) => res.json(bili.qr()));
  router.delete('/login', (req, res) => {
    bili.cancel();
    res.json({ ok: true });
  });
  router.post('/logout', (req, res) => {
    notSending();
    bili.logout();
    res.json({ ok: true });
  });
  router.post('/refresh', async (req, res) => res.json(await bili.refresh()));
  router.post('/tasks', async (req, res) => {
    requireKey(req);
    const { url, title, resolution = 1080, voice = defaultVoice, post, uid } = req.body;
    const video = videoId(url);
    check([360, 480, 720, 1080, 1440, 2160].includes(resolution), '分辨率无效');
    check(voices.includes(voice), '音色无效');
    check(title == null || (typeof title === 'string' && title.length <= 160), '标题过长');
    const config = post && postData(post);
    if (config?.tid) validateCategory(config, await queue.categories.list());
    const auto = config ? { config, account: accountFor(uid) } : null;
    const id = store.add({
      title: title?.trim() || video,
      video,
      resolution,
      voice,
      auto,
    });
    res.status(201).json({ id });
    kick();
  });
  router.param('id', (req, res, next, id) => {
    req.task = store.get(id);
    if (!req.task) return res.status(404).json({ error: '找不到任务' });
    next();
  });
  router.get('/tasks/:id/:type', async (req, res) => {
    const t = req.task,
      kind = req.params.type;
    check(['original', 'dubbed', 'captions', 'poster', 'report'].includes(kind), '资源不存在', 404);
    const f = queue.files(t);
    if (kind === 'poster') {
      check(fs.existsSync(f.original) || fs.existsSync(f.dubbed), '暂无预览', 404);

      return res.sendFile(await queue.poster(t), { dotfiles: 'allow' });
    }
    check(fs.existsSync(f[kind]) && !(t.imported && kind === 'report'), '尚未生成文件', 404);
    if (req.query.download)
      res.attachment(
        kind === 'captions'
          ? '中文字幕.srt'
          : kind === 'report'
            ? '文稿与校验.json'
            : kind === 'original'
              ? '原视频.mp4'
              : '普通话配音.mp4',
      );
    if (kind === 'captions' && !req.query.download) res.type('text/plain; charset=utf-8');
    res.sendFile(f[kind], { dotfiles: 'allow' });
  });
  router.delete('/tasks/:id', (req, res) => {
    queue.deleteTask(req.task.id, previews);
    res.json({ ok: true });
  });
  router.post('/tasks/:id/cancel', (req, res) => {
    queue.cancel(req.task);
    res.json({ ok: true });
  });
  router.post('/tasks/:id/retry', (req, res) => {
    requireKey(req);
    check(['failed', 'cancelled'].includes(req.task.status), '不能重试此任务', 409);
    store.set('tasks', req.task.id, {
      status: 'queued',
      error: null,
      progress: 0,
      stage: '等待处理',
    });
    res.json({ ok: true });
    kick();
  });
  router.post('/tasks/:id/manual', (req, res) => {
    check(['queued', 'running', 'failed'].includes(req.task.status), '当前状态不可修改', 409);
    store.set('tasks', req.task.id, { auto: null });
    res.json({ ok: true });
  });
  router.post('/tasks/:id/suggest', async (req, res) => {
    const config = postData(req.body?.post ?? {});
    if (!config.tid || !config.tags) requireKey(req);
    config.title ||= postTitle(req.task.zhTitle || req.task.title);
    const { tid, tags } = await queue.metadata(req.task, config);
    res.json({ tid, tags });
  });
  router.post('/tasks/:id/publish', async (req, res) => {
    const config = postData(req.body.post);
    if (!config.tid || !config.tags) requireKey(req);
    if (config.tid) validateCategory(config, await queue.categories.list());
    const task = store.get(req.task.id);
    check(task, '找不到任务', 404);
    const id = store.enqueue(task, config, accountFor(req.body.uid));
    res.json({ id });
    kick();
  });
  router.post('/posts/:postId/verification', async (req, res) => {
    const result = await queue.verification(req.params.postId, req.body.action, req.body.code);
    res.json(result);
    if (result.resumed) kick();
  });
  router.post('/posts/:postId/resolve', (req, res) => {
    const post = store.posts().find((p) => p.id === req.params.postId);
    check(['unknown', 'pending', 'verification'].includes(post?.status), '投稿状态已更新', 409);
    const receipt = String(req.body.receipt || '').trim();
    check(
      !receipt || (post.status === 'unknown' && /^(BV[a-zA-Z0-9]{10}|av\d+)$/.test(receipt)),
      '稿件 ID 无效',
    );
    store.set('posts', post.id, {
      status: receipt ? 'submitted' : 'failed',
      receipt: receipt || null,
      error: receipt ? null : post.status !== 'unknown' ? '已取消投稿' : '已手动确认未发布',
    });
    queue.challenges.delete(post.id);
    queue.verified.delete(post.id);
    res.json({ ok: true });
  });

  async function start() {
    store.recover();
    if (id === 1) await queue.importLegacy().catch(() => console.warn('未能导入旧视频'));
    await bili.refresh();
    kick();
  }
  function shutdown() {
    previews.stop();
    bili.cancel();
    stopWorker(queue.active?.child);
  }
  return {
    router,
    start,
    shutdown,
    canDisable: () =>
      !queue.busy &&
      !queue.metadataJobs.size &&
      !previews.child &&
      !store.posts().some((p) => ['pending', 'sending', 'verification'].includes(p.status)) &&
      !store.all().some((t) => ['running', 'queued'].includes(t.status)),
  };
}

const spaces = new Map();
const users = await installAccounts(app, port, (id) => {
  const space = spaces.get(id);
  if (!space) return true;
  if (!space.canDisable()) return false;
  space.shutdown();
  return true;
});
// Open all enabled stores before serving requests or resuming any queue.
for (const { id } of users) spaces.set(id, createWorkspace(id));
function startWorkspace(space) {
  space.start().catch(() => console.error('工作台初始化失败'));
}
function workspace(id) {
  if (!spaces.has(id)) {
    const space = createWorkspace(id);
    spaces.set(id, space);
    startWorkspace(space);
  }
  return spaces.get(id);
}
app.use('/api', (req, res, next) => workspace(req.user.id).router(req, res, next));
app.use('/api', (req, res) => res.status(404).json({ error: '无此接口' }));
app.use(
  '/elnino-voice',
  express.static(path.join(workspacePaths(1).folder, 'public/elnino-voice'), {
    cacheControl: false,
  }),
);
if (dev) {
  const { createDevServer } = await import(path.join(appDir, 'frontend/dev.js'));
  const vite = await createDevServer(lan ? server : undefined);
  app.use(vite.middlewares);
} else {
  const ui = path.join(appDir, 'frontend');
  app.use(
    express.static(
      fs.existsSync(path.join(ui, 'package.json')) ? path.join(appDir, 'dist/frontend') : ui,
    ),
  );
}
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const known = err.status && err.status < 500;
  res
    .status(known ? err.status : 500)
    .json({ error: known ? err.message : '操作失败，请检查本地运行环境。' });
});
server.listen(port, listenHost, () => {
  for (const space of spaces.values()) startWorkspace(space);
  console.log(`译站已启动 http://127.0.0.1:${port}`);
  if (lan) console.log('已开启局域网访问，请仅在可信网络中使用，并确保已修改管理员初始密码。');
});
server.on('error', (err) => {
  console.error('启动失败', err.code);
  process.exit(1);
});
function shutdown() {
  for (const space of spaces.values()) space.shutdown();
  server.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
