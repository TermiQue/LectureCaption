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
