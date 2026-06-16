export type AppErrorCode =
  | "MIC_PERMISSION_DENIED"
  | "MIC_DEVICE_NOT_FOUND"
  | "ASR_API_KEY_MISSING"
  | "ASR_AUTH_FAILED"
  | "ASR_WS_CONNECT_FAILED"
  | "ASR_TASK_FAILED"
  | "ASR_NETWORK_CLOSED"
  | "ASR_FINISH_TIMEOUT"
  | "ASR_SESSION_NOT_RUNNING"
  | "TRANSCRIPT_WRITE_FAILED"
  | "TRANSCRIPT_NOT_FOUND"
  | "HISTORY_STORE_FAILED"
  | "UNKNOWN_ERROR";

export interface AppError {
  code: AppErrorCode;
  message: string;
  detail?: string;
  recoverable: boolean;
}

const DEFAULT_MESSAGES: Record<AppErrorCode, string> = {
  MIC_PERMISSION_DENIED: "麦克风权限被拒绝，请在系统设置中允许 LectureCaption 使用麦克风。",
  MIC_DEVICE_NOT_FOUND: "麦克风设备不可用，请检查输入来源或切换到系统默认麦克风。",
  ASR_API_KEY_MISSING: "请先在设置中保存阿里云 DashScope API Key。",
  ASR_AUTH_FAILED: "API Key 无效，请检查 DashScope API Key。",
  ASR_WS_CONNECT_FAILED: "实时识别连接失败，请检查网络后重试。",
  ASR_TASK_FAILED: "实时识别任务失败，请稍后重试。",
  ASR_NETWORK_CLOSED: "实时识别连接已断开，请重新开始。",
  ASR_FINISH_TIMEOUT: "结束识别超时，已主动关闭连接。",
  ASR_SESSION_NOT_RUNNING: "实时识别会话未运行。",
  TRANSCRIPT_WRITE_FAILED: "记录文件写入失败，请检查文档目录权限。",
  TRANSCRIPT_NOT_FOUND: "记录文件不存在，可能已被移动或删除。",
  HISTORY_STORE_FAILED: "历史记录索引不可用，已保留 Markdown 文件。",
  UNKNOWN_ERROR: "发生未知错误，请稍后重试。"
};

const RECOVERABLE_CODES = new Set<AppErrorCode>([
  "MIC_PERMISSION_DENIED",
  "MIC_DEVICE_NOT_FOUND",
  "ASR_API_KEY_MISSING",
  "ASR_AUTH_FAILED",
  "ASR_WS_CONNECT_FAILED",
  "ASR_NETWORK_CLOSED",
  "ASR_FINISH_TIMEOUT",
  "ASR_TASK_FAILED",
  "TRANSCRIPT_NOT_FOUND",
  "HISTORY_STORE_FAILED",
  "UNKNOWN_ERROR"
]);

export function createAppError(code: AppErrorCode, detail?: string): AppError {
  return {
    code,
    message: DEFAULT_MESSAGES[code],
    detail,
    recoverable: RECOVERABLE_CODES.has(code)
  };
}

export function normalizeAsrError(code: string, detail?: string): AppError {
  const normalizedCode = code.toLowerCase();
  if (normalizedCode.includes("401") || normalizedCode.includes("403") || normalizedCode.includes("invalid")) {
    return createAppError("ASR_AUTH_FAILED", detail);
  }

  if (normalizedCode.includes("api_key") || normalizedCode.includes("key_missing")) {
    return createAppError("ASR_API_KEY_MISSING", detail);
  }

  if (normalizedCode.includes("connection-closed") || normalizedCode.includes("network")) {
    return createAppError("ASR_NETWORK_CLOSED", detail);
  }

  if (normalizedCode.includes("websocket") || normalizedCode.includes("connect") || normalizedCode.startsWith("http-")) {
    return createAppError("ASR_WS_CONNECT_FAILED", detail);
  }

  if (normalizedCode.includes("finish-timeout")) {
    return createAppError("ASR_FINISH_TIMEOUT", detail);
  }

  return createAppError("ASR_TASK_FAILED", detail);
}

export function normalizeMicrophoneError(error: unknown): AppError {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return createAppError("MIC_PERMISSION_DENIED", error.message);
    }

    if (error.name === "NotFoundError" || error.name === "OverconstrainedError") {
      return createAppError("MIC_DEVICE_NOT_FOUND", error.message);
    }
  }

  return createAppError("MIC_DEVICE_NOT_FOUND", error instanceof Error ? error.message : String(error));
}

export function appErrorFromUnknown(error: unknown): AppError {
  if (isAppError(error)) {
    return error;
  }

  if (error instanceof Error) {
    return createAppError("UNKNOWN_ERROR", error.message);
  }

  return createAppError("UNKNOWN_ERROR", String(error));
}

export function isAppError(error: unknown): error is AppError {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const maybeError = error as Partial<AppError>;
  return typeof maybeError.code === "string" && typeof maybeError.message === "string";
}
