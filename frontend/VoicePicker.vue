<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';
import { Play, Square } from '@lucide/vue';
import { manualVoices as voices, voiceName as name } from '../shared/voices.js';

const voice = defineModel({ type: String, required: true });
const emit = defineEmits(['preview']);
const playing = ref('');
const progress = ref(0);
const error = ref('');
let audio;

function stop() {
  const last = audio;
  audio = null;
  playing.value = '';
  progress.value = 0;
  last?.pause();
}

function preview(id) {
  const same = playing.value === id;
  stop();
  error.value = '';
  if (same) return;

  emit('preview');
  const clip = new Audio('/voices/' + id + '.mp3');
  audio = clip;
  playing.value = id;
  // Ignore events from a previous sample when switching quickly.
  clip.ontimeupdate = () => {
    if (clip === audio && clip.duration) progress.value = clip.currentTime / clip.duration;
  };
  clip.onended = clip.onpause = () => {
    if (clip === audio) stop();
  };
  clip.onerror = () => {
    if (clip !== audio) return;
    stop();
    error.value = name(id) + ' 试听失败，请重试。';
  };
  clip.play().catch(clip.onerror);
}

watch(voice, (selected) => {
  if (playing.value !== selected) stop();
});
defineExpose({ stop });
onBeforeUnmount(stop);
</script>

<template>
  <div class="voice-picker" role="group" aria-labelledby="voice-title">
    <div class="voice-heading">
      <span id="voice-title">配音音色</span>
      <small aria-live="polite">{{
        playing ? '正在试听 ' + name(playing) : '本地试听 · 不消耗 API 额度'
      }}</small>
    </div>
    <div class="voices">
      <div v-for="id in voices" :key="id" class="voice" :class="{ chosen: voice === id }">
        <label class="voice-name">
          <input type="radio" name="voice" :value="id" v-model="voice" />
          {{ name(id) }}
        </label>
        <button
          type="button"
          :aria-label="(playing === id ? '停止试听 ' : '试听 ') + name(id)"
          :class="{ listening: playing === id }"
          @click="preview(id)"
        >
          <template v-if="playing === id">
            <Square fill="currentColor" />停止
            <span class="elapsed" :style="{ transform: 'scaleX(' + progress + ')' }" />
          </template>
          <template v-else><Play fill="currentColor" />试听</template>
        </button>
      </div>
    </div>
    <p v-if="error" class="err" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.voice-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-weight: 500;
  margin-bottom: 8px;
}
.voices {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}
.voice {
  border: 1px solid #dfe3ec;
  border-radius: 9px;
  overflow: hidden;
}
.voice.chosen {
  border-color: var(--pink);
  background: var(--blush);
}
.voice-name {
  height: 36px;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 13px;
  gap: 5px;
}
.voice-name input[type='radio'] {
  width: 14px;
  height: 14px;
  margin: 0;
  padding: 0;
  accent-color: var(--rose);
  cursor: pointer;
}
.voice button {
  position: relative;
  display: flex;
  width: 100%;
  height: 32px;
  gap: 5px;
  font-size: 12px;
  color: #596377;
  border-top: 1px solid #e8eaf0;
}
.voice button:focus-visible {
  outline-offset: -3px;
}
.voice button svg {
  width: 11px;
  height: 11px;
}
.chosen .voice-name,
.voice button:hover,
.voice button.listening {
  color: var(--rose);
}
.voice button:hover,
.voice button.listening {
  background: var(--blush);
}
.elapsed {
  position: absolute;
  inset: auto 0 0;
  height: 3px;
  background: var(--pink);
  transform-origin: left;
  transition: transform 0.2s linear;
}
@media (max-width: 480px) {
  .voices {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .voice button {
    height: 36px;
  }
}
</style>
