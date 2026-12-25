import type { WorkSeed } from "@/components/project-workspace";
import { Button } from "@/components/ui/button";
import { useText } from "@/features/organizations/language";
import { sessionIndex, useWorkspacePart } from "@/lib/bots";
import { hidesOrg, useHide } from "@/lib/hide-mode";
import { type Destination, emptyHistory, neighbor, visit } from "@/lib/navigation-history";
import { useWindowEvent } from "@/lib/use-event";
import type { Workspace } from "@/lib/workspace";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useCallback, useLayoutEffect, useState } from "react";

function available(data: Workspace, entry: Destination) {
  const botId = entry.botId?.replace(/^edit:/, "");
  if (botId && !data.bots?.some((b) => b.id === botId)) return false;
  if (entry.projectId && !data.projects.some((p) => p.id === entry.projectId)) return false;
  if (!entry.sessionId) return true;
  const session = sessionIndex(data.sessions).get(entry.sessionId);
  return !!session && !session.archived;
}

function ownsShortcut(target: EventTarget | null) {
  return target instanceof Element && target.closest(".terminal-panel, .xterm, .browser-workspace");
}

export function historySeed(target: Destination): WorkSeed | null {
  if (target.page !== "projects" || !target.provider) return null;
  return {
    projectId: target.projectId,
    sessionId: target.sessionId,
    historyPane: target.paneId,
    provider: target.provider,
    nonce: Date.now(),
    prompt: "",
  };
}

export function useAppHistory(
  { page, org, botId, tab, sessionId }: Destination,
  restore: (entry: Destination) => void,
) {
  const t = useText();
  const [history, setHistory] = useState(emptyHistory);
  const hide = useHide();
  const record = useCallback(
    (entry: Destination) => setHistory((previous) => visit(previous, entry)),
    [],
  );
  useLayoutEffect(() => {
    if (page !== "projects") record({ page, org, botId, tab, sessionId });
  }, [record, page, org, botId, tab, sessionId]);
  const find = (data: Workspace, direction: -1 | 1) =>
    neighbor(history, direction, (entry) => !hidesOrg(hide, entry.org) && available(data, entry));
  const back = useWorkspacePart((data) => find(data, -1));
  const forward = useWorkspacePart((data) => find(data, 1));
  const move = (index: number) => {
    const target = history.entries[index];
    if (!target) return;
    setHistory({ ...history, index });
    restore(target);
  };
  useWindowEvent("keydown", (e) => {
    const isShortcut = e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    if (!isShortcut) return;
    if (e.defaultPrevented || e.isComposing) return;
    if (ownsShortcut(e.target) || ownsShortcut(document.activeElement)) return;
    const left = e.key === "[" || e.code === "BracketLeft";
    const right = e.key === "]" || e.code === "BracketRight";
    if (!left && !right) return;
    e.preventDefault();
    move(left ? back : forward);
  });
  const controls = (
    <div className="app-history">
      <Button
        variant="ghost"
        size="icon"
        disabled={back < 0}
        aria-label={t("Go back", "뒤로 가기")}
        title={t("Go back (⌘[)", "뒤로 가기 (⌘[)")}
        onClick={() => move(back)}
      >
        <ArrowLeft />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        disabled={forward < 0}
        aria-label={t("Go forward", "앞으로 가기")}
        title={t("Go forward (⌘])", "앞으로 가기 (⌘])")}
        onClick={() => move(forward)}
      >
        <ArrowRight />
      </Button>
    </div>
  );
  return { controls, record };
}
