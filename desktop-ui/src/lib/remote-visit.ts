import { useEffectEvent } from "react";
import {
  type RemoteTarget,
  buildSignature,
  conversationSearch,
  remoteTarget,
  todayTarget,
  wasAway,
  withoutConversation,
} from "./remote-session-link";
import { readStored, writeStored } from "./stored";
import { useDocumentEvent, useWindowEvent } from "./use-event";
import { type Workspace, remoteFetch } from "./workspace";

const LAST = "t2e.remote.lastConversation";
const LEFT_AT = "t2e.remote.leftAt";
const RETURN_WINDOW_MS = 15000;
let reloading = false;
let returnedAt = 0;

export function rememberVisit(project: string, session = "") {
  const clean = withoutConversation(location.href);
  if (clean) window.history.replaceState(null, "", clean);
  if (session) writeStored(LAST, conversationSearch(project, session));
}
export const forgetVisit = () => writeStored(LAST, null);

const leftRecently = () => !wasAway(Number(readStored(LEFT_AT)) || null, Date.now());
export function lastVisit(): [RemoteTarget | null, boolean] {
  return [remoteTarget(readStored(LAST) || ""), leftRecently()];
}
function leave() {
  if (!reloading) writeStored(LEFT_AT, String(Date.now()));
}

function loadedBuild() {
  return [...document.querySelectorAll('script[type="module"][src]')]
    .map((script) => script.getAttribute("src"))
    .join("\n");
}
async function servesAnotherBuild() {
  try {
    const response = await remoteFetch("/remote", { cache: "no-store" }, 5000);
    const served = response.ok ? buildSignature(await response.text()) : null;
    const loaded = loadedBuild();
    return !!served && !!loaded && served !== loaded;
  } catch {
    return false;
  }
}

export function returnTarget(workspace: Workspace) {
  const isPending = Date.now() - returnedAt < RETURN_WINDOW_MS;
  returnedAt = 0;
  return isPending ? todayTarget(workspace) : null;
}

export function useReturn(canMove: boolean) {
  const reloadIfStale = useEffectEvent((stale: boolean) => {
    if (!stale || document.hidden || !canMove) return;
    reloading = true;
    location.reload();
  });
  useWindowEvent("pagehide", leave);
  useDocumentEvent("visibilitychange", () => {
    if (document.hidden) return leave();
    if (canMove && !leftRecently()) returnedAt = Date.now();
    void servesAnotherBuild().then(reloadIfStale);
  });
}
