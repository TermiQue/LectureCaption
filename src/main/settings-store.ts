import { app, safeStorage } from "electron";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DEFAULT_SETTINGS, type AppSettings, type SaveSettingsInput } from "../shared/types";
import { sanitizeCaptionWindowSettings } from "../shared/caption-window-settings";

interface SettingsFile {
  selectedModel?: string;
  usesMockASR?: boolean;
  audioInputDeviceId?: string;
  audioSourceKind?: string;
  configuration?: Partial<AppSettings["configuration"]>;
  captionWindow?: Partial<AppSettings["captionWindow"]>;
  hotwords?: string;
  allowRemoteTextProcessing?: boolean;
  preserveLiveAudio?: boolean;
  encryptedApiKey?: string;
}

const settingsFilePath = (): string => join(app.getPath("userData"), "settings.json");
let settingsWriteQueue: Promise<void> = Promise.resolve();

export async function loadSettings(): Promise<AppSettings> {
  await settingsWriteQueue.catch(() => undefined);
  const file = await readSettingsFile();
  return settingsFileToAppSettings(file);
}

export async function saveSettings(input: SaveSettingsInput): Promise<AppSettings> {
  return withSettingsWrite(async () => {
    const existing = await readSettingsFile();
    const next: SettingsFile = {
      ...existing,
      selectedModel: input.selectedModel,
      usesMockASR: input.usesMockASR,
      audioInputDeviceId: input.audioInputDeviceId,
      audioSourceKind: input.audioSourceKind,
      configuration: input.configuration,
      captionWindow: sanitizeCaptionWindowSettings(input.captionWindow),
      hotwords: input.hotwords,
      allowRemoteTextProcessing: input.allowRemoteTextProcessing,
      preserveLiveAudio: input.preserveLiveAudio
    };

    if (input.clearApiKey) {
      delete next.encryptedApiKey;
    } else if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error("当前系统不可用 Electron safeStorage，无法安全保存 API Key");
      }
      next.encryptedApiKey = safeStorage.encryptString(input.apiKey.trim()).toString("base64");
    }

    await writeSettingsFile(next);
    return settingsFileToAppSettings(next);
  });
}

export async function updateCaptionWindowSettings(
  captionWindow: Partial<AppSettings["captionWindow"]>
): Promise<AppSettings["captionWindow"]> {
  return withSettingsWrite(async () => {
    const existing = await readSettingsFile();
    const nextCaptionWindow = sanitizeCaptionWindowSettings({
      ...existing.captionWindow,
      ...captionWindow
    });
    await writeSettingsFile({
      ...existing,
      captionWindow: nextCaptionWindow
    });
    return nextCaptionWindow;
  });
}

export async function loadAPIKey(): Promise<string> {
  await settingsWriteQueue.catch(() => undefined);
  const file = await readSettingsFile();
  if (!file.encryptedApiKey) {
    return "";
  }

  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("当前系统不可用 Electron safeStorage，无法读取 API Key");
  }

  return safeStorage.decryptString(Buffer.from(file.encryptedApiKey, "base64"));
}

function settingsFileToAppSettings(file: SettingsFile): AppSettings {
  return {
    selectedModel: file.selectedModel === DEFAULT_SETTINGS.selectedModel ? file.selectedModel : DEFAULT_SETTINGS.selectedModel,
    usesMockASR: file.usesMockASR ?? DEFAULT_SETTINGS.usesMockASR,
    audioInputDeviceId: file.audioInputDeviceId ?? DEFAULT_SETTINGS.audioInputDeviceId,
    audioSourceKind: file.audioSourceKind === "system" ? "system" : "microphone",
    configuration: {
      ...DEFAULT_SETTINGS.configuration,
      ...file.configuration
    },
    captionWindow: sanitizeCaptionWindowSettings(file.captionWindow),
    hotwords: file.hotwords ?? DEFAULT_SETTINGS.hotwords,
    allowRemoteTextProcessing: file.allowRemoteTextProcessing ?? DEFAULT_SETTINGS.allowRemoteTextProcessing,
    preserveLiveAudio: file.preserveLiveAudio ?? DEFAULT_SETTINGS.preserveLiveAudio,
    hasApiKey: Boolean(file.encryptedApiKey)
  };
}

async function readSettingsFile(): Promise<SettingsFile> {
  try {
    const content = await readFile(settingsFilePath(), "utf8");
    return JSON.parse(content) as SettingsFile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }
}

async function writeSettingsFile(settings: SettingsFile): Promise<void> {
  const filePath = settingsFilePath();
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  await rename(temporaryPath, filePath);
}

function withSettingsWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = settingsWriteQueue.then(operation, operation);
  settingsWriteQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}
