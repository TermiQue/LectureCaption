# LectureCaption 下一阶段开发文档

## 1. 文档目的

本文档用于规划 `LectureCaption` 在当前 TypeScript + Electron + Vite + React 版本之后的开发方向。

当前项目已经完成从“短音频文件上传 ASR”到“DashScope Fun-ASR WebSocket 实时流式 ASR”的关键升级。系统已经具备：

* 麦克风采集；
* 100ms PCM 小帧发送；
* Fun-ASR WebSocket 实时识别；
* partial / final 分离；
* 悬浮字幕显示；
* Markdown 记录；
* Mock ASR 调试；
* API Key 安全存储；
* 麦克风电平显示；
* 设备选择；
* 基础构建和检查脚本。

下一阶段的目标不是继续大改架构，而是将当前版本从“已经能流式识别”推进到“真实讲座、网课、会议中可长时间稳定使用”。

---

## 2. 当前版本定位

当前版本可以定位为：

```text
v0.3 实时流式 ASR 原型版
```

它已经完成了最关键的技术路线切换：

```text
旧方案：
音频切片 → WAV 编码 → HTTP 文件上传 → 返回文本

新方案：
AudioWorklet → 16kHz PCM → WebSocket 小帧发送 → partial / final 实时返回
```

当前版本的核心价值是：

1. 已经具备真正流式 ASR 能力；
2. 不再依赖 3 秒音频切片；
3. 字幕延迟理论上明显低于文件上传模式；
4. partial 可用于实时显示；
5. final 可用于 Markdown 持久化记录；
6. Main Process 负责 API Key 和 WebSocket 会话，安全边界较清晰。

---

## 3. 下一阶段版本规划

建议后续版本按如下顺序推进：

| 版本     | 名称       | 核心目标                       |
| ------ | -------- | -------------------------- |
| v0.3.1 | 流式稳定性修复版 | 验证长时间 WebSocket、暂停、结束、异常恢复 |
| v0.4   | 真实讲座可用版  | 增加热词、字幕窗口持久化、记录文件管理、状态统计   |
| v0.5   | 系统声音采集版  | 支持 BlackHole 等系统音频输入       |
| v0.6   | 转写质量优化版  | 自动整理、标点修正、术语修正、重复处理        |
| v0.7   | 摘要笔记版    | 自动生成讲座总结、关键词、重点内容          |
| v0.8   | 历史记录与检索版 | 管理历史讲座、搜索、标签、问答            |
| v0.9   | 打包发布版    | 安装包、图标、签名、公证、自动更新          |

当前最应该开发的是：

```text
v0.3.1 流式稳定性修复版
+
v0.4 真实讲座可用版
```

不建议立刻做摘要、问答、移动端或复杂 UI 美化。

---

# 4. v0.3.1：流式稳定性修复版

## 4.1 版本目标

v0.3.1 的目标是验证并修复当前 Fun-ASR WebSocket 流式链路在真实使用中的稳定性。

需要重点解决：

1. 长时间运行是否稳定；
2. 暂停时是否会被服务端断开；
3. 继续时是否能正常恢复；
4. 结束时是否能释放资源；
5. 网络波动时是否能给出明确错误；
6. WebSocket 断开后是否能安全重启；
7. Main 和 Renderer 的状态是否一致；
8. Markdown 是否只保存 final；
9. 电平显示是否真实反映麦克风输入；
10. full screen / Space 切换时字幕窗口是否稳定显示。

---

## 4.2 真实 ASR 长时间测试

### 测试目标

至少完成以下测试：

```text
10 分钟真实讲话测试
30 分钟真实讲座测试
60 分钟长时间静置 + 间歇讲话测试
```

### 需要记录的指标

建议在主界面或日志中记录：

