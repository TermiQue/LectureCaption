import { DEFAULT_CAPTION_WINDOW_SETTINGS, type CaptionWindowSettings } from "./types";

const MIN_WIDTH = 360;
const MIN_HEIGHT = 72;
const MAX_WIDTH = 1800;
const MAX_HEIGHT = 640;
const MIN_FONT_SIZE = 16;
const MAX_FONT_SIZE = 56;
const MIN_OPACITY = 0.35;
const MAX_OPACITY = 0.96;

export function sanitizeCaptionWindowSettings(input: Partial<CaptionWindowSettings> | undefined): CaptionWindowSettings {
  const width = fallbackIfOutOfRange(input?.width, MIN_WIDTH, MAX_WIDTH, DEFAULT_CAPTION_WINDOW_SETTINGS.width);
  const height = fallbackIfOutOfRange(input?.height, MIN_HEIGHT, MAX_HEIGHT, DEFAULT_CAPTION_WINDOW_SETTINGS.height);

  return {
    x: numberOrNull(input?.x),
    y: numberOrNull(input?.y),
    width,
    height,
    fontSize: clampNumber(input?.fontSize, MIN_FONT_SIZE, MAX_FONT_SIZE, DEFAULT_CAPTION_WINDOW_SETTINGS.fontSize),
    opacity: clampNumber(input?.opacity, MIN_OPACITY, MAX_OPACITY, DEFAULT_CAPTION_WINDOW_SETTINGS.opacity)
  };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, value));
}

function fallbackIfOutOfRange(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    return fallback;
  }

  return value;
}
