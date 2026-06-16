const DASHSCOPE_CHAT_COMPLETIONS_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const TEXT_MODEL = "qwen-plus";
const SECTION_MARKERS: Record<string, { start: string; end: string }> = {
  "实时转写原文": {
    start: "<!-- LectureCaption:section:raw:start -->",
    end: "<!-- LectureCaption:section:raw:end -->"
  },
  整理后文本: {
    start: "<!-- LectureCaption:section:refined:start -->",
    end: "<!-- LectureCaption:section:refined:end -->"
  },
  讲座总结: {
    start: "<!-- LectureCaption:section:summary:start -->",
    end: "<!-- LectureCaption:section:summary:end -->"
  }
};

type AnalysisDimension = "logic" | "knowledge" | "difficulties" | "qa";

export async function refineTranscriptWithModel(markdown: string, hotwords: string[], apiKey: string): Promise<string> {
  const fallback = refineTranscriptMarkdown(markdown, hotwords);
  if (!apiKey) {
    return fallback;
  }

  return requestTextModel(
    apiKey,
    `请将以下讲座实时转写原文整理为可阅读记录。要求：保留原意，修正明显错别字和标点，按主题分段，避免添加原文没有的信息。术语参考：${
      hotwords.join("、") || "无"
    }\n\n${extractRawTranscript(markdown)}`
  ).catch(() => fallback);
}

export async function summarizeTranscriptWithModel(markdown: string, hotwords: string[], apiKey: string): Promise<string> {
  const fallback = summarizeTranscriptMarkdown(markdown, hotwords);
  if (!apiKey) {
    return fallback;
  }

  const source = extractSection(markdown, "整理后文本") || extractRawTranscript(markdown);
  return requestTextModel(
    apiKey,
    `请基于以下讲座文本生成结构化中文笔记，必须包含这些二级标题：一、主题概述；二、核心内容；三、关键概念；四、老师强调的内容；五、可能的作业或要求；六、关键词；七、个人待办。术语参考：${
      hotwords.join("、") || "无"
    }\n\n${source}`
  ).catch(() => fallback);
}

export async function analyzeTranscriptWithModel(
  markdown: string,
  dimension: AnalysisDimension,
  hotwords: string[],
  apiKey: string
): Promise<string> {
  const fallback = analyzeTranscriptMarkdown(markdown, dimension, hotwords);
  if (!apiKey) {
    return fallback;
  }

  const source = extractSection(markdown, "整理后文本") || extractRawTranscript(markdown);
  return requestTextModel(apiKey, `${analysisPrompt(dimension)}\n\n术语参考：${hotwords.join("、") || "无"}\n\n${source}`).catch(
    () => fallback
  );
}

export async function customAnalyzeTranscriptWithModel(
  markdown: string,
  prompt: string,
  hotwords: string[],
  apiKey: string
): Promise<string> {
  const fallback = customAnalyzeTranscriptMarkdown(markdown, prompt, hotwords);
  if (!apiKey) {
    return fallback;
  }

  const source = extractSection(markdown, "整理后文本") || extractRawTranscript(markdown);
  return requestTextModel(apiKey, `${prompt.trim()}\n\n术语参考：${hotwords.join("、") || "无"}\n\n${source}`).catch(
    () => fallback
  );
}

export async function askTranscriptWithModel(
  markdown: string,
  question: string,
  history: Array<{ role: "user" | "assistant"; content: string }>,
  apiKey: string
): Promise<string> {
  const fallback = askTranscriptMarkdown(markdown, question);
  if (!apiKey) {
    return fallback;
  }

  const source = extractSection(markdown, "整理后文本") || extractRawTranscript(markdown);
  const conversation = history
    .slice(-8)
    .map((message) => `${message.role === "user" ? "用户" : "助手"}：${message.content}`)
    .join("\n");
  return requestTextModel(
    apiKey,
    `请仅根据讲座原文回答用户问题。无法从原文确定时，请明确说明“原文没有提供足够信息”。\n\n讲座原文：\n${source}\n\n历史对话：\n${
      conversation || "无"
    }\n\n当前问题：${question.trim()}`
  ).catch(() => fallback);
}

export async function suggestHotwordsWithModel(markdown: string, existing: string[], apiKey: string): Promise<string[]> {
  const fallback = suggestTranscriptHotwords(markdown, existing);
  if (!apiKey) {
    return fallback;
  }

  const source = extractSection(markdown, "整理后文本") || extractRawTranscript(markdown);
  const response = await requestTextModel(
    apiKey,
    `请从以下讲座原文中提取适合作为语音识别热词的专业术语、课程概念、英文缩写和专有名词。只输出词表，每行一个词，不要解释。已有词不要重复：${
      existing.join("、") || "无"
    }\n\n${source}`
  ).catch(() => fallback.join("\n"));
  return normalizeSuggestedTerms(response.split(/\r?\n/), existing);
}