| 指标             | 说明                          |
| -------------- | --------------------------- |
| WebSocket 连接时间 | 当前会话已连接多久                   |
| 已发送音频帧数        | Renderer 推送到 Main 的 PCM 帧数量 |
| 已发送字节数         | Main 发送到云端的音频字节数            |
| partial 数量     | 收到的中间结果数量                   |
| final 数量       | 收到的最终句子数量                   |
| failed 数量      | 失败事件数量                      |
| reconnect 数量   | 后续如实现重连，统计重连次数              |
| 最近事件时间         | 最近一次 ASR 事件时间               |
| Markdown 写入次数  | final 写入记录次数                |

### 验收标准

v0.3.1 至少应满足：

```text
连续运行 30 分钟不崩溃
WebSocket 不异常卡死
final 能正常写入 Markdown
结束后不会继续发送音频
再次开始不会出现重复采集
```

---

## 4.3 暂停逻辑修复

### 当前风险

当前暂停策略是：

```text
暂停时停止发送音频，但保持 WebSocket 连接
```

这可能带来一个问题：

```text
长时间暂停时，DashScope 服务端可能因为长时间无音频输入而断开连接
```

### 推荐策略

建议将暂停分为两种模式：

#### 短暂停

适用于几十秒以内的暂停：

```text
保持 WebSocket 连接
停止发送真实音频
UI 显示暂停
不写入 Markdown
```

#### 长暂停

适用于超过一定时间的暂停，例如超过 60 秒：

```text
自动 finish 当前 ASR task
保留 Markdown 会话
状态变为 paused
继续时重新 start 新的 ASR session
```

### 推荐实现

新增设置项：

```ts
pauseKeepAliveSeconds: number;
pauseAutoFinishSeconds: number;
```

默认策略：

```text
暂停 0～60 秒：保持连接
暂停超过 60 秒：自动结束 ASR session
继续时重新创建 ASR session
```

### 需要注意

暂停后继续时，不应把旧 buffer 继续发送给 ASR。

继续时流程应为：

```text
清空音频发送缓冲
重新启动音频采集或恢复处理
必要时重新创建 FunAsrSession
继续写入同一个 Markdown 文件
```

---

## 4.4 结束逻辑修复

### 结束时必须释放的资源

点击“结束并保存”后，必须确保：

```text
停止 AudioWorklet
断开 AudioWorkletNode
关闭 AudioContext
停止 MediaStream tracks
停止 Renderer 到 Main 的 asr:audio 推送
Main 发送 finish-task
关闭或清理 WebSocket
清空当前 ASR session
隐藏悬浮字幕窗口
完成 Markdown 记录
状态回到 idle
电平清零
partial 清空
```

### 重点防止的问题

结束后再次开始，不能出现：

```text
两个麦克风流同时运行
两个 AudioContext 同时存在
两个 WebSocket session 同时存在
字幕重复刷新
Markdown 写入旧文件
Dock 恢复行为异常
```

### 验收用例

需要手动测试：

```text
开始 → 结束 → 开始
开始 → 暂停 → 继续 → 结束
开始 → 暂停 2 分钟 → 继续 → 结束
开始 → 断网 → 结束
开始 → 关闭主窗口
```

---

# 5. v0.4：真实讲座可用版

## 5.1 版本目标

v0.4 的目标是让 LectureCaption 真正适合在讲座中使用。

核心不是增加炫酷功能，而是补齐这些高频刚需：

```text
状态可观测
记录可打开
字幕窗口可调整
热词可配置
错误可理解
长时间运行可控
```

---

## 5.2 功能一：ASR 运行状态面板

### 背景

当前主界面已经能显示状态和错误，但对真实 ASR 的运行细节展示还不够。

当“没有字幕”时，用户需要知道问题出在哪里：

```text
麦克风没声音
WebSocket 未连接
ASR 正在连接
ASR 已断开
服务端返回错误
没有 final
网络异常
API Key 无效
```

### 建议新增状态

在主界面增加“实时识别状态”区域：

```text
ASR 状态：连接中 / 识别中 / 暂停 / 正在结束 / 已失败
WebSocket：未连接 / 已连接 / 已关闭
已发送音频：xx 秒
收到 partial：N 条
收到 final：N 条
最近 ASR 事件：x 秒前
最近错误：……
```

