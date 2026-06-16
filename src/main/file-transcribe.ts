import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import type {
  CaptionConfiguration,
  FileTranscribeProgress,
  FileTranscribeResult
} from "../shared/types";
import { parseTranscriptionSegments, type TranscriptionResultJson } from "../shared/file-transcription";
import { archiveAudioFile } from "./audio-archive";

const UPLOAD_POLICY_URL = "https://dashscope.aliyuncs.com/api/v1/uploads";
const TRANSCRIPTION_URL = "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription";
const TASK_QUERY_URL = "https://dashscope.aliyuncs.com/api/v1/tasks";
const FILE_TRANSCRIBE_MODEL = "paraformer-v2";
const POLL_INTERVAL_MS = 2_000;
const MAX_POLL_COUNT = 1_800;
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

export interface FileTranscribeRequest {
  apiKey: string;
  sourceFilePath?: string;
  fileUrl?: string;
  configuration: CaptionConfiguration;
  emit: (progress: FileTranscribeProgress) => void;
  signal?: AbortSignal;
}

interface UploadPolicy {
  oss_access_key_id: string;
  signature: string;
  policy: string;
  upload_host: string;
  upload_dir: string;
  x_oss_object_acl: string;
  x_oss_forbid_overwrite: string;
  max_file_size_mb?: number;
}

interface TaskSubmitResponse {
  output?: {
    task_id?: string;
    task_status?: string;
  };
  code?: string;
  message?: string;
}

interface TaskQueryResponse {
  output?: {
    task_id?: string;
    task_status?: string;
    results?: Array<{
      file_url?: string;
      transcription_url?: string;
      subtask_status?: string;
      code?: string;
      message?: string;
    }>;
    usage?: { duration?: number };
  };
  usage?: { duration?: number };
  code?: string;
  message?: string;
}

export async function transcribeFile(request: FileTranscribeRequest): Promise<FileTranscribeResult> {
  if (!request.apiKey) {
    throw new Error("请先在设置中保存阿里云 DashScope API Key");
  }
  throwIfAborted(request.signal);

  let audioPath: string | undefined;
  let originalFileName: string | undefined;
  let sourceUrl = request.fileUrl?.trim() ?? "";

  if (request.sourceFilePath) {
    request.emit({ taskId: null, state: "archiving", message: "正在归档原文件" });
    audioPath = await archiveAudioFile(request.sourceFilePath);
    throwIfAborted(request.signal);
    originalFileName = basename(request.sourceFilePath);
    request.emit({ taskId: null, state: "uploading", message: "正在上传到百炼临时存储" });
    sourceUrl = await uploadTemporaryFile(request.apiKey, FILE_TRANSCRIBE_MODEL, audioPath, request.signal);
  }

  if (!isSupportedRemoteUrl(sourceUrl)) {
    throw new Error("文件转写需要本地文件或 http/https/oss URL");
  }

  const taskId = await submitTranscriptionTask(request.apiKey, sourceUrl, request.configuration, request.signal);
  request.emit({ taskId, state: "submitted", message: "文件转写任务已提交" });
  const taskResult = await waitForTask(request.apiKey, taskId, request.emit, request.signal);
  const resultUrl = taskResult.output?.results?.find((item) => item.subtask_status === "SUCCEEDED")?.transcription_url;
  if (!resultUrl) {
    const failedResult = taskResult.output?.results?.find((item) => item.subtask_status === "FAILED");
    throw new Error(failedResult?.message || taskResult.message || "文件转写任务没有返回结果地址");
  }

  const transcription = await downloadTranscriptionResult(resultUrl, request.signal);
  const segments = parseTranscriptionSegments(transcription);
  const durationSeconds =
    (transcription.properties?.original_duration_in_milliseconds ?? transcription.properties?.original_duration ?? 0) / 1000 ||
    (taskResult.usage?.duration ?? taskResult.output?.usage?.duration ?? 0);

  return {
    taskId,
    filePath: "",
    audioPath,
    originalFileName,
    sourceUrl,
    segments,
    durationSeconds
  };
}

async function uploadTemporaryFile(apiKey: string, model: string, filePath: string, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  const policy = await getUploadPolicy(apiKey, model, signal);
  if (policy.max_file_size_mb) {
    const fileStats = await stat(filePath);
    if (fileStats.size > policy.max_file_size_mb * 1024 * 1024) {
      throw new Error(`文件超过临时上传限制 ${policy.max_file_size_mb}MB`);
    }
  }

  const fileName = basename(filePath);
  const key = `${policy.upload_dir}/${fileName}`;
  const form = new FormData();
  form.append("OSSAccessKeyId", policy.oss_access_key_id);
  form.append("Signature", policy.signature);
  form.append("policy", policy.policy);
  form.append("x-oss-object-acl", policy.x_oss_object_acl);
  form.append("x-oss-forbid-overwrite", policy.x_oss_forbid_overwrite);
  form.append("key", key);
  form.append("success_action_status", "200");
  form.append("file", await openAsBlob(filePath), fileName);
  throwIfAborted(signal);

  const response = await fetchWithTimeout(
    policy.upload_host,
    {
    method: "POST",
    body: form
    },
    UPLOAD_TIMEOUT_MS,
    "临时文件上传",
    signal
  );
  if (!response.ok) {
    throw new Error(`临时文件上传失败：HTTP ${response.status}`);
  }

  return `oss://${key}`;
}

