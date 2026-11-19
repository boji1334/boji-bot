import readline from 'node:readline';
import { DeviceEngine, handleController } from './engine.mjs';
const send = frame => process.stdout.write(JSON.stringify(frame) + '\n');
const engine = new DeviceEngine(send, { runtime: process.env.BOJI_RUNTIME, stateDir: process.env.BOJI_STATE });
const lines = readline.createInterface({ input: process.stdin });
lines.on('line', line => { if (line.length > 92 * 1024 * 1024) return void process.exit(1); try { handleController(engine, JSON.parse(line), send); } catch { process.exitCode = 1; lines.close(); } });
lines.once('close', async () => { await engine.close(); });
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, async () => { await engine.close(); process.exit(); });
