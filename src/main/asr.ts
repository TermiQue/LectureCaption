import { loadAPIKey } from "./settings-store";
import {
  extractSiliconFlowErrorMessage,
  extractTranscriptionText,
  summarizeResponseShape
} from "../shared/asr-response";
import type { ASRResult, TranscriptionRequest } from "../shared/types";

const MOCK_RESPONSES = [
  "今天我们主要介绍人工智能在教育中的应用。",
  "首先来看第一个问题，什么是大模型。",
  "大模型的核心特点是参数规模较大，并且能够处理复杂任务。"
];

let mockIndex = 0;

export async function transcribe(request: TranscriptionRequest): Promise<ASRResult> {
  const client = async (): Promise<ASRResult> => {
    if (request.usesMockASR) {
      return mockTranscribe(request);
    }
    return siliconFlowTranscribe(request);
  };

  return retry(client, 3, [0, 1_000]);
}

async function mockTranscribe(request: TranscriptionRequest): Promise<ASRResult> {
  await delay(250);
  const text = MOCK_RESPONSES[mockIndex % MOCK_RESPONSES.length];
  mockIndex += 1;

  return {
    text,
    model: "MockASR",
    startTime: request.metadata.startTime,
    endTime: request.metadata.endTime
  };
}

async function siliconFlowTranscribe(request: TranscriptionRequest): Promise<ASRResult> {
  const apiKey = await loadAPIKey();
  if (!apiKey) {
    throw new Error("请先在设置中填写 API Key");
  }

  const formData = new FormData();
  formData.append("model", request.model);
  formData.append(
    "file",
    new Blob([request.audioBytes], { type: "audio/wav" }),
    `chunk_${String(request.metadata.index).padStart(4, "0")}.wav`
  );

  const response = await fetch("https://api.siliconflow.cn/v1/audio/transcriptions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`
    },
    body: formData
  });

  const responseText = await response.text();
  const traceId = response.headers.get("x-siliconcloud-trace-id");

  if (!response.ok) {
    throw new Error(formatASRError(`HTTP ${response.status} ${responseText}`, traceId));
  }

  let json: unknown;
  try {
    json = JSON.parse(responseText);
  } catch {
    throw new Error(formatASRError(`语音识别服务返回了非 JSON 响应：${responseText.slice(0, 160)}`, traceId));
  }

  const serviceError = extractSiliconFlowErrorMessage(json);
  if (serviceError) {
    throw new Error(formatASRError(`语音识别服务返回错误：${serviceError}`, traceId));
  }

  const text = extractTranscriptionText(json);
  if (!text || text.trim().length === 0) {
    throw new Error(formatASRError(`语音识别响应中缺少可解析文本字段：${summarizeResponseShape(json)}`, traceId));
  }

  return {
    text,
    model: request.model,
    startTime: request.metadata.startTime,
    endTime: request.metadata.endTime,
    rawResponse: responseText
  };
}

async function retry<T>(operation: () => Promise<T>, maxAttempts: number, delays: number[]): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts) {
        break;
      }
      const delayMs = delays[attempt - 1] ?? 0;
      if (delayMs > 0) {
        await delay(delayMs);
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error("语音识别失败");
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function formatASRError(message: string, traceId: string | null): string {
  return traceId ? `${message} trace_id=${traceId}` : message;
}
