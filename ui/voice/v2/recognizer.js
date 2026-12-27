// The sherpa-onnx build uses a classic worker. Audio stays in this worker.
const modelUrl = new URL("model/", self.location.href);
/** @type {RequestInit} */
const request = { mode: "same-origin", redirect: "error" };

async function decompressPart(response, part) {
  if (!response.ok) throw new Error("SenseVoice download failed");
  const compressed = await response.arrayBuffer();
  if (compressed.byteLength !== part.compressed) throw new Error("Incomplete SenseVoice download");
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
  const raw = await new Response(stream).arrayBuffer();
  if (raw.byteLength !== part.size) throw new Error("Incomplete SenseVoice data");
  return { raw, compressed };
}

async function loadPart(part, cache) {
  const url = new URL(part.file, modelUrl);
  const hit = await cache?.match(url).catch(() => null);
  if (hit) {
    try {
      return (await decompressPart(hit, part)).raw;
    } catch {
      await cache.delete(url).catch(() => {});
    }
  }
  const { raw, compressed } = await decompressPart(await fetch(url, request), part);
  await cache?.put(url, new Response(compressed)).catch(() => {});
  return raw;
}

async function initializeSenseVoice() {
  const response = await fetch(new URL("manifest.json", modelUrl), request);
  if (!response.ok) throw new Error("SenseVoice manifest unavailable");
  const { sha256, wasm, model } = await response.json();
  const cache = await self.caches?.open("boji-sensevoice-" + sha256).catch(() => null);
  const jobs = [wasm, model].flatMap(asset => {
    asset.buffer = new Uint8Array(asset.size);
    return asset.parts.map(part => ({ part, buffer: asset.buffer }));
  });
  const total = jobs.reduce((size, job) => size + job.part.compressed, 0);
  let received = 0;
  let next = 0;
  async function download() {
    while (next < jobs.length) {
      const { part, buffer } = jobs[next++];
      buffer.set(new Uint8Array(await loadPart(part, cache)), part.offset);
      received += part.compressed;
      postMessage({ percent: Math.floor(received * 100 / total) });
    }
  }
  const [{ createDictation, MODEL_RATE }] = await Promise.all([
    import("./dictation.js"),
    ...Array.from({ length: 4 }, download),
  ]);

  importScripts("model/sherpa-onnx-asr.js", "model/sherpa-onnx-vad.js");
  self.Module = {
    wasmBinary: wasm.buffer.buffer,
    getPreloadedPackage() {
      const buffer = model.buffer.buffer;
      model.buffer = null;
      return buffer;
    },
    onAbort: () => postMessage({ error: true }),
    onRuntimeInitialized() {
      const module = self.Module;
      const recognizer = new OfflineRecognizer({
        modelConfig: {
          senseVoice: { model: "./sense-voice.onnx", language: "auto", useInverseTextNormalization: 1 },
          tokens: "./tokens.txt",
        },
      }, module);
      const vad = createVad(module, {
        sileroVad: {
          model: "./silero_vad.onnx", threshold: 0.5, minSilenceDuration: 0.65,
          minSpeechDuration: 0.16, maxSpeechDuration: 16, windowSize: 512,
        },
        sampleRate: MODEL_RATE,
        bufferSizeInSeconds: 20,
      });
      if (!recognizer.handle || !vad.handle) throw new Error("SenseVoice initialization failed");
      for (const file of ["/sense-voice.onnx", "/silero_vad.onnx", "/tokens.txt"]) module.FS_unlink?.(file);

      const decode = samples => {
        const stream = recognizer.createStream();
        try {
          stream.acceptWaveform(MODEL_RATE, samples);
          recognizer.decode(stream);
          return recognizer.getResult(stream).text;
        } finally {
          stream.free();
        }
      };
      let dictation;
      self.onmessage = ({ data }) => {
        try {
          dictation ??= createDictation(vad, decode, message => postMessage(message), data.rate);
          if (data.samples) dictation.write(data.samples);
          if (data.finish) {
            dictation.finish();
            dictation = null;
          }
        } catch {
          postMessage({ error: true });
        }
      };
      postMessage({ ready: true });
    },
  };
  importScripts("model/sherpa-onnx-wasm-main-vad-asr.js");
}

initializeSenseVoice().catch(() => postMessage({ error: true }));
