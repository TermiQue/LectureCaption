# LectureCaption 当前实现功能文档

本文档记录当前仓库已经实现的功能、主要架构、数据流、文件职责、运行方式和已知限制。它描述的是当前 TypeScript + Electron 版本，不再描述早期 SwiftPM 实现。

## 1. 技术栈

- 桌面壳：Electron
- 前端构建：Vite
- UI：React + TypeScript
- 主进程运行时：Node.js
- 实时 ASR：阿里云 DashScope Fun-ASR WebSocket
- Mock 调试：本地 `MockAsrSession`
- 麦克风采集：`navigator.mediaDevices.getUserMedia` + Web Audio + AudioWorklet
- API Key 加密存储：Electron `safeStorage`
- 本地记录：Markdown 文件

## 2. 进程与窗口

### 2.1 Main Process

主进程负责所有不应放在 Renderer 的能力：

- 创建主窗口和悬浮字幕窗口。
- 维护 Fun-ASR WebSocket 会话。
- 读取和保存本地设置。
- 通过 `safeStorage` 加密保存 DashScope API Key。
- 写入 Markdown 转写记录。
- 接收 Renderer 推送的 PCM 音频帧，并转发到 ASR 会话。

入口文件是 `src/main/index.ts`。

### 2.2 Renderer

Renderer 负责用户界面和麦克风采集：

- 主界面：开始、暂停、继续、结束并保存、状态、错误、记录路径、转写列表、电平条。
- 设置页：Mock 开关、麦克风来源、DashScope API Key、语言提示、句末静音阈值。
- 悬浮字幕界面：接收统一字幕文本流，根据窗口实际尺寸自动排版。
- 音频采集：采集麦克风，重采样到 16kHz，打包 100ms PCM 帧。

入口文件是 `src/renderer/main.tsx`。

### 2.3 Preload

`src/preload/index.ts` 用 `contextBridge` 暴露受控 IPC API：

- `settings.load/save`
- `asr.start/pushAudio/finish/abort/onEvent`
- `transcript.start/append/finish`
- `captionWindow.show/update/hide/onUpdate`

Renderer 不直接访问 Node API，也不直接持有 API Key。

## 3. 当前端到端数据流

```text
用户点击开始
  -> Renderer 启动 transcript.start
  -> Renderer 调用 asr.start
  -> Main 创建 FunAsrSession 或 MockAsrSession
  -> Renderer 打开指定麦克风
  -> AudioWorklet 输出单声道 Float32
  -> Renderer 重采样到 16kHz
  -> Renderer 每 100ms 生成 Int16 PCM
  -> Renderer 通过 IPC 发送 asr:audio
  -> Main 通过 WebSocket 发送二进制 PCM
  -> Main 接收 result-generated
  -> Main 发回 RealtimeEvent
  -> Renderer 更新主界面和字幕窗口
  -> final 句子写入 Markdown
```

## 4. 语音识别实现

### 4.1 真 ASR

真实识别使用 DashScope Fun-ASR：

- WebSocket 地址：`wss://dashscope.aliyuncs.com/api-ws/v1/inference`
- 模型：`fun-asr-realtime-2026-02-28`
- 输入格式：16kHz、单声道、Int16 PCM
- 发送模式：`run-task` 后持续发送二进制 PCM 帧，结束时发送 `finish-task`
- 识别结果：`result-generated`
- 最终结束：`task-finished`
- 错误：`task-failed` 或 WebSocket 错误事件

实现文件：

- `src/main/fun-asr.ts`
- `src/shared/fun-asr-protocol.ts`

### 4.2 鉴权与安全

DashScope API Key 只在 Main Process 使用：

- Renderer 设置页提交 API Key。
- Main Process 用 `safeStorage.encryptString` 加密后写入设置文件。
- 真 ASR 启动时 Main Process 解密并放入 WebSocket 握手 header：`Authorization: Bearer <key>`。
- API Key 不写入 Markdown，不进入字幕 payload，也不在 Renderer 长期持有。

设置文件位于 Electron `app.getPath("userData")/settings.json`。

### 4.3 Mock ASR

Mock 模式用于无网络调试：

- 不读取 API Key。
- 不建立外部网络连接。
- 接收音频帧后按采样数模拟 partial 和 final。
- 可验证主界面、悬浮字幕、Markdown 写盘、暂停/继续/结束流程。

Mock 实现在 `src/main/fun-asr.ts` 的 `MockAsrSession`。

## 5. 麦克风采集

### 5.1 输入来源

当前支持两种麦克风来源：

- 系统默认麦克风。
- 设置页中枚举到的具体 `audioinput` 设备。

