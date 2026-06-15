import AVFoundation
import Combine
import Foundation

public enum CaptionSessionState: Equatable {
    case idle
    case running
    case paused
    case stopping
    case failed(String)
}

@MainActor
public final class CaptionSessionController: ObservableObject {
    @Published public var state: CaptionSessionState = .idle
    @Published public var selectedModel: ASRModel = .senseVoiceSmall
    @Published public var usesMockASR = true
    @Published public var apiKey = "" {
        didSet {
            guard apiKey != oldValue else { return }
            persistAPIKey()
        }
    }
    @Published public var configuration = CaptionConfiguration()
    @Published public private(set) var segments: [CaptionSegment] = []
    @Published public private(set) var lastError: String?
    @Published public private(set) var currentRecordURL: URL?

    private let apiKeyStore: APIKeyStore
    private let microphoneCapture: MicrophoneAudioCapture
    private let chunkPipeline: AudioChunkPipeline
    private let chunkWriter: AudioChunkFileWriter
    private let postProcessor: TextPostProcessor
    private let recorder: MarkdownSessionRecorder
    private var activeASRClient: ASRClient?

    public init(
        apiKeyStore: APIKeyStore = KeychainAPIKeyStore(),
        microphoneCapture: MicrophoneAudioCapture = MicrophoneAudioCapture(),
        chunkPipeline: AudioChunkPipeline = AudioChunkPipeline(),
        chunkWriter: AudioChunkFileWriter = AudioChunkFileWriter(),
        postProcessor: TextPostProcessor = TextPostProcessor(),
        recorder: MarkdownSessionRecorder = MarkdownSessionRecorder()
    ) {
        self.apiKeyStore = apiKeyStore
        self.microphoneCapture = microphoneCapture
        self.chunkPipeline = chunkPipeline
        self.chunkWriter = chunkWriter
        self.postProcessor = postProcessor
        self.recorder = recorder
        do {
            self.apiKey = try apiKeyStore.loadAPIKey()
        } catch {
            self.lastError = error.localizedDescription
        }
    }

    public static func preview() -> CaptionSessionController {
        let controller = CaptionSessionController(apiKeyStore: InMemoryAPIKeyStore())
        controller.segments = [
            CaptionSegment(
                startTime: 3,
                endTime: 6,
                rawText: "今天我们主要介绍人工智能在教育中的应用。",
                cleanedText: "今天我们主要介绍人工智能在教育中的应用。",
                model: ASRModel.senseVoiceSmall.rawValue
            )
        ]
        return controller
    }

    public func start() async {
        guard state != .running else { return }

        guard usesMockASR || !apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            fail(with: ASRClientError.missingAPIKey)
            return
        }

        let hasPermission = await microphoneCapture.requestPermission()
        guard hasPermission else {
            fail(with: AudioCaptureError.microphonePermissionDenied)
            return
        }

        segments.removeAll()
        lastError = nil
        chunkPipeline.update(configuration: configuration)
        chunkPipeline.reset()
        activeASRClient = makeASRClient()

        do {
            currentRecordURL = try recorder.start(
                metadata: RecordingSessionMetadata(
                    model: selectedModel,
                    configuration: configuration
                )
            )
        } catch {
            fail(with: error)
            return
        }

        microphoneCapture.onBuffer = { [weak self] buffer in
            Task { @MainActor in
                await self?.handleCapturedBuffer(buffer)
            }
        }

        do {
            try microphoneCapture.start()
            state = .running
        } catch {
            fail(with: error)
        }
    }

    public func pauseOrResume() {
        switch state {
        case .running:
            state = .paused
        case .paused:
            state = .running
        default:
            break
        }
    }

    public func stop() async {
        guard state != .idle else { return }
        state = .stopping
        microphoneCapture.stop()
        microphoneCapture.onBuffer = nil
        activeASRClient = nil
        chunkPipeline.reset()
        try? recorder.finish()
        state = .idle
    }

    public var recentCaptionLines: [String] {
        Array(segments.suffix(configuration.maxCaptionLines).map(\.cleanedText))
    }

    private func persistAPIKey() {
        do {
            try apiKeyStore.saveAPIKey(apiKey)
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }

    private func makeASRClient() -> ASRClient {
        let client: ASRClient

        if usesMockASR {
            client = MockASRClient()
        } else {
            client = SiliconFlowASRClient(apiKey: apiKey, model: selectedModel)
        }

        return RetryingASRClient(baseClient: client)
    }

    private func handleCapturedBuffer(_ buffer: AVAudioPCMBuffer) async {
        guard state == .running, let activeASRClient else { return }

        let chunks = chunkPipeline.append(buffer: buffer).filter(\.hasSpeech)

        for chunk in chunks {
            do {
                let audioFileURL = try chunkWriter.write(chunk)
                let result = try await activeASRClient.transcribe(
                    audioFileURL: audioFileURL,
                    metadata: chunk.metadata
                )
                try? FileManager.default.removeItem(at: audioFileURL)

                guard state == .running else { return }
                append(result: result)
            } catch {
                fail(with: error)
            }
        }
    }

    private func append(result: ASRResult) {
        guard let segment = postProcessor.segment(from: result, previousSegment: segments.last) else {
            return
        }

        segments.append(segment)

        do {
            try recorder.append(segment: segment)
        } catch {
            lastError = error.localizedDescription
        }
    }

    private func fail(with error: Error) {
        lastError = error.localizedDescription
        state = .failed(error.localizedDescription)
        microphoneCapture.stop()
        try? recorder.finish()
    }
}
