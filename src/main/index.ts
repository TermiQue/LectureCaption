import {
  app,
  BrowserWindow,
  ipcMain,
  screen,
  shell,
  type BrowserWindow as BrowserWindowType,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type Rectangle
} from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createAsrSession, type RealtimeAsrSession } from "./fun-asr";
import { loadAPIKey, loadSettings, saveSettings, updateCaptionWindowSettings } from "./settings-store";
import {
  appendRefinedTranscript,
  appendSummaryTranscript,
  appendTranscript,
  assertTranscriptPath,
  finishTranscript,
  readTranscript,
  startTranscript
} from "./transcript";
import { logEvent, openLogsDirectory } from "./logger";
import { refineTranscriptWithModel, summarizeTranscriptWithModel } from "./text-refine";
import { parseHotwords } from "../shared/hotwords";
import {
  deleteHistorySession,
  indexTranscript,
  listHistory,
  renameHistorySession,
  tagHistorySession,
  updateHistorySummary
} from "./history-store";
import {
  DEFAULT_RUNTIME_STATS,
  DEFAULT_SETTINGS,
  type AsrRuntimeStats,
  type AsrSessionConfig,
  type CaptionWindowPayload,
  type RealtimeEvent,
  type SaveSettingsInput,
  type TranscriptMetadata
} from "../shared/types";

let mainWindow: BrowserWindowType | null = null;
let captionWindow: BrowserWindowType | null = null;
let asrSession: RealtimeAsrSession | null = null;
let suppressMainActivationUntil = 0;
let pendingActivateTimer: NodeJS.Timeout | null = null;
let runtimeStats: AsrRuntimeStats = { ...DEFAULT_RUNTIME_STATS };
let currentAsrSampleRate = 16_000;
let lastStatsSentAt = 0;
let pendingCaptionSettingsTimer: NodeJS.Timeout | null = null;
let captionWindowLoaded = false;
let lastCaptionPayload: CaptionWindowPayload | null = null;

