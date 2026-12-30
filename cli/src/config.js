import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

export const defaultFile = path.join(os.homedir(), '.config', 'yizhan', 'config.json');

function location(endpoint, port) {
  let url;
  try {
    url = new URL(endpoint.includes('://') ? endpoint : 'http://' + endpoint);
  } catch {
    throw Error('服务端点无效，请传入主机或 http(s)://主机');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error('端点仅包含协议和主机，请勿填写账号、路径或查询参数');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw Error('远程端点请使用 HTTPS，本地可使用 http://127.0.0.1');
  const number = Number(port ?? (url.port || (url.protocol === 'https:' ? 443 : 3928)));
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw Error('端口需为 1–65535');
  url.port = String(number);
  return { endpoint: url.protocol + '//' + url.hostname, port: number, origin: url.origin };
}

export function resolveConfig(flags, writing = false) {
  const file = path.resolve(flags.config ?? defaultFile);
  let saved = {};
  if (fs.existsSync(file)) {
    try {
      saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (
        !saved ||
        typeof saved.endpoint !== 'string' ||
        !saved.port ||
        typeof saved.token !== 'string'
      )
        throw Error();
    } catch {
      throw Error('无法读取配置，请检查 JSON 的 endpoint、port 和 token 字段');
    }
  } else if (flags.config && !writing) throw Error('指定的配置文件不存在');
  const previous = saved.endpoint && location(saved.endpoint, saved.port);
  const target = location(
    flags.endpoint ?? saved.endpoint ?? 'http://127.0.0.1',
    flags.port ?? (flags.endpoint === undefined ? saved.port : undefined),
  );
  if (flags.token !== undefined && flags['token-stdin']) throw Error('只选一种令牌输入方式');
  let token = flags.token;
  if (flags['token-stdin']) {
    if (process.stdin.isTTY) throw Error('请通过管道向 --token-stdin 输入令牌');
    token = fs.readFileSync(0, 'utf8').trim();
  }
  if (token === undefined && previous) {
    if (previous.origin !== target.origin) throw Error('端点或端口已改变，请显式提供对应的令牌');
    token = saved.token;
  }
  if (!token) throw Error('请使用 --token、--token-stdin 或先运行 yizhan config set');
  if (!/^yz_[A-Za-z0-9_-]{43}$/.test(token)) throw Error('请使用译站设置页签发的 CLI 令牌');
  return { file, ...target, token };
}

export function saveConfig({ file, endpoint, port, token }) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (fs.existsSync(file)) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw Error('配置路径必须是普通文件');
  }
  const temp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify({ endpoint, port, token }, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
