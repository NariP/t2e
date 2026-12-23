import { attempt } from "@/lib/attempt";
import { invoke } from "@tauri-apps/api/core";
import { type PointerEvent, type RefObject, useEffect } from "react";

const INTERACTIVE = "button,a,input,textarea,select,[role=combobox],[role=menuitem],[role=option]";
const PANEL_MARGIN = 28;

export function useOverlayFit(
  frame: RefObject<HTMLElement | null>,
  onError: (reason: unknown) => void,
) {
  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let sent = 0;
    const observer = new ResizeObserver(() => {
      const height = Math.ceil(element.offsetHeight) + PANEL_MARGIN;
      if (height === sent) return;
      sent = height;
      void attempt(() => invoke("command_bar_fit", { height }), onError);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [frame, onError]);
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
