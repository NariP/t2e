import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { attempt } from "./attempt";

export function useAction<E>(empty: E) {
  const [busy, setBusy] = useState(false);
  const [error, updateError] = useState(empty);
  const running = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const setError = useCallback((value: E) => {
    if (mounted.current) updateError(() => value);
  }, []);

  async function run<T>(work: () => Promise<T>, describe: (cause: unknown) => E) {
    if (!mounted.current || running.current) return;
    running.current = true;
    setBusy(true);
    setError(empty);
    const result = await attempt(
      work,
      (cause) => {
        if (mounted.current) setError(describe(cause));
      },
      () => {
        running.current = false;
        if (mounted.current) setBusy(false);
      },
    );
    if (mounted.current) return result;
  }
  return { busy, error, run, setError };
}
