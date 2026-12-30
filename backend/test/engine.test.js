import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../server/pipeline.js';
import { adaptive, narrate, locked, bindVoice } from '../server/dub.js';
import { ff, split, pitchRange, fit, EmptyDub, RATE } from '../server/audio.js';
import { cost, ASR, LIVE, VOICE, Ledger } from '../server/ledger.js';
import { downloadArgs, probe } from '../server/media.js';
import { OpenAI } from '../server/openai.js';

const tone = (seconds = 2, hz = 125) =>
  Buffer.from(
    Int16Array.from(
      { length: RATE * seconds },
      (_, i) => Math.sin((i * hz * 2 * Math.PI) / RATE) * 10000,
    ).buffer,
  );
function dir(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yizhan-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}
function testLedger(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yizhan-ledger-'));
  const ledger = new Ledger(folder);
  t.after(() => {
    ledger.db.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return ledger;
}
const zh = '欢迎收看。';
const clip = () => ({ start: 0, end: RATE * 6, duration: 6, index: 0, zh });
function fakeLive(ids, frequencies = []) {
  return async (url, handle) => {
    assert.equal(url, 'live/sessions');
    let result, voice;
    const s = {
      send(type, data) {
        if (type === 'session.start') voice = data.session.audio.output.voice.id;
        if (type === 'session.instructions.append') assert.equal(data.delegation_id, null);
      },
      every() {},
      done(value) {
        result = value;
      },
    };
    handle({ type: 'open' }, s);
    ids.push(voice);
    handle({ type: 'session.started', session: { id: 'test' } }, s);
    handle({ type: 'session.output_transcript.delta', delta: zh }, s);
    handle({ type: 'session.usage.updated', usage: { seconds: 1 } }, s);
    for (const b of [tone(2, frequencies.shift()), Buffer.alloc(72000)])
      handle({ type: 'session.output_audio.delta', delta: b.toString('base64') }, s);
    handle({ type: 'session.closed', usage: { seconds: 4 } }, s);
    return result;
  };
}
test('不同起点的试听、整片及重配始终沿用通过音高校验的音色', async (t) => {
  const output = dir(t),
    vid = 'abc12345678',
    local = path.join(output, 'source.mp4');
  ff([
    '-f',
    'lavfi',
    '-i',
    'color=size=320x180:rate=10:duration=32',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=125:duration=32',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    local,
  ]);
  let creates = 0;
  const ids = [],
    connect = fakeLive(ids, [211, 125]);
  function factory(ledger, v) {
    const api = new OpenAI(ledger, v, connect);
    api.request = async (endpoint, p) => {
      assert.equal(endpoint, 'audio/voices');
      assert.equal(p.type, 'prompt');
      return { data: { id: 'voice_' + ++creates } };
    };
    api.transcribe = async (_, stage) => (stage === '原声转写' ? 'Welcome' : zh);
    api.translate = async (items) => items.forEach((c) => (c.zh = zh));
    return api;
  }
  const opts = {
    output,
    local,
    vid,
    resolution: 720,
    voice: 'custom',
    jobs: 2,
    start: 0,
    preview: true,
  };
  for (const start of [0, 14]) {
    await run({ ...opts, start }, factory);
    const rendered = path.join(
      output,
      vid,
      'previews',
      String(start),
      'custom',
      '普通话AI配音-custom.mp4',
    );
    assert.equal(probe(rendered).duration, Math.min(32 - start, 30));
    const calls = ids.length;
    await run({ ...opts, start }, factory);
    assert.equal(ids.length, calls);
  }
  await run({ ...opts, resolution: 1080, preview: false }, factory);
  const original = path.join(output, vid, 'original');
  assert.equal(probe(path.join(original, '普通话AI配音-custom.mp4')).duration, 32);
  assert.match(fs.readFileSync(path.join(original, '中文字幕-custom.srt'), 'utf8'), /欢迎收看/);
  assert.equal(creates, 2);
  assert.equal(ids[0], 'voice_1');
  assert.ok(ids.length >= 4 && ids.slice(1).every((x) => x === 'voice_2'));
  const costs = JSON.parse(fs.readFileSync(path.join(output, vid, 'previews/0/custom/costs.json')));
  assert.equal(costs.cumulative.items[0].usage.seconds, 8);
  const ledger = new Ledger(path.join(output, vid));
  const api = factory(ledger, 'custom');
  await bindVoice(api, path.join(output, vid), [], Buffer.alloc(0));
  await api.speak(zh, true);
  assert.equal(ids.at(-1), 'voice_2');
  ledger.db.close();
});
test('静音与超长配音处理、音高、分段及长停顿', () => {
  assert.equal(pitchRange(tone())[1], 125);
  assert.throws(() => fit(Buffer.alloc(RATE), RATE), EmptyDub);
  assert.ok(fit(tone(4), RATE).samples.length <= RATE);
  assert.equal(split(Buffer.concat([tone(), Buffer.alloc(96000), tone()])).length, 2);
  assert.ok(split(tone(40)).every((c) => c.duration <= 17.5));
});
test('计费区分分钟、部分用量及缓存音频', () => {
  assert.equal(cost(ASR, { seconds: 60 }).usd, 0.0045);
  assert.deepEqual(cost(LIVE, {}, 30), { usd: 0.025, estimated: true });
  assert.equal(cost(VOICE, {}).usd, null);
  assert.equal(
    cost(VOICE, {
      input_tokens: 11,
      output_tokens: 12,
      input_token_details: {
        audio_tokens: 10,
        cached_tokens: 2,
        cached_tokens_details: { audio_tokens: 2 },
      },
      output_token_details: { audio_tokens: 11 },
    }).usd,
    (0.6 + 80 + 0.6 + 2.4 + 220) / 1e6,
  );
});
test('原声连续失败时按停顿切开，两半均可播放', async (t) => {
  const ledger = testLedger(t);
  let calls = 0;
  const api = {
    ledger,
    transcribe: async () => zh,
    interpret: async () => {
      if (++calls <= 3) throw new EmptyDub();
      return { text: zh, pcm: tone() };
    },
  };
  const result = await adaptive(api, clip(), tone(6));
  assert.equal(result.details.recovery, 'split');
  assert.ok(result.details.review);
  assert.equal(calls, 5);
  await adaptive(api, clip(), tone(6));
  assert.equal(calls, 7);
});
test('自适应无法输出时整段用 Cedar 补配，鉴权错误不能触发补配', async (t) => {
  const ledger = testLedger(t);
  const api = {
    ledger,
    transcribe: async () => zh,
    translate: async () => {},
    speak: async (s, retry, v) => {
      assert.equal(v, 'cedar');
      return tone();
    },
    interpret: async () => {
      throw new EmptyDub();
    },
  };
  const result = await adaptive(api, clip(), tone(6));
  assert.equal(result.details.recovery, 'fixed');
  api.interpret = async () => {
    throw Error('鉴权失败');
  };
  await assert.rejects(adaptive(api, clip(), tone(6, 150)), /鉴权/);
});
test('手动模式数字错误自动重配一次，选择更符合文稿的版本', async () => {
  let calls = 0;
  const api = {
    voice: 'ash',
    speak: async () => tone(),
    transcribe: async () => (++calls === 1 ? '共 12 次' : '共 20 次'),
  };
  const result = await narrate(api, { ...clip(), zh: '共 20 次' });
  assert.equal(result.details.retries, 1);
  assert.equal(result.details.review, false);
});
test('定制音色丢失时拒绝换声，SQLite 任务锁可恢复', async (t) => {
  const folder = dir(t);
  fs.mkdirSync(folder + '/previews/0/custom', { recursive: true });
  fs.writeFileSync(folder + '/previews/0/custom/普通话AI配音-custom.mp4', '');
  await assert.rejects(bindVoice({}, folder, [], null), /丢失/);
  await locked(folder, 'job', async () => {
    await assert.rejects(
      locked(folder, 'job', async () => {}),
      /处理中/,
    );
  });
  await locked(folder, 'job', async () => {});
});
test('下载器保留分辨率与片段参数', () => {
  const args = downloadArgs('url', 1080, 'out', 15);
  assert.ok(args.includes('res:1080,hdr:sdr,vcodec:h264'));
  assert.ok(args.includes('*15-46'));
  assert.equal(args.at(-1), 'url');
});

test('自适应协议发送全部原声、接收尾音，复用缓存后不计第二次费用', async (t) => {
  const ledger = testLedger(t);
  const input = tone(1),
    received = [];
  let calls = 0;
  const api = new OpenAI(ledger, 'adaptive', async (url, handle) => {
    calls++;
    assert.match(url, /realtime\/translations/);
    let result, tick;
    const s = {
      send(type, d) {
        if (type === 'session.update') assert.equal(d.session.audio.output.language, 'zh');
        if (type === 'session.input_audio_buffer.append')
          received.push(Buffer.from(d.audio, 'base64'));
      },
      every(cb) {
        tick = cb;
      },
      stop() {
        tick = null;
      },
      done(data) {
        result = data;
      },
    };
    handle({ type: 'session.created', session: { id: 'mock' } }, s);
    handle({ type: 'session.updated' }, s);
    for (let i = 0; i <= 10; i++) tick();
    assert.equal(tick, null);
    handle({ type: 'session.output_audio.delta', delta: tone().toString('base64') }, s);
    handle({ type: 'session.output_transcript.delta', delta: zh }, s);
    handle({ type: 'session.closed' }, s);
    return result;
  });
  const take = await api.interpret(input);
  assert.deepEqual(Buffer.concat(received), input);
  assert.equal(take.text, zh);
  assert.deepEqual(await api.interpret(input), take);
  assert.equal(calls, 1);
  assert.equal(ledger.summary().usd, +(0.034 / 60).toFixed(8));
});
test('手动音色使用独立缓存，固定音色接口不会收到自适应标识', async (t) => {
  const ledger = testLedger(t);
  const requested = [];
  const api = new OpenAI(ledger, 'ash', async (url, handle) => {
    let result;
    const s = {
      send(type, { response }) {
        assert.equal(type, 'response.create');
        requested.push(response.audio.output.voice);
      },
      done(value) {
        result = value;
      },
    };
    handle({ type: 'open' }, s);
    handle({ type: 'response.output_audio.delta', delta: tone().toString('base64') }, s);
    handle(
      {
        type: 'response.done',
        response: { status: 'completed', id: 'abc', usage: { input_tokens: 3, output_tokens: 10 } },
      },
      s,
    );
    return result;
  });
  await api.speak(zh);
  await api.speak(zh);
  await api.speak(zh, false, 'cedar');
  assert.deepEqual(requested, ['ash', 'cedar']);
  assert.equal(ledger.hits, 1);
});

test('工作台和命令行共用 data/output，工作台数据库位于 data/studio', async (t) => {
  const { root, studioDir, outputDir, worker } = await import('../server/paths.js');
  const { Queue } = await import('../server/queue.js');
  const { execFileSync } = await import('node:child_process');
  assert.equal(studioDir, path.join(root, 'data', 'studio'));
  assert.equal(new Queue(null, null, studioDir).output, path.join(root, 'data', 'output'));
  assert.equal(outputDir, path.join(root, 'data', 'output'));

  const home = dir(t);
  const video = 'abc12345678';
  const folder = path.join(home, 'data', 'output', video, '1080p');
  fs.mkdirSync(folder, { recursive: true });
  // A cached job exercises the CLI without a download, credentials or billable calls.
  ff([
    '-f',
    'lavfi',
    '-i',
    'color=size=320x180:duration=1',
    '-f',
    'lavfi',
    '-i',
    'anullsrc',
    '-t',
    '1',
    path.join(folder, 'source.mp4'),
  ]);
  fs.writeFileSync(path.join(folder, 'title.txt'), 'title');
  fs.writeFileSync(
    path.join(folder, 'titles.json'),
    JSON.stringify({ originalTitle: 'title', zhTitle: '标题' }),
  );
  for (const name of ['普通话AI配音-custom.mp4', '中文字幕-custom.srt', '文稿与校验-custom.json'])
    fs.writeFileSync(path.join(folder, name), '');
  execFileSync(process.execPath, [worker, 'https://youtu.be/' + video], {
    env: { ...process.env, YIZHAN_HOME: home },
  });
  assert.equal(fs.existsSync(path.join(home, 'output')), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, '..', 'costs.json'))).current.usd, 0);
});
