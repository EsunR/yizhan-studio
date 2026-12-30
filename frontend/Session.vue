<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { ArrowRight, Eye, EyeOff, LoaderCircle, ShieldCheck } from '@lucide/vue';
import { api, setUser } from './api.js';
import App from './App.vue';

const needCurrent = ref(false);
const user = ref(null),
  loading = ref(true),
  busy = ref(false),
  error = ref('');
const username = ref(''),
  current = ref(''),
  password = ref(''),
  confirm = ref(''),
  show = ref(false);
function update(value) {
  user.value = value;
  setUser(value?.id);
  error.value = '';
  show.value = false;
  username.value = current.value = password.value = confirm.value = '';
}
function expired() {
  update(null);
  error.value = '会话已结束，请重新登录。';
}
async function logout() {
  try {
    await api('auth/logout', {});
  } catch {
    if (user.value) {
      window.alert('退出失败，请检查服务连接后重试。');
      return;
    }
  }
  update(null);
}
async function submit() {
  if (busy.value) return;
  error.value = '';
  busy.value = true;
  try {
    if (user.value) {
      if (password.value !== confirm.value) throw Error('两次输入的密码不一致');
      update(
        await api('auth/password', { currentPassword: current.value, password: password.value }),
      );
    } else {
      needCurrent.value = false;
      const first = current.value;
      update(await api('auth/login', { username: username.value.trim(), password: first }));
      if (user.value.mustChangePassword) current.value = first;
    }
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
onMounted(async () => {
  window.addEventListener('session-expired', expired);
  try {
    update(await api('auth/me'));
    needCurrent.value = !!user.value?.mustChangePassword;
  } catch (e) {
    if (e.status !== 401) error.value = '无法连接译站，请检查服务后重试。';
  } finally {
    loading.value = false;
  }
});
onBeforeUnmount(() => window.removeEventListener('session-expired', expired));
</script>
<template>
  <App
    v-if="user && !user.mustChangePassword"
    :key="user.id"
    :user="user"
    @profile="update"
    @logout="logout"
  />
  <main v-else class="session-page">
    <div v-if="loading" role="status">正在连接译站…</div>
    <section v-else class="session-box card">
      <div class="brand"><img src="/mark.svg" alt="" />译站</div>
      <h1>{{ user ? '设置新密码' : '登录工作台' }}</h1>
      <p>
        {{
          user
            ? '首次登录 ' + user.username + '，请先更换初始密码。'
            : '使用译站账号管理视频转录和投稿。'
        }}
      </p>
      <form @submit.prevent="submit" :key="user?.id">
        <template v-if="!user">
          <label
            >用户名<input
              v-model="username"
              autocomplete="username"
              required
              placeholder="请输入用户名"
              maxlength="32"
          /></label>
          <label
            >密码
            <span class="password-field"
              ><input
                v-model="current"
                :type="show ? 'text' : 'password'"
                autocomplete="current-password"
                required
                placeholder="请输入密码"
                maxlength="128"
              />
              <button
                type="button"
                :aria-label="show ? '隐藏密码' : '显示密码'"
                @click="show = !show"
              >
                <EyeOff v-if="show" /><Eye v-else />
              </button>
            </span>
          </label>
        </template>
        <template v-else>
          <label v-if="needCurrent"
            >当前密码<input
              v-model="current"
              type="password"
              autocomplete="current-password"
              required
          /></label>
          <label
            >新密码<input
              v-model="password"
              type="password"
              autocomplete="new-password"
              required
              minlength="8"
              maxlength="128"
              placeholder="至少 8 个字符"
          /></label>
          <label
            >确认新密码<input
              v-model="confirm"
              type="password"
              autocomplete="new-password"
              required
              placeholder="再次输入新密码"
          /></label>
        </template>
        <p v-if="error" class="form-error" role="alert">{{ error }}</p>
        <button class="btn primary" :disabled="busy">
          <LoaderCircle v-if="busy" class="spin" />{{ user ? '保存并进入工作台' : '登录'
          }}<ArrowRight v-if="!busy" />
        </button>
        <button v-if="user" type="button" @click="logout" :disabled="busy">返回登录</button>
      </form>
      <small v-if="!user"><ShieldCheck />没有账号？请联系译站管理员创建。</small>
    </section>
  </main>
</template>
<style scoped>
.session-page {
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 24px 16px;
  background:
    radial-gradient(ellipse at 30% 15%, #ffeff5, transparent 57%),
    linear-gradient(135deg, #fafbfe, #eff3fd);
}
.session-box {
  width: min(410px, 100%);
  padding: 36px 38px 30px;
  box-shadow: 0 18px 54px #45547710;
  border-radius: 20px;
}
.brand,
small {
  display: flex;
  align-items: center;
}
.brand {
  margin-bottom: 30px;
}
h1 {
  font-size: 24px;
  margin-bottom: 6px;
}
form {
  margin-top: 24px;
  gap: 19px;
}
form input,
.btn.primary {
  height: 44px;
}
.btn.primary {
  margin-top: 4px;
  font-size: 15px;
}
.password-field {
  position: relative;
}
.password-field input {
  padding-right: 45px;
}
.password-field button {
  position: absolute;
  inset: 0 0 0 auto;
  width: 44px;
  color: var(--gray);
}
.form-error {
  color: #bd2647;
}
small {
  justify-content: center;
  gap: 6px;
  margin-top: 23px;
}
small svg {
  width: 15px;
}
</style>
