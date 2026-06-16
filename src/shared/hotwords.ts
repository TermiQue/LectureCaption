export function parseHotwords(input: string): string[] {
  const seen = new Set<string>();
  const hotwords: string[] = [];

  for (const line of input.split(/\r?\n/)) {
    const word = line.replace(/\s+/g, " ").trim();
    if (!word || seen.has(word)) {
      continue;
    }

    seen.add(word);
    hotwords.push(word);
  }

  return hotwords;
}

export function hotwordCount(input: string): number {
  return parseHotwords(input).length;
}
