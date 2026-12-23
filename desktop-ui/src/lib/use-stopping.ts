import { useEffect, useSyncExternalStore } from "react";
import { requestStop, stopping, unansweredRequest } from "./stopping.ts";

export function useStopping(id: string | undefined, active: boolean) {
  const marked = useSyncExternalStore(stopping.subscribe, () => !!id && stopping.has(id));
  useEffect(() => {
    if (id && marked && !active) stopping.clear(id);
  }, [id, marked, active]);
  return marked && active;
}

type Stoppable = Parameters<typeof unansweredRequest>[0] & { id: string };
export function useStopControls(
  session: Stoppable | undefined,
  active: boolean,
  call: (command: "stop_work", args: { sessionId: string }) => Promise<unknown>,
  sending: string | undefined,
) {
  const id = session?.id;
  return {
    stopping: useStopping(id, active),
    lastSent: unansweredRequest(session, sending),
    stop: async () => {
      if (id) await requestStop(id, () => call("stop_work", { sessionId: id }));
    },
  };
}
