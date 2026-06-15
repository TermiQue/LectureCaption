import Foundation

public struct RMSVoiceActivityDetector: Equatable {
    public var threshold: Float

    public init(threshold: Float = 0.012) {
        self.threshold = threshold
    }

    public func rms(samples: [Float]) -> Float {
        guard !samples.isEmpty else { return 0 }

        let sumOfSquares = samples.reduce(Float(0)) { partial, sample in
            partial + sample * sample
        }

        return sqrt(sumOfSquares / Float(samples.count))
    }

    public func containsSpeech(samples: [Float]) -> Bool {
        rms(samples: samples) >= threshold
    }
}
