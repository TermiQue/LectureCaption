import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MicrophoneSession } from "../audio/microphone-session";
import {
  DEFAULT_RUNTIME_STATS,
  DEFAULT_SETTINGS,
  formatTimestamp,
  modelDisplayName,
  type AppSettings,
  type AsrRuntimeStats,
  type CaptionSegment,
  type CaptionSessionState,
  type RealtimeEvent
} from "../../shared/types";
import { appErrorFromUnknown, normalizeAsrError, normalizeMicrophoneError } from "../../shared/errors";
import { hotwordCount, parseHotwords } from "../../shared/hotwords";
import { SettingsDialog } from "./SettingsDialog";
import { HistoryView } from "./HistoryView";

export function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [state, setState] = useState<CaptionSessionState>("idle");
  const [segments, setSegments] = useState<CaptionSegment[]>([]);
  const [currentPartial, setCurrentPartial] = useState<string | null>(null);
  const [recordPath, setRecordPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [inputLevel, setInputLevel] = useState(0);
  const [audioInputDevices, setAudioInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [runtimeStats, setRuntimeStats] = useState<AsrRuntimeStats>(DEFAULT_RUNTIME_STATS);
  const [isProcessingTranscript, setIsProcessingTranscript] = useState(false);
  const sessionRef = useRef<MicrophoneSession | null>(null);
  const stateRef = useRef<CaptionSessionState>("idle");
  const segmentsRef = useRef<CaptionSegment[]>([]);
  const recordPathRef = useRef<string | null>(null);
  const transcriptPanelRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollTranscriptRef = useRef(true);

  useEffect(() => {
    void window.lectureCaption.settings.load().then(setSettings).catch((reason: unknown) => {
      setError(toErrorMessage(reason));
    });
  }, []);

  const loadAudioInputDevices = useCallback(async (): Promise<void> => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioInputDevices(devices.filter((device) => device.kind === "audioinput"));
    } catch {
      setAudioInputDevices([]);
    }
  }, []);

  useEffect(() => {
    void loadAudioInputDevices();
    navigator.mediaDevices.addEventListener("devicechange", loadAudioInputDevices);
    return () => {
      navigator.mediaDevices.removeEventListener("devicechange", loadAudioInputDevices);
    };
  }, [loadAudioInputDevices]);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);

  useEffect(() => {
    recordPathRef.current = recordPath;
  }, [recordPath]);

  const captionStreamText = useMemo(
    () => buildCaptionStreamText(segments, currentPartial),
    [currentPartial, segments]
  );
  const audioInputLabel = useMemo(
    () => getAudioInputLabel(settings.audioInputDeviceId, audioInputDevices),
    [audioInputDevices, settings.audioInputDeviceId]
  );
  const visibleSegments = useMemo(() => segments.slice(-300), [segments]);

  const updateCaptionWindow = useCallback(
    (text = captionStreamText, nextState = state) => {
      if (nextState === "connecting" || nextState === "running" || nextState === "paused") {
        void window.lectureCaption.captionWindow.update({ text, state: nextState, settings: settings.captionWindow });
      } else {
        void window.lectureCaption.captionWindow.hide();
      }
    },
    [captionStreamText, settings.captionWindow, state]
  );

  useEffect(() => {
    updateCaptionWindow();
  }, [updateCaptionWindow]);

  useEffect(() => {
    if (!shouldAutoScrollTranscriptRef.current) {
      return;
    }

    const element = transcriptPanelRef.current;
    if (element) {
      element.scrollTop = element.scrollHeight;
    }
  }, [currentPartial, segments]);

  const fail = useCallback((reason: unknown) => {
    const message = appErrorFromUnknown(reason).message;
    setError(message);
    setState("failed");
    stateRef.current = "failed";
    setInputLevel(0);
    setCurrentPartial(null);
    void sessionRef.current?.stop();
    sessionRef.current = null;
    void window.lectureCaption.asr.abort();
    void window.lectureCaption.captionWindow.hide();
  }, []);

  const handleRealtimeEvent = useCallback(
    (event: RealtimeEvent) => {
      if (event.kind === "stats") {
        setRuntimeStats(event.stats);
        return;
      }

      if (stateRef.current === "stopping" && (event.kind === "failed" || event.kind === "error")) {
        return;
      }

      if (stateRef.current === "idle" && event.kind !== "started") {
        return;
      }

      if (event.kind === "started") {
        setError(null);
        setState("running");
        stateRef.current = "running";
        updateCaptionWindow(captionStreamText, "running");
        return;
      }

      if (event.kind === "partial") {
        const nextPartial = event.text;
        setCurrentPartial(nextPartial);
        const text = buildCaptionStreamText(segmentsRef.current, nextPartial);
        void window.lectureCaption.captionWindow.update({ text, state: stateRef.current });
        return;
      }

      if (event.kind === "final") {
        const segment: CaptionSegment = {
          id: `${event.sentenceId}-${event.beginTimeMs}-${event.endTimeMs}`,
          startTime: event.beginTimeMs / 1000,
          endTime: event.endTimeMs / 1000,
          text: event.text
        };
        const nextSegments = [...segmentsRef.current, segment];
        segmentsRef.current = nextSegments;
        setSegments(nextSegments);
        setCurrentPartial(null);

        if (recordPathRef.current) {
          void window.lectureCaption.transcript.append(recordPathRef.current, segment).catch(fail);
        }

        const text = buildCaptionStreamText(nextSegments, null);
        void window.lectureCaption.captionWindow.update({ text, state: stateRef.current });
        return;
      }

      if (event.kind === "failed") {
        fail(normalizeAsrError(event.code, event.message));
        return;
      }

      if (event.kind === "error") {
        fail(event.code ? normalizeAsrError(event.code, event.message) : new Error(event.message));
      }
    },
    [captionStreamText, fail, updateCaptionWindow]
  );

  useEffect(() => window.lectureCaption.asr.onEvent(handleRealtimeEvent), [handleRealtimeEvent]);

  const start = useCallback(async () => {
    if (stateRef.current !== "idle" && stateRef.current !== "failed") {
      return;
    }

    if (!settings.usesMockASR && !settings.hasApiKey) {
      fail(new Error("请先在设置中保存阿里云 DashScope API Key"));
      return;
    }

    setSegments([]);
    segmentsRef.current = [];
    setCurrentPartial(null);
    setInputLevel(0);
    setError(null);
    setRuntimeStats({
      ...DEFAULT_RUNTIME_STATS,
      connectionState: "connecting",
      sessionStartedAt: Date.now()
    });
    setState("connecting");
    stateRef.current = "connecting";

    try {
      await window.lectureCaption.captionWindow.show({ text: "", state: "connecting", settings: settings.captionWindow });
      const path = await window.lectureCaption.transcript.start({
        startedAt: new Date().toISOString(),
        model: settings.selectedModel,
        audioSource: audioInputLabel,
        audioSourceKind: settings.audioSourceKind,
        configuration: settings.configuration,
        hotwordCount: hotwordCount(settings.hotwords)
      });
      setRecordPath(path);
      recordPathRef.current = path;

      await window.lectureCaption.asr.start({
        model: settings.selectedModel,
        usesMockASR: settings.usesMockASR,
        maxSentenceSilence: settings.configuration.maxSentenceSilence,
        languageHint: settings.configuration.languageHint,
        sampleRate: settings.configuration.targetSampleRate,
        hotwords: parseHotwords(settings.hotwords)
      });

      setState("running");
      stateRef.current = "running";

      const microphoneSession = new MicrophoneSession(settings.configuration, settings.audioInputDeviceId, {
        onFrame: (frame) => {
          if (stateRef.current === "running" || stateRef.current === "paused") {
            window.lectureCaption.asr.pushAudio(frame);
          }
        },
        onLevel: setInputLevel,
        onError: (microphoneError) => fail(normalizeMicrophoneError(microphoneError))
      });

      sessionRef.current = microphoneSession;
      await microphoneSession.start();
      void loadAudioInputDevices();
      await window.lectureCaption.captionWindow.show({ text: "", state: "running", settings: settings.captionWindow });
    } catch (reason) {
      fail(reason);
    }
  }, [audioInputLabel, fail, loadAudioInputDevices, settings]);

  const pauseOrResume = useCallback(() => {
    if (stateRef.current === "running") {
      sessionRef.current?.setPaused(true);
      setState("paused");
      stateRef.current = "paused";
      setInputLevel(0);
      updateCaptionWindow(captionStreamText, "paused");
      return;
    }

    if (stateRef.current === "paused") {
      sessionRef.current?.setPaused(false);
      setState("running");
      stateRef.current = "running";
      updateCaptionWindow(captionStreamText, "running");
    }
  }, [captionStreamText, updateCaptionWindow]);

  const stop = useCallback(async () => {
    if (stateRef.current === "idle") {
      return;
    }

    setState("stopping");
    stateRef.current = "stopping";

    try {
      await sessionRef.current?.stop();
      sessionRef.current = null;
      await withTimeout(window.lectureCaption.asr.finish(), 4_000);
      await window.lectureCaption.transcript.finish();
      await window.lectureCaption.captionWindow.hide();

      setCurrentPartial(null);
      setInputLevel(0);
      setState("idle");
      stateRef.current = "idle";
    } catch (reason) {
      fail(reason);
    }
  }, []);

  const handleSaveSettings = useCallback((nextSettings: AppSettings) => {
    setSettings(nextSettings);
  }, []);

  const openRecord = useCallback(async () => {
    if (!recordPathRef.current) {
      return;
    }

    try {
      await window.lectureCaption.transcript.open(recordPathRef.current);
    } catch (reason) {
      fail(reason);
    }
  }, [fail]);

  const showRecordInFolder = useCallback(async () => {
    if (!recordPathRef.current) {
      return;
    }

    try {
      await window.lectureCaption.transcript.showInFolder(recordPathRef.current);
    } catch (reason) {
      fail(reason);
    }
  }, [fail]);

  const refineRecord = useCallback(async () => {
    if (!recordPathRef.current) {
      return;
    }

    setIsProcessingTranscript(true);
    try {
      await window.lectureCaption.transcript.refine(recordPathRef.current);
    } catch (reason) {
      fail(reason);
    } finally {
      setIsProcessingTranscript(false);
    }
  }, [fail]);

  const summarizeRecord = useCallback(async () => {
    if (!recordPathRef.current) {
      return;
    }

    setIsProcessingTranscript(true);
    try {
      await window.lectureCaption.transcript.summarize(recordPathRef.current);
    } catch (reason) {
      fail(reason);
    } finally {
      setIsProcessingTranscript(false);
    }
  }, [fail]);

  return (
    <main className="app-shell">
      <section className="toolbar">
        <div>
          <h1>LectureCaption</h1>
          <p>实时麦克风字幕 · Fun-ASR 流式识别 · Markdown 记录</p>
        </div>
        <div className="toolbar-actions">
          <button className="secondary-button" type="button" onClick={() => setIsHistoryOpen(true)}>
            历史
          </button>
          <button className="secondary-button" type="button" onClick={() => setIsSettingsOpen(true)}>
            设置
          </button>
        </div>
      </section>

      <section className="controls">
        <button className="primary-button" type="button" onClick={() => void start()} disabled={state !== "idle" && state !== "failed"}>
          开始
        </button>
        <button className="secondary-button" type="button" onClick={pauseOrResume} disabled={state !== "running" && state !== "paused"}>
          {state === "paused" ? "继续" : "暂停"}
        </button>
        <button className="secondary-button" type="button" onClick={() => void stop()} disabled={state === "idle" || state === "stopping"}>
          结束并保存
        </button>
      </section>

      <section className="status-panel">
        <div className="status-row">
          <strong>{stateLabel(state)}</strong>
          <span>{modelDisplayName(settings.selectedModel)}</span>
        </div>
        {error ? <p className="error-text">{error}</p> : null}
        {recordPath ? (
          <div className="record-row">
            <p className="record-path">记录：{recordPath}</p>
            <div className="record-actions">
              <button className="secondary-button compact-button" type="button" onClick={() => void openRecord()}>
                打开记录
              </button>
              <button className="secondary-button compact-button" type="button" onClick={() => void showRecordInFolder()}>
                打开所在文件夹
              </button>
              <button
                className="secondary-button compact-button"
                type="button"
                onClick={() => void refineRecord()}
                disabled={isProcessingTranscript}
              >
                整理记录
              </button>
              <button
                className="secondary-button compact-button"
                type="button"
                onClick={() => void summarizeRecord()}
                disabled={isProcessingTranscript}
              >
                生成摘要
              </button>
            </div>
          </div>
        ) : null}
        <div className="runtime-grid">
          <Metric label="WebSocket" value={connectionStateLabel(runtimeStats.connectionState)} />
          <Metric label="已发送音频" value={formatAudioSeconds(runtimeStats.sentBytes, settings.configuration.targetSampleRate)} />
          <Metric label="音频帧" value={String(runtimeStats.sentFrameCount)} />
          <Metric label="Partial" value={String(runtimeStats.partialCount)} />
          <Metric label="Final" value={String(runtimeStats.finalCount)} />
          <Metric label="最近事件" value={formatRelativeTime(runtimeStats.lastEventReceivedAt)} />
        </div>
        <div className="audio-monitor">
          <div className="audio-source">
            <span>输入来源</span>
            <strong>{audioInputLabel}</strong>
          </div>
          <div className="level-meter" aria-label={`麦克风电平 ${Math.round(inputLevel * 100)}%`}>
            <div className="level-meter-fill" style={{ width: `${Math.round(inputLevel * 100)}%` }} />
          </div>
          <span className="level-value">{Math.round(inputLevel * 100)}%</span>
        </div>
      </section>

      <section className="transcript-panel" ref={transcriptPanelRef} onScroll={() => {
        shouldAutoScrollTranscriptRef.current = isNearBottom(transcriptPanelRef.current);
      }}>
        {segments.length === 0 && !currentPartial ? (
          <div className="empty-state">等待识别内容</div>
        ) : (
          <div className="segment-list">
            {segments.length > visibleSegments.length ? (
              <div className="list-truncation">仅显示最近 {visibleSegments.length} 段，完整内容已保存到 Markdown。</div>
            ) : null}
            {visibleSegments.map((segment) => (
              <article className="segment" key={segment.id}>
                <time>{formatTimestamp(segment.startTime)}</time>
                <p>{segment.text}</p>
              </article>
            ))}
            {currentPartial ? (
              <article className="segment partial-segment">
                <time>识别中</time>
                <p>{currentPartial}</p>
              </article>
            ) : null}
          </div>
        )}
      </section>

      {isSettingsOpen ? (
        <SettingsDialog
          settings={settings}
          onClose={() => setIsSettingsOpen(false)}
          onSaved={handleSaveSettings}
        />
      ) : null}
      {isHistoryOpen ? <HistoryView onClose={() => setIsHistoryOpen(false)} /> : null}
    </main>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function buildCaptionStreamText(segments: CaptionSegment[], currentPartial: string | null): string {
  const parts = segments.map((segment) => segment.text);
  if (currentPartial) {
    parts.push(currentPartial);
  }

  return parts.reduce((stream, part) => appendToCaptionStream(stream, part), "");
}

function appendToCaptionStream(stream: string, part: string): string {
  const normalizedPart = part.replace(/\s+/g, " ").trim();
  if (!normalizedPart) {
    return stream;
  }

  if (!stream) {
    return normalizedPart;
  }

  return shouldInsertStreamSpace(stream, normalizedPart) ? `${stream} ${normalizedPart}` : `${stream}${normalizedPart}`;
}

function shouldInsertStreamSpace(left: string, right: string): boolean {
  if (/^[，。！？；：、,.!?;:]/.test(right)) {
    return false;
  }

  return /[A-Za-z0-9.!?]$/.test(left) && /^[A-Za-z0-9]/.test(right);
}

function getAudioInputLabel(audioInputDeviceId: string, audioInputDevices: MediaDeviceInfo[]): string {
  if (!audioInputDeviceId) {
    return "系统默认麦克风";
  }

  const matchedDevice = audioInputDevices.find((device) => device.deviceId === audioInputDeviceId);
  return matchedDevice?.label || "指定麦克风";
}

function stateLabel(state: CaptionSessionState): string {
  switch (state) {
    case "idle":
      return "未开始";
    case "connecting":
      return "连接中";
    case "running":
      return "识别中";
    case "paused":
      return "已暂停";
    case "stopping":
      return "正在保存";
    case "failed":
      return "发生错误";
  }
}

function connectionStateLabel(state: AsrRuntimeStats["connectionState"]): string {
  switch (state) {
    case "idle":
      return "未连接";
    case "connecting":
      return "连接中";
    case "connected":
      return "已连接";
    case "closing":
      return "正在关闭";
    case "closed":
      return "已关闭";
    case "failed":
      return "已失败";
  }
}

function formatAudioSeconds(sentBytes: number, sampleRate: number): string {
  const seconds = sentBytes / Math.max(1, sampleRate * 2);
  return `${seconds.toFixed(seconds >= 10 ? 0 : 1)} 秒`;
}

function formatRelativeTime(timestamp: number | null): string {
  if (!timestamp) {
    return "无";
  }

  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) {
    return `${seconds} 秒前`;
  }

  return `${Math.floor(seconds / 60)} 分钟前`;
}

function isNearBottom(element: HTMLElement | null): boolean {
  if (!element) {
    return true;
  }

  return element.scrollHeight - element.scrollTop - element.clientHeight < 32;
}

async function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T | void> {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timeoutId = setTimeout(resolve, milliseconds);
      })
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

function toErrorMessage(reason: unknown): string {
  return appErrorFromUnknown(reason).message;
}
