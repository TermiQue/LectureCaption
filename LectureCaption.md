# LectureCaption:迁移到阿里云 Fun-ASR 实时流式 ASR

## Context（背景）

当前 LectureCaption 用 **SiliconFlow REST 批量转写**：renderer 把麦克风音频按固定 3 秒切片（0.5 秒重叠）、客户端 RMS VAD 过滤、encodeWav 后逐段 `POST /audio/transcriptions`，返回纯文本再用 `cleanRecognizedText` 做字符串去重。

这套"时钟驱动切片 + 批量上传"架构同时卡住三个目标：

- **嘈杂环境可靠性**：RMS 阈值把稳态噪音当人声；
- **流式输出**：必须等满 3 秒才上传，延迟下限 = 切片长度 + 网络 RTT；
- **自然分句**：切片边界是时钟切的，一句话被腰斩，靠字符串去重硬拼。

经文档核实，SiliconFlow 只有 REST、无流式、响应无时间戳/分段，无法治本。**阿里云 Fun-ASR 实时（`fun-asr-realtime-2026-02-28`）** 提供真流式 WebSocket、two-pass（partial + 带标点 final）、服务端 VAD、16kHz 单声道（与现有管线零适配）、中文+方言+英日。把客户端的 VAD/切片/分句/去重全部下沉到服务端，一次性解决三个难题。

**用户已决策**：① 完全替换为阿里云，仅保留 Mock 后端调试（删 SiliconFlow REST）；② 暂不做热词；③ 句末静音阈值 0.7s（`max_sentence_silence: 700`），用服务端 VAD。

**预期结果**：说话即出 partial 字幕（低延迟体感）、句末停顿自动成句并带标点写入 Markdown、抗噪由服务端处理。

## 已验证的关键事实

1. **必须新增 `ws` 依赖**：Node 原生 WebSocket（undici）不支持构造函数自定义 header，而 Fun-ASR 鉴权要求握手时带 `Authorization: Bearer <key>` 头。已确认 `ws` 与 `@types/ws` 当前均未安装。
2. **WS 必须在 main 进程**：API Key 不能进 renderer；握手头也只能在 Node 侧设置。
3. **阿里云协议**（官方文档确认）：
   - URL `wss://dashscope.aliyuncs.com/api-ws/v1/inference`（国内区；国际区为 dashscope-intl，需与账号区域匹配）
   - 流程：建连 → `run-task` → `task-started` → 持续发 PCM 二进制帧 → 持续收 `result-generated` → `finish-task` → `task-finished` → 关闭
   - `result-generated`：`payload.output.sentence = { begin_time(ms), end_time(ms), text, heartbeat, sentence_end(true=最终/false=中间), sentence_id, words[] }`
   - `task-failed`：header 含 `error_code` + `error_message`，连接不可复用

## 新的端到端数据流

```
[renderer] getUserMedia → AudioContext(原生率 44.1k/48k)
  → AudioWorklet(混单声道 Float32)
  → MicrophoneSession.onmessage:
       resampleLinear(Float32, ctxRate→16000)   [复用 audio.ts]
       累积 ~100ms(16k 下 1600 样本)
       floatToInt16 → Int16Array                 [新增]
       ipcRenderer.send("asr:audio", int16.buffer)   单向二进制帧
                          ▼
[main] FunAsrSession(ws 客户端)
  建连+Authorization 头 → run-task → task-started → flush 暂存帧
  → ws.send(Buffer,{binary:true}) 持续推流
  → result-generated:heartbeat 丢弃 / sentence_end=false→partial / =true→final
  → task-finished | task-failed
                          ▼  mainWindow.webContents.send("asr:event", RealtimeEvent)
[renderer] App.tsx onEvent:
  partial → currentPartial state + 悬浮窗(不写盘)
  final   → push CaptionSegment + transcript.append 写 md + 悬浮窗 + 清 partial
```

时间戳：`sentence.begin_time/end_time` 为**毫秒**，显示/写盘前 `formatTimestamp(ms/1000)`。

## 文件改动清单

### 新增

**`src/main/fun-asr.ts`** — WS 客户端，封装单次会话：

