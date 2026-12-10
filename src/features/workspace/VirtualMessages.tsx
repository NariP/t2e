import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Message } from "./message-feed";

const estimated = 120;
function locate(offsets: number[], y: number) {
  let left = 0;
  let right = offsets.length - 1;
  while (left < right) {
    const middle = Math.ceil((left + right) / 2);
    if (offsets[middle] <= y) left = middle;
    else right = middle - 1;
  }
  return left;
}
export function VirtualMessages({
  messages,
  focus,
  label,
  children,
}: {
  messages: Message[];
  focus: number | null;
  label: string;
  children: (row: Message) => ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [sizes, measure] = useState(() => new Map<number, number>());
  const [top, scroll] = useState(0);
  const [height, resize] = useState(600);
  const stick = useRef(true);
  const previous = useRef<number | undefined>(undefined);
  const offsets = useMemo(() => {
    const starts = [0];
    for (const m of messages) starts.push((starts.at(-1) ?? 0) + (sizes.get(m.id) ?? estimated));
    return starts;
  }, [messages, sizes]);
  const total = offsets.at(-1) ?? 0;
  const constrained = messages.length > 24;
  const y = Math.min(top, Math.max(0, total - height));
  const start = constrained ? Math.max(0, locate(offsets, y) - 4) : 0;
  const end = constrained
    ? Math.min(messages.length, locate(offsets, y + height) + 5)
    : messages.length;
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    const at = focus === null ? -1 : messages.findIndex((m) => m.id === focus);
    const previousFirst = previous.current;
    const prepended =
      previous.current !== undefined &&
      previous.current !== messages[0]?.id &&
      messages.some((m) => m.id === previous.current);
    previous.current = messages[0]?.id;
    if (at >= 0) {
      node.scrollTop = offsets[at];
      stick.current = false;
    } else if (prepended) {
      const index = messages.findIndex((m) => m.id === previousFirst);
      if (index >= 0) node.scrollTop = Math.max(0, offsets[index] - (node.clientHeight || height));
      stick.current = false;
    } else if (stick.current) node.scrollTop = Math.max(0, total - (node.clientHeight || height));
    scroll(node.scrollTop);
  }, [messages, focus, total, offsets, height]);
  const visible = useMemo(() => messages.slice(start, end), [messages, start, end]);
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const ob = new ResizeObserver((entries) => {
      const readings = new Map<number, number>();
      for (const { target } of entries) {
        if (target === node) {
          if (node.clientHeight > 0) resize(node.clientHeight);
          continue;
        }
        const measured = target.getBoundingClientRect().height;
        const id = Number((target as HTMLElement).dataset.row);
        if (measured > 0) readings.set(id, measured);
      }
      if (readings.size)
        measure((prior) => {
          if ([...readings].every(([id, h]) => prior.get(id) === h)) return prior;
          return new Map([...prior, ...readings]);
        });
    });
    ob.observe(node);
    for (const row of visible) {
      const element = node.querySelector(`[data-row="${row.id}"]`);
      if (element) ob.observe(element);
    }
    return () => ob.disconnect();
  }, [visible]);
  return (
    <div
      aria-label={label}
      ref={frame}
      className="workspace-message-list"
      onScroll={(e) => {
        const n = e.currentTarget;
        stick.current = n.scrollTop + (n.clientHeight || height) >= total - 12;
        scroll(n.scrollTop);
      }}
    >
      <div aria-hidden="true" style={{ height: offsets[start] }} />
      {visible.map((m) => (
        <div style={{ display: "flow-root" }} data-row={m.id} key={m.id}>
          {children(m)}
        </div>
      ))}
      <div aria-hidden="true" style={{ height: total - offsets[end] }} />
    </div>
  );
}
