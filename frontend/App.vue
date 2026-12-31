<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import {
  PanelsTopLeft,
  Send,
  Plus,
  Search,
  X,
  ChevronDown,
  ListFilter,
  Play,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
  History,
  CircleAlert,
  LogOut,
  ChevronRight,
  CloudUpload,
  Film,
  Inbox,
  AudioLines,
  ArrowRight,
  Clapperboard,
  TriangleAlert,
  Settings,
  KeyRound,
  Trash2,
  ImageOff,
  Sparkles,
} from '@lucide/vue';
import { api, file, time, date, statuses, labels } from './api.js';
import Player from './Player.vue';
import Verification from './Verification.vue';
import DubPicker from './DubPicker.vue';
import CategoryPicker from './CategoryPicker.vue';
import { fallbackCategories } from '../shared/categories.js';
import UserSettings from './UserSettings.vue';
const props = defineProps({ user: Object });
const emit = defineEmits(['profile', 'logout']);
import { mixLabel } from '../shared/mix.js';
import { defaultVoice, voiceName } from '../shared/voices.js';
import { postTitle, titleBody, titleLimit, titlePrefix } from '../shared/titles.js';
const player = ref(null);
const tasks = ref([]),
  posts = ref([]),
  account = ref({ status: 'offline' }),
  selected = ref(null);
const tab = ref(
    location.hash === '#posts' ? 'posts' : location.hash === '#settings' ? 'settings' : 'tasks',
  ),
  modal = ref(''),
  notice = ref(''),
  network = ref(false),
  busy = ref(false),
  filter = ref('all'),
  search = ref('');
const qr = ref({}),
  form = ref({}),
  actionError = ref(''),
  resolveId = ref(''),
  receipt = ref('');
const ready = computed(() => account.value.status === 'online');
const categories = ref(fallbackCategories);
const generating = ref(false);
const needsMetadata = computed(() => !form.value.tid || !/[^\s,，]/.test(form.value.tags || ''));
const categoryNames = computed(
  () => new Map(categories.value.map((c) => [c.id, c.parent + ' · ' + c.name])),
);
watch(
  () => account.value.uid,
  async (uid) => {
    form.value.confirmed = false;
    categories.value = fallbackCategories;
    if (!uid) return;
    const items = await api('categories').catch(() => fallbackCategories);
    if (account.value.uid === uid) categories.value = items;
  },
);
const titleLength = computed(() => [...titleBody(form.value.title)].length);
const verification = ref(null);
const displayed = new Set();
function showVerification(post) {
  displayed.add(post.id + ':' + post.updated);
  verification.value = post;
  open('verification');
}
function resumed() {
  modal.value = '';
  tab.value = 'posts';
  toast('已恢复私密投稿');
  load();
}
const visible = computed(() =>
  tasks.value.filter(
    (t) =>
      (filter.value === 'all' ||
        (filter.value === 'active'
          ? ['running', 'queued'].includes(t.status)
          : t.status === filter.value)) &&
      [t.title, t.originalTitle, t.zhTitle, t.video]
        .join(' ')
        .toLowerCase()
        .includes(search.value.trim().toLowerCase()),
  ),
);
const active = computed(() => tasks.value.find((t) => t.id === selected.value) || tasks.value[0]);
const currentPost = computed(() =>
  posts.value.find((p) => p.task === active.value?.id && p.status !== 'failed'),
);
const deleteTarget = ref(null);
const missingCovers = ref(new Set());
const byId = computed(() => new Map(tasks.value.map((t) => [t.id, t])));
function hasCover(id) {
  const available = byId.value.get(id)?.available;
  return (available?.original || available?.dubbed) && !missingCovers.value.has(id);
}
const deleteBlock = computed(() => {
  const t = byId.value.get(deleteTarget.value?.id);
  if (!t) return '此任务已删除。';
  if (['running', 'queued'].includes(t.status)) return '请先取消转录任务，再删除本地文件。';
  const post = posts.value.find(
    (p) => p.task === t.id && !['submitted', 'failed'].includes(p.status),
  );
  if (post) return '请先在「投稿记录」中处理' + labels[post.status] + '的稿件。';
  return '';
});
function confirmDelete() {
  player.value?.pause();
  deleteTarget.value = active.value;
  open('delete');
}
async function deleteTask() {
  if (deleteBlock.value) return;
  const id = deleteTarget.value.id;
  await act(async () => {
    await api('tasks/' + encodeURIComponent(id), null, 'DELETE');
    tasks.value = tasks.value.filter((t) => t.id !== id);
    selected.value = visible.value[0]?.id || tasks.value[0]?.id;
    modal.value = '';
    deleteTarget.value = null;
    toast('任务和本地文件已删除，投稿记录已保留');
  });
}
const previewCost = ref(0),
  previewWorking = ref(false);
