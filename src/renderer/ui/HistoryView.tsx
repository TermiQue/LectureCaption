import { useCallback, useEffect, useState } from "react";
import type { HistorySession } from "../../shared/types";

interface HistoryViewProps {
  onClose: () => void;
}

export function HistoryView({ onClose }: HistoryViewProps) {
  const [query, setQuery] = useState("");
  const [sessions, setSessions] = useState<HistorySession[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (searchQuery = query): Promise<void> => {
    try {
      setError(null);
      setSessions(searchQuery.trim() ? await window.lectureCaption.history.search(searchQuery) : await window.lectureCaption.history.list());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [query]);

  useEffect(() => {
    void load("");
  }, [load]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load(query);
    }, 180);
    return () => {
      clearTimeout(timer);
    };
  }, [load, query]);

  const rename = async (session: HistorySession): Promise<void> => {
    const title = window.prompt("输入新的记录标题", session.title);
    if (title === null) {
      return;
    }

    await window.lectureCaption.history.rename(session.id, title);
    await load();
  };

  const editTags = async (session: HistorySession): Promise<void> => {
    const value = window.prompt("输入标签，用逗号分隔", session.tags.join(", "));
    if (value === null) {
      return;
    }

    await window.lectureCaption.history.tag(
      session.id,
      value.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean)
    );
    await load();
  };

  const remove = async (session: HistorySession): Promise<void> => {
    if (!window.confirm(`删除记录“${session.title}”？这会同时删除索引和 Markdown 文件。`)) {
      return;
    }

    await window.lectureCaption.history.delete(session.id, true);
    await load();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <div className="history-modal" role="dialog" aria-modal="true" aria-labelledby="history-title">
        <div className="modal-header">
          <h2 id="history-title">历史记录</h2>
          <button className="ghost-button" type="button" onClick={onClose} aria-label="关闭历史记录">
            关闭
          </button>
        </div>

        <label className="field">
          <span>搜索</span>
          <input value={query} placeholder="标题、标签、摘要或音频来源" onChange={(event) => setQuery(event.target.value)} />
        </label>

        {error ? <p className="error-text">{error}</p> : null}

        <div className="history-list">
          {sessions.length === 0 ? (
            <div className="empty-state">暂无历史记录</div>
          ) : (
            sessions.map((session) => (
              <article className="history-item" key={session.id}>
                <div className="history-item-main">
                  <h3>{session.title}</h3>
                  <p>{formatHistoryDate(session.createdAt)} · {session.audioSource || "未知来源"} · {session.languageHint || "未知语言"}</p>
                  {session.tags.length > 0 ? <p className="history-tags">{session.tags.join(" / ")}</p> : null}
                </div>
                <div className="record-actions">
                  <button className="secondary-button compact-button" type="button" onClick={() => void window.lectureCaption.history.open(session.filePath)}>
                    打开
                  </button>
                  <button className="secondary-button compact-button" type="button" onClick={() => void window.lectureCaption.history.showInFolder(session.filePath)}>
                    定位
                  </button>
                  <button className="secondary-button compact-button" type="button" onClick={() => void rename(session)}>
                    重命名
                  </button>
                  <button className="secondary-button compact-button" type="button" onClick={() => void editTags(session)}>
                    标签
                  </button>
                  <button className="secondary-button compact-button danger-button" type="button" onClick={() => void remove(session)}>
                    删除
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function formatHistoryDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value || "未知时间";
  }

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(
    2,
    "0"
  )} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
