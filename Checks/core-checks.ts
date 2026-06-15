import { AudioChunkPipeline, containsSpeech, encodeWav, resampleLinear } from "../src/shared/audio";
import {
  extractSiliconFlowErrorMessage,
  extractTranscriptionText,
  summarizeResponseShape
} from "../src/shared/asr-response";
import { cleanRecognizedText } from "../src/shared/text";
import type { CaptionConfiguration } from "../src/shared/types";
import { formatTimestamp } from "../src/shared/types";

function expect(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function checkVAD(): void {
  expect(containsSpeech(new Float32Array([0.1, -0.1, 0.1, -0.1]), 0.05), "VAD should detect speech");
  expect(!containsSpeech(new Float32Array([0.01, -0.01, 0.01, -0.01]), 0.05), "VAD should reject quiet samples");
}

function checkResampling(): void {
  const result = resampleLinear(new Float32Array([0, 1, 0, -1]), 4, 2);
  expect(result.length === 2, "Resampling should produce expected output length");
  expect(result[0] === 0 && result[1] === 0, "Resampling should sample expected positions");
}

function checkChunking(): void {
  const configuration: CaptionConfiguration = {
    chunkDuration: 3,
    overlapDuration: 0.5,
    targetSampleRate: 10,
    vadThreshold: 0.01,
    maxCaptionLines: 2
  };
  const pipeline = new AudioChunkPipeline(configuration);
  const chunks = pipeline.append(new Float32Array(Array.from({ length: 55 }, () => 0.2)), 10);

  expect(chunks.length === 2, "Expected two chunks");
  expect(chunks[0].metadata.startTime === 0, "First chunk should start at 0");
  expect(chunks[0].metadata.endTime === 3, "First chunk should end at 3");
  expect(chunks[1].metadata.startTime === 2.5, "Second chunk should start at 2.5");
  expect(chunks[1].metadata.endTime === 5.5, "Second chunk should end at 5.5");
  expect(chunks.every((chunk) => chunk.hasSpeech), "Chunks should have speech");
}

function checkTextPostProcessing(): void {
  expect(
    cleanRecognizedText("今天我们主要介绍人工智能", "今天我们主要介绍人工智能") === null,
    "Exact duplicates should be dropped"
  );
  expect(
    cleanRecognizedText("人工智能在教育中的应用", "今天我们主要介绍人工智能") === "在教育中的应用",
    "Overlap should be cropped"
  );
}

function checkWavEncoding(): void {
  const wav = encodeWav(new Float32Array([0, 0.5, -0.5]), 16_000);
  const view = new DataView(wav);
  const riff = String.fromCharCode(...new Uint8Array(wav.slice(0, 4)));
  const wave = String.fromCharCode(...new Uint8Array(wav.slice(8, 12)));
  expect(riff === "RIFF", "WAV should start with RIFF");
  expect(wave === "WAVE", "WAV should include WAVE signature");
  expect(view.getUint32(24, true) === 16_000, "WAV sample rate should be encoded");
}

function checkFormatting(): void {
  expect(formatTimestamp(3) === "00:03", "Short timestamp should format as mm:ss");
  expect(formatTimestamp(3661) === "01:01:01", "Long timestamp should format as hh:mm:ss");
}

function checkASRResponseParsing(): void {
  expect(extractTranscriptionText({ text: "直接文本" }) === "直接文本", "Should parse text");
  expect(extractTranscriptionText({ data: "data 文本" }) === "data 文本", "Should parse string data");
  expect(extractTranscriptionText({ data: { text: "嵌套文本" } }) === "嵌套文本", "Should parse data.text");
  expect(extractTranscriptionText({ result: "结果文本" }) === "结果文本", "Should parse result");
  expect(
    extractTranscriptionText({ choices: [{ message: { content: "消息文本" } }] }) === "消息文本",
    "Should parse choice message content"
  );
  expect(
    extractTranscriptionText({ code: 20012, message: "Bad request", data: "not transcription" }) === null,
    "Should not parse SiliconFlow error data as transcription"
  );
  expect(
    extractSiliconFlowErrorMessage({ code: 20012, message: "Bad request", data: "details" })?.includes("Bad request") === true,
    "Should extract SiliconFlow error message"
  );
  expect(
    summarizeResponseShape({ data: { result: "x" }, code: 200 }).includes("data:object"),
    "Should summarize response shape"
  );
}

checkVAD();
checkResampling();
checkChunking();
checkTextPostProcessing();
checkWavEncoding();
checkFormatting();
checkASRResponseParsing();

console.log("LectureCaption TypeScript checks passed");
