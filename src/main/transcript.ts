import { app } from "electron";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { relative, resolve, join } from "node:path";
import type { CaptionSegment, TranscriptMetadata } from "../shared/types";
import { formatTimestamp } from "../shared/types";

const SECTION_MARKERS: Record<string, { start: string; end: string }> = {
  raw: {
    start: "<!-- LectureCaption:section:raw:start -->",
    end: "<!-- LectureCaption:section:raw:end -->"
  },
  refined: {
    start: "<!-- LectureCaption:section:refined:start -->",
    end: "<!-- LectureCaption:section:refined:end -->"
  },
  summary: {
    start: "<!-- LectureCaption:section:summary:start -->",
    end: "<!-- LectureCaption:section:summary:end -->"
  }
};

const fileWriteQueues = new Map<string, Promise<unknown>>();

export function transcriptDirectory(): string {
  return join(app.getPath("documents"), "LectureCaption", "Transcripts");
}

export function assertTranscriptPath(filePath: string): string {
  const directory = resolve(transcriptDirectory());
  const resolved = resolve(filePath);
  const pathRelativeToDirectory = relative(directory, resolved);
  if (pathRelativeToDirectory.startsWith("..") || pathRelativeToDirectory === "" || pathRelativeToDirectory.startsWith("/")) {
    throw new Error("记录路径不在 LectureCaption Transcripts 目录内");
  }

  return resolved;
}

export async function startTranscript(metadata: TranscriptMetadata): Promise<string> {
  const directory = transcriptDirectory();
  await mkdir(directory, { recursive: true });

  const startedAt = new Date(metadata.startedAt);
  const fileName = `${formatDateForFileName(startedAt)}_${randomUUID().slice(0, 8)}_lecture_caption.md`;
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

${SECTION_MARKERS.raw.start}
${SECTION_MARKERS.raw.end}

`;

  await writeFile(filePath, header, "utf8");
  return filePath;
}

export async function appendTranscript(filePath: string, segment: CaptionSegment): Promise<void> {
  const safePath = assertTranscriptPath(filePath);
  await enqueueFileWrite(safePath, async () => {
    const line = `[${formatTimestamp(segment.startTime)}] ${sanitizeTranscriptLine(segment.text)}\n`;
    const current = await readFile(safePath, "utf8");
    const rawEndIndex = current.indexOf(SECTION_MARKERS.raw.end);
    if (rawEndIndex >= 0) {
      await writeFile(safePath, `${current.slice(0, rawEndIndex)}${line}${current.slice(rawEndIndex)}`, "utf8");
      return;
    }

    await appendFile(safePath, line, "utf8");
  });
}

export async function appendRefinedTranscript(filePath: string, refinedText: string): Promise<void> {
  await appendSection(filePath, "整理后文本", "refined", refinedText);
}

export async function appendSummaryTranscript(filePath: string, summaryText: string): Promise<void> {
  await appendSection(filePath, "讲座总结", "summary", summaryText);
}

export async function readTranscript(filePath: string): Promise<string> {
  const safePath = assertTranscriptPath(filePath);
  await waitForFileQueue(safePath);
  return readFile(safePath, "utf8");
}

export async function finishTranscript(): Promise<void> {
  await Promise.all([...fileWriteQueues.values()]);
}

async function appendSection(filePath: string, title: string, markerName: keyof typeof SECTION_MARKERS, content: string): Promise<void> {
  const safePath = assertTranscriptPath(filePath);
  await enqueueFileWrite(safePath, async () => {
    const current = await readFile(safePath, "utf8");
    const markers = SECTION_MARKERS[markerName];
    const sectionBlock = `## ${title}\n\n${markers.start}\n${content.trim()}\n${markers.end}\n`;
    const markerStartIndex = current.indexOf(markers.start);
    const markerEndIndex = current.indexOf(markers.end);
    if (markerStartIndex >= 0 && markerEndIndex > markerStartIndex) {
      const replaceStart = current.lastIndexOf(`## ${title}`, markerStartIndex);
      const sectionStart = replaceStart >= 0 ? replaceStart : markerStartIndex;
      const replaceEnd = markerEndIndex + markers.end.length;
      await writeFile(safePath, `${current.slice(0, sectionStart)}${sectionBlock}${current.slice(replaceEnd)}`.trimEnd() + "\n", "utf8");
      return;
    }

    const sectionHeader = `## ${title}`;
    if (current.includes(sectionHeader)) {
      const pattern = new RegExp(`## ${escapeRegExp(title)}[\\s\\S]*?(?=\\n## |$)`);
      await writeFile(safePath, `${current.replace(pattern, sectionBlock).trimEnd()}\n`, "utf8");
      return;
    }

    await appendFile(safePath, `\n${sectionBlock}`, "utf8");
  });
}

async function enqueueFileWrite<T>(filePath: string, operation: () => Promise<T>): Promise<T> {
  const previous = fileWriteQueues.get(filePath) ?? Promise.resolve();
  const next = previous.then(operation, operation);
  fileWriteQueues.set(
    filePath,
    next.finally(() => {
      if (fileWriteQueues.get(filePath) === next) {
        fileWriteQueues.delete(filePath);
      }
    })
  );
  return next;
}

async function waitForFileQueue(filePath: string): Promise<void> {
  await fileWriteQueues.get(filePath);
}

function sanitizeTranscriptLine(text: string): string {
  return text.replace(/\r?\n/g, " ").trim();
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
