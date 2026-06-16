import { floatToInt16, resampleLinear } from "../src/shared/audio";
import { buildFinishTask, buildRunTask, classifySentence } from "../src/shared/fun-asr-protocol";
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
    languageHint: "zh"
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
}

function checkFormatting(): void {
  expect(formatTimestamp(3) === "00:03", "Short timestamp should format as mm:ss");
  expect(formatTimestamp(3661) === "01:01:01", "Long timestamp should format as hh:mm:ss");
}

checkResampling();
checkFloatToInt16();
checkBuildRunTask();
checkBuildFinishTask();
checkClassifySentence();
checkFormatting();

console.log("LectureCaption TypeScript checks passed");
