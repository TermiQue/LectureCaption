import AVFoundation
import Foundation

public enum AudioCaptureError: LocalizedError, Equatable {
    case microphonePermissionDenied
    case noInputFormat

    public var errorDescription: String? {
        switch self {
        case .microphonePermissionDenied:
            "麦克风权限未开启"
        case .noInputFormat:
            "无法读取麦克风输入格式"
        }
    }
}

public final class MicrophoneAudioCapture {
    private let engine: AVAudioEngine
    private let bufferSize: AVAudioFrameCount

    public var onBuffer: ((AVAudioPCMBuffer) -> Void)?

    public init(
        engine: AVAudioEngine = AVAudioEngine(),
        bufferSize: AVAudioFrameCount = 1024
    ) {
        self.engine = engine
        self.bufferSize = bufferSize
    }

    public var isRunning: Bool {
        engine.isRunning
    }

    public func requestPermission() async -> Bool {
        let status = AVCaptureDevice.authorizationStatus(for: .audio)

        switch status {
        case .authorized:
            return true
        case .notDetermined:
            return await withCheckedContinuation { continuation in
                AVCaptureDevice.requestAccess(for: .audio) { granted in
                    continuation.resume(returning: granted)
                }
            }
        case .denied, .restricted:
            return false
        @unknown default:
            return false
        }
    }

    public func start() throws {
        guard engine.inputNode.inputFormat(forBus: 0).channelCount > 0 else {
            throw AudioCaptureError.noInputFormat
        }

        let inputNode = engine.inputNode
        let format = inputNode.outputFormat(forBus: 0)

        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: bufferSize, format: format) { [weak self] buffer, _ in
            guard let copied = buffer.copyForProcessing() else { return }
            self?.onBuffer?(copied)
        }

        engine.prepare()
        try engine.start()
    }

    public func stop() {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
    }
}

private extension AVAudioPCMBuffer {
    func copyForProcessing() -> AVAudioPCMBuffer? {
        guard let copy = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameCapacity) else {
            return nil
        }

        copy.frameLength = frameLength

        if let source = floatChannelData, let destination = copy.floatChannelData {
            let channels = Int(format.channelCount)
            let frames = Int(frameLength)
            for channel in 0..<channels {
                destination[channel].update(from: source[channel], count: frames)
            }
        }

        return copy
    }
}
