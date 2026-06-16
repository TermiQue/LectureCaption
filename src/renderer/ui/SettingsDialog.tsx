import { useCallback, useEffect, useState } from "react";
import type { AppSettings, ASRModel } from "../../shared/types";
import { modelDisplayName } from "../../shared/types";
import { appErrorFromUnknown, normalizeMicrophoneError } from "../../shared/errors";
import type { HotwordGroup, HotwordLibrary } from "../../shared/hotword-library";

interface SettingsDialogProps {
  settings: AppSettings;
  onClose: () => void;
  onSaved: (settings: AppSettings) => void;
}

const MODELS: ASRModel[] = ["fun-asr-realtime-2026-02-28"];

export function SettingsDialog({ settings, onClose, onSaved }: SettingsDialogProps) {
  const [selectedModel, setSelectedModel] = useState(settings.selectedModel);
  const [usesMockASR, setUsesMockASR] = useState(settings.usesMockASR);
  const [audioInputDeviceId, setAudioInputDeviceId] = useState(settings.audioInputDeviceId);
  const [audioSourceKind, setAudioSourceKind] = useState(settings.audioSourceKind);
  const [audioInputDevices, setAudioInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [maxSentenceSilence, setMaxSentenceSilence] = useState(settings.configuration.maxSentenceSilence);
  const [languageHint, setLanguageHint] = useState(settings.configuration.languageHint);
  const [captionFontSize, setCaptionFontSize] = useState(settings.captionWindow.fontSize);
  const [captionOpacity, setCaptionOpacity] = useState(settings.captionWindow.opacity);
  const [hotwords, setHotwords] = useState(settings.hotwords);
  const [allowRemoteTextProcessing, setAllowRemoteTextProcessing] = useState(settings.allowRemoteTextProcessing);
  const [preserveLiveAudio, setPreserveLiveAudio] = useState(settings.preserveLiveAudio);
  const [hotwordLibrary, setHotwordLibrary] = useState<HotwordLibrary>({ groups: [], activeGroupIds: [] });
  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [groupName, setGroupName] = useState("");
  const [groupWords, setGroupWords] = useState("");
  const [error, setError] = useState<string | null>(null);

  const loadAudioInputDevices = useCallback(async (): Promise<void> => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioInputDevices(devices.filter((device) => device.kind === "audioinput"));
    } catch (reason) {
      setError(normalizeMicrophoneError(reason).message);
    }
  }, []);

  useEffect(() => {
    void loadAudioInputDevices();
  }, [loadAudioInputDevices]);

  useEffect(() => {
    void loadHotwordLibrary();
  }, []);

  useEffect(() => {
    const selected = hotwordLibrary.groups.find((group) => group.id === selectedGroupId);
    setGroupName(selected?.name ?? "");
    setGroupWords(selected?.words.join("\n") ?? "");
  }, [hotwordLibrary.groups, selectedGroupId]);

  const requestMicrophoneAccess = async (): Promise<void> => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      await loadAudioInputDevices();
    } catch (reason) {
      setError(normalizeMicrophoneError(reason).message);
    }
  };

  const save = async (): Promise<void> => {
    try {
      if (selectedGroupId && groupName.trim()) {
        await saveCurrentGroup();
      }
      await window.lectureCaption.hotwords.setActive(hotwordLibrary.activeGroupIds);
      const nextSettings = await window.lectureCaption.settings.save({
        selectedModel,
        usesMockASR,
        audioInputDeviceId,
        audioSourceKind,
        clearApiKey,
        apiKey,
        configuration: {
          ...settings.configuration,
          maxSentenceSilence,
          languageHint
        },
        captionWindow: {
          ...settings.captionWindow,
          fontSize: captionFontSize,
          opacity: captionOpacity
        },
        hotwords,
        allowRemoteTextProcessing,
        preserveLiveAudio
      });
      onSaved(nextSettings);
      onClose();
    } catch (reason) {
      setError(appErrorFromUnknown(reason).message);
    }
  };

  const loadHotwordLibrary = async (): Promise<void> => {
    try {
      const library = await window.lectureCaption.hotwords.listGroups();
      setHotwordLibrary(library);
      setSelectedGroupId((current) => current || library.groups[0]?.id || "");
    } catch (reason) {
      setError(appErrorFromUnknown(reason).message);
    }
  };

  const createGroup = async (): Promise<void> => {
    try {
      const library = await window.lectureCaption.hotwords.saveGroup({
        name: "新热词分组",
        words: [],
        auto: false
      });
      setHotwordLibrary(library);
      setSelectedGroupId(library.groups.at(-1)?.id ?? "");
    } catch (reason) {
      setError(appErrorFromUnknown(reason).message);
    }
  };

  const saveCurrentGroup = async (): Promise<void> => {
    if (!groupName.trim()) {
      return;
    }

    try {
      const library = await window.lectureCaption.hotwords.saveGroup({
        id: selectedGroupId || undefined,
        name: groupName,
        words: groupWords.split(/\r?\n/),
        auto: selectedGroup(hotwordLibrary, selectedGroupId)?.auto ?? false
      });
      setHotwordLibrary(library);
      setSelectedGroupId((current) => current || library.groups.at(-1)?.id || "");
    } catch (reason) {
      setError(appErrorFromUnknown(reason).message);
      throw reason;
    }
  };

  const deleteCurrentGroup = async (): Promise<void> => {
    if (!selectedGroupId) {
      return;
    }

    try {
      const library = await window.lectureCaption.hotwords.deleteGroup(selectedGroupId);
      setHotwordLibrary(library);
      setSelectedGroupId(library.groups[0]?.id || "");
    } catch (reason) {
      setError(appErrorFromUnknown(reason).message);
    }
  };

  const toggleActiveGroup = (group: HotwordGroup): void => {
    setHotwordLibrary((current) => {
      const active = new Set(current.activeGroupIds);
      if (active.has(group.id)) {
        active.delete(group.id);
      } else {
        active.add(group.id);
      }

      return {
        ...current,
        activeGroupIds: [...active]
      };
    });
  };

  const openLogs = async (): Promise<void> => {
    try {
      await window.lectureCaption.logs.openFolder();
    } catch (reason) {
      setError(appErrorFromUnknown(reason).message);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <div className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="modal-header">
          <h2 id="settings-title">设置</h2>
          <button className="ghost-button" type="button" onClick={onClose} aria-label="关闭设置">
            关闭
          </button>
        </div>

        <label className="field">
          <span>识别模型</span>
          <select value={selectedModel} onChange={(event) => setSelectedModel(event.target.value as ASRModel)}>
            {MODELS.map((model) => (
              <option key={model} value={model}>
                {modelDisplayName(model)}
              </option>
            ))}
          </select>
        </label>

        <label className="toggle-field">
          <input type="checkbox" checked={usesMockASR} onChange={(event) => setUsesMockASR(event.target.checked)} />
          <span>使用 Mock ASR 调试</span>
        </label>

        <label className="field">
          <span>麦克风音频来源</span>
          <select value={audioInputDeviceId} onChange={(event) => setAudioInputDeviceId(event.target.value)}>
            <option value="">系统默认麦克风</option>
            {audioInputDeviceId && !audioInputDevices.some((device) => device.deviceId === audioInputDeviceId) ? (
              <option value={audioInputDeviceId}>已保存来源（暂不可见）</option>
            ) : null}
            {audioInputDevices.map((device, index) => (
              <option key={device.deviceId} value={device.deviceId}>
                {audioInputDeviceLabel(device, index)}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>来源类型</span>
          <select value={audioSourceKind} onChange={(event) => setAudioSourceKind(event.target.value === "system" ? "system" : "microphone")}>
            <option value="microphone">麦克风</option>
            <option value="system">{systemAudioSourceLabel()}</option>
          </select>
        </label>

        <p className="field-help">{systemAudioHelpText()}</p>

        <div className="inline-actions">
          <button className="secondary-button" type="button" onClick={() => void loadAudioInputDevices()}>
            刷新来源
          </button>
          <button className="secondary-button" type="button" onClick={() => void requestMicrophoneAccess()}>
            授权并显示名称
          </button>
        </div>

        <label className="field">
          <span>阿里云 DashScope API Key</span>
          <input
            type="password"
            value={apiKey}
            placeholder={settings.hasApiKey ? "已保存密钥；输入新密钥可覆盖" : "输入 API Key"}
            onChange={(event) => setApiKey(event.target.value)}
          />
        </label>

        <label className="toggle-field">
          <input type="checkbox" checked={clearApiKey} onChange={(event) => setClearApiKey(event.target.checked)} />
          <span>清除已保存密钥</span>
        </label>

        <label className="field">
          <span>语言提示</span>
          <select value={languageHint} onChange={(event) => setLanguageHint(event.target.value)}>
            <option value="zh">中文</option>
            <option value="en">英文</option>
            <option value="ja">日文</option>
          </select>
        </label>

        <label className="field">
          <span>句末静音阈值：{maxSentenceSilence} ms</span>
          <input
            type="range"
            min="300"
            max="2000"
            step="100"
            value={maxSentenceSilence}
            onChange={(event) => setMaxSentenceSilence(Number(event.target.value))}
          />
        </label>

        <label className="field">
          <span>字幕字号：{captionFontSize}px</span>
          <input
            type="range"
            min="16"
            max="56"
            step="1"
            value={captionFontSize}
            onChange={(event) => setCaptionFontSize(Number(event.target.value))}
          />
        </label>

        <label className="field">
          <span>字幕透明度：{Math.round(captionOpacity * 100)}%</span>
          <input
            type="range"
            min="35"
            max="96"
            step="1"
            value={Math.round(captionOpacity * 100)}
            onChange={(event) => setCaptionOpacity(Number(event.target.value) / 100)}
          />
        </label>

        <label className="field">
          <span>全局热词表（每行一个）</span>
          <textarea value={hotwords} rows={6} onChange={(event) => setHotwords(event.target.value)} />
        </label>

        <section className="settings-section">
          <div className="settings-section-header">
            <strong>分组热词库</strong>
            <button className="secondary-button compact-button" type="button" onClick={() => void createGroup()}>
              新建分组
            </button>
          </div>
          {hotwordLibrary.groups.length === 0 ? (
            <p className="field-help">暂无热词分组。分组启用后会在实时识别和文件转写记录中合并统计。</p>
          ) : (
            <div className="hotword-group-list">
              {hotwordLibrary.groups.map((group) => (
                <button
                  key={group.id}
                  className={`hotword-group-item${group.id === selectedGroupId ? " selected" : ""}`}
                  type="button"
                  onClick={() => setSelectedGroupId(group.id)}
                >
                  <input
                    type="checkbox"
                    checked={hotwordLibrary.activeGroupIds.includes(group.id)}
                    onChange={() => toggleActiveGroup(group)}
                    onClick={(event) => event.stopPropagation()}
                  />
                  <span>{group.name}</span>
                  <small>{group.words.length}</small>
                </button>
              ))}
            </div>
          )}
          {selectedGroupId ? (
            <>
              <label className="field">
                <span>分组名称</span>
                <input value={groupName} onChange={(event) => setGroupName(event.target.value)} />
              </label>
              <label className="field">
                <span>分组热词（每行一个）</span>
                <textarea value={groupWords} rows={5} onChange={(event) => setGroupWords(event.target.value)} />
              </label>
              <div className="inline-actions">
                <button
                  className="secondary-button compact-button"
                  type="button"
                  onClick={() => void saveCurrentGroup().catch(() => undefined)}
                >
                  保存分组
                </button>
                <button className="secondary-button compact-button danger-button" type="button" onClick={() => void deleteCurrentGroup()}>
                  删除分组
                </button>
              </div>
            </>
          ) : null}
        </section>

        <label className="toggle-field">
          <input
            type="checkbox"
            checked={allowRemoteTextProcessing}
            onChange={(event) => setAllowRemoteTextProcessing(event.target.checked)}
          />
          <span>允许整理/摘要时将记录正文发送到 DashScope 文本模型</span>
        </label>

        <p className="field-help">
          关闭时仅使用本地规则整理和摘要；开启后会用已保存的 DashScope API Key 调用文本模型。
        </p>

        <label className="toggle-field">
          <input type="checkbox" checked={preserveLiveAudio} onChange={(event) => setPreserveLiveAudio(event.target.checked)} />
          <span>实时会话结束时保留原始 WAV 录音</span>
        </label>

        <p className="field-help">默认关闭以节省磁盘空间；16kHz 单声道约 115MB/小时。</p>

        <div className="inline-actions">
          <button className="secondary-button" type="button" onClick={() => setHotwords("")}>
            清空热词
          </button>
          <button className="secondary-button" type="button" onClick={() => void openLogs()}>
            打开日志目录
          </button>
        </div>

        {error ? <p className="error-text">{error}</p> : null}

        <div className="modal-actions">
          <button className="secondary-button" type="button" onClick={onClose}>
            关闭
          </button>
          <button className="primary-button" type="button" onClick={() => void save()}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

function selectedGroup(library: HotwordLibrary, id: string): HotwordGroup | undefined {
  return library.groups.find((group) => group.id === id);
}

function audioInputDeviceLabel(device: MediaDeviceInfo, index: number): string {
  const label = device.label || `麦克风 ${index + 1}`;
  const tags: string[] = [];
  if (device.deviceId === "default" || /^default\b/i.test(label)) {
    tags.push("默认");
  }
  if (/blackhole|stereo mix|立体声混音|vb-audio|cable output|voicemeeter/i.test(label)) {
    tags.push("系统声音");
  }

  return tags.length > 0 ? `${label}（${tags.join(" / ")}）` : label;
}

function systemAudioSourceLabel(): string {
  return isWindowsPlatform() ? "系统声音 / 立体声混音 / VB-Cable" : "系统声音 / BlackHole";
}

function systemAudioHelpText(): string {
  if (isWindowsPlatform()) {
    return "识别电脑内部声音时，请在 Windows 声音设置中启用“立体声混音”，或安装 VB-Cable / VoiceMeeter 后选择对应输入设备。";
  }

  return "识别电脑内部声音时，请先安装 BlackHole，并在 macOS 音频设置或会议软件中把声音路由到 BlackHole，再在这里选择对应输入设备。";
}

function isWindowsPlatform(): boolean {
  return /Windows/i.test(navigator.userAgent);
}