function createMainWindow(): BrowserWindowType {
  mainWindow = new BrowserWindow({
    width: 940,
    height: 680,
    minWidth: 760,
    minHeight: 520,
    title: "LectureCaption",
    backgroundColor: "#f5f7fb",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }

  mainWindow.on("close", () => {
    shutdownActiveSession("main-window-close");
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  return mainWindow;
}

function showMainWindow(): void {
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : createMainWindow();
  app.show();

  if (window.isMinimized()) {
    window.restore();
  }

  window.show();
  window.focus();
}

function isCursorInsideCaptionWindow(): boolean {
  if (!captionWindow || captionWindow.isDestroyed() || !captionWindow.isVisible()) {
    return false;
  }

  const point = screen.getCursorScreenPoint();
  const bounds = captionWindow.getBounds();
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height
  );
}

function suppressMainActivation(milliseconds = 1_200): void {
  suppressMainActivationUntil = Math.max(suppressMainActivationUntil, Date.now() + milliseconds);
}

function shouldSuppressMainActivation(): boolean {
  return Date.now() < suppressMainActivationUntil || isCursorInsideCaptionWindow();
}

function scheduleMainWindowActivation(): void {
  if (pendingActivateTimer) {
    clearTimeout(pendingActivateTimer);
  }

  pendingActivateTimer = setTimeout(() => {
    pendingActivateTimer = null;
    if (!shouldSuppressMainActivation()) {
      showMainWindow();
    }
  }, 80);
}

async function createCaptionWindow(): Promise<BrowserWindowType> {
  if (captionWindow && !captionWindow.isDestroyed()) {
    return captionWindow;
  }

  captionWindowLoaded = false;
  const settings = await loadSettings();
  const bounds = resolveCaptionWindowBounds(settings.captionWindow);
  captionWindow = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    resizable: true,
    minWidth: 360,
    minHeight: 72,
    movable: true,
    focusable: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: true,
    title: "LectureCaption 字幕",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  captionWindow.setAlwaysOnTop(true, "status");
  captionWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  captionWindow.on("move", () => {
    suppressMainActivation();
    scheduleCaptionWindowSettingsSave();
  });
  captionWindow.on("resize", () => {
    scheduleCaptionWindowSettingsSave();
  });
  captionWindow.on("close", () => {
    persistCaptionWindowSettings();
  });
  captionWindow.on("closed", () => {
    captionWindow = null;
    captionWindowLoaded = false;
  });
  captionWindow.webContents.on("did-finish-load", () => {
    captionWindowLoaded = true;
    if (lastCaptionPayload) {
      captionWindow?.webContents.send("caption-window:update", lastCaptionPayload);
    }
  });

  const route = "#/caption";
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void captionWindow.loadURL(`${process.env.ELECTRON_RENDERER_URL}${route}`);
  } else {
    void captionWindow.loadFile(join(__dirname, "../renderer/index.html"), { hash: "/caption" });
  }

  return captionWindow;
}

async function updateCaptionWindow(payload: CaptionWindowPayload): Promise<void> {
  const settings = await loadSettings();
  lastCaptionPayload = {
    ...payload,
    settings: payload.settings ?? settings.captionWindow
  };
  const window = await createCaptionWindow();
  if (!window.isVisible()) {
    window.showInactive();
  }

  if (captionWindowLoaded) {
    window.webContents.send("caption-window:update", lastCaptionPayload);
  }
}

function registerIpc(): void {
  ipcMain.handle("settings:load", (event) => {
    assertMainSender(event);
    return loadSettings();
  });
  ipcMain.handle("settings:save", (event, input: SaveSettingsInput) => {
    assertMainSender(event);
    return saveSettings(sanitizeSettingsInput(input));
  });
  ipcMain.handle("asr:start", async (event, config: AsrSessionConfig) => {
    assertMainSender(event);
    const safeConfig = sanitizeAsrConfig(config);
    const sessionId = randomUUID();
    void logEvent("asr.start", {
      model: safeConfig.model,
      usesMockASR: safeConfig.usesMockASR,
      hotwordCount: safeConfig.hotwords.length
    });
    asrSession?.abort();
    currentAsrSampleRate = safeConfig.sampleRate;
    setRuntimeStats(
      {
        ...DEFAULT_RUNTIME_STATS,
        connectionState: "connecting",
        sessionStartedAt: Date.now()
      },
      true
    );
    const session = createAsrSession({
      sessionId,
      apiKey: safeConfig.usesMockASR ? "" : await loadAPIKey(),
      config: safeConfig,
      emit: (asrEvent) => emitAsrEvent(sessionId, asrEvent)
    });
    asrSession = session;
    await session.open();
    if (asrSession?.sessionId !== sessionId) {
      throw new Error("ASR session cancelled");
    }
    return sessionId;
  });
  ipcMain.on("asr:audio", (event, frame: unknown) => {
    if (!isMainSender(event) || !asrSession) {
      return;
    }
    const audioFrame = toBuffer(frame);
    if (audioFrame && isExpectedAudioFrame(audioFrame)) {
      asrSession.pushAudio(audioFrame);
      recordAudioFrame(audioFrame.byteLength);
    }
  });
  ipcMain.handle("asr:finish", async (event) => {
    assertMainSender(event);
    const session = asrSession;
    asrSession = null;
    setRuntimeStats({ connectionState: "closing" }, true);
    void logEvent("asr.finish");
    await session?.finish();
    setRuntimeStats({ connectionState: "closed" }, true);
  });
  ipcMain.handle("asr:abort", (event) => {
    assertMainSender(event);
    asrSession?.abort();
    asrSession = null;
    setRuntimeStats({ connectionState: "closed" }, true);
    void logEvent("asr.abort");
  });
  ipcMain.handle("transcript:start", async (event, metadata: TranscriptMetadata) => {
    assertMainSender(event);
    const filePath = await startTranscript(metadata);
    void logEvent("transcript.created", {
      fileName: filePath.split("/").at(-1),
      audioSourceKind: metadata.audioSourceKind
    });
    void indexTranscript(filePath, metadata);
    return filePath;
  });
  ipcMain.handle("transcript:append", (event, filePath: string, segment) => {
    assertMainSender(event);
    return appendTranscript(assertTranscriptPath(filePath), segment);
  });
  ipcMain.handle("transcript:finish", async (event) => {
    assertMainSender(event);
    await finishTranscript();
  });
  ipcMain.handle("transcript:open", async (event, filePath: string) => {
    assertMainSender(event);
    const result = await shell.openPath(assertTranscriptPath(filePath));
    if (result) {
      throw new Error(result);
    }
  });
  ipcMain.handle("transcript:show-in-folder", (event, filePath: string) => {
    assertMainSender(event);
    shell.showItemInFolder(assertTranscriptPath(filePath));
  });
  ipcMain.handle("transcript:refine", async (event, filePath: string) => {
    assertMainSender(event);
    const safePath = assertTranscriptPath(filePath);
    const [markdown, settings] = await Promise.all([readTranscript(safePath), loadSettings()]);
    const apiKey = settings.allowRemoteTextProcessing ? await loadAPIKey().catch(() => "") : "";
    const refinedText = await refineTranscriptWithModel(markdown, parseHotwords(settings.hotwords), apiKey);
    await appendRefinedTranscript(safePath, refinedText);
    void logEvent("transcript.refined", { fileName: safePath.split("/").at(-1), remote: Boolean(apiKey) });
    return { filePath: safePath, refinedText };
  });
  ipcMain.handle("transcript:summarize", async (event, filePath: string) => {
    assertMainSender(event);
    const safePath = assertTranscriptPath(filePath);
    const [markdown, settings] = await Promise.all([readTranscript(safePath), loadSettings()]);
    const apiKey = settings.allowRemoteTextProcessing ? await loadAPIKey().catch(() => "") : "";
    const summaryText = await summarizeTranscriptWithModel(markdown, parseHotwords(settings.hotwords), apiKey);
    await appendSummaryTranscript(safePath, summaryText);
    await updateHistorySummary(safePath, summaryText);
    void logEvent("transcript.summarized", { fileName: safePath.split("/").at(-1), remote: Boolean(apiKey) });
    return { filePath: safePath, summaryText };
  });
  ipcMain.handle("history:list", (event) => {
    assertMainSender(event);
    return listHistory();
  });
  ipcMain.handle("history:search", (event, query: string) => {
    assertMainSender(event);
    return listHistory(typeof query === "string" ? query : "");
  });
  ipcMain.handle("history:rename", (event, id: string, title: string) => {
    assertMainSender(event);
    return renameHistorySession(String(id), String(title));
  });
  ipcMain.handle("history:tag", (event, id: string, tags: string[]) => {
    assertMainSender(event);
    return tagHistorySession(String(id), Array.isArray(tags) ? tags : []);
  });
  ipcMain.handle("history:delete", (event, id: string, deleteFile: boolean) => {
    assertMainSender(event);
    return deleteHistorySession(String(id), Boolean(deleteFile));
  });
  ipcMain.handle("history:open", async (event, filePath: string) => {
    assertMainSender(event);
    const result = await shell.openPath(assertTranscriptPath(filePath));
    if (result) {
      throw new Error(result);
    }
  });
  ipcMain.handle("history:show-in-folder", (event, filePath: string) => {
    assertMainSender(event);
    shell.showItemInFolder(assertTranscriptPath(filePath));
  });
  ipcMain.handle("logs:open-folder", (event) => {
    assertMainSender(event);
    return openLogsDirectory();
  });
  ipcMain.handle("caption-window:show", (event, payload: CaptionWindowPayload) => {
    assertMainSender(event);
    return updateCaptionWindow(payload);
  });
  ipcMain.handle("caption-window:update", (event, payload: CaptionWindowPayload) => {
    assertMainSender(event);
    return updateCaptionWindow(payload);
  });
  ipcMain.handle("caption-window:hide", (event) => {
    assertMainSender(event);
    captionWindow?.hide();
  });
  ipcMain.on("caption-window:interaction", (event) => {
    if (!isCaptionSender(event)) {
      return;
    }
    suppressMainActivation();
  });
  ipcMain.on("caption-window:drag-by", (event, delta: unknown) => {
    if (!isCaptionSender(event)) {
      return;
    }
    suppressMainActivation();
    const offset = parseDragDelta(delta);
    if (!offset || !captionWindow || captionWindow.isDestroyed()) {
      return;
    }

    const bounds = captionWindow.getBounds();
    captionWindow.setBounds(clampCaptionBounds({
      ...bounds,
      x: Math.round(bounds.x + offset.x),
      y: Math.round(bounds.y + offset.y)
    }));
    scheduleCaptionWindowSettingsSave();
  });
}

function emitAsrEvent(sessionId: string, event: RealtimeEvent): void {
  if (asrSession?.sessionId !== sessionId) {
    return;
  }

  const eventWithSession = { ...event, sessionId } satisfies RealtimeEvent;
  const now = Date.now();
  const patch: Partial<AsrRuntimeStats> = {
    lastEventReceivedAt: now
  };

  if (eventWithSession.kind === "started") {
    patch.connectionState = "connected";
    void logEvent("asr.started");
  } else if (eventWithSession.kind === "partial") {
    patch.partialCount = runtimeStats.partialCount + 1;
  } else if (eventWithSession.kind === "final") {
    patch.finalCount = runtimeStats.finalCount + 1;
    void logEvent("asr.final", { finalCount: patch.finalCount });
  } else if (eventWithSession.kind === "finished") {
    patch.connectionState = "closed";
    void logEvent("asr.finished");
  } else if (eventWithSession.kind === "failed" || eventWithSession.kind === "error") {
    patch.connectionState = eventWithSession.kind === "failed" ? "failed" : runtimeStats.connectionState;
    patch.errorCount = runtimeStats.errorCount + 1;
    patch.lastError = eventWithSession.message;
    void logEvent("asr.error", { code: eventWithSession.kind === "failed" ? eventWithSession.code : eventWithSession.code ?? "error" });
  }

  mainWindow?.webContents.send("asr:event", eventWithSession);
  setRuntimeStats(patch, true);
}

function recordAudioFrame(byteLength: number): void {
  const now = Date.now();
  setRuntimeStats(
    {
      lastAudioSentAt: now,
      sentFrameCount: runtimeStats.sentFrameCount + 1,
      sentBytes: runtimeStats.sentBytes + byteLength
    },
    now - lastStatsSentAt > 500
  );
}

function setRuntimeStats(patch: Partial<AsrRuntimeStats>, shouldEmit: boolean): void {
  runtimeStats = {
    ...runtimeStats,
    ...patch
  };

  if (!shouldEmit) {
    return;
  }

  lastStatsSentAt = Date.now();
  mainWindow?.webContents.send("asr:event", {
    kind: "stats",
    sessionId: asrSession?.sessionId,
    stats: runtimeStats
  } satisfies RealtimeEvent);
}

app.whenReady().then(() => {
  registerIpc();
  createMainWindow();
  void logEvent("app.ready");
  screen.on("display-added", ensureCaptionWindowVisible);
  screen.on("display-removed", ensureCaptionWindowVisible);
  screen.on("display-metrics-changed", ensureCaptionWindowVisible);

  app.on("activate", () => {
    if (shouldSuppressMainActivation()) {
      return;
    }

    scheduleMainWindowActivation();
  });
});

app.on("window-all-closed", () => {
  asrSession?.abort();
  asrSession = null;

  if (process.platform !== "darwin") {
    app.quit();
  }
});

function resolveCaptionWindowBounds(settings: {
  x: number | null;
  y: number | null;
  width: number;
  height: number;
}): Rectangle {
  const display = screen.getPrimaryDisplay().workArea;
  const defaultBounds = {
    width: settings.width,
    height: settings.height,
    x: Math.round(display.x + (display.width - settings.width) / 2),
    y: Math.round(display.y + display.height - settings.height - 64)
  };

  if (settings.x === null || settings.y === null) {
    return defaultBounds;
  }

  const savedBounds = {
    x: settings.x,
    y: settings.y,
    width: settings.width,
    height: settings.height
  };

  return isVisibleOnAnyDisplay(savedBounds) ? savedBounds : defaultBounds;
}

function isVisibleOnAnyDisplay(bounds: Rectangle): boolean {
  return screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    return (
      bounds.x + bounds.width > area.x &&
      bounds.x < area.x + area.width &&
      bounds.y + bounds.height > area.y &&
      bounds.y < area.y + area.height
    );
  });
}

