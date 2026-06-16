import { randomUUID } from "node:crypto";
import WebSocket, { type RawData } from "ws";
import {
  buildFinishTask,
  buildRunTask,
  classifySentence,
  extractSentence,
  getHeaderEvent,
  getTaskFailure
} from "../shared/fun-asr-protocol";
import { createAppError, normalizeAsrError } from "../shared/errors";
import type { AsrSessionConfig, RealtimeEvent } from "../shared/types";

const FUN_ASR_ENDPOINT = "wss://dashscope.aliyuncs.com/api-ws/v1/inference";
const OPEN_TIMEOUT_MS = 10_000;
const FINISH_TIMEOUT_MS = 2_500;
const MOCK_RESPONSES = [
  "今天我们主要介绍人工智能在教育中的应用。",
  "首先来看第一个问题，什么是大模型。",
  "大模型的核心特点是参数规模较大，并且能够处理复杂任务。"
];

export interface RealtimeAsrSession {
  readonly sessionId: string;
  open(): Promise<void>;
  pushAudio(frame: ArrayBuffer | Buffer): void;
  finish(): Promise<void>;
  abort(): void;
}

interface CreateAsrSessionOptions {
  sessionId: string;
  apiKey: string;
  config: AsrSessionConfig;
  emit: (event: RealtimeEvent) => void;
}

type SessionState = "connecting" | "starting" | "running" | "finishing" | "closed" | "failed";

export function createAsrSession(options: CreateAsrSessionOptions): RealtimeAsrSession {
  if (options.config.usesMockASR) {
    return new MockAsrSession(options.config, options.emit, options.sessionId);
  }

  if (!options.apiKey) {
    throw new Error(createAppError("ASR_API_KEY_MISSING").message);
  }

  return new FunAsrSession({
    sessionId: options.sessionId,
    apiKey: options.apiKey,
    config: options.config,
    emit: options.emit
  });
}

class FunAsrSession implements RealtimeAsrSession {
  readonly sessionId: string;
  private readonly apiKey: string;
  private readonly config: AsrSessionConfig;
  private readonly emit: (event: RealtimeEvent) => void;
  private readonly taskId = randomUUID();
  private state: SessionState = "closed";
  private ws: WebSocket | null = null;
  private pendingFrames: Buffer[] = [];
  private openPromise: Promise<void> | null = null;
  private resolveOpen: (() => void) | null = null;
  private rejectOpen: ((error: Error) => void) | null = null;
  private finishPromise: Promise<void> | null = null;
  private resolveFinish: (() => void) | null = null;
  private rejectFinish: ((error: Error) => void) | null = null;
  private openTimeoutId: NodeJS.Timeout | null = null;
  private finishTimeoutId: NodeJS.Timeout | null = null;

  constructor(options: { sessionId: string; apiKey: string; config: AsrSessionConfig; emit: (event: RealtimeEvent) => void }) {
    this.sessionId = options.sessionId;
    this.apiKey = options.apiKey;
    this.config = options.config;
    this.emit = options.emit;
  }

  open(): Promise<void> {
    if (this.openPromise) {
      return this.openPromise;
    }

    this.state = "connecting";
    this.openPromise = new Promise((resolve, reject) => {
      this.resolveOpen = resolve;
      this.rejectOpen = reject;
    });
    this.openTimeoutId = setTimeout(() => {
      const appError = normalizeAsrError("websocket-open-timeout");
      this.fail(appError.code, appError.message);
    }, OPEN_TIMEOUT_MS);

    this.ws = new WebSocket(FUN_ASR_ENDPOINT, {
      headers: {
        Authorization: `Bearer ${this.apiKey}`
      }
    });

    this.ws.on("open", () => {
      if (this.state !== "connecting") {
        this.ws?.close();
        return;
      }

      this.state = "starting";
      this.sendJson(buildRunTask(this.taskId, this.config));
    });
    this.ws.on("message", (data) => this.handleMessage(data));
    this.ws.on("close", () => this.handleClose());
    this.ws.on("unexpected-response", (_request, response) => {
      const detail = `阿里云 Fun-ASR 握手失败：HTTP ${response.statusCode ?? "unknown"} ${
        response.statusMessage ?? ""
      }`.trim();
      const appError = normalizeAsrError(`http-${response.statusCode ?? "unknown"}`, detail);
      this.fail(appError.code, appError.message);
    });
    this.ws.on("error", (error) => {
      const appError = normalizeAsrError("websocket-error", error.message);
      this.fail(appError.code, appError.message);
    });

    return this.openPromise;
  }

