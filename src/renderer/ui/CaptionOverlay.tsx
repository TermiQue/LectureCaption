import { useEffect, useState } from "react";
import type { CaptionWindowPayload } from "../../shared/types";

export function CaptionOverlay() {
  const [payload, setPayload] = useState<CaptionWindowPayload>({ lines: [], state: "idle" });

  useEffect(() => window.lectureCaption.captionWindow.onUpdate(setPayload), []);

  return (
    <main className="caption-overlay">
      {payload.lines.length === 0 ? (
        <p className="caption-placeholder">{payload.state === "paused" ? "已暂停" : "Listening..."}</p>
      ) : (
        payload.lines.map((line, index) => (
          <p className="caption-line" key={`${index}-${line}`}>
            {line}
          </p>
        ))
      )}
    </main>
  );
}
