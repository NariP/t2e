import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useState } from "react";
import type { LoginEvent } from "../features/onboarding/model";
import { ignoreOptional } from "./error-text";
import { useVisibleInterval } from "./use-event";

export type HostEvents = {
  "t2e:language-packs": import("./language-packs").PackChange | null;
  "t2e:jobs": null;
  "t2e:command-bar": null;
  "t2e:overlay-settings": null;
  "t2e:run-error": { thread: string; request: string; reason: string };
  "t2e:routines": unknown;
  "t2e:routine-error": string;
  "t2e:storage-check-failed": null;
  "t2e:pet-open": { id: string } | null;
  "t2e:workspace-changed": null;
  "t2e:changes-ready": null;
  "t2e:onboarding-login": LoginEvent;
  "t2e:runner-profiles-changed": null;
  "external-log-changed": unknown;
};
export type HostEventName = keyof HostEvents;

function bridged() {
  const bridge = (window as Window & { __TAURI_INTERNALS__?: { transformCallback?: unknown } })
    .__TAURI_INTERNALS__;
  return isTauri() && typeof bridge?.transformCallback === "function";
}

export function onHostEvent<K extends HostEventName>(
  name: K,
  handler: (payload: HostEvents[K]) => void,
): () => void {
  if (!bridged()) return () => {};
  let active = true;
  const stop = listen<HostEvents[K]>(name, (event) => {
    if (active) handler(event.payload);
  });
  ignoreOptional(stop);
  return () => {
    active = false;
    ignoreOptional(stop.then((unsubscribe) => unsubscribe()));
  };
}

export function useHostEvent<K extends HostEventName>(
  names: K | K[],
  handler: (payload: HostEvents[K]) => void,
  on = true,
) {
  const fire = useEffectEvent(handler);
  const key = (Array.isArray(names) ? names : [names]).join("\0");
  useEffect(() => {
    if (!on) return;
    const stops = (key.split("\0") as K[]).map((name) =>
      onHostEvent(name, (payload) => fire(payload)),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [key, on]);
}

export function onChangeEventsReady(onReady: () => void): () => void {
  if (!bridged()) return () => {};
  let active = true;
  let fired = false;
  const fireReady = () => {
    if (!active || fired) return;
    fired = true;
    onReady();
  };
  const stop = onHostEvent("t2e:changes-ready", fireReady);
  invoke<boolean>("change_events_active")
    .then((ok) => {
      if (ok) fireReady();
    })
    .catch(() => {});
  return () => {
    active = false;
    stop();
  };
}

export function useLiveInterval(
  work: () => void,
  events: HostEventName[],
  every: number,
  slow: number,
  { on = true, first = true }: { on?: boolean; first?: boolean } = {},
) {
  const run = useEffectEvent(work);
  const [heard, setHeard] = useState(false);
  useEffect(() => {
    if (!on) return;
    return onChangeEventsReady(() => setHeard(true));
  }, [on]);
  useHostEvent(
    events,
    () => {
      setHeard(true);
      run();
    },
    on,
  );
  useVisibleInterval(work, heard ? slow : every, { on, first: first && !heard });
}
