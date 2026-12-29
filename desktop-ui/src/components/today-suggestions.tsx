import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import type { PendingProposal } from "@/lib/ipc.generated";
import { tagLabel } from "@/lib/orgs";
import { publishOnSuccess } from "@/lib/signals";
import { workspaceStore } from "@/lib/workspace-store";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { CountBadge } from "./count-badge";
import { suggestionKindLabels } from "./suggestions-policy";
import { Button } from "./ui/button";
import { ErrorLine } from "./ui/error-line";
import { StatusBadge } from "./ui/status-badge";

type Props = {
  items: PendingProposal[];
  sessionId?: string;
  readOnly?: boolean;
  onRefresh: () => void;
  onOpened?: (sessionId: string) => void;
};

const initialCount = 5;

async function todayThread(title: string) {
  const thread = await invoke<{ id: string }>("workspace_mutate", {
    request: {
      kind: "submissionThread",
      space: "today",
      request: crypto.randomUUID(),
      title: title.slice(0, 80),
    },
  });
  return thread.id;
}

export function TodaySuggestionsSection({
  items,
  sessionId,
  readOnly,
  onRefresh,
  onOpened,
}: Props) {
  const t = useText();
  const [expanded, setExpanded] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState("");
  if (!items.length) return null;
  const visible = expanded ? items : items.slice(0, initialCount);
  const labels = suggestionKindLabels(t);
  const busy = busyId !== null;
  async function perform(item: PendingProposal, operation: "open" | "hide") {
    if (operation === "hide") {
      const args = { organization: "all", action: { kind: "dismissSuggestion", id: item.id } };
      await publishOnSuccess("today_control", args, invoke("today_control", args));
      onRefresh();
      return;
    }
    const thread = sessionId || (await todayThread(item.title));
    const selection = {
      organization: "all",
      action: { kind: "selectSuggestion", thread, selector: `#${item.id}` },
    };
    await publishOnSuccess("today_control", selection, invoke("today_control", selection));
    void workspaceStore.refresh();
    onRefresh();
    onOpened?.(thread);
  }
  async function run(item: PendingProposal, operation: "open" | "hide") {
    if (busy || readOnly) return;
    setBusyId(item.id);
    setError("");
    await attempt(
      () => perform(item, operation),
      (cause) => setError(errorMessage(cause)),
      () => setBusyId(null),
    );
  }
  return (
    <section className="brief-section" aria-label={t("Suggestions", "제안")}>
      <header>
        <h3>{t("Suggestions", "제안")}</h3>
        <CountBadge count={items.length} />
      </header>
      <ErrorLine>{error}</ErrorLine>
      {visible.map((item) => (
        <div key={item.id} className="flex items-center gap-2 py-1" aria-busy={busyId === item.id}>
          <StatusBadge tone="neutral">{labels[item.kind] || item.kind}</StatusBadge>
          <StatusBadge tone="neutral">{tagLabel(item.org)}</StatusBadge>
          {readOnly ? (
            <span className="min-w-0 flex-1 break-words">{item.title}</span>
          ) : (
            <>
              <Button
                type="button"
                variant="link"
                className="h-auto min-w-0 flex-1 justify-start px-0 text-left whitespace-normal break-words"
                disabled={busy}
                onClick={() => void run(item, "open")}
              >
                {item.title}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void run(item, "hide")}
              >
                {t("Hide", "숨기기")}
              </Button>
            </>
          )}
        </div>
      ))}
      {items.length > initialCount && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          disabled={busy}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? t("Show less", "접기")
            : t("Show {count} more", "{count}개 더 보기", { count: items.length - initialCount })}
        </Button>
      )}
    </section>
  );
}
