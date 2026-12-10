import { useLayoutEffect, useRef } from "react";

export function useChatViewport(active: boolean) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const viewport = window.visualViewport;
    if (!active || !element || !viewport) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (Math.abs(viewport.scale - 1) > 0.01 || viewport.height <= 0) return;
      element.style.setProperty("--chat-viewport-height", `${viewport.height}px`);
      element.style.setProperty("--chat-viewport-top", `${viewport.offsetTop}px`);
      element.dataset.keyboardOpen = String(window.innerHeight - viewport.height > 120);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      element.style.removeProperty("--chat-viewport-height");
      element.style.removeProperty("--chat-viewport-top");
      delete element.dataset.keyboardOpen;
    };
  }, [active]);
  return ref;
}
