import { worker } from './paths.js';
import { stopWorker, workerOptions } from './worker-process.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { defaultVoice, voices } from '../../shared/voices.js';
import { check, videoId } from './db.js';
import { root, urlFor } from './queue.js';

function startTime(value) {
  const start = Number(value);
  check(/^\d{1,6}$/.test(String(value)) && Number.isInteger(start), '请输入非负整数秒数');
  return start;
}

function cost(file) {
  try {
    return Number(JSON.parse(fs.readFileSync(file, 'utf8')).cumulative.usd) || 0;
  } catch {
    return 0;
  }
}

function warnings(file) {
  if (!fs.existsSync(file)) return [];
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
      .filter((c) => c.review)
      .map((c) => ({ at: c.start.slice(3, 8), note: c.note || '请核对语速、数字及回听结果。' }));
  } catch {
    return [];
  }
}

// Previews never enter the task or publication queue. Only expose known finished MP4 files.
export class Previews {
  constructor(output, launch = spawn, userId = 1) {
    this.userId = userId;
    this.output = output;
    this.launch = launch;
    this.costs = new Map();
    for (const relative of fs.globSync('*/previews/*/*/costs.json', { cwd: output })) {
      const file = path.join(output, relative);
      this.costs.set(file, cost(file));
    }
  }

  get total() {
    return [...this.costs.values()].reduce((a, b) => a + b, 0);
  }

  file(video, offset, voice) {
    check(/^[\w-]{11}$/.test(video) && ['original', ...voices].includes(voice), '找不到试听', 404);
    const folder = path.join(this.output, video, 'previews', String(startTime(offset)));
    return voice === 'original'
      ? path.join(folder, 'original.mp4')
      : path.join(folder, voice, '普通话AI配音-' + voice + '.mp4');
  }

  state({ url, start = 0 }) {
    const video = videoId(url);
    start = startTime(start);
    const clips = {};
    for (const voice of ['original', ...voices]) {
      const file = this.file(video, start, voice);
      if (!fs.existsSync(file)) continue;
      const ledger = path.join(path.dirname(file), 'costs.json');
      clips[voice] = {
        src: '/api/previews/' + [video, start, voice].join('/'),
        cost: this.costs.get(ledger) || 0,
        warnings:
          voice === 'original'
            ? []
            : warnings(path.join(path.dirname(file), '文稿与校验-' + voice + '.json')),
      };
    }
    const job = this.job;
    const current = job && job.video === video && job.start === start;
    return {
      video,
      start,
      clips,
      customVoiceSaved: fs.existsSync(path.join(this.output, video, '.custom-voice.json')),
      job: current ? { voice: job.voice, stage: job.stage, error: job.error } : null,
    };
  }

  generate(params, beforeStart = () => {}) {
    const { voice = defaultVoice } = params;
    check(voices.includes(voice), '音色无效');
    const state = this.state(params);
    if (state.clips[voice] || (state.job?.stage && state.job.voice === voice)) return state;
    check(!this.child, '另一个试听正在生成，请稍后再试。', 409);
    beforeStart();
    const { video, start } = state;
    const job = (this.job = { video, start, voice, stage: '正在准备原片' });
    const child = (this.child = this.launch(
      process.execPath,
      [
        worker,
        '--user-id',
        String(this.userId),
        urlFor(video),
        '--preview',
        '--start',
        String(start),
        '--voice',
        voice,
        '--output',
        this.output,
      ],
      { cwd: root, ...workerOptions },
    ));
    let error = '试听生成失败，请检查网络和视频是否可用。';
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on('line', (line) => {
        if (line.startsWith('正在截取')) job.stage = '截取原片';
        if (line.startsWith('分出'))
          job.stage = voice === 'adaptive' ? '翻译原声并回听校验' : '生成中文配音';
        if (/^(配音恢复 |智能定制 · |智能定制配音及回听校验 )/.test(line)) job.stage = line.trim();
        if (voice === 'custom' && /^(原声转写|中文翻译) /.test(line)) job.stage = line.trim();
        if (line.startsWith('译文核对 ')) job.stage = '核对译文';
        if (line.startsWith('正在合成')) job.stage = '合成试听视频';
        if (/^(处理失败|ERROR:|本地命令失败)/.test(line))
          error = line.replace(/https?:\/\/\S+|sk-[\w-]+/g, '[已隐藏]').slice(0, 210);
      });
    }
    child.once('error', () => {
      error = '无法启动试听，请检查 Node.js 环境。';
    });
    child.once('close', (code) => {
      const file = this.file(video, start, voice);
      const ledger = path.join(path.dirname(file), 'costs.json');
      this.costs.set(ledger, cost(ledger));
      this.child = null;
      job.stage = '';
      if (code !== 0 || !fs.existsSync(file)) job.error = error;
    });
    return this.state(params);
  }

  forget(video, voice) {
    const folder = path.join(this.output, video, 'previews') + path.sep;
    for (const file of this.costs.keys()) {
      if (file.startsWith(folder) && (!voice || path.basename(path.dirname(file)) === voice))
        this.costs.delete(file);
    }
    if (this.job?.video === video && (!voice || this.job.voice === voice)) this.job = null;
  }

  stop() {
    stopWorker(this.child);
  }
}