用户在设置页选择设备后，`audioInputDeviceId` 会保存到本地设置。下次启动会继续使用该设备。如果设备暂时不可见，设置页会保留“已保存麦克风”选项，避免误清空选择。

### 5.2 采集链路

采集实现位于 `src/renderer/audio/microphone-session.ts`：

- 使用 `navigator.mediaDevices.getUserMedia` 打开麦克风。
- 如果设置了 `audioInputDeviceId`，用 `deviceId: { exact: id }` 指定设备。
- 禁用浏览器侧 `echoCancellation`、`noiseSuppression`、`autoGainControl`，尽量保持原始输入。
- 创建 `AudioContext`。
- 加载 `src/renderer/public/audio-worklet.js`。
- AudioWorklet 将多声道输入混为单声道 Float32。
- Renderer 将 Float32 重采样到 16kHz。
- 每 1600 个 16kHz 样本约等于 100ms，聚合成一帧。
- 每帧转换为 Int16 PCM 并发给 Main Process。

### 5.3 电平显示

电平显示在主界面状态面板中：

- 采集端按每个 100ms Float32 帧计算 RMS。
- RMS 转 dBFS 后映射到 `0..1`。
- 主界面显示为百分比和横向电平条。
- 暂停、停止、失败时电平清零。

电平只用于 UI 反馈，不参与 VAD。当前 VAD 由 Fun-ASR 服务端处理。

## 6. 字幕与文本流

### 6.1 分段职责边界

切换到 `fun-asr-realtime-2026-02-28` 这类流式模型后，分段逻辑不再由客户端按时间切片、VAD 阈值或字符串去重决定。当前实现按下面四层分工：

- 音频发送层：Renderer 只负责小帧连续发送。当前每约 100ms 发送一帧 16kHz 单声道 Int16 PCM，不做客户端语音活动检测、不按句子切音频、不生成文本分段。
- 识别模型层：云端 Fun-ASR 负责 VAD、句子结束判断、标点和 partial/final 产出。`sentence_end=false` 视为 partial，`sentence_end=true` 视为 final。
- 字幕显示层：Renderer 根据 partial/final 更新显示。partial 更新主界面当前中间结果和悬浮字幕文本流；final 固化为一段文本，并清空当前 partial。
- 记录保存层：Markdown 只按 final 结果做文本分段。partial 只用于实时显示，不写入记录文件。

因此，当前系统的“文本分段边界”唯一来源是 Fun-ASR 返回的 final 事件，而不是客户端音频帧大小。

### 6.2 RealtimeEvent

Main Process 将 ASR 结果转换为统一事件：

- `started`
- `partial`
- `final`
- `finished`
- `failed`
- `error`

类型定义在 `src/shared/types.ts`。

### 6.3 主界面文本列表

主界面维护两个状态：

- `segments`：已经 final 的句子，会进入转写列表并写入 Markdown。
- `currentPartial`：当前中间结果，只实时显示，不写入 Markdown。

final 事件会生成 `CaptionSegment`：

```ts
{
  id,
  startTime,
  endTime,
  text
}
```

### 6.4 悬浮字幕文本流

悬浮字幕窗口不接收固定行数组，而是接收统一 `text` 字幕流：

- 主界面把 final 分段和当前 partial 合并成连续文本流。
- 中文文本默认连续拼接。
- 英文/数字之间按需要插入空格。
- 标点不会额外插入空格。

`CaptionWindowPayload` 当前结构：

```ts
{
  text: string;
  state: CaptionSessionState;
}
```

### 6.5 悬浮字幕自适应排版

悬浮字幕窗口由 `src/renderer/ui/CaptionOverlay.tsx` 实现：

- 根据自身 DOM 尺寸、padding、gap、字号和行高计算可显示行数。
- 使用 canvas `measureText` 按当前字体测量文本宽度。
- 将统一文本流动态切成可见行。
- 超出窗口容量时只保留末尾可见行，即自动丢弃最早行。
- 字幕左对齐，固定行高，避免长文本重叠。

这意味着字幕窗口的可显示行数会跟随窗口尺寸和 CSS 字号变化。

## 7. 悬浮字幕窗口

悬浮字幕窗口是独立 Electron `BrowserWindow`，不是主窗口的子组件。

当前窗口行为：

- 宽度：820
- 高度：118
- 位置：主屏可见区域底部向上 64px
- 无边框
- 透明背景
- 系统阴影
- `alwaysOnTop`
- `skipTaskbar`
- `focusable: false`
- 显示在所有 Spaces 和全屏桌面：`setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`

Dock 交互：

- 点击 Dock 图标会恢复主窗口。
- 点击字幕窗口本身不会唤出主窗口。
- 字幕窗口采用类似 Snipaste 贴图的非激活浮层交互：Renderer 捕获 pointer 拖动，通过 IPC 移动窗口，并短暂抑制主窗口激活逻辑。

