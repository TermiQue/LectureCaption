import AVFoundation
import Foundation

public enum AudioChunkFileWriterError: LocalizedError, Equatable {
    case invalidFormat
    case missingChannelData

    public var errorDescription: String? {
        switch self {
        case .invalidFormat:
            "无法创建音频写出格式"
        case .missingChannelData:
            "无法写入音频采样数据"
        }
    }
}

public final class AudioChunkFileWriter {
    private let directoryURL: URL
    private let fileManager: FileManager

    public init(
        directoryURL: URL = FileManager.default.temporaryDirectory.appendingPathComponent("LectureCaption/TemporaryAudio", isDirectory: true),
        fileManager: FileManager = .default
    ) {
        self.directoryURL = directoryURL
        self.fileManager = fileManager
    }

    public func write(_ chunk: AudioChunk) throws -> URL {
        try fileManager.createDirectory(at: directoryURL, withIntermediateDirectories: true)

        let fileURL = directoryURL.appendingPathComponent(
            String(format: "chunk_%04d.wav", chunk.metadata.index)
        )

        guard let format = AVAudioFormat(
            standardFormatWithSampleRate: chunk.metadata.sampleRate,
            channels: 1
        ) else {
            throw AudioChunkFileWriterError.invalidFormat
        }

        guard let buffer = AVAudioPCMBuffer(
            pcmFormat: format,
            frameCapacity: AVAudioFrameCount(chunk.samples.count)
        ) else {
            throw AudioChunkFileWriterError.invalidFormat
        }

        buffer.frameLength = AVAudioFrameCount(chunk.samples.count)

        guard let channel = buffer.floatChannelData?.pointee else {
            throw AudioChunkFileWriterError.missingChannelData
        }

        chunk.samples.withUnsafeBufferPointer { source in
            channel.update(from: source.baseAddress!, count: chunk.samples.count)
        }

        let file = try AVAudioFile(forWriting: fileURL, settings: format.settings)
        try file.write(from: buffer)

        return fileURL
    }
}
