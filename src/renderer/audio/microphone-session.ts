import { AudioChunkPipeline, encodeWav } from "../../shared/audio";
import type { AudioChunk, CaptionConfiguration } from "../../shared/types";

export interface MicrophoneSessionHandlers {
  onChunk: (chunk: AudioChunk, wavBytes: ArrayBuffer) => void | Promise<void>;
  onError: (error: Error) => void;
}

export class MicrophoneSession {
  private readonly configuration: CaptionConfiguration;
  private readonly handlers: MicrophoneSessionHandlers;
  private readonly pipeline: AudioChunkPipeline;
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentGain: GainNode | null = null;
  private paused = false;

  constructor(configuration: CaptionConfiguration, handlers: MicrophoneSessionHandlers) {
    this.configuration = configuration;
    this.handlers = handlers;
    this.pipeline = new AudioChunkPipeline(configuration);
  }

  async start(): Promise<void> {
    this.pipeline.reset();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        }
      });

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
      if (this.paused || !this.audioContext) {
        return;
      }

      const samples = new Float32Array(event.data);
      const chunks = this.pipeline.append(samples, this.audioContext.sampleRate).filter((chunk) => chunk.hasSpeech);

      for (const chunk of chunks) {
        const wavBytes = encodeWav(chunk.samples, chunk.metadata.sampleRate);
        Promise.resolve(this.handlers.onChunk(chunk, wavBytes)).catch((error: unknown) => {
          this.handlers.onError(error instanceof Error ? error : new Error(String(error)));
        });
      }
    };

    this.sourceNode.connect(this.workletNode);
    this.workletNode.connect(this.silentGain);
    this.silentGain.connect(this.audioContext.destination);
  }

  setPaused(paused: boolean): void {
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
    this.pipeline.reset();
  }
}
