import { app } from "electron";
import { DatabaseSync } from "node:sqlite";
import { mkdir, readFile, readdir, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import type { HistorySession, TranscriptMetadata, TranscriptSource } from "../shared/types";
import { assertAudioPath } from "./audio-archive";
import { assertTranscriptPath } from "./transcript";

interface SessionRow {
  id: string;
  title: string;
  file_path: string;
  created_at: string;
  model: string;
  source: string;
  audio_source: string;
  audio_source_kind: string;
  audio_path: string | null;
  original_file_name: string | null;
  language_hint: string;
  duration_seconds: number;
  summary: string;
  tags: string;
}

let database: DatabaseSync | null = null;

export async function indexTranscript(filePath: string, metadata: TranscriptMetadata): Promise<void> {
  const db = await openDatabase();
  const title = basename(filePath, ".md").replace(/_/g, " ");
  db.prepare(
    `INSERT INTO sessions (
      id, title, file_path, created_at, model, source, audio_source, audio_source_kind, audio_path, original_file_name, language_hint, duration_seconds, summary, tags
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(file_path) DO UPDATE SET
      title = excluded.title,
      created_at = excluded.created_at,
      model = excluded.model,
      source = excluded.source,
      audio_source = excluded.audio_source,
      audio_source_kind = excluded.audio_source_kind,
      audio_path = excluded.audio_path,
      original_file_name = excluded.original_file_name,
      language_hint = excluded.language_hint`
  ).run(
    idFromPath(filePath),
    title,
    filePath,
    metadata.startedAt,
    metadata.model,
    metadata.source,
    metadata.audioSource,
    metadata.audioSourceKind,
    metadata.audioPath ?? null,
    metadata.originalFileName ?? null,
    metadata.configuration.languageHint,
    0,
    "",
    ""
  );
}

export async function listHistory(query = ""): Promise<HistorySession[]> {
  await scanTranscriptDirectory();
  const db = await openDatabase();
  const trimmed = query.trim();
  const rows = trimmed
    ? db
        .prepare(
          `SELECT * FROM sessions
           WHERE title LIKE ? OR summary LIKE ? OR tags LIKE ? OR audio_source LIKE ?
           ORDER BY created_at DESC`
        )
        .all(`%${trimmed}%`, `%${trimmed}%`, `%${trimmed}%`, `%${trimmed}%`)
    : db.prepare("SELECT * FROM sessions ORDER BY created_at DESC").all();

  return rows.map((row) => rowToHistorySession(row as unknown as SessionRow));
}

export async function renameHistorySession(id: string, title: string): Promise<void> {
  const db = await openDatabase();
  db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(title.trim() || "未命名记录", id);
}

export async function tagHistorySession(id: string, tags: string[]): Promise<void> {
  const db = await openDatabase();
  db.prepare("UPDATE sessions SET tags = ? WHERE id = ?").run(JSON.stringify(normalizeTags(tags)), id);
}

export async function deleteHistorySession(id: string, deleteFile: boolean): Promise<void> {
  const db = await openDatabase();
  const row = db.prepare("SELECT file_path, audio_path FROM sessions WHERE id = ?").get(id) as
    | { file_path?: string; audio_path?: string | null }
    | undefined;
  db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  if (deleteFile && row?.file_path) {
    await unlink(assertTranscriptPath(row.file_path)).catch(() => undefined);
    if (row.audio_path) {
      await unlink(assertAudioPath(row.audio_path)).catch(() => undefined);
    }
  }
}

export async function updateHistorySummary(filePath: string, summary: string): Promise<void> {
  const db = await openDatabase();
  db.prepare("UPDATE sessions SET summary = ? WHERE file_path = ?").run(summary.slice(0, 1000), filePath);
}

export async function updateHistoryAudio(filePath: string, audioPath: string): Promise<void> {
  const db = await openDatabase();
  db.prepare("UPDATE sessions SET audio_path = ? WHERE file_path = ?").run(audioPath, filePath);
}

async function scanTranscriptDirectory(): Promise<void> {
  const directory = transcriptDirectory();
  await mkdir(directory, { recursive: true });
  const files = (await readdir(directory).catch(() => [])).filter((file) => file.endsWith(".md"));
  const db = await openDatabase();

  for (const file of files) {
    const filePath = join(directory, file);
    const existing = db.prepare("SELECT id FROM sessions WHERE file_path = ?").get(filePath);
    if (existing) {
      continue;
    }

    const markdown = await readFile(filePath, "utf8").catch(() => "");
    db.prepare(
      `INSERT OR IGNORE INTO sessions (
        id, title, file_path, created_at, model, source, audio_source, audio_source_kind, audio_path, original_file_name, language_hint, duration_seconds, summary, tags
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      idFromPath(filePath),
      basename(filePath, ".md").replace(/_/g, " "),
      filePath,
      parseMetadata(markdown, "时间") || new Date().toISOString(),
      parseMetadata(markdown, "识别模型"),
      parseSource(parseMetadata(markdown, "记录来源")),
      parseMetadata(markdown, "音频来源"),
      parseMetadata(markdown, "来源类型"),
      parseMetadata(markdown, "归档音频") || null,
      parseMetadata(markdown, "原文件名") || null,
      parseMetadata(markdown, "语言提示"),
      0,
      "",
      ""
    );
  }
}

async function openDatabase(): Promise<DatabaseSync> {
  if (database) {
    return database;
  }

  const directory = app.getPath("userData");
  await mkdir(directory, { recursive: true });
  database = new DatabaseSync(join(directory, "history.sqlite"));
  database.exec(`CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    file_path TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    model TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'live',
    audio_source TEXT NOT NULL,
    audio_source_kind TEXT NOT NULL,
    audio_path TEXT,
    original_file_name TEXT,
    language_hint TEXT NOT NULL,
    duration_seconds REAL NOT NULL,
    summary TEXT NOT NULL,
    tags TEXT NOT NULL
  )`);
  ensureColumn(database, "source", "TEXT NOT NULL DEFAULT 'live'");
  ensureColumn(database, "audio_path", "TEXT");
  ensureColumn(database, "original_file_name", "TEXT");

  return database;
}

function transcriptDirectory(): string {
  return join(app.getPath("documents"), "LectureCaption", "Transcripts");
}

function rowToHistorySession(row: SessionRow): HistorySession {
  return {
    id: row.id,
    title: row.title,
    filePath: row.file_path,
    createdAt: row.created_at,
    model: row.model,
    source: row.source === "file" ? "file" : "live",
    audioSource: row.audio_source,
    audioSourceKind: row.audio_source_kind === "system" ? "system" : row.audio_source_kind === "microphone" ? "microphone" : "unknown",
    audioPath: row.audio_path ?? undefined,
    originalFileName: row.original_file_name ?? undefined,
    languageHint: row.language_hint,
    durationSeconds: row.duration_seconds,
    summary: row.summary,
    tags: parseTags(row.tags)
  };
}

function parseMetadata(markdown: string, key: string): string {
  const pattern = new RegExp(`^- ${escapeRegExp(key)}：(.+)$`, "m");
  return pattern.exec(markdown)?.[1]?.trim() ?? "";
}

function parseSource(value: string): TranscriptSource {
  return value === "文件转写" ? "file" : "live";
}

function parseTags(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function normalizeTags(tags: string[]): string[] {
  return [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
}

function idFromPath(filePath: string): string {
  return Buffer.from(filePath).toString("base64url");
}

function ensureColumn(db: DatabaseSync, column: string, definition: string): void {
  const rows = db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>;
  if (!rows.some((row) => row.name === column)) {
    db.exec(`ALTER TABLE sessions ADD COLUMN ${column} ${definition}`);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
