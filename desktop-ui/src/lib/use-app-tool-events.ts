import type { PanelId } from "@/components/workbench";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { type MediaItem, mediaReference } from "./creative-media";
import { optionalSync } from "./error-text.ts";
import { type Preference, applyPreferences } from "./settings";
import { signals } from "./signals";
import { readSession, readStored, writeSession, writeStored } from "./stored";
import { requestTerminalFocus } from "./terminal-focus";
import type { Session } from "./workspace";
const panels = new Set([
  "deployments",
  "terminal",
  "chrome",
  "gmail",
  "google-calendar",
  "vault-add",
  "browser",
  "usage",
  "agents",
  "media",
  "polish",
  "skills",
  "review",
  "weather",
  "youtube",
  "changes",
  "memory",
  "artifacts",
  "settings",
  "todo",
  "journal",
  "create",
]);
type ToolEventContext = {
  session: Session | undefined;
  historical: boolean;
  firstObservation: boolean;
  active: boolean;
  open: (id: PanelId, org?: string) => void;
  showMedia?: (item: MediaItem) => void;
};
function applyToolEvent(
  detail: string,
  { session, historical, firstObservation, active, open, showMedia }: ToolEventContext,
) {
  optionalSync(() => {
    const event = JSON.parse(detail);
    if (event.event !== "t2e-tool" || !event.result || typeof event.id !== "string") return;
    const key = `t2e.tool-event.${event.id}`;
    const ui = event.result.ui || event.result.value || {};
    const autofill = !!ui.browser?.autofill;
    if (autofill ? readStored(key) : readSession(key)) return;
    if (autofill) writeStored(key, "1");
    else writeSession(key, "1");
    if (autofill && historical) return;
    if (event.result.panel === "deployments") signals.deploymentsChange.send();
    if (event.result.changed) signals.recordsChange.send(event.result.changed);
    const prefs = ui.preferences as Preference[] | undefined;
    if (prefs) applyPreferences(prefs.map((p) => ({ ...p, label: p.key })));
    if (active && ui.browser) signals.openBrowser.send(ui.browser);
    const term = ui.terminal || ui;
    if (active && event.result.panel === "terminal" && term.projectId && term.id)
      requestTerminalFocus(term.projectId, term.id);
    if (
      active &&
      !["journal_save", "todo_update", "routine_save"].includes(event.action) &&
      (event.result.panel !== "agents" || (event.action === "open_panel" && !firstObservation)) &&
      panels.has(event.result.panel)
    ) {
      const media =
        event.result.panel === "media" && session && ui.media
          ? mediaReference(
              ui.media.path || ui.media.url || "",
              session.projectId,
              ui.media.name || "",
              ui.media.kind,
            )
          : null;
      if (media && showMedia) showMedia(media);
      else open(event.result.panel, event.result.targetOrg);
    }
  });
}
export function useAppToolEvents(
  session: Session | undefined,
  active: boolean,
  open: (id: PanelId, org?: string) => void,
  openMedia?: (item: MediaItem) => void,
) {
  const initialized = useRef(new Set<string>());
  const mediaRef = useRef(openMedia);
  useLayoutEffect(() => {
    mediaRef.current = openMedia;
  });
  const activities = session?.activities;
  const apply = useEffectEvent((list: Session["activities"] | undefined) => {
    const firstObservation = !!session && !initialized.current.has(session.id);
    const historical =
      firstObservation && !!session && !["running", "waiting", "queued"].includes(session.status);
    if (session) initialized.current.add(session.id);
    for (const activity of list || []) {
      if (activity.detail.includes("t2e-tool"))
        applyToolEvent(activity.detail, {
          session,
          historical,
          firstObservation,
          active,
          open,
          showMedia: mediaRef.current,
        });
    }
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    apply(activities);
  }, [activities, active, open]);
}
