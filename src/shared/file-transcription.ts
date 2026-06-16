import type { CaptionSegment } from "./types";

export interface TranscriptionResultJson {
  properties?: {
    original_duration_in_milliseconds?: number;
    original_duration?: number;
  };
  transcripts?: Array<{
    text?: string;
    content_duration_in_milliseconds?: number;
    sentences?: Array<{
      begin_time?: number;
      end_time?: number;
      text?: string;
      sentence_id?: number;
    }>;
  }>;
}

export function parseTranscriptionSegments(result: TranscriptionResultJson): CaptionSegment[] {
  const segments: CaptionSegment[] = [];
  for (const transcript of result.transcripts ?? []) {
    for (const sentence of transcript.sentences ?? []) {
      const text = typeof sentence.text === "string" ? sentence.text.trim() : "";
      if (!text) {
        continue;
      }

      const startTime = Math.max(0, (sentence.begin_time ?? 0) / 1000);
      const endTime = Math.max(startTime, (sentence.end_time ?? sentence.begin_time ?? 0) / 1000);
      segments.push({
        id: `file-${sentence.sentence_id ?? segments.length}-${sentence.begin_time ?? 0}`,
        startTime,
        endTime,
        text
      });
    }

    if (segments.length === 0 && transcript.text?.trim()) {
      const durationMs = transcript.content_duration_in_milliseconds ?? result.properties?.original_duration_in_milliseconds ?? 0;
      segments.push({
        id: "file-0",
        startTime: 0,
        endTime: durationMs / 1000,
        text: transcript.text.trim()
      });
    }
  }

  return segments;
}
