/** stdio runtime seam: the server SDK owns this child; real tools run on the selected device. */
import WebSocket from 'ws';
const socket = new WebSocket(process.env.BOJI_PROXY_URL, { headers: { authorization: 'Bearer ' + process.env.BOJI_PROXY_TOKEN }, maxPayload: 92 * 1024 * 1024 });
let ready = false; let ended = false; const pending = [];
function send(data) { if (ready) socket.send(JSON.stringify({ type: 'input', data: data.toString('base64') })); else pending.push(Buffer.from(data)); }
process.stdin.on('data', send); process.stdin.on('end', () => { if (ready) socket.send(JSON.stringify({ type: 'input', eof: true })); });
socket.on('message', bytes => { const f = JSON.parse(bytes); if (f.type === 'ready') { ready = true; for (const b of pending.splice(0)) send(b); if (process.stdin.readableEnded) socket.send(JSON.stringify({ type: 'input', eof: true })); } else if (f.type === 'process') { if (f.stream === 'exit') { ended = true; socket.close(); process.exitCode = f.code || 0; process.stdin.destroy(); } else (f.stream === 'stdout' ? process.stdout : process.stderr).write(Buffer.from(f.data, 'base64')); } else if (f.type === 'error') { process.stderr.write(String(f.error) + '\n'); process.exitCode = 1; socket.close(); process.stdin.destroy(); } });
socket.on('error', () => { process.stderr.write('Workspace connection failed\n'); });
socket.on('close', () => { if (!ended) process.exitCode = 1; process.stdin.destroy(); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { try { socket.send(JSON.stringify({ type: 'kill' })); } finally { socket.close(); setTimeout(() => process.exit(1), 250).unref(); } });
