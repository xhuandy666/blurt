// Integrate source samples over each output interval. Preserve fractional phase across render quanta.
class Capture24k extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 24000;
    this.remaining = this.ratio;
    this.sum = 0;
    this.frame = new Int16Array(480);
    this.index = 0;
  }
  process(inputs) {
    const mono = inputs[0]?.[0];
    if (!mono) return true;
    for (const sample of mono) {
      let width = 1;
      while (width > 1e-8) {
        const used = Math.min(width, this.remaining);
        this.sum += sample * used;
        this.remaining -= used;
        width -= used;
        if (this.remaining < 1e-8) {
          const value = Math.max(-1, Math.min(1, this.sum / this.ratio));
          this.frame[this.index++] = Math.round(value * (value < 0 ? 32768 : 32767));
          this.sum = 0;
          this.remaining = this.ratio;
          if (this.index === this.frame.length) {
            this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
            this.frame = new Int16Array(480);
            this.index = 0;
          }
        }
      }
    }
    return true;
  }
}
registerProcessor('capture-24k', Capture24k);
