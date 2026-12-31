import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { mixArgs, renderName } from './mix.js';
import { check } from './db.js';
import { Categories } from './categories.js';
import { generateMetadata, validateCategory } from './post-metadata.js';
import { removeAssets } from './remove-assets.js';
import { UploadVerification } from './verification.js';
import { stopWorker, workerOptions } from './worker-process.js';

const exec = promisify(execFile);
import { outputDir, root, worker } from './paths.js';
export { root };
// All workspaces share the same machine. Only running full-video workers use slots.
const concurrency = 3;
const waiting = new Set();
let running = 0;
const maxRetries = 9;
const retryGroup = 3;
const cooldown = 5 * 60_000;

function failureState(task, error) {
  const message =
    error.code === 'ENOENT'
      ? '找不到 Node.js、FFmpeg 或成片文件，请检查本地环境。'
      : error.message.slice(0, 240);
  const permanent =
    ['ENOENT', 'EACCES', 'ENOSPC'].includes(error.code) ||
    /\b(ENOENT|EACCES|ENOSPC|insufficient_quota|invalid_api_key)\b|OpenAI API Key|OpenAI .*HTTP (400|401|403|404)\b|RNNoise 不可用|视频缺少音轨或画面|无效视频时长|没有检测到可配音的解说内容|定制音色记录[损丢]/.test(
      message,
    );
  if (permanent || task.retryCount >= maxRetries)
    return { status: 'failed', stage: '处理失败', error: message, nextRetryAt: null };

  const pause = task.retryCount > 0 && task.retryCount % retryGroup === 0;
  const retryCount = task.retryCount + 1;
  return {
    status: 'queued',
    stage: '等待自动重试 ' + retryCount + '/' + maxRetries,
    error: message,
    retryCount,
    nextRetryAt: pause ? Date.now() + cooldown : null,
  };
}

export const urlFor = (video) => 'https://www.youtube.com/watch?v=' + video;
const legacy = {
  original: 'DeepSeek Just Proved Apple Right About AI Data Centers - 720p.mp4',
  dubbed: 'DeepSeek 与苹果的 AI 数据中心之争 - 普通话配音.mp4',
  captions: '中文字幕 - DeepSeek 与苹果的 AI 数据中心之争.srt',
};
const readJSON = (p, otherwise) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return otherwise;
  }
};
export function parseProgress(line, progress = 0) {
  if (line.startsWith('配音恢复 ') || line.startsWith('智能定制 · '))
    return { stage: line.trim(), progress };
  if (line.startsWith('译文核对 ')) return { stage: line.trim(), progress: 90 };
  if (line === '正在翻译视频标题') return { stage: '翻译视频标题', progress: 11 };
  const sections = {
    原声转写: [12, 29],
    中文翻译: [29, 37],
    普通话配音及回听校验: [37, 89],
    智能定制配音及回听校验: [37, 89],
    原声自适应及回听校验: [12, 89],
  };
  const match = line.match(
    /^(原声转写|中文翻译|普通话配音及回听校验|智能定制配音及回听校验|原声自适应及回听校验)\s+(\d+)\/(\d+)/,
  );
  if (match) {
    const [a, b] = sections[match[1]];
    return {
      stage: match[1] + ' ' + match[2] + '/' + match[3],
      progress: Math.round(a + ((b - a) * Number(match[2])) / Math.max(1, Number(match[3]))),
    };
  }
  if (line.startsWith('正在处理 RNNoise')) return { stage: line, progress: 91 };
  if (line.includes('正在合成')) return { stage: '合成视频与字幕', progress: 92 };
  if (line.startsWith('实际画面')) return { stage: '提取音轨', progress: 12 };
  const pct = line.match(/^\[download\]\s+([\d.]+)%/);
  if (pct) return { stage: '下载原视频', progress: Math.max(1, Math.floor(Number(pct[1]) / 10)) };
}

export function taskTitles(task, file) {
  const pair = readJSON(file, null);
  if (!pair || ![pair.originalTitle, pair.zhTitle].every((s) => typeof s === 'string' && s.trim()))
    return null;
  const { originalTitle, zhTitle } = pair;
  const useTranslation = [task.video, task.originalTitle, task.zhTitle, originalTitle].includes(
    task.title,
  );
  return { originalTitle, zhTitle, title: useTranslation ? zhTitle : task.title };
}

