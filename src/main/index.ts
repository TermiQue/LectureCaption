import { app, BrowserWindow, ipcMain, screen, type BrowserWindow as BrowserWindowType } from "electron";
import { join } from "node:path";
import { loadSettings, saveSettings } from "./settings-store";
import { transcribe } from "./asr";
import { appendTranscript, finishTranscript, startTranscript } from "./transcript";
import type { CaptionWindowPayload, SaveSettingsInput, TranscriptMetadata, TranscriptionRequest } from "../shared/types";

let mainWindow: BrowserWindowType | null = null;
let captionWindow: BrowserWindowType | null = null;

function createMainWindow(): void {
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
}

function createCaptionWindow(): BrowserWindowType {
  if (captionWindow && !captionWindow.isDestroyed()) {
    return captionWindow;
  }

  const display = screen.getPrimaryDisplay().workArea;
  captionWindow = new BrowserWindow({
    width: 860,
    height: 132,
    x: Math.round(display.x + (display.width - 860) / 2),
    y: Math.round(display.y + display.height - 172),
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    title: "LectureCaption 字幕",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  captionWindow.setAlwaysOnTop(true, "screen-saver");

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
  ipcMain.handle("asr:transcribe", (_event, request: TranscriptionRequest) => transcribe(request));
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
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
