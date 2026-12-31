import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { Store, postData, videoId } from '../server/db.js';
import { Bili, receipt, publishArgs } from '../server/bili.js';
import { Queue, parseProgress, taskTitles, urlFor } from '../server/queue.js';
import { postTitle } from '../../shared/titles.js';
import { parseSRT } from '../../frontend/api.js';
import { UploadVerification } from '../server/verification.js';
import { uploadPart } from '../server/upos.js';
import { Categories } from '../server/categories.js';
import { fallbackCategories } from '../../shared/categories.js';
import { OpenAI } from '../server/openai.js';
import { sampleTranscript, recommend } from '../server/post-metadata.js';

const postInput = {
  title: '示例：从基础开始',
  tags: '学习，编程',
  tid: 231,
  description: '测试',
};
const config = postData({ ...postInput, visibility: 'private' });
const account = { uid: '1234', name: '模拟账号' };
const task = { video: 'rvPxbwVfRdk', resolution: 1080, title: '视频', voice: 'cedar' };
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
  const db = new Store(path.join(dir, 'test.sqlite3'));
  t.after(() => {
    db.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const sent = [];
  const bili = {
    refresh: async () => ({ status: 'online', ...account }),
    submit: async (...args) => {
      sent.push(args);
      return 'BV1234567890';
    },
  };
  const queue = new Queue(db, bili, dir, path.join(dir, 'output'));
  return { db, dir, queue, sent, bili };
}
function makeReady(ctx, automatic = true) {
  const { db, queue } = ctx;
  const id = db.add({ ...task, auto: automatic ? { config, account } : null });
  db.set('tasks', id, { status: 'running' });
  db.complete(id, { duration: 100 });
  const file = queue.files(db.get(id)).dubbed;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'test');
  return id;
}
test('分区离线表、并发刷新和跨重启缓存按账号隔离', async (t) => {
  const { dir, bili } = fixture(t);
  const catalog = new Categories(bili, dir);
  assert.equal((await catalog.list()).length, 120);
  assert.equal(new Set(fallbackCategories.map((c) => c.parent)).size, 20);
  assert.equal(fallbackCategories.find((c) => c.id === 232).name, '科工机械');
  bili.state = { ...account, status: 'online' };
  let calls = 0;
  bili.call = async (_, args) => {
    calls++;
    assert.ok(args.includes('--read-only'));
    return { success: true, data: { items: [{ id: 999, name: '新增', parent_name: '测试' }] } };
  };
  const [a, b] = await Promise.all([catalog.list(), catalog.list()]);
  assert.deepEqual(a, b);
  assert.deepEqual(await new Categories(bili, dir).list(), [
    { id: 999, name: '新增', parent: '测试' },
  ]);
  assert.equal(calls, 1);
  bili.state.uid = 'other';
  bili.call = async () => {
    throw Error('offline');
  };
  assert.deepEqual(await catalog.list(), fallbackCategories);
});

test('生成预览只发有限的中文文稿，能编辑后投稿，不重复调用或计费', async (t) => {
  const ctx = fixture(t);
  const { queue, db, sent } = ctx;
  const id = makeReady(ctx, false);
  const task = db.get(id);
  const files = queue.files(task);
  fs.writeFileSync(
    files.report,
    JSON.stringify([
      { zh: '起点' + '甲'.repeat(4000) + '终点', original: '绝不发送', heard: '重复内容' },
    ]),
  );
  const request = t.mock.method(OpenAI.prototype, 'request', async function (endpoint, body) {
    assert.equal(this.userId, 1);
    assert.equal(endpoint, 'responses');
    const { transcript } = JSON.parse(body.input);
    assert.equal(transcript.length, 2000);
    assert.ok(transcript.startsWith('起点') && transcript.endsWith('终点'));
    assert.doesNotMatch(body.input, /绝不发送|重复内容/);
    assert.equal(body.text.format.schema.properties.tid.enum.length, 120);
    return {
      data: {
        status: 'completed',
        usage: { input_tokens: 200, output_tokens: 10 },
        output: [
          {
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({ tid: 229, tags: ['排版', '字体', '排版'] }),
              },
            ],
          },
        ],
      },
    };
  });
  const input = postData({ title: '排版设计', visibility: 'private' });
  const preview = await queue.metadata(task, input);
  assert.equal(preview.tid, 229);
  assert.equal(preview.tags, '排版,字体');
  assert.equal(db.posts().length, 0);
  assert.equal(sent.length, 0);
  const cost = db.get(id).cost;
  assert.ok(cost > 0);
  await queue.metadata(task, input);
  db.enqueue(task, { ...preview, tags: '排版,平面设计' }, account);
  await queue.run();
  assert.equal(request.mock.callCount(), 1);
  assert.equal(db.get(id).cost, cost);
  assert.equal(sent[0][1].tags, '排版,平面设计');
  assert.equal(sent[0][1].visibility, 'private');
});

