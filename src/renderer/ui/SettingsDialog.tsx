import { useState } from "react";
import type { AppSettings, ASRModel } from "../../shared/types";
import { modelDisplayName } from "../../shared/types";

interface SettingsDialogProps {
  settings: AppSettings;
  onClose: () => void;
  onSaved: (settings: AppSettings) => void;
}

const MODELS: ASRModel[] = ["FunAudioLLM/SenseVoiceSmall", "TeleAI/TeleSpeechASR"];

export function SettingsDialog({ settings, onClose, onSaved }: SettingsDialogProps) {
  const [selectedModel, setSelectedModel] = useState(settings.selectedModel);
  const [usesMockASR, setUsesMockASR] = useState(settings.usesMockASR);
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [chunkDuration, setChunkDuration] = useState(settings.configuration.chunkDuration);
  const [overlapDuration, setOverlapDuration] = useState(settings.configuration.overlapDuration);
  const [error, setError] = useState<string | null>(null);

  const save = async (): Promise<void> => {
    try {
      const nextSettings = await window.lectureCaption.settings.save({
        selectedModel,
        usesMockASR,
        clearApiKey,
        apiKey,
        configuration: {
          ...settings.configuration,
          chunkDuration,
          overlapDuration
        }
      });
      onSaved(nextSettings);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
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
          <span>SiliconFlow API Key</span>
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
          <span>切片长度：{chunkDuration.toFixed(1)} 秒</span>
          <input
            type="range"
            min="1.5"
            max="6"
            step="0.5"
            value={chunkDuration}
            onChange={(event) => setChunkDuration(Number(event.target.value))}
          />
        </label>

        <label className="field">
          <span>重叠窗口：{overlapDuration.toFixed(1)} 秒</span>
          <input
            type="range"
            min="0"
            max="1.5"
            step="0.1"
            value={overlapDuration}
            onChange={(event) => setOverlapDuration(Number(event.target.value))}
          />
        </label>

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