function scheduleCaptionWindowSettingsSave(): void {
  if (pendingCaptionSettingsTimer) {
    clearTimeout(pendingCaptionSettingsTimer);
  }

  pendingCaptionSettingsTimer = setTimeout(() => {
    pendingCaptionSettingsTimer = null;
    persistCaptionWindowSettings();
  }, 300);
}

function persistCaptionWindowSettings(): void {
  if (!captionWindow || captionWindow.isDestroyed()) {
    return;
  }

  const bounds = captionWindow.getBounds();
  void updateCaptionWindowSettings({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height
  }).catch((error: unknown) => {
    void logEvent("caption_window.settings_failed", {
      error: error instanceof Error ? error.message : String(error)
    });
  });
}

function shutdownActiveSession(reason: string): void {
  asrSession?.abort();
  asrSession = null;
  setRuntimeStats({ connectionState: "closed" }, true);
  captionWindow?.hide();
  void logEvent("session.shutdown", { reason });
}

function assertMainSender(event: IpcMainInvokeEvent | IpcMainEvent): void {
  if (!isMainSender(event)) {
    throw new Error("IPC 来源无权限执行该操作");
  }
}

function isMainSender(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);
}

function isCaptionSender(event: IpcMainEvent): boolean {
  return Boolean(captionWindow && !captionWindow.isDestroyed() && event.sender === captionWindow.webContents);
}

