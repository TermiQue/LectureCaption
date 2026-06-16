import { refineTranscriptMarkdown, summarizeTranscriptMarkdown } from "../src/main/text-refine";
import { createSilentPcmFrame, floatToInt16, resampleLinear, StatefulLinearResampler } from "../src/shared/audio";
import { sanitizeCaptionWindowSettings } from "../src/shared/caption-window-settings";
import { normalizeAsrError } from "../src/shared/errors";
import { buildFinishTask, buildRunTask, classifySentence } from "../src/shared/fun-asr-protocol";
import { parseHotwords } from "../src/shared/hotwords";
import { formatTimestamp } from "../src/shared/types";

function expect(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function checkResampling(): void {
  const result = resampleLinear(new Float32Array([0, 1, 0, -1]), 4, 2);
  expect(result.length === 2, "Resampling should produce expected output length");
  expect(result[0] === 0 && result[1] === 0, "Resampling should sample expected positions");
}

function checkStatefulResampling(): void {
  const resampler = new StatefulLinearResampler();
  let outputCount = 0;
  const inputRate = 48_000;
  const outputRate = 16_000;
  for (let index = 0; index < 1_000; index += 1) {
    outputCount += resampler.process(new Float32Array(128), inputRate, outputRate).length;
  }
  const expected = Math.floor((128_000 * outputRate) / inputRate);
  expect(Math.abs(outputCount - expected) <= 1, "Stateful resampling should preserve long-run sample count");
}

function checkFloatToInt16(): void {
  const result = floatToInt16(new Float32Array([0, 1, -1, 2, -2]));
  expect(result[0] === 0, "0 should map to 0");
  expect(result[1] === 32767, "1 should map to int16 max");
  expect(result[2] === -32768, "-1 should map to int16 min");
  expect(result[3] === 32767, "Positive values should clamp");
  expect(result[4] === -32768, "Negative values should clamp");
}

function checkBuildRunTask(): void {
  const task = buildRunTask("task-1", {
    model: "fun-asr-realtime-2026-02-28",
    sampleRate: 16_000,
    maxSentenceSilence: 700,
    languageHint: "zh",
    hotwords: ["TCP", "Linux 0.11"]
  });
  const header = task.header as Record<string, unknown>;
  const payload = task.payload as Record<string, unknown>;
  const parameters = payload.parameters as Record<string, unknown>;

  expect(header.action === "run-task", "Run task action should be encoded");
  expect(header.task_id === "task-1", "Run task id should be encoded");
  expect(header.streaming === "duplex", "Run task should request duplex streaming");
  expect(payload.model === "fun-asr-realtime-2026-02-28", "Run task model should be encoded");
  expect(parameters.format === "pcm", "Run task should use PCM format");
  expect(parameters.sample_rate === 16_000, "Run task sample rate should be encoded");
  expect(parameters.max_sentence_silence === 700, "Run task sentence silence should be encoded");
  expect(Array.isArray(parameters.language_hints), "Run task language hints should be encoded");
  expect(Array.isArray(parameters.hotwords), "Run task hotwords should be encoded");
}

function checkBuildFinishTask(): void {
  const task = buildFinishTask("task-1");
  const header = task.header as Record<string, unknown>;

  expect(header.action === "finish-task", "Finish task action should be encoded");
  expect(header.task_id === "task-1", "Finish task id should match run task id");
}

function checkClassifySentence(): void {
  expect(classifySentence({ heartbeat: true }) === null, "Heartbeat should not produce an event");

  const partial = classifySentence({
    begin_time: 120,
    text: "测试",
    sentence_end: false,
    sentence_id: 3
  });
  expect(partial !== null && partial.kind === "partial", "Non-final sentence should become partial");
  if (!partial || partial.kind !== "partial") {
    throw new Error("Partial sentence should be narrowed");
  }
  expect(partial.sentenceId === 3, "Partial sentence id should be preserved");
  expect(partial.beginTimeMs === 120, "Partial begin time should be preserved");

  const final = classifySentence({
    begin_time: 120,
    end_time: 960,
    text: "测试完成。",
    sentence_end: true,
    sentence_id: 3
  });
  expect(final !== null && final.kind === "final", "Final sentence should become final event");
  if (!final || final.kind !== "final") {
    throw new Error("Final sentence should be narrowed");
  }
  expect(final.text === "测试完成。", "Final text should be preserved");
  expect(final.endTimeMs === 960, "Final end time should be preserved");
  expect(
    classifySentence({ begin_time: "960", end_time: "120", text: "错误", sentence_end: true }) === null,
    "Non-monotonic timestamps should be dropped"
  );
}

function checkFormatting(): void {
  expect(formatTimestamp(3) === "00:03", "Short timestamp should format as mm:ss");
  expect(formatTimestamp(3661) === "01:01:01", "Long timestamp should format as hh:mm:ss");
}

function checkSilentFrame(): void {
  const frame = createSilentPcmFrame(16_000, 100);
  expect(frame.byteLength === 3_200, "100ms 16kHz int16 silent frame should be 3200 bytes");
  expect(new Int16Array(frame).every((sample) => sample === 0), "Silent frame should contain zeros");
}

function checkHotwords(): void {
  const hotwords = parseHotwords(` TCP

UDP
TCP
Linux   0.11 `);
  expect(hotwords.length === 3, "Hotwords should trim, drop empty lines, and deduplicate");
  expect(hotwords[2] === "Linux 0.11", "Hotwords should normalize internal spaces");
}

function checkCaptionWindowSettings(): void {
  const settings = sanitizeCaptionWindowSettings({
    width: -1,
    height: Number.NaN,
    fontSize: 999,
    opacity: 0.1
  });
  expect(settings.width === 820, "Invalid caption width should fall back");
  expect(settings.height === 118, "Invalid caption height should fall back");
  expect(settings.fontSize === 56, "Caption font size should clamp");
  expect(settings.opacity === 0.35, "Caption opacity should clamp");
}

function checkErrorMapping(): void {
  expect(normalizeAsrError("http-401").code === "ASR_AUTH_FAILED", "HTTP 401 should map to auth failure");
  expect(normalizeAsrError("connection-closed").code === "ASR_NETWORK_CLOSED", "Connection close should map to network closed");
  expect(normalizeAsrError("task-failed").code === "ASR_TASK_FAILED", "Task failure should map to task failed");
}

function checkTextRefine(): void {
  const markdown = `# LectureCaption 讲座记录

## 实时转写原文

<!-- LectureCaption:section:raw:start -->
[00:01] 今天介绍 TCP
[00:05] 需要注意 UDP 的区别
<!-- LectureCaption:section:raw:end -->
`;
  const refined = refineTranscriptMarkdown(markdown, ["TCP", "UDP"]);
  expect(refined.includes("术语参考：TCP、UDP"), "Refined text should include hotword reference");
  const summary = summarizeTranscriptMarkdown(`${markdown}\n## 整理后文本\n\n${refined}`, ["TCP"]);
  expect(summary.includes("## 一、主题概述"), "Summary should contain structured sections");
}

checkResampling();
checkStatefulResampling();
checkFloatToInt16();
checkBuildRunTask();
checkBuildFinishTask();
checkClassifySentence();
checkFormatting();
checkSilentFrame();
checkHotwords();
checkCaptionWindowSettings();
checkErrorMapping();
checkTextRefine();

console.log("LectureCaption TypeScript checks passed");
