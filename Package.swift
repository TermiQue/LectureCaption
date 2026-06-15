// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "LectureCaption",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(name: "LectureCaption", targets: ["LectureCaptionApp"]),
        .library(name: "LectureCaptionCore", targets: ["LectureCaptionCore"])
    ],
    targets: [
        .target(
            name: "LectureCaptionCore"
        ),
        .executableTarget(
            name: "LectureCaptionApp",
            dependencies: ["LectureCaptionCore"],
            resources: [.process("Resources")]
        ),
        .testTarget(
            name: "LectureCaptionCoreTests",
            dependencies: ["LectureCaptionCore"]
        )
    ],
    swiftLanguageModes: [.v5]
)