function sanitizeAsrConfig(config: AsrSessionConfig): AsrSessionConfig {
  return {
    model: config.model === DEFAULT_SETTINGS.selectedModel ? config.model : DEFAULT_SETTINGS.selectedModel,
    usesMockASR: Boolean(config.usesMockASR),
    sampleRate: clampNumber(config.sampleRate, 8_000, 48_000, DEFAULT_SETTINGS.configuration.targetSampleRate),
    maxSentenceSilence: clampNumber(
      config.maxSentenceSilence,
      300,
      2_000,
      DEFAULT_SETTINGS.configuration.maxSentenceSilence
    ),
    languageHint: sanitizeLanguageHint(config.languageHint),
    hotwords: normalizeHotwords(config.hotwords)
  };
}

function sanitizeSettingsInput(input: SaveSettingsInput): SaveSettingsInput {
  return {
    selectedModel: input.selectedModel === DEFAULT_SETTINGS.selectedModel ? input.selectedModel : DEFAULT_SETTINGS.selectedModel,
    usesMockASR: Boolean(input.usesMockASR),
    audioInputDeviceId: typeof input.audioInputDeviceId === "string" ? input.audioInputDeviceId : "",
    audioSourceKind: input.audioSourceKind === "system" ? "system" : "microphone",
    configuration: {
      targetSampleRate: clampNumber(
        input.configuration?.targetSampleRate,
        8_000,
        48_000,
        DEFAULT_SETTINGS.configuration.targetSampleRate
      ),
      maxSentenceSilence: clampNumber(
        input.configuration?.maxSentenceSilence,
        300,
        2_000,
        DEFAULT_SETTINGS.configuration.maxSentenceSilence
      ),
      languageHint: sanitizeLanguageHint(input.configuration?.languageHint)
    },
    captionWindow: input.captionWindow,
    hotwords: normalizeHotwords(parseHotwords(typeof input.hotwords === "string" ? input.hotwords : "").join("\n")).join("\n"),
    allowRemoteTextProcessing: Boolean(input.allowRemoteTextProcessing),
    apiKey: typeof input.apiKey === "string" ? input.apiKey : undefined,
    clearApiKey: Boolean(input.clearApiKey)
  };
}

