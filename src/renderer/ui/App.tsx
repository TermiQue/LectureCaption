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
  const [inputLevel, setInputLevel] = useState(0);
  const [audioInputDevices, setAudioInputDevices] = useState<MediaDeviceInfo[]>([]);
  const sessionRef = useRef<MicrophoneSession | null>(null);
  const stateRef = useRef<CaptionSessionState>("idle");
  const segmentsRef = useRef<CaptionSegment[]>([]);
  const recordPathRef = useRef<string | null>(null);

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

  const updateCaptionWindow = useCallback(
    (text = captionStreamText, nextState = state) => {
      if (nextState === "running" || nextState === "paused") {
        void window.lectureCaption.captionWindow.update({ text, state: nextState });
      } else {
        void window.lectureCaption.captionWindow.hide();
      }
    },
    [captionStreamText, state]
  );

  useEffect(() => {
    updateCaptionWindow();
  }, [updateCaptionWindow]);

  const fail = useCallback((reason: unknown) => {
    const message = toErrorMessage(reason);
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
    setInputLevel(0);
    setError(null);
    setState("running");
    stateRef.current = "running";

    try {
      const path = await window.lectureCaption.transcript.start({
        startedAt: new Date().toISOString(),
        model: settings.selectedModel,
        audioSource: audioInputLabel,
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

      const microphoneSession = new MicrophoneSession(settings.configuration, settings.audioInputDeviceId, {
        onFrame: (frame) => {
          if (stateRef.current === "running") {
            window.lectureCaption.asr.pushAudio(frame);
          }
        },
        onLevel: setInputLevel,
        onError: fail
      });

      sessionRef.current = microphoneSession;
      await microphoneSession.start();
      void loadAudioInputDevices();
      await window.lectureCaption.captionWindow.show({ text: "", state: "running" });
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

    await sessionRef.current?.stop();
    sessionRef.current = null;
    await withTimeout(window.lectureCaption.asr.finish(), 3_000);
    await window.lectureCaption.transcript.finish();
    await window.lectureCaption.captionWindow.hide();

    setCurrentPartial(null);
    setInputLevel(0);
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
