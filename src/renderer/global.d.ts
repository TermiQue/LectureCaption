import type { LectureCaptionAPI } from "../preload";

declare global {
  interface Window {
    lectureCaption: LectureCaptionAPI;
  }
}

export {};
