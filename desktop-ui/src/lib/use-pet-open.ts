import { openCaptureSource } from "./capture-records";
import { useHostEvent } from "./host-events";
import { nativeWorkspace } from "./workspace";
export function usePetOpen() {
  useHostEvent(
    "t2e:pet-open",
    (payload) => {
      if (payload?.id) openCaptureSource({ sessionId: payload.id, messageId: "" });
    },
    nativeWorkspace,
  );
}
