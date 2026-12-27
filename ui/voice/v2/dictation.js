export const MODEL_RATE = 16000;
const frameSize = 512;
const preRoll = Math.round(MODEL_RATE * 0.45);
const previewInterval = Math.round(MODEL_RATE * 0.75);
const maxSegment = MODEL_RATE * 16;
const cjk = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u;
const sentenceEnd = /[。！？.!?]+$/; // i18n-ignore: input language

// Preserve the fractional sample across microphone packets. Averaging the
// input over each output sample also filters high frequencies when downsampling.
function resampler(rate) {
  let remaining = rate;
  let weighted = 0;
  return {
    accept(samples) {
      if (rate === MODEL_RATE) return samples;
      const output = new Float32Array(Math.ceil(samples.length * MODEL_RATE / rate));
      let size = 0;
      for (const sample of samples) {
        let width = MODEL_RATE;
        while (width) {
          const overlap = Math.min(width, remaining);
          weighted += overlap * sample;
          remaining -= overlap;
          width -= overlap;
          if (!remaining) {
            output[size++] = weighted / rate;
            remaining = rate;
            weighted = 0;
          }
        }
      }
      return output.subarray(0, size);
    },
    finish() {
      return rate === remaining ? [] : [weighted / (rate - remaining)];
    },
  };
}

function join(left, right) {
  if (!left || !right) return left || right;
  const adjacent = /[。！？、，；：]$/.test(left) || (cjk.test(left.at(-1)) && cjk.test(right[0])); // i18n-ignore: input language
  return left + (adjacent ? "" : " ") + right;
}

export function createDictation(vad, decode, publish, rate) {
  const convert = resampler(rate);
  const frame = new Float32Array(frameSize);
  const audio = new Float32Array(maxSegment + frameSize);
  let frameUsed = 0;
  let length = 0;
  let committed = "";
  let preview = "";
  let nextPreview = previewInterval;
  let lastText = "";

  function retain(count) {
    if (length <= count) return;
    audio.copyWithin(0, length - count, length);
    length = count;
  }

  function commit() {
    while (!vad.isEmpty()) {
      const { samples } = vad.front();
      vad.pop();
      committed = join(committed, decode(samples).trim() || preview);
      preview = "";
    }
    nextPreview = previewInterval;
  }

  function acceptFrame() {
    if (!vad.isDetected()) retain(preRoll);
    audio.set(frame, length);
    length += frame.length;
    vad.acceptWaveform(frame);
    // Bound repeated inference even if the speaker goes a long time without a pause.
    const full = length >= maxSegment && vad.isDetected();
    if (full) vad.flush();
    if (!vad.isEmpty()) {
      commit();
      retain(full ? 0 : preRoll);
    }
    frameUsed = 0;
  }

  function accept(samples) {
    for (let offset = 0; offset < samples.length;) {
      const count = Math.min(frame.length - frameUsed, samples.length - offset);
      frame.set(samples.subarray(offset, offset + count), frameUsed);
      frameUsed += count;
      offset += count;
      if (frameUsed === frame.length) acceptFrame();
    }
  }

  return {
    write(samples) {
      accept(convert.accept(samples));
      if (vad.isDetected() && length >= nextPreview) {
        const start = performance.now();
        preview = decode(audio.subarray(0, length)).trim() || preview;
        // Give slower devices time to process new sound before decoding the same sentence again.
        nextPreview = length + Math.max(previewInterval, Math.ceil((performance.now() - start) * MODEL_RATE / 500));
      }
      // SenseVoice treats each preview as a complete sentence. Keep the
      // punctuation within it while leaving the current sentence open.
      const text = join(committed, preview.replace(sentenceEnd, ""));
      if (text !== lastText) publish({ text, done: false });
      lastText = text;
    },
    finish() {
      accept(Float32Array.from(convert.finish()));
      frame.fill(0, frameUsed);
      acceptFrame();
      frame.fill(0);
      acceptFrame();
      vad.flush();
      commit();
      vad.reset();
      publish({ text: committed, done: true });
    },
  };
}
