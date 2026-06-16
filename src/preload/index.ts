import { contextBridge, ipcRenderer } from "electron";
import type {
  AsrSessionConfig,
  AppSettings,
  CaptionSegment,
  CaptionWindowPayload,
  RealtimeEvent,
  SaveSettingsInput,
  TranscriptMetadata
} from "../shared/types";

const api = {
  settings: {
    load: (): Promise<AppSettings> => ipcRenderer.invoke("settings:load"),
    save: (input: SaveSettingsInput): Promise<AppSettings> => ipcRenderer.invoke("settings:save", input)
  },
  asr: {
    start: (config: AsrSessionConfig): Promise<void> => ipcRenderer.invoke("asr:start", config),
    pushAudio: (pcm: ArrayBuffer): void => {
      ipcRenderer.send("asr:audio", pcm);
    },
    finish: (): Promise<void> => ipcRenderer.invoke("asr:finish"),
    abort: (): Promise<void> => ipcRenderer.invoke("asr:abort"),
    onEvent: (callback: (event: RealtimeEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: RealtimeEvent): void => {
        callback(payload);
      };
      ipcRenderer.on("asr:event", listener);
      return () => {
        ipcRenderer.removeListener("asr:event", listener);
      };
    }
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
    markInteraction: (): void => {
      ipcRenderer.send("caption-window:interaction");
    },
    dragBy: (delta: { x: number; y: number }): void => {
      ipcRenderer.send("caption-window:drag-by", delta);
    },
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
