import { useEffect, useEffectEvent, useRef } from "react";

export function useHeldSubmit(busy: boolean, value: string | (() => string)) {
  const read = () => (typeof value === "string" ? value : value());
  const held = useRef<{ form: HTMLFormElement; value: string } | null>(null);
  const release = useEffectEvent(() => {
    const next = held.current;
    held.current = null;
    if (next?.value === read()) next.form.requestSubmit();
  });
  useEffect(() => {
    if (!busy) release();
  }, [busy]);
  return (form: HTMLFormElement) => {
    if (busy) held.current = { form, value: read() };
  };
}
