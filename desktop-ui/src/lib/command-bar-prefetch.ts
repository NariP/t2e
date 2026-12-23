import { attempt } from "@/lib/attempt";
import { prefetcher } from "@/lib/typing-pause";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";

export function usePrefetch(text: string, enabled: boolean, onError: (reason: unknown) => void) {
  const [composing, setComposing] = useState(false);
  const fail = useRef(onError);
  fail.current = onError;
  const lookup = useMemo(
    () =>
      prefetcher(
        (wanted) =>
          void attempt(
            () => invoke("command_bar_prefetch", { text: wanted }),
            (reason) => fail.current(reason),
          ),
      ),
    [],
  );
  useEffect(() => {
    if (enabled) lookup.typed(text, composing);
    else lookup.stop();
    return lookup.stop;
  }, [lookup, text, composing, enabled]);
  return {
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: () => setComposing(false),
  };
}