test('自动投稿从字幕生成分区和标签，上传前保存结果', async (t) => {
  const ctx = fixture(t);
  const { queue, db, sent } = ctx;
  const id = db.add({ ...task, auto: { config: postData({}), account } });
  db.set('tasks', id, { status: 'running' });
  db.complete(id, { zhTitle: '游戏实测' });
  const files = queue.files(db.get(id));
  fs.mkdirSync(path.dirname(files.captions), { recursive: true });
  fs.writeFileSync(files.dubbed, 'video');
  fs.writeFileSync(
    files.captions,
    '1\r\n00:00:00,000 --> 00:00:01,200\r\n掌机\r\n\r\n2\r\n00:00:01,200 --> 00:00:02,000\r\n运行游戏',
  );
  assert.equal(sampleTranscript(files), '掌机 运行游戏');
  const model = t.mock.method(OpenAI.prototype, 'structured', async () => ({
    tid: 17,
    tags: ['掌机', '游戏', 'Steam'],
  }));
  await queue.run();
  assert.equal(model.mock.callCount(), 1);
  assert.equal(sent[0][1].tid, 17);
  assert.equal(sent[0][1].tags, '掌机,游戏,Steam');
  assert.deepEqual(db.posts()[0].config, sent[0][1]);
});

test('单项自动补齐不改手动值，拒绝非法回复或分区', async () => {
  const choose = async (post, result) =>
    recommend({ structured: async () => result }, postData(post), fallbackCategories, '主题');
  assert.equal((await choose({ tid: 95 }, { tid: 17, tags: ['掌机'] })).tid, 95);
  assert.equal((await choose({ tags: '手动' }, { tid: 95, tags: ['其他'] })).tags, '手动');
  await assert.rejects(choose({}, { tid: 9999, tags: ['合法'] }), /分区/);
  await assert.rejects(choose({}, { tid: 95, tags: [] }), /标签/);
  await assert.rejects(choose({}, { tid: 95, tags: ['一,二'] }), /标签/);
  assert.throws(() => postData({ tid: 'bad' }), /分区/);
  assert.throws(() => publishArgs('video', postData({}), 'source'), /分区/);
});

