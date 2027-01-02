import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { publishOnSuccess, signals } from "@/lib/signals";
import { useAction } from "@/lib/use-action";
import { remoteWorkspace } from "@/lib/workspace";
import { workspaceStore } from "@/lib/workspace-store";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import type { BlockContext } from "./cards";

type ProposalKind = "routine" | "bot" | "skill" | "script";
const actions = (t: Text): Record<ProposalKind, string> => ({
  routine: t("Write routine", "루틴 작성"),
  bot: t("Open bot suggestion", "봇 제안 열기"),
  skill: t("Save skill", "스킬 저장"),
  script: t("Save script", "스크립트 저장"),
});
type Proposal = {
  id: number;
  message: number;
  kind: ProposalKind;
  title: string;
  summary?: string;
  procedure?: string;
  steps?: string[];
  runner: string;
  state: string;
  open?: string;
  prompt?: string;
  bot?: string;
};
export function RepeatSuggestion({
  id,
  projectId,
  sessionId,
  messageId,
  canExecute,
}: BlockContext & { id: number }) {
  const t = useText();
  const [item, setItem] = useState<Proposal | null>(null);
  const { busy, error, run: execute, setError } = useAction("");
  const organization = projectId === "today" ? "all" : projectId.replace(/^today:/, "");
  useEffect(() => {
    if (remoteWorkspace || !/^today(?::.+)?$/.test(projectId)) return;
    let live = true;
    const generation = { current: 0 };
    const load = () => {
      const key = generation.current + 1;
      generation.current = key;
      invoke<Proposal | null>("today_control", {
        organization,
        action: { kind: "selectedSuggestion", thread: sessionId },
      }).then(
        (value) => {
          if (live && key === generation.current) setItem(value);
        },
        (cause) => {
          if (live && key === generation.current) {
            setItem(null);
            setError(errorMessage(cause));
          }
        },
      );
    };
    load();
    const unsubscribe = signals.recordsChange.on((thread) => {
      if (thread === sessionId) load();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [setError, organization, projectId, sessionId]);
  if (!item) return <ErrorLine>{error}</ErrorLine>;
  if (item.id !== id || String(item.message) !== messageId || item.state !== "pending") return null;
  async function decide(decision: "save" | "dismiss") {
    if (!canExecute || !item) return;
    await execute(async () => {
      const args = {
        organization,
        action: {
          kind: "decideSuggestion",
          thread: sessionId,
          id,
          decision,
          runner: item.runner,
        },
      };
      const updated = await publishOnSuccess(
        "today_control",
        args,
        invoke<Proposal>("today_control", args),
      );
      setItem(updated);
      if (updated.open === "routines")
        signals.openRoutine.send({ title: updated.title, prompt: updated.prompt });
      if (updated.bot) void workspaceStore.refresh();
    }, errorMessage);
  }
  return (
    <article className="suggestion-card">
      <strong>{item.title}</strong>
      <p>{item.summary}</p>
      {item.procedure && <p>{item.procedure}</p>}
      {item.steps?.length ? <p>{item.steps.join(" → ")}</p> : null}
      <ErrorLine>{error}</ErrorLine>
      <div className="inline-card-actions">
        <Button
          variant="outline"
          disabled={!canExecute || busy}
          onClick={() => void decide("dismiss")}
        >
          {t("Hide", "숨기기")}
        </Button>
        <Button disabled={!canExecute || busy} onClick={() => void decide("save")}>
          {actions(t)[item.kind]}
        </Button>
      </div>
    </article>
  );
}
