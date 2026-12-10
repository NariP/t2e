import { type PointerEvent, useLayoutEffect, useRef, useState } from "react";
export function useDragReorder(ids: string[], onCommit: (next: string[]) => void) {
  const els = useRef(new Map<string, HTMLElement>());
  const prev = useRef(new Map<string, number>());
  const [drag, setDrag] = useState<{
    id: string;
    from: number;
    dy: number;
    h: number;
    active: boolean;
    touch?: boolean;
  } | null>(null);
  const moved = useRef(false);
  const start = useRef(0);
  const armed = useRef(false);
  const hold = useRef<number | undefined>(undefined);
  const touchBlock = useRef(new Map<HTMLElement, (e: TouchEvent) => void>());
  const disarm = () => {
    window.clearTimeout(hold.current);
    hold.current = undefined;
    armed.current = false;
  };
  const over = drag?.active
    ? Math.max(0, Math.min(ids.length - 1, drag.from + Math.round(drag.dy / drag.h)))
    : -1;
  const committed = useRef(false);
  useLayoutEffect(() => {
    if (drag?.active || !committed.current) return;
    committed.current = false;
    for (const [id, el] of els.current) {
      const top = el.getBoundingClientRect().top;
      const old = prev.current.get(id);
      if (old !== undefined && Math.abs(old - top) > 1) {
        el.style.transition = "none";
        el.style.transform = `translateY(${old - top}px)`;
        requestAnimationFrame(() => {
          el.style.transition = "transform 220ms cubic-bezier(.2,.8,.2,1)";
          el.style.transform = "";
        });
      }
    }
  });
  const bind = (id: string) => ({
    ref: (el: HTMLElement | null) => {
      const old = els.current.get(id);
      if (old && old !== el) {
        const f = touchBlock.current.get(old);
        if (f) old.removeEventListener("touchmove", f);
        touchBlock.current.delete(old);
      }
      if (!el) {
        els.current.delete(id);
        return;
      }
      els.current.set(id, el);
      if (!touchBlock.current.has(el)) {
        const f = (e: TouchEvent) => {
          if (armed.current) e.preventDefault();
        };
        el.addEventListener("touchmove", f, { passive: false });
        touchBlock.current.set(el, f);
      }
    },
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      disarm();
      moved.current = false;
      start.current = e.clientY;
      const el = els.current.get(id);
      const touch = e.pointerType !== "mouse";
      if (touch)
        hold.current = window.setTimeout(() => {
          armed.current = true;
          navigator.vibrate?.(10);
        }, 350);
      setDrag({
        id,
        from: ids.indexOf(id),
        dy: 0,
        h: (el?.getBoundingClientRect().height || 40) + 2,
        active: false,
        touch,
      });
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      if (!drag || drag.id !== id) return;
      const dy = e.clientY - start.current;
      if (drag.touch && !armed.current) {
        if (Math.abs(dy) > 8) {
          disarm();
          setDrag(null);
        }
        return;
      }
      if (!drag.active && Math.abs(dy) < 4) return;
      if (!drag.active) {
        e.currentTarget.setPointerCapture(e.pointerId);
        moved.current = true;
      }
      setDrag({ ...drag, dy, active: true });
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      if (!drag || drag.id !== id) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId))
        e.currentTarget.releasePointerCapture(e.pointerId);
      if (drag.active && over !== drag.from) {
        const next = ids.filter((x) => x !== id);
        next.splice(over, 0, id);
        prev.current = new Map(
          [...els.current].map(([k, el]) => [k, el.getBoundingClientRect().top]),
        );
        committed.current = true;
        onCommit(next);
      }
      disarm();
      setDrag(null);
    },
    onPointerCancel: () => {
      disarm();
      setDrag(null);
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (moved.current) {
        e.preventDefault();
        e.stopPropagation();
        moved.current = false;
      }
    },
    style: ((): React.CSSProperties => {
      if (!drag || !drag.active) return {};
      if (drag.id === id)
        return {
          transform: `translateY(${drag.dy}px) scale(1.02)`,
          transition: "none",
          zIndex: 2,
          position: "relative",
          boxShadow: "0 6px 18px var(--shadow-drag)",
          borderRadius: 10,
          background: "var(--background)",
          cursor: "grabbing",
        };
      const i = ids.indexOf(id);
      let shift = 0;
      if (drag.from < over && i > drag.from && i <= over) shift = -drag.h;
      if (drag.from > over && i < drag.from && i >= over) shift = drag.h;
      return {
        transform: `translateY(${shift}px)`,
        transition: "transform 180ms cubic-bezier(.2,.8,.2,1)",
      };
    })(),
    "data-dragging": drag?.active && drag.id === id ? "" : undefined,
  });
  return { bind, dragging: !!drag?.active };
}
