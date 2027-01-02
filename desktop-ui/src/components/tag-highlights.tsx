import { type TagRange, tagSegments } from "@/lib/skill-tags";
import { type RefObject, useLayoutEffect, useRef } from "react";
import "./tag-highlights.css";

export function TagHighlights({
  input,
  value,
  ranges,
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  value: string;
  ranges: readonly TagRange[];
}) {
  const layer = useRef<HTMLDivElement>(null);
  const shown = ranges.length > 0;
  useLayoutEffect(() => {
    const el = input.current;
    const box = layer.current;
    if (!shown || !el || !box) return;
    const scroll = () => {
      box.scrollTop = el.scrollTop;
    };
    const sync = () => {
      const cs = getComputedStyle(el);
      Object.assign(box.style, {
        top: `${el.offsetTop}px`,
        left: `${el.offsetLeft}px`,
        width: `${el.offsetWidth}px`,
        height: `${el.offsetHeight}px`,
        font: cs.font,
        letterSpacing: cs.letterSpacing,
        lineHeight: cs.lineHeight,
        padding: cs.padding,
        borderWidth: cs.borderWidth,
        tabSize: cs.tabSize,
      });
      scroll();
    };
    sync();
    el.addEventListener("scroll", scroll);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(el);
    return () => {
      el.removeEventListener("scroll", scroll);
      observer?.disconnect();
    };
  }, [input, shown]);
  useLayoutEffect(() => {
    const el = input.current;
    const box = layer.current;
    if (shown && box && el && el.value === value) box.scrollTop = el.scrollTop;
  }, [input, shown, value]);
  if (!shown) return null;
  return (
    <div ref={layer} className="tag-highlights" aria-hidden="true">
      {tagSegments(value, ranges).map((part) =>
        part.kind ? (
          <mark key={part.start} className="tag-mark" data-kind={part.kind}>
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
      {"\n"}
    </div>
  );
}