### 推荐新增类型

```ts
interface AsrRuntimeStats {
  connectionState: "idle" | "connecting" | "connected" | "closing" | "closed" | "failed";
  sessionStartedAt: number | null;
  lastAudioSentAt: number | null;
  lastEventReceivedAt: number | null;
  sentFrameCount: number;
  sentBytes: number;
  partialCount: number;
  finalCount: number;
  errorCount: number;
  lastError: string | null;
}
```

### 涉及文件

```text
src/shared/types.ts
src/main/fun-asr.ts
src/main/index.ts
src/preload/index.ts
src/renderer/ui/App.tsx
```

### 验收标准

1. 开始识别后能看到连接状态；
2. 讲话时发送帧数和发送字节数增加；
3. 收到 partial / final 时计数增加；
4. 断网或 API Key 错误时显示明确状态；
5. 结束后状态重置。

---

## 5.3 功能二：打开 Markdown 记录文件

### 背景

当前会生成 Markdown 文件，但用户还需要手动去目录中寻找文件。

需要增加：

```text
打开记录文件
打开记录所在文件夹
```

### Main Process 实现

使用 Electron `shell`：

```ts
shell.openPath(filePath);
shell.showItemInFolder(filePath);
```

### IPC 设计

新增接口：

```ts
window.lectureCaption.transcript.open(filePath)
window.lectureCaption.transcript.showInFolder(filePath)
```

新增 IPC：

```text
transcript:open
transcript:show-in-folder
```

### UI 建议

在记录路径旁边增加：

```text
打开记录
打开所在文件夹
```

如果当前没有记录文件，则按钮置灰。

### 验收标准

1. 会话开始后能看到记录路径；
2. 点击“打开记录”能打开 Markdown；
3. 点击“打开所在文件夹”能定位到文件；
4. 文件不存在时给出错误提示；
5. 不影响正在进行的识别会话。

---

## 5.4 功能三：悬浮字幕窗口位置持久化

### 背景

当前字幕窗口位置固定为主屏底部。如果用户需要一边看 PPT、一边写代码、一边看字幕，就需要自由调整位置。

### 需要持久化的内容

建议保存：

```text
captionWindow.x
captionWindow.y
captionWindow.width
captionWindow.height
captionWindow.fontSize
captionWindow.opacity
```

第一版至少实现：

```text
窗口位置
窗口大小
字号
```

### 设置结构建议

```ts
interface CaptionWindowSettings {
  x: number | null;
  y: number | null;
  width: number;
  height: number;
  fontSize: number;
  opacity: number;
}
```

默认值：

```ts
const defaultCaptionWindowSettings: CaptionWindowSettings = {
  x: null,
  y: null,
  width: 820,
  height: 118,
  fontSize: 28,
  opacity: 0.78
};
```

### 保存时机

Main Process 监听字幕窗口：

```text
move
resize
close
```

调用：

```ts
captionWindow.getBounds()
```

并写入 `settings.json`。

### 创建窗口时读取

创建字幕窗口时：

```text
优先使用 settings.captionWindow 的 x / y / width / height
如果没有保存位置，则使用默认底部居中位置
如果保存位置不在当前屏幕可见区域，则回退默认位置
```

### 验收标准

1. 拖动字幕窗口后，重启仍在原位置；
2. 调整窗口大小后，重启仍保留大小；
3. 字号设置能影响字幕窗口排版；
4. 多屏变化后不会创建到屏幕外；
5. 设置损坏时能回退默认值。

---

## 5.5 功能四：热词配置

### 背景

讲座、课程和技术报告里经常出现专有名词。通用 ASR 容易识别错：

```text
TCP
UDP
RAG
Linux 0.11
页表
信号量
FunASR
DashScope
AudioWorklet
SiliconFlow
```

因此需要增加热词配置。

### 设计目标

用户可以在设置页填写热词表：

