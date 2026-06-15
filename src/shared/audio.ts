import type { AudioChunk, CaptionConfiguration } from "./types";

export function rms(samples: Float32Array | number[]): number {
  if (samples.length === 0) {
    return 0;
  }

  let sumOfSquares = 0;
  for (const sample of samples) {
    sumOfSquares += sample * sample;
  }

  return Math.sqrt(sumOfSquares / samples.length);
}

export function containsSpeech(samples: Float32Array | number[], threshold: number): boolean {
  return rms(samples) >= threshold;
}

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

export class AudioChunkPipeline {
  private configuration: CaptionConfiguration;
  private bufferedSamples: number[] = [];
  private baseSampleIndex = 0;
  private nextChunkStartSample = 0;
  private nextChunkIndex = 1;

  constructor(configuration: CaptionConfiguration) {
    this.configuration = configuration;
  }

  update(configuration: CaptionConfiguration): void {
    this.configuration = configuration;
  }

  reset(): void {
    this.bufferedSamples = [];
    this.baseSampleIndex = 0;
    this.nextChunkStartSample = 0;
    this.nextChunkIndex = 1;
  }

  append(samples: Float32Array, inputSampleRate: number): AudioChunk[] {
    if (samples.length === 0) {
      return [];
    }

    const normalized = resampleLinear(samples, inputSampleRate, this.configuration.targetSampleRate);
    for (const sample of normalized) {
      this.bufferedSamples.push(sample);
    }

    const chunkSampleCount = Math.max(
      1,
      Math.floor(this.configuration.chunkDuration * this.configuration.targetSampleRate)
    );
    const overlapSampleCount = Math.max(
      0,
      Math.floor(this.configuration.overlapDuration * this.configuration.targetSampleRate)
    );
    const stepSampleCount = Math.max(1, chunkSampleCount - overlapSampleCount);

    const chunks: AudioChunk[] = [];

    while (this.baseSampleIndex + this.bufferedSamples.length - this.nextChunkStartSample >= chunkSampleCount) {
      const localStart = this.nextChunkStartSample - this.baseSampleIndex;
      const localEnd = localStart + chunkSampleCount;
      const chunkSamples = new Float32Array(this.bufferedSamples.slice(localStart, localEnd));
      const startTime = this.nextChunkStartSample / this.configuration.targetSampleRate;
      const endTime = (this.nextChunkStartSample + chunkSampleCount) / this.configuration.targetSampleRate;

      chunks.push({
        metadata: {
          index: this.nextChunkIndex,
          startTime,
          endTime,
          sampleRate: this.configuration.targetSampleRate,
          overlapDuration: this.configuration.overlapDuration
        },
        samples: chunkSamples,
        hasSpeech: containsSpeech(chunkSamples, this.configuration.vadThreshold)
      });

      this.nextChunkStartSample += stepSampleCount;
      this.nextChunkIndex += 1;
    }

    this.trimConsumedSamples();
    return chunks;
  }

  private trimConsumedSamples(): void {
    const samplesToRemove = this.nextChunkStartSample - this.baseSampleIndex;
    if (samplesToRemove <= 0 || samplesToRemove > this.bufferedSamples.length) {
      return;
    }

    this.bufferedSamples.splice(0, samplesToRemove);
    this.baseSampleIndex = this.nextChunkStartSample;
  }
}

export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const bytesPerSample = 2;
  const channelCount = 1;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channelCount * bytesPerSample, true);
  view.setUint16(32, channelCount * bytesPerSample, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (const sample of samples) {
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += bytesPerSample;
  }

  return buffer;
}

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}
