import { attempt } from "@/lib/attempt";
import { invoke } from "@tauri-apps/api/core";
import { type MouseEvent, type PointerEvent, type RefObject, useEffect, useRef } from "react";

const INTERACTIVE = "button,a,input,textarea,select,[role=combobox],[role=menuitem],[role=option]";
const PANEL_MARGIN = 28;
const MENU_MARGIN = 20;

export function useOverlayFit(
  frame: RefObject<HTMLElement | null>,
  onError: (reason: unknown) => void,
  menu: HTMLElement | null = null,
) {
  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let sent = "";
    const box = (target: HTMLElement) => {
      const { x, y, width, height } = target.getBoundingClientRect();
      return [x, y, width, height].map(Math.round);
    };
    const fit = () => {
      const below = menu ? menu.getBoundingClientRect().bottom + MENU_MARGIN : 0;
      const height = Math.ceil(Math.max(element.offsetHeight + PANEL_MARGIN, below));
      const size = { height, card: box(element), menu: menu ? box(menu) : null };
      const key = JSON.stringify(size);
      if (key === sent) return;
      sent = key;
      void attempt(() => invoke("command_bar_fit", size), onError);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    if (menu) observer.observe(menu);
    const placed = menu ? requestAnimationFrame(() => requestAnimationFrame(fit)) : 0;
    return () => {
      cancelAnimationFrame(placed);
      observer.disconnect();
    };
  }, [frame, onError, menu]);
}

const DRAG_START = 3;

export function useFaceHandle(onError: (reason: unknown) => void) {
  const press = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      press.current =
        event.button === 0 ? { x: event.clientX, y: event.clientY, dragged: false } : null;
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const start = press.current;
      if (!start || start.dragged || event.buttons !== 1) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_START) return;
      start.dragged = true;
      void attempt(() => invoke("command_bar_drag"), onError);
    },
    onClick(event: MouseEvent<HTMLElement>) {
      if (press.current?.dragged) event.preventDefault();
      press.current = null;
    },
  };
}

export function startOverlayDrag(
  event: PointerEvent<HTMLElement>,
  onError: (reason: unknown) => void,
) {
  if (event.button !== 0) return;
  if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return;
  event.preventDefault();
  void attempt(() => invoke("command_bar_drag"), onError);
}
