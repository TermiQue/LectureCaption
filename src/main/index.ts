import { app, BrowserWindow, ipcMain, screen, type BrowserWindow as BrowserWindowType } from "electron";
import { join } from "node:path";
import { createAsrSession, type RealtimeAsrSession } from "./fun-asr";
import { loadAPIKey, loadSettings, saveSettings } from "./settings-store";
import { appendTranscript, finishTranscript, startTranscript } from "./transcript";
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

function createCaptionWindow(): BrowserWindowType {
  if (captionWindow && !captionWindow.isDestroyed()) {
    return captionWindow;
  }

  const display = screen.getPrimaryDisplay().workArea;
  const width = 820;
  const height = 118;
  captionWindow = new BrowserWindow({
    width,
    height,
    x: Math.round(display.x + (display.width - width) / 2),
    y: Math.round(display.y + 64),
    frame: false,
    transparent: true,
    resizable: false,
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

function updateCaptionWindow(payload: CaptionWindowPayload): void {
  const window = createCaptionWindow();
  if (!window.isVisible()) {
    window.showInactive();
  }

  window.webContents.send("caption-window:update", payload);
}

function registerIpc(): void {
  ipcMain.handle("settings:load", () => loadSettings());
  ipcMain.handle("settings:save", (_event, input: SaveSettingsInput) => saveSettings(input));
  ipcMain.handle("asr:start", async (_event, config: AsrSessionConfig) => {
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
    await session?.finish();
  });
  ipcMain.handle("asr:abort", () => {
    asrSession?.abort();
    asrSession = null;
    setRuntimeStats({ connectionState: "closed" }, true);
  });
  ipcMain.handle("transcript:start", (_event, metadata: TranscriptMetadata) => startTranscript(metadata));
  ipcMain.handle("transcript:append", (_event, filePath: string, segment) => appendTranscript(filePath, segment));
  ipcMain.handle("transcript:finish", () => finishTranscript());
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
  });
}

function emitAsrEvent(event: RealtimeEvent): void {
  const now = Date.now();
  const patch: Partial<AsrRuntimeStats> = {
    lastEventReceivedAt: now
  };

  if (event.kind === "started") {
    patch.connectionState = "connected";
  } else if (event.kind === "partial") {
    patch.partialCount = runtimeStats.partialCount + 1;
  } else if (event.kind === "final") {
    patch.finalCount = runtimeStats.finalCount + 1;
  } else if (event.kind === "finished") {
    patch.connectionState = "closed";
  } else if (event.kind === "failed" || event.kind === "error") {
    patch.connectionState = event.kind === "failed" ? "failed" : runtimeStats.connectionState;
    patch.errorCount = runtimeStats.errorCount + 1;
    patch.lastError = event.message;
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
