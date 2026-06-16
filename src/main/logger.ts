import { app, shell } from "electron";
import { mkdir, readdir, unlink, appendFile } from "node:fs/promises";
import { join } from "node:path";

const MAX_LOG_FILES = 7;

export function logsDirectory(): string {
  return join(app.getPath("userData"), "logs");
}

export async function logEvent(event: string, metadata: Record<string, unknown> = {}): Promise<void> {
  try {
    const directory = logsDirectory();
    await mkdir(directory, { recursive: true });

    const line = `${JSON.stringify({
      ts: new Date().toISOString(),
      event,
      metadata: sanitizeMetadata(metadata)
    })}\n`;

    await appendFile(join(directory, `${dateStamp(new Date())}.log`), line, "utf8");
    await pruneLogs(directory);
  } catch (error) {
    console.warn("LectureCaption log write failed", error);
  }
}

export async function openLogsDirectory(): Promise<void> {
  const directory = logsDirectory();
  await mkdir(directory, { recursive: true });
  const result = await shell.openPath(directory);
  if (result) {
    throw new Error(result);
  }
}

async function pruneLogs(directory: string): Promise<void> {
  const files = (await readdir(directory).catch(() => []))
    .filter((file) => file.endsWith(".log"))
    .sort();
  const removable = files.slice(0, Math.max(0, files.length - MAX_LOG_FILES));
  await Promise.all(removable.map((file) => unlink(join(directory, file)).catch(() => undefined)));
}

function sanitizeMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (/key|token|secret|text|content|transcript/i.test(key)) {
      sanitized[key] = "[redacted]";
    } else if (typeof value === "string") {
      sanitized[key] = value.length > 160 ? `${value.slice(0, 160)}...` : value;
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

function dateStamp(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}
