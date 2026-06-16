import { parseHotwords } from "./hotwords";

export interface HotwordGroup {
  id: string;
  name: string;
  words: string[];
  createdAt: string;
  updatedAt: string;
  auto: boolean;
}

export interface HotwordLibrary {
  groups: HotwordGroup[];
  activeGroupIds: string[];
}

export const EMPTY_HOTWORD_LIBRARY: HotwordLibrary = {
  groups: [],
  activeGroupIds: []
};

export function normalizeHotwordGroup(input: Partial<HotwordGroup> & { id: string }): HotwordGroup {
  const now = new Date().toISOString();
  return {
    id: input.id,
    name: sanitizeGroupName(input.name),
    words: parseHotwords((input.words ?? []).join("\n")).slice(0, 500),
    createdAt: input.createdAt || now,
    updatedAt: now,
    auto: Boolean(input.auto)
  };
}

export function activeHotwords(library: HotwordLibrary): string[] {
  const activeIds = new Set(library.activeGroupIds);
  return mergeHotwords(
    library.groups.flatMap((group) => (activeIds.has(group.id) ? group.words : []))
  );
}

export function activeHotwordGroupNames(library: HotwordLibrary): string[] {
  const activeIds = new Set(library.activeGroupIds);
  return library.groups.filter((group) => activeIds.has(group.id)).map((group) => group.name);
}

export function mergeHotwords(...sources: Array<string[] | string>): string[] {
  const seen = new Set<string>();
  const words: string[] = [];

  for (const source of sources) {
    const parsed = Array.isArray(source) ? parseHotwords(source.join("\n")) : parseHotwords(source);
    for (const word of parsed) {
      if (seen.has(word)) {
        continue;
      }

      seen.add(word);
      words.push(word);
    }
  }

  return words;
}

export function sanitizeGroupName(name: unknown): string {
  return typeof name === "string" && name.trim() ? name.trim().slice(0, 40) : "未命名分组";
}
