<script setup>
import { ref, onMounted, watch } from 'vue';
import {
  KeyRound,
  LockKeyhole,
  LogOut,
  Users,
  Plus,
  UserRound,
  Check,
  Terminal,
  Copy,
} from '@lucide/vue';
import { api, date } from './api.js';

const props = defineProps({ user: Object });
const emit = defineEmits(['logout', 'profile', 'notice']);
const apiKey = ref(''),
  old = ref(''),
  next = ref(''),
  confirm = ref('');
const username = ref(''),
  initial = ref(''),
  users = ref([]),
  adding = ref(false);
const busy = ref(false),
  error = ref(''),
  section = ref('');
const tokens = ref([]),
  tokenName = ref(''),
  days = ref(90),
  issued = ref(null),
  creating = ref(false);
const expired = (item) => item.expires !== null && item.expires <= Date.now();
watch(issued, (item, previous, onCleanup) => {
  if (!item) return;
  const timer = setTimeout(() => (issued.value = null), 60000);
  onCleanup(() => clearTimeout(timer));
});
function reveal(item) {
  issued.value = null;
  act('tokens', async () => {
    const { token } = await api('settings/tokens/' + item.id + '/reveal', {});
    issued.value = { id: item.id, token };
  });
}
function issue() {
  act('tokens', async () => {
    const { item, token } = await api('settings/tokens', {
      name: tokenName.value.trim(),
      days: days.value,
    });
    tokens.value.unshift(item);
    issued.value = { id: item.id, token };
    tokenName.value = '';
    creating.value = false;
  });
}
function copyToken() {
  act('tokens', async () => {
    await navigator.clipboard.writeText(issued.value.token);
    emit('notice', '令牌已复制');
  });
}
function revoke(item) {
  if (!window.confirm('撤销「' + item.name + '」？使用它的 CLI 将无法继续访问译站。')) return;
  act('tokens', async () => {
    await api('settings/tokens/' + item.id, null, 'DELETE');
    tokens.value = tokens.value.filter((t) => t.id !== item.id);
    if (issued.value?.id === item.id) issued.value = null;
  });
}
async function act(name, fn) {
  if (busy.value) return;
  busy.value = true;
  section.value = name;
  error.value = '';
  try {
    await fn();
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
function saveKey(remove = false) {
  if (remove && !window.confirm('清除当前账号的密钥？进行中的 OpenAI 请求可能会失败。')) return;
  act('key', async () => {
    const result = remove
      ? await api('settings/openai', null, 'DELETE')
      : await api('settings/openai', { apiKey: apiKey.value.trim() }, 'PUT');
    apiKey.value = '';
    emit('profile', result);
    emit('notice', remove ? '已清除 API Key' : '已保存 API Key');
  });
}
function changePassword() {
  act('password', async () => {
    if (next.value !== confirm.value) throw Error('两次输入的新密码不一致');
    emit(
      'profile',
      await api('auth/password', { currentPassword: old.value, password: next.value }),
    );
    old.value = next.value = confirm.value = '';
    tokens.value = [];
    issued.value = null;
    emit('notice', '密码已修改，其他设备需重新登录，CLI 令牌已撤销');
  });
}
async function list() {
  users.value = await api('users');
}
function addUser() {
  act('users', async () => {
    await api('users', { username: username.value.trim(), password: initial.value });
    username.value = initial.value = '';
    adding.value = false;
    await list();
    emit('notice', '用户已创建，首次登录需要更换密码');
  });
}
function toggle(item) {
  if (
    !item.disabled &&
    !window.confirm('停用 ' + item.username + ' 将注销该账号的会话并撤销 CLI 令牌，保留原有数据。')
  )
    return;
  act('users', async () => {
    await api('users/' + item.id, { disabled: !item.disabled }, 'PATCH');
    await list();
    emit('notice', item.disabled ? '用户已启用' : '用户已停用');
  });
}
onMounted(async () => {
  await act('tokens', async () => {
    tokens.value = await api('settings/tokens');
  });
  if (error.value) return;
  if (props.user.isAdmin) act('users', list);
});
</script>
<template>
  <div class="preferences">
    <div class="heading">
      <h1>设置</h1>
      <button class="btn" @click="emit('logout')" :disabled="busy"><LogOut />退出译站</button>
    </div>
    <section class="card profile">
      <span class="avatar"><UserRound /></span>
      <div>
        <h2>{{ user.username }}</h2>
        <p>{{ user.isAdmin ? '管理员' : '普通用户' }} · 译站账号</p>
      </div>
    </section>
    <div class="columns">
      <section class="card">
        <div class="row">
          <h2><KeyRound />OpenAI API Key</h2>
          <span :class="['key-state', { saved: user.hasApiKey }]"
            ><Check v-if="user.hasApiKey" />{{ user.hasApiKey ? '已配置' : '未配置' }}</span
          >
        </div>
        <p>转录、翻译和配音使用当前账号的密钥。保存后无法在页面查看原值。</p>
        <form @submit.prevent="saveKey()">
          <label
            >{{ user.hasApiKey ? '替换密钥' : 'API Key'
            }}<input
              v-model="apiKey"
              type="password"
              required
              autocomplete="off"
              spellcheck="false"
              placeholder="sk-…"
              maxlength="1024"
          /></label>
          <p v-if="section === 'key' && error" class="problem" role="alert">{{ error }}</p>
          <div class="actions">
            <button class="btn primary" :disabled="busy || !apiKey.trim()">保存密钥</button>
            <button
              class="btn"
              type="button"
              v-if="user.hasApiKey"
              :disabled="busy"
              @click="saveKey(true)"
            >
              清除密钥
            </button>
            <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer"
              >获取密钥 ↗</a
            >
          </div>
        </form>
      </section>
      <section class="card">
        <h2><LockKeyhole />修改密码</h2>
        <p>修改后，其他设备需要重新登录，所有 CLI 令牌将失效。</p>
        <form @submit.prevent="changePassword">
          <label
            >当前密码<input v-model="old" type="password" required autocomplete="current-password"
          /></label>
          <div class="pair">
            <label
              >新密码<input
                v-model="next"
                type="password"
                autocomplete="new-password"
                minlength="8"
                maxlength="128"
                placeholder="至少 8 个字符"
                required
            /></label>
            <label
              >确认新密码<input
                v-model="confirm"
                type="password"
                autocomplete="new-password"
                required
            /></label>
          </div>
          <p v-if="section === 'password' && error" class="problem" role="alert">{{ error }}</p>
          <div><button class="btn" :disabled="busy">更新密码</button></div>
        </form>
      </section>
    </div>
    <section class="card members tokens">
      <div class="row">
        <h2><Terminal />CLI 访问令牌</h2>
        <button
          v-if="!issued"
          class="btn soft"
          :disabled="busy"
          @click="
            creating = !creating;
            tokenName = '';
            days = 90;
            error = '';
          "
        >
          <Plus v-if="!creating" />{{ creating ? '取消' : '创建令牌' }}
        </button>
      </div>
      <p>
        持有令牌的人可以查看当前账号的任务、下载文件、发起付费转录和向 B
        站投稿。请为每台设备单独创建。
      </p>
      <form v-if="creating" @submit.prevent="issue">
        <label
          >令牌名称<input
            v-model="tokenName"
            autocomplete="off"
            maxlength="48"
            required
            placeholder="例如 工作电脑"
        /></label>
        <label
          >有效期<select v-model="days">
            <option v-for="n in [30, 90, 365]" :key="n" :value="n">{{ n }} 天</option>
            <option value="permanent">永久有效</option>
          </select></label
        >
        <button class="btn primary" :disabled="busy || !tokenName.trim()">生成令牌</button>
      </form>
      <p v-if="section === 'tokens' && error" class="problem" role="alert">{{ error }}</p>
      <template v-for="item in tokens" :key="item.id">
        <div class="member">
          <div>
            <strong>{{ item.name }}</strong>
            <p>
              创建于 {{ date(item.created) }} ·
              {{ item.lastUsed ? '上次使用于 ' + date(item.lastUsed) : '尚未使用' }}
            </p>
            <p v-if="!item.canReveal && !expired(item)">旧版令牌仍可使用，如需回看请创建新令牌。</p>
          </div>
          <small>{{
            item.expires === null
              ? '永久有效'
              : expired(item)
                ? '已过期'
                : date(item.expires).slice(0, 10) + ' 到期'
          }}</small>
          <div class="actions">
            <button v-if="issued?.id === item.id" @click="issued = null">隐藏</button>
            <button
              v-else-if="item.canReveal && !expired(item)"
              :disabled="busy || creating"
              @click="reveal(item)"
            >
              查看
            </button>
            <button :disabled="busy" @click="revoke(item)">撤销</button>
          </div>
        </div>
        <div v-if="issued?.id === item.id" class="secret">
          <strong>请妥善保管令牌。60 秒后自动隐藏，可随时再次查看。</strong>
          <div class="actions">
            <code>{{ issued.token }}</code>
            <button class="btn primary" :disabled="busy" @click="copyToken">
              <Copy />复制令牌
            </button>
            <button class="btn" @click="issued = null">完成</button>
          </div>
        </div>
      </template>
    </section>
    <section v-if="user.isAdmin" class="card members">
      <div class="row">
        <h2><Users />用户管理</h2>
        <button
          class="btn soft"
          :disabled="busy"
          @click="
            adding = !adding;
            initial = '';
            error = '';
          "
        >
          <Plus v-if="!adding" />{{ adding ? '取消' : '添加用户' }}
        </button>
      </div>
      <p>每位用户独立管理自己的密钥、B 站账号、任务和投稿。</p>
      <form v-if="adding" @submit.prevent="addUser">
        <label
          >用户名<input
            v-model="username"
            autocomplete="off"
            minlength="2"
            maxlength="32"
            required
            placeholder="2–32 个字符"
        /></label>
        <label
          >初始密码<input
            type="password"
            v-model="initial"
            autocomplete="new-password"
            minlength="8"
            maxlength="128"
            required
            placeholder="至少 8 个字符，首次登录需更换"
        /></label>
        <button class="btn primary" :disabled="busy">创建用户</button>
      </form>
      <p v-if="section === 'users' && error" class="problem" role="alert">{{ error }}</p>
      <div v-for="item in users" :key="item.id" class="member">
        <strong>{{ item.username }}</strong>
        <small>{{ item.admin ? '管理员' : item.disabled ? '已停用' : '普通用户' }}</small>
        <button v-if="!item.admin" :disabled="busy" @click="toggle(item)">
          {{ item.disabled ? '启用' : '停用' }}
        </button>
        <small v-else>当前账号</small>
      </div>
    </section>
  </div>
</template>
<style scoped>
.preferences {
  max-width: 1024px;
  margin: 0 auto 44px;
}
.card {
  padding: 24px;
  min-width: 0;
}
.profile,
.row,
.actions,
h2,
.member,
.key-state {
  display: flex;
  align-items: center;
  gap: 10px;
}
.row {
  justify-content: space-between;
}
.profile {
  gap: 14px;
  padding: 19px 24px;
}
.avatar {
  display: grid;
  place-items: center;
  color: var(--rose);
  background: var(--blush);
  width: 46px;
  height: 46px;
  border-radius: 50%;
  flex: none;
}
.avatar svg {
  width: 23px;
  height: 23px;
}
h2 {
  font-size: 17px;
  overflow-wrap: anywhere;
}
h2 svg {
  color: var(--rose);
  width: 20px;
  height: 20px;
}
.columns,
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
}
.columns {
  margin: 18px 0;
}
.card > p {
  margin: 9px 0 0;
}
form {
  margin-top: 20px;
}
.key-state {
  padding: 4px 9px;
  background: #f2f3f7;
  color: var(--gray);
  font-size: 12px;
  border-radius: 6px;
  gap: 3px;
  white-space: nowrap;
}
.key-state.saved {
  background: #e7f8f1;
  color: #127451;
}
.key-state svg {
  width: 14px;
  height: 14px;
}
.actions {
  flex-wrap: wrap;
}
.actions a {
  color: var(--rose);
  margin-left: auto;
  font-size: 13px;
}
.members form {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  align-items: end;
  margin-bottom: 15px;
}
.member {
  border-top: 1px solid var(--line);
  padding: 15px 0 0;
  margin-top: 15px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 90px 70px;
}
.member strong {
  overflow-wrap: anywhere;
}
.member > :last-child {
  justify-self: end;
}
.member button {
  color: var(--rose);
}
.problem {
  color: #be284a;
}
.tokens {
  margin-bottom: 18px;
}
.tokens .member {
  grid-template-columns: minmax(0, 1fr) auto auto;
  gap: 18px;
}
.tokens .member p {
  font-size: 12px;
  margin-top: 5px;
}
.secret {
  margin-top: 16px;
  padding: 16px;
  background: var(--blush);
  border-radius: 10px;
  font-size: 14px;
}
.secret .actions {
  margin-top: 10px;
}
.secret code {
  overflow-wrap: anywhere;
  user-select: all;
  flex: 1 1 190px;
  min-width: 0;
}
@media (max-width: 820px) {
  .columns,
  .members form {
    grid-template-columns: 1fr;
  }
  .card {
    padding: 20px;
  }
}
@media (max-width: 580px) {
  .tokens .member {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px 12px;
  }
  .tokens .member > :first-child {
    grid-column: 1 / -1;
  }
}
@media (max-width: 480px) {
  .pair {
    grid-template-columns: 1fr;
  }
  .member {
    grid-template-columns: minmax(0, 1fr) 58px 58px;
  }
}
</style>
