// The AudioContext resamples the microphone to 16 kHz. Output stays silent.
class MonoPcm extends AudioWorkletProcessor {
  buffer = new Int16Array(2048);
  count = 0;
  done = false;

  constructor() {
    super();
    this.port.onmessage = () => {
      this.done = true;
      this.flush();
      this.port.postMessage(null);
    };
  }

  flush() {
    if (this.count) {
      const pcm = this.buffer.slice(0, this.count);
      this.port.postMessage(pcm.buffer, [pcm.buffer]);
      this.count = 0;
    }
  }

  process(inputs) {
    if (this.done) return false;
    for (const sample of inputs[0][0] ?? []) {
      this.buffer[this.count++] = Math.round(Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 32768 : 32767));
      if (this.count === this.buffer.length) this.flush();
    }
    return true;
  }
}
registerProcessor('mono-pcm', MonoPcm);
