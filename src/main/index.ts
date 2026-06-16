import { app, BrowserWindow, ipcMain, screen, type BrowserWindow as BrowserWindowType } from "electron";
import { join } from "node:path";
import { createAsrSession, type RealtimeAsrSession } from "./fun-asr";
import { loadAPIKey, loadSettings, saveSettings } from "./settings-store";
import { appendTranscript, finishTranscript, startTranscript } from "./transcript";
import type { AsrSessionConfig, CaptionWindowPayload, SaveSettingsInput, TranscriptMetadata } from "../shared/types";

let mainWindow: BrowserWindowType | null = null;
let captionWindow: BrowserWindowType | null = null;
let asrSession: RealtimeAsrSession | null = null;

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
    asrSession = createAsrSession({
      apiKey: config.usesMockASR ? "" : await loadAPIKey(),
      config,
      emit: (event) => {
        mainWindow?.webContents.send("asr:event", event);
      }
    });
    await asrSession.open();
  });
  ipcMain.on("asr:audio", (_event, frame: unknown) => {
    const audioFrame = toBuffer(frame);
    if (audioFrame) {
      asrSession?.pushAudio(audioFrame);
    }
  });
  ipcMain.handle("asr:finish", async () => {
    const session = asrSession;
    asrSession = null;
    await session?.finish();
  });
  ipcMain.handle("asr:abort", () => {
    asrSession?.abort();
    asrSession = null;
  });
  ipcMain.handle("transcript:start", (_event, metadata: TranscriptMetadata) => startTranscript(metadata));
  ipcMain.handle("transcript:append", (_event, filePath: string, segment) => appendTranscript(filePath, segment));
  ipcMain.handle("transcript:finish", () => finishTranscript());
  ipcMain.handle("caption-window:show", (_event, payload: CaptionWindowPayload) => updateCaptionWindow(payload));
  ipcMain.handle("caption-window:update", (_event, payload: CaptionWindowPayload) => updateCaptionWindow(payload));
  ipcMain.handle("caption-window:hide", () => {
    captionWindow?.hide();
  });
}

app.whenReady().then(() => {
  registerIpc();
  createMainWindow();

  app.on("activate", () => {
    if (isCursorInsideCaptionWindow()) {
      return;
    }

    showMainWindow();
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