function normalizeHotwords(hotwords: unknown): string[] {
  const source = Array.isArray(hotwords) ? hotwords.join("\n") : typeof hotwords === "string" ? hotwords : "";
  return parseHotwords(source)
    .slice(0, 200)
    .map((word) => word.slice(0, 64));
}

function sanitizeLanguageHint(value: unknown): string {
  return value === "en" || value === "ja" || value === "zh" ? value : DEFAULT_SETTINGS.configuration.languageHint;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function isExpectedAudioFrame(frame: Buffer): boolean {
  const expectedBytes = Math.max(1, Math.floor(currentAsrSampleRate / 10)) * 2;
  return frame.byteLength === expectedBytes;
}

function ensureCaptionWindowVisible(): void {
  if (!captionWindow || captionWindow.isDestroyed()) {
    return;
  }

  captionWindow.setBounds(clampCaptionBounds(captionWindow.getBounds()));
}

function clampCaptionBounds(bounds: Rectangle): Rectangle {
  const display = screen.getDisplayMatching(bounds).workArea;
  const width = Math.min(bounds.width, display.width);
  const height = Math.min(bounds.height, display.height);
  return {
    width,
    height,
    x: clampNumber(bounds.x, display.x, display.x + display.width - width, display.x),
    y: clampNumber(bounds.y, display.y, display.y + display.height - height, display.y)
  };
}

function toBuffer(frame: unknown): Buffer | null {
  if (Buffer.isBuffer(frame)) {
    return frame;
  }

  if (frame instanceof ArrayBuffer) {
    return Buffer.from(frame);
  }

  if (ArrayBuffer.isView(frame)) {
    return Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
  }

  return null;
}

function parseDragDelta(delta: unknown): { x: number; y: number } | null {
  if (typeof delta !== "object" || delta === null) {
    return null;
  }

  const maybeDelta = delta as { x?: unknown; y?: unknown };
  if (typeof maybeDelta.x !== "number" || typeof maybeDelta.y !== "number") {
    return null;
  }

  if (!Number.isFinite(maybeDelta.x) || !Number.isFinite(maybeDelta.y)) {
    return null;
  }

  return { x: maybeDelta.x, y: maybeDelta.y };
}
