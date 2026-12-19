import type { PanelId } from "@/components/workbench";
import { useEffect, useEffectEvent, useRef } from "react";
import { optionalSync } from "./error-text.ts";
import { isOpenablePanel } from "./open-panel";
import { type Preference, applyPreferences } from "./settings";
import { signals } from "./signals";
import { readSession, readStored, writeSession, writeStored } from "./stored";
import { requestTerminalFocus } from "./terminal-focus";
import type { Session } from "./workspace";
type ToolEventContext = {
  historical: boolean;
  active: boolean;
  open: (id: PanelId, org?: string) => void;
};
function applyToolEvent(detail: string, { historical, active, open }: ToolEventContext) {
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
      isOpenablePanel(event.result.panel)
    ) {
      open(event.result.panel, event.result.targetOrg);
    }
  });
}
export function useAppToolEvents(
  session: Session | undefined,
  active: boolean,
  open: (id: PanelId, org?: string) => void,
) {
  const initialized = useRef(new Set<string>());
  const activities = session?.activities;
  const apply = useEffectEvent(
    (
      list: Session["activities"] | undefined,
      isActive: boolean,
      openPanel: (id: PanelId, org?: string) => void,
    ) => {
      const firstObservation = !!session && !initialized.current.has(session.id);
      const historical =
        firstObservation && !!session && !["running", "waiting", "queued"].includes(session.status);
      if (session) initialized.current.add(session.id);
      for (const activity of list || []) {
        if (activity.detail.includes("t2e-tool"))
          applyToolEvent(activity.detail, {
            historical,
            active: isActive,
            open: openPanel,
          });
      }
    },
  );
  useEffect(() => {
    apply(activities, active, open);
  }, [activities, active, open]);
}
