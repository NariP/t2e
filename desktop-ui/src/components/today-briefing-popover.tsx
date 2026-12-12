import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ChevronUp, Layers2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import "./today-briefing-popover.css";

type BriefingCounts = { waiting: number; running: number; openCount: number };

export function briefingTriggerLabel({ waiting, running, openCount }: BriefingCounts) {
  const parts = ["오늘 브리핑"];
  if (waiting > 0) parts.push(`확인 ${waiting}`);
  if (running > 0) parts.push(`진행 ${running}`);
  if (openCount > 0) parts.push(`미결 ${openCount}`);
  return parts.join(" · ");
}

export function TodayBriefingPopover({
  children,
  ...counts
}: BriefingCounts & { children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="today-briefing-bar">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="xs" aria-label="오늘 브리핑 열기">
            <Layers2 size={14} aria-hidden="true" />
            <span className="truncate">{briefingTriggerLabel(counts)}</span>
            <ChevronUp size={14} aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="today-briefing-popover"
          aria-label="오늘 브리핑"
        >
          {children(() => setOpen(false))}
        </PopoverContent>
      </Popover>
    </div>
  );
}
