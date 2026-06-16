# LectureCaption 开发计划（至打包前）

本计划依据《LectureCaption 下一阶段开发文档》编写，覆盖从 **v0.3.1 流式稳定性修复版** 到 **v0.8 历史记录与检索版** 的连续开发路径，止于进入 **v0.9 打包发布版**（签名、公证、安装包）之前。

目标：在不进入发布工程的前提下，把当前 v0.3 流式原型推进为「功能完整、长时间稳定、记录可管理」的可用产品。

## 总览

| 阶段 | 版本 | 核心目标 | 退出条件 |
| --- | --- | --- | --- |
| 0 | v0.3.1 | 流式稳定性修复 | P0 缺陷清零，连续 30 分钟稳定 |
| 1 | v0.4 | 真实讲座可用 | 状态可观测、记录可打开、字幕可调、热词可配 |
| 2 | v0.5 | 系统声音采集 | BlackHole 系统声音可进入 ASR |
| 3 | v0.6 | 转写质量优化 | 原文与整理稿分离，可一键整理 |
| 4 | v0.7 | 摘要笔记 | 可生成结构化讲座笔记 |
| 5 | v0.8 | 历史记录与检索 | 历史可列表、搜索、管理 |
| — | 打包前就绪 | 进入 v0.9 前的检查 | 功能冻结、文档与检查齐备 |

每个阶段结束须通过 `npm run check` 与 `npm run build`，并补充对应的无网络检查项。阶段按顺序推进，前一阶段退出条件未达成不进入下一阶段。

---

## 阶段 0：v0.3.1 流式稳定性修复版

本阶段直接采用并执行 `FIX_PLAN.md` 中的 P0 与 P1 第 6、7 项。这是后续一切功能的地基——若流式链路不稳，状态面板和后处理都无意义。

### 任务

1. **P0-1 finish 超时关连接**：`FunAsrSession.finish()` 增加自身超时兜底，超时主动 `terminate` 并释放。（`src/main/fun-asr.ts`）
2. **P0-2 暂停保活**：短暂停期间持续发送静音帧维持连接；预留长暂停自动 finish + 继续时重建 session 的扩展点。（`microphone-session.ts`、`App.tsx`、`fun-asr.ts`）
3. **P0-3 连接中状态**：新增 `connecting` 状态，握手期间显示「连接中」。（`types.ts`、`App.tsx`、`CaptionOverlay.tsx`）
4. **P0-4 迟到事件防污染**：`stopping`/`connecting` 收尾期间忽略迟到 `failed`/`error`。（`App.tsx`）
5. **错误规范化**（FIX_PLAN P1-7）：新增 `src/shared/errors.ts`，底层异常映射为错误码与可理解文案。
6. **运行状态统计**（FIX_PLAN P1-6）：新增 `AsrRuntimeStats`，Main 维护并上报，主界面展示连接状态、已发送时长、partial/final 计数、最近事件。

### 长时间测试（文档 4.2）

- 10 分钟连续讲话；30 分钟讲座；60 分钟静置+间歇讲话。
- 用例：开始→结束→开始；开始→暂停→继续→结束；开始→暂停 2 分钟→继续→结束；开始→断网→结束；开始→关闭主窗口。

### 退出条件

1. 连续运行 30 分钟不崩溃、不卡死。
2. 结束后无悬挂 WebSocket；连续开始/结束不重复采集。
3. 暂停 2 分钟后继续识别正常。
4. final 正确写入 Markdown，partial 不写盘。
5. UI 显示连接状态与发送/识别计数。
6. 错误提示规范化，不暴露 API Key 与原始堆栈。

### 检查扩展

finish 超时后 socket 关闭；暂停保活帧生成；`connecting → running` 迁移；错误码映射（缺 Key → `ASR_API_KEY_MISSING`，task-failed → `ASR_TASK_FAILED`）。

---

## 阶段 1：v0.4 真实讲座可用版

让 LectureCaption 真正适合讲座使用。核心是补齐高频刚需，而非炫酷功能。阶段 0 已完成「状态可观测」「错误可理解」，本阶段补齐其余四项。

### 任务

