import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  screen,
  shell,
  type BrowserWindow as BrowserWindowType,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type Rectangle
} from "electron";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { createAsrSession, type RealtimeAsrSession } from "./fun-asr";
import { loadAPIKey, loadSettings, saveSettings, updateCaptionWindowSettings } from "./settings-store";
import {
  appendAnalysisTranscript,
  appendCustomAnalysisTranscript,
  appendQuestionAnswerTranscript,
  appendRefinedTranscript,
  appendSummaryTranscript,
  appendTranscript,
  assertTranscriptPath,
  finishTranscript,
  readTranscript,
  startTranscript
} from "./transcript";
import { logEvent, openLogsDirectory } from "./logger";
import {
  analyzeTranscriptWithModel,
  askTranscriptWithModel,
  customAnalyzeTranscriptWithModel,
  refineTranscriptWithModel,
  summarizeTranscriptWithModel,
  suggestHotwordsWithModel
} from "./text-refine";
import { parseHotwords } from "../shared/hotwords";
import { mergeHotwords, type HotwordGroup } from "../shared/hotword-library";
import {
  deleteHistorySession,
  indexTranscript,
  listHistory,
  renameHistorySession,
  tagHistorySession,
  updateHistoryAudio,
  updateHistorySummary
} from "./history-store";
import { openAudioPath, saveLivePcmRecording, showAudioInFolder } from "./audio-archive";
import { transcribeFile } from "./file-transcribe";
import {
  deleteHotwordGroup,
  getActiveHotwords,
  getActiveHotwordGroupNames,
  listHotwordGroups,
  saveHotwordGroup,
  setActiveHotwordGroups
} from "./hotword-store";
import {
  DEFAULT_RUNTIME_STATS,
  DEFAULT_SETTINGS,
  type AsrRuntimeStats,
  type AsrSessionConfig,
  type CaptionWindowPayload,
  type FileTranscribeInput,
  type FileTranscribeProgress,
  type RealtimeEvent,
  type SaveSettingsInput,
  type TranscriptAnalysisDimension,
  type TranscriptAskMessage,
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
let activeFileTranscribeAbortController: AbortController | null = null;
const pickedFiles = new Set<string>();

function createMainWindow(): BrowserWindowType {
  mainWindow = new BrowserWindow({
    width: 940,
    height: 680,
    minWidth: 760,
    minHeight: 520,
    title: "LectureCaption",
    backgroundColor: "#f5f7fb",
    autoHideMenuBar: process.platform !== "darwin",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  if (process.platform !== "darwin") {
    mainWindow.setMenu(null);
    mainWindow.setMenuBarVisibility(false);
  }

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
  if (process.platform === "darwin") {
    app.show();
  }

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
    safeConfig.hotwords = normalizeHotwords(mergeHotwords(safeConfig.hotwords, await getActiveHotwords()).join("\n"));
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
    setRuntimeStats({ connectionState: "closing" }, true);
    void logEvent("asr.finish");
    try {
      await session?.finish();
    } finally {
      if (asrSession === session) {
        asrSession = null;
      }
      setRuntimeStats({ connectionState: "closed" }, true);
    }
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
    const activeGroupNames = await getActiveHotwordGroupNames();
    const allHotwords = mergeHotwords(parseHotwords(await loadSettings().then((settings) => settings.hotwords)), await getActiveHotwords());
    const safeMetadata: TranscriptMetadata = {
      ...metadata,
      source: metadata.source === "file" ? "file" : "live",
      hotwordCount: allHotwords.length || metadata.hotwordCount,
      activeHotwordGroups: activeGroupNames
    };
    const filePath = await startTranscript(safeMetadata);
    void logEvent("transcript.created", {
      fileName: basename(filePath),
      audioSourceKind: safeMetadata.audioSourceKind
    });
    void indexTranscript(filePath, safeMetadata);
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
  ipcMain.handle("transcript:refine", async (event, filePath: string, useRemote: boolean) => {
    assertMainSender(event);
    const safePath = assertTranscriptPath(filePath);
    const [markdown, settings] = await Promise.all([readTranscript(safePath), loadSettings()]);
    const hotwords = mergeHotwords(parseHotwords(settings.hotwords), await getActiveHotwords());
    const apiKey = useRemote && settings.allowRemoteTextProcessing ? await loadAPIKey().catch(() => "") : "";
    const refinedText = await refineTranscriptWithModel(markdown, hotwords, apiKey);
    await appendRefinedTranscript(safePath, refinedText);
    void logEvent("transcript.refined", { fileName: basename(safePath), remote: Boolean(apiKey) });
    return { filePath: safePath, refinedText };
  });
  ipcMain.handle("transcript:summarize", async (event, filePath: string, useRemote: boolean) => {
    assertMainSender(event);
    const safePath = assertTranscriptPath(filePath);
    const [markdown, settings] = await Promise.all([readTranscript(safePath), loadSettings()]);
    const hotwords = mergeHotwords(parseHotwords(settings.hotwords), await getActiveHotwords());
    const apiKey = useRemote && settings.allowRemoteTextProcessing ? await loadAPIKey().catch(() => "") : "";
    const summaryText = await summarizeTranscriptWithModel(markdown, hotwords, apiKey);
    await appendSummaryTranscript(safePath, summaryText);
    await updateHistorySummary(safePath, summaryText);
    void logEvent("transcript.summarized", { fileName: basename(safePath), remote: Boolean(apiKey) });
    return { filePath: safePath, summaryText };
  });
  ipcMain.handle("transcript:analyze", async (event, filePath: string, dimension: TranscriptAnalysisDimension, useRemote: boolean) => {
    assertMainSender(event);
    const safePath = assertTranscriptPath(filePath);
    const [markdown, settings] = await Promise.all([readTranscript(safePath), loadSettings()]);
    const hotwords = mergeHotwords(parseHotwords(settings.hotwords), await getActiveHotwords());
    const apiKey = useRemote && settings.allowRemoteTextProcessing ? await loadAPIKey().catch(() => "") : "";
    const title = analysisTitle(dimension);
    const content = await analyzeTranscriptWithModel(markdown, sanitizeAnalysisDimension(dimension), hotwords, apiKey);
    await appendAnalysisTranscript(safePath, title, content);
    void logEvent("transcript.analyzed", { fileName: basename(safePath), dimension, remote: Boolean(apiKey) });
    return { filePath: safePath, title, content };
  });
  ipcMain.handle("transcript:custom-analyze", async (event, filePath: string, prompt: string, useRemote: boolean) => {
    assertMainSender(event);
    const safePath = assertTranscriptPath(filePath);
    const safePrompt = typeof prompt === "string" ? prompt.trim().slice(0, 4_000) : "";
    if (!safePrompt) {
      throw new Error("请输入自定义分析 Prompt");
    }

    const [markdown, settings] = await Promise.all([readTranscript(safePath), loadSettings()]);
    const hotwords = mergeHotwords(parseHotwords(settings.hotwords), await getActiveHotwords());
    const apiKey = useRemote && settings.allowRemoteTextProcessing ? await loadAPIKey().catch(() => "") : "";
    const content = await customAnalyzeTranscriptWithModel(markdown, safePrompt, hotwords, apiKey);
    await appendCustomAnalysisTranscript(safePath, safePrompt, content);
    void logEvent("transcript.custom_analyzed", { fileName: basename(safePath), remote: Boolean(apiKey) });
    return { filePath: safePath, title: "自定义分析", content };
  });
  ipcMain.handle(
    "transcript:ask",
    async (event, filePath: string, question: string, history: TranscriptAskMessage[], useRemote: boolean) => {
      assertMainSender(event);
      const safePath = assertTranscriptPath(filePath);
      const safeQuestion = typeof question === "string" ? question.trim().slice(0, 2_000) : "";
      if (!safeQuestion) {
        throw new Error("请输入问题");
      }

      const [markdown, settings] = await Promise.all([readTranscript(safePath), loadSettings()]);
      const apiKey = useRemote && settings.allowRemoteTextProcessing ? await loadAPIKey().catch(() => "") : "";
      const answer = await askTranscriptWithModel(markdown, safeQuestion, sanitizeAskHistory(history), apiKey);
      await appendQuestionAnswerTranscript(safePath, safeQuestion, answer);
      void logEvent("transcript.asked", { fileName: basename(safePath), remote: Boolean(apiKey) });
      return { filePath: safePath, answer };
    }
  );
  ipcMain.handle("file:pick", async (event) => {
    assertMainSender(event);
    const options: Electron.OpenDialogOptions = {
      title: "选择音频或视频文件",
      properties: ["openFile"],
      filters: [
        { name: "音频和视频", extensions: ["wav", "mp3", "m4a", "aac", "flac", "ogg", "mp4", "mov", "mkv", "webm"] },
        { name: "所有文件", extensions: ["*"] }
      ]
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const filePath = result.filePaths[0];
    pickedFiles.add(filePath);
    const stats = await stat(filePath);
    return { filePath, name: basename(filePath), size: stats.size };
  });
  ipcMain.handle("file:transcribe", async (event, input: FileTranscribeInput) => {
    assertMainSender(event);
    activeFileTranscribeAbortController?.abort();
    const abortController = new AbortController();
    activeFileTranscribeAbortController = abortController;
    const safeInput = sanitizeFileTranscribeInput(input);
    try {
      if (safeInput.sourceFilePath && !pickedFiles.has(safeInput.sourceFilePath)) {
        throw new Error("请先通过导入按钮选择本地文件");
      }

      const settings = await loadSettings();
      const activeGroupNames = await getActiveHotwordGroupNames();
      const allHotwords = mergeHotwords(parseHotwords(settings.hotwords), await getActiveHotwords());
      const emit = (progress: FileTranscribeProgress): void => {
        event.sender.send("file:transcribe-progress", progress);
      };
      const result = await transcribeFile({
        apiKey: await loadAPIKey(),
        sourceFilePath: safeInput.sourceFilePath,
        fileUrl: safeInput.fileUrl,
        configuration: {
          ...settings.configuration,
          languageHint: safeInput.languageHint
        },
        emit,
        signal: abortController.signal
      });
      emit({ taskId: result.taskId, state: "writing", message: "正在写入 Markdown 记录" });
      const metadata: TranscriptMetadata = {
        startedAt: new Date().toISOString(),
        model: "paraformer-v2",
        source: "file",
        audioSource: result.originalFileName || safeInput.fileUrl || "导入文件",
        audioSourceKind: "unknown",
        audioPath: result.audioPath,
        originalFileName: result.originalFileName,
        configuration: {
          ...settings.configuration,
          languageHint: safeInput.languageHint
        },
        hotwordCount: allHotwords.length,
        activeHotwordGroups: activeGroupNames
      };
      const filePath = await startTranscript(metadata);
      for (const segment of result.segments) {
        await appendTranscript(filePath, segment);
      }
      await finishTranscript();
      await indexTranscript(filePath, metadata);
      emit({ taskId: result.taskId, state: "succeeded", message: "文件转写完成" });
      void logEvent("file.transcribed", {
        fileName: result.originalFileName,
        segmentCount: result.segments.length,
        hasAudioPath: Boolean(result.audioPath)
      });
      return { ...result, filePath };
    } finally {
      if (activeFileTranscribeAbortController === abortController) {
        activeFileTranscribeAbortController = null;
      }
    }
  });
  ipcMain.handle("file:cancel-transcribe", (event) => {
    assertMainSender(event);
    activeFileTranscribeAbortController?.abort();
  });
  ipcMain.handle("audio:save-live-recording", async (event, transcriptFilePath: string, frames: unknown[], sampleRate: number) => {
    assertMainSender(event);
    const buffers = Array.isArray(frames) ? frames.map(toBuffer).filter((item): item is Buffer => Boolean(item)) : [];
    if (buffers.length === 0) {
      throw new Error("没有可保存的实时录音音频");
    }

    const audioPath = await saveLivePcmRecording(assertTranscriptPath(transcriptFilePath), buffers, clampNumber(sampleRate, 8_000, 48_000, 16_000));
    await updateHistoryAudio(assertTranscriptPath(transcriptFilePath), audioPath);
    void logEvent("audio.live_saved", { fileName: basename(audioPath), frames: buffers.length });
    return audioPath;
  });
  ipcMain.handle("audio:open", (event, filePath: string) => {
    assertMainSender(event);
    return openAudioPath(filePath);
  });
  ipcMain.handle("audio:show-in-folder", (event, filePath: string) => {
    assertMainSender(event);
    showAudioInFolder(filePath);
  });
  ipcMain.handle("hotwords:list-groups", (event) => {
    assertMainSender(event);
    return listHotwordGroups();
  });
  ipcMain.handle("hotwords:save-group", (event, group: Partial<HotwordGroup> & { id?: string; name: string; words: string[] }) => {
    assertMainSender(event);
    return saveHotwordGroup(group);
  });
  ipcMain.handle("hotwords:delete-group", (event, id: string) => {
    assertMainSender(event);
    return deleteHotwordGroup(String(id));
  });
  ipcMain.handle("hotwords:set-active", (event, ids: string[]) => {
    assertMainSender(event);
    return setActiveHotwordGroups(Array.isArray(ids) ? ids.map(String) : []);
  });
  ipcMain.handle("hotwords:suggest", async (event, filePath: string, groupId: string, useRemote: boolean) => {
    assertMainSender(event);
    const safePath = assertTranscriptPath(filePath);
    const [markdown, settings, library] = await Promise.all([readTranscript(safePath), loadSettings(), listHotwordGroups()]);
    const existing = library.groups.find((group) => group.id === groupId)?.words ?? [];
    const apiKey = useRemote && settings.allowRemoteTextProcessing ? await loadAPIKey().catch(() => "") : "";
    const candidates = await suggestHotwordsWithModel(markdown, existing, apiKey);
    return { groupId, candidates };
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
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && isTopLevelSender(event));
}

function isCaptionSender(event: IpcMainEvent): boolean {
  return Boolean(captionWindow && !captionWindow.isDestroyed() && event.sender === captionWindow.webContents && isTopLevelSender(event));
}

function isTopLevelSender(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  return event.senderFrame === null || event.senderFrame === event.sender.mainFrame;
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
    preserveLiveAudio: Boolean(input.preserveLiveAudio),
    apiKey: typeof input.apiKey === "string" ? input.apiKey : undefined,
    clearApiKey: Boolean(input.clearApiKey)
  };
}

function sanitizeFileTranscribeInput(input: FileTranscribeInput): FileTranscribeInput {
  const sourceFilePath = typeof input?.sourceFilePath === "string" ? input.sourceFilePath : undefined;
  const fileUrl = typeof input?.fileUrl === "string" ? input.fileUrl.trim().slice(0, 4_000) : undefined;
  return {
    sourceFilePath,
    fileUrl,
    languageHint: sanitizeLanguageHint(input?.languageHint)
  };
}

function sanitizeAnalysisDimension(value: unknown): TranscriptAnalysisDimension {
  return value === "knowledge" || value === "difficulties" || value === "qa" || value === "logic" ? value : "logic";
}

function analysisTitle(dimension: TranscriptAnalysisDimension): string {
  switch (sanitizeAnalysisDimension(dimension)) {
    case "logic":
      return "深度分析：逻辑梳理";
    case "knowledge":
      return "深度分析：知识点提取";
    case "difficulties":
      return "深度分析：重点难点";
    case "qa":
      return "深度分析：关键问题与解答";
  }
}

function sanitizeAskHistory(history: unknown): TranscriptAskMessage[] {
  if (!Array.isArray(history)) {
    return [];
  }

  return history
    .filter((message): message is TranscriptAskMessage => {
      return (
        typeof message === "object" &&
        message !== null &&
        ((message as TranscriptAskMessage).role === "user" || (message as TranscriptAskMessage).role === "assistant") &&
        typeof (message as TranscriptAskMessage).content === "string"
      );
    })
    .slice(-8)
    .map((message) => ({
      role: message.role,
      content: message.content.slice(0, 2_000)
    }));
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
