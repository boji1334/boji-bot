import http from 'node:http';
import { pipeline } from 'node:stream';

const origin = new URL(process.env.BOJI_PUBLIC_ORIGIN);
if (origin.protocol !== 'https:' || process.env.BOJI_PUBLIC_ORIGIN !== origin.origin) {
  throw new Error('BOJI_PUBLIC_ORIGIN must be the exact HTTPS origin, for example https://bot.example.com');
}
const botPort = Number(process.env.AMB_UI_PORT ?? 3600);
const entryPort = Number(process.env.BOJI_ENTRY_PORT ?? 3609);
if ([botPort, entryPort].some(port => !Number.isSafeInteger(port) || port < 1024 || port > 65535) || botPort === entryPort) {
  throw new Error('Choose two different ports from 1024 to 65535 for the Bot and HTTPS entry.');
}
const target = '127.0.0.1:' + botPort;
const protectedStatus = await fetch('http://' + target + '/amb/api/status', { signal: AbortSignal.timeout(3500) });
await protectedStatus.body?.cancel();
if (protectedStatus.status !== 401) {
  throw new Error('The Bot endpoint must require a token. Start it with deploy/start-bot.mjs first.');
}

const navigationPaths = new Set(['/', '/index.html', '/__amb/login']);
function allowed(request) {
  const headers = request.headers;
  if (headers.host !== origin.host || (headers.origin && headers.origin !== origin.origin)) return false;
  if (headers['sec-fetch-site'] !== 'cross-site') return true;
  return ['GET', 'HEAD'].includes(request.method)
    && !headers.upgrade
    && headers['sec-fetch-mode'] === 'navigate'
    && headers['sec-fetch-dest'] === 'document'
    && navigationPaths.has(request.url.split('?', 1)[0]);
}

function requestOptions(request, upgrade = false) {
  const headers = { ...request.headers, host: target };
  for (const name of Object.keys(headers)) {
    if (name === 'forwarded' || name.startsWith('x-forwarded-')) delete headers[name];
  }
  if (headers.origin) headers.origin = 'http://' + target;
  if (!upgrade) {
    delete headers.connection;
    delete headers.upgrade;
  }
  return { hostname: '127.0.0.1', port: botPort, path: request.url, method: request.method, headers };
}

const server = http.createServer((request, response) => {
  if (!allowed(request)) {
    request.resume();
    response.writeHead(403, { 'cache-control': 'no-store' }).end('Forbidden');
    return;
  }
  const upstream = http.request(requestOptions(request), incoming => {
    const headers = { ...incoming.headers, 'x-content-type-options': 'nosniff' };
    delete headers.connection;
    if (headers['set-cookie']) {
      headers['set-cookie'] = headers['set-cookie'].map(cookie =>
        /;\s*Secure(?:;|$)/i.test(cookie) ? cookie : cookie + '; Secure');
    }
    if (String(headers['content-type']).startsWith('text/event-stream')) headers['x-accel-buffering'] = 'no';
    response.writeHead(incoming.statusCode || 502, headers);
    response.flushHeaders();
    pipeline(incoming, response, () => {});
  });
  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502).end('Bot unavailable');
    else response.destroy();
  });
  request.on('aborted', () => upstream.destroy());
  response.on('close', () => {
    if (!response.writableFinished) upstream.destroy();
  });
  request.pipe(upstream);
});

server.on('upgrade', (request, socket, head) => {
  socket.on('error', () => socket.destroy());
  if (!allowed(request)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  const upstream = http.request(requestOptions(request, true));
  upstream.on('upgrade', (response, peer, upstreamHead) => {
    const status = 'HTTP/1.1 ' + response.statusCode + ' ' + response.statusMessage;
    const lines = [status];
    for (let i = 0; i < response.rawHeaders.length; i += 2) {
      lines.push(response.rawHeaders[i] + ': ' + response.rawHeaders[i + 1]);
    }
    socket.write(lines.join('\r\n') + '\r\n\r\n');
    if (upstreamHead.length) socket.write(upstreamHead);
    if (head.length) peer.write(head);
    socket.on('close', () => peer.destroy());
    peer.on('close', () => socket.destroy());
    peer.on('error', () => socket.destroy());
    socket.pipe(peer).pipe(socket);
  });
  const badGateway = () => socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
  upstream.on('response', response => {
    response.resume();
    badGateway();
  });
  upstream.on('error', badGateway);
  socket.on('close', () => upstream.destroy());
  upstream.end();
});

server.listen(entryPort, '127.0.0.1', () => console.log('HTTPS entry listening on 127.0.0.1:' + entryPort));
process.once('SIGTERM', () => server.close());
