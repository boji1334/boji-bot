// Globals supplied by the browser audio worklet and the classic recognition worker.
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  abstract process(inputs: Float32Array[][]): boolean;
}
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;
declare function importScripts(...urls: string[]): void;
interface Window {
  Module: {
    wasmBinary: ArrayBuffer;
    getPreloadedPackage(): ArrayBuffer;
    onAbort(): void;
    onRuntimeInitialized(): void;
    FS_unlink?(file: string): void;
  };
}
declare function createOnlineRecognizer(module: unknown, config: object): {
  handle: number;
  createStream(): unknown;
  decode(stream: unknown): void;
  getResult(stream: unknown): { text: string };
  isEndpoint(stream: unknown): boolean;
  isReady(stream: unknown): boolean;
  reset(stream: unknown): void;
};

declare class OfflineStream {
  acceptWaveform(rate: number, samples: Float32Array): void;
  free(): void;
}
declare class OfflineRecognizer {
  constructor(config: object, module: unknown);
  handle: number;
  createStream(): OfflineStream;
  decode(stream: OfflineStream): void;
  getResult(stream: OfflineStream): { text: string };
}
declare function createVad(module: unknown, config: object): {
  handle: number;
  isDetected(): boolean;
  acceptWaveform(samples: Float32Array): void;
  isEmpty(): boolean;
  front(): { samples: Float32Array };
  pop(): void;
  flush(): void;
  reset(): void;
};