1. **打开 Markdown 记录文件**（文档 5.3）
   - 新增 IPC `transcript:open` / `transcript:show-in-folder`，Main 用 `shell.openPath` / `shell.showItemInFolder`。
   - 主界面记录路径旁加「打开记录」「打开所在文件夹」按钮，无记录时置灰，文件不存在给出提示。
   - 涉及：`src/main/index.ts`、`src/main/transcript.ts`、`src/preload/index.ts`、`src/renderer/ui/App.tsx`

2. **悬浮字幕窗口位置/大小/字号持久化**（文档 5.4）
   - 新增 `CaptionWindowSettings`（x/y/width/height/fontSize/opacity，默认 820×118、字号 28、不透明度 0.78）。
   - 监听字幕窗口 `move`/`resize`/`close`，`getBounds()` 写入 `settings.json`。
   - 创建窗口时读取并校验是否在可见屏幕区域内，越界回退默认底部居中；开放 `resizable`。
   - 设置页增加字号项；字号变化影响字幕排版（`CaptionOverlay` 已按 CSS 测量，需联通设置）。
   - 涉及：`src/shared/types.ts`（或新增 `caption-window-settings.ts`）、`src/main/settings-store.ts`、`src/main/index.ts`、`src/renderer/ui/SettingsDialog.tsx`、`src/renderer/ui/CaptionOverlay.tsx`、`src/renderer/styles.css`

3. **热词配置**（文档 5.5）
   - 设置页增加热词表（每行一词，保存/清空），解析时去空行、去重。
   - 抽象统一 `AsrStartConfig.hotwords: string[]`，在 `FunAsrSession` 内转换为 Fun-ASR 协议字段；Mock 模式保留配置但不依赖。
   - Markdown 元数据记录热词数量（是否记录完整热词作为设置项，默认只记数量）。
   - 涉及：新增 `src/shared/hotwords.ts`、`src/shared/types.ts`、`src/main/fun-asr.ts`、`src/shared/fun-asr-protocol.ts`、`src/main/transcript.ts`、`src/renderer/ui/SettingsDialog.tsx`

4. **转写列表长会话优化**（FIX_PLAN P1-5，并入本阶段）
   - 自动滚动到底部（用户上滚浏览时不强制拉回）；限制可见 DOM 数量（如最近 300 段）。
   - 涉及：`src/renderer/ui/App.tsx`、`src/renderer/styles.css`

5. **基础日志系统**（文档 5.7）
   - 记录技术事件（启动、ASR start、WS connected、帧数、partial/final、task-failed、finished、transcript created、设备选择、session stopped），不记录 API Key、完整音频、完整正文。
   - 保存到 `app.getPath("userData")/logs`，按大小/数量轮转，避免无限增长。
   - 设置页提供「打开日志目录」。
   - 涉及：新增 `src/main/logger.ts`、`src/main/index.ts`、`src/main/fun-asr.ts`、`src/renderer/ui/SettingsDialog.tsx`

6. **文案统一**（FIX_PLAN P2-10）：字幕占位符 `Listening...` 改中文。

### 退出条件（文档 14）

1. 真实 Fun-ASR 连续运行 30 分钟。
2. 暂停/继续不导致状态错乱；结束后再开始不重复采集。
3. UI 显示 WebSocket/ASR 状态与发送帧数、partial/final 数。
4. Markdown 可一键打开、所在文件夹可一键打开。
5. 字幕窗口位置/大小持久化，字号可设置。
6. 热词可编辑保存，开始识别时进入 ASR 配置，Markdown 记录热词数量。
7. API Key 不出现在日志、Markdown、Renderer 长期状态中。
8. 网络/鉴权/麦克风错误均有明确提示。
9. `npm run check` 与 `npm run build` 通过。

### 检查扩展（文档 13）

热词解析去空行/去重；空热词表不破坏 start config；`CaptionWindowSettings` 损坏回退默认；字幕文本拼接规则；Markdown metadata 生成。

---

## 阶段 2：v0.5 系统声音采集版

支持识别电脑内部声音（腾讯会议、Zoom、网页直播、B 站课程、录播），让戴耳机时也能识别。第一版不写虚拟声卡，先适配 BlackHole。

