# LectureCaption 修复计划

本文档基于对当前代码的审核，列出需要修复的问题、根因、修复方案、涉及文件和验收标准。问题按优先级分为三档：

- **P0 正确性缺陷**：会导致资源泄漏、状态卡死的真实 bug，必须优先修复。
- **P1 长会话体验**：直接决定能否在真实讲座中长时间使用。
- **P2 高频刚需**：对照文档 v0.4 规划补齐的常用能力。

修复顺序建议：P0 全部 → P1 第 5、6 项 → P2。每完成一项需通过 `npm run check` 与 `npm run build`。

---

## P0：正确性缺陷

### P0-1 finish 超时会泄漏 WebSocket

**现象**
结束会话时 `App.tsx` 用 `withTimeout(asr.finish(), 3000)` 包裹。`index.ts` 的 `asr:finish` 先把 `asrSession = null` 再 `await session.finish()`。若 3 秒内未收到服务端 `task-finished`，Renderer 继续往下走、主进程引用已置空，但 `FunAsrSession` 内部 `ws` 既没 `close()` 也没 `terminate()`，连接与回调泄漏。

**根因**
`FunAsrSession.finish()` 只发送 `finish-task`，没有自身超时兜底，完全依赖服务端回 `task-finished` 才关闭连接。

**修复方案**
1. 在 `FunAsrSession.finish()` 内增加超时兜底（如 2.5s）：超时后主动 `ws.terminate()`、清理状态并 resolve，确保无论服务端是否响应都释放连接。
2. `finishing` 状态超时进入 `closed`，emit `finished` 或 `error` 由实现决定，但必须保证 socket 关闭。
3. Renderer 侧 `withTimeout` 可保留作为双保险，但真正的资源释放责任放在 Main。

**涉及文件**
- `src/main/fun-asr.ts`

**验收标准**
- 结束后 `ws` 一定被关闭，无悬挂连接。
- 服务端不响应 `task-finished` 时，结束流程仍能在数秒内完成并回到 idle。
- 连续「开始 → 结束 → 开始」多次，不出现多个 WebSocket 会话并存。

---

### P0-2 暂停后长时间静默导致断流与状态错乱

**现象**
暂停时 `MicrophoneSession.setPaused(true)` 直接停止产帧，WebSocket 上没有任何数据。Fun-ASR realtime 长时间收不到音频会被服务端关闭，触发 `handleClose → fail("connection-closed")`，状态变为 `failed`。此时字幕窗口被隐藏，但用户以为只是「暂停」；点「继续」无反应（`pauseOrResume` 只在 `paused` 时响应，实际已是 `failed`），只能重新开始。

**根因**
暂停策略为「停止发送音频但保持连接」，却没有保活手段，也没有断开后的恢复策略。对应文档 4.3 担心的场景。

**修复方案（分两步）**
1. **短暂停保活**：暂停时不停止采集链路，而是持续发送静音帧（或低频心跳帧）维持连接，UI 仍显示暂停、电平清零、不写 Markdown。
   - 可在 `MicrophoneSession` 暂停时改为推送静音 PCM 帧，或在 Main 侧按固定间隔补发静音帧。
2. **长暂停自动收尾**（对照文档 4.3，可作为后续增强）：超过阈值（默认 60s）自动 `finish` 当前 ASR task，状态保持 `paused`；点「继续」时重新 `asr.start` 新 session，并继续写入同一个 Markdown 文件。

第一步先实现短暂停保活，能消除最常见的暂停断流问题。

**涉及文件**
- `src/renderer/audio/microphone-session.ts`
- `src/renderer/ui/App.tsx`
- `src/main/fun-asr.ts`（如做长暂停 finish/重连）

**验收标准**
- 暂停 2 分钟后点「继续」，识别正常恢复。
- 暂停期间不写入 Markdown、电平清零。
- 暂停期间连接不被服务端断开（短暂停方案）。

---

### P0-3 连接确认前就显示「识别中」

**现象**
`start()` 立即 `setState("running")`，再 `await asr.start()`（真实 ASR 要等 `task-started` 才 resolve）。握手/鉴权期间界面已显示「识别中」，若随后失败才跳错误。用户会误以为已在识别但没字幕。

**根因**
缺少「连接中」中间态。

**修复方案**
1. 在 `CaptionSessionState` 增加 `connecting` 状态。
2. `start()` 先置 `connecting`，待 `asr.start()` resolve（或收到 `started` 事件）后再转 `running`。
3. `stateLabel` 增加「连接中」文案；字幕窗口在 `connecting` 时显示「连接中…」。

**涉及文件**
- `src/shared/types.ts`
- `src/renderer/ui/App.tsx`
- `src/renderer/ui/CaptionOverlay.tsx`

**验收标准**
- 开始后到收到 `task-started` 之前显示「连接中」。
- 鉴权失败时从「连接中」直接跳「发生错误」，不经过「识别中」。

---

### P0-4 结束过程中的迟到事件污染状态

**现象**
`handleRealtimeEvent` 只在 `idle` 时早退。`stopping` 期间若收到迟到的 `failed`/`error`，会调用 `fail()` 把刚保存完的会话改成「发生错误」。

**根因**
早退判断未覆盖 `stopping`（以及未来的 `connecting` 收尾）。

**修复方案**
在 `handleRealtimeEvent` 开头扩展早退条件，`stopping` 状态忽略 `failed`/`error` 等迟到事件。

