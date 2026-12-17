import type { Destination } from "@/lib/navigation-history";
import * as layout from "@/lib/project-layout";
import { readStored, writeStored } from "@/lib/stored";
import { useEffectEvent, useLayoutEffect, useRef } from "react";
import type { WorkSeed } from "./project-workspace";

export type ProjectRoute = {
  org: string;
  seed: WorkSeed | null;
  record: (entry: Destination) => void;
};

export function focusRequest(desk: layout.Desk, request?: WorkSeed) {
  if (request?.sessionId) return layout.focusSession(desk, request.sessionId);
  if (!request?.historyPane) return;
  const tab = desk.tabs.find((t) =>
    t.panes.some((p) => p.id === request.historyPane && !p.sessionId),
  );
  if (tab) return layout.selectPane(layout.select(desk, tab.id), tab.id, request.historyPane);
}

export function useProjectRoute(
  { org, seed, record }: ProjectRoute,
  focused: layout.Pane,
  add: (request: WorkSeed) => void,
) {
  const key = `t2e.project-desk.v2:${org}:last-seed`;
  const consumed = useRef(Number(readStored(key)) || 0);
  const open = useEffectEvent(add);
  const { id, projectId, sessionId, provider } = focused;
  useLayoutEffect(() => {
    if (seed && seed.nonce !== consumed.current) {
      consumed.current = seed.nonce;
      writeStored(key, String(seed.nonce));
      if (seed.historyPane && !seed.projectId) return;
      open(seed);
      const isCurrentChat = seed.sessionId && seed.sessionId === sessionId;
      const hasProject = seed.projectId || projectId;
      if (hasProject && !isCurrentChat) return;
    }
    record({ page: "projects", org, projectId, sessionId, paneId: id, provider });
  }, [seed, key, record, org, id, projectId, sessionId, provider]);
}