视觉效果参考早期 Swift 版 `NSPanel` 字幕面板。

## 8. 设置页

设置页位于 `src/renderer/ui/SettingsDialog.tsx`。

当前设置项：

- 识别模型：当前固定为 `fun-asr-realtime-2026-02-28`。
- Mock ASR：本地调试开关。
- 麦克风音频来源：系统默认或指定输入设备。
- DashScope API Key：加密保存。
- 清除已保存密钥。
- 语言提示：`zh`、`en`、`ja`。
- 句末静音阈值：300ms 到 2000ms，默认 700ms。

设备枚举：

- 使用 `navigator.mediaDevices.enumerateDevices()`。
- 设置页提供“刷新来源”。
- 设置页提供“授权并显示名称”，用于触发麦克风授权后显示真实设备名称。

## 9. Markdown 记录

Markdown 写盘由 Main Process 负责，文件位于：

```text
~/Documents/LectureCaption/Transcripts
```

每次开始会话会创建一个新的 Markdown 文件，文件名包含日期和时间。

记录内容包括：

- 时间
- 识别模型
- 音频来源
- 目标采样率
- 句末静音阈值
- 语言提示
- final 转写文本

只有 final 结果会写入 Markdown。partial 结果不会写盘。

## 10. IPC 接口

### settings

- `settings.load()`：读取设置。
- `settings.save(input)`：保存设置和可选 API Key。

### asr

- `asr.start(config)`：创建实时 ASR 会话。
- `asr.pushAudio(pcm)`：Renderer 单向推送 PCM 帧。
- `asr.finish()`：结束 ASR 会话。
- `asr.abort()`：中止 ASR 会话。
- `asr.onEvent(cb)`：订阅实时识别事件。

### transcript

- `transcript.start(metadata)`：创建 Markdown 文件。
- `transcript.append(filePath, segment)`：追加 final 句子。
- `transcript.finish()`：结束记录。

### captionWindow

- `captionWindow.show(payload)`：显示字幕窗口。
- `captionWindow.update(payload)`：更新字幕窗口。
- `captionWindow.hide()`：隐藏字幕窗口。
- `captionWindow.onUpdate(cb)`：字幕窗口订阅更新。

## 11. 关键文件职责

- `src/main/index.ts`：Electron 窗口、IPC 注册、字幕窗口行为、Dock 激活行为。
- `src/main/fun-asr.ts`：Fun-ASR WebSocket 会话、Mock 会话、会话工厂。
- `src/main/settings-store.ts`：设置文件读写、API Key 加密存储。
- `src/main/transcript.ts`：Markdown 文件创建和追加。
- `src/preload/index.ts`：安全暴露 IPC API。
- `src/shared/types.ts`：跨进程共享类型和默认设置。
- `src/shared/audio.ts`：线性重采样、Float32 转 Int16 PCM。
- `src/shared/fun-asr-protocol.ts`：Fun-ASR 协议消息构造和响应解析。
- `src/renderer/audio/microphone-session.ts`：麦克风采集、重采样、PCM 帧、电平。
- `src/renderer/ui/App.tsx`：主界面、会话状态机、实时事件处理。
- `src/renderer/ui/SettingsDialog.tsx`：设置页。
- `src/renderer/ui/CaptionOverlay.tsx`：悬浮字幕排版和渲染。
- `src/renderer/styles.css`：主界面、设置页、电平条、字幕窗口样式。
- `Checks/core-checks.ts`：无网络核心逻辑检查。

## 12. 运行命令

安装依赖：

```bash
npm install
```

开发运行：

```bash
npm run dev
```

核心检查：

```bash
npm run check
```

构建检查：

```bash
npm run build
```

预览构建：

```bash
npm run preview
```

## 13. 验证状态

当前已通过：

- `npm run check`
- `npm run build`

`npm run check` 覆盖：

- 线性重采样
- Float32 到 Int16 PCM 转换
- Fun-ASR `run-task` 协议构造
- Fun-ASR `finish-task` 协议构造
- sentence 事件分类
- 时间戳格式化

## 14. 手动验收建议

### 14.1 Mock 模式

- 打开设置页，启用 Mock ASR。
- 选择麦克风来源。
- 点击开始。
- 观察主界面电平条是否随声音变化。
- 观察悬浮字幕是否显示文本流。
- 点击暂停，确认电平清零、字幕显示暂停状态。
- 点击继续，确认恢复识别。
- 点击结束并保存，确认 Markdown 文件生成。

### 14.2 真实 Fun-ASR