  pushAudio(frame: ArrayBuffer | Buffer): void {
    if (this.state === "closed" || this.state === "failed" || this.state === "finishing") {
      return;
    }

    const buffer = Buffer.isBuffer(frame) ? frame : Buffer.from(frame);
    if (this.state !== "running") {
      this.pendingFrames.push(buffer);
      return;
    }

    this.sendAudio(buffer);
  }

  finish(): Promise<void> {
    if (this.state === "closed" || this.state === "failed") {
      return Promise.resolve();
    }

    if (this.finishPromise) {
      return this.finishPromise;
    }

    this.finishPromise = new Promise((resolve, reject) => {
      this.resolveFinish = resolve;
      this.rejectFinish = reject;
    });

    this.state = "finishing";
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendJson(buildFinishTask(this.taskId));
    }

    this.finishTimeoutId = setTimeout(() => {
      this.closeAsFinished(true);
    }, FINISH_TIMEOUT_MS);

    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.closeAsFinished(false);
    }

    return this.finishPromise;
  }

  abort(): void {
    const error = new Error("ASR session cancelled");
    this.state = "closed";
    this.pendingFrames = [];
    this.clearOpenTimeout();
    this.clearFinishTimeout();
    this.ws?.terminate();
    this.rejectOpen?.(error);
    this.resolveFinish?.();
    this.resolveOpen = null;
    this.rejectOpen = null;
    this.resolveFinish = null;
    this.rejectFinish = null;
  }

  private handleMessage(data: RawData): void {
    if (this.state === "closed" || this.state === "failed") {
      return;
    }

    const messageText = rawDataToString(data);
    let message: unknown;
    try {
      message = JSON.parse(messageText);
    } catch {
      const appError = createAppError("ASR_TASK_FAILED");
      this.emit({ kind: "error", code: appError.code, message: appError.message });
      return;
    }

    const failure = getTaskFailure(message);
    if (failure) {
      const appError = normalizeAsrError(failure.code, failure.message);
      this.fail(appError.code, appError.message);
      return;
    }

    const eventName = getHeaderEvent(message);
    if (eventName === "task-started") {
      this.state = "running";
      this.clearOpenTimeout();
      this.emit({ kind: "started" });
      this.resolveOpen?.();
      this.resolveOpen = null;
      this.rejectOpen = null;
      this.flushPendingFrames();
      return;
    }

    if (eventName === "result-generated") {
      const event = classifySentence(extractSentence(message));
      if (event) {
        this.emit(event);
      }
      return;
    }

    if (eventName === "task-finished") {
      this.closeAsFinished(false);
    }
  }

  private handleClose(): void {
    if (this.state === "closed" || this.state === "failed") {
      return;
    }

    if (this.state === "finishing") {
      this.closeAsFinished(false);
      return;
    }

    const appError = normalizeAsrError("connection-closed");
    this.fail(appError.code, appError.message);
  }

  private flushPendingFrames(): void {
    const frames = this.pendingFrames;
    this.pendingFrames = [];

    for (const frame of frames) {
      this.sendAudio(frame);
    }
  }

  private sendAudio(frame: Buffer): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.pendingFrames.push(frame);
      return;
    }

    this.ws.send(frame, { binary: true });
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    this.ws.send(JSON.stringify(payload));
  }

  private fail(code: string, message: string): void {
    if (this.state === "failed") {
      return;
    }

    this.state = "failed";
    this.pendingFrames = [];
    this.clearFinishTimeout();
    this.clearOpenTimeout();
    const error = new Error(message);
    this.emit({ kind: "failed", code, message });
    this.rejectOpen?.(error);
    this.rejectFinish?.(error);
    this.ws?.terminate();
  }

  private closeAsFinished(timedOut: boolean): void {
    if (this.state === "closed") {
      return;
    }

    this.clearFinishTimeout();
    this.clearOpenTimeout();
    this.state = "closed";
    this.pendingFrames = [];
    if (timedOut) {
      const appError = createAppError("ASR_FINISH_TIMEOUT");
      this.emit({ kind: "error", code: appError.code, message: appError.message });
      this.ws?.terminate();
    } else {
      this.ws?.close();
    }
    this.emit({ kind: "finished" });
    if (this.resolveOpen) {
      this.rejectOpen?.(new Error("ASR session finished before start"));
    }
    this.resolveFinish?.();
    this.resolveOpen = null;
    this.rejectOpen = null;
    this.resolveFinish = null;
    this.rejectFinish = null;
  }

  private clearFinishTimeout(): void {
    if (this.finishTimeoutId) {
      clearTimeout(this.finishTimeoutId);
      this.finishTimeoutId = null;
    }
  }

  private clearOpenTimeout(): void {
    if (this.openTimeoutId) {
      clearTimeout(this.openTimeoutId);
      this.openTimeoutId = null;
    }
  }
}

