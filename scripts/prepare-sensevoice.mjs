import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const version = "1.12.36";
const release = `sherpa-onnx-wasm-simd-${version}-vad-asr-zh_en_ja_ko_cantonese-sense_voice_small`;
const sha256 = "c8cf6bce0e613393a0efb3888de425d42f99e9c6f7919cae814eaf277f0cf974";
const engine = "sherpa-onnx-wasm-main-vad-asr";
const scripts = [`${engine}.js`, "sherpa-onnx-asr.js", "sherpa-onnx-vad.js"];
const partSize = 4 * 1024 * 1024;

async function verifyArchive(file) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex") === sha256;
}

async function assetsReady(dir) {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(dir, "manifest.json"), "utf8"));
    if (manifest.sha256 !== sha256) return false;
    const parts = [...manifest.wasm.parts, ...manifest.model.parts];
    const files = await Promise.all(parts.map(part => fs.stat(path.join(dir, part.file))));
    await Promise.all(scripts.map(file => fs.access(path.join(dir, file))));
    return files.every((entry, index) => entry.size === parts[index].compressed);
  } catch {
    return false;
  }
}

async function pack(source, dir, name) {
  const parts = [];
  let size = 0;
  for await (const bytes of createReadStream(source, { highWaterMark: partSize })) {
    const file = `${name}-${parts.length}.bin`;
    const compressed = gzipSync(bytes);
    await fs.writeFile(path.join(dir, file), compressed);
    parts.push({ file, offset: size, size: bytes.length, compressed: compressed.length });
    size += bytes.length;
  }
  return { size, parts };
}

export async function prepareSenseVoice(project = root) {
  const dir = path.join(project, "ui/voice/v2/model");
  if (await assetsReady(dir)) return;
  const cache = path.join(project, "build/voice-cache");
  await fs.mkdir(cache, { recursive: true });
  const stage = await fs.mkdtemp(path.join(cache, "sensevoice-stage-"));
  const archive = path.join(cache, `sherpa-onnx-sensevoice-${version}.tar.bz2`);
  try {
    if (!await verifyArchive(archive).catch(() => false)) {
      const url = `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${version}/${release}.tar.bz2`;
      const download = path.join(stage, "download.tar.bz2");
      console.log(`Downloading SenseVoiceSmall (sherpa-onnx ${version})`);
      const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
      if (!response.ok || !response.body) throw new Error(`SenseVoice download returned HTTP ${response.status}`);
      await pipeline(response.body, createWriteStream(download));
      if (!await verifyArchive(download)) throw new Error("SenseVoice archive SHA-256 mismatch");
      await fs.rename(download, archive);
    }
    await exec("tar", ["-xf", archive, "-C", stage]);
    const source = path.join(stage, release);
    const assets = path.join(stage, "model");
    await fs.mkdir(assets);
    const [wasm, model] = await Promise.all([
      pack(path.join(source, `${engine}.wasm`), assets, "engine"),
      pack(path.join(source, `${engine}.data`), assets, "model"),
      ...scripts.map(file => fs.copyFile(path.join(source, file), path.join(assets, file))),
    ]);
    await fs.mkdir(dir, { recursive: true });
    await fs.cp(assets, dir, { recursive: true });
    await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify({ sha256, wasm, model }));
    console.log("Prepared SenseVoiceSmall browser assets");
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

// Electron Builder calls this before writing the desktop package.
export default () => prepareSenseVoice();

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepareSenseVoice();
}
