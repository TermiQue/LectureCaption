# LectureCaption 当前功能实现说明

本文档记录当前 `LectureCaption` 的实际实现状态。项目已经从 SwiftPM macOS App 迁移为 **TypeScript + Electron + Vite + React** 桌面应用。

## 1. 技术栈

- 桌面框架：Electron
- 前端构建：Vite
- UI：React + TypeScript
- 主进程：Electron Main Process
- 预加载层：Electron Preload + `contextBridge`
- 音频采集：Renderer 中的 Web Audio API + AudioWorklet
- ASR：SiliconFlow Audio Transcriptions API
- 本地设置：Electron `safeStorage` + `app.getPath("userData")/settings.json`
- 转写记录：Markdown 文件，保存到用户文档目录

## 2. 运行命令

```bash
npm install
npm run dev
```

常用脚本：

```bash
npm run dev      # 启动 Electron 开发模式
npm run build    # TypeScript 检查并构建 Electron/Vite 产物
npm run check    # 运行核心逻辑检查
npm run preview  # 预览构建后的 Electron 应用
```

`dev` 和 `preview` 脚本会显式清除 `ELECTRON_RUN_AS_NODE`，避免 Electron 被当成普通 Node 进程运行。

## 3. 当前目录结构

```text
src/main/       Electron 主进程：窗口、IPC、设置、ASR、记录保存
src/preload/    安全 IPC 桥接，暴露 window.lectureCaption
src/renderer/   React UI、麦克风采集、悬浮字幕页面
src/shared/     前后端共享类型和纯逻辑
Checks/         TypeScript 核心检查脚本
```

关键文件：

- `src/main/index.ts`：创建主窗口、悬浮字幕窗口，注册 IPC。
- `src/main/asr.ts`：Mock ASR、SiliconFlow ASR、重试和错误处理。
- `src/main/settings-store.ts`：设置读取/保存和 API Key 加密存储。
- `src/main/transcript.ts`：Markdown 转写记录创建和追加。
- `src/preload/index.ts`：通过 `contextBridge` 暴露受控 API。
- `src/renderer/ui/App.tsx`：主界面和会话流程。
- `src/renderer/audio/microphone-session.ts`：麦克风采集、AudioWorklet、音频切片入口。
- `src/renderer/public/audio-worklet.js`：AudioWorklet PCM 采集模块。
- `src/shared/audio.ts`：RMS VAD、重采样、音频切片、WAV 编码。
- `src/shared/text.ts`：识别文本去重和片段生成。
- `src/shared/asr-response.ts`：ASR 响应解析和错误结构识别。

## 4. 已实现功能

### 4.1 主窗口

主窗口包含：

- 应用标题和说明
- `开始`
- `暂停 / 继续`
- `结束并保存`
- `设置`
- 当前状态
- 当前模型
- 错误信息
- Markdown 记录路径
- 实时转写列表

会话状态包括：

```text
idle
running
paused
stopping
failed
```

### 4.2 设置页

设置页支持：

- 选择识别模型
  - `FunAudioLLM/SenseVoiceSmall`
  - `TeleAI/TeleSpeechASR`
- 开启或关闭 Mock ASR
- 保存 SiliconFlow API Key
- 清除已保存 API Key
- 调整切片长度
- 调整重叠窗口

API Key 不会写入源码、日志或 Markdown 记录。当前使用 Electron `safeStorage` 加密后保存到：

```text
app.getPath("userData")/settings.json
```

### 4.3 麦克风采集

麦克风采集在 Renderer 进程中完成：

```text
navigator.mediaDevices.getUserMedia
  ↓
AudioContext
  ↓
AudioWorkletNode
  ↓
Float32 PCM
```

AudioWorklet 文件位于：

```text
src/renderer/public/audio-worklet.js
```

构建后会输出到：

```text
out/renderer/audio-worklet.js
```

### 4.4 音频切片与 VAD

核心音频逻辑在 `src/shared/audio.ts`。

当前默认配置：

```text
切片长度：3 秒
重叠窗口：0.5 秒
目标采样率：16000 Hz
VAD 阈值：0.012
字幕行数：2 行
```

处理流程：

```text
AudioWorklet PCM
  ↓
线性重采样到 16 kHz
  ↓
RMS 音量检测
  ↓
生成 3 秒音频片段
  ↓
保留 0.5 秒重叠
  ↓
编码为 WAV
  ↓
发送到主进程 ASR
```

只有通过 VAD 判断为有人声的片段才会发送给 ASR。

### 4.5 ASR

当前支持两种识别模式。

#### Mock ASR

Mock ASR 用于调试，不调用外部服务，不需要 API Key。它会轮流返回固定文本，用于验证：

- 麦克风权限
- 音频采集
- 切片流程
- 字幕窗口
- Markdown 记录
- 开始/暂停/结束流程

#### SiliconFlow ASR

