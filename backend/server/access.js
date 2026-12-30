import { isIPv4 } from 'node:net';

function isPrivateIPv4(ip) {
  return isIPv4(ip) && /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(ip);
}

function parsePublicOrigin(value) {
  if (!value) return null;
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i.test(value) || !URL.canParse(value))
    throw Error('YIZHAN_PUBLIC_ORIGIN 需为单个 HTTPS 地址，例如 https://studio.example.com');
  return new URL(value);
}

export function networkAccess(port, env) {
  const lan = env.YIZHAN_ALLOW_LAN === '1';
  const container = env.YIZHAN_CONTAINER === '1';
  const external = parsePublicOrigin(env.YIZHAN_PUBLIC_ORIGIN);
  const listenHost = lan || container ? '0.0.0.0' : '127.0.0.1';

  function accepts({ headers, socket }) {
    const { host, origin } = headers;
    if (!host) return false;
    const { localAddress, remoteAddress } = socket;
    const loopback = remoteAddress === '127.0.0.1';
    // Container port forwarding can replace the client address with the gateway.
    if (!loopback && !isPrivateIPv4(remoteAddress)) return false;
    // Only the configured HTTPS origin is eligible. Never infer it from forwarded headers.
    if (headers['x-forwarded-proto'] !== undefined) {
      if (!external || headers['x-forwarded-proto'] !== 'https') return false;
      const authority = host.toLowerCase();
      return (
        (authority === external.host || (!external.port && authority === external.host + ':443')) &&
        (origin === undefined || origin === external.origin)
      );
    }
    if (origin !== undefined && origin !== 'http://' + host) return false;
    const ip = host.split(':')[0];
    if (host !== ip + ':' + port && !(port === 80 && host === ip)) return false;
    if (ip === 'localhost' || ip === '127.0.0.1') return loopback || container;
    // Docker sees its own interface address instead of the host's LAN address.
    return lan && isPrivateIPv4(ip) && (container || ip === localAddress);
  }
  return { lan, listenHost, accepts };
}