const totalCost = computed(() =>
  tasks.value.reduce((sum, t) => sum + (t.cost || 0), previewCost.value),
);
const formatCost = (n) => (n == null ? '—' : '$' + n.toFixed(n > 0 && n < 0.01 ? 4 : 2));
let refreshTimer,
  toastTimer,
  seq = 0,
  loginTimer;
function toast(s) {
  notice.value = s;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (notice.value = ''), 3400);
}
async function load() {
  const run = ++seq;
  try {
    const data = await api('state');
    if (run !== seq) return;
    if (props.user.hasApiKey !== data.hasApiKey)
      emit('profile', { ...props.user, hasApiKey: data.hasApiKey });
    tasks.value = data.tasks;
    previewCost.value = data.previewCost || 0;
    posts.value = data.posts;
    account.value = data.account;
    const waiting = posts.value.filter(
      (p) =>
        p.status === 'verification' &&
        p.uid === account.value.uid &&
        p.config.visibility === 'private',
    );
    if (modal.value === 'verification' && !waiting.some((p) => p.id === verification.value?.id))
      modal.value = '';
    const next = waiting.find((p) => !displayed.has(p.id + ':' + p.updated));
    if (next && tab.value !== 'settings' && !modal.value && !busy.value && ready.value)
      showVerification(next);
    network.value = false;
    if (!selected.value) selected.value = tasks.value[0]?.id;
  } catch {
    if (run === seq) network.value = true;
  }
}
async function act(fn) {
  if (busy.value) return;
  busy.value = true;
  actionError.value = '';
  try {
    await fn();
    await load();
  } catch (e) {
    if (modal.value) actionError.value = e.message;
    else toast(e.message);
  } finally {
    busy.value = false;
  }
}
function open(type) {
  actionError.value = '';
  modal.value = type;
}
function close() {
  if (busy.value) return;
  if (modal.value === 'login') {
    clearTimeout(loginTimer);
    api('login', null, 'DELETE').catch(() => {});
  }
  modal.value = modal.value === 'login' ? returnModal : '';
}
function select(id) {
  selected.value = id;
  tab.value = 'tasks';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
const draft = () => ({
  url: '',
  taskName: '',
  title: '',
  resolution: 1080,
  voice: defaultVoice,
  originalMix: '',
  automatic: false,
  visibility: 'public',
  tid: 0,
  tags: '',
  description: '',
  confirmed: false,
});
function create() {
  form.value = draft();
  open('create');
}
function compare() {
  player.value?.pause();
  form.value = {
    ...draft(),
    url: active.value.url,
    resolution: active.value.resolution,
    previous: active.value.voice,
    originalMix: active.value.originalMix || '',
  };
  open('create');
}
function publish() {
  const failed = posts.value.find((p) => p.task === active.value.id && p.status === 'failed');
  const title = failed?.config.title || active.value.zhTitle || '';
  form.value = {
    ...draft(),
    ...failed?.config,
    taskId: active.value.id,
    title: titleBody(postTitle(title)),
  };
  open('publish');
}
async function suggest() {
  if (busy.value || !needsMetadata.value) return;
  const f = form.value;
  f.confirmed = false;
  generating.value = true;
  await act(async () => {
    const { title, tid, tags } = f;
    const result = await api('tasks/' + f.taskId + '/suggest', { post: { title, tid, tags } });
    if (form.value !== f || modal.value !== 'publish') return;
    f.tid = result.tid;
    f.tags = result.tags;
    f.confirmed = false;
  });
  generating.value = false;
}
function retryPost(p) {
  selected.value = p.task;
  if (active.value?.id === p.task && !currentPost.value) publish();
}
function cleanPostTitle({ target, isComposing }) {
  if (isComposing) return;
  const text = target.value;
  if (text.trimStart().startsWith(titlePrefix) || text.includes('\n')) {
    target.value = titleBody(text);
    form.value.title = target.value;
  }
}
async function submit() {
  const f = form.value,
    isNew = modal.value === 'create',
    sending = !isNew || f.automatic;
  if (isNew && previewWorking.value) return;
  if (sending && (!ready.value || !f.confirmed)) return;
  if (!isNew && (needsMetadata.value || f.taskId !== active.value?.id)) return;
  const post = sending
    ? {
        title: f.title,
        tid: f.tid,
        tags: f.tags,
        description: f.description,
        visibility: f.visibility,
      }
    : null;
  await act(async () => {
    if (isNew) {
      const result = await api('tasks', {
        url: f.url.trim(),
        title: f.taskName.trim(),
        resolution: f.resolution,
        voice: f.voice,
        originalMix: f.originalMix,
        post,
        uid: account.value.uid,
      });
      filter.value = 'all';
      search.value = '';
      select(result.id);
      toast('任务已加入队列');
    } else {
      await api('tasks/' + f.taskId + '/publish', { post, uid: account.value.uid });
      tab.value = 'posts';
      toast('已加入投稿队列');
    }
    modal.value = '';
  });
}
function taskAction(action) {
  const task = active.value;
  act(async () => {
    await api('tasks/' + task.id + '/' + action, {});
    toast({ retry: '已重新排队', cancel: '已取消任务', manual: '已关闭自动投稿' }[action]);
  });
}
let returnModal = '';
function login() {
  if (modal.value !== 'login') returnModal = modal.value;
  open('login');
  qr.value = { status: 'loading' };
  clearTimeout(loginTimer);
  act(async () => {
    await api('login', {});
    loginTimer = setTimeout(pollLogin, 700);
  });
}
async function pollLogin() {
  if (modal.value !== 'login') return;
  try {
    const result = await api('login');
    if (modal.value !== 'login') return;
    qr.value = result;
    if (result.status === 'done') {
      await load();
      modal.value = returnModal;
      toast('已登录哔哩哔哩');
      return;
    }
    if (result.status !== 'expired') loginTimer = setTimeout(pollLogin, 1500);
  } catch {
    qr.value = { status: 'expired' };
  }
}
function resolve(p) {
  receipt.value = '';
  resolveId.value = p.id;
  open('resolve');
}
function finishResolve() {
  act(async () => {
    await api('posts/' + resolveId.value + '/resolve', { receipt: receipt.value.trim() });
    modal.value = '';
  });
}
function jumpPost(p) {
  filter.value = 'all';
  search.value = '';
  select(p.task);
}
function key(e) {
  if (e.key === 'Escape') close();
}
onMounted(() => {
  load();
  refreshTimer = setInterval(load, 3000);
  window.addEventListener('keydown', key);
});
onBeforeUnmount(() => {
  clearInterval(refreshTimer);
  clearTimeout(loginTimer);
  window.removeEventListener('keydown', key);
});
</script>
<template>
  <header class="topbar">
    <div class="frame top">
      <button class="brand" @click="tab = 'tasks'"><img src="/mark.svg" alt="" />译站</button>
      <nav>
        <button :class="{ active: tab === 'tasks' }" @click="tab = 'tasks'">
          <PanelsTopLeft />转录工作台
        </button>
        <button :class="{ active: tab === 'posts' }" @click="tab = 'posts'">
          <History />投稿记录
        </button>
        <button :class="{ active: tab === 'settings' }" @click="tab = 'settings'">
          <Settings />设置
        </button>
      </nav>
      <div class="right">
        <span class="connection" :class="{ bad: network }"
          ><i />{{ network ? '连接中断' : '本地运行中' }}</span
        >
        <button class="btn login" @click="ready ? open('account') : login()">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.1"
            stroke-linecap="round"
          >
            <rect x="2" y="6.5" width="20" height="14.5" rx="4" />
            <path d="m7 2 4 4m6-4-4 4M8 12v3m8-3v3" />
          </svg>
          {{
            ready
              ? account.name
              : account.status === 'expired'
                ? '重新登录 B 站'
                : account.status === 'checking'
                  ? '验证中'
                  : '登录 B 站'
          }}<ChevronDown v-if="ready" />
        </button>
      </div>
    </div>
  </header>
  <main class="frame">
    <div v-if="network" class="warning"><CircleAlert />无法连接本地服务，正在重连</div>
    <UserSettings
      v-if="tab === 'settings'"
      :user="user"
      @profile="emit('profile', $event)"
      @logout="emit('logout')"
      @notice="toast"
    />
    <template v-else-if="tab === 'tasks'">
      <div class="heading">
        <h1>转录工作台</h1>
        <button v-if="user.hasApiKey" class="btn primary" @click="create"><Plus />新建任务</button>
        <button v-else class="btn primary" @click="tab = 'settings'">
          <KeyRound />设置 API Key
        </button>
      </div>
      <div class="workspace">
        <aside>
          <section class="card queue">
            <div class="queue-title">
              <h2>
                任务列表 <small>{{ tasks.length }}</small>
              </h2>
              <label class="filter"
                ><ListFilter />{{
                  {
                    all: '全部状态',
                    active: '进行中',
                    ready: '已完成',
                    failed: '转录失败',
                    cancelled: '已取消',
                  }[filter]
                }}<ChevronDown />
                <select v-model="filter" aria-label="筛选任务">
                  <option value="all">全部状态</option>
                  <option value="active">进行中</option>
                  <option value="ready">已完成</option>
                  <option value="failed">转录失败</option>
                  <option value="cancelled">已取消</option>
                </select>
              </label>
            </div>
            <label class="search"
              ><Search /><input
                aria-label="按任务名称、原标题、中文译名或视频 ID 搜索"
                placeholder="搜索标题或 ID"
                v-model="search" /><button v-if="search" @click="search = ''"><X /></button
            ></label>
            <div class="items">
              <button
                v-for="t of visible"
                :key="t.id"
                class="task"
                :class="{ selected: t.id === active?.id }"
                @click="select(t.id)"
              >
                <div class="thumb">
                  <img v-if="t.available.original" :src="file(t, 'poster')" alt="" /><Film
                    v-else
                  /><span v-if="t.duration">{{ time(t.duration) }}</span>
                </div>
                <div class="mini">
                  <strong>{{ t.title }}</strong>
                  <div class="tiny">
                    <span class="badge" :class="t.status"
                      ><i />{{
                        t.status === 'queued' && t.retryCount ? '待重试' : statuses[t.status]
                      }}</span
                    >{{ t.resolution }}P · {{ voiceName(t.voice) }}
                  </div>
                </div>
              </button>
              <div v-if="!visible.length" class="empty small">
                <Inbox />{{ tasks.length ? '没有匹配的任务' : '还没有转录任务' }}
              </div>
            </div>
          </section>
          <section class="card summary">
            <h3><AudioLines />转录概览</h3>
            <div class="totals">
              <div>
                已完成任务<b
                  >{{ tasks.filter((t) => t.status === 'ready').length }}<span> 个</span></b
                >
              </div>
              <div>
                API 费用估算<b>{{ formatCost(totalCost) }}</b>
                <small v-if="previewCost">含试听 ${{ previewCost.toFixed(4) }}</small>
              </div>
            </div>
          </section>
        </aside>
        <section v-if="active" class="card detail">
          <div class="detail-head">
            <div class="detail-title">
              <h2>{{ active.title }}</h2>
              <p v-if="active.zhTitle && active.title !== active.zhTitle" class="alternate-title">
                中文译名 · {{ active.zhTitle }}
              </p>
              <p
                v-if="active.originalTitle && active.originalTitle !== active.title"
                class="alternate-title"
                dir="auto"
              >
                原标题 · {{ active.originalTitle }}
              </p>
              <div class="meta">
                <a :href="active.url" target="_blank" rel="noopener"
                  ><span class="youtube"><Play fill="white" /></span>YouTube<ExternalLink
                /></a>
                <span>{{ active.resolution }}P</span><span>{{ voiceName(active.voice) }}</span
                ><span v-if="active.originalMix">{{ mixLabel(active.originalMix) }}</span
                ><span v-if="active.duration">{{ time(active.duration) }}</span
                ><span>{{ date(active.created) }}</span
                ><span v-if="active.cost != null" title="API 费用估算"
                  >约 {{ formatCost(active.cost) }}</span
                >
              </div>
              <div class="task-tools">
                <button v-if="active.available.original" class="link" @click="compare">
                  <AudioLines />试听其他配音
                </button>
                <button class="link delete-task" :disabled="busy" @click="confirmDelete">
                  <Trash2 />删除任务
                </button>
              </div>
            </div>
            <button v-if="currentPost" class="btn soft" @click="tab = 'posts'">
              <Send />{{ labels[currentPost.status] }}<ChevronRight />
            </button>
            <button
              v-else-if="active.status === 'ready'"
              class="btn primary publish"
              :disabled="!active.available.dubbed"
              @click="publish"
            >
              <CloudUpload />投稿到 B 站
            </button>
            <button
              v-else-if="['cancelled', 'failed'].includes(active.status)"
              class="btn"
              @click="taskAction('retry')"
            >
              <RefreshCw />重试
            </button>
            <button v-else class="btn" @click="taskAction('cancel')">取消任务</button>
          </div>
          <div v-if="active.status !== 'ready'" class="progress">
            <div>
              <LoaderCircle v-if="active.status === 'running'" class="spin" />{{ active.stage }}
              <span v-if="active.nextRetryAt"
                >最早于 {{ new Date(active.nextRetryAt).toLocaleTimeString('zh-CN') }} 恢复</span
              >
              <span v-if="active.auto"
                >完成后自动投稿
                <button class="link" @click="taskAction('manual')">关闭</button></span
              ><b>{{ active.progress }}%</b>
            </div>
            <progress :value="active.progress" max="100" />
            <p v-if="active.error">{{ active.error }}</p>
          </div>
          <div v-if="active.review" class="warning">
            <TriangleAlert />有 {{ active.review }} 段配音建议复核
            <a class="link" :href="file(active, 'report') + '?download=1'">下载校验记录</a>
          </div>
          <Player
            ref="player"
            v-if="active.available.original || active.available.dubbed"
            :key="active.id"
            :task="active"
          />
          <div v-else class="empty">
            <Clapperboard />{{
              active.status === 'ready' ? '本地视频文件已移除' : '原视频下载完成后可预览'
            }}
          </div>
        </section>
        <section v-else class="card empty">
          <Clapperboard />
          <h2>从一条 YouTube 链接开始</h2>
          <p>
            {{
              user.hasApiKey
                ? '添加视频，生成普通话配音和中文字幕'
                : '先在设置中添加自己的 OpenAI API Key'
            }}
          </p>
          <button v-if="user.hasApiKey" class="btn primary" @click="create">
            <Plus />新建任务
          </button>
          <button v-else class="btn primary" @click="tab = 'settings'">
            前往设置 <ArrowRight />
          </button>
        </section>
      </div>
    </template>
    <template v-else>
      <div class="heading">
        <h1>投稿记录</h1>
        <a
          class="btn"
          target="_blank"
          rel="noopener"
          href="https://member.bilibili.com/platform/upload-manager/article"
          >哔哩哔哩创作中心 <ExternalLink
        /></a>
      </div>
      <section class="card history">
        <div v-if="!posts.length" class="empty">
          <Send />
          <h2>暂无投稿记录</h2>
          <p>提交到 B 站的稿件和投稿回执将显示在这里。</p>
          <button class="btn" @click="tab = 'tasks'">返回工作台 <ArrowRight /></button>
        </div>
        <article v-for="p of posts" :key="p.id">
          <button
            v-if="hasCover(p.task)"
            class="thumb"
            aria-label="查看原任务"
            @click="jumpPost(p)"
          >
            <img
              :src="'/api/tasks/' + p.task + '/poster'"
              alt=""
              @error="missingCovers.add(p.task)"
            />
          </button>
          <div v-else class="thumb cover-placeholder">
            <ImageOff aria-hidden="true" />{{ byId.has(p.task) ? '暂无封面' : '任务已删除' }}
          </div>
          <div class="grow">
            <button v-if="byId.has(p.task)" @click="jumpPost(p)">
              <strong>{{ p.config.title }}</strong>
            </button>
            <strong v-else>{{ p.config.title }}</strong>
            <p>
              {{ p.account }} · {{ p.automatic ? '自动投稿' : '手动投稿' }} ·
              {{
                p.config.visibility === 'private'
                  ? p.visibilityCheck === 'private'
                    ? 'B 站已确认仅自己可见'
                    : '申请仅自己可见'
                  : '公开'
              }}
              · {{ date(p.created) }}
            </p>
            <p v-if="p.config.tid || p.config.tags" class="post-metadata">
              {{
                p.config.tid
                  ? categoryNames.get(p.config.tid) || '分区 ' + p.config.tid
                  : '自动选择'
              }}
              <template v-if="p.config.tags"> · {{ p.config.tags.split(',').join('、') }}</template>
            </p>
            <p v-if="p.error">{{ p.error }}</p>
            <p class="err" v-if="p.visibilityCheck === 'mismatch'">
              B 站返回的可见范围与私密设置不一致，请立即核对。
            </p>
            <p v-else-if="p.visibilityCheck === 'unverified'">
              已收到投稿回执，暂未查到 B 站的可见范围。
            </p>
          </div>
          <span class="badge" :class="p.status"><i />{{ labels[p.status] }}</span>
          <a
            v-if="p.status === 'submitted' && !p.receipt"
            class="link"
            target="_blank"
            rel="noopener"
            href="https://member.bilibili.com/platform/upload-manager/article"
            >查看稿件 <ExternalLink
          /></a>
          <a
            v-if="p.receipt"
            class="link"
            :href="'https://www.bilibili.com/video/' + p.receipt"
            target="_blank"
            rel="noopener"
            >{{ p.receipt }} <ExternalLink
          /></a>
          <button class="btn" v-if="p.status === 'unknown'" @click="resolve(p)">核实结果</button>
          <button
            v-if="p.status === 'verification' && p.uid === account.uid"
            class="btn primary"
            @click="showVerification(p)"
          >
            安全验证
          </button>
          <span v-else-if="p.status === 'verification'">请登录原账号</span>
          <button
            class="btn"
            v-if="
              byId.has(p.task) &&
              p.status === 'failed' &&
              posts.find((row) => row.task === p.task)?.id === p.id
            "
            @click="retryPost(p)"
          >
            重新投稿
          </button>
          <button
            class="btn"
            v-if="p.status === 'pending' || p.status === 'verification'"
            @click="act(() => api('posts/' + p.id + '/resolve', {}))"
          >
            取消投稿
          </button>
        </article>
      </section>
    </template>
  </main>
  <div v-if="modal" class="backdrop" @click.self="close">
    <section class="dialog card" role="dialog" aria-modal="true">
      <div class="dialog-head">
        <h2>
          {{
            {
              create: '新建转录任务',
              publish: '投稿到 B 站',
              login: '登录哔哩哔哩',
              account: 'B 站账号',
              resolve: '核实投稿结果',
              delete: '删除任务',
              verification: 'B 站投稿安全验证',
            }[modal]
          }}
        </h2>
        <button :disabled="busy" aria-label="关闭" @click="close"><X /></button>
      </div>
      <div v-if="modal === 'delete'" class="delete-dialog">
        <div class="delete-target">
          <strong>{{ deleteTarget.title }}</strong>
          <p>
            {{ deleteTarget.resolution }}P · {{ voiceName(deleteTarget.voice) }} ·
            {{ deleteTarget.video }}
          </p>
        </div>
        <p v-if="deleteBlock">{{ deleteBlock }}</p>
        <template v-else>
          <p>
            将永久删除此任务及其本地成片、字幕、校验报告和封面。原片、试听、音色和缓存仅在没有其他任务使用时清理。
          </p>
          <p>投稿记录和 B 站稿件会保留，记录中将显示占位封面。</p>
        </template>
        <footer>
          <button class="btn" :disabled="busy" @click="close">
            {{ deleteBlock ? '关闭' : '取消' }}
          </button>
          <button
            v-if="!deleteBlock"
            class="btn confirm-delete"
            :disabled="busy"
            @click="deleteTask"
          >
            <Trash2 />{{ busy ? '删除中…' : '确认删除' }}
          </button>
        </footer>
      </div>
      <Verification
        v-if="modal === 'verification'"
        :post="verification"
        @resumed="resumed"
        @dismiss="close"
      />
      <form
        v-if="['create', 'publish'].includes(modal)"
        :class="{ 'manual-publish': modal === 'publish' }"
        @submit.prevent="submit"
      >
        <template v-if="modal === 'create'">
          <div class="pair task-source">
            <label
              >YouTube 视频链接<input
                required
                type="url"
                v-model="form.url"
                placeholder="https://www.youtube.com/watch?v=…"
                autofocus
            /></label>
            <label
              >视频分辨率<select v-model="form.resolution">
                <option v-for="r in [2160, 1440, 1080, 720, 480, 360]" :value="r">
                  {{ r }}P {{ r === 2160 ? ' · 4K' : r === 1080 ? ' · 默认' : '' }}
                </option>
              </select></label
            >
          </div>
          <DubPicker
            :previous="form.previous"
            v-model="form.voice"
            v-model:original-mix="form.originalMix"
            :url="form.url"
            @preview="player?.pause()"
            @working="previewWorking = $event"
          />
          <label
            >任务名称（可选）
            <input v-model="form.taskName" maxlength="160" placeholder="留空使用中文译名" />
          </label>
          <div class="switchline">
            <div>
              <b>完成后自动投稿</b>
              <p>
                {{
                  form.automatic
                    ? '完成即提交，包含标记为建议复核的片段。'
                    : '先预览中文成片，再手动发布。'
                }}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="自动投稿"
              :aria-checked="form.automatic"
              :class="{ on: form.automatic }"
              @click="
                form.automatic = !form.automatic;
                form.confirmed = false;
              "
            >
              <span />
            </button>
          </div>
        </template>
        <template v-if="modal === 'publish' || form.automatic">
          <label for="post-title">
            <span class="title-label"
              >投稿标题
              <small>{{
                form.automatic && !titleLength
                  ? '转录后自动填入中文译名'
                  : titleLength + titlePrefix.length + ' / 80'
              }}</small>
            </span>
            <span class="post-title">
              <span>{{ titlePrefix }}</span>
              <textarea
                id="post-title"
                :disabled="generating"
                aria-label="投稿标题"
                rows="2"
                v-model="form.title"
                :required="!form.automatic"
                @input="cleanPostTitle"
                @blur="form.title = titleBody(form.title)"
                :placeholder="form.automatic ? '留空使用中文译名' : '请输入投稿标题'"
              ></textarea>
            </span>
          </label>
          <p v-if="titleLength > titleLimit" class="err">加上前缀后超过 80 字，请缩短标题。</p>
          <div class="account-box" v-if="!ready">
            登录后才能投稿<button class="link" type="button" @click="login">
              扫码登录 <ChevronRight />
            </button>
          </div>
          <div v-else class="account-box">
            <span>投稿账号 · {{ account.name }}</span
            ><small>UID {{ account.uid }}</small>
          </div>
          <div class="metadata-note">
            <p v-if="form.automatic">
              成片后，AI 会根据标题和最多 2000 字文稿补齐分区与标签。已填写的内容将保留。
            </p>
            <template v-else>
              <p aria-live="polite">
                {{
                  needsMetadata
                    ? 'AI 根据标题和最多 2000 字文稿补齐空缺项，按用量计费。'
                    : '分区和标签已填写，可直接修改，确认后再投稿。'
                }}
              </p>
              <button
                type="button"
                class="btn soft"
                :disabled="busy || !needsMetadata"
                @click="suggest"
              >
                <LoaderCircle v-if="generating" class="spin" /><Sparkles v-else />{{
                  generating ? '生成中…' : '自动生成'
                }}
              </button>
            </template>
          </div>
          <div class="pair post-fields">
            <CategoryPicker
              v-model="form.tid"
              :items="categories"
              :disabled="generating"
              @update:model-value="form.confirmed = false"
            />
            <label
              >标签（逗号分隔）<input
                v-model="form.tags"
                :disabled="generating"
                @input="form.confirmed = false"
                placeholder="留空由 AI 生成"
            /></label>
          </div>
          <p v-if="modal === 'publish' && actionError" role="alert" class="err">
            {{ actionError }}
          </p>
          <label
            >稿件简介<textarea
              v-model="form.description"
              rows="2"
              maxlength="1800"
              placeholder="简要介绍视频内容"
            ></textarea>
          </label>
          <label
            >可见范围
            <select v-model="form.visibility" @change="form.confirmed = false">
              <option value="public">公开</option>
              <option value="private">仅自己可见</option>
            </select>
          </label>
          <p>
            以转载方式投稿，自动附加原视频链接和 AI
            配音说明。请确保有权翻译和转载该内容，提交后需等待 B 站审核。
          </p>
          <label class="agree"
            ><input
              type="checkbox"
              required
              v-model="form.confirmed"
              :disabled="!form.automatic && needsMetadata"
            />确认使用上述账号{{ form.automatic ? '自动' : '' }}投稿（{{
              form.visibility === 'private' ? '仅自己可见' : '公开'
            }}）</label
          >
        </template>
        <p v-else>
          使用 OpenAI API 转写、翻译和配音，按实际用量计费。{{
            form.originalMix ? '中文配音将与原声混合' : '中文音轨将替换原声'
          }}，原片单独保留。
        </p>
        <footer>
          <button type="button" class="btn" @click="close">取消</button
          ><button
            class="btn primary"
            :disabled="
              busy ||
              (modal === 'create' && previewWorking) ||
              ((form.automatic || modal === 'publish') &&
                (!ready ||
                  !form.confirmed ||
                  titleLength > titleLimit ||
                  (!form.automatic &&
                    (!titleLength || needsMetadata || form.taskId !== active?.id))))
            "
          >
            {{
              modal === 'publish' ? '确认投稿' : form.automatic ? '创建并启用自动投稿' : '开始转录'
            }}
          </button>
        </footer>
      </form>
      <div v-if="modal === 'login'" class="scan">
        <img v-if="qr.image" :src="qr.image" alt="哔哩哔哩登录二维码" />
        <button v-else-if="qr.status === 'expired' || actionError" class="btn" @click="login">
          <RefreshCw />重新获取二维码
        </button>
        <LoaderCircle class="spin" v-else />
        <b>{{
          qr.status === 'expired'
            ? '二维码已失效或登录未完成'
            : qr.status === 'checking'
              ? '正在验证账号'
              : '使用哔哩哔哩客户端扫码登录'
        }}</b>
        <p>登录凭据由 biliup 保存在本机。</p>
      </div>
      <div v-if="modal === 'account'">
        <p>{{ account.name }} · UID {{ account.uid }}</p>
        <footer>
          <button
            class="btn"
            @click="
              act(async () => {
                await api('logout', {});
                modal = '';
              })
            "
          >
            <LogOut />退出本机登录</button
          ><button
            class="btn"
            @click="
              act(async () => {
                const a = await api('refresh', {});
                modal = '';
                toast(a.status === 'online' ? '登录有效' : '请重新扫码登录');
              })
            "
          >
            验证登录
          </button>
        </footer>
      </div>
      <form v-if="modal === 'resolve'" @submit.prevent="finishResolve">
        <p>请先核对创作中心。已提交的稿件请填写 BV 号，确认没有提交才可留空。</p>
        <label>稿件 ID<input v-model="receipt" placeholder="BV…" /></label>
        <footer>
          <button class="btn" type="button" @click="close">取消</button
          ><button class="btn primary">{{ receipt ? '保存稿件 ID' : '确认未提交' }}</button>
        </footer>
      </form>
      <p class="err" v-if="actionError && modal !== 'publish'">{{ actionError }}</p>
    </section>
  </div>
  <div v-if="notice" class="toast" role="status">{{ notice }}</div>
</template>
