<script setup>
import { ref, watch, computed, nextTick } from 'vue';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Download,
  Captions,
  AudioLines,
  MonitorPlay,
  FileDown,
  Search,
} from '@lucide/vue';
import { file, time, parseSRT } from './api.js';
const props = defineProps({ task: Object });
const version = ref(props.task.available.dubbed ? 'dubbed' : 'original');
const video = ref(null),
  shell = ref(null),
  current = ref(0),
  playing = ref(false),
  muted = ref(false),
  speed = ref(1),
  duration = ref(props.task.duration || 0);
const cues = ref([]),
  query = ref(''),
  list = ref(null),
  error = ref(false),
  started = ref(false),
  follow = ref(true);
const available = computed(() => props.task.available);
const source = computed(() => file(props.task, version.value));
const active = computed(() =>
  cues.value.findIndex((c) => c.start <= current.value && c.end > current.value),
);
const lines = computed(() =>
  cues.value.filter((c) => c.text.toLowerCase().includes(query.value.toLowerCase())),
);
let restore = false;
defineExpose({
  pause() {
    restore = false;
    video.value?.pause();
  },
});
function toggle() {
  if (playing.value) video.value.pause();
  else
    video.value.play().catch(() => {
      error.value = true;
    });
}
function seek(t) {
  current.value = t;
  video.value.currentTime = t;
  started.value = true;
}
function switchTo(v) {
  if (v === version.value) return;
  restore = playing.value;
  version.value = v;
  error.value = false;
}
function init() {
  const el = video.value;
  duration.value = el.duration;
  if (current.value > 0) el.currentTime = Math.min(current.value, el.duration);
  el.playbackRate = speed.value;
  el.muted = muted.value;
  if (restore) el.play().catch(() => {});
  restore = false;
}
watch(
  () => available.value.dubbed,
  (v) => {
    if (v && !playing.value) switchTo('dubbed');
  },
);
watch(
  () => available.value.captions,
  async (v) => {
    if (v) {
      const r = await fetch(file(props.task, 'captions'));
      if (r.ok) cues.value = parseSRT(await r.text());
    }
  },
  { immediate: true },
);
watch([active, follow], async () => {
  if (!follow.value || !started.value || query.value) return;
  await nextTick();
  const row = list.value?.querySelector('.now');
  if (row) list.value.scrollTop = row.offsetTop - 48;
});
function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (shell.value.requestFullscreen) shell.value.requestFullscreen();
  else video.value.webkitEnterFullscreen?.();
}
function cycle() {
  const rates = [1, 1.25, 1.5, 2, 0.75];
  speed.value = rates[(rates.indexOf(speed.value) + 1) % rates.length];
  video.value.playbackRate = speed.value;
}
</script>
<template>
  <div
    class="stage"
    ref="shell"
    :class="{ playing }"
    tabindex="0"
    @keydown.space.self.prevent="toggle"
    @keydown.left.self.prevent="seek(Math.max(0, current - 5))"
    @keydown.right.self.prevent="seek(Math.min(duration, current + 5))"
  >
    <video
      ref="video"
      :key="source"
      :src="source"
      :poster="started ? '' : file(task, 'poster')"
      preload="metadata"
      playsinline
      @play="
        playing = true;
        started = true;
      "
      @pause="playing = false"
      @loadedmetadata="init"
      @ended="playing = false"
      @timeupdate="current = $event.target.currentTime"
      @click="toggle"
      @dblclick="fullscreen"
      @error="error = true"
    ></video>
    <span v-if="error" class="play-error">播放失败，请下载文件后查看</span>
    <button v-if="!playing && !error" class="play" @click="toggle" aria-label="播放">
      <Play fill="white" />
    </button>
    <div class="controls">
      <input
        aria-label="视频进度"
        class="bar"
        type="range"
        min="0"
        :max="duration || 1"
        step=".05"
        :value="current"
        @input="seek(+$event.target.value)"
        :style="{ '--played': (100 * current) / (duration || 1) + '%' }"
      />
      <div>
        <button @click="toggle" :aria-label="playing ? '暂停' : '播放视频'">
          <Pause v-if="playing" fill="white" /><Play v-else fill="white" />
        </button>
        <button
          @click="
            muted = !muted;
            video.muted = muted;
          "
          aria-label="静音"
        >
          <VolumeX v-if="muted" /><Volume2 v-else />
        </button>
        <span>{{ time(current) }} <em>/</em> {{ time(duration) }}</span
        ><button class="rate" title="切换倍速" @click="cycle">{{ speed }}×</button
        ><button @click="fullscreen" aria-label="全屏"><Maximize /></button>
      </div>
    </div>
  </div>
  <div class="tools">
    <div class="toggle">
      <button
        :disabled="!available.dubbed"
        :class="{ on: version === 'dubbed' }"
        @click="switchTo('dubbed')"
      >
        <AudioLines />中文成片
      </button>
      <button
        :disabled="!available.original"
        :class="{ on: version === 'original' }"
        @click="switchTo('original')"
      >
        <MonitorPlay />原视频
      </button>
    </div>
    <div class="download">
      <a v-if="available.captions" :href="file(task, 'captions') + '?download=1'" class="btn"
        ><FileDown />字幕 SRT</a
      >
      <a :href="source + '?download=1'" class="btn"><Download />下载视频</a>
    </div>
  </div>
  <div class="subtitles" v-if="available.captions">
    <div class="subhead">
      <h3>
        <Captions />中文字幕 <small>{{ cues.length }}</small>
      </h3>
      <label class="search"><Search /><input v-model="query" placeholder="搜索字幕" /></label>
    </div>
    <div class="lines" ref="list" @wheel="follow = false" @touchstart="follow = false">
      <button
        v-for="c of lines"
        :key="c.start"
        :class="{ now: c === cues[active] && started }"
        @click="
          seek(c.start);
          follow = true;
          if (!playing) toggle();
        "
      >
        <span>{{ time(c.start) }}</span>{{ c.text }}
      </button>
      <p v-if="!lines.length">没有匹配的字幕</p>
    </div>
    <button v-if="!follow" class="link" @click="follow = true">跟随当前播放位置</button>
  </div>
</template>
