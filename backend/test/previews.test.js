import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { Previews } from '../server/previews.js';
import { parseProgress } from '../server/queue.js';

const video = 'ONeM6YDmvqA';
const url = 'https://youtu.be/' + video;
const params = { url, start: 23, voice: 'adaptive' };
function fixture(t) {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-preview-'));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  const launches = [];
  const service = new Previews(output, (command, args) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    launches.push({ command, args, child });
    return child;
  });
  return { service, launches, output };
}
test('试听只调用单独的预览命令，同一片段防重复，缓存支持对比和费用恢复', (t) => {
  const { service, launches, output } = fixture(t);
  const result = service.generate(params);
  assert.equal(result.job.voice, 'adaptive');
  service.generate(params);
  assert.equal(launches.length, 1);
  assert.throws(() => service.generate({ ...params, voice: 'marin' }), /正在生成/);
  const [{ child, args }] = launches;
  assert.ok(args.includes('--preview'));
  assert.equal(args[args.indexOf('--voice') + 1], 'adaptive');
  assert.equal(args[args.indexOf('--start') + 1], '23');
  const outputPath = service.file(video, 23, 'adaptive');
  const dir = path.dirname(outputPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(outputPath, 'completed');
  fs.writeFileSync(service.file(video, 23, 'original'), 'original');
  fs.writeFileSync(path.join(dir, 'costs.json'), JSON.stringify({ cumulative: { usd: 0.023 } }));
  fs.writeFileSync(
    path.join(dir, '文稿与校验-adaptive.json'),
    JSON.stringify([{ start: '00:00:04,060', review: true, note: '核对术语' }]),
  );
  child.emit('close', 0);
  assert.equal(service.total, 0.023);
  const saved = service.generate(params);
  assert.equal(launches.length, 1);
  assert.equal(saved.clips.adaptive.cost, 0.023);
  assert.equal(saved.clips.adaptive.warnings[0].at, '00:04');
  assert.match(saved.clips.original.src, /23\/original$/);
  assert.deepEqual(service.state({ ...params, start: 0 }).clips, {});
  assert.equal(new Previews(output).total, 0.023);
  service.generate({ ...params, voice: 'marin' });
  assert.equal(launches.length, 2);
});
test('试听拦截非法文件路径、链接、起点和音色，出错后可手动重试', (t) => {
  const { service, launches } = fixture(t);
  for (const bad of [
    { url: 'https://example.org/video' },
    { start: '-1' },
    { start: '../' },
    { voice: 'constructor' },
    { voice: 'original' },
  ])
    assert.throws(() => service.generate({ ...params, ...bad }));
  assert.throws(() => service.file(video, 0, '../.env'));
  assert.throws(() => service.file('../', 0, 'original'));
  assert.throws(() => service.file(video, '../', 'adaptive'));
  assert.equal(launches.length, 0);
  service.generate(params);
  launches[0].child.stderr.write('处理失败：本次连接不可用\n');
  launches[0].child.emit('close', 1);
  assert.match(service.state(params).job.error, /连接不可用/);
  assert.equal(service.generate(params).job.error, undefined);
  assert.equal(launches.length, 2);
});
test('原声翻译及译文核对显示进度', () => {
  assert.equal(parseProgress('原声自适应及回听校验  3/3').progress, 89);
  const recovery = '配音恢复 第 13 段 00:02:17 · 自适应重试 1/2';
  assert.deepEqual(parseProgress(recovery, 24), { stage: recovery, progress: 24 });
  assert.equal(parseProgress('译文核对  1/1').progress, 90);
});

test('智能定制按视频共享音色，独立缓存各起点，前端不获取音色 ID', (t) => {
  const { service, launches, output } = fixture(t);
  const args = { ...params, voice: 'custom' };
  assert.equal(service.generate({ url, start: args.start }).customVoiceSaved, false);
  const [{ child, args: cli }] = launches;
  assert.equal(cli[cli.indexOf('--voice') + 1], 'custom');
  child.stdout.write('智能定制 · 创建并试听音色\n');
  assert.equal(service.state(args).job.stage, '智能定制 · 创建并试听音色');
  const file = service.file(video, 23, 'custom');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    path.join(output, video, '.custom-voice.json'),
    JSON.stringify({ type: 'prompt', id: 'voice_private', prompt: 'hidden' }),
  );
  fs.writeFileSync(file, 'preview');
  child.emit('close', 0);
  const saved = service.generate(args);
  assert.equal(launches.length, 1);
  assert.ok(saved.clips.custom.src.endsWith('/23/custom'));
  assert.equal(saved.customVoiceSaved, true);
  assert.ok(!JSON.stringify(saved).includes('voice_private'));
  const other = service.state({ ...args, start: 0 });
  assert.equal(other.customVoiceSaved, true);
  assert.equal(other.clips.custom, undefined);
  assert.equal(service.state({ url: 'https://youtu.be/rvPxbwVfRdk' }).customVoiceSaved, false);
  assert.equal(parseProgress('智能定制 · 复用已保存音色', 37).progress, 37);
  assert.equal(parseProgress('智能定制配音及回听校验  3/3').progress, 89);
});

test('试听按原声音量分开缓存，校验音量范围并传给工作进程', (t) => {
  const { service, launches } = fixture(t);
  for (const originalMix of [
    'rnnoise:35,101',
    'rnnoise:35,0',
    'rnnoise:../3,40',
    'rnnoise:',
    '101,101',
    '-1,90',
    '20,10',
    '0.5,10',
    '8,80/..',
    [],
    null,
  ])
    assert.throws(() => service.generate({ ...params, originalMix }), { status: 400 });
  const mix = { ...params, originalMix: '8,80' };
  const dry = service.file(video, 23, params.voice);
  fs.mkdirSync(path.dirname(dry), { recursive: true });
  fs.writeFileSync(dry, 'dry');
  assert.ok(service.generate(mix).job);
  const [{ args, child }] = launches;
  assert.equal(args[args.indexOf('--original-mix') + 1], '8,80');
  const file = service.file(video, 23, params.voice, mix.originalMix);
  assert.notEqual(dry, file);
  fs.writeFileSync(file, 'mixed');
  child.emit('close', 0);
  assert.match(service.generate(mix).clips.adaptive.src, /originalMix=8,80$/);
  assert.ok(!service.state({ ...params, originalMix: '0,100' }).clips.adaptive);
  assert.ok(service.state(params).clips.adaptive.src.endsWith('/adaptive'));
  assert.equal(launches.length, 1);
});

test('RNNoise 同音量下不复用动态压低试听，单独传递模式和返回播放地址', (t) => {
  const { service, launches } = fixture(t);
  const duck = service.file(video, 23, params.voice, '35,80');
  fs.mkdirSync(path.dirname(duck), { recursive: true });
  fs.writeFileSync(duck, 'duck');
  const options = { ...params, originalMix: 'rnnoise:35,80' };
  const mixed = service.file(video, 23, params.voice, options.originalMix);
  assert.notEqual(duck, mixed);
  assert.equal(service.generate(options).clips.adaptive, undefined);
  const [{ child, args }] = launches;
  assert.equal(args[args.indexOf('--original-mix') + 1], 'rnnoise:35,80');
  assert.equal(service.state({ ...params, originalMix: '35,80' }).job, null);
  fs.writeFileSync(mixed, 'rnnoise');
  child.emit('close', 0);
  const url = new URL(service.generate(options).clips.adaptive.src, 'http://localhost');
  assert.equal(url.searchParams.get('originalMix'), options.originalMix);
  assert.equal(launches.length, 1);
});
