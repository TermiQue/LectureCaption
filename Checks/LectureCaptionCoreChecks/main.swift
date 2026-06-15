import Foundation
import LectureCaptionCore

@main
enum LectureCaptionCoreChecks {
    static func main() async throws {
        try testRMSVoiceActivityDetector()
        try testAudioChunkPipeline()
        try testTextPostProcessor()
        try testMarkdownSessionRecorder()
        try await testRetryingASRClient()

        print("LectureCaptionCoreChecks passed")
    }

    private static func testRMSVoiceActivityDetector() throws {
        let detector = RMSVoiceActivityDetector(threshold: 0.05)

        try expect(
            detector.containsSpeech(samples: [0.1, -0.1, 0.1, -0.1]),
            "RMS should detect speech above threshold"
        )
        try expect(
            !detector.containsSpeech(samples: [0.01, -0.01, 0.01, -0.01]),
            "RMS should reject quiet samples"
        )
    }

    private static func testAudioChunkPipeline() throws {
        let configuration = CaptionConfiguration(
            chunkDuration: 3,
            overlapDuration: 0.5,
            targetSampleRate: 10,
            vadThreshold: 0.01
        )
        let pipeline = AudioChunkPipeline(configuration: configuration)
        let chunks = pipeline.append(samples: Array(repeating: 0.2, count: 55), inputSampleRate: 10)

        try expect(chunks.count == 2, "Expected two overlapping chunks")
        try expect(chunks[0].metadata.index == 1, "First chunk index should be 1")
        try expect(chunks[0].metadata.startTime == 0, "First chunk should start at 0")
        try expect(chunks[0].metadata.endTime == 3, "First chunk should end at 3")
        try expect(chunks[1].metadata.index == 2, "Second chunk index should be 2")
        try expect(chunks[1].metadata.startTime == 2.5, "Second chunk should start at 2.5")
        try expect(chunks[1].metadata.endTime == 5.5, "Second chunk should end at 5.5")
        try expect(chunks.allSatisfy(\.hasSpeech), "Loud chunks should be marked as speech")

        let quietPipeline = AudioChunkPipeline(
            configuration: CaptionConfiguration(
                chunkDuration: 1,
                overlapDuration: 0,
                targetSampleRate: 10,
                vadThreshold: 0.01
            )
        )
        let quietChunks = quietPipeline.append(samples: Array(repeating: 0.001, count: 10), inputSampleRate: 10)
        try expect(quietChunks.count == 1, "Expected one quiet chunk")
        try expect(!quietChunks[0].hasSpeech, "Quiet chunk should not be marked as speech")
    }

    private static func testTextPostProcessor() throws {
        let processor = TextPostProcessor()

        try expect(
            processor.cleanedText(
                from: "今天我们主要介绍人工智能",
                previousText: "今天我们主要介绍人工智能"
            ) == nil,
            "Exact duplicate text should be dropped"
        )

        let cleaned = processor.cleanedText(
            from: "人工智能在教育中的应用",
            previousText: "今天我们主要介绍人工智能"
        )
        try expect(cleaned == "在教育中的应用", "Overlapping prefix should be cropped")
    }

    private static func testMarkdownSessionRecorder() throws {
        let directoryURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("LectureCaptionChecks-\(UUID().uuidString)", isDirectory: true)
        let recorder = MarkdownSessionRecorder(directoryURL: directoryURL)
        let metadata = RecordingSessionMetadata(
            startedAt: Date(timeIntervalSince1970: 1_780_000_000),
            model: .senseVoiceSmall,
            configuration: CaptionConfiguration(chunkDuration: 3, overlapDuration: 0.5)
        )
        let segment = CaptionSegment(
            startTime: 3,
            endTime: 6,
            rawText: "今天我们主要介绍人工智能。",
            cleanedText: "今天我们主要介绍人工智能。",
            model: ASRModel.senseVoiceSmall.rawValue
        )

        let fileURL = try recorder.start(metadata: metadata)
        try recorder.append(segment: segment)
        try recorder.finish()

        let content = try String(contentsOf: fileURL, encoding: .utf8)
        try expect(content.contains("# LectureCaption 讲座记录"), "Markdown header missing")
        try expect(content.contains("- 识别模型：FunAudioLLM/SenseVoiceSmall"), "Model metadata missing")
        try expect(content.contains("[00:03] 今天我们主要介绍人工智能。"), "Segment line missing")

        try? FileManager.default.removeItem(at: directoryURL)
    }

    private static func testRetryingASRClient() async throws {
        let baseClient = FlakyASRClient(succeedOnAttempt: 3)
        let retryingClient = RetryingASRClient(
            baseClient: baseClient,
            maxAttempts: 3,
            retryDelaysNanoseconds: [0, 0]
        )
        let metadata = AudioChunkMetadata(
            index: 1,
            startTime: 0,
            endTime: 3,
            sampleRate: 16_000,
            overlapDuration: 0.5
        )

        let result = try await retryingClient.transcribe(
            audioFileURL: URL(fileURLWithPath: "/tmp/mock.wav"),
            metadata: metadata
        )

        try expect(result.text == "识别成功", "Retrying client should return final success")
        let attemptCount = await baseClient.attemptCount
        try expect(attemptCount == 3, "Retrying client should make three attempts")
    }

    private static func expect(_ condition: @autoclosure () -> Bool, _ message: String) throws {
        if !condition() {
            throw CheckFailure(message: message)
        }
    }
}

private struct CheckFailure: LocalizedError {
    let message: String

    var errorDescription: String? {
        message
    }
}

private actor FlakyASRClient: ASRClient {
    private let succeedOnAttempt: Int
    private var attempts = 0

    init(succeedOnAttempt: Int) {
        self.succeedOnAttempt = succeedOnAttempt
    }

    var attemptCount: Int {
        attempts
    }

    func transcribe(audioFileURL: URL, metadata: AudioChunkMetadata) async throws -> ASRResult {
        attempts += 1

        if attempts < succeedOnAttempt {
            throw ASRClientError.emptyResponse
        }

        return ASRResult(
            text: "识别成功",
            model: "TestModel",
            startTime: metadata.startTime,
            endTime: metadata.endTime
        )
    }
}
