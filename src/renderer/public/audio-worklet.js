class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pending = [];
    this.pendingLength = 0;
    this.targetFrameCount = Math.max(1, Math.round(sampleRate / 10));
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || input[0].length === 0) {
      return true;
    }

    const frameCount = input[0].length;
    const channelCount = input.length;
    const mixed = new Float32Array(frameCount);

    for (let frame = 0; frame < frameCount; frame += 1) {
      let sum = 0;
      for (let channel = 0; channel < channelCount; channel += 1) {
        sum += input[channel][frame];
      }
      mixed[frame] = sum / channelCount;
    }

    this.pending.push(mixed);
    this.pendingLength += mixed.length;
    while (this.pendingLength >= this.targetFrameCount) {
      const frame = new Float32Array(this.targetFrameCount);
      let writeOffset = 0;

      while (writeOffset < this.targetFrameCount && this.pending.length > 0) {
        const chunk = this.pending[0];
        const copyCount = Math.min(chunk.length, this.targetFrameCount - writeOffset);
        frame.set(chunk.subarray(0, copyCount), writeOffset);
        writeOffset += copyCount;

        if (copyCount === chunk.length) {
          this.pending.shift();
        } else {
          this.pending[0] = chunk.subarray(copyCount);
        }
      }

      this.pendingLength -= this.targetFrameCount;
      this.port.postMessage(frame.buffer, [frame.buffer]);
    }

    return true;
  }
}

registerProcessor("pcm-capture-processor", PcmCaptureProcessor);