### 任务

1. **BlackHole 输入适配**
   - BlackHole 在 macOS 上以 `audioinput` 设备出现，现有采集链路（`getUserMedia` + `deviceId: { exact }`）可直接复用。
   - 验证选中 BlackHole 后电平条与 ASR 正常工作，无需新增采集逻辑。
   - 涉及：`src/renderer/audio/microphone-session.ts`（确认兼容，必要时调整约束）。

2. **设备选择增强**（文档 6.3）
   - 显示设备名称、标记默认设备、标记「已保存但暂不可见」设备、增加「刷新设备」（已有）、「授权并显示名称」（已有）。
   - 在音频来源设置中加入 BlackHole 使用说明文案（如何在系统音频设置中路由）。
   - 涉及：`src/renderer/ui/SettingsDialog.tsx`、`src/renderer/styles.css`

3. **来源类型标注**（可选增强）
   - 在 Markdown 元数据与状态面板区分「麦克风 / 系统声音」来源。
   - 涉及：`src/shared/types.ts`、`src/main/transcript.ts`、`src/renderer/ui/App.tsx`

### 测试用例（文档 6.4）

网页视频、B 站播放、腾讯会议、Zoom、本地播放器、耳机输出、外放。

### 退出条件

1. 选择 BlackHole 后系统声音触发电平条。
2. 系统声音能进入 Fun-ASR。
3. 戴耳机时仍能识别电脑内部声音。
4. 切换回默认麦克风后正常。
5. 设备不可见时给出提示。

### 检查扩展

设备来源标签生成；不可见设备保留逻辑。

---

## 阶段 3：v0.6 转写质量优化版

让 Markdown 从「原始转写稿」升级为「可阅读记录」。实时阶段只写原文，会话结束后可一键整理。

### 任务

1. **原文与整理稿分离**（文档 7.2.1）
   - Markdown 结构改为「## 实时转写原文」与「## 整理后文本」两段，实时阶段只写原文。
   - 涉及：`src/main/transcript.ts`、`src/shared/types.ts`

2. **文本后处理**（文档 7.2.2）
   - 会话结束后「整理记录」按钮，调用文本模型（Qwen/DashScope text）完成标点修正、错别字、术语修正、段落整理、口语压缩、标题生成。
   - 后处理在 Main 进程调用，复用已加密的 API Key；结果写入「整理后文本」段。
   - 新增 IPC `transcript:refine`，需处理超时、失败回退（保留原文）。
   - 涉及：新增 `src/main/text-refine.ts`、`src/main/index.ts`、`src/preload/index.ts`、`src/renderer/ui/App.tsx`

3. **热词参与后处理**（文档 7.2.3）
   - 将 v0.4 的热词表作为术语词典传入后处理 prompt（如「优滴批」→「UDP」、「临纳克斯零点十一」→「Linux 0.11」）。
   - 涉及：`src/main/text-refine.ts`、`src/shared/hotwords.ts`

### 退出条件

1. 实时阶段只写原文，partial 不写盘。
2. 点击「整理记录」能生成整理后文本，失败时保留原文并提示。
3. 整理过程不阻塞、不影响已保存原文。
4. 热词作为术语参与整理。
5. API Key 不出现在 prompt 日志中。

### 检查扩展

Markdown 双段结构生成；后处理失败回退保留原文；术语词典注入。

---

## 阶段 4：v0.7 摘要笔记版

讲座结束后快速生成结构化笔记。依赖 v0.6 的文本质量，故排在其后。

### 任务

1. **摘要生成**（文档 8.1）
   - 基于整理后文本生成：主题概述、核心内容、关键概念、老师强调内容、可能的作业/要求、关键词、个人待办。
   - 功能按钮：生成摘要、生成复习提纲、提取关键词、提取待办。
   - 复用 v0.6 的文本模型调用层，新增摘要 prompt 模板。
   - 涉及：`src/main/text-refine.ts`（或新增 `src/main/summarize.ts`）、`src/main/index.ts`、`src/preload/index.ts`、`src/renderer/ui/App.tsx`

