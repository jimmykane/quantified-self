import { chmodSync } from 'node:fs';
import { createServer } from 'node:http';
import { lookup } from 'node:dns/promises';
import { connect, isIPv4 } from 'node:net';

// A CONNECT proxy exposes only explicitly selected public HTTPS destinations.
export function isPublicAddress(address) {
  if (!isIPv4(address)) return false;
  const [a, b, c] = address.split('.').map(Number);

  return a > 0 && a < 224 && a !== 10 && a !== 127 && !(a === 100 && b >= 64 && b <= 127)
    && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31)
    && !(a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99)))
    && !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    && !(a === 203 && b === 0 && c === 113);
}

export function allowedHost(authority, allowed) {
  const match = /^([a-z0-9][a-z0-9.-]*):443$/i.exec(authority ?? '');
  const host = match?.[1].toLowerCase();

  return host && allowed.has(host) ? host : null;
}

function refuse(socket, status = 403) {
  socket.end(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : 'Bad Gateway'}\r\nConnection: close\r\n\r\n`);
}

export function startProxy(path, hosts, { resolve = lookup, dial = connect } = {}) {
  const allowed = new Set(hosts);

  const server = createServer((_request, response) => {
    response.writeHead(403);
    response.end();
  });

  server.on('connect', async (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    const host = allowedHost(request.url, allowed);

    if (!host) return refuse(socket);
    let address;

    try {
      const addresses = await resolve(host, { family: 4, all: true });

      if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) return refuse(socket);
      address = addresses[0].address;
    } catch { return refuse(socket, 502); }

    if (socket.destroyed) return;
    const upstream = dial({ host: address, port: 443 });
    let established = false;
    upstream.setTimeout(60_000, () => upstream.destroy());
    upstream.on('error', () => established ? socket.destroy() : refuse(socket, 502));
    upstream.on('close', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.once('connect', () => {
      established = true;
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');

      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
  });
  server.on('clientError', (_error, socket) => refuse(socket));
  server.listen(path, () => chmodSync(path, 0o666));

  return server;
}

if (process.argv[1]?.endsWith('/egress-proxy.mjs')) {
  startProxy(process.argv[2], JSON.parse(process.argv[3]));
}
