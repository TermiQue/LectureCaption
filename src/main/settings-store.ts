import { app, safeStorage } from "electron";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DEFAULT_SETTINGS, type AppSettings, type SaveSettingsInput } from "../shared/types";

interface SettingsFile {
  selectedModel?: string;
  usesMockASR?: boolean;
  audioInputDeviceId?: string;
  configuration?: Partial<AppSettings["configuration"]>;
  encryptedApiKey?: string;
}

const settingsFilePath = (): string => join(app.getPath("userData"), "settings.json");

export async function loadSettings(): Promise<AppSettings> {
  const file = await readSettingsFile();

  return {
    selectedModel: file.selectedModel === DEFAULT_SETTINGS.selectedModel ? file.selectedModel : DEFAULT_SETTINGS.selectedModel,
    usesMockASR: file.usesMockASR ?? DEFAULT_SETTINGS.usesMockASR,
    audioInputDeviceId: file.audioInputDeviceId ?? DEFAULT_SETTINGS.audioInputDeviceId,
    configuration: {
      ...DEFAULT_SETTINGS.configuration,
      ...file.configuration
    },
    hasApiKey: Boolean(file.encryptedApiKey)
  };
}

export async function saveSettings(input: SaveSettingsInput): Promise<AppSettings> {
  const existing = await readSettingsFile();
  const next: SettingsFile = {
    selectedModel: input.selectedModel,
    usesMockASR: input.usesMockASR,
    audioInputDeviceId: input.audioInputDeviceId,
    configuration: input.configuration,
    encryptedApiKey: existing.encryptedApiKey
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
  return loadSettings();
}

export async function loadAPIKey(): Promise<string> {
  const file = await readSettingsFile();
  if (!file.encryptedApiKey) {
    return "";
  }

  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("当前系统不可用 Electron safeStorage，无法读取 API Key");
  }

  return safeStorage.decryptString(Buffer.from(file.encryptedApiKey, "base64"));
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
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}
