import LectureCaptionCore
import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var controller: CaptionSessionController
    @StateObject private var floatingPanel = FloatingCaptionPanelController()
    @State private var isSettingsPresented = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            header
            controls
            transcriptPreview
            Spacer(minLength: 0)
        }
        .padding(24)
        .background(Color(nsColor: .windowBackgroundColor))
        .onAppear {
            floatingPanel.update(lines: controller.recentCaptionLines, state: controller.state)
        }
        .onChange(of: controller.segments) { _ in
            floatingPanel.update(lines: controller.recentCaptionLines, state: controller.state)
        }
        .onChange(of: controller.state) { newState in
            floatingPanel.update(lines: controller.recentCaptionLines, state: newState)
        }
        .sheet(isPresented: $isSettingsPresented) {
            SettingsView()
                .environmentObject(controller)
                .frame(width: 520, height: 320)
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text("LectureCaption")
                    .font(.system(size: 32, weight: .semibold))
                Text("实时麦克风字幕 · 云端 ASR · Markdown 记录")
                    .foregroundStyle(.secondary)
            }

            Spacer()

            Button {
                isSettingsPresented = true
            } label: {
                Label("设置", systemImage: "gearshape")
            }
            .buttonStyle(.bordered)
        }
    }

    private var controls: some View {
        HStack(spacing: 12) {
            Button {
                Task { await controller.start() }
            } label: {
                Label("开始", systemImage: "record.circle")
            }
            .buttonStyle(.borderedProminent)
            .disabled(controller.state == .running)

            Button {
                controller.pauseOrResume()
            } label: {
                Label(controller.state == .paused ? "继续" : "暂停", systemImage: controller.state == .paused ? "play.circle" : "pause.circle")
            }
            .disabled(controller.state == .idle || controller.state == .stopping)

            Button {
                Task { await controller.stop() }
            } label: {
                Label("结束并保存", systemImage: "stop.circle")
            }
            .disabled(controller.state == .idle || controller.state == .stopping)
        }
    }

    private var transcriptPreview: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label(controller.state.displayName, systemImage: controller.state.systemImage)
                    .font(.headline)
                Spacer()
                Text(controller.selectedModel.displayName)
                    .foregroundStyle(.secondary)
            }

            if let lastError = controller.lastError {
                Text(lastError)
                    .font(.callout)
                    .foregroundStyle(.red)
            }

            if let currentRecordURL = controller.currentRecordURL {
                Text("记录：\(currentRecordURL.path)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
            }

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if controller.segments.isEmpty {
                        Text("等待识别内容")
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 24)
                    } else {
                        ForEach(controller.segments) { segment in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(segment.formattedStartTime)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                Text(segment.cleanedText)
                                    .textSelection(.enabled)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(16)
        .background(Color(nsColor: .controlBackgroundColor))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

private extension CaptionSessionState {
    var displayName: String {
        switch self {
        case .idle: "未开始"
        case .running: "识别中"
        case .paused: "已暂停"
        case .stopping: "正在保存"
        case .failed: "发生错误"
        }
    }

    var systemImage: String {
        switch self {
        case .idle: "circle"
        case .running: "waveform"
        case .paused: "pause.circle"
        case .stopping: "square.and.arrow.down"
        case .failed: "exclamationmark.triangle"
        }
    }
}
