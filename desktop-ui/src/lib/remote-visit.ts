import { useEffectEvent } from "react";
import {
  type RemoteTarget,
  buildSignature,
  conversationSearch,
  remoteTarget,
  targetAfterReturn,
  withoutConversation,
} from "./remote-session-link";
import { readStored, writeStored } from "./stored";
import { useDocumentEvent, useVisibleInterval, useWindowEvent } from "./use-event";
import { type Session, type Workspace, remoteFetch } from "./workspace";

const LAST = "t2e.remote.lastConversation";
const RETURN_WINDOW_MS = 15000;
const BUILD_CHECK_MS = 60000;
let returnedAt = 0;

export function rememberVisit(project: string, session = "") {
  const clean = withoutConversation(location.href);
  if (clean) window.history.replaceState(null, "", clean);
  if (session) writeStored(LAST, conversationSearch(project, session));
}
export const forgetVisit = () => writeStored(LAST, null);

export function lastVisit(): RemoteTarget | null {
  return remoteTarget(readStored(LAST) || "");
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

export const reloadPhone = () => location.reload();
export function recoverPhone() {
  void servesAnotherBuild().then((stale) => {
    if (stale) reloadPhone();
  });
}

export function returnTarget(workspace: Workspace, viewed: Session | undefined) {
  const isPending = Date.now() - returnedAt < RETURN_WINDOW_MS;
  returnedAt = 0;
  return isPending ? targetAfterReturn(workspace, viewed) : null;
}

export function useReturn(canMove: boolean) {
  const reloadIfStale = useEffectEvent((stale: boolean) => {
    if (stale && !document.hidden && canMove) reloadPhone();
  });
  useWindowEvent("vite:preloadError", recoverPhone);
  useDocumentEvent("visibilitychange", () => {
    if (document.hidden) return;
    if (canMove) returnedAt = Date.now();
    void servesAnotherBuild().then(reloadIfStale);
  });
  useVisibleInterval(() => void servesAnotherBuild().then(reloadIfStale), BUILD_CHECK_MS, {
    first: false,
  });
}
