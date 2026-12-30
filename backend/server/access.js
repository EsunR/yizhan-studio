import { isIPv4 } from 'node:net';

function isPrivateIPv4(ip) {
  return isIPv4(ip) && /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(ip);
}

export function networkAccess(port, env) {
  const lan = env.YIZHAN_ALLOW_LAN === '1';
  const container = env.YIZHAN_CONTAINER === '1';
  const listenHost = lan || container ? '0.0.0.0' : '127.0.0.1';
  function accepts({ headers: { host, origin }, socket }) {
    if (!host || (origin && origin !== 'http://' + host)) return false;
    const ip = host.split(':')[0];
    if (host !== ip + ':' + port && !(port === 80 && host === ip)) return false;
    const { localAddress, remoteAddress } = socket;
    const loopback = remoteAddress === '127.0.0.1';
    // Container port forwarding can replace the client address with the gateway.
    if (!loopback && !isPrivateIPv4(remoteAddress)) return false;
    if (ip === 'localhost' || ip === '127.0.0.1') return loopback || container;
    // Docker sees its own interface address instead of the host's LAN address.
    return lan && isPrivateIPv4(ip) && (container || ip === localAddress);
  }
  return { lan, listenHost, accepts };
}
