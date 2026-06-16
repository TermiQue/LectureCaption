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
