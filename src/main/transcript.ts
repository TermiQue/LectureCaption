import { app } from "electron";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, join } from "node:path";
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
  },
  analysis: {
    start: "<!-- LectureCaption:section:analysis:start -->",
    end: "<!-- LectureCaption:section:analysis:end -->"
  },
  custom: {
    start: "<!-- LectureCaption:section:custom:start -->",
    end: "<!-- LectureCaption:section:custom:end -->"
  },
  qa: {
    start: "<!-- LectureCaption:section:qa:start -->",
    end: "<!-- LectureCaption:section:qa:end -->"
  }
};

const fileWriteQueues = new Map<string, Promise<unknown>>();
const openRawTranscriptPaths = new Set<string>();

export function transcriptDirectory(): string {
  return join(app.getPath("documents"), "LectureCaption", "Transcripts");
}

export function assertTranscriptPath(filePath: string): string {
  const directory = resolve(transcriptDirectory());
  const resolved = resolve(filePath);
  const pathRelativeToDirectory = relative(realPathForCheck(directory), realPathForCheck(resolved));
  if (
    pathRelativeToDirectory.startsWith("..") ||
    pathRelativeToDirectory === "" ||
    pathRelativeToDirectory.startsWith("/") ||
    isAbsolute(pathRelativeToDirectory)
  ) {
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

  const metadataLines = [
    `- 时间：${formatDateForDisplay(startedAt)}`,
    `- 识别模型：${metadata.model}`,
    `- 记录来源：${sourceLabel(metadata.source)}`,
    `- 音频来源：${metadata.audioSource}`,
    `- 来源类型：${sourceKindLabel(metadata.audioSourceKind)}`,
    metadata.originalFileName ? `- 原文件名：${metadata.originalFileName}` : "",
    metadata.audioPath ? `- 归档音频：${metadata.audioPath}` : "",
    `- 目标采样率：${Math.round(metadata.configuration.targetSampleRate)} Hz`,
    `- 句末静音阈值：${metadata.configuration.maxSentenceSilence} ms`,
    `- 语言提示：${metadata.configuration.languageHint}`,
    `- 热词数量：${metadata.hotwordCount}`,
    metadata.activeHotwordGroups?.length ? `- 启用热词分组：${metadata.activeHotwordGroups.join("、")}` : ""
  ].filter(Boolean);

  const header = `# LectureCaption 讲座记录

## 基本信息

${metadataLines.join("\n")}

## 实时转写原文

${SECTION_MARKERS.raw.start}

`;

  await writeFile(filePath, header, "utf8");
  openRawTranscriptPaths.add(filePath);
  return filePath;
}

export async function appendTranscript(filePath: string, segment: CaptionSegment): Promise<void> {
  const safePath = assertTranscriptPath(filePath);
  await enqueueFileWrite(safePath, async () => {
    const line = `[${formatTimestamp(segment.startTime)}] ${sanitizeTranscriptLine(segment.text)}\n`;
    if (openRawTranscriptPaths.has(safePath)) {
      await appendFile(safePath, line, "utf8");
      return;
    }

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

export async function appendAnalysisTranscript(filePath: string, title: string, content: string): Promise<void> {
  await appendSection(filePath, title, "analysis", content);
}

export async function appendCustomAnalysisTranscript(filePath: string, prompt: string, content: string): Promise<void> {
  await appendSection(filePath, "自定义分析", "custom", `### Prompt\n\n${prompt.trim()}\n\n### 结果\n\n${content.trim()}`);
}

export async function appendQuestionAnswerTranscript(filePath: string, question: string, answer: string): Promise<void> {
  await appendToSection(filePath, "问答记录", "qa", `### 问题\n\n${question.trim()}\n\n### 回答\n\n${answer.trim()}`);
}

export async function readTranscript(filePath: string): Promise<string> {
  const safePath = assertTranscriptPath(filePath);
  await waitForFileQueue(safePath);
  return readFile(safePath, "utf8");
}

export async function finishTranscript(): Promise<void> {
  await Promise.all([...fileWriteQueues.values()]);
  await Promise.all([...openRawTranscriptPaths].map((filePath) => closeRawTranscriptSection(filePath)));
  await Promise.all([...fileWriteQueues.values()]);
}

async function appendToSection(filePath: string, title: string, markerName: keyof typeof SECTION_MARKERS, content: string): Promise<void> {
  const safePath = assertTranscriptPath(filePath);
  await enqueueFileWrite(safePath, async () => {
    const original = await readFile(safePath, "utf8");
    const current = closeRawSectionIfNeeded(original);
    openRawTranscriptPaths.delete(safePath);
    const markers = SECTION_MARKERS[markerName];
    const addition = `${content.trim()}\n\n`;
    const markerEndIndex = current.indexOf(markers.end);
    if (markerEndIndex >= 0) {
      await writeFile(safePath, `${current.slice(0, markerEndIndex)}${addition}${current.slice(markerEndIndex)}`, "utf8");
      return;
    }

    if (current !== original) {
      await writeFile(safePath, `${current.trimEnd()}\n\n## ${title}\n\n${markers.start}\n${addition}${markers.end}\n`, "utf8");
      return;
    }

    await appendFile(safePath, `\n## ${title}\n\n${markers.start}\n${addition}${markers.end}\n`, "utf8");
  });
}

async function appendSection(filePath: string, title: string, markerName: keyof typeof SECTION_MARKERS, content: string): Promise<void> {
  const safePath = assertTranscriptPath(filePath);
  await enqueueFileWrite(safePath, async () => {
    const original = await readFile(safePath, "utf8");
    const current = closeRawSectionIfNeeded(original);
    openRawTranscriptPaths.delete(safePath);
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

    if (current !== original) {
      await writeFile(safePath, `${current.trimEnd()}\n\n${sectionBlock}`, "utf8");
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

async function closeRawTranscriptSection(filePath: string): Promise<void> {
  const safePath = assertTranscriptPath(filePath);
  await enqueueFileWrite(safePath, async () => {
    const current = await readFile(safePath, "utf8");
    const next = closeRawSectionIfNeeded(current);
    if (next !== current) {
      await writeFile(safePath, next, "utf8");
    }
    openRawTranscriptPaths.delete(safePath);
  });
}

function closeRawSectionIfNeeded(markdown: string): string {
  const rawStartIndex = markdown.indexOf(SECTION_MARKERS.raw.start);
  if (rawStartIndex < 0 || markdown.includes(SECTION_MARKERS.raw.end)) {
    return markdown;
  }

  const rawContentStart = rawStartIndex + SECTION_MARKERS.raw.start.length;
  const nextSectionIndex = markdown.indexOf("\n## ", rawContentStart);
  if (nextSectionIndex >= 0) {
    return `${markdown.slice(0, nextSectionIndex).trimEnd()}\n${SECTION_MARKERS.raw.end}\n${markdown.slice(nextSectionIndex)}`;
  }

  return `${markdown.trimEnd()}\n${SECTION_MARKERS.raw.end}\n`;
}

function realPathForCheck(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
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

function sourceLabel(source: TranscriptMetadata["source"]): string {
  switch (source) {
    case "live":
      return "实时识别";
    case "file":
      return "文件转写";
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