**涉及文件**
- `src/renderer/ui/App.tsx`

**验收标准**
- 正常结束后状态稳定为 idle，不会因迟到事件变为「发生错误」。

---

## P1：长会话体验

### P1-5 转写列表无虚拟化、无自动滚动

**现象**
`segments.map` 渲染全部 final。60 分钟讲座可能上千段，DOM 持续累积导致卡顿；新句子出现时不自动滚到底部，需手动追。

**修复方案**
1. 列表自动滚动到底部（新 final 到达时，若用户已在底部则跟随滚动；用户上滚查看历史时不强制拉回）。
2. 限制可见 DOM 数量：只渲染最近 N 段（如 300），或引入轻量虚拟化。完整内容仍在 Markdown 中。

**涉及文件**
- `src/renderer/ui/App.tsx`
- `src/renderer/styles.css`

**验收标准**
- 长时间运行界面不卡顿。
- 新句子默认自动滚动到底部，用户上滚浏览时不被打断。

---

### P1-6 运行状态可观测性

**现象**
没有计时、发送帧数、partial/final 计数、连接状态。一旦「没字幕」，用户无法判断是麦克风没声、没连上还是鉴权失败。对应文档 5.2。

**修复方案**
1. 新增 `AsrRuntimeStats`（连接状态、会话时长、已发送帧数/字节、partial/final 计数、最近事件时间、最近错误），定义在 `src/shared/types.ts`。
2. Main 侧 `FunAsrSession` 维护并通过事件上报统计。
3. 主界面状态面板展示：ASR 状态、WebSocket 状态、已发送音频时长、partial/final 数、最近事件。

**涉及文件**
- `src/shared/types.ts`
- `src/main/fun-asr.ts`
- `src/main/index.ts`
- `src/preload/index.ts`
- `src/renderer/ui/App.tsx`

**验收标准**
- 讲话时帧数/字节数增加。
- 收到 partial/final 时计数增加。
- 断网或鉴权错误时状态明确。
- 结束后统计重置。

---

### P1-7 错误信息规范化

**现象**
握手失败直接显示 `HTTP 401 ...`、`websocket-error: ...` 原始文本。对应文档 5.6。

**修复方案**
1. 新增 `AppErrorCode` 与 `AppError`（`src/shared/errors.ts`），覆盖鉴权失败、连接失败、task-failed、网络断开、麦克风权限等。
2. Main 侧把底层异常映射为错误码，Renderer 按错误码展示可理解文案（如「API Key 无效，请检查 DashScope API Key」）。
3. 原始 detail 不在主界面暴露，留给日志/调试。

**涉及文件**
- `src/shared/errors.ts`（新增）
- `src/main/fun-asr.ts`
- `src/renderer/ui/App.tsx`

**验收标准**
- 鉴权、网络、麦克风、task-failed 错误均有明确中文提示。
- 界面不暴露 API Key 与原始堆栈。

---

## P2：高频刚需（对照文档 v0.4）

### P2-8 打开 Markdown 记录文件

只显示路径，需手动去 Finder 找。

**修复方案**：新增 IPC `transcript:open` / `transcript:show-in-folder`，Main 用 `shell.openPath` / `shell.showItemInFolder`；记录路径旁加「打开记录」「打开所在文件夹」按钮，无记录时置灰。

**涉及文件**：`src/main/index.ts`、`src/main/transcript.ts`、`src/preload/index.ts`、`src/renderer/ui/App.tsx`

---

### P2-9 字幕窗口位置/大小/字号持久化

`index.ts` 每次硬编码 820×118、底部居中，`resizable: false`，字号无设置项。

**修复方案**：新增 `CaptionWindowSettings`（x/y/width/height/fontSize/opacity，含默认值与越界回退），监听字幕窗口 `move`/`resize` 写入 `settings.json`，创建窗口时读取并校验是否在可见屏幕区域内。开放 `resizable`，设置页加字号项。

**涉及文件**：`src/shared/types.ts`、`src/main/settings-store.ts`、`src/main/index.ts`、`src/renderer/ui/SettingsDialog.tsx`、`src/renderer/ui/CaptionOverlay.tsx`、`src/renderer/styles.css`

---

### P2-10 文案统一

字幕占位符 `Listening...` 与其余中文界面不一致。

**修复方案**：统一为中文（如「聆听中…」），与「已暂停」「连接中…」保持一致。

**涉及文件**：`src/renderer/ui/CaptionOverlay.tsx`

---

## 检查脚本扩展

随修复同步增加无网络检查（对照文档第 13 节）：

- finish 超时后状态进入 closed、socket 关闭。
- 暂停保活帧生成正确。
- `connecting → running` 状态迁移。
- 错误码映射：缺 Key → `ASR_API_KEY_MISSING`，task-failed → `ASR_TASK_FAILED`。
- `CaptionWindowSettings` 损坏时回退默认值。

---

## 总验收

全部 P0 + P1 完成后应满足：

1. 结束后无悬挂 WebSocket，连续开始/结束不重复采集。
2. 暂停 2 分钟后继续识别正常。
3. 连接阶段显示「连接中」，失败不经过「识别中」。
4. 结束期间迟到事件不污染状态。
5. 长会话列表不卡顿、自动滚动。
6. UI 显示连接状态、发送帧数、partial/final 数。
7. 错误提示规范化、不暴露 API Key。
8. `npm run check` 与 `npm run build` 通过。
