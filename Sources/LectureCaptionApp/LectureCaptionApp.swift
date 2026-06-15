import LectureCaptionCore
import SwiftUI

@main
struct LectureCaptionApp: App {
    @StateObject private var controller = CaptionSessionController()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(controller)
                .frame(minWidth: 720, minHeight: 460)
        }
        .windowStyle(.hiddenTitleBar)

        Settings {
            SettingsView()
                .environmentObject(controller)
                .frame(width: 520, height: 320)
        }
    }
}
