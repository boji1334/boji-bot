import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
// @ts-expect-error Browser-native composer helper.
import { createVoiceDraft } from "../ui/lib/voice-draft.js";
// @ts-expect-error Browser-native worker helper.
import { createDictation } from "../ui/voice/v2/dictation.js";

const worker = readFileSync("ui/voice/v1/recognizer.js", "utf8");

type Result = { text: string; timestamps?: number[]; tokens?: string[]; start_time?: number };

// Drive the same worker message handler as the microphone, replacing only WASM startup.
function dictation() {
  let current: Result;
  let endpoint = false;
  let ready = false;
  let preview = "";
  const scope = {
    self: { onmessage: (_: unknown) => {} },
    postMessage: ({ text }: Result) => { preview = text; },
    model: {
      createStream: () => ({ acceptWaveform() {}, inputFinished() {} }),
      isReady: () => ready,
      decode() { ready = false; },
      getResult: () => current,
      isEndpoint: () => endpoint,
      reset() {},
    },
  };
  runInNewContext(worker.replace(/^initialize\(\)\.catch.*$/m, "recognizer = model;"), scope);
  return (result: Result, { reset = false, finish = false, seconds = 0.5 } = {}) => {
    current = result;
    ready = true;
    endpoint = reset;
    scope.self.onmessage({ data: { rate: 16000, samples: new Float32Array(16000 * seconds), finish } });
    return preview;
  };
}

describe("editing during dictation", () => {
  it("keeps mentions and corrections as the recognizer revises and finalizes", () => {
    const draft = createVoiceDraft("@所有人 ");
    draft.recognize("检查日记然后");
    draft.edit("@所有人 检查日志然后", 9);
    expect(draft.recognize("检查日记，然后总结")).toBe("@所有人 检查日志，然后总结");
    draft.edit("@所有人 检查日志，\n然后总结", 11);
    expect(draft.recognize("检查日记，然后总结。")).toBe("@所有人 检查日志，\n然后总结。");
    expect(draft.recognize("检查日记，然后总结。")).toBe("@所有人 检查日志，\n然后总结。");
  });

  it("replaces the live tail without reverting an edit to the prior draft", () => {
    const draft = createVoiceDraft("草稿");
    draft.recognize("先看报告");
    draft.edit("修改版 先看报告", 3);
    expect(draft.recognize("先看日志。")).toBe("修改版 先看日志。");
    expect(draft.checkpoint).toBe("修改版");
  });

  it("keeps manual edits after clearing the transcript, even on cancel", () => {
    const draft = createVoiceDraft("");
    draft.recognize("旧指令");
    draft.edit("", 0);
    expect(draft.recognize("旧指令。")).toBe("");
    expect(draft.hasMessage).toBe(false);
    expect(draft.recognize("旧指令。新内容")).toBe("新内容");
    draft.edit("替换内容！", 5);
    expect(draft.recognize("旧指令。新内容。继续。")).toBe("替换内容！继续。");
    expect(draft.checkpoint).toBe("替换内容！");
  });

  it("preserves deleted words across revisions and keeps later speech", () => {
    const draft = createVoiceDraft("");
    draft.recognize("请帮我检查结果");
    draft.edit("请检查结果", 1);
    expect(draft.recognize("请帮忙给我检查结果并汇报")).toBe("请检查结果并汇报");
  });

  it("keeps an edited ending through a temporary retraction", () => {
    const draft = createVoiceDraft("");
    draft.recognize("先核对模型");
    draft.edit("先核对数据", 5);
    expect(draft.recognize("先核对")).toBe("先核对数据");
    expect(draft.recognize("先核对模型，然后提交。")).toBe("先核对数据，然后提交。");
  });

  it("protects a pasted replacement despite earlier punctuation and spacing changes", () => {
    const draft = createVoiceDraft("");
    draft.recognize("第一步核对日期");
    draft.edit("第一步核对版本", 7);
    expect(draft.recognize("第一步，核对日期。\n第二步，打包。")).toBe("第一步核对版本。\n第二步，打包。");
  });

  it("never sends an untouched mention when there is silence or dictated text was erased", () => {
    const draft = createVoiceDraft("@所有人 ");
    expect(draft.recognize("")).toBe("@所有人 ");
    expect(draft.hasMessage).toBe(false);
    draft.recognize("再检查");
    draft.edit("@所有人 ", 5);
    expect(draft.recognize("再检查。")).toBe("@所有人 ");
    expect(draft.hasMessage).toBe(false);
    expect(draft.recognize("再检查。新任务")).toBe("@所有人 新任务");
    expect(draft.hasMessage).toBe(true);
  });

  it("lets typing start before the first recognition and keeps a corrected English word", () => {
    const draft = createVoiceDraft("");
    draft.edit("Task:", 5);
    expect(draft.recognize("Check the log")).toBe("Task: Check the log");
    draft.edit("Task: Check the report", 22);
    expect(draft.recognize("Check the log and reply.")).toBe("Task: Check the report and reply.");
  });
});

