import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MicrophoneSession } from "../audio/microphone-session";
import { segmentFromResult } from "../../shared/text";
import {
  DEFAULT_SETTINGS,
  formatTimestamp,
  modelDisplayName,
  type AppSettings,
  type CaptionSegment,
  type CaptionSessionState
} from "../../shared/types";
import { SettingsDialog } from "./SettingsDialog";

export function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [state, setState] = useState<CaptionSessionState>("idle");
  const [segments, setSegments] = useState<CaptionSegment[]>([]);
  const [recordPath, setRecordPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const sessionRef = useRef<MicrophoneSession | null>(null);
  const stateRef = useRef<CaptionSessionState>("idle");
  const segmentsRef = useRef<CaptionSegment[]>([]);
  const recordPathRef = useRef<string | null>(null);
  const runIdRef = useRef(0);

  useEffect(() => {
    void window.lectureCaption.settings.load().then(setSettings).catch((reason: unknown) => {
      setError(toErrorMessage(reason));
    });
  }, []);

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
    () => segments.slice(-settings.configuration.maxCaptionLines).map((segment) => segment.cleanedText),
    [segments, settings.configuration.maxCaptionLines]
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
    void sessionRef.current?.stop();
    sessionRef.current = null;
    void window.lectureCaption.captionWindow.hide();
  }, []);

  const start = useCallback(async () => {
    if (stateRef.current === "running") {
      return;
    }

    if (!settings.usesMockASR && !settings.hasApiKey) {
      fail(new Error("请先在设置中保存 SiliconFlow API Key"));
      return;
    }

    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    setSegments([]);
    segmentsRef.current = [];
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

      const microphoneSession = new MicrophoneSession(settings.configuration, {
        onChunk: async (chunk, wavBytes) => {
          if (runIdRef.current !== runId || stateRef.current !== "running") {
            return;
          }

          const result = await window.lectureCaption.asr.transcribe({
            audioBytes: wavBytes,
            metadata: chunk.metadata,
            model: settings.selectedModel,
            usesMockASR: settings.usesMockASR
          });

          if (runIdRef.current !== runId || stateRef.current !== "running") {
            return;
          }

          const segment = segmentFromResult(result, segmentsRef.current.at(-1));
          if (!segment) {
            return;
          }

          const nextSegments = [...segmentsRef.current, segment];
          segmentsRef.current = nextSegments;
          setSegments(nextSegments);

          if (recordPathRef.current) {
            await window.lectureCaption.transcript.append(recordPathRef.current, segment);
          }

          const lines = nextSegments
            .slice(-settings.configuration.maxCaptionLines)
            .map((captionSegment) => captionSegment.cleanedText);
          void window.lectureCaption.captionWindow.update({ lines, state: "running" });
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

    runIdRef.current += 1;
    setState("stopping");
    stateRef.current = "stopping";

    await sessionRef.current?.stop();
    sessionRef.current = null;
    await window.lectureCaption.transcript.finish();
    await window.lectureCaption.captionWindow.hide();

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
          <p>实时麦克风字幕 · 云端 ASR · Markdown 记录</p>
        </div>
        <button className="secondary-button" type="button" onClick={() => setIsSettingsOpen(true)}>
          设置
        </button>
      </section>

      <section className="controls">
        <button className="primary-button" type="button" onClick={() => void start()} disabled={state === "running"}>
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
        {segments.length === 0 ? (
          <div className="empty-state">等待识别内容</div>
        ) : (
          <div className="segment-list">
            {segments.map((segment) => (
              <article className="segment" key={segment.id}>
                <time>{formatTimestamp(segment.startTime)}</time>
                <p>{segment.cleanedText}</p>
              </article>
            ))}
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

function toErrorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
