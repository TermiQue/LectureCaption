import AppKit
import LectureCaptionCore
import SwiftUI

final class FloatingCaptionPanelController: ObservableObject {
    private var panel: CaptionPanel?
    private var hostingController: NSHostingController<FloatingCaptionView>?

    func update(lines: [String], state: CaptionSessionState) {
        switch state {
        case .running, .paused:
            showIfNeeded()
            hostingController?.rootView = FloatingCaptionView(lines: lines, state: state)
            panel?.orderFrontRegardless()
        case .idle, .stopping, .failed:
            panel?.orderOut(nil)
        }
    }

    private func showIfNeeded() {
        guard panel == nil else { return }

        let panel = CaptionPanel(
            contentRect: NSRect(x: 0, y: 0, width: 820, height: 118),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )

        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.isMovableByWindowBackground = true

        let hostingController = NSHostingController(
            rootView: FloatingCaptionView(lines: [], state: .idle)
        )
        hostingController.view.wantsLayer = true
        hostingController.view.layer?.backgroundColor = NSColor.clear.cgColor

        panel.contentViewController = hostingController
        position(panel)

        self.panel = panel
        self.hostingController = hostingController
    }

    private func position(_ panel: NSPanel) {
        let screenFrame = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let panelSize = panel.frame.size
        let x = screenFrame.midX - panelSize.width / 2
        let y = screenFrame.minY + 64
        panel.setFrameOrigin(NSPoint(x: x, y: y))
    }
}

private final class CaptionPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
