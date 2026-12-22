/* global AudioWorkletProcessor, registerProcessor */
// Hands microphone samples to the page in 100 ms blocks.
class PcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(1600);
    this.filled = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    let from = 0;
    while (from < input.length) {
      const n = Math.min(input.length - from, this.block.length - this.filled);
      this.block.set(input.subarray(from, from + n), this.filled);
      this.filled += n;
      from += n;
      if (this.filled === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(1600);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm', PcmProcessor);
