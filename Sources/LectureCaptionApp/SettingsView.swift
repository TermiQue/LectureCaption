import LectureCaptionCore
import SwiftUI

struct SettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var controller: CaptionSessionController
    @State private var apiKeyDraft = ""
    @State private var hasLoadedDraft = false

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Form {
                Picker("识别模型", selection: $controller.selectedModel) {
                    ForEach(ASRModel.allCases) { model in
                        Text(model.displayName).tag(model)
                    }
                }

                Toggle("使用 Mock ASR 调试", isOn: $controller.usesMockASR)

                SecureField("SiliconFlow API Key", text: $apiKeyDraft)
                    .textFieldStyle(.roundedBorder)

                Stepper(value: $controller.configuration.chunkDuration, in: 1.5...6.0, step: 0.5) {
                    Text("切片长度：\(controller.configuration.chunkDuration, specifier: "%.1f") 秒")
                }

                Stepper(value: $controller.configuration.overlapDuration, in: 0.0...1.5, step: 0.1) {
                    Text("重叠窗口：\(controller.configuration.overlapDuration, specifier: "%.1f") 秒")
                }
            }

            HStack {
                Spacer()

                Button("关闭") {
                    dismiss()
                }

                Button("保存密钥") {
                    controller.apiKey = apiKeyDraft
                    dismiss()
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(20)
        .frame(minWidth: 460, minHeight: 280)
        .onAppear {
            guard !hasLoadedDraft else { return }
            apiKeyDraft = controller.apiKey
            hasLoadedDraft = true
        }
    }
}
