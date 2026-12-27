// Batch render quanta into short chunks. Flush the tail before ending the stream.
class Microphone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(2048);
    this.offset = 0;
    this.port.onmessage = () => {
      this.flush();
      this.done = true;
      this.port.postMessage({ finish: true, rate: sampleRate });
    };
  }

  flush() {
    if (!this.offset) return;
    const samples = this.buffer.slice(0, this.offset);
    this.port.postMessage({ samples, rate: sampleRate }, [samples.buffer]);
    this.offset = 0;
  }

  process(inputs) {
    if (this.done) return false;
    const channel = inputs[0]?.[0];
    if (channel) {
      if (this.offset + channel.length > this.buffer.length) this.flush();
      this.buffer.set(channel, this.offset);
      this.offset += channel.length;
    }
    return true;
  }
}

registerProcessor("boji-microphone", Microphone);
