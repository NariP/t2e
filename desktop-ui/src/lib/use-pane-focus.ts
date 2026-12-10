import { useRef } from "react";
import { useWindowEvent } from "./use-event";

export function usePaneFocus() {
  const pointerDown = useRef(false);
  const release = () => {
    pointerDown.current = false;
  };
  useWindowEvent("pointerup", release, { capture: true });
  useWindowEvent("pointercancel", release, { capture: true });
  useWindowEvent("blur", release);
  return (activate: () => void) => ({
    onPointerDownCapture: () => {
      pointerDown.current = true;
    },
    onFocusCapture: () => {
      if (!pointerDown.current) activate();
    },
    onClickCapture: () => activate(),
    onKeyDownCapture: () => {
      pointerDown.current = false;
    },
  });
}
