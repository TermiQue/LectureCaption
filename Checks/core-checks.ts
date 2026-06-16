import assert from "node:assert/strict";
import { StatefulLinearResampler, floatToInt16, resampleLinear } from "../src/shared/audio";
import { buildRunTask, classifySentence } from "../src/shared/fun-asr-protocol";
import { parseHotwords } from "../src/shared/hotwords";
import { activeHotwordGroupNames, activeHotwords, normalizeHotwordGroup } from "../src/shared/hotword-library";
import { parseTranscriptionSegments } from "../src/shared/file-transcription";

function testHotwords(): void {
  assert.deepEqual(parseHotwords(" 签到\n签到\n二维码  \n"), ["签到", "二维码"]);

  const group = normalizeHotwordGroup({
    id: "course",
    name: " 课程 ",
    words: ["签到", "签到", "学习通"]
  });
  const library = { groups: [group], activeGroupIds: ["course"] };
  assert.deepEqual(activeHotwords(library), ["签到", "学习通"]);
  assert.deepEqual(activeHotwordGroupNames(library), ["课程"]);
}

function testAudioHelpers(): void {
  assert.deepEqual(Array.from(floatToInt16(Float32Array.from([-2, -0.5, 0, 0.5, 2]))), [-32768, -16384, 0, 16383, 32767]);
  assert.equal(resampleLinear(Float32Array.from([0, 1, 0, -1]), 4, 2).length, 2);

  const resampler = new StatefulLinearResampler();
  const first = resampler.process(Float32Array.from([0, 1, 0, -1]), 4, 2);
  const second = resampler.process(Float32Array.from([0, 1, 0, -1]), 4, 2);
  assert.ok(first.length > 0);
  assert.ok(second.length > 0);
}

function testFunAsrProtocol(): void {
  const task = buildRunTask("task-1", {
    model: "fun-asr-realtime-2026-02-28",
    sampleRate: 16_000,
    maxSentenceSilence: 700,
    languageHint: "zh",
    hotwords: ["签到"]
  });
  assert.equal((task.header as { action: string }).action, "run-task");

  assert.deepEqual(
    classifySentence({
      sentence_id: 3,
      begin_time: 100,
      end_time: 1200,
      text: "请签到",
      sentence_end: true
    }),
    {
      kind: "final",
      sentenceId: 3,
      beginTimeMs: 100,
      endTimeMs: 1200,
      text: "请签到"
    }
  );
}

function testFileTranscription(): void {
  assert.deepEqual(
    parseTranscriptionSegments({
      transcripts: [
        {
          sentences: [
            { sentence_id: 1, begin_time: 0, end_time: 1000, text: " 第一段 " },
            { sentence_id: 2, begin_time: 1000, end_time: 1800, text: "" }
          ]
        }
      ]
    }),
    [{ id: "file-1-0", startTime: 0, endTime: 1, text: "第一段" }]
  );

  assert.deepEqual(
    parseTranscriptionSegments({
      properties: { original_duration_in_milliseconds: 2500 },
      transcripts: [{ text: "整段文本" }]
    }),
    [{ id: "file-0", startTime: 0, endTime: 2.5, text: "整段文本" }]
  );
}

testHotwords();
testAudioHelpers();
testFunAsrProtocol();
testFileTranscription();

console.log("Core checks passed.");
