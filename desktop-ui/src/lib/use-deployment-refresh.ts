import { attempt } from "@/lib/attempt";
import { useEffect, useLayoutEffect, useRef } from "react";

export function useDeploymentRefresh(
  enabled: boolean,
  load: () => Promise<void>,
  intervalMs = 10000,
) {
  const latest = useRef(load);
  useLayoutEffect(() => {
    latest.current = load;
  });
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => void refresh(), intervalMs);
    };
    const refresh = async () => {
      if (stopped || inFlight) return;
      if (document.visibilityState === "hidden") {
        schedule();
        return;
      }
      inFlight = true;
      await attempt(
        async () => {
          await latest.current();
        },
        undefined,
        () => {
          inFlight = false;
          if (!stopped) schedule();
        },
      );
    };
    const resume = () => {
      if (document.visibilityState === "visible" && !inFlight) {
        clearTimeout(timer);
        void refresh();
      }
    };
    schedule();
    document.addEventListener("visibilitychange", resume);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [enabled, intervalMs]);
}
