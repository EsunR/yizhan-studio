import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkAccess } from '../server/access.js';

function request(host, localAddress = '127.0.0.1', remoteAddress = '127.0.0.1', origin) {
  return { headers: { host, origin }, socket: { localAddress, remoteAddress } };
}

test('默认及非 1 配置只允许本机访问', () => {
  for (const value of [undefined, '', '0', 'true', '2']) {
    const { listenHost, accepts } = networkAccess(3928, { YIZHAN_ALLOW_LAN: value });
    assert.equal(listenHost, '127.0.0.1');
    assert.ok(accepts(request('localhost:3928')));
    assert.ok(accepts(request('127.0.0.1:3928')));
    assert.ok(!accepts(request('192.168.1.2:3928', '192.168.1.2', '192.168.1.3')));
    assert.ok(!accepts(request('localhost:3928', '192.168.1.2', '192.168.1.3')));
  }
});

test('局域网模式保留本机访问并校验对端、目的地址、端口和同源请求', () => {
  const { listenHost, accepts } = networkAccess(43928, { YIZHAN_ALLOW_LAN: '1' });
  assert.equal(listenHost, '0.0.0.0');
  assert.ok(accepts(request('localhost:43928')));
  assert.ok(accepts(request('127.0.0.1:43928')));
  for (const ip of ['10.0.0.2', '172.16.0.2', '172.31.255.1', '192.168.1.2']) {
    const host = ip + ':43928';
    assert.ok(accepts(request(host, ip, '192.168.1.3', 'http://' + host)));
    assert.ok(!accepts(request(host, ip, '192.168.1.3', 'http://localhost:43928')));
    assert.ok(!accepts(request(host, ip, '203.0.113.1')));
    assert.ok(!accepts(request(host, '10.0.0.1')));
  }
  for (const ip of ['example.org', '172.15.1.1', '172.32.0.1', '10.0.0.999', '0.0.0.0']) {
    assert.ok(!accepts(request(ip + ':43928', ip)));
  }
  assert.ok(!accepts(request('10.0.0.2:3928', '10.0.0.2')));
  assert.ok(!accepts(request('10.0.0.2:43928:443', '10.0.0.2')));
});

test('容器端口转发保留本地访问，开启后才接受宿主机内网 IP', () => {
  const env = { YIZHAN_CONTAINER: '1' };
  const local = networkAccess(3928, env);
  assert.equal(local.listenHost, '0.0.0.0');
  assert.ok(local.accepts(request('localhost:3928', '172.17.0.2', '172.17.0.1')));
  const forwarded = request('192.168.1.2:3928', '172.17.0.2', '172.17.0.1');
  assert.ok(!local.accepts(forwarded));
  const lan = networkAccess(3928, { ...env, YIZHAN_ALLOW_LAN: '1' });
  assert.ok(lan.accepts(forwarded));
  assert.ok(!lan.accepts(request('203.0.113.1:3928', '172.17.0.2', '172.17.0.1')));
});

test('HTTPS 反代只接受显式配置的 Host、协议和同源请求，不改变监听地址', () => {
  const host = 'studio.example.com:8443';
  const origin = 'https://' + host;
  const proxy = request(host, '172.17.0.2', '172.17.0.1', origin);
  proxy.headers['x-forwarded-proto'] = 'https';
  const env = { YIZHAN_PUBLIC_ORIGIN: origin + '/' };
  assert.equal(networkAccess(3928, env).listenHost, '127.0.0.1');
  assert.ok(!networkAccess(3928, { YIZHAN_ALLOW_LAN: '1' }).accepts(proxy));
  const { accepts } = networkAccess(3928, { ...env, YIZHAN_CONTAINER: '1' });
  const allowed = (headers) => accepts({ ...proxy, headers: { ...proxy.headers, ...headers } });
  assert.ok(allowed({}));
  assert.ok(allowed({ origin: undefined }));
  assert.ok(!allowed({ origin: 'http://' + host }));
  assert.ok(!allowed({ origin: 'https://other.example.com' }));
  assert.ok(!allowed({ origin: 'null' }));
  assert.ok(!allowed({ host: 'studio.example.com' }));
  assert.ok(!allowed({ host: 'other.example.com', 'x-forwarded-host': host }));
  assert.ok(!allowed({ 'x-forwarded-proto': 'http' }));
  assert.ok(!allowed({ 'x-forwarded-proto': undefined }));
  assert.ok(!allowed({ 'x-forwarded-proto': 'https,http' }));
  assert.ok(!accepts({ ...proxy, socket: { remoteAddress: '203.0.113.1' } }));
  assert.ok(accepts(request('localhost:3928')));
});

test('无效的反代地址在启动时拒绝', () => {
  for (const value of [
    '*',
    'http://example.com',
    'https://*.example.com',
    'https://user@host',
    'https://example.com/app',
    'https://example.com:99999',
    'https://example.com?test',
  ]) {
    assert.throws(
      () => networkAccess(3928, { YIZHAN_PUBLIC_ORIGIN: value }),
      /YIZHAN_PUBLIC_ORIGIN/,
    );
  }
});
