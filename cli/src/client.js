import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { Agent, EnvHttpProxyAgent, ProxyAgent, fetch } from 'undici';
import { localHost, proxyUrl } from './config.js';

function dispatcherFor(origin, proxy) {
  if (proxy === false || (!proxy && localHost(new URL(origin).hostname))) return new Agent();
  const env = process.env;
  const address =
    proxy ||
    env.https_proxy ||
    env.HTTPS_PROXY ||
    env.http_proxy ||
    env.HTTP_PROXY ||
    env.all_proxy ||
    env.ALL_PROXY;
  if (!address) return new Agent();
  const uri = proxyUrl(address).href;
  try {
    // An explicit proxy overrides the environment, including NO_PROXY.
    if (proxy) return new ProxyAgent(uri);
    return new EnvHttpProxyAgent({ httpProxy: '', httpsProxy: uri });
  } catch {
    throw Error('代理配置无效，请检查代理地址和认证信息');
  }
}

export function client({ origin, token, proxy }) {
  let dispatcher;
  async function request(route, body, output) {
    dispatcher ??= dispatcherFor(origin, proxy);
    let response;
    try {
      response = await fetch(origin + '/api/' + route, {
        dispatcher,
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + token,
          'X-Studio': 'local',
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: output
          ? undefined
          : AbortSignal.timeout(route.endsWith('/suggest') ? 250000 : 30000),
      });
    } catch {
      throw Error(
        '无法连接 ' +
          origin +
          '，请检查服务、端口和代理设置。' +
          (body ? '提交结果未知，请先查询状态，避免重复操作。' : ''),
      );
    }
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      throw Error(
        'HTTP ' + response.status + ' ' + (problem?.error || '服务拒绝请求，请检查地址和权限'),
      );
    }
    if (output) {
      if (response.headers.get('content-type')?.includes('text/html'))
        throw Error('下载地址返回了网页，请检查端点');
      const fd = fs.openSync(output, 'wx', 0o600);
      try {
        await pipeline(response.body, fs.createWriteStream(output, { fd }));
      } catch (error) {
        fs.rmSync(output, { force: true });
        throw error;
      }
      return { output };
    }
    return response.json().catch(() => {
      throw Error('服务未返回 JSON，请检查译站地址和服务版本');
    });
  }

  async function wait(taskId, postId, automatic) {
    let last;
    for (;;) {
      const state = await request('state');
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task) throw Error('找不到任务');
      const post = postId
        ? state.posts.find((p) => p.id === postId)
        : automatic
          ? state.posts.find((p) => p.task === taskId && p.automatic)
          : null;
      const line = post
        ? '投稿 ' + post.id + ' ' + post.status
        : task.stage + ' ' + task.progress + '%';
      if (line !== last) {
        console.error(line);
        last = line;
      }
      if (['cancelled', 'failed'].includes(task.status)) throw Error(task.error || task.stage);
      if (task.status === 'ready') {
        if (!automatic && !postId) return { task };
        if (!post) throw Error('没有找到投稿记录，请在工作台核对任务');
        if (post.status === 'submitted') return { task, post };
        if (!['pending', 'sending'].includes(post.status))
          throw Error('投稿 ' + post.status + '，请在工作台处理。' + (post.error || ''));
      }
      await sleep(3000);
    }
  }
  return { request, wait };
}