class MockAsrSession implements RealtimeAsrSession {
  readonly sessionId: string;
  private readonly config: AsrSessionConfig;
  private readonly emit: (event: RealtimeEvent) => void;
  private sentenceIndex = 0;
  private sentenceStartSample = 0;
  private sampleCursor = 0;
  private lastPartialSample = 0;
  private partialStep = 0;
  private isOpen = false;

  constructor(config: AsrSessionConfig, emit: (event: RealtimeEvent) => void, sessionId = "mock") {
    this.sessionId = sessionId;
    this.config = config;
    this.emit = emit;
  }

  async open(): Promise<void> {
    this.isOpen = true;
    this.emit({ kind: "started" });
  }

  pushAudio(frame: ArrayBuffer | Buffer): void {
    if (!this.isOpen) {
      return;
    }

    this.sampleCursor += Math.floor(frame.byteLength / 2);
    const sampleRate = this.config.sampleRate;

    if (this.sampleCursor - this.lastPartialSample >= sampleRate * 0.45) {
      this.lastPartialSample = this.sampleCursor;
      this.partialStep += 1;
      const text = MOCK_RESPONSES[this.sentenceIndex % MOCK_RESPONSES.length];
      const partialLength = Math.min(text.length, 4 + this.partialStep * 4);
      this.emit({
        kind: "partial",
        sentenceId: this.sentenceIndex + 1,
        text: text.slice(0, partialLength),
        beginTimeMs: Math.round((this.sentenceStartSample / sampleRate) * 1000)
      });
    }

    if (this.sampleCursor - this.sentenceStartSample >= sampleRate * 2) {
      this.emitFinal();
    }
  }

  async finish(): Promise<void> {
    if (!this.isOpen) {
      return;
    }

    if (this.sampleCursor - this.sentenceStartSample > this.config.sampleRate * 0.2) {
      this.emitFinal();
    }
    this.isOpen = false;
    this.emit({ kind: "finished" });
  }

  abort(): void {
    this.isOpen = false;
  }

  private emitFinal(): void {
    const sampleRate = this.config.sampleRate;
    const text = MOCK_RESPONSES[this.sentenceIndex % MOCK_RESPONSES.length];
    this.emit({
      kind: "final",
      sentenceId: this.sentenceIndex + 1,
      text,
      beginTimeMs: Math.round((this.sentenceStartSample / sampleRate) * 1000),
      endTimeMs: Math.round((this.sampleCursor / sampleRate) * 1000)
    });

    this.sentenceIndex += 1;
    this.sentenceStartSample = this.sampleCursor;
    this.lastPartialSample = this.sampleCursor;
    this.partialStep = 0;
  }
}

function rawDataToString(data: RawData): string {
  if (typeof data === "string") {
    return data;
  }

  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }

  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }

  return Buffer.from(data).toString("utf8");
}
