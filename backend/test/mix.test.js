import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ff, RATE, raw, pcm16, scanSource, split } from '../server/audio.js';
import { checkRNNoise, prepareBackground } from '../server/rnnoise.js';
import { run } from '../server/pipeline.js';
import { captions, probe, render } from '../server/media.js';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-mix-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('分块扫描跨越 10 秒边界时保持原片分段和截断位置', (t) => {
  const file = temp(t) + '/source.pcm';
  const data = ff(['-f', 'lavfi', '-i', 'sine=frequency=250:duration=28', ...raw, 'pipe:1']);
  data.fill(0, RATE * 18, RATE * 22);
  fs.writeFileSync(file, data);
  const fd = fs.openSync(file, 'r');
  try {
    for (const count of [10 * RATE, 10 * RATE + 36, 24 * RATE, 30 * RATE])
      assert.deepEqual(scanSource(fd, count), split(data.subarray(0, count * 2)));
  } finally {
    fs.closeSync(fd);
  }
});

// Measure each test tone independently, including the original under a non-silent dub.
function level(samples, start, hz) {
  let x = 0,
    y = 0;
  const n = RATE / 10;
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * hz * i) / RATE;
    const v = samples[Math.round(start * RATE) + i];
    x += v * Math.cos(a);
    y += v * Math.sin(a);
  }
  return (2 * Math.hypot(x, y)) / n;
}

for (const channels of [1, 2])
  test('混音保持配音、声道和时长，短停顿不回升，长间隙平滑恢复 · ' + channels, async (t) => {
    const tmp = temp(t),
      file = tmp + '/source.mp4',
      audio = tmp + '/dub.pcm',
      out = tmp + '/out.mp4';
    ff([
      '-f',
      'lavfi',
      '-i',
      'color=size=320x180:rate=10:duration=6',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=220:duration=6',
      '-ac',
      channels,
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      file,
    ]);
    ff(['-f', 'lavfi', '-i', 'sine=frequency=600:duration=6', ...raw, audio]);
    const info = probe(file);
    const clips = [
      [1, 2],
      [2.5, 3.5],
    ].map(([a, b]) => ({ start: a * RATE, end: b * RATE }));
    const read = (f) => pcm16(ff(['-i', f, '-vn', ...raw, 'pipe:1']));
    const source = level(read(file), 0.3, 220);
    const run = async (originalMix) => {
      await render({
        file,
        tmp,
        info,
        draw: captions(info).draw,
        cues: [[1000, 2000, '测试']],
        out,
        audio,
        srt: tmp + '/out.srt',
        clips,
        originalMix,
      });
      assert.equal(probe(out).channels, originalMix ? channels : 1);
      return read(out);
    };
    const dry = await run('');
    assert.ok(level(dry, 0.3, 220) < source * 0.01);
    const mixed = await run('8,80');
    const hybrid = await run('rnnoise:35,80');
    assert.ok(Math.abs(level(hybrid, 1.5, 600) / level(dry, 1.5, 600) - 1) < 0.05);
    assert.ok(level(hybrid, 0.3, 220) > 10);
    const gain = (s) => level(mixed, s, 220) / source;
    for (const s of [0.25, 4.5, 5.8]) assert.ok(Math.abs(gain(s) - 0.8) < 0.05, String(gain(s)));
    for (const s of [1.5, 2.2, 3.2]) assert.ok(Math.abs(gain(s) - 0.08) < 0.025, String(gain(s)));
    assert.ok(gain(3.6) > 0.2 && gain(3.6) < 0.55);
    assert.ok(Math.abs(level(mixed, 1.5, 600) / level(dry, 1.5, 600) - 1) < 0.05);
  });

test('原声自适应跳过的无对白片段保持间隙音量，启用混音不会覆盖旧成片', async (t) => {
  const output = temp(t);
  const local = path.join(output, 'source.mp4');
  ff([
    '-f',
    'lavfi',
    '-i',
    'color=size=320x180:rate=10:duration=6',
    '-f',
    'lavfi',
    '-i',
    "sine=frequency=220:duration=6,volume=enable='between(t,2,4)':volume=0",
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    local,
  ]);
  const vid = 'abc12345678';
  const dir = path.join(output, vid, 'original');
  fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, '普通话AI配音-adaptive.mp4');
  fs.writeFileSync(old, 'old');
  const tone = ff(['-f', 'lavfi', '-i', 'sine=frequency=600:duration=2', ...raw, 'pipe:1']);
  let segments = 0;
  await run({ output, local, vid, voice: 'adaptive', jobs: 1, originalMix: '0,100' }, (ledger) => ({
    ledger,
    transcribe: async (_, stage) =>
      stage === '配音校验' ? '测试' : ++segments === 1 ? '' : 'Test',
    interpret: async () => ({ pcm: tone, text: '测试' }),
    fields: async () => ({}),
  }));
  assert.equal(segments, 2);
  assert.equal(fs.readFileSync(old, 'utf8'), 'old');
  const file = path.join(dir, '普通话AI配音-adaptive-原声0-100.mp4');
  const result = pcm16(ff(['-i', file, '-vn', ...raw, 'pipe:1']));
  assert.ok(level(result, 1, 220) > 3500);
  assert.ok(level(result, 5, 220) < 50);
  assert.ok(level(result, 5, 600) > 500);
  assert.ok(!fs.readdirSync(dir).some((name) => name.startsWith('.render-')));
});

test('RNNoise 对持续低电平的原声平滑恢复，保留立体声方向和结尾', async (t) => {
  checkRNNoise();
  const tmp = temp(t);
  const input = path.join(tmp, "测试 ' A.wav");
  const bed = path.join(tmp, 'background.pcm');
  ff([
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.004*sin(2*PI*300*t)|0.002*sin(2*PI*500*t):s=48000:d=2',
    input,
  ]);
  const info = { channels: 2, duration: 2 };
  await prepareBackground(input, bed, info, 'rnnoise:0,80');
  const samples = pcm16(fs.readFileSync(bed));
  assert.equal(samples.length, 2 * 48000 * 2);
  const peak = (start, channel) => {
    let max = 0;
    for (let i = 0; i < 480; i++)
      max = Math.max(max, Math.abs(samples[(start * 480 + i) * 2 + channel]));
    return max;
  };
  assert.ok(peak(0, 0) < 5);
  assert.ok(peak(6, 0) > 35 && peak(6, 0) < 75);
  assert.ok(peak(100, 0) > 100 && peak(100, 0) < 108);
  assert.ok(peak(100, 1) > 48 && peak(100, 1) < 56);
  assert.ok(peak(199, 0) < 5);
  await prepareBackground(input, bed, { ...info, duration: 0.34 }, 'rnnoise:0,80');
  assert.ok(pcm16(fs.readFileSync(bed)).every((x) => x === 0));
});
