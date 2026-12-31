#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { proxyLabel, resolveConfig, saveConfig } from '../src/config.js';
import { client } from '../src/client.js';
import { readFileSync } from 'node:fs';

const defaultVoice = 'custom';
const help = `译站 CLI · yizhan <命令> [参数]

  config set                         校验并保存连接信息
  config show                        显示配置路径、服务地址和代理，隐藏凭据
  whoami                             查看译站用户、密钥配置状态与 B 站账号
  transcribe <YouTube URL>           创建中文转录任务
  tasks                              列出任务
  status <任务ID>                     查看任务、费用及相关投稿
  download <任务ID> <类型> -o <文件>   下载 dubbed / original / captions / report
  publish <任务ID> --yes              将已有成片投稿到 B 站
  categories [--search 关键词]        按主分区、子分区或编号查询可用分区
  suggest <任务ID>                    用 OpenAI 生成分区和标签，仅预览，不投稿
  posts                              列出投稿和回执

连接   --endpoint http://127.0.0.1 --port 3928 --token <令牌>
       --token-stdin 从管道读取令牌，--config <文件> 指定配置
       默认使用 ~/.config/yizhan/config.json
       本机和可信局域网私有 IPv4 可用 HTTP，公网端点需 HTTPS
代理   --proxy <地址> 为 HTTPS 端点指定 HTTP、HTTPS 或 SOCKS5 代理
       --no-proxy 强制直连，--proxy auto 恢复环境变量代理
       默认本机和内网直连，公网读取 HTTPS_PROXY、HTTP_PROXY、ALL_PROXY 和 NO_PROXY
转录   --resolution 1080 --voice ${defaultVoice} --name <任务名称>
       默认使用智能定制音色，可指定 cedar、marin、alloy、coral、ash 或 adaptive（原声自适应）
       --publish --yes 转录完成后自动投稿
投稿   --title <稿件标题> --tid auto|编号 --tags 标签1,标签2 --description <简介>
       省略分区或标签时，服务端使用标题及最多 2000 字文稿自动补齐，按 API 用量计费
       --visibility public|private 默认公开，--uid <B站UID> 校验目标账号
通用   --wait 等待转录或投稿结束，输出 JSON，进度写到 stderr
       --help 显示帮助，--version 显示版本
`;
const connection = ['endpoint', 'port', 'token', 'token-stdin', 'config', 'proxy', 'no-proxy'];
const posting = ['title', 'tid', 'tags', 'description', 'visibility', 'uid', 'yes'];
const commands = {
  config: [1],
  whoami: [0],
  tasks: [0],
  posts: [0],
  categories: [0, 'search'],
  suggest: [1, 'title', 'tid', 'tags'],
  status: [1],
  download: [2, 'output'],
  publish: [1, 'wait', ...posting],
  transcribe: [1, 'wait', 'resolution', 'voice', 'name', 'publish', ...posting],
};
function parse() {
  const options = {};
  for (const name of [...connection, ...posting, 'resolution', 'voice', 'name', 'output', 'search'])
    options[name] = { type: 'string' };
  options.output.short = 'o';
  for (const name of ['yes', 'wait', 'publish', 'token-stdin', 'no-proxy', 'help', 'version'])
    options[name] = { type: 'boolean' };
  options.help.short = 'h';
  options.version.short = 'v';
  try {
    return parseArgs({ options, allowPositionals: true });
  } catch {
    throw Error('命令行参数无效，请运行 yizhan --help');
  }
}
function metadata(f) {
  const tid = f.tid ?? 'auto';
  if (tid !== 'auto' && !/^[1-9]\d{0,4}$/.test(tid)) throw Error('分区应为 auto 或有效分区编号');
  return { title: f.title ?? '', tid: tid === 'auto' ? 0 : Number(tid), tags: f.tags ?? '' };
}
function taskPath(id) {
  if (!/^[\w-]+$/.test(id)) throw Error('任务 ID 无效');
  return 'tasks/' + id;
}
async function main() {
  const {
    values: f,
    positionals: [command, ...args],
  } = parse();
  if (f.version)
    return console.log(
      JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version,
    );
  if (f.help || !command) return console.log(help);
  const [argCount, ...allowed] = Object.hasOwn(commands, command) ? commands[command] : [];
  if (
    argCount !== args.length ||
    Object.keys(f).some((k) => ![...connection, ...allowed].includes(k))
  )
    throw Error('命令或参数不匹配，请运行 yizhan --help');
  const [value, kind] = args;
  if (command === 'config' && !['set', 'show'].includes(value))
    throw Error('请使用 config set 或 config show');
  const settings = resolveConfig(f, command === 'config' && value === 'set');
  const { request, wait } = client(settings);
  if (command === 'categories') {
    const query = f.search?.trim().toLowerCase() || '';
    const items = await request('categories');
    return items.filter((item) =>
      [item.parent, item.name, item.id].join(' ').toLowerCase().includes(query),
    );
  }
  if (command === 'suggest') return request(taskPath(value) + '/suggest', { post: metadata(f) });
  if (command === 'config') {
    if (value === 'set') {
      await request('auth/me');
      saveConfig(settings);
    }
    return {
      file: settings.file,
      endpoint: settings.endpoint,
      port: settings.port,
      proxy: proxyLabel(settings),
      token: '已配置',
    };
  }
  if (command === 'whoami') {
    const user = await request('auth/me');
    const { account } = await request('state');
    return { ...user, account };
  }
  if (command === 'download') {
    if (!f.output || !['dubbed', 'original', 'captions', 'report'].includes(kind))
      throw Error('请选择有效的下载类型和 -o 输出文件');
    return request(taskPath(value) + '/' + kind + '?download=1', undefined, f.output);
  }
  if (['tasks', 'posts', 'status'].includes(command)) {
    const state = await request('state');
    if (command !== 'status') return state[command];
    const task = state.tasks.find((t) => t.id === value);
    if (!task) throw Error('找不到任务');
    return { task, posts: state.posts.filter((p) => p.task === value) };
  }
  const publishing = command === 'publish' || f.publish;
  if (!publishing && posting.some((k) => f[k] !== undefined))
    throw Error('投稿参数需要同时指定 --publish --yes');
  const body = {};
  if (publishing) {
    const visibility = f.visibility ?? 'public';
    if (!['public', 'private'].includes(visibility)) throw Error('可见范围应为 public 或 private');
    if (!f.yes)
      throw Error(
        '将以' + (visibility === 'private' ? '仅自己可见' : '公开') + '方式投稿，确认请加 --yes',
      );
    const { account } = await request('state');
    if (account.status !== 'online' || !account.uid) throw Error('请先在译站工作台登录 B 站');
    if (f.uid !== undefined && f.uid !== String(account.uid))
      throw Error('当前 B 站账号与 --uid 不符');
    body.uid = account.uid;
    body.post = {
      ...metadata(f),
      description: f.description ?? '',
      visibility,
    };
  }
  const manual = command === 'publish';
  if (!manual)
    Object.assign(body, {
      url: value,
      title: f.name,
      resolution: Number(f.resolution ?? 1080),
      voice: f.voice ?? defaultVoice,
    });
  const result = await request(manual ? taskPath(value) + '/publish' : 'tasks', body);
  if (!f.wait)
    return {
      ...result,
      ...(publishing ? { uid: body.uid, visibility: body.post.visibility } : {}),
    };
  console.error((manual ? '投稿 ID ' : '任务 ID ') + result.id);
  return wait(manual ? value : result.id, manual ? result.id : null, !!f.publish);
}

try {
  const result = await main();
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
} catch (e) {
  console.error('译站 CLI · ' + e.message.replace(/yz_[A-Za-z0-9_-]{43}/g, '[已隐藏]'));
  process.exitCode = 1;
}
