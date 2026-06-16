import { app } from "electron";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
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
- 来源类型：${sourceKindLabel(metadata.audioSourceKind)}
- 目标采样率：${Math.round(metadata.configuration.targetSampleRate)} Hz
- 句末静音阈值：${metadata.configuration.maxSentenceSilence} ms
- 语言提示：${metadata.configuration.languageHint}
- 热词数量：${metadata.hotwordCount}

## 实时转写原文

`;

  await writeFile(filePath, header, "utf8");
  return filePath;
}

export async function appendTranscript(filePath: string, segment: CaptionSegment): Promise<void> {
  await appendFile(filePath, `[${formatTimestamp(segment.startTime)}] ${segment.text}\n`, "utf8");
}

export async function appendRefinedTranscript(filePath: string, refinedText: string): Promise<void> {
  await appendSection(filePath, "整理后文本", refinedText);
}

export async function appendSummaryTranscript(filePath: string, summaryText: string): Promise<void> {
  await appendSection(filePath, "讲座总结", summaryText);
}

export async function readTranscript(filePath: string): Promise<string> {
  return readFile(filePath, "utf8");
}

export async function finishTranscript(): Promise<void> {
  return Promise.resolve();
}

async function appendSection(filePath: string, title: string, content: string): Promise<void> {
  const current = await readFile(filePath, "utf8");
  const sectionHeader = `## ${title}`;
  const nextContent = `${sectionHeader}\n\n${content.trim()}\n`;
  if (current.includes(sectionHeader)) {
    const pattern = new RegExp(`## ${escapeRegExp(title)}[\\s\\S]*?(?=\\n## |$)`);
    await writeFile(filePath, `${current.replace(pattern, nextContent).trimEnd()}\n`, "utf8");
    return;
  }

  await appendFile(filePath, `\n${nextContent}`, "utf8");
}

function sourceKindLabel(kind: TranscriptMetadata["audioSourceKind"]): string {
  switch (kind) {
    case "microphone":
      return "麦克风";
    case "system":
      return "系统声音";
    case "unknown":
      return "未知";
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
