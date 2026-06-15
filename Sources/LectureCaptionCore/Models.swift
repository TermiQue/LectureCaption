import Foundation

public enum ASRModel: String, CaseIterable, Identifiable, Codable {
    case senseVoiceSmall = "FunAudioLLM/SenseVoiceSmall"
    case teleSpeechASR = "TeleAI/TeleSpeechASR"

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .senseVoiceSmall: "SenseVoiceSmall"
        case .teleSpeechASR: "TeleSpeechASR"
        }
    }
}

public struct CaptionConfiguration: Equatable {
    public var chunkDuration: TimeInterval
    public var overlapDuration: TimeInterval
    public var targetSampleRate: Double
    public var vadThreshold: Float
    public var maxCaptionLines: Int

    public init(
        chunkDuration: TimeInterval = 3.0,
        overlapDuration: TimeInterval = 0.5,
        targetSampleRate: Double = 16_000,
        vadThreshold: Float = 0.012,
        maxCaptionLines: Int = 2
    ) {
        self.chunkDuration = chunkDuration
        self.overlapDuration = overlapDuration
        self.targetSampleRate = targetSampleRate
        self.vadThreshold = vadThreshold
        self.maxCaptionLines = maxCaptionLines
    }
}

public struct CaptionSegment: Identifiable, Equatable, Codable {
    public let id: UUID
    public let startTime: TimeInterval
    public let endTime: TimeInterval
    public let rawText: String
    public let cleanedText: String
    public let model: String

    public init(
        id: UUID = UUID(),
        startTime: TimeInterval,
        endTime: TimeInterval,
        rawText: String,
        cleanedText: String,
        model: String
    ) {
        self.id = id
        self.startTime = startTime
        self.endTime = endTime
        self.rawText = rawText
        self.cleanedText = cleanedText
        self.model = model
    }

    public var formattedStartTime: String {
        TimeFormatter.timestamp(from: startTime)
    }
}

public struct AudioChunkMetadata: Equatable, Codable {
    public let index: Int
    public let startTime: TimeInterval
    public let endTime: TimeInterval
    public let sampleRate: Double
    public let overlapDuration: TimeInterval

    public init(
        index: Int,
        startTime: TimeInterval,
        endTime: TimeInterval,
        sampleRate: Double,
        overlapDuration: TimeInterval
    ) {
        self.index = index
        self.startTime = startTime
        self.endTime = endTime
        self.sampleRate = sampleRate
        self.overlapDuration = overlapDuration
    }
}

public struct ASRResult: Equatable, Codable {
    public let text: String
    public let model: String
    public let startTime: TimeInterval
    public let endTime: TimeInterval
    public let rawResponse: String?

    public init(
        text: String,
        model: String,
        startTime: TimeInterval,
        endTime: TimeInterval,
        rawResponse: String? = nil
    ) {
        self.text = text
        self.model = model
        self.startTime = startTime
        self.endTime = endTime
        self.rawResponse = rawResponse
    }
}

enum TimeFormatter {
    static func timestamp(from seconds: TimeInterval) -> String {
        let totalSeconds = Int(seconds.rounded(.down))
        let hours = totalSeconds / 3600
        let minutes = (totalSeconds % 3600) / 60
        let secs = totalSeconds % 60

        if hours > 0 {
            return String(format: "%02d:%02d:%02d", hours, minutes, secs)
        }

        return String(format: "%02d:%02d", minutes, secs)
    }
}
