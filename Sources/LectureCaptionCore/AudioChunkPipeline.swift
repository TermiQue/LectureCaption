import AVFoundation
import Foundation

public struct AudioChunk: Equatable {
    public let metadata: AudioChunkMetadata
    public let samples: [Float]
    public let hasSpeech: Bool

    public init(metadata: AudioChunkMetadata, samples: [Float], hasSpeech: Bool) {
        self.metadata = metadata
        self.samples = samples
        self.hasSpeech = hasSpeech
    }
}

public final class AudioChunkPipeline {
    private var configuration: CaptionConfiguration
    private var detector: RMSVoiceActivityDetector
    private var bufferedSamples: [Float] = []
    private var baseSampleIndex = 0
    private var totalSamplesReceived = 0
    private var nextChunkStartSample = 0
    private var nextChunkIndex = 1

    public init(configuration: CaptionConfiguration = CaptionConfiguration()) {
        self.configuration = configuration
        self.detector = RMSVoiceActivityDetector(threshold: configuration.vadThreshold)
    }

    public func update(configuration: CaptionConfiguration) {
        self.configuration = configuration
        self.detector = RMSVoiceActivityDetector(threshold: configuration.vadThreshold)
    }

    public func reset() {
        bufferedSamples.removeAll(keepingCapacity: true)
        baseSampleIndex = 0
        totalSamplesReceived = 0
        nextChunkStartSample = 0
        nextChunkIndex = 1
    }

    public func append(buffer: AVAudioPCMBuffer) -> [AudioChunk] {
        let samples = Self.downmixToMonoSamples(from: buffer)
        return append(samples: samples, inputSampleRate: buffer.format.sampleRate)
    }

    public func append(samples: [Float], inputSampleRate: Double) -> [AudioChunk] {
        guard !samples.isEmpty else { return [] }

        let normalizedSamples = Self.resample(
            samples: samples,
            inputSampleRate: inputSampleRate,
            outputSampleRate: configuration.targetSampleRate
        )

        bufferedSamples.append(contentsOf: normalizedSamples)
        totalSamplesReceived += normalizedSamples.count

        let chunkSampleCount = max(1, Int(configuration.chunkDuration * configuration.targetSampleRate))
        let overlapSampleCount = max(0, Int(configuration.overlapDuration * configuration.targetSampleRate))
        let stepSampleCount = max(1, chunkSampleCount - overlapSampleCount)

        var chunks: [AudioChunk] = []

        while baseSampleIndex + bufferedSamples.count - nextChunkStartSample >= chunkSampleCount {
            let localStart = nextChunkStartSample - baseSampleIndex
            let localEnd = localStart + chunkSampleCount
            let chunkSamples = Array(bufferedSamples[localStart..<localEnd])
            let startTime = Double(nextChunkStartSample) / configuration.targetSampleRate
            let endTime = Double(nextChunkStartSample + chunkSampleCount) / configuration.targetSampleRate

            let metadata = AudioChunkMetadata(
                index: nextChunkIndex,
                startTime: startTime,
                endTime: endTime,
                sampleRate: configuration.targetSampleRate,
                overlapDuration: configuration.overlapDuration
            )

            chunks.append(
                AudioChunk(
                    metadata: metadata,
                    samples: chunkSamples,
                    hasSpeech: detector.containsSpeech(samples: chunkSamples)
                )
            )

            nextChunkStartSample += stepSampleCount
            nextChunkIndex += 1
        }

        trimConsumedSamples()
        return chunks
    }

    private func trimConsumedSamples() {
        let samplesToRemove = nextChunkStartSample - baseSampleIndex
        guard samplesToRemove > 0, samplesToRemove <= bufferedSamples.count else {
            return
        }

        bufferedSamples.removeFirst(samplesToRemove)
        baseSampleIndex = nextChunkStartSample
    }

    static func downmixToMonoSamples(from buffer: AVAudioPCMBuffer) -> [Float] {
        guard let channelData = buffer.floatChannelData else { return [] }

        let channelCount = Int(buffer.format.channelCount)
        let frameCount = Int(buffer.frameLength)
        guard channelCount > 0, frameCount > 0 else { return [] }

        var samples = Array(repeating: Float(0), count: frameCount)

        for frame in 0..<frameCount {
            var mixed = Float(0)
            for channel in 0..<channelCount {
                mixed += channelData[channel][frame]
            }
            samples[frame] = mixed / Float(channelCount)
        }

        return samples
    }

    static func resample(
        samples: [Float],
        inputSampleRate: Double,
        outputSampleRate: Double
    ) -> [Float] {
        guard !samples.isEmpty else { return [] }
        guard inputSampleRate > 0, outputSampleRate > 0 else { return samples }
        guard abs(inputSampleRate - outputSampleRate) > .ulpOfOne else { return samples }

        let outputCount = max(1, Int(Double(samples.count) * outputSampleRate / inputSampleRate))
        let ratio = inputSampleRate / outputSampleRate

        return (0..<outputCount).map { index in
            let position = Double(index) * ratio
            let lowerIndex = min(Int(position.rounded(.down)), samples.count - 1)
            let upperIndex = min(lowerIndex + 1, samples.count - 1)
            let fraction = Float(position - Double(lowerIndex))
            return samples[lowerIndex] + (samples[upperIndex] - samples[lowerIndex]) * fraction
        }
    }
}
