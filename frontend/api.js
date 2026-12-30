let sessionUser;
export function setUser(id) {
  sessionUser = id;
}
export async function api(path, body, method = body ? 'POST' : 'GET') {
  const r = await fetch('/api/' + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Studio': 'local',
      ...(sessionUser ? { 'X-Studio-User': String(sessionUser) } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await r.json();
  if (r.status === 401 && path !== 'auth/login' && path !== 'auth/password' && sessionUser)
    window.dispatchEvent(new Event('session-expired'));
  if (!r.ok) throw Object.assign(new Error(result.error || '请求失败'), { status: r.status });
  return result;
}
export const file = (t, type) => '/api/tasks/' + t.id + '/' + type;
export const time = (s) => {
  s = Math.floor(s || 0);
  return [s >= 3600 ? Math.floor(s / 3600) : null, Math.floor(s / 60) % 60, s % 60]
    .filter((v) => v !== null)
    .map((n) => ('' + n).padStart(2, '0'))
    .join(':');
};
export const date = (n) =>
  new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(n);
export const statuses = {
  queued: '排队中',
  running: '转录中',
  ready: '已完成',
  cancelled: '已取消',
  failed: '转录失败',
};
export const labels = {
  verification: '等待验证',
  pending: '等待投稿',
  sending: '投稿中',
  unknown: '待核实',
  failed: '未提交',
  submitted: '已投稿',
};
export function parseSRT(raw) {
  const stamp = (s) => s.split(':').reduce((v, c) => v * 60 + Number(c.replace(',', '.')), 0);
  return raw
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .map((c) => {
      const [, range, ...text] = c.split(/\r?\n/);
      const [start, end] = (range || '').split(' --> ').map(stamp);
      return { start, end, text: text.join(' ') };
    })
    .filter((c) => c.text && c.end > c.start);
}