2. **摘要写入 Markdown**
   - 摘要追加为「## 讲座总结」段，与原文、整理稿并存。
   - 涉及：`src/main/transcript.ts`

### 退出条件

1. 能从整理后文本生成结构化摘要并写入 Markdown。
2. 各摘要按钮独立可用，失败时提示且不破坏已有内容。
3. 文本质量不足时摘要不报错（优雅降级）。

### 检查扩展

摘要 Markdown 段生成；空文本/超短文本的降级处理。

---

## 阶段 5：v0.8 历史记录与检索版

积累多份 Markdown 后，从「文件保存」升级为「记录管理」。Markdown 仍为主记录格式，SQLite 仅做索引。

### 任务

1. **存储与索引**（文档 9）
   - 引入 SQLite（如 better-sqlite3），建 `sessions` 表（id、title、file_path、created_at、model、audio_source、language_hint、duration_seconds、summary）。
   - 会话结束时写入索引；启动时扫描 Transcripts 目录补齐缺失索引。
   - 涉及：新增 `src/main/history-store.ts`、`src/main/index.ts`、`package.json`（依赖）

2. **历史记录列表与检索**
   - 新增历史视图：列表、按时间/标题/关键词搜索、打开 Markdown、打开所在文件夹、删除、重命名、标签。
   - 删除为高风险操作，需二次确认，且只删索引或同时删文件需明确提示。
   - 涉及：新增 `src/renderer/ui/HistoryView.tsx`、`src/preload/index.ts`、`src/renderer/ui/App.tsx`、`src/renderer/styles.css`

3. **导航整合**
   - 主界面增加「历史」入口，与「设置」并列。
   - 涉及：`src/renderer/ui/App.tsx`

### 退出条件

1. 历史记录可列表展示并按时间/标题/关键词搜索。
2. 可打开、定位、重命名、打标签、删除记录（删除有确认）。
3. 索引与实际 Markdown 文件一致，缺失能补齐。
4. SQLite 损坏或缺失时能重建，不阻塞主流程。

### 检查扩展

索引记录序列化；搜索过滤逻辑；缺失索引补齐；删除确认路径。

---

## 打包前就绪检查（进入 v0.9 之前）

完成 v0.8 后、进入签名/公证/安装包之前，做一次功能冻结与整体核对。本阶段不含发布工程。

### 清单

1. **功能完整性**：阶段 0–5 全部退出条件达成。
2. **长稳验证**：真实 Fun-ASR 连续 60 分钟，覆盖暂停/继续/断网/系统声音切换。
3. **安全边界复核**：API Key 不入 Git、Markdown、字幕 payload、日志、后处理 prompt 日志、SQLite。
4. **隐私核对**：日志不含完整音频与完整正文；删除记录行为符合预期。
5. **依赖审计**：处理 `npm audit` 报告的漏洞（评估 better-sqlite3 等新增依赖）。
6. **文档同步**：更新 `IMPLEMENTATION.md` 反映全部新功能；`FIX_PLAN.md` 缺陷全部关闭。
7. **检查与构建**：`npm run check` 与 `npm run build` 全绿，检查脚本覆盖各阶段新增逻辑。
8. **图标与权限文案预备**：准备应用图标与麦克风权限说明文案（实际签名/公证留给 v0.9）。

### 不在本计划内（留给 v0.9）

electron-builder 打包、macOS dmg、签名、公证、自动更新、配置迁移、错误日志导出 UI。

---

## 里程碑顺序小结

```text
v0.3.1 修复（地基）
  → v0.4 可用版（状态/记录/字幕/热词/日志）
  → v0.5 系统声音（BlackHole）
  → v0.6 转写整理（原文/整理分离 + 文本模型）
  → v0.7 摘要笔记（依赖 v0.6 质量）
  → v0.8 历史检索（SQLite 索引）
  → 打包前就绪检查（功能冻结）
  ── 之后才进入 v0.9 发布工程 ──
```

每个箭头是一道质量门：前一版退出条件未达成不前进。后处理类功能（v0.6/v0.7）务必排在转写稳定（v0.3.1/v0.4）之后，否则底层文本质量会直接拖累整理与摘要效果。
