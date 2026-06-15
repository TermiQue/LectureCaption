import Foundation

public struct TextPostProcessor: Equatable {
    public var minimumOverlapCharacters: Int

    public init(minimumOverlapCharacters: Int = 2) {
        self.minimumOverlapCharacters = minimumOverlapCharacters
    }

    public func cleanedText(from rawText: String, previousText: String?) -> String? {
        let normalized = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else { return nil }

        guard let previousText, !previousText.isEmpty else {
            return normalized
        }

        if normalized == previousText {
            return nil
        }

        let overlap = overlapLength(previousText: previousText, newText: normalized)
        guard overlap >= minimumOverlapCharacters else {
            return normalized
        }

        let startIndex = normalized.index(normalized.startIndex, offsetBy: overlap)
        let cropped = normalized[startIndex...].trimmingCharacters(in: .whitespacesAndNewlines)
        return cropped.isEmpty ? nil : String(cropped)
    }

    public func segment(from result: ASRResult, previousSegment: CaptionSegment?) -> CaptionSegment? {
        guard let cleaned = cleanedText(from: result.text, previousText: previousSegment?.cleanedText) else {
            return nil
        }

        return CaptionSegment(
            startTime: result.startTime,
            endTime: result.endTime,
            rawText: result.text,
            cleanedText: cleaned,
            model: result.model
        )
    }

    private func overlapLength(previousText: String, newText: String) -> Int {
        let previousCharacters = Array(previousText)
        let newCharacters = Array(newText)
        let maximum = min(previousCharacters.count, newCharacters.count)

        guard maximum >= minimumOverlapCharacters else { return 0 }

        for length in stride(from: maximum, through: minimumOverlapCharacters, by: -1) {
            let suffix = previousCharacters.suffix(length)
            let prefix = newCharacters.prefix(length)
            if Array(suffix) == Array(prefix) {
                return length
            }
        }

        return 0
    }
}