describe("local voice input", () => {
  it("adds live clause breaks, revises partials and finalizes only once", () => {
    const update = dictation();
    expect(update({ text: "先检查结果然后" })).toBe("先检查结果，然后");
    expect(update({ text: "先检查结果再说" })).toBe("先检查结果再说");
    expect(update({ text: "先检查结果再说" }, { reset: true })).toBe("先检查结果再说。");
    expect(update({ text: "" }, { reset: true })).toBe("先检查结果再说。");
    expect(update({ text: "可以吗" }, { finish: true })).toBe("先检查结果再说。可以吗？");
  });

  it("uses a short pause without splitting a spoken date", () => {
    const text = "检查报告时间是十九号";
    const timestamps = [0, 0.2, 0.3, 0.4, 1.1, 1.2, 1.4, 1.6, 1.8, 2.6];
    expect(dictation()({ text, tokens: [...text], timestamps }, { finish: true })).toBe("检查报告，时间是十九号。");
  });

  it("keeps an unfinished phrase across a timed reset while preserving its earlier pauses", () => {
    const update = dictation();
    const text = "检查报告确认";
    expect(update({ text, tokens: [...text], timestamps: [18, 18.2, 18.4, 18.6, 19.3, 19.5] },
      { seconds: 19.6, reset: true })).toBe("检查报告，确认");
    expect(update({ text: "内容", start_time: 20 }, { finish: true })).toBe("检查报告，确认内容。");
  });

  it("punctuates English without splitting a delayed subword", () => {
    const update = dictation();
    const tokens = [" HEL", "LO", " CAN", " YOU", " CHECK"];
    expect(update({ text: tokens.join(""), tokens, timestamps: [0.1, 1.3, 1.5, 1.6, 1.8] })).toBe("Hello, can you check");
    expect(update({ text: " HELLO CAN YOU CHECK" }, { finish: true })).toBe("Hello, can you check?");
  });

  it("handles continuous speech without relying on a recognition reset", () => {
    const text = "今天天气很好我们下午一起出去走走吧你觉得怎么样";
    expect(dictation()({ text }, { finish: true })).toBe("今天天气很好，我们下午一起出去走走吧。你觉得怎么样？");
  });

  it("leaves silence and existing terminal punctuation alone", () => {
    expect(dictation()({ text: "" }, { finish: true })).toBe("");
    expect(dictation()({ text: "收到！" }, { finish: true })).toBe("收到！");
  });

  it("formats explicit steps across pauses and leaves references to a step alone", () => {
    const update = dictation();
    update({ text: "第一步" }, { reset: true });
    update({ text: "先检查训练日志" }, { reset: true });
    expect(update({ text: "第二步对比实验结果最后把报告发给我" }, { finish: true }))
      .toBe("第一步，先检查训练日志。\n第二步，对比实验结果。\n最后，把报告发给我。");
    expect(dictation()({ text: "对比第一步和第二步的结果" }, { finish: true }))
      .toBe("对比第一步和第二步的结果。");
  });

  it("carries negative instructions over a long silence", () => {
    const update = dictation();
    expect(update({ text: "只看日志不要" }, { reset: true })).toBe("只看日志，不要");
    expect(update({ text: "重启服务器" }, { finish: true })).toBe("只看日志，不要重启服务器。");
  });

  it.each([
    ["嗯请用 PYTHON 检查 G P U 和 API 不要重启", "请用 Python 检查 GPU 和 API，不要重启。"],
    ["请保留2026年12月19号的报告提高了1.25%不要修改", "请保留2026年12月19号的报告提高了1.25%，不要修改。"],
    ["用gpt-6.3检查train.py然后执行git status", "用 GPT-6.3 检查 train.py，然后执行 git status。"],
    ["如果实验还在运行就继续等否则先分析结果", "如果实验还在运行，就继续等，否则先分析结果。"],
    [" PLEASE CHECK THE GPU AND THE API DO NOT RESTART THE SERVER", "Please check the GPU and the API. Do not restart the server."],
    [" IF THE TEST FAILS DO NOT RESTART THE SERVER", "If the test fails, do not restart the server."],
  ])("formats spoken prompt %s", (text, expected) => {
    expect(dictation()({ text }, { finish: true })).toBe(expected);
  });
});

