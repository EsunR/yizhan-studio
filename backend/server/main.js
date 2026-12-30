import { appDir, studioDir as folder, outputDir } from './paths.js';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { Bili } from './bili.js';
import { Store, check, postData, videoId } from './db.js';
import { Queue } from './queue.js';
import { Previews } from './previews.js';
import { stopWorker } from './worker-process.js';
import { voices } from '../../shared/voices.js';

process.umask(0o077);
const port = Number(process.env.PORT || 3928);
fs.mkdirSync(outputDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
fs.chmodSync(folder, 0o700);
const app = express();
const store = new Store(path.join(folder, 'studio.sqlite3'));
const bili = new Bili(path.join(folder, 'biliup'));
const queue = new Queue(store, bili, folder);
const previews = new Previews(queue.output);
app.disable('x-powered-by');
app.use((req, res, next) => {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (
    !hosts.includes(req.headers.host) ||
    (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
  )
    return res.status(403).end();
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('X-Studio') !== 'local')
    return res.status(403).end();
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      (dev ? "connect-src 'self' ws://127.0.0.1:24678 ws://localhost:24678; " : '') +
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'",
  });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '24kb' }));
const kick = () => queue.run().catch(() => console.error('任务队列遇到异常，请检查本地数据库。'));
function accountFor(uid) {
  const a = bili.state;
  check(a.status === 'online' && a.uid === uid && !bili.session, '请先登录并确认当前投稿账号', 409);
  return { name: a.name, uid: a.uid };
}
function notSending() {
  check(
    !store.posts().some((p) => p.status === 'sending' || p.status === 'pending'),
    '投稿进行中，请稍后切换账号',
    409,
  );
}
app.get('/api/state', (req, res) =>
  res.json({
    tasks: queue.list(),
    posts: store.posts(),
    account: bili.state,
    previewCost: previews.total,
  }),
);
app.get('/api/previews', (req, res) => res.json(previews.state(req.query)));
app.post('/api/previews', (req, res) => res.json(previews.generate(req.body)));
app.get('/api/previews/:video/:start/:voice', (req, res) => {
  const { video, start, voice } = req.params;
  const file = previews.file(video, start, voice);
  check(fs.existsSync(file), '试听尚未生成', 404);
  res.sendFile(file);
});
app.post('/api/login', (req, res) => {
  notSending();
  bili.login();
  res.json({ ok: true });
});
app.get('/api/login', (req, res) => res.json(bili.qr()));
app.delete('/api/login', (req, res) => {
  bili.cancel();
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => {
  notSending();
  bili.logout();
  res.json({ ok: true });
});
app.post('/api/refresh', async (req, res) => res.json(await bili.refresh()));
app.post('/api/tasks', (req, res) => {
  const { url, title, resolution = 1080, voice = 'cedar', post, uid } = req.body;
  const video = videoId(url);
  check([360, 480, 720, 1080, 1440, 2160].includes(resolution), '分辨率无效');
  check(voices.includes(voice), '音色无效');
  check(title == null || (typeof title === 'string' && title.length <= 160), '标题过长');
  const auto = post ? { config: postData(post), account: accountFor(uid) } : null;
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
app.param('id', (req, res, next, id) => {
  req.task = store.get(id);
  if (!req.task) return res.status(404).json({ error: '找不到任务' });
  next();
});
app.get('/api/tasks/:id/:type', async (req, res) => {
  const t = req.task,
    kind = req.params.type;
  check(['original', 'dubbed', 'captions', 'poster', 'report'].includes(kind), '资源不存在', 404);
  const f = queue.files(t);
  if (kind === 'poster') {
    check(fs.existsSync(f.original) || fs.existsSync(f.dubbed), '暂无预览', 404);
    res.set('Cache-Control', 'private, max-age=300');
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
app.post('/api/tasks/:id/cancel', (req, res) => {
  queue.cancel(req.task);
  res.json({ ok: true });
});
app.post('/api/tasks/:id/retry', (req, res) => {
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
app.post('/api/tasks/:id/manual', (req, res) => {
  check(['queued', 'running', 'failed'].includes(req.task.status), '当前状态不可修改', 409);
  store.set('tasks', req.task.id, { auto: null });
  res.json({ ok: true });
});
app.post('/api/tasks/:id/publish', (req, res) => {
  const id = store.enqueue(req.task, postData(req.body.post), accountFor(req.body.uid));
  res.json({ id });
  kick();
});
app.post('/api/posts/:postId/verification', async (req, res) => {
  const result = await queue.verification(req.params.postId, req.body.action, req.body.code);
  res.json(result);
  if (result.resumed) kick();
});
app.post('/api/posts/:postId/resolve', (req, res) => {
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
app.use('/api', (req, res) => res.status(404).json({ error: '无此接口' }));
app.use(express.static(path.join(folder, 'public')));
const dev = process.env.YIZHAN_DEV === '1';
if (dev) {
  const { createDevServer } = await import(path.join(appDir, 'frontend/dev.js'));
  const vite = await createDevServer();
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
// Docker forwards the loopback-only published port to the container interface.
const listenHost = process.env.YIZHAN_CONTAINER === '1' ? '0.0.0.0' : '127.0.0.1';
const server = app.listen(port, listenHost, async () => {
  store.recover();
  await queue.importLegacy().catch(() => console.warn('未能导入旧视频'));
  console.log(`译站已启动 http://127.0.0.1:${port}`);
  await bili.refresh();
  kick();
});
server.on('error', (err) => {
  console.error('启动失败', err.code);
  process.exit(1);
});
function shutdown() {
  previews.stop();
  bili.cancel();
  stopWorker(queue.active?.child);
  server.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