test('生成失败保留失败记录，不上传也不暴露模型异常详情', async (t) => {
  const ctx = fixture(t);
  const id = makeReady(ctx, false);
  const { queue, db, sent } = ctx;
  const task = db.get(id);
  await assert.rejects(queue.metadata(task, postData({})), /文稿/);
  fs.writeFileSync(queue.files(task).report, JSON.stringify([{ zh: '中文视频' }]));
  t.mock.method(OpenAI.prototype, 'structured', async () => {
    throw Error('内部错误详情');
  });
  db.enqueue(task, postData({ title: '投稿' }), account);
  await queue.run();
  assert.equal(sent.length, 0);
  assert.equal(db.posts()[0].status, 'failed');
  assert.match(db.posts()[0].error, /尚未上传/);
  assert.doesNotMatch(db.posts()[0].error, /内部错误详情/);
});
test('生成中取消投稿，迟到的建议不会触发上传', async (t) => {
  const ctx = fixture(t);
  const id = makeReady(ctx, false);
  const { queue, db, sent } = ctx;
  const task = db.get(id);
  fs.writeFileSync(queue.files(task).report, JSON.stringify([{ zh: '🚀'.repeat(1300) }]));
  const sample = sampleTranscript(queue.files(task));
  assert.ok(sample.length <= 2000 && sample.isWellFormed());
  const post = db.enqueue(task, postData({ title: '模拟投稿' }), account);
  t.mock.method(OpenAI.prototype, 'structured', async () => {
    db.set('posts', post, { status: 'failed', error: '已取消投稿' });
    return { tid: 231, tags: ['测试'] };
  });
  await queue.run();
  assert.equal(sent.length, 0);
  assert.equal(db.posts()[0].error, '已取消投稿');
});
test('只接受 YouTube 的单视频链接', () => {
  for (const value of [
    'https://youtu.be/rvPxbwVfRdk?t=100',
    'https://www.youtube.com/watch?v=rvPxbwVfRdk&list=1',
    'https://youtube.com/shorts/rvPxbwVfRdk',
  ])
    assert.equal(videoId(value), task.video);
  for (const url of [
    'file:///etc/passwd',
    'https://example.com/watch?v=rvPxbwVfRdk',
    'https://youtu.be/..',
    'https://youtube.com/watch?v=x',
  ])
    assert.throws(() => videoId(url));
  assert.equal(postData({ ...config, tags: '' }).tags, '');
  assert.throws(() => postData({ ...config, tags: '长'.repeat(21) }));
  assert.equal(config.tags, '学习,编程');
});
test('原标题和译名均保留，自动命名采用译名，自定义任务名不参与投稿', (t) => {
  const { db, queue } = fixture(t);
  const pair = { originalTitle: 'The AI race', zhTitle: '人工智能竞赛' };
  const id = db.add({ ...task, title: '自己的任务名' });
  const meta = queue.files(db.get(id)).titles;
  fs.mkdirSync(path.dirname(meta), { recursive: true });
  fs.writeFileSync(meta, JSON.stringify(pair));
  for (const title of [task.video, pair.originalTitle]) {
    assert.deepEqual(taskTitles({ ...task, title }, meta), { ...pair, title: pair.zhTitle });
  }
  db.set('tasks', id, { status: 'running' });
  db.complete(id, taskTitles(db.get(id), meta));
  const ready = db.get(id);
  assert.equal(ready.title, '自己的任务名');
  assert.equal(ready.originalTitle, pair.originalTitle);
  assert.equal(ready.zhTitle, pair.zhTitle);
  db.enqueue(ready, postData({ ...config, title: '' }), account);
  assert.equal(db.posts()[0].config.title, '【中配】人工智能竞赛');
});
test('投稿标题只添加一次前缀，区分默认标题截短与自定义标题超限', () => {
  assert.equal(postData({ ...config, title: ' 【中配】【中配】 新标题 ' }).title, '【中配】新标题');
  assert.equal(postData({ ...config, title: '手动改写' }).title, '【中配】手动改写');
  assert.equal(postTitle('甲'.repeat(75) + '🚀末尾'), '【中配】' + '甲'.repeat(75) + '🚀');
  assert.throws(() => postData({ ...config, title: '乙'.repeat(77) }), /80/);
  assert.throws(() => postData({ ...config, title: '【中配】' }));
});
test('自动投稿保持用户填写的独立标题和可见范围', (t) => {
  const { db } = fixture(t);
  const id = db.add({
    ...task,
    auto: { account, config: postData({ ...config, title: '特定标题' }) },
  });
  db.set('tasks', id, { status: 'running' });
  db.complete(id, { originalTitle: 'The AI race', zhTitle: '人工智能竞赛' });
  assert.equal(db.posts()[0].config.title, '【中配】特定标题');
  assert.equal(db.posts()[0].config.visibility, 'private');
});
test('进度及中英文字幕时间轴', () => {
  assert.deepEqual(parseProgress('正在翻译视频标题'), { stage: '翻译视频标题', progress: 11 });
  assert.equal(parseProgress('普通话配音及回听校验  1/2').progress, 63);
  assert.equal(parseProgress('正在合成 11 条字幕与 AI 配音…').progress, 92);
  assert.deepEqual(parseSRT('\ufeff1\r\n01:00:02,500 --> 01:00:04,250\r\n你好\r\nWorld\r\n'), [
    { start: 3602.5, end: 3604.25, text: '你好 World' },
  ]);
});
test('真实 CLI 预演默认公开和显式仅自己可见，不上传视频', async (t) => {
  const { dir } = fixture(t),
    cli = new Bili(dir);
  const args = publishArgs('sample', config, urlFor(task.video));
  assert.ok(
    args.includes('--copyright=2') && args.includes('--dry-run') && !args.includes('--yes'),
  );
  assert.ok(args.includes('--source=' + urlFor(task.video)));
  const result = await cli.call(path.join(dir, 'test.json'), args);
  assert.equal(result.data.dry_run, true);
  assert.equal(result.data.preview.studio.title, config.title);
  assert.equal(result.data.preview.studio.is_only_self, 1);
  assert.equal(result.data.preview.studio.copyright, 2);
  assert.equal(result.data.preview.studio.source, urlFor(task.video));
  assert.equal(result.data.preview.precheck.valid, true);
  assert.equal(result.data.preview.submit, 'Web');
  assert.throws(() => receipt(result));
  const defaultPost = postData(postInput);
  assert.equal(defaultPost.visibility, 'public');
  const pub = await cli.call(cli.file, publishArgs('sample', defaultPost, urlFor(task.video)));
  assert.equal(pub.data.dry_run, true);
  assert.equal(pub.data.preview.studio.is_only_self, 0);
  assert.throws(() => postData({ ...config, visibility: 'other' }));
  assert.throws(() =>
    publishArgs('sample', { ...config, visibility: undefined }, urlFor(task.video)),
  );
});
test('预检缺少私密标记时拒绝执行正式投稿', async (t) => {
  const { dir } = fixture(t),
    cli = new Bili(dir);
  cli.state = account;
  cli.uploadFile = async () => 'sample';
  let calls = 0;
  cli.call = async (file, args) => {
    calls++;
    assert.ok(args.includes('--dry-run'));
    return {
      success: true,
      data: {
        dry_run: true,
        preview: {
          submit: 'Web',
          precheck: { valid: true },
          studio: {
            ...config,
            copyright: 2,
            source: urlFor(task.video),
            videos: [{ filename: 'sample' }],
          },
        },
      },
    };
  };
  cli.identify = async () => account;
  await assert.rejects(cli.submit('sample.mp4', config, urlFor(task.video)), {
    beforeSubmit: true,
  });
  assert.equal(calls, 1);
});
test('提交只替换预演标志，保留同一视频、转载来源和私密设置，切换账号后拒绝提交', async (t) => {
  const { dir } = fixture(t);
  const cli = new Bili(dir);
  cli.state = account;
  cli.uploadFile = async () => 'sample';
  cli.identify = async () => account;
  const dryRun = cli.call.bind(cli);
  let submits = 0,
    preview;
  cli.call = async (file, args) => {
    if (args.includes('--dry-run')) {
      preview = args;
      return dryRun(file, args);
    }
    submits++;
    assert.deepEqual(
      args,
      preview.map((a) => (a === '--dry-run' ? '--yes' : a)),
    );
    assert.ok(args.includes('--is-only-self=1'));
    return { success: true, data: { submitted: true, bvid: 'BV1234567890' } };
  };
  assert.equal(await cli.submit('sample.mp4', config, urlFor(task.video)), 'BV1234567890');
  cli.identify = async () => ({ uid: '9999' });
  await assert.rejects(cli.submit('sample.mp4', config, urlFor(task.video)), {
    beforeSubmit: true,
  });
  assert.equal(submits, 1);
});
test('B 站拒绝预上传时保留原因且不泄露原始日志', async (t) => {
  const { dir } = fixture(t);
  const cli = new Bili(dir);
  cli.state = account;
  cli.uploadFile = async () => {
    throw Object.assign(new Error('sensitive'), { stdout: '{"error":{"code":"RATE_LIMITED"}}' });
  };
  await assert.rejects(
    cli.submit('sample.mp4', config, urlFor(task.video)),
    (error) =>
      error.beforeSubmit && error.message.includes('601') && !error.message.includes('sensitive'),
  );
});
test('区分已提交、无 BV 号的回执和不确定结果', () => {
  assert.equal(receipt({ success: true, data: { uploaded: true } }), null);
  assert.equal(receipt({ success: true, data: { bvid: 'BV1234567890' } }), 'BV1234567890');
  assert.throws(() => receipt({ success: false }));
  assert.throws(() => receipt({ success: true, data: {} }));
});
test('自动投稿只将中文成片发送一次', async (t) => {
  const ctx = fixture(t),
    id = makeReady(ctx);
  const { db, queue, sent } = ctx;
  await Promise.all([queue.run(), queue.run()]);
  assert.equal(db.posts()[0].status, 'submitted');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], queue.files(db.get(id)).dubbed);
  assert.throws(() => db.enqueue(db.get(id), config, account));
  assert.throws(() => db.add(task));
});
test('手动模式先预览且切换账号后阻止上传', async (t) => {
  const ctx = fixture(t),
    id = makeReady(ctx, false);
  assert.equal(ctx.db.posts().length, 0);
  ctx.db.enqueue(ctx.db.get(id), config, account);
  ctx.bili.refresh = async () => ({ status: 'online', uid: '9876' });
  await ctx.queue.run();
  assert.equal(ctx.db.posts()[0].status, 'failed');
  assert.equal(ctx.sent.length, 0);
});
test('601 后短信核验通过才续传，保留原账号与私密配置，连续提交只有一次生效', async (t) => {
  const ctx = fixture(t);
  const id = makeReady(ctx);
  const { db, queue, bili, dir } = ctx;
  const file = queue.files(db.get(id)).dubbed;
  const credentials = path.join(dir, 'mock.json');
  fs.writeFileSync(
    credentials,
    JSON.stringify({
      cookie_info: { cookies: [{ name: 'bili_jct', value: 'local-test' }] },
      token_info: { mid: 1234 },
    }),
  );
  bili.state = { status: 'online', ...account };
  let attempts = 0,
    posted = 0,
    parts = 0,
    sms = 0;
  const request = async (url, options) => {
    const { hostname, pathname, searchParams } = new URL(url);
    if (pathname === '/preupload') {
      if (!searchParams.has('gaia_vtoken'))
        return Response.json({ code: 601, detail: { v_voucher: 'voucher' } });
      assert.equal(searchParams.get('gaia_vtoken'), 'verified');
      return Response.json({
        OK: 1,
        endpoint: '//upos.bilivideo.cn',
        upos_uri: 'upos://test/translated.mp4',
        biz_id: 567,
        chunk_size: 3,
        auth: 'upload-key',
      });
    }
    if (pathname.endsWith('/register'))
      return Response.json({
        code: 0,
        data: { type: 'sms', token: 'challenge', mid: 1234, sms: { tel: '123****4455' } },
      });
    if (pathname.endsWith('/sendMsg')) {
      sms++;
      return Response.json({ code: 0 });
    }
    if (pathname.endsWith('/validate')) {
      assert.equal(options.body.get('token'), 'challenge');
      return Response.json({
        code: 0,
        data: { is_valid: options.body.get('code') === '123456' ? 1 : 0, grisk_id: 'verified' },
      });
    }
    assert.equal(hostname, 'upos.bilivideo.cn');
    assert.equal(options.headers.Cookie, undefined);
    if (searchParams.has('uploads')) return Response.json({ upload_id: 'upload' });
    if (options.method === 'PUT') {
      parts++;
      return new Response('');
    }
    assert.equal(JSON.parse(options.body).parts.length, 2);
    return Response.json({ OK: 1 });
  };
  bili.submit = async (submittedFile, post, source, verification) => {
    attempts++;
    if (!verification)
      throw Object.assign(new Error('601'), { beforeSubmit: true, needsVerification: true });
    assert.equal(submittedFile, file);
    assert.equal(post.visibility, 'private');
    assert.equal(await verification.upload(file, account.uid), 'translated');
    posted++;
    return 'BV1234567890';
  };
  await queue.run();
  const record = db.posts()[0];
  assert.equal(record.status, 'verification');
  assert.throws(() => db.enqueue(db.get(id), config, account));
  const verify = (action, code) =>
    queue.verification(
      record.id,
      action,
      code,
      (uid) => new UploadVerification(credentials, uid, request),
    );
  const prompt = await verify('start');
  assert.deepEqual(prompt, { type: 'sms', tail: '4455', sent: false, retryAfter: 0 });
  assert.equal(sms, 0);
  await assert.rejects(verify('confirm', '123456'));
  await verify('send');
  await assert.rejects(verify('send'));
  assert.equal(sms, 1);
  await assert.rejects(verify('confirm', '111111'));
  await queue.run();
  assert.equal(attempts, 1);
  bili.state.uid = '9000';
  await assert.rejects(verify('confirm', '123456'));
  bili.state.uid = account.uid;
  const results = await Promise.allSettled([
    verify('confirm', '123456'),
    verify('confirm', '123456'),
  ]);
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1);
  await queue.run();
  assert.equal(db.posts()[0].id, record.id);
  assert.equal(db.posts()[0].status, 'submitted');
  assert.equal(db.posts().length, 1);
  assert.equal(posted, 1);
  assert.equal(parts, 2);
  assert.ok(!JSON.stringify(db.posts()).includes('challenge'));
});
test('回查只接受同账号同稿件的明确可见范围', async (t) => {
  const { dir } = fixture(t),
    b = new Bili(dir);
  fs.writeFileSync(b.file, JSON.stringify({ token_info: { mid: 1234, access_token: 'mock' } }));
  const id = 'BV1234567890';
  const checkVisibility = async (prop) =>
    b.readVisibility(id, { uid: account.uid, config }, async () =>
      Response.json({
        code: 0,
        data: { archive: { title: config.title, bvid: id, ...prop } },
      }),
    );
  assert.equal(await checkVisibility({ is_only_self: 1 }), 'private');
  assert.equal(await checkVisibility({ is_only_self: 0 }), 'mismatch');
  assert.equal(await checkVisibility({ is_only_self: 1, bvid: 'BV0000000000' }), 'unverified');
  assert.equal(await checkVisibility({}), 'unverified');
});
test('不向第三方地址发送上传凭据或成片', async () => {
  let requested = false;
  await assert.rejects(
    uploadPart('example.mp4', { endpoint: '//bilivideo.cn.invalid', auth: 'fake' }, () => {
      requested = true;
    }),
  );
  assert.equal(requested, false);
});
test('网络异常和程序中断都不会自动重复投稿', async (t) => {
  const ctx = fixture(t),
    id = makeReady(ctx);
  ctx.bili.submit = async () => {
    throw new Error('lost connection');
  };
  await ctx.queue.run();
  const p = ctx.db.posts()[0];
  assert.equal(p.status, 'unknown');
  assert.throws(() => ctx.db.enqueue(ctx.db.get(id), config, account));
  ctx.db.set('posts', p.id, { status: 'sending' });
  ctx.db.recover();
  assert.equal(ctx.db.posts()[0].status, 'unknown');
});
test('排队期间取消后不生成自动投稿', async (t) => {
  const { db, queue } = fixture(t);
  const id = db.add({ ...task, auto: { config, account } });
  queue.cancel(db.get(id));
  await queue.run();
  assert.equal(db.get(id).status, 'cancelled');
  assert.equal(db.get(id).auto, null);
  assert.equal(db.posts().length, 0);
});
test('已导入任务可读取标准目录中的原片、成片和字幕', (t) => {
  const { queue } = fixture(t);
  const folder = path.join(queue.output, task.video, '720p');
  fs.mkdirSync(folder, { recursive: true });
  const names = {
    original: 'source.mp4',
    dubbed: '普通话AI配音-cedar.mp4',
    captions: '中文字幕-cedar.srt',
  };
  for (const name of Object.values(names)) fs.writeFileSync(path.join(folder, name), '');
  const files = queue.files({ ...task, id: 'legacy', resolution: 720, imported: 1 });
  for (const [key, name] of Object.entries(names))
    assert.equal(files[key], path.join(folder, name));
});
test('25 秒缓存视频通过真实 Node.js 转录入口再模拟自动投稿', async (t) => {
  const { db, queue, sent } = fixture(t);
  const id = db.add({
    ...task,
    title: task.video,
    originalMix: '8,80',
    auto: { account, config: postData({ ...config, title: '' }) },
  });
  const files = queue.files(db.get(id));
  fs.mkdirSync(path.dirname(files.dubbed), { recursive: true });
  execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=size=1920x1080:rate=1:duration=25',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=24000:cl=mono',
    '-t',
    '25',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-c:a',
    'aac',
    files.original,
  ]);
  fs.copyFileSync(files.original, files.dubbed);
  fs.writeFileSync(files.report, '[]');
  fs.writeFileSync(files.captions, '1\n00:00:00,000 --> 00:00:01,000\n测试字幕\n');
  const titles = { originalTitle: 'Inside data centers', zhTitle: '走进数据中心' };
  fs.writeFileSync(path.join(path.dirname(files.titles), 'title.txt'), titles.originalTitle);
  fs.writeFileSync(files.titles, JSON.stringify(titles));
  await queue.run();
  assert.equal(db.get(id).status, 'ready', db.get(id).error);
  assert.equal(db.get(id).width, 1920);
  assert.equal(db.get(id).cost, 0);
  assert.equal(db.get(id).originalTitle, titles.originalTitle);
  assert.equal(db.get(id).title, titles.zhTitle);
  assert.equal(sent[0][1].title, '【中配】走进数据中心');
  assert.equal(sent.length, 1);
  assert.equal(db.posts()[0].status, 'submitted');
});