describe("SenseVoice dictation", () => {
  function voiceActivity() {
    let frames: Float32Array[] = [];
    const segments: Float32Array[] = [];
    let resets = 0;
    function flush() {
      if (!frames.length) return;
      const segment = new Float32Array(frames.length * 512);
      frames.forEach((frame, index) => segment.set(frame, index * 512));
      segments.push(segment);
      frames = [];
    }
    return {
      acceptWaveform(frame: Float32Array) {
        if (frame.some(sample => sample !== 0)) frames.push(frame.slice());
        else flush();
      },
      isDetected: () => frames.length > 0,
      isEmpty: () => segments.length === 0,
      front: () => ({ samples: segments[0]! }),
      pop: () => segments.shift(),
      flush,
      reset() { frames = []; segments.length = 0; resets++; },
      get resets() { return resets; },
    };
  }

  it("revises the preview, then preserves the model's punctuation through the final segment", () => {
    const vad = voiceActivity();
    const updates: { text: string; done: boolean }[] = [];
    const texts = ["请检查。", "请检查，确认结果。", "可以吗？"];
    const input = createDictation(vad, () => texts.shift(), (update: typeof updates[number]) => updates.push(update), 16000);
    input.write(new Float32Array(16000).fill(0.25));
    input.write(new Float32Array(1024));
    input.write(new Float32Array(2631).fill(0.25));
    input.finish();
    expect(updates).toEqual([
      { text: "请检查", done: false },
      { text: "请检查，确认结果。", done: false },
      { text: "请检查，确认结果。可以吗？", done: true },
    ]);
    expect(vad.resets).toBe(1);
  });

  it("resamples 44.1 kHz packets without discarding the last fractional sample or word", () => {
    const vad = voiceActivity();
    const lengths: number[] = [];
    const updates: { text: string; done: boolean }[] = [];
    const input = createDictation(vad, (samples: Float32Array) => {
      lengths.push(samples.length);
      expect(samples[0]).toBeCloseTo(0.25);
      expect(samples.some(sample => sample < -0.12)).toBe(true);
      return "Hello!";
    }, (update: typeof updates[number]) => updates.push(update), 44100);
    for (let index = 0; index < 4; index++) input.write(new Float32Array(2048).fill(0.25));
    input.write(Float32Array.of(-0.5, -0.5, -0.5, -0.5, -0.5));
    input.finish();
    expect(lengths).toEqual([3072]);
    expect(updates).toEqual([{ text: "Hello!", done: true }]);
  });
});
