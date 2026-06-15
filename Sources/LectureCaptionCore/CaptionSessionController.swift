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

    private let apiKeyStore: APIKeyStore

    public init(apiKeyStore: APIKeyStore = KeychainAPIKeyStore()) {
        self.apiKeyStore = apiKeyStore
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
        segments.removeAll()
        state = .running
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
        state = .idle
    }

    private func persistAPIKey() {
        do {
            try apiKeyStore.saveAPIKey(apiKey)
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }
}
