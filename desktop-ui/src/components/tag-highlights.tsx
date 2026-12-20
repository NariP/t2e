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
  // biome-ignore lint/correctness/useExhaustiveDependencies: 초안이 바뀔 때마다 입력칸 크기와 스크롤을 다시 맞춘다
  useLayoutEffect(() => {
    const el = input.current;
    const box = layer.current;
    if (!shown || !el || !box) return;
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
      box.scrollTop = el.scrollTop;
    };
    sync();
    el.addEventListener("scroll", sync);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(el);
    return () => {
      el.removeEventListener("scroll", sync);
      observer?.disconnect();
    };
  }, [input, shown, value]);
  if (!shown) return null;
  return (
    <div ref={layer} className="tag-highlights" aria-hidden="true">
      {tagSegments(value, ranges).map((part, index) =>
        part.kind ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: 조각은 초안에서 매번 다시 만들고 자리로만 구분된다
          <mark key={index} className="tag-mark" data-kind={part.kind}>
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
