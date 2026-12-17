import { useBotViewOfChat } from "@/lib/bots";
import { BotFlowsLive, useBotTaskRows } from "./bot-flows-live";
import { ComposerStrip, type StripItem } from "./composer-strip";

export function BotTasksPopover({
  sessionId,
  production,
}: { sessionId: string; production?: StripItem }) {
  const data = useBotViewOfChat(sessionId);
  const {
    counts: { warn, failed, running, waiting },
  } = useBotTaskRows(data);
  const count = warn + failed + running + waiting;
  const items: StripItem[] = [];
  if (data.bot) {
    const counts = [
      { label: "진행", count: running },
      { label: "대기", count: waiting },
      { label: "확인 필요", count: warn },
      { label: "실패", count: failed },
    ].filter((row) => row.count);
    const summary =
      counts.map((row) => `${row.label} ${row.count}`).join(", ") || "진행 중인 task 없음";
    items.push({
      name: "task",
      counts,
      badge: { count, warning: warn + failed > 0 },
      triggerLabel: `task, ${summary}`,
      panelLabel: `${data.bot.name} · task`,
      panelClass: "bot-tasks-popover",
      content: (close) => (
        <>
          <strong>{summary}</strong>
          <BotFlowsLive sessionId={sessionId} embedded onOpenFull={close} />
        </>
      ),
    });
  }
  if (production) items.push(production);
  return <ComposerStrip className="bot-tasks-bar" items={items} />;
}
