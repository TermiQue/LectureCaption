import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MicrophoneSession } from "../audio/microphone-session";
import {
  DEFAULT_SETTINGS,
  formatTimestamp,
  modelDisplayName,
  type AppSettings,
  type CaptionSegment,
  type CaptionSessionState,
  type RealtimeEvent
} from "../../shared/types";
import { SettingsDialog } from "./SettingsDialog";

export function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [state, setState] = useState<CaptionSessionState>("idle");
  const [segments, setSegments] = useState<CaptionSegment[]>([]);
  const [currentPartial, setCurrentPartial] = useState<string | null>(null);
  const [recordPath, setRecordPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const sessionRef = useRef<MicrophoneSession | null>(null);
  const stateRef = useRef<CaptionSessionState>("idle");
  const segmentsRef = useRef<CaptionSegment[]>([]);
  const recordPathRef = useRef<string | null>(null);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);

  useEffect(() => {
    void window.lectureCaption.settings.load().then(setSettings).catch((reason: unknown) => {
      setError(toErrorMessage(reason));
    });
  }, []);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);

  useEffect(() => {
    recordPathRef.current = recordPath;
  }, [recordPath]);

  const recentCaptionLines = useMemo(
    () => buildCaptionLines(segments, currentPartial, settings.configuration.maxCaptionLines),
    [currentPartial, segments, settings.configuration.maxCaptionLines]
  );

  const updateCaptionWindow = useCallback(
    (lines = recentCaptionLines, nextState = state) => {
      if (nextState === "running" || nextState === "paused") {
        void window.lectureCaption.captionWindow.update({ lines, state: nextState });
      } else {
        void window.lectureCaption.captionWindow.hide();
      }
    },
    [recentCaptionLines, state]
  );

  useEffect(() => {
    updateCaptionWindow();
  }, [updateCaptionWindow]);

  const fail = useCallback((reason: unknown) => {
    const message = toErrorMessage(reason);
    setError(message);
    setState("failed");
    stateRef.current = "failed";
    setCurrentPartial(null);
    void sessionRef.current?.stop();
    sessionRef.current = null;
    void window.lectureCaption.asr.abort();
    void window.lectureCaption.captionWindow.hide();
  }, []);

  const handleRealtimeEvent = useCallback(
    (event: RealtimeEvent) => {
      if (stateRef.current === "idle" && event.kind !== "started") {
        return;
      }

      if (event.kind === "started") {
        setError(null);
        return;
      }

      if (event.kind === "partial") {
        const nextPartial = event.text;
        setCurrentPartial(nextPartial);
        const lines = buildCaptionLines(
          segmentsRef.current,
          nextPartial,
          settingsRef.current.configuration.maxCaptionLines
        );
        void window.lectureCaption.captionWindow.update({ lines, state: stateRef.current });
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

        const lines = buildCaptionLines(nextSegments, null, settingsRef.current.configuration.maxCaptionLines);
        void window.lectureCaption.captionWindow.update({ lines, state: stateRef.current });
        return;
      }

      if (event.kind === "failed") {
        fail(new Error(`${event.code}: ${event.message}`));
        return;
      }

      if (event.kind === "error") {
        fail(new Error(event.message));
      }
    },
    [fail]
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
    setError(null);
    setState("running");
    stateRef.current = "running";

    try {
      const path = await window.lectureCaption.transcript.start({
        startedAt: new Date().toISOString(),
        model: settings.selectedModel,
        audioSource: "麦克风",
        configuration: settings.configuration
      });
      setRecordPath(path);
      recordPathRef.current = path;

      await window.lectureCaption.asr.start({
        model: settings.selectedModel,
        usesMockASR: settings.usesMockASR,
        maxSentenceSilence: settings.configuration.maxSentenceSilence,
        languageHint: settings.configuration.languageHint,
        sampleRate: settings.configuration.targetSampleRate
      });

      const microphoneSession = new MicrophoneSession(settings.configuration, {
        onFrame: (frame) => {
          if (stateRef.current === "running") {
            window.lectureCaption.asr.pushAudio(frame);
          }
        },
        onError: fail
      });

      sessionRef.current = microphoneSession;
      await microphoneSession.start();
      await window.lectureCaption.captionWindow.show({ lines: [], state: "running" });
    } catch (reason) {
      fail(reason);
    }
  }, [fail, settings]);

  const pauseOrResume = useCallback(() => {
    if (stateRef.current === "running") {
      sessionRef.current?.setPaused(true);
      setState("paused");
      stateRef.current = "paused";
      updateCaptionWindow(recentCaptionLines, "paused");
      return;
    }

    if (stateRef.current === "paused") {
      sessionRef.current?.setPaused(false);
      setState("running");
      stateRef.current = "running";
      updateCaptionWindow(recentCaptionLines, "running");
    }
  }, [recentCaptionLines, updateCaptionWindow]);

  const stop = useCallback(async () => {
    if (stateRef.current === "idle") {
      return;
    }

    setState("stopping");
    stateRef.current = "stopping";

    await sessionRef.current?.stop();
    sessionRef.current = null;
    await withTimeout(window.lectureCaption.asr.finish(), 3_000);
    await window.lectureCaption.transcript.finish();
    await window.lectureCaption.captionWindow.hide();

    setCurrentPartial(null);
    setState("idle");
    stateRef.current = "idle";
  }, []);

  const handleSaveSettings = useCallback((nextSettings: AppSettings) => {
    setSettings(nextSettings);
  }, []);

  return (
    <main className="app-shell">
      <section className="toolbar">
        <div>
          <h1>LectureCaption</h1>
          <p>实时麦克风字幕 · Fun-ASR 流式识别 · Markdown 记录</p>
        </div>
        <button className="secondary-button" type="button" onClick={() => setIsSettingsOpen(true)}>
          设置
        </button>
      </section>

      <section className="controls">
        <button className="primary-button" type="button" onClick={() => void start()} disabled={state !== "idle" && state !== "failed"}>
          开始
        </button>
        <button className="secondary-button" type="button" onClick={pauseOrResume} disabled={state === "idle" || state === "stopping"}>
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
        {recordPath ? <p className="record-path">记录：{recordPath}</p> : null}
      </section>

      <section className="transcript-panel">
        {segments.length === 0 && !currentPartial ? (
          <div className="empty-state">等待识别内容</div>
        ) : (
          <div className="segment-list">
            {segments.map((segment) => (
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
    </main>
  );
}

function buildCaptionLines(
  segments: CaptionSegment[],
  currentPartial: string | null,
  maxCaptionLines: number
): string[] {
  const lines = segments.flatMap((segment) => splitCaptionText(segment.text));
  if (currentPartial) {
    lines.push(...splitCaptionText(currentPartial));
  }

  return lines.slice(-maxCaptionLines);
}

function splitCaptionText(text: string): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return [];
  }

  const lines: string[] = [];
  let currentLine = "";
  let currentWidth = 0;
  const maxWidth = 27;

  for (const char of normalized) {
    const width = visualWidth(char);
    if (currentLine && currentWidth + width > maxWidth) {
      lines.push(currentLine);
      currentLine = "";
      currentWidth = 0;
    }

    currentLine += char;
    currentWidth += width;
  }

  if (currentLine) {
    lines.push(currentLine);
  }

  return lines;
}

function visualWidth(char: string): number {
  if (/[\u{4E00}-\u{9FFF}\u{3040}-\u{30FF}\u{AC00}-\u{D7AF}]/u.test(char)) {
    return 1;
  }

  if (char === " ") {
    return 0.35;
  }

  return 0.55;
}

function stateLabel(state: CaptionSessionState): string {
  switch (state) {
    case "idle":
      return "未开始";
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
  return reason instanceof Error ? reason.message : String(reason);
}
