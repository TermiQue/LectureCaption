import {
  app,
  BrowserWindow,
  ipcMain,
  screen,
  shell,
  type BrowserWindow as BrowserWindowType,
  type Rectangle
} from "electron";
import { join } from "node:path";
import { createAsrSession, type RealtimeAsrSession } from "./fun-asr";
import { loadAPIKey, loadSettings, saveSettings, updateCaptionWindowSettings } from "./settings-store";
import {
  appendRefinedTranscript,
  appendSummaryTranscript,
  appendTranscript,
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
      sandbox: false
    }
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }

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
      sandbox: false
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
  const window = await createCaptionWindow();
  if (!window.isVisible()) {
    window.showInactive();
  }

  window.webContents.send("caption-window:update", payload);
}

function registerIpc(): void {
  ipcMain.handle("settings:load", () => loadSettings());
  ipcMain.handle("settings:save", (_event, input: SaveSettingsInput) => saveSettings(input));
  ipcMain.handle("asr:start", async (_event, config: AsrSessionConfig) => {
    void logEvent("asr.start", {
      model: config.model,
      usesMockASR: config.usesMockASR,
      hotwordCount: config.hotwords.length
    });
    asrSession?.abort();
    currentAsrSampleRate = config.sampleRate;
    setRuntimeStats(
      {
        ...DEFAULT_RUNTIME_STATS,
        connectionState: "connecting",
        sessionStartedAt: Date.now()
      },
      true
    );
    asrSession = createAsrSession({
      apiKey: config.usesMockASR ? "" : await loadAPIKey(),
      config,
      emit: emitAsrEvent
    });
    await asrSession.open();
  });
  ipcMain.on("asr:audio", (_event, frame: unknown) => {
    const audioFrame = toBuffer(frame);
    if (audioFrame) {
      asrSession?.pushAudio(audioFrame);
      recordAudioFrame(audioFrame.byteLength);
    }
  });
  ipcMain.handle("asr:finish", async () => {
    const session = asrSession;
    asrSession = null;
    setRuntimeStats({ connectionState: "closing" }, true);
    void logEvent("asr.finish");
    await session?.finish();
  });
  ipcMain.handle("asr:abort", () => {
    asrSession?.abort();
    asrSession = null;
    setRuntimeStats({ connectionState: "closed" }, true);
    void logEvent("asr.abort");
  });
  ipcMain.handle("transcript:start", async (_event, metadata: TranscriptMetadata) => {
    const filePath = await startTranscript(metadata);
    void logEvent("transcript.created", {
      fileName: filePath.split("/").at(-1),
      audioSourceKind: metadata.audioSourceKind
    });
    void indexTranscript(filePath, metadata);
    return filePath;
  });
  ipcMain.handle("transcript:append", (_event, filePath: string, segment) => appendTranscript(filePath, segment));
  ipcMain.handle("transcript:finish", () => finishTranscript());
  ipcMain.handle("transcript:open", async (_event, filePath: string) => {
    const result = await shell.openPath(filePath);
    if (result) {
      throw new Error(result);
    }
  });
  ipcMain.handle("transcript:show-in-folder", (_event, filePath: string) => {
    shell.showItemInFolder(filePath);
  });
  ipcMain.handle("transcript:refine", async (_event, filePath: string) => {
    const [markdown, settings] = await Promise.all([readTranscript(filePath), loadSettings()]);
    const refinedText = await refineTranscriptWithModel(markdown, parseHotwords(settings.hotwords), await loadAPIKey().catch(() => ""));
    await appendRefinedTranscript(filePath, refinedText);
    void logEvent("transcript.refined", { fileName: filePath.split("/").at(-1) });
    return { filePath, refinedText };
  });
  ipcMain.handle("transcript:summarize", async (_event, filePath: string) => {
    const [markdown, settings] = await Promise.all([readTranscript(filePath), loadSettings()]);
    const summaryText = await summarizeTranscriptWithModel(markdown, parseHotwords(settings.hotwords), await loadAPIKey().catch(() => ""));
    await appendSummaryTranscript(filePath, summaryText);
    await updateHistorySummary(filePath, summaryText);
    void logEvent("transcript.summarized", { fileName: filePath.split("/").at(-1) });
    return { filePath, summaryText };
  });
  ipcMain.handle("history:list", () => listHistory());
  ipcMain.handle("history:search", (_event, query: string) => listHistory(query));
  ipcMain.handle("history:rename", (_event, id: string, title: string) => renameHistorySession(id, title));
  ipcMain.handle("history:tag", (_event, id: string, tags: string[]) => tagHistorySession(id, tags));
  ipcMain.handle("history:delete", (_event, id: string, deleteFile: boolean) => deleteHistorySession(id, deleteFile));
  ipcMain.handle("history:open", async (_event, filePath: string) => {
    const result = await shell.openPath(filePath);
    if (result) {
      throw new Error(result);
    }
  });
  ipcMain.handle("history:show-in-folder", (_event, filePath: string) => {
    shell.showItemInFolder(filePath);
  });
  ipcMain.handle("logs:open-folder", () => openLogsDirectory());
  ipcMain.handle("caption-window:show", (_event, payload: CaptionWindowPayload) => updateCaptionWindow(payload));
  ipcMain.handle("caption-window:update", (_event, payload: CaptionWindowPayload) => updateCaptionWindow(payload));
  ipcMain.handle("caption-window:hide", () => {
    captionWindow?.hide();
  });
  ipcMain.on("caption-window:interaction", () => {
    suppressMainActivation();
  });
  ipcMain.on("caption-window:drag-by", (_event, delta: unknown) => {
    suppressMainActivation();
    const offset = parseDragDelta(delta);
    if (!offset || !captionWindow || captionWindow.isDestroyed()) {
      return;
    }

    const bounds = captionWindow.getBounds();
    captionWindow.setBounds({
      ...bounds,
      x: Math.round(bounds.x + offset.x),
      y: Math.round(bounds.y + offset.y)
    });
    scheduleCaptionWindowSettingsSave();
  });
}

function emitAsrEvent(event: RealtimeEvent): void {
  const now = Date.now();
  const patch: Partial<AsrRuntimeStats> = {
    lastEventReceivedAt: now
  };

  if (event.kind === "started") {
    patch.connectionState = "connected";
    void logEvent("asr.started");
  } else if (event.kind === "partial") {
    patch.partialCount = runtimeStats.partialCount + 1;
  } else if (event.kind === "final") {
    patch.finalCount = runtimeStats.finalCount + 1;
    void logEvent("asr.final", { finalCount: patch.finalCount });
  } else if (event.kind === "finished") {
    patch.connectionState = "closed";
    void logEvent("asr.finished");
  } else if (event.kind === "failed" || event.kind === "error") {
    patch.connectionState = event.kind === "failed" ? "failed" : runtimeStats.connectionState;
    patch.errorCount = runtimeStats.errorCount + 1;
    patch.lastError = event.message;
    void logEvent("asr.error", { code: event.kind === "failed" ? event.code : event.code ?? "error" });
  }

  mainWindow?.webContents.send("asr:event", event);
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
  mainWindow?.webContents.send("asr:event", { kind: "stats", stats: runtimeStats } satisfies RealtimeEvent);
}

app.whenReady().then(() => {
  registerIpc();
  createMainWindow();
  void logEvent("app.ready");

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
