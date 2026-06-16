import { concatFloat32, copyFloat32, floatToInt16, StatefulLinearResampler } from "../../shared/audio";
import type { CaptionConfiguration } from "../../shared/types";

export interface MicrophoneSessionHandlers {
  onFrame: (pcmBytes: ArrayBuffer) => void;
  onLevel: (level: number) => void;
  onError: (error: Error) => void;
}

export class MicrophoneSession {
  private readonly configuration: CaptionConfiguration;
  private readonly audioInputDeviceId: string;
  private readonly handlers: MicrophoneSessionHandlers;
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentGain: GainNode | null = null;
  private pendingSamples: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private readonly resampler = new StatefulLinearResampler();
  private paused = false;

  constructor(configuration: CaptionConfiguration, audioInputDeviceId: string, handlers: MicrophoneSessionHandlers) {
    this.configuration = configuration;
    this.audioInputDeviceId = audioInputDeviceId;
    this.handlers = handlers;
  }

  async start(): Promise<void> {
    this.pendingSamples = new Float32Array(0);
    this.resampler.reset();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: this.buildAudioConstraints() });

      this.audioContext = new AudioContext();
      const workletURL = new URL("./audio-worklet.js", window.location.href);
      await this.audioContext.audioWorklet.addModule(workletURL.href);

      this.sourceNode = this.audioContext.createMediaStreamSource(this.stream);
      this.workletNode = new AudioWorkletNode(this.audioContext, "pcm-capture-processor");
      this.silentGain = this.audioContext.createGain();
      this.silentGain.gain.value = 0;
    } catch (error) {
      await this.stop();
      throw error;
    }

    this.workletNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      if (!this.audioContext) {
        return;
      }

      try {
        this.appendSamples(new Float32Array(event.data), this.audioContext.sampleRate);
      } catch (error) {
        this.handlers.onError(error instanceof Error ? error : new Error(String(error)));
      }
    };

    this.sourceNode.connect(this.workletNode);
    this.workletNode.connect(this.silentGain);
    this.silentGain.connect(this.audioContext.destination);
  }

  setPaused(paused: boolean): void {
    if (paused && !this.paused) {
      this.pendingSamples = new Float32Array(0);
      this.resampler.reset();
    }

    this.paused = paused;
  }

  async stop(): Promise<void> {
    this.workletNode?.disconnect();
    this.sourceNode?.disconnect();
    this.silentGain?.disconnect();
    this.stream?.getTracks().forEach((track) => track.stop());

    if (this.audioContext && this.audioContext.state !== "closed") {
      await this.audioContext.close();
    }

    this.stream = null;
    this.audioContext = null;
    this.sourceNode = null;
    this.workletNode = null;
    this.silentGain = null;
    this.pendingSamples = new Float32Array(0);
    this.resampler.reset();
  }

  private appendSamples(samples: Float32Array, inputSampleRate: number): void {
    const outputSampleRate = this.configuration.targetSampleRate;
    const sourceSamples = this.paused ? new Float32Array(samples.length) : samples;
    const resampled = this.resampler.process(sourceSamples, inputSampleRate, outputSampleRate);
    this.pendingSamples = concatFloat32(this.pendingSamples, resampled);

    const frameSampleCount = Math.max(1, Math.floor(outputSampleRate / 10));
    while (this.pendingSamples.length >= frameSampleCount) {
      const frame = copyFloat32(this.pendingSamples.subarray(0, frameSampleCount));
      this.pendingSamples = copyFloat32(this.pendingSamples.subarray(frameSampleCount));
      this.handlers.onLevel(this.paused ? 0 : normalizeLevel(frame));
      const pcm = floatToInt16(frame);
      const frameBuffer = new ArrayBuffer(pcm.byteLength);
      new Uint8Array(frameBuffer).set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      this.handlers.onFrame(frameBuffer);
    }
  }

  private buildAudioConstraints(): MediaTrackConstraints {
    const constraints: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    };

    if (this.audioInputDeviceId) {
      constraints.deviceId = { exact: this.audioInputDeviceId };
    }

    return constraints;
  }
}

function normalizeLevel(samples: Float32Array): number {
  if (samples.length === 0) {
    return 0;
  }

  let sumOfSquares = 0;
  for (const sample of samples) {
    sumOfSquares += sample * sample;
  }

  const rms = Math.sqrt(sumOfSquares / samples.length);
  const db = 20 * Math.log10(Math.max(rms, 0.000_01));
  return clamp((db + 60) / 60, 0, 1);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
