import { app } from "electron";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  activeHotwordGroupNames,
  activeHotwords,
  EMPTY_HOTWORD_LIBRARY,
  normalizeHotwordGroup,
  sanitizeGroupName,
  type HotwordGroup,
  type HotwordLibrary
} from "../shared/hotword-library";

const hotwordFilePath = (): string => join(app.getPath("userData"), "hotwords.json");
let writeQueue: Promise<void> = Promise.resolve();

export async function loadHotwordLibrary(): Promise<HotwordLibrary> {
  await writeQueue.catch(() => undefined);
  return normalizeLibrary(await readHotwordFile());
}

export async function listHotwordGroups(): Promise<HotwordLibrary> {
  return loadHotwordLibrary();
}

export async function saveHotwordGroup(input: Partial<HotwordGroup> & { id?: string; name: string; words: string[] }): Promise<HotwordLibrary> {
  return withHotwordWrite(async () => {
    const library = normalizeLibrary(await readHotwordFile());
    const existing = input.id ? library.groups.find((group) => group.id === input.id) : undefined;
    const group = normalizeHotwordGroup({
      ...existing,
      ...input,
      id: input.id || randomUUID(),
      name: sanitizeGroupName(input.name),
      createdAt: existing?.createdAt,
      auto: input.auto ?? existing?.auto ?? false
    });
    const nextGroups = existing
      ? library.groups.map((item) => (item.id === group.id ? group : item))
      : [...library.groups, group];
    const next = normalizeLibrary({
      groups: nextGroups,
      activeGroupIds: library.activeGroupIds
    });
    await writeHotwordFile(next);
    return next;
  });
}

export async function deleteHotwordGroup(id: string): Promise<HotwordLibrary> {
  return withHotwordWrite(async () => {
    const library = normalizeLibrary(await readHotwordFile());
    const next = normalizeLibrary({
      groups: library.groups.filter((group) => group.id !== id),
      activeGroupIds: library.activeGroupIds.filter((groupId) => groupId !== id)
    });
    await writeHotwordFile(next);
    return next;
  });
}

export async function setActiveHotwordGroups(ids: string[]): Promise<HotwordLibrary> {
  return withHotwordWrite(async () => {
    const library = normalizeLibrary(await readHotwordFile());
    const existingIds = new Set(library.groups.map((group) => group.id));
    const next = normalizeLibrary({
      groups: library.groups,
      activeGroupIds: ids.filter((id) => existingIds.has(id))
    });
    await writeHotwordFile(next);
    return next;
  });
}

export async function getActiveHotwords(): Promise<string[]> {
  return activeHotwords(await loadHotwordLibrary());
}

export async function getActiveHotwordGroupNames(): Promise<string[]> {
  return activeHotwordGroupNames(await loadHotwordLibrary());
}

function normalizeLibrary(input: unknown): HotwordLibrary {
  if (!isLibraryLike(input)) {
    return EMPTY_HOTWORD_LIBRARY;
  }

  const groups = input.groups
    .filter((group): group is Partial<HotwordGroup> & { id: string } => typeof group.id === "string")
    .map((group) => normalizeHotwordGroup(group));
  const groupIds = new Set(groups.map((group) => group.id));
  return {
    groups,
    activeGroupIds: input.activeGroupIds.filter((id): id is string => typeof id === "string" && groupIds.has(id))
  };
}

function isLibraryLike(input: unknown): input is { groups: Array<Partial<HotwordGroup>>; activeGroupIds: unknown[] } {
  return (
    typeof input === "object" &&
    input !== null &&
    Array.isArray((input as { groups?: unknown }).groups) &&
    Array.isArray((input as { activeGroupIds?: unknown }).activeGroupIds)
  );
}

async function readHotwordFile(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(hotwordFilePath(), "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return EMPTY_HOTWORD_LIBRARY;
    }
    return EMPTY_HOTWORD_LIBRARY;
  }
}

async function writeHotwordFile(library: HotwordLibrary): Promise<void> {
  const filePath = hotwordFilePath();
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(temporaryPath, `${JSON.stringify(library, null, 2)}\n`, "utf8");
  await rename(temporaryPath, filePath);
}

function withHotwordWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(operation, operation);
  writeQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}
