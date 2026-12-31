import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store, postData } from '../server/db.js';
import { Queue } from '../server/queue.js';
import { Previews } from '../server/previews.js';
import { Bili } from '../server/bili.js';

const account = { uid: '1234', name: '历史账号' };
const config = postData({ title: '投稿标题', tags: '标签', tid: 95, visibility: 'public' });
const video = 'abcdefghijk';
function put(file, value = 'sample') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-delete-'));
  const output = path.join(dir, 'output');
  fs.mkdirSync(output);
  const store = new Store(path.join(dir, 'studio.sqlite3'));
  const bili = new Bili(path.join(dir, 'biliup'));
  const queue = new Queue(store, bili, dir, output);
  const previews = new Previews(output);
  const base = path.join(output, video);
  const create = (voice = 'custom', resolution = 1080, src = video) => {
    const id = store.add({ video: src, title: '示例', resolution, voice });
    store.db.prepare("UPDATE tasks SET status='ready' WHERE id=?").run(id);
    const task = store.get(id);
    const f = queue.files(task);
    for (const file of Object.values(f)) put(file);
    return { task, id, f };
  };
  const remove = (id) => queue.deleteTask(id, previews);
  t.after(() => {
    store.db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { store, queue, previews, create, remove, base, dir, bili };
}

test('删除最后一个任务清理本地文件、上传缓存和试听费用，保留多次投稿及账号', (t) => {
  const { store, create, remove, base, previews, bili } = fixture(t);
  const { id, f, task } = create();
  const unrelated = create('ash', 720, 'otherVideo1');
  const failed = store.enqueue(task, config, account);
  store.set('posts', failed, { status: 'failed', error: '未投稿' });
  const ok = store.enqueue(task, config, account, true);
  store.set('posts', ok, { status: 'submitted', receipt: 'BV1234567890' });
  const history = store.posts();
  const trial = path.join(base, 'previews', '0', 'custom', 'costs.json');
  previews.costs.set(trial, 0.125);
  const manifest = bili.uploadManifest(f.dubbed, account.uid);
  for (const file of [
    trial,
    manifest,
    bili.file,
    f.poster + '.tmp.jpg',
    path.join(base, '.api.sqlite3'),
    path.join(base, '.custom-voice.json'),
  ])
    put(file);
  remove(id);
  assert.equal(store.get(id), undefined);
  for (const file of [f.poster, f.poster + '.tmp.jpg', manifest, base])
    assert.equal(fs.existsSync(file), false, file);
  assert.equal(previews.total, 0);
  assert.ok(fs.existsSync(unrelated.f.dubbed));
  assert.ok(fs.existsSync(bili.file));
  assert.deepEqual(
    store.posts(),
    history.map((p) => ({ ...p, task: null })),
  );
  assert.throws(() => remove(id), { status: 404 });
  const next = create();
  assert.notEqual(next.id, id);
  assert.ok(store.enqueue(next.task, config, account));
  assert.equal(store.posts().filter((p) => p.task === null).length, 2);
});

test('相同视频跨音色、跨清晰度共用的文件按最后一次引用移除', (t) => {
  const { create, remove, base, previews } = fixture(t);
  const a = create(),
    b = create('cedar'),
    c = create('custom', 720);
  const profile = path.join(base, '.custom-voice.json');
  const partial = path.join(path.dirname(a.f.dubbed), '.render-123abc', 'dub.pcm');
  put(partial);
  const trial = path.join(base, 'previews', '12', 'custom', 'costs.json');
  const manual = path.join(base, 'previews', '12', 'cedar', 'costs.json');
  for (const file of [profile, trial, manual]) put(file);
  previews.costs.set(trial, 1);
  previews.costs.set(manual, 2);
  remove(a.id);
  assert.ok(!fs.existsSync(partial));
  for (const file of [a.f.dubbed, a.f.captions, a.f.report, a.f.poster])
    assert.ok(!fs.existsSync(file));
  for (const file of [trial, manual, profile, ...Object.values(b.f), ...Object.values(c.f)])
    assert.ok(fs.existsSync(file), file);
  remove(c.id);
  assert.equal(previews.total, 2);
  assert.ok(!fs.existsSync(path.dirname(c.f.original)));
  assert.ok(!fs.existsSync(profile));
  assert.ok(!fs.existsSync(trial));
  assert.ok(fs.existsSync(manual));
  assert.ok(fs.existsSync(b.f.original));
  remove(b.id);
  assert.ok(!fs.existsSync(base));
});

test('拒绝正在转录、生成封面、试听、等待验证、待核实和投稿中的删除', (t) => {
  const { store, create, queue, remove, previews } = fixture(t);
  const { id, task, f } = create();
  const blocked = () => {
    assert.throws(() => remove(id), { status: 409 });
    assert.ok(store.get(id));
    assert.ok(fs.existsSync(f.dubbed));
  };
  for (const status of ['queued', 'running']) {
    store.set('tasks', id, { status });
    blocked();
  }
  store.set('tasks', id, { status: 'cancelled' });
  queue.active.set(video, { id });
  blocked();
  queue.active.clear();
  queue.posterJobs.set(id, Promise.resolve());
  blocked();
  queue.posterJobs.delete(id);
  previews.child = {};
  previews.job = { video };
  blocked();
  previews.child = null;
  store.set('tasks', id, { status: 'ready' });
  const post = store.enqueue(task, config, account);
  for (const status of ['pending', 'sending', 'verification', 'unknown']) {
    store.set('posts', post, { status });
    blocked();
  }
  store.set('posts', post, { status: 'failed' });
  remove(id);
  assert.equal(store.posts()[0].task, null);
});

test('清理失败保持任务可重试，保护目录外文件和独立 CLI 成片', (t) => {
  const { store, create, remove, base, dir } = fixture(t);
  const { id, task, f } = create();
  const post = store.enqueue(task, config, account);
  store.set('posts', post, { status: 'submitted' });
  const other = path.join(path.dirname(f.dubbed), '普通话AI配音-ash.mp4');
  put(other);
  const lock = new DatabaseSync(path.join(base, '.job-lock.sqlite3'));
  try {
    lock.exec('BEGIN IMMEDIATE');
    assert.throws(() => remove(id), { status: 409 });
  } finally {
    lock.close();
  }
  const outside = path.join(dir, 'external');
  put(path.join(outside, 'keep'));
  const link = path.join(base, 'previews');
  fs.symlinkSync(outside, link, 'junction');
  assert.throws(() => remove(id), { status: 409 });
  assert.equal(store.posts()[0].task, id);
  assert.ok(fs.existsSync(f.dubbed));
  fs.unlinkSync(link);
  fs.unlinkSync(f.captions);
  remove(id);
  assert.ok(fs.existsSync(other));
  assert.ok(fs.existsSync(path.join(outside, 'keep')));
  assert.ok(!fs.existsSync(f.dubbed));
});

test('删除同音色任务保留独立的 RNNoise 成片、原片和音色记录', (t) => {
  const { create, remove, base, queue } = fixture(t);
  const { id, task, f } = create();
  const hybrid = queue.files({ ...task, originalMix: 'rnnoise:35,80' });
  const profile = path.join(base, '.custom-voice.json');
  put(profile);
  put(hybrid.dubbed);
  remove(id);
  assert.ok(!fs.existsSync(f.dubbed));
  for (const file of [hybrid.dubbed, profile, f.original]) assert.ok(fs.existsSync(file));
});