async function getUploadPolicy(apiKey: string, model: string, signal?: AbortSignal): Promise<UploadPolicy> {
  const url = new URL(UPLOAD_POLICY_URL);
  url.searchParams.set("action", "getPolicy");
  url.searchParams.set("model", model);
  const response = await fetchWithTimeout(url, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    }
  }, REQUEST_TIMEOUT_MS, "获取临时上传凭证", signal);
  const data = (await response.json().catch(() => ({}))) as { data?: Partial<UploadPolicy>; message?: string };
  if (!response.ok || !data.data) {
    throw new Error(data.message || `获取临时上传凭证失败：HTTP ${response.status}`);
  }

  const policy = data.data;
  if (
    !policy.oss_access_key_id ||
    !policy.signature ||
    !policy.policy ||
    !policy.upload_host ||
    !policy.upload_dir ||
    !policy.x_oss_object_acl ||
    !policy.x_oss_forbid_overwrite
  ) {
    throw new Error("临时上传凭证字段不完整");
  }

  return policy as UploadPolicy;
}

async function submitTranscriptionTask(
  apiKey: string,
  fileUrl: string,
  configuration: CaptionConfiguration,
  signal?: AbortSignal
): Promise<string> {
  const response = await fetchWithTimeout(TRANSCRIPTION_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "X-DashScope-Async": "enable",
      ...(fileUrl.startsWith("oss://") ? { "X-DashScope-OssResourceResolve": "enable" } : {})
    },
    body: JSON.stringify({
      model: FILE_TRANSCRIBE_MODEL,
      input: {
        file_urls: [fileUrl]
      },
      parameters: {
        channel_id: [0],
        disfluency_removal_enabled: false,
        timestamp_alignment_enabled: false,
        language_hints: [configuration.languageHint]
      }
    })
  }, REQUEST_TIMEOUT_MS, "提交文件转写任务", signal);
  const data = (await response.json().catch(() => ({}))) as TaskSubmitResponse;
  if (!response.ok) {
    throw new Error(data.message || `提交文件转写任务失败：HTTP ${response.status}`);
  }

  const taskId = data.output?.task_id;
  if (!taskId) {
    throw new Error("提交文件转写任务失败：响应中缺少 task_id");
  }

  return taskId;
}

async function waitForTask(
  apiKey: string,
  taskId: string,
  emit: (progress: FileTranscribeProgress) => void,
  signal?: AbortSignal
): Promise<TaskQueryResponse> {
  for (let attempt = 0; attempt < MAX_POLL_COUNT; attempt += 1) {
    throwIfAborted(signal);
    const data = await queryTranscriptionTask(apiKey, taskId, signal);

    const status = data.output?.task_status;
    if (status === "SUCCEEDED") {
      return data;
    }
    if (status === "FAILED" || status === "CANCELED") {
      throw new Error(data.message || "文件转写任务失败");
    }

    emit({ taskId, state: "running", message: status === "PENDING" ? "任务排队中" : "任务识别中" });
    await delay(POLL_INTERVAL_MS, signal);
  }

  throw new Error("文件转写任务超时");
}

async function downloadTranscriptionResult(url: string, signal?: AbortSignal): Promise<TranscriptionResultJson> {
  const response = await fetchWithTimeout(url, {}, DOWNLOAD_TIMEOUT_MS, "下载文件转写结果", signal);
  if (!response.ok) {
    throw new Error(`下载文件转写结果失败：HTTP ${response.status}`);
  }

  return (await response.json()) as TranscriptionResultJson;
}

async function queryTranscriptionTask(apiKey: string, taskId: string, signal?: AbortSignal): Promise<TaskQueryResponse> {
  const url = `${TASK_QUERY_URL}/${encodeURIComponent(taskId)}`;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json"
  };
  let response = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers
    },
    REQUEST_TIMEOUT_MS,
    "查询文件转写任务",
    signal
  );

  if (response.status === 405) {
    response = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers
      },
      REQUEST_TIMEOUT_MS,
      "查询文件转写任务",
      signal
    );
  }

  const data = (await response.json().catch(() => ({}))) as TaskQueryResponse;
  if (!response.ok) {
    throw new Error(data.message || `查询文件转写任务失败：HTTP ${response.status}`);
  }

  return data;
}

async function fetchWithTimeout(
  input: string | URL,
  init: RequestInit,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const abort = (): void => {
    controller.abort();
  };
  const timeout = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  if (signal?.aborted) {
    clearTimeout(timeout);
    throw new Error("文件转写已取消");
  }
  signal?.addEventListener("abort", abort, { once: true });

  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal
    });
  } catch (error) {
    if (signal?.aborted) {
      throw new Error("文件转写已取消");
    }
    if (controller.signal.aborted) {
      throw new Error(`${label}超时`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

function isSupportedRemoteUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) || url.startsWith("oss://");
}

async function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  await new Promise((resolve) => {
    const timeout = setTimeout(resolve, milliseconds);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timeout);
        resolve(undefined);
      },
      { once: true }
    );
  });
  throwIfAborted(signal);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error("文件转写已取消");
  }
}
