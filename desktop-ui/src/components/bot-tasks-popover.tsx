import { useBotViewOfChat } from "@/lib/bots";
import { BotFlowsLive, type BotTaskCounts, botTaskParts, useBotTaskRows } from "./bot-flows-live";
import { ComposerStrip, stripLabel } from "./composer-strip";

function tasks(counts: BotTaskCounts) {
  return { name: "task", counts: botTaskParts(counts), empty: "열린 task 없음" };
}

export function botTasksTriggerLabel(counts: BotTaskCounts) {
  return stripLabel(tasks(counts));
}

export function BotTasksPopover({ sessionId }: { sessionId: string }) {
  const data = useBotViewOfChat(sessionId);
  const { counts } = useBotTaskRows(data);
  if (!data.bot) return null;
  return (
    <ComposerStrip
      className="bot-tasks-bar"
      items={[
        {
          ...tasks(counts),
          panelLabel: `${data.bot.name} · task`,
          panelClass: "bot-tasks-popover",
          content: (close) => <BotFlowsLive sessionId={sessionId} embedded onOpenFull={close} />,
        },
      ]}
    />
  );
}
