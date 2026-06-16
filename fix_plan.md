LectureCaption 全量审计报告

方法:tsc 编译核查 + 三个子代理分模块只读审计(新功能 / 主进程 / 渲染进程)+ 我亲自核实全部 P1。代码 ~6000 行 / 25 文件。

一、先说好消息:上一轮 P0/P1 大多真修了

┌────────────────┬────────┬────────────────────────────────────────────────┐
│    上轮问题    │  状态  │                      证据                      │
├────────────────┼────────┼────────────────────────────────────────────────┤
│ P0-1           │        │ 引入会话代际 token,asr:start 生成              │
│ connecting     │ ✅     │ sessionId,open 后守卫 asrSession?.sessionId    │
│ 竞态 +         │ 已修   │ !== sessionId 阻止续跑;abort 走 rejectOpen     │
│ 麦克风泄漏     │        │ 不再放行 (index.ts:259-285)                    │
├────────────────┼────────┼────────────────────────────────────────────────┤
│ P1-2 字幕      │ ✅     │ partial/final 分支都带 settings:               │
│ settings 丢失  │ 已修   │ settings.captionWindow (App.tsx:186,211)       │
├────────────────┼────────┼────────────────────────────────────────────────┤
│ P1-3           │ ✅     │ withSettingsWrite 串行化 + temp/rename 原子写  │
│ 设置写竞态     │ 已修   │ (settings-store.ts:120-135)                    │
├────────────────┼────────┼────────────────────────────────────────────────┤
│ P1-4           │ ✅     │ close 主动 shutdownActiveSession → abort       │
│ 主窗关闭泄漏   │ 已修   │ (index.ts:769-773)                             │
├────────────────┼────────┼────────────────────────────────────────────────┤
│ P1-5           │ ✅     chunk 保留相位      │
│ 重采样漂移     │ 已修   │ (audio.ts:45-92)                               │
├────────────────┼────────────────────────────┤
│ P1-8           │ ✅     │ assertTranscriptPath/assertAudioPath +         │
│ 路径白名单     │ 基本                       │
├────────────────┼────────┼────────────────────────────────────────────────┤
│ LLM 不默认执行 │ ✅   lOnly 默认            │
│                │ 已落实 │ true,术语提取 useRemote=false                  │
└────────────────┴────────────────────────────┘

二、阻断级:测试链路整个

[P0] npm run check 完全
Checks/core-checks.ts 被删除(git status D),但 package.json:10 的 check
脚本仍指向它 → ERR_MODUL检查。所有新功能(文件转写、热词、归档)无任何测试覆盖。要么恢复测试文件,要么重写 check
脚本——否则后续任何改动都

三、P1(我已逐条核实)

[P1] finish 尾部 final/f丢失
asr:finish 在 await session.finish() 之前就 asrSession = null
(index.ts:300-301)。而 F末句result-generated(final) 和 task-finished (fun-asr.ts:217-227),到达时经
emitAsrEvent,但守卫 asrSId 此时 asrSession 已 null → 直接 return 丢弃 (index.ts:612)。后果:最后一句不写入 Markdown,renderer
收不到 finished。
→ 修法:finish() 完成后再清空 asrSession,或对"正在 finishing 的当前会话"放行。

[P1] 热词读异常一律回退空库 → 后续写入覆盖丢全部分组
readHotwordFile 的 catchEBUSY/JSON 损坏)都返回空库 (hotword-store.ts:111-116,两个 return 完全相同)。一旦瞬时读错 wordGroup用"空库+新分组"原子覆盖原文件 → 所有已存分组永久丢失。                       → 修法:只有 ENOENT 返回 坏文件先备份。
                                                                             [P1] transcript 每句全文
存在 raw-end 标记时,appendTranscript 每来一句都 readFile 整个 md 再 writeFile整个文件 (transcript.ts:复杂度;且非原子(不像hotword/settings 用 temp+rename),写一半崩溃损坏整条记录。                    → 修法:句子用 appendFilee。
                                                                             [P1] 文件转写大文件全量
new Blob([await readFile(filePath)]) 把整文件一次性读进内存                  (file-transcribe.ts:180) 文件大小。长音视频极易OOM。max_file_size_mb 校验只在 policy 返回该字段时才生效。                   → 修法:流式上传,或无 pol
                                                                             四、P1/P2 边界(代理报告,
                                                                             - [P1-6 部分] 渲染进程 n事件过滤只在"两 sessionId都存在且不等"时丢弃,stop→start 过渡期 asrSessionIdRef.current 为 null        时,旧会话迟到 final 会被59)。主进程侧已带sessionId,但 renderer 不按 generation 过滤。                                 - [P2] 文件转写无取消/超 可中断,fetch无超时,任一网络抖动直接 throw 整个任务 (file-transcribe.ts:263-294)。        - [P2] 任务查询用 POST:Dsks/{id},这里用 POST(file-transcribe.ts:269),需核对文档,可能 405。                               - [P2] ws open 回调无状 后,ws真连上会复活会话继续发音频,直到 2.5s 超时 (fun-asr.ts:103-106)。             - [P2] logger 轮转 off-b之前 + slice不计当日新文件,稳态保留 8 个而非 7 (logger.ts:14,34-39)。                    - [P2] 大量 void logEvenrejection:磁盘满/DB锁时触发 unhandledRejection (index.ts 多处)。                                - [P2] HistoryView 双重 (随 query 变),每次按键发list("") 与防抖 search(query) 竞争,结果闪烁 (HistoryView.tsx:24-26)。        - [P2] 术语写回不清洗去 toryView.tsx:95)。
- [P2] 字幕窗 IPC 重复下发:副作用 + 分支各发一次,每事件两条 IPC (App.tsx:124 186/211)。
- [P2] 路径校验不解析 symlink:用 resolve 而非 realpath,Audio                 目录内符号链接可指向外部
- [P2] senderFrame 未校验:只校验 event.sender 顶层 webContents,子 iframe IPC 仍通过(当前 sandbox 下低
- [P2] WAV 落盘 Buffer.concat 峰值翻倍 / copyFile 失败无清理。