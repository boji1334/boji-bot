// Classic worker. All model downloads finish before the microphone opens.
const compressedBytes = { engine: 3179653, model: 62484974 };
const total = compressedBytes.engine + compressedBytes.model;
let received = 0;
let recognizer;
let stream;
const leadingSilence = 0.4;
let audioSeconds = 0;
let committed = "";
let pending = "";
let pendingPauses = new Map();
let lastText = "";

// Cache complete parts independently. A retry only downloads missing parts.
async function load(file, cache) {
  const url = new URL(file, self.location.href).href;
  const hit = await cache?.match(url).catch(() => null);
  const response = hit || await fetch(url, { mode: "same-origin", redirect: "error" });
  if (!response.ok) throw Error("Model download failed");
  const bytes = await response.arrayBuffer();
  if (!hit && cache) await cache.put(url, new Response(bytes)).catch(() => {});
  received += bytes.byteLength;
  postMessage({ percent: Math.floor(received * 100 / total) });
  return bytes;
}

async function unpack(buffers) {
  const stream = new Blob(buffers).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

async function loadModel(cache) {
  const parts = new Array(Math.ceil(compressedBytes.model / 2097152));
  let next = 0;
  async function download() {
    while (next < parts.length) {
      const index = next++;
      parts[index] = await load("part" + index + ".bin", cache);
    }
  }
  await Promise.all(Array.from({ length: 4 }, download));
  return unpack(parts);
}

async function initialize() {
  const cache = await self.caches?.open("boji-voice-v1").catch(() => null);
  const [wasmBinary, data] = await Promise.all([
    load("engine.gz", cache).then(buffer => unpack([buffer])),
    loadModel(cache),
  ]);
  self.Module = {
    wasmBinary,
    getPreloadedPackage: () => data,
    onAbort: () => postMessage({ error: true }),
    onRuntimeInitialized() {
      // A small beam lets the decoder consider words that sound alike (步/部)
      // in context. Keep hints short and use only tokens in this model.
      const hotwordsBuf = "第一步\n第二步\n第三步\n第四步\n第五步\n训练日志\n实验结果\n服务器\n"; // i18n-ignore: input language
      recognizer = createOnlineRecognizer(self.Module, {
        modelConfig: {
          transducer: { encoder: "./encoder.onnx", decoder: "./decoder.onnx", joiner: "./joiner.onnx" },
          tokens: "./tokens.txt", modelingUnit: "cjkchar", debug: 0,
        },
        enableEndpoint: 1,
        decodingMethod: "modified_beam_search",
        maxActivePaths: 4,
        hotwordsBuf,
        hotwordsBufSize: new TextEncoder().encode(hotwordsBuf).length,
        hotwordsScore: 1.2,
      });
      if (!recognizer.handle) throw Error("Model unavailable");
      postMessage({ ready: true });
    },
  };
  importScripts("sherpa.js");
}

const han = /\p{Script=Han}/u;
const segmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("zh", { granularity: "word" })
  : null;

function joinText(left, right) {
  if (!left || !right) return left || right;
  const adjacent = /[。！？，]$/.test(left) || (han.test(left.at(-1)) && han.test(right[0])); // i18n-ignore: input language
  return left + (adjacent ? "" : " ") + right;
}

const terms = new Map([
  "AI", "API", "CPU", "GPU", "GPT", "SSH", "HTTP", "HTTPS", "URL", "SQL", "JSON", "CSV",
  "PDF", "HTML", "CSS", "RGB", "YOLO", "CUDA", "LLM", "ChatGPT", "OpenAI", "Claude",
  "Gemini", "Codex", "GitHub", "Python", "PyTorch", "JavaScript", "TypeScript", "Docker", "Linux",
].map(word => [word.toLowerCase(), word]));

// Format only the displayed transcript, after all offsets into the original
// tokens have been consumed. Never expand a number or guess at a correction.
function formatTranscript(text) {
  const prose = text
    .replace(/(^|[。！？]\s*)[嗯呃]+[，、 ]*(?=请|先|帮我|我想|我们|你[看帮能]|如果|第[一二三]步)/g, "$1") // i18n-ignore: input language
    .replace(/\b(?:g p [ut]|c p u|a p i|s s h|r g b)\b/gi, letters => letters.replaceAll(" ", ""))
    .replace(/\b(?:gpu|cpu|yolo)(?=\d)/gi, word => word.toUpperCase())
    .replace(/(?<![./@-])\b[a-z]+\b(?![./][a-z])/gi, word => terms.get(word.toLowerCase()) ?? word)
    .replace(/\bi(?=\s|['.,?!]|$)/g, "I")
    .replace(/(\p{Script=Han})(?=[a-z])/giu, "$1 ")
    .replace(/([a-z%]|[a-z][\d.-]*\d)(?=\p{Script=Han})/giu, "$1 ")
    .replace(/([。，！？]) +/g, "$1") // i18n-ignore: input language
    .replace(/(^|[.!?。？！]\s+|[。？！])([a-z])/g, (_, prefix, letter) => prefix + letter.toUpperCase()); // i18n-ignore: input language
  // A lone reference to a step, e.g. “检查第一步的输出”, isn't a list.
  if (!/^第[一1][步点][^的和与是]/.test(prose) || !/第[二2][步点][^的和与是]/.test(prose)) return prose; // i18n-ignore: input language
  return prose.replace(/([，。！？]?)(第[一二三四五六七八九十1-9][步点]|最后(?!一|的|几))[，。]?(?=[^的和与是。，！？\s]| [A-Za-z])/g, // i18n-ignore: input language
    (_, punctuation, step, index) => {
      if (!index) return step + "，"; // i18n-ignore: input language
      const end = punctuation === "？" || punctuation === "！" ? punctuation : "。"; // i18n-ignore: input language
      return end + "\n" + step + "，"; // i18n-ignore: input language
    });
}

// Sherpa's timestamps are per token, including English subwords. Only use
// them at word boundaries in the displayed text, never as character indices.
function tokenPauses({ text, tokens, timestamps }, offset) {
  const pauses = new Map(pendingPauses);
  if (!tokens?.length || tokens.length !== timestamps?.length || tokens.join("") !== text) return pauses;
  let position = offset - (text.length - text.trimStart().length);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (i) pauses.set(position + token.length - token.trimStart().length, timestamps[i] - timestamps[i - 1]);
    position += token.length;
  }
  return pauses;
}

function chineseQuestion(sentence) {
  return /(?:吗|呢|对吧|好不好|行不行|怎么样|怎么办|是不是|可以不|哪里|几点了?|什么(?:意思|东西)?)[啊呀]?$/.test(sentence) // i18n-ignore: input language
    || /(?:^|，)(?:请问|为啥|什么时间|哪[个里天]|谁|多少|几点)/.test(sentence) // i18n-ignore: input language
    || /(?:^|，)(?:[你我他]们?|大家|现在|这[个次]?)?(?:能不能|可不可以|有没有|要不要|是不是|什么时候|为什么|怎么)/.test(sentence); // i18n-ignore: input language
}

function sentenceEnd(sentence) {
  if (/[，。？！,.?!]$/.test(sentence)) return ""; // i18n-ignore: input language
  if (han.test(sentence)) return chineseQuestion(sentence) ? "？" : "。"; // i18n-ignore: input language
  if (/^do not\b/i.test(sentence)) return ".";
  const question = /^(?:(?:hello|hi|yes|no), )?(?:who|what|when|where|why|how|which|is|are|am|was|were|do|does|did|can|could|would|will|should|have you|has (?:he|she|it))\b/i;
  return question.test(sentence) ? "?" : ".";
}

function englishBreak(left, right, gap) {
  if (/\b(?:and|or|the|a|to|of|for|with|but|not|never|no|don't|please)$/i.test(left)) return "";
  if (/\bdo$/i.test(left) && /^not\b/i.test(right)) return "";
  if (left.length >= 10 && /^(?:please |do not |don't |never )/i.test(right)) {
    return /^(?:if|when|unless|before|after)\b/i.test(left) ? "," : ".";
  }
  if (left.length >= 8 && /^(?:then|and finally)\b/i.test(right)) return ",";
  if (gap >= 1.1) return ".";
  if (/^(?:hello|hi|yes|no)$/i.test(left) || (gap >= 0.75 && left.includes(" "))) return ",";
  if (left.length >= 10 && /^(?:but|however|so we|then we|and then)\b/i.test(right)) return ",";
  return "";
}

function chineseBreak(left, right, gap) {
  if (/(?:吗|呢|对吧)$/.test(left) && !/^[啊呀嘛]/.test(right)) return "."; // i18n-ignore: input language
  if (/^(?:你好|您好|大家好|好的)$/.test(left)) return ","; // i18n-ignore: input language
  if (/(?:不要|禁止|别|不用|不许|不必|不准|不|只|只需|仅|先|再|请|如果|除非|没有)$/.test(left)) return ""; // i18n-ignore: input language
  if (left.length >= 3 && /^(?:不要|禁止|请勿|否则|但别|最后[把将请再给]|只看|只查)/.test(right)) return ","; // i18n-ignore: input language
  if (/^(?:如果|只要|除非|要是)/.test(left) && /^(?:就|那么|才|否则)/.test(right)) return ","; // i18n-ignore: input language
  if (left.length < 3 || /[的和与把是从第给让帮]$/.test(left) || /^[的了着过至到吗呢吧啊呀]/.test(right)) return ""; // i18n-ignore: input language
  if (/[零一二三四五六七八九十百千万两\d]$/.test(left) && // i18n-ignore: input language
      /^[零一二三四五六七八九十百千万两点年月日号时分秒个次天周\d]/.test(right)) return ""; // i18n-ignore: input language
  const nextSubject = /^(?:[你我他它]们?|请|大家|[这那](?:个|时))/.test(right); // i18n-ignore: input language
  if (gap >= 1 || (gap >= 0.75 && left.length >= 12) || (/[了吧]$/.test(left) && nextSubject)) return "."; // i18n-ignore: input language
  const nextTime = /^(?:[今明后昨]天|[上下这]?(?:周|星期)|(?:双休|节假|工作|休息)日|早上|下午|晚上)/.test(right); // i18n-ignore: input language
  if (left.length >= 6 && nextTime && chineseQuestion(left)) return ".";
  // A smaller gap often marks a clause boundary in longer stretches of speech.
  if (gap >= 0.55 || (left.length >= 10 && gap >= 0.39)) return ",";
  if (/^(?:然后|但是|所以|不过|另外|而且|也就是|接下来(?!的)|比如说|否则|这样的话)/.test(right)) return ","; // i18n-ignore: input language
  if (left.length >= 6 && /^(?:[你他]们?(?:能|可以|先|再|帮|觉得|看|要|想)|我们|大家|请|如果|因为|可以吗|能不能)/.test(right)) return ","; // i18n-ignore: input language
  if (left.length >= 9 && /^(?:帮我|再(?:把|将|看|算|考虑)|接着|同时|这样|那就|就可以)/.test(right)) return ","; // i18n-ignore: input language
  if (nextSubject && /(?:时候|好|完|后|号|点|话|之前|结果)$/.test(left)) return ","; // i18n-ignore: input language
  return "";
}

function punctuate(text, pauses, final) {
  if (!text) return "";
  const words = segmenter ? segmenter.segment(text) : text.matchAll(/\p{Script=Han}|[a-z0-9']+/giu);
  let output = "";
  let start = 0;
  let sentence = "";
  for (const { index } of words) {
    if (index <= start || /\s/.test(text[index])) continue;
    const left = text.slice(start, index).trimEnd();
    const right = text.slice(index);
    if (/[，。？！,.?!]$/.test(left) || /^[，。？！,.?!]/.test(right)) continue; // i18n-ignore: input language
    const chooseBreak = han.test(left) || han.test(right[0]) ? chineseBreak : englishBreak;
    const mark = chooseBreak(left, right, pauses.get(index) || 0);
    if (!mark) continue;
    sentence = joinText(sentence, left);
    if (mark === ".") {
      output = joinText(output, sentence + sentenceEnd(sentence));
      sentence = "";
    } else {
      sentence += han.test(left) ? "，" : ","; // i18n-ignore: input language
    }
    start = index;
  }
  sentence = joinText(sentence, text.slice(start));
  if (final) sentence += sentenceEnd(sentence);
  return joinText(output, sentence);
}

self.onmessage = ({ data }) => {
  if (!stream) {
    stream = recognizer.createStream();
    // Give the first syllable the same left context as words after a pause.
    stream.acceptWaveform(data.rate, new Float32Array(data.rate * leadingSilence));
    audioSeconds = leadingSilence;
  }
  if (data.finish) {
    // Pad the last decoding window so the last syllable is included.
    stream.acceptWaveform(data.rate, new Float32Array(data.rate));
    stream.inputFinished();
  } else {
    audioSeconds += data.samples.length / data.rate;
    stream.acceptWaveform(data.rate, data.samples);
  }
  if (!data.finish && !recognizer.isReady(stream)) return;
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  const result = recognizer.getResult(stream);
  const endpoint = !data.finish && recognizer.isEndpoint(stream);
  const words = result.text.trim().replace(/\b[A-Z]+\b/g, word => word.toLowerCase());
  const raw = joinText(pending, words);
  const pauses = tokenPauses(result, raw.length - words.length);
  // The recognizer also resets every 20 seconds during continuous speech.
  // Carry the unfinished sentence across that reset until a genuine pause.
  const lastTokenAt = result.timestamps?.at(-1);
  const silence = lastTokenAt == null ? Infinity : audioSeconds - (result.start_time || 0) - lastTokenAt;
  const incomplete = /(?:不要|禁止|请勿|只需|除非|如果|请先|\bdo not|\bdon't|\bnever)$/i.test(raw); // i18n-ignore: input language
  const ended = data.finish || (endpoint && silence >= 1 && !incomplete);
  const transcript = joinText(committed, punctuate(raw, pauses, ended));
  const text = formatTranscript(transcript);
  if (text !== lastText || data.finish) postMessage({ text, done: !!data.finish });
  lastText = text;
  if (endpoint) {
    if (ended) committed = transcript;
    pending = ended ? "" : raw;
    pendingPauses = ended ? new Map() : pauses;
    recognizer.reset(stream);
  }
};

initialize().catch(() => postMessage({ error: true }));
