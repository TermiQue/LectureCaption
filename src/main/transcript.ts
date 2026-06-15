import { app } from "electron";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CaptionSegment, TranscriptMetadata } from "../shared/types";
import { formatTimestamp } from "../shared/types";

export async function startTranscript(metadata: TranscriptMetadata): Promise<string> {
  const directory = join(app.getPath("documents"), "LectureCaption", "Transcripts");
  await mkdir(directory, { recursive: true });

  const startedAt = new Date(metadata.startedAt);
  const fileName = `${formatDateForFileName(startedAt)}_lecture_caption.md`;
  const filePath = join(directory, fileName);

  const header = `# LectureCaption 讲座记录

## 基本信息

- 时间：${formatDateForDisplay(startedAt)}
- 识别模型：${metadata.model}
- 音频来源：${metadata.audioSource}
- 切片长度：${metadata.configuration.chunkDuration.toFixed(1)} 秒
- 重叠窗口：${metadata.configuration.overlapDuration.toFixed(1)} 秒
- 目标采样率：${Math.round(metadata.configuration.targetSampleRate)} Hz

## 实时转写

`;

  await writeFile(filePath, header, "utf8");
  return filePath;
}

export async function appendTranscript(filePath: string, segment: CaptionSegment): Promise<void> {
  await appendFile(filePath, `[${formatTimestamp(segment.startTime)}] ${segment.cleanedText}\n`, "utf8");
}

export async function finishTranscript(): Promise<void> {
  return Promise.resolve();
}

function formatDateForFileName(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-") + `_${String(date.getHours()).padStart(2, "0")}-${String(date.getMinutes()).padStart(2, "0")}-${String(date.getSeconds()).padStart(2, "0")}`;
}

function formatDateForDisplay(date: Date): string {
  const datePart = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
  const timePart = [
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0"),
    String(date.getSeconds()).padStart(2, "0")
  ].join(":");
  return `${datePart} ${timePart}`;
}
