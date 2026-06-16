export function resampleLinear(
  samples: Float32Array,
  inputSampleRate: number,
  outputSampleRate: number
): Float32Array {
  if (samples.length === 0 || inputSampleRate <= 0 || outputSampleRate <= 0) {
    return samples;
  }

  if (Math.abs(inputSampleRate - outputSampleRate) < Number.EPSILON) {
    return samples;
  }

  const outputCount = Math.max(1, Math.floor((samples.length * outputSampleRate) / inputSampleRate));
  const ratio = inputSampleRate / outputSampleRate;
  const output = new Float32Array(outputCount);

  for (let index = 0; index < outputCount; index += 1) {
    const position = index * ratio;
    const lowerIndex = Math.min(Math.floor(position), samples.length - 1);
    const upperIndex = Math.min(lowerIndex + 1, samples.length - 1);
    const fraction = position - lowerIndex;
    output[index] = samples[lowerIndex] + (samples[upperIndex] - samples[lowerIndex]) * fraction;
  }

  return output;
}

export function floatToInt16(samples: Float32Array): Int16Array {
  const output = new Int16Array(samples.length);

  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index]));
    output[index] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }

  return output;
}

export function createSilentPcmFrame(sampleRate: number, durationMs: number): ArrayBuffer {
  const sampleCount = Math.max(1, Math.round((sampleRate * durationMs) / 1000));
  return new Int16Array(sampleCount).buffer;
}

export class StatefulLinearResampler {
  private buffer: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private readPosition = 0;
  private inputSampleRate = 0;
  private outputSampleRate = 0;

  process(samples: Float32Array<ArrayBufferLike>, inputSampleRate: number, outputSampleRate: number): Float32Array<ArrayBufferLike> {
    if (samples.length === 0 || inputSampleRate <= 0 || outputSampleRate <= 0) {
      return new Float32Array(0);
    }

    if (inputSampleRate === outputSampleRate) {
      this.reset();
      return samples;
    }

    if (inputSampleRate !== this.inputSampleRate || outputSampleRate !== this.outputSampleRate) {
      this.reset();
      this.inputSampleRate = inputSampleRate;
      this.outputSampleRate = outputSampleRate;
    }

    this.buffer = concatFloat32(this.buffer, samples);
    const ratio = inputSampleRate / outputSampleRate;
    const output: number[] = [];

    while (this.readPosition <= this.buffer.length - 1) {
      const lowerIndex = Math.floor(this.readPosition);
      const upperIndex = Math.min(lowerIndex + 1, this.buffer.length - 1);
      const fraction = this.readPosition - lowerIndex;
      output.push(this.buffer[lowerIndex] + (this.buffer[upperIndex] - this.buffer[lowerIndex]) * fraction);
      this.readPosition += ratio;
    }

    const droppedSamples = Math.max(0, Math.min(Math.floor(this.readPosition), this.buffer.length - 1));
    if (droppedSamples > 0) {
      this.buffer = copyFloat32(this.buffer.subarray(droppedSamples));
      this.readPosition -= droppedSamples;
    }

    return Float32Array.from(output);
  }

  reset(): void {
    this.buffer = new Float32Array(0);
    this.readPosition = 0;
  }
}

export function concatFloat32(
  left: Float32Array<ArrayBufferLike>,
  right: Float32Array<ArrayBufferLike>
): Float32Array<ArrayBufferLike> {
  if (left.length === 0) {
    return copyFloat32(right);
  }

  const output = new Float32Array(left.length + right.length);
  output.set(left, 0);
  output.set(right, left.length);
  return output;
}

export function copyFloat32(source: Float32Array<ArrayBufferLike>): Float32Array<ArrayBufferLike> {
  const output = new Float32Array(source.length);
  output.set(source);
  return output;
}
