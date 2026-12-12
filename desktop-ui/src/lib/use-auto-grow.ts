import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useWindowEvent } from "./use-event";
const MAX_LINES = 8;
const MAX_VIEWPORT = 0.4;
let mirror: HTMLTextAreaElement | null = null;
function measure(el: HTMLTextAreaElement, cs: CSSStyleDeclaration) {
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
  const m = mirror.style;
  m.width = `${el.getBoundingClientRect().width}px`;
  m.font = cs.font;
  m.letterSpacing = cs.letterSpacing;
  m.lineHeight = cs.lineHeight;
  m.padding = cs.padding;
  m.border = cs.border;
  m.boxSizing = cs.boxSizing;
  m.whiteSpace = cs.whiteSpace;
  m.wordBreak = cs.wordBreak;
  m.overflowWrap = cs.overflowWrap;
  m.tabSize = cs.tabSize;
  mirror.value = el.value;
  return mirror.scrollHeight;
}
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string | undefined) {
  const applied = useRef({ text: "", width: 0, height: -1 });
  const fit = useCallback(
    (expected?: string | Event) => {
      const el = ref.current;
      if (!el || !el.isConnected) return;
      const text = typeof expected === "string" ? expected : el.value;
      const width = el.clientWidth;
      const last = applied.current;
      if (last.text === text && last.width === width && last.height >= 0) return;
      const cs = getComputedStyle(el);
      const num = (v: string) => Number.parseFloat(v) || 0;
      const line = num(cs.lineHeight) || num(cs.fontSize) * 1.5;
      const pad = num(cs.paddingTop) + num(cs.paddingBottom);
      const border = num(cs.borderTopWidth) + num(cs.borderBottomWidth);
      const borderBox = cs.boxSizing === "border-box";
      const extra = borderBox ? pad + border : 0;
      const min = Math.ceil(line + extra);
      const cap = Math.max(
        min,
        Math.floor(Math.min(line * MAX_LINES + extra, window.innerHeight * MAX_VIEWPORT)),
      );
      const wanted = measure(el, cs) + (borderBox ? border : -pad);
      const next = Math.min(Math.max(wanted, min), cap);
      if (next !== last.height) {
        const scroll = el.scrollTop;
        el.style.minHeight = `${min}px`;
        el.style.maxHeight = `${cap}px`;
        el.style.resize = "none";
        el.style.height = `${next}px`;
        el.scrollTop = scroll;
      }
      const overflow = wanted > cap ? "auto" : "hidden";
      if (el.style.overflowY !== overflow) el.style.overflowY = overflow;
      applied.current = { text, width, height: next };
    },
    [ref],
  );
  useLayoutEffect(() => {
    fit(value);
  }, [fit, value]);
  useEffect(() => {
    const el = ref.current;
    el?.addEventListener("input", fit);
    el?.addEventListener("compositionend", fit);
    return () => {
      el?.removeEventListener("input", fit);
      el?.removeEventListener("compositionend", fit);
    };
  }, [fit, ref]);
  useWindowEvent("resize", () => {
    applied.current.height = -1;
    fit();
  });
  return fit;
}
