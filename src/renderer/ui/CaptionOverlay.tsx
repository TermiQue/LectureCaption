import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { CaptionWindowPayload } from "../../shared/types";

interface CaptionLayout {
  font: string;
  lineWidth: number;
  maxLines: number;
}

const DEFAULT_LAYOUT: CaptionLayout = {
  font: "650 28px Inter, sans-serif",
  lineWidth: 764,
  maxLines: 2
};

export function CaptionOverlay() {
  const [payload, setPayload] = useState<CaptionWindowPayload>({ text: "", state: "idle" });
  const [layout, setLayout] = useState<CaptionLayout>(DEFAULT_LAYOUT);
  const overlayRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ pointerId: number; screenX: number; screenY: number } | null>(null);
  const pendingDragDeltaRef = useRef<{ x: number; y: number } | null>(null);
  const dragAnimationFrameRef = useRef<number | null>(null);

  useEffect(() => window.lectureCaption.captionWindow.onUpdate(setPayload), []);

  useEffect(() => {
    const element = overlayRef.current;
    if (!element) {
      return;
    }

    const updateLayout = (): void => {
      setLayout((previous) => {
        const next = measureCaptionLayout(element);
        return isSameLayout(previous, next) ? previous : next;
      });
    };

    updateLayout();
    const observer = new ResizeObserver(updateLayout);
    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [payload.settings?.fontSize]);

  useEffect(
    () => () => {
      if (dragAnimationFrameRef.current !== null) {
        cancelAnimationFrame(dragAnimationFrameRef.current);
      }
    },
    []
  );

  const visibleLines = useMemo(
    () => wrapCaptionStream(payload.text, layout),
    [layout, payload.text]
  );
  const overlayStyle = useMemo(
    () =>
      ({
        "--caption-font-size": `${payload.settings?.fontSize ?? 28}px`,
        "--caption-line-height": `${Math.round((payload.settings?.fontSize ?? 28) * 1.22)}px`,
        "--caption-opacity": payload.settings?.opacity ?? 0.78
      }) as CSSProperties,
    [payload.settings?.fontSize, payload.settings?.opacity]
  );

  const handlePointerDown = (event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0) {
      return;
    }

    window.lectureCaption.captionWindow.markInteraction();
    dragRef.current = {
      pointerId: event.pointerId,
      screenX: event.screenX,
      screenY: event.screenY
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: PointerEvent<HTMLElement>): void => {
    const dragState = dragRef.current;
    if (!dragState || dragState.pointerId !== event.pointerId) {
      return;
    }

    const delta = {
      x: event.screenX - dragState.screenX,
      y: event.screenY - dragState.screenY
    };

    if (delta.x !== 0 || delta.y !== 0) {
      scheduleCaptionDrag(delta, pendingDragDeltaRef, dragAnimationFrameRef);
      dragRef.current = {
        pointerId: event.pointerId,
        screenX: event.screenX,
        screenY: event.screenY
      };
    }
  };

  const endInteraction = (event: PointerEvent<HTMLElement>): void => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      window.lectureCaption.captionWindow.markInteraction();
    }
  };

  return (
    <main
      className="caption-overlay"
      ref={overlayRef}
      style={overlayStyle}
      onPointerCancel={endInteraction}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endInteraction}
    >
      {visibleLines.length === 0 ? (
        <p className="caption-placeholder">{placeholderForState(payload.state)}</p>
      ) : (
        visibleLines.map((line, index) => (
          <p className="caption-line" key={`${index}-${line}`}>
            {line}
          </p>
        ))
      )}
    </main>
  );
}

function scheduleCaptionDrag(
  delta: { x: number; y: number },
  pendingDeltaRef: { current: { x: number; y: number } | null },
  animationFrameRef: { current: number | null }
): void {
  const current = pendingDeltaRef.current;
  pendingDeltaRef.current = current ? { x: current.x + delta.x, y: current.y + delta.y } : delta;
  if (animationFrameRef.current !== null) {
    return;
  }

  animationFrameRef.current = requestAnimationFrame(() => {
    animationFrameRef.current = null;
    const pending = pendingDeltaRef.current;
    pendingDeltaRef.current = null;
    if (pending) {
      window.lectureCaption.captionWindow.dragBy(pending);
    }
  });
}

function placeholderForState(state: CaptionWindowPayload["state"]): string {
  switch (state) {
    case "connecting":
      return "连接中...";
    case "paused":
      return "已暂停";
    case "running":
      return "聆听中...";
    case "stopping":
      return "正在保存...";
    case "failed":
      return "发生错误";
    case "idle":
      return "未开始";
  }
}

function measureCaptionLayout(element: HTMLElement): CaptionLayout {
  const style = window.getComputedStyle(element);
  const paddingX = parsePixels(style.paddingLeft) + parsePixels(style.paddingRight);
  const paddingY = parsePixels(style.paddingTop) + parsePixels(style.paddingBottom);
  const gap = parsePixels(style.rowGap || style.gap);
  const textMetrics = measureCaptionTextStyle(element);
  const lineWidth = Math.max(1, element.clientWidth - paddingX);
  const contentHeight = Math.max(1, element.clientHeight - paddingY);
  const maxLines = Math.max(1, Math.floor((contentHeight + gap) / (textMetrics.lineHeight + gap)));

  return {
    font: textMetrics.font,
    lineWidth,
    maxLines
  };
}

function measureCaptionTextStyle(element: HTMLElement): { font: string; lineHeight: number } {
  const probe = document.createElement("p");
  probe.className = "caption-line";
  probe.textContent = "测";
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  element.appendChild(probe);

  try {
    const style = window.getComputedStyle(probe);
    const fontSize = parsePixels(style.fontSize) || 28;
    const lineHeight = parsePixels(style.lineHeight) || fontSize * 1.2;
    const fontWeight = style.fontWeight || "650";
    return {
      font: `${fontWeight} ${fontSize}px ${style.fontFamily}`,
      lineHeight
    };
  } finally {
    probe.remove();
  }
}

function wrapCaptionStream(text: string, layout: CaptionLayout): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return [];
  }

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) {
    return [normalized].slice(-layout.maxLines);
  }

  context.font = layout.font;
  const source = normalized.slice(-4_000);
  const wrappedLines: string[] = [];
  let currentLine = "";

  for (const char of source) {
    const candidate = currentLine + char;
    if (currentLine && context.measureText(candidate).width > layout.lineWidth) {
      wrappedLines.push(currentLine.trimStart());
      currentLine = char.trimStart();
    } else {
      currentLine = candidate;
    }
  }

  if (currentLine) {
    wrappedLines.push(currentLine.trimStart());
  }

  return wrappedLines.slice(-layout.maxLines);
}

function parsePixels(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isSameLayout(left: CaptionLayout, right: CaptionLayout): boolean {
  return left.font === right.font && left.lineWidth === right.lineWidth && left.maxLines === right.maxLines;
}
