import type { ASRResult, CaptionSegment } from "./types";

export function cleanRecognizedText(rawText: string, previousText?: string): string | null {
  const normalized = rawText.trim();
  if (!normalized) {
    return null;
  }

  if (!previousText) {
    return normalized;
  }

  if (normalized === previousText) {
    return null;
  }

  const overlap = overlapLength(previousText, normalized, 2);
  if (overlap < 2) {
    return normalized;
  }

  const cropped = Array.from(normalized).slice(overlap).join("").trim();
  return cropped || null;
}

export function segmentFromResult(result: ASRResult, previousSegment?: CaptionSegment): CaptionSegment | null {
  const cleanedText = cleanRecognizedText(result.text, previousSegment?.cleanedText);
  if (!cleanedText) {
    return null;
  }

  return {
    id: crypto.randomUUID(),
    startTime: result.startTime,
    endTime: result.endTime,
    rawText: result.text,
    cleanedText,
    model: result.model
  };
}

function overlapLength(previousText: string, newText: string, minimum: number): number {
  const previousCharacters = Array.from(previousText);
  const newCharacters = Array.from(newText);
  const maximum = Math.min(previousCharacters.length, newCharacters.length);

  for (let length = maximum; length >= minimum; length -= 1) {
    const suffix = previousCharacters.slice(previousCharacters.length - length).join("");
    const prefix = newCharacters.slice(0, length).join("");
    if (suffix === prefix) {
      return length;
    }
  }

  return 0;
}