```text
TCP
UDP
Linux 0.11
页表
信号量
人工智能
大模型
AudioWorklet
FunASR
```

ASR 启动时将热词传给 provider。

### 注意

不同 ASR provider 的热词协议可能不同，因此内部应抽象为统一字段：

```ts
interface AsrStartConfig {
  model: string;
  languageHint: "zh" | "en" | "ja";
  silenceThresholdMs: number;
  hotwords: string[];
}
```

然后在具体 provider 中转换为平台需要的协议格式。

### 设置页 UI

建议提供：

```text
热词表
每行一个词
保存
清空
```

后续可以增加：

```text
课程预设热词
网络课程热词
操作系统热词
计算机网络热词
人工智能热词
```

### Markdown 记录

建议在 Markdown 元数据中记录当次使用的热词数量，而不是完整热词内容。

例如：

```markdown
- 热词数量：12
```

是否记录完整热词可以作为设置项，因为热词中可能包含敏感信息。

### 验收标准

1. 设置页可以编辑并保存热词；
2. 开始识别时热词进入 ASR 配置；
3. Mock 模式不依赖热词但能保留配置；
4. Markdown 记录热词数量；
5. 清空热词后配置正确更新。

---

## 5.6 功能五：错误信息规范化

### 背景

WebSocket 和云端 ASR 的错误可能来自多个层次：

```text
本地麦克风权限错误
设备不可用
WebSocket 连接失败
API Key 无效
服务端 task-failed
网络断开
finish-task 超时
Renderer IPC 错误
```

需要统一错误结构，避免 UI 直接显示底层异常堆栈。

### 推荐错误类型

```ts
type AppErrorCode =
  | "MIC_PERMISSION_DENIED"
  | "MIC_DEVICE_NOT_FOUND"
  | "ASR_API_KEY_MISSING"
  | "ASR_AUTH_FAILED"
  | "ASR_WS_CONNECT_FAILED"
  | "ASR_TASK_FAILED"
  | "ASR_NETWORK_CLOSED"
  | "ASR_SESSION_NOT_RUNNING"
  | "TRANSCRIPT_WRITE_FAILED"
  | "UNKNOWN_ERROR";

interface AppError {
  code: AppErrorCode;
  message: string;
  detail?: string;
  recoverable: boolean;
}
```

### UI 展示原则

主界面只显示用户能理解的信息：

```text
API Key 无效，请检查 DashScope API Key。
麦克风不可用，请检查系统权限或切换输入设备。
实时识别连接已断开，请重新开始。
```

详细错误放在开发日志或调试面板中。

### 验收标准

1. API Key 缺失时提示明确；
2. 麦克风权限被拒绝时提示明确；
3. 网络断开时提示明确；
4. 服务端 task-failed 时提示明确；
5. 不在 UI 中暴露 API Key。

---

## 5.7 功能六：基础日志系统

### 背景

真实测试时，如果出现“没字幕”“断流”“无 final”，需要有基础日志辅助排查。

### 建议记录内容

只记录技术事件，不记录音频内容：

```text
应用启动
ASR start
WebSocket connected
Audio frame sent count
ASR partial received
ASR final received
ASR task-failed
ASR finished
Transcript created
Transcript append failed
Microphone device selected
Session stopped
```

### 日志隐私边界

不得记录：

```text
API Key
完整音频数据
完整转写文本
用户隐私路径之外的信息
```

转写文本已经保存在 Markdown 中，日志中不应重复保存正文。

### 保存位置

可保存到：

```text
app.getPath("userData")/logs
```

### 验收标准

1. 出错时能查到最近 ASR 状态；
2. 日志不包含 API Key；
3. 日志文件不会无限增长；
4. 可在设置页打开日志目录。

---

# 6. v0.5：系统声音采集版

## 6.1 为什么下一阶段需要系统声音

当前只采集麦克风，适合线下讲座。

但你的真实使用场景还包括：

