import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { Store } from '../server/db.js';
import { Queue } from '../server/queue.js';

function fixture(t) {
  const store = new Store(':memory:');
  const queue = new Queue(store, {}, '.');
  let created = 0;
  const add = (video, extra) =>
    store.add({
      video,
      title: video,
      resolution: 720,
      voice: 'cedar',
      created: ++created,
      ...extra,
    });
  t.after(() => {
    queue.stop();
    store.db.close();
  });
  return { store, queue, add };
}

test('运行中可以补位，全站最多三个任务，同一工作区的相同视频互斥且不阻塞后面的任务', async (t) => {
  const { store, queue, add } = fixture(t);
  const other = fixture(t);
  const calls = [];
  const hold = Promise.withResolvers();
  const slow = Promise.withResolvers();
  const first = add('a');
  const sibling = add('a', { voice: 'ash' });
  const work = (db) => async (task) => {
    calls.push(task.id);
    await (task.id === first ? slow : hold).promise;
    db.complete(task.id, {});
  };
  queue.work = work(store);
  other.queue.work = work(other.store);
  const done = queue.run();
  assert.deepEqual(calls, [first]);
  const b = add('b'),
    c = add('c'),
    d = add('d');
  const second = queue.run();
  const remote = other.add('a');
  const remoteDone = other.queue.run();
  assert.deepEqual(calls, [first, b, c]);
  assert.equal(store.get(d).status, 'queued');
  assert.equal(other.store.get(remote).status, 'queued');
  hold.resolve();
  await flush();
  assert.deepEqual(calls, [first, b, c, remote, d]);
  assert.equal(store.get(sibling).status, 'queued');
  slow.resolve();
  await Promise.all([done, second, remoteDone]);
  assert.deepEqual(calls, [first, b, c, remote, d, sibling]);
  assert.ok(store.all().every((task) => task.status === 'ready'));
  assert.equal(queue.busy, false);
});

test('首次执行后最多重试九次，第 3、6 次重试失败各等待五分钟，等待不占并发', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const { store, queue, add } = fixture(t);
  const id = add('a');
  const tries = [];
  const hold = Promise.withResolvers();
  queue.work = async (task) => {
    if (task.id !== id) {
      await hold.promise;
      return store.complete(task.id, {});
    }
    tries.push(task.retryCount);
    throw Error('网络超时');
  };
  await queue.run();
  assert.deepEqual(tries, [0, 1, 2, 3]);
  assert.equal(store.get(id).nextRetryAt, 301000);
  assert.equal(store.get(id).status, 'queued');
  assert.equal(store.get(id).error, '网络超时');
  assert.equal(queue.busy, false);
  for (const v of ['b', 'c', 'd']) add(v);
  const done = queue.run();
  assert.equal(queue.active.size, 3);
  hold.resolve();
  await done;
  t.mock.timers.tick(299999);
  await flush();
  assert.equal(tries.length, 4);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(tries, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(store.get(id).nextRetryAt, 601000);
  t.mock.timers.tick(300000);
  await flush();
  assert.equal(store.get(id).status, 'failed');
  assert.equal(store.get(id).nextRetryAt, null);
  assert.equal(store.get(id).retryCount, 9);
  t.mock.timers.tick(600000);
  await queue.run();
  assert.deepEqual(tries, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('重启沿用剩余等待时间，等待中取消不会复活，手动重试重新计数', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const { store, queue, add } = fixture(t);
  const a = add('a'),
    b = add('b');
  queue.work = async () => {
    throw Error('连接中断');
  };
  await queue.run();
  queue.stop();
  t.mock.timers.tick(120000);
  store.recover();
  const resumed = new Queue(store, {}, '.');
  t.after(() => resumed.stop());
  const tries = [];
  resumed.work = async (task) => {
    tries.push([task.id, task.retryCount]);
    store.complete(task.id, {});
  };
  await resumed.run();
  resumed.cancel(store.get(a));
  assert.equal(store.get(a).nextRetryAt, null);
  t.mock.timers.tick(179999);
  await flush();
  assert.deepEqual(tries, []);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(tries, [[b, 4]]);
  assert.equal(store.get(a).status, 'cancelled');
  resumed.retry(store.get(a));
  await resumed.run();
  assert.deepEqual(tries, [
    [b, 4],
    [a, 0],
  ]);
});

test('取消一个运行任务后即刻重新排队，旧进程的错误不影响新任务或其他进程', async (t) => {
  const { store, queue, add } = fixture(t);
  const a = add('a'),
    b = add('b');
  const hold = Promise.withResolvers();
  let count = 0;
  queue.work = async (task) => {
    if (task.id === a && ++count === 1) {
      await hold.promise;
      throw Error('已停止');
    }
    store.complete(task.id, {});
  };
  const done = queue.run();
  queue.cancel(store.get(a));
  queue.retry(store.get(a));
  const again = queue.run();
  assert.equal(count, 1);
  assert.equal(store.get(b).status, 'ready');
  hold.resolve();
  await Promise.all([done, again]);
  assert.equal(count, 2);
  assert.equal(store.get(a).status, 'ready');
  assert.equal(store.get(a).retryCount, 0);
});

test('明确的密钥或额度错误不反复请求，其他视频仍可成功并串行投稿一次', async (t) => {
  const { store, queue, add } = fixture(t);
  const bad = add('a');
  const auto = { config: { title: '测试' }, account: { name: '测试', uid: '1' } };
  const b = add('b', { auto });
  const c = add('c', { auto });
  queue.work = async (task) => {
    if (task.id === bad) throw Error('OpenAI 请求失败 HTTP 429 (insufficient_quota)');
    if (!task.retryCount) throw Error('OpenAI 请求失败 HTTP 429 (rate_limit_exceeded)');
    store.complete(task.id, {});
  };
  const sent = [];
  const hold = Promise.withResolvers();
  queue.send = async (post) => {
    sent.push(post.task);
    await hold.promise;
    store.set('posts', post.id, { status: 'submitted' });
  };
  const done = queue.run();
  await flush();
  assert.equal(store.get(bad).retryCount, 0);
  assert.equal(store.get(bad).status, 'failed');
  assert.equal(store.get(b).retryCount, 1);
  assert.equal(store.get(c).status, 'ready');
  assert.equal(sent.length, 1);
  hold.resolve();
  await done;
  assert.deepEqual(sent.sort(), [b, c].sort());
});
