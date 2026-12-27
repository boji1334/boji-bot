import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { autoGrow, html, Icon, Spinner } from "./ui.js";
import { t } from "../lib/i18n.js";
import { failed } from "../lib/store.js";
import { createVoiceDraft } from "../lib/voice-draft.js";

const microphoneUrl = "/amb/static/voice/v1/microphone.js";
const recognizerUrl = "/amb/static/voice/v2/recognizer.js";
const label = key => t(`custom.voice.${key}`);

function releaseMic(current) {
  current.stream?.getTracks().forEach(track => track.stop());
  current.node?.disconnect();
  if (current.context?.state !== "closed") current.context?.close().catch(() => {});
}

function RecordingStatus({ phase, percent, cancel }) {
  const [seconds, setSeconds] = useState(0);
  useLayoutEffect(() => {
    if (phase !== "recording") return;
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  const clock = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  return html`<div class="voice-status" data-defer-update>
    ${phase === "recording" ? html`<strong>${clock}</strong>` : html`<${Spinner} />`}
    <span role="status">${label(phase)}${phase === "loading" ? ` ${percent}%` : ""}</span>
    <button type="button" onClick=${cancel}>${t("common.cancel")}</button>
  </div>`;
}


export function useVoiceInput({ composer, input, disabled, scope, onStart, onSend, canSteer, sendBlocked = false }) {
  const session = useRef(null);
  const warmWorker = useRef(null);
  const submit = useRef(null);
  const [phase, setPhase] = useState("");
  const selection = useRef(null);
  const [percent, setPercent] = useState(0);

  // A bot may start or finish a turn while the recognizer drains its last samples.
  useLayoutEffect(() => {
    submit.current = disabled || sendBlocked ? null : onSend;
  });

  function releaseWorker() {
    const idle = warmWorker.current;
    warmWorker.current = null;
    if (!idle) return;
    clearTimeout(idle.timer);
    idle.worker.terminate();
  }

  function close(current, keepWorker = false) {
    session.current = null;
    clearTimeout(current.timeout);
    const worker = current.worker;
    if (keepWorker && worker) {
      worker.onmessage = null;
      worker.onerror = releaseWorker;
      warmWorker.current = { worker, timer: setTimeout(releaseWorker, 60000) };
    } else worker?.terminate();
    releaseMic(current);
    setPhase("");
  }

  function cancel() {
    const current = session.current;
    if (!current) return;
    close(current);
    const text = composer.snapshot().text;
    current.draft.edit(text, input.current?.selectionStart);
    if (text !== current.draft.checkpoint) composer.setText(current.draft.checkpoint);
  }

  useLayoutEffect(() => {
    const leave = () => {
      cancel();
      releaseWorker();
    };
    const escape = event => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing &&
          event.keyCode !== 229 && !session.current?.composing) cancel();
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("pagehide", leave);
    window.addEventListener("hashchange", leave);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("hashchange", leave);
      leave();
    };
  }, [scope]);

  useLayoutEffect(() => {
    if (!phase) autoGrow(input.current);
  }, [phase]);

  useLayoutEffect(() => {
    const el = input.current;
    const saved = selection.current;
    selection.current = null;
    if (!el || !saved || el.value !== saved.text) return;
    autoGrow(el);
    if (saved.follow) el.scrollTop = el.scrollHeight;
    else {
      el.setSelectionRange(saved.start, saved.end, saved.direction);
      el.scrollTop = saved.scroll;
    }
  });

  function transcribe(current, data) {
    if (session.current !== current || current.hash !== location.hash) return;
    if (current.composing) {
      // Partials are cumulative. Applying just the latest after composition
      // keeps the IME candidate and its selection intact.
      current.pending = data;
      return;
    }
    const el = input.current;
    const before = composer.snapshot().text;
    const edited = current.draft.edit(before, el?.selectionStart);
    const text = current.draft.recognize(data.text);
    if (text !== before) {
      if (el) selection.current = {
        text, follow: !edited && el.selectionStart === el.value.length,
        start: el.selectionStart, end: el.selectionEnd,
        direction: el.selectionDirection, scroll: el.scrollTop,
      };
      composer.setText(text);
    }
    if (data.done) end(current);
  }

  function end(current, error) {
    if (session.current !== current) return;
    close(current, !error);
    if (current.hash !== location.hash) return;
    if (error || !current.draft.hasMessage) return failed(label(error || "empty"));
    // The composer already holds the merged text, including the last partial.
    if (current.delivery) submit.current?.(current.delivery);
    input.current?.focus({ preventScroll: true });
  }

  function stop(current, delivery) {
    if (!current?.node || current.stopping) return;
    current.stopping = true;
    current.delivery = delivery;
    setPhase("transcribing");
    clearTimeout(current.timeout);
    current.timeout = setTimeout(() => end(current, "error"), 10000);
    current.node.port.postMessage("finish");
    current.stream.getTracks().forEach(track => track.stop());
  }

  async function listen(current) {
    clearTimeout(current.timeout);
    setPhase("requesting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      current.stream = stream;
      if (session.current !== current) return releaseMic(current);
      const { context, worker } = current;
      await context.audioWorklet.addModule(microphoneUrl);
      await context.resume();
      if (session.current !== current) return;
      const node = current.node = new AudioWorkletNode(context, "boji-microphone");
      node.port.onmessage = ({ data }) => {
        if (session.current !== current) return;
        worker.postMessage(data, data.samples ? [data.samples.buffer] : []);
        if (data.finish) releaseMic(current);
      };
      node.onprocessorerror = () => end(current, "device");
      for (const track of stream.getAudioTracks()) track.onended = () => end(current, "device");
      context.createMediaStreamSource(stream).connect(node).connect(context.destination);
      setPhase("recording");
      input.current?.focus({ preventScroll: true });
      current.timeout = setTimeout(() => stop(current), 120000);
    } catch (error) {
      end(current, error.name === "NotAllowedError" ? "permission" : "device");
    }
  }

  function start() {
    if (disabled || session.current) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode ||
        !window.DecompressionStream || !window.Worker || !window.WebAssembly) {
      return failed(label("unsupported"));
    }
    onStart();
    const current = {
      hash: location.hash,
      draft: createVoiceDraft(composer.snapshot().text),
      context: null,
      worker: null,
      timeout: undefined,
    };
    session.current = current;
    setPhase("loading");
    setPercent(0);
    try {
      current.context = new AudioContext();
      current.context.resume().catch(() => end(current, "device"));
      const idle = warmWorker.current;
      warmWorker.current = null;
      clearTimeout(idle?.timer);
      const worker = current.worker = idle?.worker || new Worker(recognizerUrl);
      const watchDownload = () => {
        clearTimeout(current.timeout);
        current.timeout = setTimeout(() => end(current, "error"), 120000);
      };
      worker.onerror = () => end(current, "error");
      worker.onmessage = ({ data }) => {
        if (session.current !== current) return;
        if (data.error) return end(current, "error");
        if (data.ready) return listen(current);
        if (data.percent !== undefined) {
          watchDownload();
          return setPercent(data.percent);
        }
        transcribe(current, data);
      };
      if (idle) void listen(current);
      else watchDownload();
    } catch {
      end(current, "error");
    }
  }

  const recording = phase === "recording";
  const title = label(recording ? "stop" : phase || "start");
  const canSend = recording && !disabled && !sendBlocked;
  return {
    active: !!phase,
    busy: () => !!session.current,
    onCompositionStart() {
      if (session.current) session.current.composing = true;
    },
    onCompositionEnd(event) {
      const current = session.current;
      if (!current) return;
      current.composing = false;
      if (event.target.value !== composer.snapshot().text) composer.setText(event.target.value);
      const pending = current.pending;
      current.pending = null;
      if (pending) transcribe(current, pending);
    },
    onKeyDown(event) {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing ||
          event.keyCode === 229 || session.current?.composing) return;
      event.preventDefault();
      if (!canSend || event.altKey || event.repeat) return;
      const steer = canSteer && (event.ctrlKey || event.metaKey);
      stop(session.current, steer ? "steer" : "queue");
    },
    sendButton: phase && html`<button type="button" class="send voice-send" disabled=${!canSend}
      aria-label=${t("chat.composer.send")} title=${t("chat.composer.sendTitle", { key: "Enter" })}
      onMouseDown=${event => { if (!session.current?.composing) event.preventDefault(); }} onClick=${() => stop(session.current, "queue")}>
      <${Icon} name="up" size="md" strong />
    </button>`,
    status: phase && html`<${RecordingStatus} phase=${phase} percent=${percent} cancel=${cancel} />`,
    button: html`<button type="button" class="icon-btn voice-input" title=${title} aria-label=${title}
      aria-pressed=${recording} disabled=${phase ? !recording : disabled}
      onClick=${() => recording ? stop(session.current) : start()}>
      <${Icon} name="mic" size="lg" />
    </button>`,
  };
}
