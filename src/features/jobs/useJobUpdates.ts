import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";

export function useJobUpdates(callback: () => void, topic = "t2e:jobs") {
  const current = useRef(callback);
  useEffect(() => {
    current.current = callback;
  }, [callback]);
  useEffect(() => {
    const bridge = (window as Window & { __TAURI_INTERNALS__?: { transformCallback?: unknown } })
      .__TAURI_INTERNALS__;
    if (!isTauri() || typeof bridge?.transformCallback !== "function") return;
    let active = true;
    const stop = listen(topic, () => {
      if (active) current.current();
    }).catch(() => undefined);
    return () => {
      active = false;
      void stop.then((unsubscribe) => unsubscribe?.()).catch(() => {});
    };
  }, [topic]);
}
