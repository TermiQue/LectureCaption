import { useEffect, useState } from "react";
import type { AppSettings, FilePickResult, FileTranscribeProgress, FileTranscribeResult } from "../../shared/types";
import { appErrorFromUnknown } from "../../shared/errors";

interface FileImportViewProps {
  settings: AppSettings;
  onClose: () => void;
  onImported: (result: FileTranscribeResult) => void;
}

export function FileImportView({ settings, onClose, onImported }: FileImportViewProps) {
  const [pickedFile, setPickedFile] = useState<FilePickResult | null>(null);
  const [fileUrl, setFileUrl] = useState("");
  const [languageHint, setLanguageHint] = useState(settings.configuration.languageHint);
  const [progress, setProgress] = useState<FileTranscribeProgress | null>(null);
  const [isWorking, setIsWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => window.lectureCaption.file.onProgress(setProgress), []);

  const pickFile = async (): Promise<void> => {
    try {
      setError(null);
      setPickedFile(await window.lectureCaption.file.pick());
    } catch (reason) {
      setError(appErrorFromUnknown(reason).message);
    }
  };

  const transcribe = async (): Promise<void> => {
    if (!settings.hasApiKey) {
      setError("请先在设置中保存阿里云 DashScope API Key");
      return;
    }
    if (!pickedFile && !fileUrl.trim()) {
      setError("请选择本地文件，或粘贴可访问的文件 URL");
      return;
    }

    setIsWorking(true);
    setError(null);
    try {
      const result = await window.lectureCaption.file.transcribe({
        sourceFilePath: pickedFile?.filePath,
        fileUrl: fileUrl.trim() || undefined,
        languageHint
      });
      onImported(result);
      onClose();
    } catch (reason) {
      setError(appErrorFromUnknown(reason).message);
    } finally {
      setIsWorking(false);
    }
  };

  const cancelTranscribe = async (): Promise<void> => {
    try {
      await window.lectureCaption.file.cancelTranscribe();
      setProgress((current) => ({
        taskId: current?.taskId ?? null,
        state: "failed",
        message: "正在取消文件转写"
      }));
    } catch (reason) {
      setError(appErrorFromUnknown(reason).message);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <div className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="file-import-title">
        <div className="modal-header">
          <h2 id="file-import-title">文件转写</h2>
          <button className="ghost-button" type="button" onClick={onClose} aria-label="关闭文件转写">
            关闭
          </button>
        </div>

        <div className="inline-actions">
          <button className="secondary-button" type="button" onClick={() => void pickFile()} disabled={isWorking}>
            选择本地音频 / 视频
          </button>
          {pickedFile ? <span className="inline-note">{pickedFile.name} · {formatBytes(pickedFile.size)}</span> : null}
        </div>

        <p className="field-help">
          本地文件会先复制到 LectureCaption 音频归档目录，再上传到百炼 48 小时临时存储后提交转写。
        </p>

        <label className="field">
          <span>或粘贴公网文件 URL</span>
          <input value={fileUrl} placeholder="https://... 或 oss://..." onChange={(event) => setFileUrl(event.target.value)} />
        </label>

        <label className="field">
          <span>语言提示</span>
          <select value={languageHint} onChange={(event) => setLanguageHint(event.target.value)}>
            <option value="zh">中文</option>
            <option value="en">英文</option>
            <option value="ja">日文</option>
          </select>
        </label>

        {progress ? (
          <div className="progress-panel">
            <strong>{progressStateLabel(progress.state)}</strong>
            <span>{progress.message || progress.taskId || "处理中"}</span>
          </div>
        ) : null}

        {error ? <p className="error-text">{error}</p> : null}

        <div className="modal-actions">
          {isWorking ? (
            <button className="secondary-button" type="button" onClick={() => void cancelTranscribe()}>
              取消转写
            </button>
          ) : null}
          <button className="secondary-button" type="button" onClick={onClose} disabled={isWorking}>
            关闭
          </button>
          <button className="primary-button" type="button" onClick={() => void transcribe()} disabled={isWorking}>
            开始文件转写
          </button>
        </div>
      </div>
    </div>
  );
}

function progressStateLabel(state: FileTranscribeProgress["state"]): string {
  switch (state) {
    case "archiving":
      return "归档中";
    case "uploading":
      return "上传中";
    case "submitted":
      return "已提交";
    case "running":
      return "识别中";
    case "writing":
      return "写入中";
    case "succeeded":
      return "已完成";
    case "failed":
      return "失败";
  }
}

function formatBytes(bytes: number): string {
  if (bytes > 1024 * 1024 * 1024) {
    return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  }
  if (bytes > 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
