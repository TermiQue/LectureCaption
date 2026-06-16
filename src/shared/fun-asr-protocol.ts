import type { ASRModel, RealtimeEvent } from "./types";

export interface FunAsrRunTaskConfig {
  model: ASRModel;
  sampleRate: number;
  maxSentenceSilence: number;
  languageHint: string;
  hotwords?: string[];
}

interface FunAsrSentence {
  begin_time?: unknown;
  end_time?: unknown;
  text?: unknown;
  heartbeat?: unknown;
  sentence_end?: unknown;
  sentence_id?: unknown;
}

export function buildRunTask(taskId: string, config: FunAsrRunTaskConfig): Record<string, unknown> {
  const parameters: Record<string, unknown> = {
    format: "pcm",
    sample_rate: config.sampleRate,
    max_sentence_silence: config.maxSentenceSilence,
    language_hints: [config.languageHint]
  };

  if (config.hotwords && config.hotwords.length > 0) {
    parameters.hotwords = config.hotwords;
  }

  return {
    header: {
      action: "run-task",
      task_id: taskId,
      streaming: "duplex"
    },
    payload: {
      task_group: "audio",
      task: "asr",
      function: "recognition",
      model: config.model,
      parameters,
      input: {}
    }
  };
}

export function buildFinishTask(taskId: string): Record<string, unknown> {
  return {
    header: {
      action: "finish-task",
      task_id: taskId,
      streaming: "duplex"
    },
    payload: {
      input: {}
    }
  };
}

export function classifySentence(sentence: unknown): RealtimeEvent | null {
  if (!isRecord(sentence)) {
    return null;
  }

  const typedSentence = sentence as FunAsrSentence;
  if (typedSentence.heartbeat === true) {
    return null;
  }

  const text = typeof typedSentence.text === "string" ? typedSentence.text.trim() : "";
  if (!text) {
    return null;
  }

  const sentenceId = toNumber(typedSentence.sentence_id, 0);
  const beginTimeMs = toNumber(typedSentence.begin_time, 0);
  const endTimeMs = toNumber(typedSentence.end_time, beginTimeMs);

  if (typedSentence.sentence_end === true) {
    return {
      kind: "final",
      sentenceId,
      text,
      beginTimeMs,
      endTimeMs
    };
  }

  return {
    kind: "partial",
    sentenceId,
    text,
    beginTimeMs
  };
}

export function extractSentence(message: unknown): unknown {
  if (!isRecord(message)) {
    return null;
  }

  const payload = message.payload;
  if (!isRecord(payload)) {
    return null;
  }

  const output = payload.output;
  if (!isRecord(output)) {
    return null;
  }

  return output.sentence ?? null;
}

export function getHeaderEvent(message: unknown): string {
  if (!isRecord(message)) {
    return "";
  }

  const header = message.header;
  if (!isRecord(header)) {
    return "";
  }

  return typeof header.event === "string" ? header.event : "";
}

export function getTaskFailure(message: unknown): { code: string; message: string } | null {
  if (!isRecord(message)) {
    return null;
  }

  const header = message.header;
  if (!isRecord(header)) {
    return null;
  }

  const errorCode = typeof header.error_code === "string" ? header.error_code : "";
  const errorMessage = typeof header.error_message === "string" ? header.error_message : "";
  if (!errorCode && !errorMessage) {
    return null;
  }

  return {
    code: errorCode || "task-failed",
    message: errorMessage || "阿里云 Fun-ASR 任务失败"
  };
}

function toNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
