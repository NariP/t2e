import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
type Options = { on?: boolean; capture?: boolean; passive?: boolean };
function useListener(
  target: () => EventTarget,
  type: string,
  handler: (event: Event) => void,
  { on = true, capture, passive }: Options,
) {
  const fire = useEffectEvent(handler);
  useEffect(() => {
    if (!on) return;
    const node = target();
    const listener = (event: Event) => fire(event);
    const options = { capture, passive };
    node.addEventListener(type, listener, options);
    return () => node.removeEventListener(type, listener, options);
  }, [target, type, on, capture, passive]);
}
const theWindow = () => window;
const theDocument = () => document;
export function useWindowEvent<K extends keyof WindowEventMap>(
  type: K,
  handler: (event: WindowEventMap[K]) => void,
  options?: Options,
): void;
export function useWindowEvent(
  type: string,
  handler: (event: Event) => void,
  options?: Options,
): void;
export function useWindowEvent(
  type: string,
  handler: (event: never) => void,
  options: Options = {},
) {
  useListener(theWindow, type, handler as (event: Event) => void, options);
}
export function useDocumentEvent<K extends keyof DocumentEventMap>(
  type: K,
  handler: (event: DocumentEventMap[K]) => void,
  options?: Options,
): void;
export function useDocumentEvent(
  type: string,
  handler: (event: Event) => void,
  options?: Options,
): void;
export function useDocumentEvent(
  type: string,
  handler: (event: never) => void,
  options: Options = {},
) {
  useListener(theDocument, type, handler as (event: Event) => void, options);
}
export const watchVisible = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};
export function useWindowVisible() {
  return useSyncExternalStore(
    watchVisible,
    () => !document.hidden,
    () => true,
  );
}
export function useInterval(work: () => void, every: number, on = true) {
  const run = useEffectEvent(work);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => run(), every);
    return () => clearInterval(timer);
  }, [every, on]);
}
export function useVisibleInterval(
  work: () => void,
  every: number,
  { on = true, first = true }: { on?: boolean; first?: boolean } = {},
) {
  const visible = useWindowVisible();
  const run = useEffectEvent(work);
  const active = on && visible;
  useEffect(() => {
    if (!active) return;
    if (first) run();
    const timer = setInterval(() => run(), every);
    return () => clearInterval(timer);
  }, [every, active, first]);
}
