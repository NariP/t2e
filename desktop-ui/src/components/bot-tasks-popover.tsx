import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useBotViewOfChat } from "@/lib/bots";
import { ChevronUp } from "lucide-react";
import { useState } from "react";
import { BotFlowsLive, type BotTaskCounts, botTaskSummary, useBotTaskRows } from "./bot-flows-live";
import "./bot-tasks-popover.css";

export function botTasksTriggerLabel(counts: BotTaskCounts) {
  return `task · ${botTaskSummary(counts)}`;
}

export function BotTasksPopover({ sessionId }: { sessionId: string }) {
  const data = useBotViewOfChat(sessionId);
  const { counts } = useBotTaskRows(data);
  const [open, setOpen] = useState(false);
  if (!data.bot) return null;
  return (
    <div className="bot-tasks-bar">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="xs">
            <span>{botTasksTriggerLabel(counts)}</span>
            <ChevronUp aria-hidden size={14} />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="bot-tasks-popover"
          aria-label={`${data.bot.name} · task`}
        >
          <BotFlowsLive sessionId={sessionId} embedded onOpenFull={() => setOpen(false)} />
        </PopoverContent>
      </Popover>
    </div>
  );
}