```text
腾讯会议
Zoom
网页直播
B 站课程
录播视频
线上讲座
```

这些场景中，用户往往戴着耳机，麦克风采不到电脑内部声音。因此系统声音采集是 LectureCaption 走向实用的关键功能。

---

## 6.2 推荐实现路线

不建议第一步就写底层虚拟声卡。

推荐先适配：

```text
BlackHole
```

基本流程：

```text
安装 BlackHole
将系统输出或会议软件输出路由到 BlackHole
LectureCaption 枚举 audioinput
用户选择 BlackHole 作为输入设备
Renderer 按普通麦克风方式采集
Fun-ASR 实时识别
```

### 第一版目标

v0.5 不做复杂混音，先实现：

```text
用户可以选择 BlackHole 作为输入设备
软件提供 BlackHole 配置说明
系统声音可进入 ASR
```

---

## 6.3 设备选择优化

当前设置页已经支持指定 `audioinput` 设备。v0.5 应在此基础上增强：

```text
显示设备名称
标记默认设备
标记已保存但暂不可见设备
增加“刷新设备”
增加“授权并显示名称”
增加 BlackHole 使用提示
```

### UI 建议

音频来源设置中加入说明：

```text
如果要识别电脑内部声音，请安装 BlackHole，并在 macOS 音频设置中将目标声音路由到 BlackHole，然后在此处选择 BlackHole 设备。
```

---

## 6.4 系统声音测试用例

需要测试：

```text
网页视频
B 站播放
腾讯会议
Zoom
本地播放器
耳机输出场景
外放场景
```

### 验收标准

1. 选择 BlackHole 后，系统声音能触发电平条；
2. 系统声音能进入 Fun-ASR；
3. 戴耳机时仍能识别电脑内部声音；
4. 切换回默认麦克风后正常；
5. 设备不可见时给出提示。

---

# 7. v0.6：转写质量优化版

## 7.1 版本目标

v0.6 的目标是让 Markdown 从“原始转写稿”变成“可阅读记录”。

Fun-ASR 已经负责实时识别，但真实记录仍可能存在：

```text
断句不自然
标点不完全符合阅读习惯
专业术语错误
口语词过多
中英混杂格式不统一
```

---

## 7.2 推荐功能

### 7.2.1 原始记录与整理记录分离

Markdown 中建议增加：

```markdown
## 实时转写原文

## 整理后文本
```

实时阶段只写入原文。

会话结束后，用户点击：

```text
整理记录
```

再生成整理文本。

### 7.2.2 调用文本模型后处理

可以使用 Qwen、OpenAI 或其他文本模型完成：

```text
标点修正
错别字修正
术语修正
段落整理
口语压缩
标题生成
```

### 7.2.3 热词参与后处理

热词不只用于 ASR，也可以用于后处理。

例如：

```text
将“临纳克斯零点十一”修正为“Linux 0.11”
将“优滴批”修正为“UDP”
```

---

# 8. v0.7：摘要笔记版

## 8.1 版本目标

v0.7 的目标是让用户在讲座结束后快速获得结构化笔记。

### 推荐输出

```markdown
# 讲座总结

## 一、主题概述

## 二、核心内容

## 三、关键概念

## 四、老师强调的内容

## 五、可能的作业或要求

## 六、关键词

## 七、个人待办
```

### 功能按钮

```text
生成摘要
生成复习提纲
提取关键词
提取待办事项
```

### 注意

摘要功能应在转写稳定后再做。否则底层文本质量差，会直接影响摘要质量。

---

# 9. v0.8：历史记录与检索版

## 9.1 版本目标

当用户积累多份 Markdown 后，需要从“文件保存”升级为“记录管理”。

### 推荐功能

```text
历史记录列表
按时间搜索
按标题搜索
按关键词搜索
打开 Markdown
打开所在文件夹
删除记录
重命名记录
添加标签
```

### 存储方案

建议采用：

```text
Markdown 文件 + SQLite 索引
```

Markdown 继续作为主记录格式，SQLite 只做索引。

