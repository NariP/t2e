import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { openCaptureSource } from "./capture-records";
import { nativeWorkspace } from "./workspace";
export function usePetOpen() {
  useEffect(() => {
    if (!nativeWorkspace) return;
    const off = listen<{ id: string }>("t2e:pet-open", (event) => {
      if (event.payload?.id) openCaptureSource({ sessionId: event.payload.id, messageId: "" });
    });
    return () => {
      void off.then((stop) => stop());
    };
  }, []);
}
