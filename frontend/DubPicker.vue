<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  AudioLines,
  Headphones,
  LoaderCircle,
  Pause,
  SlidersHorizontal,
  Sparkles,
} from '@lucide/vue';
import VoicePicker from './VoicePicker.vue';
import { api } from './api.js';
import { mixLevels, rnPrefix, usesRNNoise } from '../shared/mix.js';
import { manualVoices, voiceName } from '../shared/voices.js';

const voice = defineModel({ type: String, required: true });
const originalMix = defineModel('originalMix', { type: String, required: true });
const mode = computed(() =>
  !originalMix.value ? 'off' : usesRNNoise(originalMix.value) ? 'rnnoise' : 'duck',
);
const volumes = ref({ duck: [8, 80], rnnoise: [35, 80] });
if (originalMix.value) volumes.value[mode.value] = mixLevels(originalMix.value);
const levels = computed(() => volumes.value[mode.value]);
const levelNames = computed(() =>
  mode.value === 'rnnoise' ? ['抑制后背景', '停顿原声'] : ['配音时', '长间隙'],
);
function selectMix(next) {
  if (next === 'off') originalMix.value = '';
  else originalMix.value = (next === 'rnnoise' ? rnPrefix : '') + volumes.value[next].join(',');
}
function changeLevel(index, input) {
  const [speech, gap] = levels.value;
  const value = input.valueAsNumber;
  levels.value[index] = index === 0 ? Math.min(gap, value) : Math.max(speech, value);
  input.value = levels.value[index];
  selectMix(mode.value);
}
const props = defineProps({ url: { type: String, required: true }, previous: String });
const emit = defineEmits(['preview', 'working']);
const adaptive = computed(() => voice.value === 'adaptive');
const custom = computed(() => voice.value === 'custom');
const manual = ref(
  [voice.value, props.previous].find((id) => manualVoices.includes(id)) || 'cedar',
);
const picker = ref(null);
const video = ref(null);
const offset = ref(0);
const state = ref(null);
const selected = ref('');
const error = ref('');
const pending = ref(false);
const playing = ref(false);
const listening = computed(() => playing.value && selected.value === voice.value);
const stage = computed(() => state.value?.job?.stage);
const working = computed(() => pending.value || Boolean(stage.value));
const clips = computed(() => state.value?.clips || {});
const current = computed(() => clips.value[selected.value]);
const validStart = computed(
  () => Number.isInteger(offset.value) && offset.value >= 0 && offset.value <= 999999,
);
let timer,
  sequence = 0,
  resume = false,
  at = 0;

function show(id) {
  if (id === selected.value || !clips.value[id]) return;
  const player = video.value;
  at = player && !player.ended ? player.currentTime : 0;
  resume = Boolean(player && !player.paused);
  playing.value = false;
  selected.value = id;
}
function togglePreview() {
  if (!clips.value[voice.value]) return lookup(true);
  if (selected.value !== voice.value) {
    show(voice.value);
    resume = true;
  } else if (video.value?.paused) {
    video.value.play().catch(() => {
      error.value = '暂时无法播放，请点击视频重试。';
    });
  } else video.value?.pause();
}
function ready({ target }) {
  if (target !== video.value) return;
  if (at > 0 && at < target.duration) target.currentTime = at;
  if (resume) target.play().catch(() => {});
  resume = false;
}
function sample() {
  video.value?.pause();
  resume = false;
  emit('preview');
}
function play() {
  playing.value = true;
  picker.value?.stop();
  emit('preview');
}

async function lookup(generate = false, poll = false) {
  const id = ++sequence;
  clearTimeout(timer);
  const url = props.url.trim(),
    start = offset.value,
    mix = originalMix.value;
  if (!url || !validStart.value) return;
  if (generate) {
    pending.value = true;
    sample();
    picker.value?.stop();
  }
  error.value = '';
  try {
    const data = generate
      ? await api('previews', { url, start, voice: voice.value, originalMix: mix })
      : await api('previews?' + new URLSearchParams({ url, start, originalMix: mix }));
    if (id !== sequence) return;
    state.value = data;
    if (data.job?.stage) {
      timer = setTimeout(() => lookup(false, true), 1200);
    } else if (data.job?.error && data.job.voice === voice.value) error.value = data.job.error;
    if (clips.value[voice.value] && (generate || poll || !selected.value)) show(voice.value);
    if (!current.value) show('original');
  } catch (e) {
    if (id === sequence && (generate || poll)) {
      error.value = e.message;
      state.value = null;
    }
  } finally {
    if (id === sequence) pending.value = false;
  }
}
watch(working, (v) => emit('working', v));
watch(voice, (id) => {
  if (manualVoices.includes(id)) manual.value = id;
  error.value = '';
  if (clips.value[id]) show(id);
  else sample();
});
watch(
  [() => props.url, offset, originalMix],
  () => {
    ++sequence;
    clearTimeout(timer);
    pending.value = false;
    state.value = null;
    selected.value = '';
    error.value = '';
    resume = false;
    playing.value = false;
    if (props.url.trim() && validStart.value) timer = setTimeout(() => lookup(), 350);
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  sequence++;
  clearTimeout(timer);
  video.value?.pause();
  emit('working', false);
});
</script>