export function refineTranscriptMarkdown(markdown: string, hotwords: string[]): string {
  const rawText = extractRawTranscript(markdown);
  const sentences = splitSentences(rawText);
  if (sentences.length === 0) {
    return "暂无可整理的转写原文。";
  }

  const paragraphs: string[] = [];
  for (let index = 0; index < sentences.length; index += 4) {
    paragraphs.push(sentences.slice(index, index + 4).join(""));
  }

  const hotwordNote =
    hotwords.length > 0 ? `\n\n术语参考：${hotwords.slice(0, 30).join("、")}${hotwords.length > 30 ? "等" : ""}` : "";
  return `${paragraphs.join("\n\n")}${hotwordNote}`;
}

export function summarizeTranscriptMarkdown(markdown: string, hotwords: string[]): string {
  const refined = extractSection(markdown, "整理后文本");
  const raw = refined || extractRawTranscript(markdown);
  const sentences = splitSentences(raw);
  const keywords = hotwords.length > 0 ? hotwords.slice(0, 12) : extractKeywords(raw);

  if (sentences.length === 0) {
    return `## 一、主题概述

暂无足够文本生成总结。

## 二、核心内容

暂无。

## 三、关键概念

暂无。

## 四、老师强调的内容

暂无。

## 五、可能的作业或要求

暂无。

## 六、关键词

暂无。

## 七、个人待办

暂无。`;
  }

  return `## 一、主题概述

${sentences.slice(0, 2).join("")}

## 二、核心内容

${toBulletList(sentences.slice(2, 8))}

## 三、关键概念

${toBulletList(keywords)}

## 四、老师强调的内容

${toBulletList(sentences.filter((sentence) => /重点|注意|必须|需要|作业|考试|要求/.test(sentence)).slice(0, 5))}

## 五、可能的作业或要求

${toBulletList(sentences.filter((sentence) => /作业|要求|提交|完成|练习/.test(sentence)).slice(0, 5))}

## 六、关键词

${keywords.length > 0 ? keywords.join("、") : "暂无。"}

## 七、个人待办

- 回看原文中不确定的专业术语。
- 根据课程要求补充人工笔记。`;
}

export function analyzeTranscriptMarkdown(markdown: string, dimension: AnalysisDimension, hotwords: string[]): string {
  const raw = extractSection(markdown, "整理后文本") || extractRawTranscript(markdown);
  const sentences = splitSentences(raw);
  const keywords = hotwords.length > 0 ? hotwords.slice(0, 16) : extractKeywords(raw);
  if (sentences.length === 0) {
    return "暂无足够文本进行分析。";
  }

  switch (dimension) {
    case "logic":
      return `### 论点结构\n\n${toBulletList(sentences.slice(0, 6))}\n\n### 推导链\n\n${toBulletList(sentences.slice(6, 12))}`;
    case "knowledge":
      return `### 知识点\n\n${toBulletList(keywords.map((keyword) => `${keyword}：请结合课程材料补充定义。`))}`;
    case "difficulties":
      return `### 重点难点 / 易错点\n\n${toBulletList(
        sentences.filter((sentence) => /重点|难点|注意|必须|区别|容易|错误|考试/.test(sentence)).slice(0, 10)
      )}`;
    case "qa":
      return `### 关键问题与解答\n\n${toBulletList(
        keywords.slice(0, 8).map((keyword) => `问题：${keyword} 在本讲中的作用是什么？回答：请回看原文相关段落补充。`)
      )}`;
  }
}

export function customAnalyzeTranscriptMarkdown(markdown: string, prompt: string, hotwords: string[]): string {
  const raw = extractSection(markdown, "整理后文本") || extractRawTranscript(markdown);
  const sentences = splitSentences(raw);
  if (sentences.length === 0) {
    return "暂无足够文本执行自定义分析。";
  }

  return `### 本地自定义分析\n\n本地模式无法真正理解任意 Prompt，以下按“${prompt.trim() || "自定义要求"}”提取相关文本片段。\n\n${toBulletList(
    sentences.slice(0, 12)
  )}${hotwords.length ? `\n\n术语参考：${hotwords.slice(0, 20).join("、")}` : ""}`;
}

