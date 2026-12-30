<script setup>
import { computed, ref, nextTick } from 'vue';
import { ChevronDown, Check } from '@lucide/vue';

const tid = defineModel({ type: Number, required: true });
const props = defineProps({ items: Array, disabled: Boolean });
const expanded = ref(false);
const query = ref('');
const search = ref(null);
const trigger = ref(null);
const selection = computed(() => props.items.find((c) => c.id === tid.value));
const groups = computed(() => {
  const key = query.value.trim().toLowerCase();
  const groups = new Map(['科技', '知识', '游戏'].map((parent) => [parent, []]));
  for (const item of props.items) {
    if (![item.parent, item.name, item.id].join(' ').toLowerCase().includes(key)) continue;
    if (!groups.has(item.parent)) groups.set(item.parent, []);
    groups.get(item.parent).push(item);
  }
  return [...groups].filter(([, items]) => items.length);
});
async function toggle() {
  expanded.value = !expanded.value;
  if (expanded.value) {
    query.value = '';
    await nextTick();
    search.value?.focus();
  } else trigger.value?.focus();
}
function choose(id) {
  tid.value = id;
  toggle();
}
function leave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) expanded.value = false;
}
function first(event) {
  if (!event.isComposing && query.value.trim() && groups.value.length)
    choose(groups.value[0][1][0].id);
}
</script>
<template>
  <div
    class="category"
    @focusout="leave"
    @keydown.esc="expanded && ($event.stopPropagation(), toggle())"
  >
    <label for="pick-category">投稿分区</label>
    <button
      type="button"
      ref="trigger"
      id="pick-category"
      :disabled="disabled"
      :aria-expanded="expanded"
      @click="toggle"
    >
      <span>{{
        !tid ? '自动选择' : selection ? selection.parent + ' · ' + selection.name : '分区 ' + tid
      }}</span><ChevronDown />
    </button>
    <div class="choices" v-if="expanded" @mousedown.prevent>
      <input
        ref="search"
        type="search"
        v-model="query"
        aria-label="搜索分区"
        placeholder="搜索名称或编号"
        @keydown.enter.prevent="first"
        @mousedown.stop
      />
      <div class="scroll">
        <button type="button" @click="choose(0)" :class="{ chosen: !tid }">
          自动选择<Check v-if="!tid" />
        </button>
        <p v-if="!groups.length">没有匹配的分区</p>
        <section v-for="[parent, children] in groups" :key="parent">
          <b>{{ parent }}</b>
          <button
            type="button"
            v-for="c in children"
            :key="c.id"
            @click="choose(c.id)"
            :class="{ chosen: tid === c.id }"
          >
            {{ c.name }}<Check v-if="tid === c.id" /><small v-else>{{ c.id }}</small>
          </button>
        </section>
      </div>
    </div>
  </div>
</template>
<style scoped>
.category {
  position: relative;
  min-width: 0;
}
.category button {
  width: 100%;
  justify-content: space-between;
  font-weight: 400;
  text-align: left;
}
#pick-category {
  height: 40px;
  margin-top: 8px;
  border: 1px solid #dfe3ec;
  border-radius: 8px;
  padding: 10px 12px;
}
#pick-category span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.category svg {
  width: 16px;
  height: 16px;
  flex: none;
}
.choices {
  position: absolute;
  z-index: 5;
  top: calc(100% + 5px);
  left: 0;
  background: white;
  border: 1px solid var(--line);
  border-radius: 10px;
  box-shadow: 0 6px 22px #20232f20;
  padding: 8px;
  width: max(100%, 224px);
  max-width: calc(100vw - 85px);
}
.scroll {
  margin-top: 5px;
  max-height: min(235px, 34dvh);
  overflow: auto;
  overscroll-behavior: contain;
}
.choices button,
.choices b,
.choices p {
  display: flex;
  padding: 7px 10px;
  border-radius: 6px;
}
.choices b,
small {
  color: var(--gray);
  font-size: 12px;
}
.choices button:hover,
.choices .chosen {
  background: var(--blush);
  color: var(--rose);
}
</style>
