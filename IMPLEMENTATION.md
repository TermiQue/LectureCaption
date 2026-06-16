# LectureCaption 当前功能实现说明

## 当前架构

LectureCaption 现在是 `Electron + Vite + React + TypeScript` 桌面应用。主窗口负责控制会话、设置和转写列表；悬浮字幕窗口由第二个透明 `BrowserWindow` 承载；主进程负责密钥存储、阿里云 Fun-ASR WebSocket 会话和 Markdown 写盘。

语音识别链路已经从 SiliconFlow REST 批量切片迁移为阿里云 DashScope Fun-ASR 实时流式 ASR：

```text
Renderer 麦克风采集
  -> AudioWorklet 混单声道 Float32
  -> 线性重采样到 16kHz
  -> 每 100ms 打包 Int16 PCM
  -> IPC 发送到 Main Process
  -> ws 连接 DashScope Fun-ASR
  -> partial 实时显示，final 落盘
```

## 已实现能力

- 麦克风采集：`getUserMedia` + `AudioContext` + `AudioWorklet`，支持在设置页选择具体输入设备或使用系统默认麦克风。
- 麦克风电平：采集端按 100ms PCM 帧计算 RMS/dBFS 映射，主界面实时显示输入电平条。
- 音频格式：浏览器原生采样率输入，客户端重采样为 16kHz 单声道 PCM。
- 帧发送：约 100ms 一帧，降低 IPC 和 WebSocket 压力。
- 实时 ASR：主进程通过 `ws` 连接 `wss://dashscope.aliyuncs.com/api-ws/v1/inference`。
- 服务端 VAD：使用 Fun-ASR 的 `max_sentence_silence`，默认 700ms。
- partial 字幕：中间结果只更新主界面和悬浮字幕，不写入 Markdown。
- final 字幕：最终句子进入转写列表，并追加到 Markdown 记录。
- Mock ASR：不联网即可验证开始、暂停、继续、结束、悬浮窗和写盘流程。
- 设置页：支持 Mock 开关、麦克风来源选择、DashScope API Key 保存、语言提示、句末静音阈值。
- API Key 存储：Electron `safeStorage` 加密后写入用户数据目录。
- 悬浮字幕：透明、无边框、always-on-top、skipTaskbar，并设置为所有 Spaces/全屏桌面可见；视觉尺寸对齐早期 Swift 版字幕面板。主界面向字幕窗口发送统一文本流，字幕窗口根据自身宽度、高度和字号自动计算可显示行数，行满后滚动丢弃最早一行。
- Dock 交互：点击 Dock 图标会恢复主窗口；点击字幕窗口本身不会唤出主窗口。
- Markdown 记录：保存到 `~/Documents/LectureCaption/Transcripts`。

## 关键文件

- `src/main/fun-asr.ts`：Fun-ASR WebSocket 会话、Mock 会话和统一工厂。
- `src/shared/fun-asr-protocol.ts`：run-task、finish-task 和 sentence 事件解析。
- `src/shared/audio.ts`：线性重采样和 Float32 -> Int16 PCM 转换。
- `src/main/index.ts`：窗口管理和 IPC：`asr:start`、`asr:audio`、`asr:finish`、`asr:abort`。
- `src/preload/index.ts`：通过 `contextBridge` 暴露安全 IPC API。
- `src/renderer/audio/microphone-session.ts`：指定麦克风采集、重采样、100ms PCM 帧聚合和输入电平计算。
- `src/renderer/ui/App.tsx`：实时事件驱动的字幕会话主流程。
- `src/renderer/ui/SettingsDialog.tsx`：Fun-ASR 设置页。
- `src/main/transcript.ts`：Markdown 会话记录。
- `Checks/core-checks.ts`：无网络核心逻辑检查。

## 运行命令

```bash
npm run dev
npm run check
npm run build
```

## 验证状态

- `npm run check` 已通过：覆盖重采样、PCM 转换、Fun-ASR 协议构造、sentence 事件分类、时间格式化。
- `npm run build` 已通过：TypeScript 严格检查和 Electron/Vite 构建均完成。

## 当前限制

- 第一版只采集麦克风，不采集系统音频。
- 真实 Fun-ASR 需要用户在设置页填写阿里云 DashScope API Key。
- 长时间暂停时是否会触发 DashScope 静默断流还需要实测；当前实现为暂停时停止发送音频但保持连接。
- 尚未实现热词、字幕窗口位置持久化和正式签名打包。
- `npm install` 后 npm 仍报告 3 个 high 级漏洞；本次迁移未执行 `npm audit fix --force`，避免引入破坏性依赖升级。
