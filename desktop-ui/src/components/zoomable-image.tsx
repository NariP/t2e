import { useText } from "@/features/organizations/language";
import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import "./zoomable-image.css";
type Point = { x: number; y: number };
export type ZoomHandle = { zoomAt: (value: number) => void };
export function ZoomableImage({
  src,
  alt,
  zoom,
  onZoom,
  onError,
  ref,
}: {
  src: string;
  alt: string;
  zoom: number;
  onZoom: (zoom: number) => void;
  onError: () => void;
  ref?: Ref<ZoomHandle>;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const t = useText();
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const pending = useRef<Point | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const fit = Math.min(box.width / (natural.width || 1), box.height / (natural.height || 1), 1);
  const width = natural.width * fit;
  const height = natural.height * fit;
  const latest = useRef({ zoom, width, height, onZoom });
  useLayoutEffect(() => {
    latest.current = { zoom, width, height, onZoom };
  });
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const resize = () => setBox({ width: el.clientWidth, height: el.clientHeight });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (el && pending.current) {
      el.scrollLeft = pending.current.x;
      el.scrollTop = pending.current.y;
      pending.current = null;
    }
  });
  function zoomAt(value: number, client?: Point) {
    const el = viewport.current;
    if (!el) return;
    const s = latest.current;
    const next = Math.max(1, Math.min(8, value));
    if (next === s.zoom) return;
    const rect = el.getBoundingClientRect();
    const point = client
      ? { x: client.x - rect.left, y: client.y - rect.top }
      : { x: el.clientWidth / 2, y: el.clientHeight / 2 };
    const offset = (length: number, view: number, scale: number) =>
      Math.max(0, (view - length * scale) / 2);
    const scroll = pending.current || { x: el.scrollLeft, y: el.scrollTop };
    pending.current = {
      x:
        ((scroll.x + point.x - offset(s.width, el.clientWidth, s.zoom)) * next) / s.zoom +
        offset(s.width, el.clientWidth, next) -
        point.x,
      y:
        ((scroll.y + point.y - offset(s.height, el.clientHeight, s.zoom)) * next) / s.zoom +
        offset(s.height, el.clientHeight, next) -
        point.y,
    };
    latest.current = { ...s, zoom: next };
    s.onZoom(next);
  }
  const zoomAtRef = useRef(zoomAt);
  useLayoutEffect(() => {
    zoomAtRef.current = zoomAt;
  });
  useImperativeHandle(ref, () => ({ zoomAt: (value) => zoomAtRef.current(value) }), []);
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    let gestureStart = 1;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomAtRef.current(latest.current.zoom * Math.exp(-e.deltaY * 0.01), {
        x: e.clientX,
        y: e.clientY,
      });
    };
    const gesture = (event: Event) => {
      event.preventDefault();
      const e = event as Event & { scale: number; clientX: number; clientY: number };
      if (e.type === "gesturestart") gestureStart = latest.current.zoom;
      else if (e.type === "gesturechange")
        zoomAtRef.current(gestureStart * e.scale, { x: e.clientX, y: e.clientY });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    for (const name of ["gesturestart", "gesturechange", "gestureend"])
      el.addEventListener(name, gesture, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      for (const name of ["gesturestart", "gesturechange", "gestureend"])
        el.removeEventListener(name, gesture);
    };
  }, []);
  function finish(id: number) {
    pointers.current.delete(id);
  }
  return (
    <div className="image-zoom-viewer">
      <div
        ref={viewport}
        className="image-zoom-viewport"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 확대한 이미지를 키보드로 옮기려면 포커스를 받아야 한다
        tabIndex={0}
        aria-label={t("Zoom and move the image", "이미지 확대 및 이동")}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }}
        onPointerMove={(e) => {
          const old = pointers.current.get(e.pointerId);
          if (!old) return;
          const before = [...pointers.current.values()];
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const after = [...pointers.current.values()];
          if (after.length === 2) {
            const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
            const [b0, b1] = before;
            const [a0, a1] = after;
            if (b0 && b1 && a0 && a1 && distance(b0, b1) > 0)
              zoomAt((latest.current.zoom * distance(a0, a1)) / distance(b0, b1), {
                x: (a0.x + a1.x) / 2,
                y: (a0.y + a1.y) / 2,
              });
          } else if (after.length === 1) {
            e.currentTarget.scrollLeft -= e.clientX - old.x;
            e.currentTarget.scrollTop -= e.clientY - old.y;
          }
        }}
        onPointerUp={(e) => finish(e.pointerId)}
        onPointerCancel={(e) => finish(e.pointerId)}
        onLostPointerCapture={(e) => finish(e.pointerId)}
        onDoubleClick={(e) => zoomAt(zoom > 1 ? 1 : 2, { x: e.clientX, y: e.clientY })}
      >
        <div
          className="image-zoom-canvas"
          style={{
            width: Math.max(box.width, width * zoom),
            height: Math.max(box.height, height * zoom),
          }}
        >
          <img
            draggable={false}
            src={src}
            alt={alt}
            onLoad={(e) =>
              setNatural({
                width: e.currentTarget.naturalWidth,
                height: e.currentTarget.naturalHeight,
              })
            }
            onError={onError}
            style={{
              width: width * zoom,
              height: height * zoom,
              left: Math.max(0, (box.width - width * zoom) / 2),
              top: Math.max(0, (box.height - height * zoom) / 2),
            }}
          />
        </div>
      </div>
    </div>
  );
}
