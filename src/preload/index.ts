import { contextBridge, ipcRenderer } from "electron";
import type {
  AppSettings,
  CaptionSegment,
  CaptionWindowPayload,
  SaveSettingsInput,
  TranscriptMetadata,
  TranscriptionRequest,
  ASRResult
} from "../shared/types";

const api = {
  settings: {
    load: (): Promise<AppSettings> => ipcRenderer.invoke("settings:load"),
    save: (input: SaveSettingsInput): Promise<AppSettings> => ipcRenderer.invoke("settings:save", input)
  },
  asr: {
    transcribe: (request: TranscriptionRequest): Promise<ASRResult> => ipcRenderer.invoke("asr:transcribe", request)
  },
  transcript: {
    start: (metadata: TranscriptMetadata): Promise<string> => ipcRenderer.invoke("transcript:start", metadata),
    append: (filePath: string, segment: CaptionSegment): Promise<void> =>
      ipcRenderer.invoke("transcript:append", filePath, segment),
    finish: (): Promise<void> => ipcRenderer.invoke("transcript:finish")
  },
  captionWindow: {
    show: (payload: CaptionWindowPayload): Promise<void> => ipcRenderer.invoke("caption-window:show", payload),
    update: (payload: CaptionWindowPayload): Promise<void> => ipcRenderer.invoke("caption-window:update", payload),
    hide: (): Promise<void> => ipcRenderer.invoke("caption-window:hide"),
    onUpdate: (callback: (payload: CaptionWindowPayload) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: CaptionWindowPayload): void => {
        callback(payload);
      };
      ipcRenderer.on("caption-window:update", listener);
      return () => {
        ipcRenderer.removeListener("caption-window:update", listener);
      };
    }
  }
};

contextBridge.exposeInMainWorld("lectureCaption", api);

export type LectureCaptionAPI = typeof api;
