export type CaptionSessionState = "idle" | "connecting" | "running" | "paused" | "stopping" | "failed";

export type ASRModel = "fun-asr-realtime-2026-02-28";
export type FileTranscribeModel = "paraformer-v2";
export type TranscriptSource = "live" | "file";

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
  hotwords: string[];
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
  audioSourceKind: AudioSourceKind;
  configuration: CaptionConfiguration;
  captionWindow: CaptionWindowSettings;
  hotwords: string;
  allowRemoteTextProcessing: boolean;
  preserveLiveAudio: boolean;
  hasApiKey: boolean;
}

export interface SaveSettingsInput {
  selectedModel: ASRModel;
  usesMockASR: boolean;
  audioInputDeviceId: string;
  audioSourceKind: AudioSourceKind;
  configuration: CaptionConfiguration;
  captionWindow: CaptionWindowSettings;
  hotwords: string;
  allowRemoteTextProcessing: boolean;
  preserveLiveAudio: boolean;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface TranscriptMetadata {
  startedAt: string;
  model: ASRModel | FileTranscribeModel;
  source: TranscriptSource;
  audioSource: string;
  audioSourceKind: AudioSourceKind;
  audioPath?: string;
  originalFileName?: string;
  configuration: CaptionConfiguration;
  hotwordCount: number;
  activeHotwordGroups?: string[];
}

export interface CaptionWindowPayload {
  text: string;
  state: CaptionSessionState;
  settings?: CaptionWindowSettings;
}

export type AudioSourceKind = "microphone" | "system" | "unknown";

export interface CaptionWindowSettings {
  x: number | null;
  y: number | null;
  width: number;
  height: number;
  fontSize: number;
  opacity: number;
}

export interface AsrRuntimeStats {
  connectionState: "idle" | "connecting" | "connected" | "closing" | "closed" | "failed";
  sessionStartedAt: number | null;
  lastAudioSentAt: number | null;
  lastEventReceivedAt: number | null;
  sentFrameCount: number;
  sentBytes: number;
  partialCount: number;
  finalCount: number;
  errorCount: number;
  lastError: string | null;
}

export interface TranscriptRefineResult {
  filePath: string;
  refinedText: string;
}

export interface TranscriptSummaryResult {
  filePath: string;
  summaryText: string;
}

export interface HistorySession {
  id: string;
  title: string;
  filePath: string;
  createdAt: string;
  model: string;
  source: TranscriptSource;
  audioSource: string;
  audioSourceKind: AudioSourceKind;
  audioPath?: string;
  originalFileName?: string;
  languageHint: string;
  durationSeconds: number;
  summary: string;
  tags: string[];
}

export interface HistorySearchInput {
  query: string;
}

export interface FilePickResult {
  filePath: string;
  name: string;
  size: number;
}

export interface FileTranscribeInput {
  sourceFilePath?: string;
  fileUrl?: string;
  languageHint: string;
}

export interface FileTranscribeProgress {
  taskId: string | null;
  state: "archiving" | "uploading" | "submitted" | "running" | "writing" | "succeeded" | "failed";
  message?: string;
}

export interface FileTranscribeResult {
  taskId: string;
  filePath: string;
  audioPath?: string;
  originalFileName?: string;
  sourceUrl: string;
  segments: CaptionSegment[];
  durationSeconds: number;
}

export type TranscriptAnalysisDimension = "logic" | "knowledge" | "difficulties" | "qa";

export interface TranscriptAnalysisResult {
  filePath: string;
  title: string;
  content: string;
}

export interface TranscriptAskMessage {
  role: "user" | "assistant";
  content: string;
}

export interface TranscriptAskResult {
  filePath: string;
  answer: string;
}

export interface HotwordSuggestionResult {
  groupId: string;
  candidates: string[];
}

type RealtimeEventBase = { sessionId?: string };

export type RealtimeEvent =
  | (RealtimeEventBase & { kind: "started" })
  | (RealtimeEventBase & { kind: "partial"; sentenceId: number; text: string; beginTimeMs: number })
  | (RealtimeEventBase & { kind: "final"; sentenceId: number; text: string; beginTimeMs: number; endTimeMs: number })
  | (RealtimeEventBase & { kind: "finished" })
  | (RealtimeEventBase & { kind: "failed"; code: string; message: string })
  | (RealtimeEventBase & { kind: "error"; code?: string; message: string })
  | (RealtimeEventBase & { kind: "stats"; stats: AsrRuntimeStats });

export const DEFAULT_CONFIGURATION: CaptionConfiguration = {
  targetSampleRate: 16_000,
  maxSentenceSilence: 700,
  languageHint: "zh"
};

export const DEFAULT_CAPTION_WINDOW_SETTINGS: CaptionWindowSettings = {
  x: null,
  y: null,
  width: 820,
  height: 118,
  fontSize: 28,
  opacity: 0.78
};

export const DEFAULT_RUNTIME_STATS: AsrRuntimeStats = {
  connectionState: "idle",
  sessionStartedAt: null,
  lastAudioSentAt: null,
  lastEventReceivedAt: null,
  sentFrameCount: 0,
  sentBytes: 0,
  partialCount: 0,
  finalCount: 0,
  errorCount: 0,
  lastError: null
};

export const DEFAULT_SETTINGS: AppSettings = {
  selectedModel: "fun-asr-realtime-2026-02-28",
  usesMockASR: true,
  audioInputDeviceId: "",
  audioSourceKind: "microphone",
  configuration: DEFAULT_CONFIGURATION,
  captionWindow: DEFAULT_CAPTION_WINDOW_SETTINGS,
  hotwords: "",
  allowRemoteTextProcessing: false,
  preserveLiveAudio: false,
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