- 打开设置页，关闭 Mock ASR。
- 填写 DashScope API Key。
- 确认麦克风来源。
- 点击开始并讲话。
- 观察 partial 是否实时进入主界面和悬浮字幕。
- 句末停顿后确认 final 进入转写列表和 Markdown。
- 切换 macOS Space 或全屏 App，确认字幕窗口跟随。
- 点击字幕窗口，确认不会唤出主窗口。
- 点击 Dock 图标，确认主窗口恢复。

## 15. 当前限制

- 只采集麦克风，不采集系统音频。
- 真实 Fun-ASR 需要用户提供 DashScope API Key。
- 长时间暂停时是否会触发 DashScope 静默断流仍需要实测；当前实现为暂停时停止发送音频但保持连接。
- 尚未实现热词。
- 尚未实现字幕窗口位置持久化。
- 尚未实现正式签名、公证和安装包发布。
- `npm install` 后 npm 仍报告 3 个 high 级漏洞；当前未执行 `npm audit fix --force`，避免破坏性依赖升级。

## 16. 安全与隐私边界

- API Key 只在 Main Process 中解密使用。
- API Key 不写入 Git、不写入 Markdown、不写入字幕 payload。
- Markdown 只保存 final 文本和会话元数据。
- 临时音频文件已不再使用；当前传输的是内存中的 PCM 帧。
- Mock 模式不联网。

## 17. 本轮计划实现增量

本轮已按 `FIX_PLAN.md` 与 `DEVELOPMENT_PLAN.md` 合并计划推进到 v0.8 前的主要源码能力。

### 17.1 流式稳定性

- 会话状态增加 `connecting`，开始识别后先显示「连接中」，收到 ASR `started` 后进入「识别中」。
- `FunAsrSession.finish()` 增加 2.5 秒超时兜底；服务端不返回 `task-finished` 时会主动关闭 WebSocket，避免连接泄漏。
- 暂停时麦克风链路继续运行，但发送静音 PCM 帧，电平清零，用于短暂停保活。
- `stopping` 期间迟到的 `failed` / `error` 不再污染最终状态。
- 新增 `AppErrorCode` / `AppError`，将鉴权、网络、麦克风、task-failed 等底层错误映射为中文用户提示。
- Main Process 维护 `AsrRuntimeStats`，主界面显示 WebSocket 状态、已发送音频、帧数、partial/final 计数和最近事件。

### 17.2 真实讲座可用能力

- 主界面记录路径旁新增「打开记录」「打开所在文件夹」。
- 设置页新增字幕字号和透明度；字幕窗口的 x/y/width/height 会在移动、拖动、调整大小后写入 `settings.json`。
- 字幕窗口启动时读取保存位置；多屏变化导致位置不可见时回退到主屏底部居中。
- 设置页新增热词表，每行一个词；启动 ASR 时将去空行、去重后的 hotwords 写入 start config，Markdown 只记录热词数量。
- 转写列表只渲染最近 300 段，保留自动滚动到底部；完整内容仍以 Markdown 为准。
- 新增基础日志系统，日志写入 `app.getPath("userData")/logs`，只记录技术事件，不记录 API Key、音频和完整正文。
- 设置页新增「打开日志目录」。

### 17.3 系统声音采集引导

- 音频来源保留 `audioinput` 设备选择，并增加来源类型：麦克风 / 系统声音。
- 设置页标记默认设备、BlackHole 设备和已保存但暂不可见设备。
- 设置页加入 BlackHole 路由说明；Markdown 记录来源类型。

### 17.4 转写整理与摘要

- Markdown 结构改为「实时转写原文」为主记录段。
- 新增 `transcript.refine(filePath)`，Main Process 读取 Markdown 后生成「整理后文本」并写回同一文件。
- 新增 `transcript.summarize(filePath)`，基于整理后文本或原文生成「讲座总结」段。
- 有 DashScope API Key 时优先调用 `qwen-plus` 文本模型；请求失败或无 Key 时回退本地规则实现，避免破坏原文记录。
- 日志不记录后处理 prompt、API Key 或完整正文。

### 17.5 历史记录与检索

- 引入 Node 内置 `node:sqlite`，在 `app.getPath("userData")/history.sqlite` 中维护 Markdown 索引。
- 每次创建转写文件时写入历史索引；打开历史页时扫描 `~/Documents/LectureCaption/Transcripts` 补齐缺失索引。
- 主界面新增「历史」入口，支持列表、搜索、打开、定位、重命名、编辑标签和删除。
- 删除操作有确认，并同步删除索引和 Markdown 文件。

### 17.6 新增检查覆盖

`npm run check` 现在覆盖：

- 静音 PCM 帧大小。
- 热词解析去空行、去重和空格归一。
- 字幕窗口设置损坏回退与范围修正。
- ASR 错误码映射。
- Markdown 本地整理与摘要结构。