```ts
export class FunAsrSession {
  private ws: WebSocket | null;
  private taskId = randomUUID();        // run/finish 共用
  private state: "connecting"|"starting"|"running"|"finishing"|"closed"|"failed";
  private pendingFrames: Buffer[];      // task-started 前暂存,防丢首段
  constructor(opts: { apiKey, model, maxSentenceSilence, languageHint, sampleRate, emit });
  open(): void;          // new WebSocket(URL,{headers:{Authorization}}); on open→sendRunTask
  pushAudio(frame: ArrayBuffer): void;  // running→send binary; else 入 pendingFrames
  finish(): void;        // 发 finish-task
  abort(): void;         // ws.terminate()
}
```

同文件导出 `MockAsrSession`（同接口，setInterval 吐 partial→final），工厂 `createAsrSession(opts, useMock)`，使 App.tsx 不区分后端。

**`src/shared/fun-asr-protocol.ts`** — 纯函数（可被 core-checks 测，无网络副作用）：

- `buildRunTask(taskId, cfg)` → run-task JSON
- `buildFinishTask(taskId)` → finish-task JSON
- `classifySentence(sentence): RealtimeEvent | null`（heartbeat→null；按 sentence_end 分 partial/final）

### 修改

**`src/shared/types.ts`**

- `ASRModel` → `"fun-asr-realtime-2026-02-28"`（单值）
- `CaptionConfiguration`：删 `chunkDuration`/`overlapDuration`/`vadThreshold`/`maxCaptionLines`；留 `targetSampleRate`(16000)；新增 `maxSentenceSilence`(700)、`languageHint`("zh")；字幕窗口行数由实际窗口尺寸和字号自动计算
- 删 `AudioChunkMetadata`/`AudioChunk`/`TranscriptionRequest`/`ASRResult`
- `CaptionSegment` 简化为 `{ id, startTime, endTime, text }`
- 新增 `AsrSessionConfig`、`RealtimeEvent`（见下）
- 更新 `DEFAULT_CONFIGURATION`/`DEFAULT_SETTINGS`/`modelDisplayName`；`formatTimestamp` 不变

```ts
export type RealtimeEvent =
  | { kind: "started" }
  | { kind: "partial"; sentenceId: number; text: string; beginTimeMs: number }
  | { kind: "final"; sentenceId: number; text: string; beginTimeMs: number; endTimeMs: number }
  | { kind: "finished" }
  | { kind: "failed"; code: string; message: string }
  | { kind: "error"; message: string };

export interface AsrSessionConfig {
  model: ASRModel; usesMockASR: boolean;
  maxSentenceSilence: number; languageHint: string; sampleRate: number;
}
```

**`src/shared/audio.ts`** — 保留 `resampleLinear`；新增 `floatToInt16(samples): Int16Array`（提取 encodeWav 的 clamp `c<0?c*0x8000:c*0x7fff`）；删 `AudioChunkPipeline`/`encodeWav`/`containsSpeech`/`rms`

**删除整个文件**：`src/shared/text.ts`、`src/shared/asr-response.ts`、`src/main/asr.ts`

**`src/main/index.ts`** — 持有 `asrSession`；删 `asr:transcribe`；新增 `asr:start`（invoke，读 apiKey+settings、new+open、emit 回调内 `mainWindow.webContents.send("asr:event",evt)`）、`asr:audio`（**用 `ipcMain.on`**，`pushAudio(Buffer.from(buf))`）、`asr:finish`、`asr:abort`（invoke）；`transcript:append` segment 类型更新；`startTranscript` header 删切片/重叠行

**`src/preload/index.ts`** — asr 命名空间改为：

```ts
asr: {
  start:     (config) => ipcRenderer.invoke("asr:start", config),
  pushAudio: (pcm)    => ipcRenderer.send("asr:audio", pcm),   // 单向
  finish:    ()       => ipcRenderer.invoke("asr:finish"),
  abort:     ()       => ipcRenderer.invoke("asr:abort"),
  onEvent:   (cb)     => { ipcRenderer.on("asr:event",…); return 取消函数; }
}
```

settings/transcript/captionWindow 保留

**`src/renderer/audio/microphone-session.ts`** — handlers 改 `{ onFrame:(pcm:ArrayBuffer)=>void, onError }`；onmessage 里 `resampleLinear`（输入率用 `audioContext.sampleRate`）→累积 ~1600 样本→`floatToInt16`→`onFrame`；删 pipeline/encodeWav/VAD；`setPaused(true)` 时不发帧但保持连接

