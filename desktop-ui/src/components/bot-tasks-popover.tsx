import { useText } from "@/features/organizations/language";
import { useBotViewOfChat } from "@/lib/bots";
import { BotFlowsLive, useBotTaskRows } from "./bot-flows-live";
import { ComposerStrip, type StripItem } from "./composer-strip";

export function BotTasksPopover({
  sessionId,
  projectId,
  production,
}: { sessionId: string; projectId?: string; production?: StripItem }) {
  const t = useText();
  const data = useBotViewOfChat(sessionId, projectId);
  const {
    counts: { warn, failed, running, waiting, left },
  } = useBotTaskRows(data);
  const count = warn + failed + running + waiting + left;
  const items: StripItem[] = [];
  if (data.bot && (!projectId || count > 0)) {
    const counts = [
      { label: t("Running", "진행"), count: running },
      { label: t("Waiting", "대기"), count: waiting },
      { label: t("Needs attention", "확인 필요"), count: warn },
      { label: t("Failed", "실패"), count: failed },
      { label: t("Left over", "남은 일"), count: left },
    ].filter((row) => row.count);
    const summary =
      counts.map((row) => `${row.label} ${row.count}`).join(", ") ||
      t("No tasks in progress", "진행 중인 task 없음");
    items.push({
      name: t("Tasks", "task"),
      counts,
      badge: { count, warning: warn + failed > 0 },
      triggerLabel: t("Tasks, {summary}", "task, {summary}", { summary }),
      panelLabel: t("{name} · Tasks", "{name} · task", { name: data.bot.name }),
      panelClass: "bot-tasks-popover",
      content: (close) => (
        <BotFlowsLive sessionId={sessionId} projectId={projectId} embedded onOpenFull={close} />
      ),
    });
  }
  if (production) items.push(production);
  return <ComposerStrip className="bot-tasks-bar" items={items} />;
}