export class Queue {
  constructor(store, bili, folder, output = outputDir, userId = 1) {
    this.userId = userId;
    this.output = output;
    this.store = store;
    this.bili = bili;
    this.folder = folder;
    this.categories = new Categories(bili, folder);
    this.metadataJobs = new Map();
    this.posterJobs = new Map();
    this.challenges = new Map();
    this.verified = new Map();
    this.verifying = new Set();
    this.active = new Map();
    this.posting = null;
    this.busy = false;
  }
  files(t) {
    const dir = path.join(this.output, t.video, t.resolution + 'p');
    const name = renderName(t.voice, t.originalMix);
    const files = {
      original: path.join(dir, 'source.mp4'),
      dubbed: path.join(dir, '普通话AI配音-' + name + '.mp4'),
      captions: path.join(dir, '中文字幕-' + name + '.srt'),
      report: path.join(dir, '文稿与校验-' + name + '.json'),
      titles: path.join(dir, 'titles.json'),
      cost: path.join(dir, '..', 'costs.json'),
      poster: path.join(this.folder, t.id + '.jpg'),
    };
    // Older installations kept imported media beside the launch scripts.
    if (t.imported && this.userId === 1) {
      for (const [key, name] of Object.entries(legacy)) {
        if (!fs.existsSync(files[key])) files[key] = path.join(root, name);
      }
    }
    return files;
  }
  async inspect(file) {
    const { stdout } = await exec('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height:format=duration',
      '-of',
      'json',
      file,
    ]);
    const info = JSON.parse(stdout);
    return { ...info.streams[0], duration: Number(info.format.duration) };
  }
  async importLegacy() {
    if (
      !Object.values(legacy).every((n) => fs.existsSync(path.join(root, n))) ||
      this.store
        .all()
        .some((t) => t.video === 'rvPxbwVfRdk' && t.resolution === 720 && t.voice === 'cedar')
    )
      return;
    const file = path.join(root, legacy.dubbed);
    const info = await this.inspect(file);
    const id = this.store.add({
      video: 'rvPxbwVfRdk',
      title: 'DeepSeek 与苹果的 AI 数据中心之争',
      resolution: 720,
      voice: 'cedar',
      imported: 1,
      created: Math.floor(fs.statSync(file).mtimeMs),
    });
    const task = this.store.get(id);
    this.store.set('tasks', id, {
      ...taskTitles(task, this.files(task).titles),
      ...info,
      status: 'ready',
      stage: '已导入',
      progress: 100,
      cost: 0.49,
    });
  }
  poster(t) {
    const f = this.files(t);
    if (fs.existsSync(f.poster)) return Promise.resolve(f.poster);
    if (!this.posterJobs.has(t.id)) {
      const pending = (async () => {
        const src = fs.existsSync(f.original) ? f.original : f.dubbed;
        const at = t.imported ? 54 : Math.min(20, (t.duration || 0) * 0.18);
        await exec('ffmpeg', [
          '-v',
          'error',
          '-nostdin',
          '-y',
          '-ss',
          String(at),
          '-i',
          src,
          '-frames:v',
          '1',
          '-vf',
          'scale=1280:720:force_original_aspect_ratio=decrease',
          '-q:v',
          '2',
          f.poster + '.tmp.jpg',
        ]);
        fs.renameSync(f.poster + '.tmp.jpg', f.poster);
        return f.poster;
      })().finally(() => this.posterJobs.delete(t.id));
      this.posterJobs.set(t.id, pending);
    }
    return this.posterJobs.get(t.id);
  }
  list() {
    return this.store.all().map((t) => {
      const f = this.files(t);
      const available = Object.fromEntries(
        ['original', 'dubbed', 'captions', 'report'].map((k) => [
          k,
          fs.existsSync(f[k]) && (!t.imported || k !== 'report'),
        ]),
      );
      const stage =
        t.retryCount && ['running', 'failed'].includes(t.status)
          ? '自动重试 ' + t.retryCount + '/' + maxRetries + ' · ' + t.stage
          : t.stage;
      return { ...t, stage, auto: !!t.auto, available, url: urlFor(t.video) };
    });
  }
  deleteTask(id, previews) {
    this.store.deleteTask(id, (task, siblings, posts) => {
      check(
        !this.metadataJobs.has(task.video) &&
          !this.active.has(task.video) &&
          !siblings.some((s) => s.status === 'running'),
        '同一视频仍在处理，请稍后再试',
        409,
      );
      check(!this.posterJobs.has(id), '封面正在生成，请稍后再试', 409);
      check(
        !previews.child || previews.job?.video !== task.video,
        '此视频正在生成试听，请稍后再试',
        409,
      );
      try {
        removeAssets(this, previews, task, siblings, posts, legacy);
      } catch (error) {
        if (error.status) throw error;
        throw Object.assign(new Error('本地文件清理失败，请检查权限或文件占用后重试'), {
          status: 409,
          cause: error,
        });
      }
    });
  }
  cancel(t) {
    check(['queued', 'running'].includes(t.status), '任务已结束', 409);
    this.store.set('tasks', t.id, {
      status: 'cancelled',
      stage: '已取消',
      auto: null,
      error: null,
      nextRetryAt: null,
    });
    const job = this.active.get(t.video);
    if (job?.id === t.id) stopWorker(job.child);
    this.kick();
  }
  retry(t) {
    check(['failed', 'cancelled'].includes(t.status), '不能重试此任务', 409);
    this.store.set('tasks', t.id, {
      status: 'queued',
      error: null,
      progress: 0,
      stage: '等待处理',
      retryCount: 0,
      nextRetryAt: null,
    });
  }
  stop() {
    this.stopped = true;
    this.busy = false;
    clearTimeout(this.retryTimer);
    waiting.delete(this);
    for (const job of this.active.values()) stopWorker(job.child);
    this.idle?.resolve();
    this.idle = null;
  }
  async work(t, job) {
    const files = this.files(t);
    const priorRun = readJSON(files.cost, {}).run;
    const child = spawn(
      process.execPath,
      [
        worker,
        '--user-id',
        String(this.userId),
        urlFor(t.video),
        '-r',
        String(t.resolution),
        '--voice',
        t.voice,
        ...mixArgs(t.originalMix),
        '--output',
        this.output,
      ],
      { cwd: root, ...workerOptions },
    );
    job.child = child;
    let failure = '处理失败，请检查网络、磁盘和 Node.js 环境。',
      progress = 0;
    const onLine = (line) => {
      if (this.store.get(t.id).status !== 'running') return;
      if (line === '已记录视频标题') {
        const titles = taskTitles(t, files.titles);
        if (titles) this.store.set('tasks', t.id, titles);
        return;
      }
      if (/^(处理失败|ERROR:|本地命令失败)/.test(line))
        failure = line.replace(/https?:\/\/\S+|sk-[\w-]+/g, '[已隐藏]').slice(0, 210);
      const stage = parseProgress(line, progress);
      if (stage && stage.progress >= progress) {
        progress = stage.progress;
        this.store.set('tasks', t.id, stage);
      }
    };
    const streams = [child.stdout, child.stderr].map((input) =>
      createInterface({ input }).on('line', onLine),
    );
    try {
      const exit = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      if (this.store.get(t.id).status !== 'running') return;
      const costs = readJSON(files.cost, {});
      if (costs.run && costs.run !== priorRun && costs.current)
        this.store.set('tasks', t.id, { cost: (t.cost || 0) + costs.current.usd });
      if (exit !== 0 || !fs.existsSync(files.captions) || !fs.existsSync(files.dubbed))
        throw new Error(failure);
      const info = await this.inspect(files.dubbed);
      if (this.store.get(t.id).status !== 'running') return;
      const review = readJSON(files.report, []).filter((c) => c.review).length;
      const titles = taskTitles(t, files.titles);
      if (!titles) throw new Error('缺少视频标题，请重试。');
      this.store.complete(t.id, { ...info, review, ...titles });
    } finally {
      for (const s of streams) s.close();
    }
  }
  async verification(
    id,
    action,
    code,
    create = (uid) => new UploadVerification(this.bili.file, uid),
  ) {
    const post = this.store.posts().find((p) => p.id === id);
    const checkPost = () => {
      const current = this.store.posts().find((p) => p.id === id);
      check(
        current?.status === 'verification' &&
          current.uid === post.uid &&
          current.config.visibility === 'private',
        '该私密投稿状态已变更',
        409,
      );
      const account = this.bili.state;
      check(
        !this.bili.session && account.status === 'online' && account.uid === post.uid,
        '请登录原投稿账号',
        409,
      );
    };
    checkPost();
    check(!this.verifying.has(id), '验证处理中，请勿重复提交', 409);
    this.verifying.add(id);
    try {
      const generation = this.bili.version;
      let active = this.challenges.get(id);
      if (active && (active.version !== generation || active.expires < Date.now())) {
        this.challenges.delete(id);
        active = null;
      }
      if (action === 'start' || action === 'refresh') {
        if (active && action === 'start') return active.session.view();
        const session = create(post.uid);
        const view = await session.start(this.files(this.store.get(post.task)).dubbed);
        checkPost();
        check(this.bili.version === generation, '登录已变更，请刷新', 409);
        const entry = { session, version: generation, expires: Date.now() + 5 * 60000 };
        this.challenges.set(id, entry);
        setTimeout(() => {
          if (this.challenges.get(id) === entry) this.challenges.delete(id);
        }, 5 * 60000).unref();
        return view;
      }
      check(active, '验证请求已过期，请刷新后重试', 409);
      if (action === 'send') return await active.session.send();
      check(action === 'confirm', '无效操作');
      await active.session.confirm(code);
      checkPost();
      check(this.bili.version === generation, '登录已变更，已暂停投稿', 409);
      this.challenges.delete(id);
      this.verified.set(id, active.session);
      this.store.set('posts', id, { status: 'pending', error: null });
      return { resumed: true };
    } finally {
      this.verifying.delete(id);
    }
  }
  async metadata(task, config) {
    check(task.status === 'ready', '请在转录完成后生成分区和标签', 409);
    const items = await this.categories.list();
    validateCategory(config, items);
    if (config.tid && config.tags) return config;
    check(this.store.get(task.id), '任务已删除', 404);
    check(
      !this.metadataJobs.has(task.video) && !this.active.has(task.video),
      '同一视频正在处理，请稍后再试',
      409,
    );
    const job = generateMetadata(task, this.files(task), config, items, this.userId, this.store);
    this.metadataJobs.set(task.video, job);
    try {
      return await job;
    } catch (e) {
      if (e.status && e.status < 500) throw e;
      check(false, '自动生成失败，请检查 OpenAI 设置后重试，或手动填写分区和标签', 422);
    } finally {
      this.metadataJobs.delete(task.video);
      if (this.busy) this.kick();
    }
  }
  async send(post) {
    const verification = this.verified.get(post.id);
    this.verified.delete(post.id);
    const t = this.store.get(post.task);
    const file = this.files(t).dubbed;
    if (!fs.existsSync(file))
      return this.store.set('posts', post.id, {
        status: 'failed',
        error: '找不到中文成片，尚未上传。',
      });
    const pending = () =>
      this.store.posts().some((p) => p.id === post.id && p.status === 'pending');
    const account = await this.bili.refresh();
    if (!pending()) return;
    if (this.bili.session || account.status !== 'online' || account.uid !== post.uid)
      return this.store.set('posts', post.id, {
        status: 'failed',
        error: '登录失效或账号已切换，尚未上传。请重新登录并确认投稿。',
      });
    const version = this.bili.version;
    try {
      post.config = await this.metadata(t, post.config);
      if (!pending()) return;
      check(
        version === this.bili.version &&
          !this.bili.session &&
          (!this.bili.state ||
            (this.bili.state.status === 'online' && this.bili.state.uid === post.uid)),
        '登录已变更，请重新确认投稿账号',
        409,
      );
    } catch (e) {
      if (pending())
        this.store.set('posts', post.id, {
          status: 'failed',
          error: (e.status ? e.message : '无法准备分区和标签') + '，尚未上传。',
        });
      return;
    }
    this.store.set('posts', post.id, { status: 'sending', config: JSON.stringify(post.config) });
    try {
      const receipt = await this.bili.submit(file, post.config, urlFor(t.video), verification);
      this.store.set('posts', post.id, { status: 'submitted', receipt });
      if (post.config.visibility === 'private' && receipt && this.bili.readVisibility) {
        // A failed read must never turn an acknowledged submission into a retry.
        const visibilityCheck = await this.bili
          .readVisibility(receipt, post)
          .catch(() => 'unverified');
        this.store.set('posts', post.id, { visibilityCheck });
      }
    } catch (error) {
      if (error.beforeSubmit)
        return this.store.set('posts', post.id, {
          status: error.needsVerification ? 'verification' : 'failed',
          error: error.message,
        });
      this.store.set('posts', post.id, {
        status: 'unknown',
        error: '未收到明确投稿回执。请先在创作中心核实，避免重复投稿。',
      });
    }
  }
  async attempt(task, job) {
    try {
      await this.work(task, job);
    } catch (error) {
      // A cancelled process can exit after the user has already requeued its task.
      if (!this.stopped && this.store.get(task.id)?.status === 'running')
        this.store.set('tasks', task.id, failureState(task, error));
    } finally {
      this.active.delete(task.video);
      running--;
      // Offer the freed slot to other waiting workspaces before refilling ours.
      for (const queue of [...waiting]) {
        if (running >= concurrency) break;
        if (queue !== this) queue.kick();
      }
    }
  }
  kick() {
    try {
      this.dispatch();
    } catch (error) {
      this.fail(error);
    }
  }
  fail(error) {
    this.busy = false;
    if (this.idle) this.idle.reject(error);
    else console.error('任务队列遇到异常，请检查本地数据库。');
    this.idle = null;
  }
  async run() {
    this.stopped = false;
    this.dispatch();
    if (this.busy) this.idle ??= Promise.withResolvers();
    return this.idle?.promise;
  }
  dispatch() {
    if (this.stopped) return;
    waiting.delete(this);
    clearTimeout(this.retryTimer);
    const tasks = this.store.all().reverse();
    const videos = new Map(tasks.map((task) => [task.id, task.video]));
    const posts = this.store
      .posts()
      .reverse()
      .filter((p) => p.status === 'pending');
    const reserved = new Set(posts.map((p) => videos.get(p.task)));
    if (!this.posting && posts.length) {
      const post = posts[0];
      const video = videos.get(post.task);
      if (!this.active.has(video) && !this.metadataJobs.has(video)) {
        this.posting = video;
        this.send(post)
          .finally(() => {
            this.posting = null;
          })
          .then(
            () => this.kick(),
            (error) => this.fail(error),
          );
      }
    }

    const now = Date.now();
    let next = Infinity;
    let pending = false;
    for (const task of tasks) {
      if (task.status !== 'queued') continue;
      if (task.nextRetryAt > now) {
        next = Math.min(next, task.nextRetryAt);
        continue;
      }
      pending = true;
      if (
        this.active.has(task.video) ||
        this.metadataJobs.has(task.video) ||
        reserved.has(task.video) ||
        task.video === this.posting
      )
        continue;
      if (running >= concurrency) {
        waiting.add(this);
        continue;
      }
      this.store.set('tasks', task.id, {
        status: 'running',
        stage: '下载原视频',
        progress: 1,
        error: null,
        nextRetryAt: null,
      });
      const job = { id: task.id };
      this.active.set(task.video, job);
      running++;
      this.attempt(task, job).then(
        () => this.kick(),
        (error) => this.fail(error),
      );
    }
    if (next !== Infinity) {
      this.retryTimer = setTimeout(() => this.kick(), Math.max(0, next - Date.now()));
      this.retryTimer.unref();
    }
    // run() drains runnable jobs. A future retry only needs a timer, never a slot.
    this.busy = !!(pending || this.active.size || this.posting || posts.length);
    if (!this.busy) {
      this.idle?.resolve();
      this.idle = null;
    }
  }
}