**`src/renderer/ui/App.tsx`** — 删 `segmentFromResult`；新增 `currentPartial` state + `asr.onEvent` 订阅；`handleEvent`：partial→刷 state+悬浮窗，final→push segment（startTime=beginMs/1000）+`transcript.append`+清 partial+悬浮窗，failed/error→`fail()`；`start`：transcript.start→asr.start→mic.start（onFrame→asr.pushAudio）；pause/resume→`mic.setPaused`；`stop`：mic.stop→asr.finish→等 `finished`（ref 存 resolve，3s 超时兜底）→transcript.finish+hide

**`src/renderer/ui/SettingsDialog.tsx`** — 删切片/重叠 slider；模型仅一项；API Key 文案改"阿里云 DashScope"；新增 `maxSentenceSilence` slider（300–2000ms，默认 700）

**`src/renderer/ui/CaptionOverlay.tsx`** — 兼容 partial 实时刷新（对 partial 可做 ~50ms 节流防闪烁）

**`package.json`** — dependencies 加 `ws`（锁版本）、devDependencies 加 `@types/ws`。`electron.vite.config.ts` 已用 `externalizeDepsPlugin()`，`ws` 自动外置，无需改配置

## 关键风险点 / 必测项

1. **PCM 帧大小/频率**（关键调优）：AudioWorklet 每 128 帧回调（@48k≈2.7ms）频率极高，**必须在 MicrophoneSession 累积 ~100ms（16k 下 1600 样本/3200 字节）再 send**，否则 IPC 与 WS 压力过大
2. **采样率链路**：resample 输入率用 `audioContext.sampleRate`（原生率非固定）
3. **task_id 一致性**：run/finish 必须同一 `randomUUID()`，否则 finish 无效
4. **`ws` headers 鉴权**：确认 headers 选项生效；401/403 友好提示
5. **pause 静默超时**：DashScope 连接有静默断流（该模型阈值文档未给）。若 pause 可能很久，**备选**：pause 时 finish 当前 task、resume 重新 start（新 task_id）。**实测后定策略**
6. **stop 时序竞态**：finish 后须等 task-finished 保证末句落盘；ref 存 resolve + 3s 超时兜底
7. **partial 抖动**：currentPartial 做节流防闪烁
8. **endpoint 区域**：国内 vs 国际 endpoint 需与账号区域匹配

## 测试策略（Checks/core-checks.ts）

- **删除**：checkChunking、checkWavEncoding、checkTextPostProcessing、checkASRResponseParsing、checkVAD
- **保留**：checkResampling、checkFormatting
- **新增**：`checkFloatToInt16`（0/1/-1 边界 clamp）、`checkClassifySentence`（heartbeat→null、false→partial、true→final、ms 透传）、`checkBuildRunTask`（action/streaming/model/sample_rate/max_sentence_silence/language_hints 正确）、可选 `checkMockSession`

## 实施顺序

1. types.ts 重构（编译驱动找引用点）
2. 新增 fun-asr-protocol.ts + audio.ts 的 floatToInt16
3. 删 text.ts/asr-response.ts/asr.ts，清理 audio.ts
4. 新增 fun-asr.ts（含 Mock）+ `npm i ws @types/ws`
5. main/index.ts IPC + preload
6. microphone-session.ts（帧累积 + 转发）
7. App.tsx 事件驱动 + SettingsDialog + CaptionOverlay
8. 重写 core-checks.ts，跑 `npm run check` + `npm run build`
9. 实测：先 Mock 全链路 → 真 Fun-ASR（鉴权/帧大小/pause/stop）

## 验证方式

- `npm run check`：纯逻辑（floatToInt16、classifySentence、buildRunTask、resample、format）
- `npm run build`：`tsc --noEmit` 确保类型重构无残留引用 + electron-vite 构建
- `npm run dev` 端到端：
  - **Mock 模式**：验证 partial 实时刷新、final 成句写盘、悬浮窗、start/pause/resume/stop 流程，全程不联网
  - **真 Fun-ASR**：设置页填 DashScope API Key，说中文验证 partial 跳字→final 带标点成句；测嘈杂环境抗噪；测长时间 pause 后 resume 是否断流（据此定 pause 策略）；测 stop 末句是否落盘
