import Foundation

public struct RecordingSessionMetadata: Equatable {
    public let startedAt: Date
    public let model: ASRModel
    public let audioSource: String
    public let configuration: CaptionConfiguration

    public init(
        startedAt: Date = Date(),
        model: ASRModel,
        audioSource: String = "麦克风",
        configuration: CaptionConfiguration
    ) {
        self.startedAt = startedAt
        self.model = model
        self.audioSource = audioSource
        self.configuration = configuration
    }
}

public final class MarkdownSessionRecorder {
    private let directoryURL: URL
    private let fileManager: FileManager
    private var fileHandle: FileHandle?

    public private(set) var currentFileURL: URL?

    public init(
        directoryURL: URL = MarkdownSessionRecorder.defaultDirectoryURL(),
        fileManager: FileManager = .default
    ) {
        self.directoryURL = directoryURL
        self.fileManager = fileManager
    }

    public func start(metadata: RecordingSessionMetadata) throws -> URL {
        try finish()
        try fileManager.createDirectory(at: directoryURL, withIntermediateDirectories: true)

        let fileURL = directoryURL.appendingPathComponent(Self.fileName(for: metadata.startedAt))
        let header = Self.header(for: metadata)
        try header.write(to: fileURL, atomically: true, encoding: .utf8)

        fileHandle = try FileHandle(forWritingTo: fileURL)
        try fileHandle?.seekToEnd()
        currentFileURL = fileURL

        return fileURL
    }

    public func append(segment: CaptionSegment) throws {
        guard let fileHandle else { return }

        let line = "[\(segment.formattedStartTime)] \(segment.cleanedText)\n"
        guard let data = line.data(using: .utf8) else { return }
        try fileHandle.write(contentsOf: data)
    }

    public func finish() throws {
        if let fileHandle {
            try fileHandle.close()
        }
        fileHandle = nil
    }

    public static func defaultDirectoryURL() -> URL {
        let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
        return (documents ?? FileManager.default.temporaryDirectory)
            .appendingPathComponent("LectureCaption/Transcripts", isDirectory: true)
    }

    private static func fileName(for date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd_HH-mm-ss"
        return "\(formatter.string(from: date))_lecture_caption.md"
    }

    private static func header(for metadata: RecordingSessionMetadata) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "yyyy-MM-dd HH:mm:ss"

        return """
        # LectureCaption 讲座记录

        ## 基本信息

        - 时间：\(formatter.string(from: metadata.startedAt))
        - 识别模型：\(metadata.model.rawValue)
        - 音频来源：\(metadata.audioSource)
        - 切片长度：\(String(format: "%.1f", metadata.configuration.chunkDuration)) 秒
        - 重叠窗口：\(String(format: "%.1f", metadata.configuration.overlapDuration)) 秒
        - 目标采样率：\(Int(metadata.configuration.targetSampleRate)) Hz

        ## 实时转写

        """
    }
}