关闭 Mock ASR 后会调用 SiliconFlow 官方接口：

```text
POST https://api.siliconflow.cn/v1/audio/transcriptions
```

请求方式：

```text
Authorization: Bearer <API_KEY>
multipart/form-data
  file: audio/wav
  model: FunAudioLLM/SenseVoiceSmall 或 TeleAI/TeleSpeechASR
```

官方成功响应：

```json
{
  "text": "转写文本"
}
```

实现中会识别 SiliconFlow 的错误结构，例如：

```json
{
  "code": 20012,
  "message": "string",
  "data": "string"
}
```

如果响应头包含 `x-siliconcloud-trace-id`，错误信息会附带该 trace id，便于排查。

ASR 请求有 3 次重试：

```text
第 1 次失败：立即重试
第 2 次失败：等待 1 秒
第 3 次失败：返回错误
```

### 4.6 悬浮字幕窗口

悬浮字幕使用第二个 Electron `BrowserWindow` 实现。

特性：

- 无边框
- 透明背景
- always-on-top
- skipTaskbar
- 显示最近 2 行字幕
- 运行和暂停时显示
- idle / stopping / failed 时隐藏

窗口内容由主窗口通过 IPC 更新。

### 4.7 Markdown 记录

每次点击 `开始` 会创建一份 Markdown 记录文件。

保存目录：

```text
app.getPath("documents")/LectureCaption/Transcripts
```

文件名格式：

```text
yyyy-MM-dd_HH-mm-ss_lecture_caption.md
```

记录内容包括：

- 开始时间
- 识别模型
- 音频来源
- 切片长度
- 重叠窗口
- 目标采样率
- 带时间戳的转写文本

示例：

```markdown
# LectureCaption 讲座记录

## 基本信息

- 时间：2026-06-16 00:00:00
- 识别模型：FunAudioLLM/SenseVoiceSmall
- 音频来源：麦克风
- 切片长度：3.0 秒
- 重叠窗口：0.5 秒
- 目标采样率：16000 Hz

## 实时转写

[00:03] 今天我们主要介绍人工智能在教育中的应用。
```

## 5. IPC 接口

Preload 层通过 `window.lectureCaption` 暴露以下 API。

### 设置

```ts
window.lectureCaption.settings.load()
window.lectureCaption.settings.save(input)
```

### ASR

```ts
window.lectureCaption.asr.transcribe(request)
```

### Markdown 记录

```ts
window.lectureCaption.transcript.start(metadata)
window.lectureCaption.transcript.append(filePath, segment)
window.lectureCaption.transcript.finish()
```

### 悬浮字幕窗口

```ts
window.lectureCaption.captionWindow.show(payload)
window.lectureCaption.captionWindow.update(payload)
window.lectureCaption.captionWindow.hide()
window.lectureCaption.captionWindow.onUpdate(callback)
```

## 6. 核心数据流

```text
用户点击开始
  ↓
Renderer 创建 Markdown 会话
  ↓
Renderer 请求麦克风权限
  ↓
AudioWorklet 推送 PCM
  ↓
AudioChunkPipeline 重采样、VAD、切片
  ↓
Renderer 编码 WAV
  ↓
IPC 发送到 Main Process
  ↓
Main Process 调用 Mock ASR 或 SiliconFlow ASR
  ↓
Renderer 文本去重
  ↓
更新主窗口转写列表
  ↓
更新悬浮字幕窗口
  ↓
追加 Markdown 记录
```

## 7. 本地检查

当前没有使用 Jest/Vitest，核心检查通过普通 TypeScript 脚本完成：

```bash
npm run check
```

检查覆盖：

- RMS VAD
- 重采样
- 音频切片时间戳
- 文本去重
- WAV header 编码
- 时间戳格式化
- ASR 响应解析
- SiliconFlow 错误结构识别

## 8. 已知限制

当前版本仍是 MVP，存在以下限制：

1. 只支持麦克风输入，不支持系统声音采集。
2. VAD 只是 RMS 音量阈值，不是专业语音活动检测模型。
3. 音频重采样使用线性插值，质量够 MVP 使用，但不是高质量音频重采样器。
4. ASR 不是真正流式接口，而是短音频片段上传。
5. 悬浮字幕窗口位置不会持久化。
6. 没有显示麦克风输入电平。
7. 没有一键打开 Markdown 记录文件。
8. 没有正式签名、公证和安装包发布流程。
9. 没有系统声音采集、说话人分离、摘要、关键词和问答功能。

## 9. 推荐下一步

建议按以下顺序继续开发：

1. 增加麦克风输入电平指示。
2. 增加打开记录文件按钮。
3. 持久化悬浮字幕窗口位置。
4. 增加 ASR 请求状态和延迟统计。
5. 优化默认延迟配置，例如 `2 秒切片 + 0.3 秒重叠`。
6. 增加系统声音采集方案调研和实现。
