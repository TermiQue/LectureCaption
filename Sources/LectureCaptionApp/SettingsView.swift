import LectureCaptionCore
import SwiftUI

struct SettingsView: View {
    @EnvironmentObject private var controller: CaptionSessionController

    var body: some View {
        Form {
            Picker("识别模型", selection: $controller.selectedModel) {
                ForEach(ASRModel.allCases) { model in
                    Text(model.displayName).tag(model)
                }
            }

            Toggle("使用 Mock ASR 调试", isOn: $controller.usesMockASR)

            SecureField("SiliconFlow API Key", text: $controller.apiKey)
                .textFieldStyle(.roundedBorder)

            Stepper(value: $controller.configuration.chunkDuration, in: 1.5...6.0, step: 0.5) {
                Text("切片长度：\(controller.configuration.chunkDuration, specifier: "%.1f") 秒")
            }

            Stepper(value: $controller.configuration.overlapDuration, in: 0.0...1.5, step: 0.1) {
                Text("重叠窗口：\(controller.configuration.overlapDuration, specifier: "%.1f") 秒")
            }
        }
        .padding(20)
    }
}
