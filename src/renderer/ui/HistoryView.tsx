import { useCallback, useEffect, useState } from "react";
import type { HistorySession } from "../../shared/types";
import type { HotwordLibrary } from "../../shared/hotword-library";

interface HistoryViewProps {
  onClose: () => void;
}

export function HistoryView({ onClose }: HistoryViewProps) {
  const [query, setQuery] = useState("");
  const [sessions, setSessions] = useState<HistorySession[]>([]);
  const [hotwordLibrary, setHotwordLibrary] = useState<HotwordLibrary>({ groups: [], activeGroupIds: [] });
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (searchQuery: string): Promise<void> => {
    try {
      setError(null);
      setSessions(searchQuery.trim() ? await window.lectureCaption.history.search(searchQuery) : await window.lectureCaption.history.list());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  useEffect(() => {
    void load("");
  }, [load]);

  useEffect(() => {
    void window.lectureCaption.hotwords.listGroups().then(setHotwordLibrary).catch(() => undefined);
  }, []);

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
    await load(query);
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
    await load(query);
  };

  const remove = async (session: HistorySession): Promise<void> => {
    if (!window.confirm(`删除记录“${session.title}”？这会同时删除索引和 Markdown 文件。`)) {
      return;
    }

    await window.lectureCaption.history.delete(session.id, true);
    await load(query);
  };

  const suggestTerms = async (session: HistorySession): Promise<void> => {
    try {
      let library = hotwordLibrary;
      if (library.groups.length === 0) {
        library = await window.lectureCaption.hotwords.saveGroup({ name: "默认课程", words: [], auto: true });
      }
      const group = library.groups.find((item) => library.activeGroupIds.includes(item.id)) ?? library.groups[0];
      if (!group) {
        return;
      }

      const suggestion = await window.lectureCaption.hotwords.suggest(session.filePath, group.id, false);
      if (suggestion.candidates.length === 0) {
        window.alert("没有发现新的候选热词");
        return;
      }

      const accepted = window.prompt("确认加入分组的热词，每行一个", suggestion.candidates.join("\n"));
      if (accepted === null) {
        return;
      }

      const nextWords = [...group.words, ...parseAcceptedTerms(accepted)];
      const nextLibrary = await window.lectureCaption.hotwords.saveGroup({
        ...group,
        words: nextWords,
        auto: true
      });
      setHotwordLibrary(nextLibrary);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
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
                  <p>
                    {formatHistoryDate(session.createdAt)} · {sourceLabel(session.source)} · {session.audioSource || "未知来源"} ·{" "}
                    {session.languageHint || "未知语言"}
                  </p>
                  {session.tags.length > 0 ? <p className="history-tags">{session.tags.join(" / ")}</p> : null}
                  {session.audioPath ? <p className="history-tags">音频：{session.originalFileName || session.audioPath}</p> : null}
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
                  <button className="secondary-button compact-button" type="button" onClick={() => void suggestTerms(session)}>
                    提取术语
                  </button>
                  {session.audioPath ? (
                    <>
                      <button
                        className="secondary-button compact-button"
                        type="button"
                        onClick={() => void window.lectureCaption.audio.open(session.audioPath || "")}
                      >
                        播放音频
                      </button>
                      <button
                        className="secondary-button compact-button"
                        type="button"
                        onClick={() => void window.lectureCaption.audio.showInFolder(session.audioPath || "")}
                      >
                        定位音频
                      </button>
                    </>
                  ) : null}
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

function parseAcceptedTerms(value: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const line of value.split(/\r?\n/)) {
    const term = line.replace(/^[-*+\d.、\s]+/, "").replace(/\s+/g, " ").trim();
    if (!term || seen.has(term) || term.length > 40) {
      continue;
    }

    seen.add(term);
    terms.push(term);
  }

  return terms;
}

function sourceLabel(source: HistorySession["source"]): string {
  return source === "file" ? "文件" : "实时";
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