export function askTranscriptMarkdown(markdown: string, question: string): string {
  const raw = extractSection(markdown, "整理后文本") || extractRawTranscript(markdown);
  const keywords = question.match(/[A-Za-z][A-Za-z0-9.+#-]{1,}|[\u4e00-\u9fff]{2,8}/g) ?? [];
  const sentences = splitSentences(raw);
  const matched = sentences.filter((sentence) => keywords.some((keyword) => sentence.includes(keyword))).slice(0, 6);
  if (matched.length === 0) {
    return "本地模式没有在原文中找到直接相关片段。可以换一个更具体的问题，或允许云端分析后再提问。";
  }

  return `根据原文中可匹配的片段，相关内容如下：\n\n${toBulletList(matched)}`;
}

export function suggestTranscriptHotwords(markdown: string, existing: string[]): string[] {
  const raw = extractSection(markdown, "整理后文本") || extractRawTranscript(markdown);
  return normalizeSuggestedTerms(extractKeywords(raw), existing);
}

function extractRawTranscript(markdown: string): string {
  return stripTimestamps(extractSection(markdown, "实时转写原文"));
}

function extractSection(markdown: string, title: string): string {
  const markers = SECTION_MARKERS[title];
  if (markers) {
    const markerStartIndex = markdown.indexOf(markers.start);
    const markerEndIndex = markdown.indexOf(markers.end);
    if (markerStartIndex >= 0 && markerEndIndex > markerStartIndex) {
      return markdown.slice(markerStartIndex + markers.start.length, markerEndIndex).trim();
    }
  }

  const pattern = new RegExp(`## ${escapeRegExp(title)}\\n([\\s\\S]*?)(?=\\n## |$)`);
  return pattern.exec(markdown)?.[1]?.trim() ?? "";
}

function stripTimestamps(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\[[^\]]+\]\s*/, "").trim())
    .filter((line) => !line.startsWith("<!-- LectureCaption:section:"))
    .filter(Boolean)
    .join(" ");
}

function splitSentences(text: string): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return [];
  }

  const matches = normalized.match(/[^。！？!?]+[。！？!?]?/g) ?? [normalized];
  return matches.map((sentence) => ensureSentencePunctuation(sentence.trim())).filter(Boolean);
}

function ensureSentencePunctuation(sentence: string): string {
  if (!sentence) {
    return "";
  }

  return /[。！？!?]$/.test(sentence) ? sentence : `${sentence}。`;
}

function extractKeywords(text: string): string[] {
  const words = text.match(/[A-Za-z][A-Za-z0-9.+#-]{1,}|[\u4e00-\u9fff]{2,6}/g) ?? [];
  const counts = new Map<string, number>();
  for (const word of words) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }

  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .sort((left, right) => right[1] - left[1])
    .slice(0, 12)
    .map(([word]) => word);
}

function analysisPrompt(dimension: AnalysisDimension): string {
  switch (dimension) {
    case "logic":
      return "请对讲座文本做逻辑梳理，输出“论点结构”和“推导链”，用 Markdown 小标题和要点。";
    case "knowledge":
      return "请提取讲座中的知识点，每个知识点给出简明定义和它在课程中的作用。";
    case "difficulties":
      return "请提取讲座重点难点、易错点和考试/作业风险点，用 Markdown 要点输出。";
    case "qa":
      return "请基于讲座文本生成关键问题与答案，适合课后复习。";
  }
}

function normalizeSuggestedTerms(candidates: string[], existing: string[]): string[] {
  const existingSet = new Set(existing.map((word) => word.trim()).filter(Boolean));
  const seen = new Set<string>();
  const result: string[] = [];
  for (const candidate of candidates) {
    const word = candidate.replace(/^[-*+\d.、\s]+/, "").replace(/\s+/g, " ").trim();
    if (!word || existingSet.has(word) || seen.has(word) || word.length > 40) {
      continue;
    }

    seen.add(word);
    result.push(word);
  }

  return result.slice(0, 30);
}

function toBulletList(items: string[]): string {
  const filtered = items.map((item) => item.trim()).filter(Boolean);
  if (filtered.length === 0) {
    return "暂无。";
  }

  return filtered.map((item) => `- ${item}`).join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function requestTextModel(apiKey: string, prompt: string): Promise<string> {
  const response = await fetch(DASHSCOPE_CHAT_COMPLETIONS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: TEXT_MODEL,
      messages: [
        {
          role: "system",
          content: "你是 LectureCaption 的讲座记录整理助手，只输出用户需要写入 Markdown 的正文。"
        },
        {
          role: "user",
          content: prompt.slice(0, 60_000)
        }
      ],
      temperature: 0.2
    })
  });

  if (!response.ok) {
    throw new Error(`文本模型请求失败：HTTP ${response.status}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim().length === 0) {
    throw new Error("文本模型响应为空");
  }

  return content.trim();
}
