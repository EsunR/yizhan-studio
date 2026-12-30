<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { LockKeyhole, LoaderCircle, RefreshCw } from '@lucide/vue';
import { api } from './api.js';
const props = defineProps({ post: { type: Object, required: true } });
const emit = defineEmits(['resumed', 'dismiss']);
const challenge = ref(null),
  code = ref(''),
  pending = ref(''),
  error = ref(''),
  seconds = ref(0);
let timer;
async function run(action) {
  if (pending.value) return;
  pending.value = action;
  error.value = '';
  const body = action === 'confirm' ? { action, code: code.value } : { action };
  code.value = '';
  if (action === 'refresh') challenge.value = null;
  try {
    const data = await api('posts/' + props.post.id + '/verification', body);
    if (data.resumed) return emit('resumed');
    challenge.value = data;
    seconds.value = data.retryAfter || 0;
  } catch (e) {
    error.value = e.message;
    if (action === 'send') seconds.value = 60;
  } finally {
    pending.value = '';
  }
}
onMounted(() => {
  run('start');
  timer = setInterval(() => {
    if (seconds.value > 0) seconds.value--;
  }, 1000);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  code.value = '';
});
</script>
<template>
  <form @submit.prevent="run('confirm')">
    <div class="account-box">
      <strong>{{ post.config.title }}</strong>
      <div class="identity">
        {{ post.account }}<span><LockKeyhole :size="14" />仅自己可见</span>
      </div>
    </div>
    <p v-if="!challenge && pending" role="status">
      <LoaderCircle class="spin" :size="16" /> 正在向 B 站请求安全验证…
    </p>
    <template v-if="challenge?.type === 'sms'">
      <p>
        请用 B 站绑定的手机{{
          challenge.tail ? '（尾号 ' + challenge.tail + '）' : ''
        }}完成验证。通过后，译站会自动上传中文成片并提交这条私密稿件。
      </p>
      <label
        >短信验证码
        <div class="code-row">
          <input
            v-model="code"
            type="text"
            inputmode="numeric"
            autocomplete="one-time-code"
            pattern="[0-9]{6}"
            placeholder="输入 6 位验证码"
            required
            maxlength="6"
            :disabled="!!pending || !challenge.sent"
          />
          <button
            type="button"
            class="btn soft"
            :disabled="!!pending || seconds > 0"
            @click="run('send')"
          >
            {{
              pending === 'send'
                ? '发送中…'
                : seconds
                  ? seconds + ' 秒后重发'
                  : challenge.sent
                    ? '重新发送'
                    : '获取验证码'
            }}
          </button>
        </div>
      </label>
      <p class="hint" role="status">
        {{ challenge.sent ? '短信已发送。' : '' }}验证码仅用于本次 B 站验证，译站不会保存。
      </p>
    </template>
    <p v-if="challenge?.type === 'cleared'">B 站已恢复上传权限。继续后将自动上传和提交这条私密稿件。</p>
    <p v-if="error" class="err" role="alert">{{ error }}</p>
    <footer>
      <button type="button" class="btn" :disabled="!!pending" @click="emit('dismiss')">稍后处理</button>
      <button type="button" v-if="error" class="btn" :disabled="!!pending" @click="run('refresh')">
        <RefreshCw :size="14" />刷新验证
      </button>
      <button
        v-if="challenge"
        class="btn primary"
        :disabled="!!pending || (challenge.type === 'sms' && (!challenge.sent || !/^\d{6}$/.test(code)))"
      >
        {{
          pending === 'confirm'
            ? '正在核验…'
            : challenge.type === 'cleared'
              ? '继续私密投稿'
              : '验证并继续投稿'
        }}
      </button>
    </footer>
  </form>
</template>
<style scoped>
.identity,
.identity span,
.code-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.identity {
  margin-top: 7px;
  color: var(--gray);
  font-size: 13px;
}
.identity span {
  gap: 5px;
  color: #22775d;
}
.code-row button {
  min-width: 116px;
}
.hint {
  font-size: 12px;
  color: var(--gray);
  margin-top: -6px;
}
footer {
  flex-wrap: wrap;
}
</style>
