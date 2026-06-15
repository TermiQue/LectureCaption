import Foundation

public protocol ASRClient {
    func transcribe(audioFileURL: URL, metadata: AudioChunkMetadata) async throws -> ASRResult
}

public enum ASRClientError: LocalizedError, Equatable {
    case missingAPIKey
    case emptyResponse
    case unsupportedMode

    public var errorDescription: String? {
        switch self {
        case .missingAPIKey:
            "请先在设置中填写 API Key"
        case .emptyResponse:
            "语音识别返回空文本"
        case .unsupportedMode:
            "当前识别模式尚未接入"
        }
    }
}

public actor MockASRClient: ASRClient {
    private let responses: [String]
    private let delayNanoseconds: UInt64
    private var index = 0

    public init(
        responses: [String] = [
            "今天我们主要介绍人工智能在教育中的应用。",
            "首先来看第一个问题，什么是大模型。",
            "大模型的核心特点是参数规模较大，并且能够处理复杂任务。"
        ],
        delayNanoseconds: UInt64 = 250_000_000
    ) {
        self.responses = responses
        self.delayNanoseconds = delayNanoseconds
    }

    public func transcribe(audioFileURL: URL, metadata: AudioChunkMetadata) async throws -> ASRResult {
        try await Task.sleep(nanoseconds: delayNanoseconds)

        guard !responses.isEmpty else {
            throw ASRClientError.emptyResponse
        }

        let text = responses[index % responses.count]
        index += 1

        return ASRResult(
            text: text,
            model: "MockASR",
            startTime: metadata.startTime,
            endTime: metadata.endTime,
            rawResponse: nil
        )
    }
}
