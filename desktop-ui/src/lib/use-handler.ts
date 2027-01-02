import { useCallback, useLayoutEffect, useRef } from "react";
export function useHandler<T extends unknown[]>(callback: (...args: T) => void) {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  }, [callback]);
  return useCallback((...args: T) => latest.current(...args), []);
}
