export type CaptionSessionState = "idle" | "running" | "paused" | "stopping" | "failed";

export type ASRModel = "FunAudioLLM/SenseVoiceSmall" | "TeleAI/TeleSpeechASR";

export interface CaptionConfiguration {
  chunkDuration: number;
  overlapDuration: number;
  targetSampleRate: number;
  vadThreshold: number;
  maxCaptionLines: number;
}

export interface AudioChunkMetadata {
  index: number;
  startTime: number;
  endTime: number;
  sampleRate: number;
  overlapDuration: number;
}

export interface AudioChunk {
  metadata: AudioChunkMetadata;
  samples: Float32Array;
  hasSpeech: boolean;
}

export interface ASRResult {
  text: string;
  model: string;
  startTime: number;
  endTime: number;
  rawResponse?: string;
}

export interface CaptionSegment {
  id: string;
  startTime: number;
  endTime: number;
  rawText: string;
  cleanedText: string;
  model: string;
}

export interface AppSettings {
  selectedModel: ASRModel;
  usesMockASR: boolean;
  configuration: CaptionConfiguration;
  hasApiKey: boolean;
}

export interface SaveSettingsInput {
  selectedModel: ASRModel;
  usesMockASR: boolean;
  configuration: CaptionConfiguration;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface TranscriptionRequest {
  audioBytes: ArrayBuffer;
  metadata: AudioChunkMetadata;
  model: ASRModel;
  usesMockASR: boolean;
}

export interface TranscriptMetadata {
  startedAt: string;
  model: ASRModel;
  audioSource: string;
  configuration: CaptionConfiguration;
}

export interface CaptionWindowPayload {
  lines: string[];
  state: CaptionSessionState;
}

export const DEFAULT_CONFIGURATION: CaptionConfiguration = {
  chunkDuration: 3,
  overlapDuration: 0.5,
  targetSampleRate: 16_000,
  vadThreshold: 0.012,
  maxCaptionLines: 2
};

export const DEFAULT_SETTINGS: AppSettings = {
  selectedModel: "FunAudioLLM/SenseVoiceSmall",
  usesMockASR: true,
  configuration: DEFAULT_CONFIGURATION,
  hasApiKey: false
};

export function modelDisplayName(model: ASRModel): string {
  switch (model) {
    case "FunAudioLLM/SenseVoiceSmall":
      return "SenseVoiceSmall";
    case "TeleAI/TeleSpeechASR":
      return "TeleSpeechASR";
  }
}

export function formatTimestamp(seconds: number): string {
  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  if (hours > 0) {
    return [hours, minutes, secs].map((value) => String(value).padStart(2, "0")).join(":");
  }

  return [minutes, secs].map((value) => String(value).padStart(2, "0")).join(":");
}
