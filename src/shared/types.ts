export type CaptionSessionState = "idle" | "running" | "paused" | "stopping" | "failed";

export type ASRModel = "fun-asr-realtime-2026-02-28";

export interface CaptionConfiguration {
  targetSampleRate: number;
  maxSentenceSilence: number;
  languageHint: string;
}

export interface AsrSessionConfig {
  model: ASRModel;
  usesMockASR: boolean;
  maxSentenceSilence: number;
  languageHint: string;
  sampleRate: number;
}

export interface CaptionSegment {
  id: string;
  startTime: number;
  endTime: number;
  text: string;
}

export interface AppSettings {
  selectedModel: ASRModel;
  usesMockASR: boolean;
  audioInputDeviceId: string;
  configuration: CaptionConfiguration;
  hasApiKey: boolean;
}

export interface SaveSettingsInput {
  selectedModel: ASRModel;
  usesMockASR: boolean;
  audioInputDeviceId: string;
  configuration: CaptionConfiguration;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface TranscriptMetadata {
  startedAt: string;
  model: ASRModel;
  audioSource: string;
  configuration: CaptionConfiguration;
}

export interface CaptionWindowPayload {
  text: string;
  state: CaptionSessionState;
}

export type RealtimeEvent =
  | { kind: "started" }
  | { kind: "partial"; sentenceId: number; text: string; beginTimeMs: number }
  | { kind: "final"; sentenceId: number; text: string; beginTimeMs: number; endTimeMs: number }
  | { kind: "finished" }
  | { kind: "failed"; code: string; message: string }
  | { kind: "error"; message: string };

export const DEFAULT_CONFIGURATION: CaptionConfiguration = {
  targetSampleRate: 16_000,
  maxSentenceSilence: 700,
  languageHint: "zh"
};

export const DEFAULT_SETTINGS: AppSettings = {
  selectedModel: "fun-asr-realtime-2026-02-28",
  usesMockASR: true,
  audioInputDeviceId: "",
  configuration: DEFAULT_CONFIGURATION,
  hasApiKey: false
};

export function modelDisplayName(model: ASRModel): string {
  switch (model) {
    case "fun-asr-realtime-2026-02-28":
      return "Fun-ASR Realtime";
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
