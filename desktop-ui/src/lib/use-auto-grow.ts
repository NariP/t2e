import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";
import { useWindowEvent } from "./use-event";
const MAX_LINES = 8;
const MAX_VIEWPORT = 0.4;
let mirror: HTMLTextAreaElement | null = null;
let owner: Layout["style"] | null = null;
type Layout = ReturnType<typeof layout>;
function layout(el: HTMLTextAreaElement) {
  const cs = getComputedStyle(el);
  const num = (v: string) => Number.parseFloat(v) || 0;
  const fontSize = num(cs.fontSize);
  const line = num(cs.lineHeight) || fontSize * 1.5;
  const pad = num(cs.paddingTop) + num(cs.paddingBottom);
  const border = num(cs.borderTopWidth) + num(cs.borderBottomWidth);
  const borderBox = cs.boxSizing === "border-box";
  const extra = borderBox ? pad + border : 0;
  const min = Math.ceil(line + extra);
  const cap = Math.max(
    min,
    Math.floor(Math.min(line * MAX_LINES + extra, window.innerHeight * MAX_VIEWPORT)),
  );
  const width = el.getBoundingClientRect().width;
  const padX = num(cs.paddingLeft) + num(cs.paddingRight);
  const borderX = num(cs.borderLeftWidth) + num(cs.borderRightWidth);
  const contentWidth = borderBox ? width - padX - borderX : width;
  return {
    el,
    width,
    contentWidth,
    fontSize,
    min,
    cap,
    offset: borderBox ? border : -pad,
    style: {
      width: `${borderBox ? width : contentWidth}px`,
      font: cs.font,
      letterSpacing: cs.letterSpacing,
      lineHeight: cs.lineHeight,
      padding: cs.padding,
      border: cs.border,
      boxSizing: cs.boxSizing,
      whiteSpace: cs.whiteSpace,
      wordBreak: cs.wordBreak,
      overflowWrap: cs.overflowWrap,
      tabSize: cs.tabSize,
    },
  };
}
function measure(metrics: Layout, text: string) {
  if (!mirror) {
    mirror = document.createElement("textarea");
    mirror.setAttribute("aria-hidden", "true");
    mirror.tabIndex = -1;
    mirror.readOnly = true;
    Object.assign(mirror.style, {
      position: "fixed",
      top: "0",
      left: "-9999px",
      visibility: "hidden",
      pointerEvents: "none",
      height: "0",
      minHeight: "0",
      maxHeight: "none",
      overflow: "hidden",
      resize: "none",
      contain: "strict",
    });
    document.body.appendChild(mirror);
  }
  if (owner !== metrics.style) {
    Object.assign(mirror.style, metrics.style);
    owner = metrics.style;
  }
  mirror.value = text;
  return mirror.scrollHeight + metrics.offset;
}
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string | undefined) {
  const cached = useRef<Layout | null>(null);
  const applied = useRef({ text: "", width: 0, height: -1 });
  const fit = useCallback(
    (expected?: string | Event) => {
      const el = ref.current;
      if (!el) return;
      const text = typeof expected === "string" ? expected : el.value;
      const last = applied.current;
      let metrics = cached.current;
      if (metrics?.el !== el) {
        if (!el.isConnected) return;
        metrics = layout(el);
        cached.current = metrics;
        last.height = -1;
        el.style.minHeight = `${metrics.min}px`;
        el.style.maxHeight = `${metrics.cap}px`;
        el.style.resize = "none";
      }
      const { width, contentWidth, fontSize, min, cap } = metrics;
      if (last.text === text && last.width === width && last.height >= 0) return;
      const single =
        (last.height === min || last.height < 0) &&
        !text.includes("\n") &&
        contentWidth > 0 &&
        fontSize > 0 &&
        text.length * fontSize * 1.2 < contentWidth;
      const wanted = !text || single ? min : measure(metrics, text);
      const next = Math.min(Math.max(wanted, min), cap);
      if (next !== last.height) {
        const scroll = el.scrollTop;
        el.style.height = `${next}px`;
        el.scrollTop = scroll;
      }
      const overflow = wanted > cap ? "auto" : "hidden";
      if (el.style.overflowY !== overflow) el.style.overflowY = overflow;
      applied.current = { text, width, height: next };
    },
    [ref],
  );
  const invalidate = useCallback(() => {
    cached.current = null;
    fit();
  }, [fit]);
  const binding = useRef<{ field: HTMLTextAreaElement; dispose: () => void } | null>(null);
  useLayoutEffect(() => {
    const field = ref.current;
    if (field !== binding.current?.field) {
      binding.current?.dispose();
      binding.current = null;
      cached.current = null;
      if (!field) return;
      const observer =
        typeof ResizeObserver === "undefined"
          ? null
          : new ResizeObserver((entries) => {
              const width = entries[0]?.contentRect.width;
              if (
                cached.current &&
                width !== undefined &&
                Math.abs(width - cached.current.contentWidth) < 0.5
              )
                return;
              invalidate();
            });
      observer?.observe(field);
      field.addEventListener("input", fit);
      field.addEventListener("compositionend", fit);
      binding.current = {
        field,
        dispose: () => {
          observer?.disconnect();
          field.removeEventListener("input", fit);
          field.removeEventListener("compositionend", fit);
        },
      };
    }
    if (field && (!cached.current || (value !== undefined && applied.current.text !== value)))
      fit(value);
  });
  useLayoutEffect(
    () => () => {
      binding.current?.dispose();
      binding.current = null;
    },
    [],
  );
  useWindowEvent("resize", invalidate);
  return fit;
}
