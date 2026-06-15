type JsonRecord = Record<string, unknown>;

export function extractTranscriptionText(payload: unknown): string | null {
  if (isSiliconFlowErrorPayload(payload)) {
    return null;
  }

  const candidates = collectStringCandidates(payload);
  const text = candidates.find((candidate) => candidate.trim().length > 0);
  return text?.trim() ?? null;
}

export function extractSiliconFlowErrorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }

  const record = payload as JsonRecord;
  if (!("code" in record) && !("message" in record)) {
    return null;
  }

  if (typeof record.text === "string" && record.text.trim().length > 0) {
    return null;
  }

  const parts: string[] = [];
  if (typeof record.code === "number" || typeof record.code === "string") {
    parts.push(`code=${record.code}`);
  }
  if (typeof record.message === "string" && record.message.trim().length > 0) {
    parts.push(record.message.trim());
  }

  return parts.length > 0 ? parts.join(" ") : "SiliconFlow 返回了错误结构";
}

export function summarizeResponseShape(payload: unknown): string {
  if (payload === null) {
    return "null";
  }

  if (Array.isArray(payload)) {
    return `array(length=${payload.length})`;
  }

  if (typeof payload !== "object") {
    return typeof payload;
  }

  const record = payload as JsonRecord;
  const keys = Object.keys(record).slice(0, 12);
  const details = keys
    .map((key) => `${key}:${describeValue(record[key])}`)
    .join(", ");

  return `object{${details}}`;
}

function collectStringCandidates(payload: unknown): string[] {
  if (typeof payload === "string") {
    return [payload];
  }

  if (!payload || typeof payload !== "object") {
    return [];
  }

  if (Array.isArray(payload)) {
    return payload.flatMap(collectStringCandidates);
  }

  const record = payload as JsonRecord;
  const candidates: string[] = [];

  appendString(candidates, record.text);
  appendString(candidates, record.result);
  appendString(candidates, record.transcription);
  appendString(candidates, record.content);

  const data = record.data;
  if (typeof data === "string") {
    candidates.push(data);
  } else if (data && typeof data === "object") {
    const dataRecord = data as JsonRecord;
    appendString(candidates, dataRecord.text);
    appendString(candidates, dataRecord.result);
    appendString(candidates, dataRecord.transcription);
    appendString(candidates, dataRecord.content);
  }

  const output = record.output;
  if (typeof output === "string") {
    candidates.push(output);
  } else if (output && typeof output === "object") {
    const outputRecord = output as JsonRecord;
    appendString(candidates, outputRecord.text);
    appendString(candidates, outputRecord.result);
    appendString(candidates, outputRecord.content);
  }

  if (Array.isArray(record.segments)) {
    const segmentText = record.segments
      .map((segment) => {
        if (!segment || typeof segment !== "object") {
          return "";
        }
        const segmentRecord = segment as JsonRecord;
        return typeof segmentRecord.text === "string" ? segmentRecord.text : "";
      })
      .filter(Boolean)
      .join("");
    appendString(candidates, segmentText);
  }

  if (Array.isArray(record.choices)) {
    for (const choice of record.choices) {
      if (!choice || typeof choice !== "object") {
        continue;
      }
      const choiceRecord = choice as JsonRecord;
      appendString(candidates, choiceRecord.text);
      const message = choiceRecord.message;
      if (message && typeof message === "object") {
        appendString(candidates, (message as JsonRecord).content);
      }
    }
  }

  return candidates;
}

function isSiliconFlowErrorPayload(payload: unknown): boolean {
  return extractSiliconFlowErrorMessage(payload) !== null;
}

function appendString(target: string[], value: unknown): void {
  if (typeof value === "string") {
    target.push(value);
  }
}

function describeValue(value: unknown): string {
  if (value === null) {
    return "null";
  }

  if (Array.isArray(value)) {
    return `array(${value.length})`;
  }

  if (typeof value === "object") {
    return `object(${Object.keys(value as JsonRecord).slice(0, 8).join("|")})`;
  }

  return typeof value;
}
