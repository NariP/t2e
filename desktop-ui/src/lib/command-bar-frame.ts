import { attempt } from "@/lib/attempt";
import { invoke } from "@tauri-apps/api/core";
import { type PointerEvent, type RefObject, useEffect } from "react";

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
    let sent = 0;
    const fit = () => {
      const below = menu ? menu.getBoundingClientRect().bottom + MENU_MARGIN : 0;
      const height = Math.ceil(Math.max(element.offsetHeight + PANEL_MARGIN, below));
      if (height === sent) return;
      sent = height;
      void attempt(() => invoke("command_bar_fit", { height }), onError);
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

export function startOverlayDrag(
  event: PointerEvent<HTMLElement>,
  onError: (reason: unknown) => void,
) {
  if (event.button !== 0) return;
  if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return;
  event.preventDefault();
  void attempt(() => invoke("command_bar_drag"), onError);
}
