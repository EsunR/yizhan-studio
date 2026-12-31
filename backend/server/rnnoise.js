import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { mixLevels } from '../../shared/mix.js';

// Resolve relative to the application, independent of the workspace, cwd and drive letter.
const models = path.resolve(import.meta.dirname, '../models');
const filter = 'arnndn=m=sh.rnnn:mix=-1';
const frame = 480; // 10 ms at 48 kHz, also the latency of FFmpeg's arnndn filter.
const minPause = 35;
const fadeIn = 13,
  fadeOut = 9; // 130 ms to original, 90 ms back to residual
const threshold = 10 ** (-38 / 10);

// Fail before downloading or making paid requests if a local FFmpeg lacks the filter.
export function checkRNNoise() {
  try {
    execFileSync(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=48000:cl=stereo',
        '-t',
        '0.1',
        '-filter_complex',
        pairedAudio(2),
        '-map',
        '[pair]',
        '-f',
        'null',
        '-',
      ],
      { cwd: models, stdio: 'pipe', windowsHide: true },
    );
  } catch (cause) {
    throw Error(
      'RNNoise 不可用，请检查 FFmpeg 的 arnndn 滤镜和 backend/models/sh.rnnn，或切换到动态压低原声。',
      { cause },
    );
  }
}

function pairedAudio(channels) {
  const stereo = channels === 2;
  const layout = stereo ? 'stereo' : 'mono';
  const join = stereo ? 'quad:map=0.0-FL|0.1-FR|1.0-BL|1.1-BR' : 'stereo:map=0.0-FL|1.0-FR';
  // One decode, one RNNoise pass. Each sample contains original channels then residuals.
  return [
    '[0:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=' +
      layout +
      ',apad=pad_len=960,asplit[raw][in]',
    '[in]' + filter + ',atrim=start_sample=480,asetpts=N/SR/TB[residual]',
    '[raw][residual]join=inputs=2:channel_layout=' + join + '[pair]',
  ].join(';');
}

// Hold at most 350 ms of undecided audio. In longer pauses only the last
// 90 ms need to stay buffered for the return to the residual track.
function mixer(fd, channels, mix) {
  const [low, high] = mixLevels(mix).map((n) => n / 100);
  const size = frame * channels;
  const ring = Array.from({ length: minPause }, () => new Float32Array(size * 2));
  const pcm = Buffer.allocUnsafe(32 * size * 2);
  let head = 0,
    pending = 0,
    quiet = 0,
    written = 0;

  function flush() {
    if (written) fs.writeFileSync(fd, pcm.subarray(0, written));
    written = 0;
  }
  function emit(samples, offset = -1, remaining = Infinity) {
    for (let i = 0; i < frame; i++) {
      const ratio =
        offset < 0
          ? 0
          : Math.min(1, (offset + i) / (fadeIn * frame), (remaining - i - 1) / (fadeOut * frame));
      const fade = ratio === 0 || ratio === 1 ? ratio : Math.sin((Math.PI * ratio) / 2) ** 2;
      for (let ch = 0; ch < channels; ch++) {
        const j = i * channels * 2 + ch;
        const value = samples[j + channels] * low * (1 - fade) + samples[j] * high * fade;
        pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value * 32768))), written);
        written += 2;
      }
    }
    if (written === pcm.length) flush();
  }
  function release(ending) {
    const offset = quiet >= minPause ? (quiet - pending) * frame : -1;
    emit(ring[head], offset, ending ? pending * frame : Infinity);
    head = (head + 1) % minPause;
    pending--;
  }
  function finishPause() {
    while (pending) release(true);
    quiet = 0;
  }
  return {
    push(samples) {
      // The original minus the rejected noise approximates the speaker.
      let power = 0;
      for (let i = 0; i < samples.length; i += 2 * channels)
        for (let ch = 0; ch < channels; ch++)
          power += (samples[i + ch] - samples[i + ch + channels]) ** 2;
      if (power >= threshold * size) {
        finishPause();
        emit(samples);
        return;
      }
      ring[(head + pending) % minPause].set(samples);
      pending++;
      quiet++;
      if (quiet >= minPause) while (pending > fadeOut) release(false);
    },
    end() {
      finishPause();
      flush();
    },
  };
}

export async function prepareBackground(file, dest, info, mix) {
  const channels = info.channels === 1 ? 1 : 2;
  const fd = fs.openSync(dest, 'w');
  let child;
  try {
    const out = mixer(fd, channels, mix);
    const samples = new Float32Array(frame * channels * 2);
    const bytes = Buffer.from(samples.buffer);
    let used = 0,
      error = '';
    child = spawn(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-threads',
        '1',
        '-i',
        path.resolve(file),
        '-filter_complex_threads',
        '1',
        '-filter_complex',
        pairedAudio(channels),
        '-map',
        '[pair]',
        '-t',
        String(Math.ceil(info.duration * 100) / 100),
        '-f',
        'f32le',
        'pipe:1',
      ],
      { cwd: models, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const closed = once(child, 'close').catch((e) => {
      error = e.message;
      return [-1];
    });
    child.stderr.setEncoding('utf8').on('data', (s) => {
      error = (error + s).slice(-500);
    });
    for await (const chunk of child.stdout) {
      for (let pos = 0; pos < chunk.length;) {
        const n = chunk.copy(bytes, used, pos);
        pos += n;
        used += n;
        if (used === bytes.length) {
          out.push(samples);
          used = 0;
        }
      }
    }
    const [code] = await closed;
    if (code !== 0) throw Error('RNNoise 背景音处理失败：' + error.trim().split('\n')[0]);
    if (used) {
      bytes.fill(0, used);
      out.push(samples);
    }
    out.end();
    if (!fs.fstatSync(fd).size) throw Error('RNNoise 未生成背景音');
  } finally {
    if (child?.pid && child.exitCode === null) child.kill();
    fs.closeSync(fd);
  }
}
