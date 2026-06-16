import { app, shell } from "electron";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { assertTranscriptPath } from "./transcript";

const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;
type PcmFrame = ArrayBuffer | ArrayBufferView;

export function audioArchiveDirectory(): string {
  return join(app.getPath("documents"), "LectureCaption", "Audio");
}

export function assertAudioPath(filePath: string): string {
  const directory = resolve(audioArchiveDirectory());
  const resolved = resolve(filePath);
  const pathRelativeToDirectory = relative(realPathForCheck(directory), realPathForCheck(resolved));
  if (
    pathRelativeToDirectory.startsWith("..") ||
    pathRelativeToDirectory === "" ||
    pathRelativeToDirectory.startsWith("/") ||
    isAbsolute(pathRelativeToDirectory)
  ) {
    throw new Error("音频路径不在 LectureCaption Audio 目录内");
  }

  return resolved;
}

export async function archiveAudioFile(sourcePath: string): Promise<string> {
  const sourceStats = await stat(sourcePath);
  if (!sourceStats.isFile()) {
    throw new Error("请选择有效的音频或视频文件");
  }
  if (sourceStats.size > MAX_ARCHIVE_BYTES) {
    throw new Error("文件超过 2GB，当前版本暂不支持归档");
  }

  const directory = audioArchiveDirectory();
  await mkdir(directory, { recursive: true });
  const extension = extname(sourcePath).slice(0, 16) || ".bin";
  const name = sanitizeFileStem(basename(sourcePath, extname(sourcePath)));
  const targetPath = join(directory, `${timestampForFileName()}_${randomUUID().slice(0, 8)}_${name}${extension}`);
  const temporaryPath = `${targetPath}.${process.pid}.tmp`;
  try {
    await copyFile(sourcePath, temporaryPath);
    await rename(temporaryPath, targetPath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  return targetPath;
}

export async function saveLivePcmRecording(
  transcriptFilePath: string,
  frames: PcmFrame[],
  sampleRate: number
): Promise<string> {
  const safeTranscriptPath = assertTranscriptPath(transcriptFilePath);
  const directory = audioArchiveDirectory();
  await mkdir(directory, { recursive: true });
  const transcriptStem = sanitizeFileStem(basename(safeTranscriptPath, ".md"));
  const audioPath = join(directory, `${transcriptStem}.wav`);
  await writeWavFile(audioPath, frames, sampleRate);
  return audioPath;
}

export async function openAudioPath(filePath: string): Promise<void> {
  const result = await shell.openPath(assertAudioPath(filePath));
  if (result) {
    throw new Error(result);
  }
}

export function showAudioInFolder(filePath: string): void {
  shell.showItemInFolder(assertAudioPath(filePath));
}

export async function readArchivedAudio(filePath: string): Promise<Buffer> {
  return readFile(assertAudioPath(filePath));
}

async function writeWavFile(filePath: string, frames: PcmFrame[], sampleRate: number): Promise<void> {
  const dataSize = frames.reduce((total, frame) => total + frameByteLength(frame), 0);
  const file = await open(filePath, "w");
  try {
    await file.write(buildWavHeader(dataSize, sampleRate));
    for (const frame of frames) {
      await file.write(frameToBuffer(frame));
    }
  } catch (error) {
    await file.close().catch(() => undefined);
    await unlink(filePath).catch(() => undefined);
    throw error;
  }

  await file.close();
}

function buildWavHeader(dataSize: number, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  return header;
}

function frameToBuffer(frame: PcmFrame): Buffer {
  return frame instanceof ArrayBuffer ? Buffer.from(frame) : Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
}

function frameByteLength(frame: PcmFrame): number {
  return frame instanceof ArrayBuffer ? frame.byteLength : frame.byteLength;
}

function realPathForCheck(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function sanitizeFileStem(value: string): string {
  return value.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "audio";
}

function timestampForFileName(): string {
  const date = new Date();
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-") + `_${String(date.getHours()).padStart(2, "0")}-${String(date.getMinutes()).padStart(2, "0")}-${String(date.getSeconds()).padStart(2, "0")}`;
}