<template>
  <section class="dubbing">
    <div class="title">配音模式</div>
    <div class="mode" role="group" aria-label="配音模式">
      <button type="button" :aria-pressed="custom" @click="voice = 'custom'">
        <Sparkles />智能定制音色
      </button>
      <button type="button" :aria-pressed="!adaptive && !custom" @click="voice = manual">
        <SlidersHorizontal />手动选择音色
      </button>
      <button type="button" :aria-pressed="adaptive" @click="voice = 'adaptive'">
        <AudioLines />原声自适应
      </button>
    </div>
    <p v-if="adaptive">
      跟随原声的音高与说话风格。遇到空白配音会自动重试、重新切分，仍失败的片段用 Cedar
      补配并标记复核。
    </p>
    <template v-else-if="custom">
      <p>沿用手动模式的中文翻译和回听校验，根据原声音高与语速设计一种 AI 音色。</p>
      <p v-if="state?.customVoiceSaved" class="saved" role="status">
        已保存本视频的定制音色。更换试听起点或清晰度，整片仍使用同一音色。
      </p>
      <p v-else>首次试听确定音色后，整片会复用该音色。也可以直接开始转录，自动选声。</p>
    </template>
    <VoicePicker v-else ref="picker" v-model="voice" @preview="sample" />
    <div class="mix">
      <label class="mix-choice">
        原声处理
        <select :value="mode" :disabled="working" @change="selectMix($event.target.value)">
          <option value="off">关闭 · 仅中文配音</option>
          <option value="duck">动态压低原声</option>
          <option value="rnnoise">RNNoise + 动态混音</option>
        </select>
      </label>
      <div v-if="originalMix" class="levels">
        <p v-if="mode === 'rnnoise'">
          本地降噪抑制原片人声，停顿达到 0.35 秒时恢复原声。可能残留人声或损失部分音乐。
        </p>
        <p v-else>配音时降低整条原音轨的音量，间隙达到 1 秒时恢复。原片人声仍可能听见。</p>
        <label v-for="(label, index) in levelNames" :key="label"
          >{{ label }}
          <input
            type="range"
            min="0"
            max="100"
            :value="levels[index]"
            :disabled="working"
            :aria-label="label + (mode === 'rnnoise' ? '音量' : '原声音量')"
            :aria-valuetext="levels[index] + '%'"
            @input="changeLevel(index, $event.target)"
          />
          <output>{{ levels[index] }}%</output>
        </label>
        <p>
          {{
            mode === 'rnnoise'
              ? '背景音量不能超过停顿时的原声音量。'
              : '配音时的原声音量不能超过长间隙音量。'
          }}
        </p>
      </div>
    </div>
    <div class="trial">
      <div class="trial-tools">
        <label
          >起点<input
            aria-label="试听起点（秒）"
            v-model.number="offset"
            type="number"
            step="1"
            min="0"
            max="999999"
          />秒</label
        >
        <button
          type="button"
          class="btn"
          :disabled="working || !url.trim() || !validStart"
          @click="togglePreview"
        >
          <LoaderCircle v-if="working" class="spin" /><Pause v-else-if="listening" /><Headphones
            v-else
          />
          {{
            working
              ? '生成中'
              : listening
                ? '暂停试听'
                : clips[voice]
                  ? '播放试听'
                  : '生成 30 秒试听'
          }}
        </button>
      </div>
      <p v-if="!validStart" class="err">请输入有效的非负整数秒数。</p>
      <p v-else-if="working" aria-live="polite">{{ stage || '准备试听' }} · 关闭窗口后仍会继续</p>
      <p v-else-if="!clips[voice]">
        {{ url.trim() ? '' : '填入视频链接后，' }}使用原片试听，{{
          adaptive
            ? '通常约 $0.02–0.03，重试和补配另计'
            : custom
              ? '按语音会话时长、转写、翻译和回听用量计费，重试另计'
              : '按 API 用量计费'
        }}。已有版本免费复用。
      </p>
      <p v-else>
        已缓存 {{ voiceName(voice) }} ·
        {{ clips[voice].cost ? '试听累计约 $' + clips[voice].cost.toFixed(4) : '复用本地视频' }} ·
        重播免费
      </p>
      <p v-if="error" class="err" role="alert">{{ error }}</p>
      <template v-if="current">
        <div class="choices" role="group" aria-label="切换试听版本">
          <button
            v-for="(_, id) in clips"
            :key="id"
            type="button"
            :aria-pressed="selected === id"
            @click="show(id)"
          >
            {{ voiceName(id) }}
          </button>
        </div>
        <video
          :key="current.src"
          ref="video"
          controls
          playsinline
          preload="metadata"
          :src="current.src"
          :aria-label="voiceName(selected) + '试听'"
          @loadedmetadata="ready"
          @play="play"
          @pause="playing = false"
          @error="error = '无法播放试听，请重新打开或检查本地文件。'"
        />
        <p>切换试听会保留进度。整片将使用{{ voiceName(voice) }}。</p>
        <details v-if="current.warnings?.length" class="review">
          <summary>有 {{ current.warnings.length }} 段建议复核</summary>
          <p v-for="item in current.warnings" :key="item.at">{{ item.at }} · {{ item.note }}</p>
        </details>
      </template>
    </div>
  </section>
