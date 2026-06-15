import Foundation

public protocol ASRClient {
    func transcribe(audioFileURL: URL, metadata: AudioChunkMetadata) async throws -> ASRResult
}

public enum ASRClientError: LocalizedError, Equatable {
    case missingAPIKey
    case emptyResponse
    case unsupportedMode
    case invalidResponse
    case requestFailed(statusCode: Int, body: String)
    case missingTextField

    public var errorDescription: String? {
        switch self {
        case .missingAPIKey:
            "请先在设置中填写 API Key"
        case .emptyResponse:
            "语音识别返回空文本"
        case .unsupportedMode:
            "当前识别模式尚未接入"
        case .invalidResponse:
            "语音识别服务返回了无效响应"
        case .requestFailed(let statusCode, let body):
            "语音识别请求失败：HTTP \(statusCode) \(body)"
        case .missingTextField:
            "语音识别响应中缺少 text 字段"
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

public final class RetryingASRClient: ASRClient {
    private let baseClient: ASRClient
    private let maxAttempts: Int
    private let retryDelaysNanoseconds: [UInt64]

    public init(
        baseClient: ASRClient,
        maxAttempts: Int = 3,
        retryDelaysNanoseconds: [UInt64] = [0, 1_000_000_000]
    ) {
        self.baseClient = baseClient
        self.maxAttempts = max(1, maxAttempts)
        self.retryDelaysNanoseconds = retryDelaysNanoseconds
    }

    public func transcribe(audioFileURL: URL, metadata: AudioChunkMetadata) async throws -> ASRResult {
        var lastError: Error?

        for attempt in 1...maxAttempts {
            do {
                return try await baseClient.transcribe(
                    audioFileURL: audioFileURL,
                    metadata: metadata
                )
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                lastError = error

                guard attempt < maxAttempts else {
                    break
                }

                let delayIndex = attempt - 1
                if retryDelaysNanoseconds.indices.contains(delayIndex) {
                    let delay = retryDelaysNanoseconds[delayIndex]
                    if delay > 0 {
                        try await Task.sleep(nanoseconds: delay)
                    }
                }
            }
        }

        throw lastError ?? ASRClientError.emptyResponse
    }
}

public final class SiliconFlowASRClient: ASRClient {
    private let apiKey: String
    private let model: ASRModel
    private let endpoint: URL
    private let session: URLSession

    public init(
        apiKey: String,
        model: ASRModel = .senseVoiceSmall,
        endpoint: URL = URL(string: "https://api.siliconflow.cn/v1/audio/transcriptions")!,
        session: URLSession = .shared
    ) {
        self.apiKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        self.model = model
        self.endpoint = endpoint
        self.session = session
    }

    public func transcribe(audioFileURL: URL, metadata: AudioChunkMetadata) async throws -> ASRResult {
        guard !apiKey.isEmpty else {
            throw ASRClientError.missingAPIKey
        }

        let boundary = "Boundary-\(UUID().uuidString)"
        let audioData = try Data(contentsOf: audioFileURL)

        var body = Data()
        body.appendMultipartField(name: "model", value: model.rawValue, boundary: boundary)
        body.appendMultipartFile(
            name: "file",
            filename: audioFileURL.lastPathComponent,
            mimeType: "audio/wav",
            data: audioData,
            boundary: boundary
        )
        body.appendString("--\(boundary)--\r\n")

        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = body

        let (responseData, response) = try await session.data(for: request)

        guard let httpResponse = response as? HTTPURLResponse else {
            throw ASRClientError.invalidResponse
        }

        guard 200..<300 ~= httpResponse.statusCode else {
            let body = String(data: responseData, encoding: .utf8) ?? ""
            throw ASRClientError.requestFailed(statusCode: httpResponse.statusCode, body: body)
        }

        let text = try Self.extractText(from: responseData)
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ASRClientError.emptyResponse
        }

        return ASRResult(
            text: text,
            model: model.rawValue,
            startTime: metadata.startTime,
            endTime: metadata.endTime,
            rawResponse: String(data: responseData, encoding: .utf8)
        )
    }

    private static func extractText(from data: Data) throws -> String {
        let object = try JSONSerialization.jsonObject(with: data)
        guard let dictionary = object as? [String: Any] else {
            throw ASRClientError.invalidResponse
        }

        if let text = dictionary["text"] as? String {
            return text
        }

        if let data = dictionary["data"] as? [String: Any],
           let text = data["text"] as? String {
            return text
        }

        throw ASRClientError.missingTextField
    }
}

private extension Data {
    mutating func appendString(_ string: String) {
        append(Data(string.utf8))
    }

    mutating func appendMultipartField(name: String, value: String, boundary: String) {
        appendString("--\(boundary)\r\n")
        appendString("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n")
        appendString("\(value)\r\n")
    }

    mutating func appendMultipartFile(
        name: String,
        filename: String,
        mimeType: String,
        data: Data,
        boundary: String
    ) {
        appendString("--\(boundary)\r\n")
        appendString("Content-Disposition: form-data; name=\"\(name)\"; filename=\"\(filename)\"\r\n")
        appendString("Content-Type: \(mimeType)\r\n\r\n")
        append(data)
        appendString("\r\n")
    }
}