### SQLite 表设计示例

```sql
sessions(
  id TEXT PRIMARY KEY,
  title TEXT,
  file_path TEXT,
  created_at TEXT,
  model TEXT,
  audio_source TEXT,
  language_hint TEXT,
  duration_seconds REAL,
  summary TEXT
)
```

---

# 10. v0.9：打包发布版

## 10.1 版本目标

当核心功能稳定后，再进入正式发布流程。

### 需要完成

```text
应用图标
electron-builder 打包
macOS dmg
配置迁移
自动更新
错误日志导出
隐私说明
麦克风权限引导
签名
公证
npm audit 处理
```

### 注意

当前仍处于快速迭代期，不建议过早投入大量精力做签名、公证和自动更新。

---

# 11. 当前最优先任务清单

## 11.1 P0：必须优先完成

```text
1. 真实 Fun-ASR 连续 30 分钟测试
2. 暂停超过 60 秒后的处理策略
3. 结束后资源释放检查
4. WebSocket 状态统计
5. ASR 错误信息规范化
6. 打开 Markdown 记录文件
```

## 11.2 P1：强烈建议完成

```text
1. 悬浮字幕窗口位置持久化
2. 字幕字号设置
3. 热词配置
4. 日志系统
5. 打开日志目录
6. 记录文件所在文件夹打开
```

## 11.3 P2：下一阶段完成

```text
1. BlackHole 系统声音采集引导
2. 历史记录列表
3. 转写后处理
4. 摘要生成
5. 安装包发布
```

---

# 12. 建议修改文件

## 12.1 v0.3.1 可能修改

```text
src/main/fun-asr.ts
src/main/index.ts
src/shared/types.ts
src/preload/index.ts
src/renderer/ui/App.tsx
src/renderer/audio/microphone-session.ts
```

## 12.2 v0.4 可能新增

```text
src/shared/errors.ts
src/shared/asr-stats.ts
src/shared/hotwords.ts
src/shared/caption-window-settings.ts
src/main/logger.ts
```

## 12.3 v0.4 可能修改

```text
src/main/settings-store.ts
src/main/transcript.ts
src/main/index.ts
src/main/fun-asr.ts
src/preload/index.ts
src/renderer/ui/App.tsx
src/renderer/ui/SettingsDialog.tsx
src/renderer/ui/CaptionOverlay.tsx
src/renderer/styles.css
Checks/core-checks.ts
```

---

# 13. 检查脚本扩展建议

当前 `npm run check` 已覆盖协议构造、重采样、PCM 转换等核心逻辑。

建议继续增加检查：

```text
Fun-ASR partial/final 事件解析
ASR 状态统计更新
错误结构规范化
热词文本解析
CaptionWindowSettings 默认值和修正逻辑
字幕文本拼接规则
Markdown metadata 生成
```

示例检查项：

```text
1. 每行热词解析后能去除空行
2. 重复热词能去重
3. 空热词表不会破坏 ASR start config
4. 字幕窗口设置损坏时能回退默认值
5. API Key 缺失时返回 ASR_API_KEY_MISSING
6. task-failed 能转换为 ASR_TASK_FAILED
```

---

# 14. v0.4 验收标准

v0.4 完成后，应满足：

```text
1. 真实 Fun-ASR 能连续运行 30 分钟
2. 暂停和继续不会导致状态错乱
3. 结束后再次开始不会重复采集
4. UI 能显示 WebSocket 和 ASR 运行状态
5. UI 能显示发送帧数、partial 数、final 数
6. Markdown 文件可以一键打开
7. Markdown 文件所在文件夹可以一键打开
8. 悬浮字幕窗口位置和大小可以持久化
9. 字幕字号可以设置
10. 热词可以编辑和保存
11. API Key 不出现在日志、Markdown 和 Renderer 长期状态中
12. 网络错误、鉴权错误、麦克风错误都有明确提示
13. npm run check 通过
14. npm run build 通过
```