</template>

<style scoped>
.dubbing,
.trial {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.title {
  font-weight: 500;
}
.mode {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  padding: 4px;
  border-radius: 10px;
  background: var(--bg);
}
.mode button,
.choices button {
  border-radius: 7px;
  padding: 9px 4px;
  gap: 6px;
  font-size: 13px;
  color: #515b71;
}
.mode button[aria-pressed='true'] {
  color: var(--rose);
  background: white;
  box-shadow: 0 1px 4px #31364a1a;
  font-weight: 600;
}
.dubbing p {
  font-size: 12px;
  line-height: 1.55;
  color: #687288;
  margin: 0;
}
.mix {
  background: #f6f7fa;
  border-radius: 9px;
}
.mix-choice {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 16px;
  padding: 12px 14px;
}
.mix-choice select {
  padding: 7px 8px;
  font-size: 13px;
}
.levels {
  padding: 0 14px 12px;
}
.levels label {
  display: grid;
  grid-template-columns: 5em minmax(0, 1fr) 42px;
  align-items: center;
  font-size: 13px;
}
.levels output {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.levels input[type='range'] {
  accent-color: var(--pink);
  padding: 0;
  margin: 0;
  height: 30px;
  cursor: pointer;
}
.levels input:focus-visible {
  outline: 2px solid var(--pink);
}
.levels p {
  margin-top: 5px;
}
.trial {
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  gap: 8px;
}
.dubbing .saved {
  color: #197257;
}
@media (max-width: 530px) {
  .mode button {
    flex-direction: column;
    font-size: 12px;
    gap: 3px;
  }
}
.trial-tools,
.trial-tools label,
.choices {
  display: flex;
  flex-direction: row;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  font-size: 13px;
}
.trial-tools {
  justify-content: space-between;
}
.trial-tools .btn {
  font-size: 13px;
  color: var(--rose);
  min-height: 34px;
  padding: 7px 10px;
}
.trial-tools label input[type='number'] {
  width: 80px;
  padding: 7px 8px;
  font-variant-numeric: tabular-nums;
}
.choices button {
  padding: 5px 10px;
  font-size: 12px;
  background: var(--bg);
}
.choices button[aria-pressed='true'] {
  color: var(--rose);
  background: var(--blush);
  font-weight: 600;
}
.trial video {
  display: block;
  width: 100%;
  background: #151720;
  aspect-ratio: 16/9;
  border-radius: 7px;
  max-height: 27vh;
}
.trial p.err {
  color: #c13f28;
}
.review {
  font-size: 12px;
  color: #9b5308;
}
.review summary {
  cursor: pointer;
}
.review p {
  margin-top: 6px;
  color: #80542b;
}
</style>
