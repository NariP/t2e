import { Layers2 } from "lucide-react";
import type { ReactNode } from "react";
import { ComposerStrip, stripLabel } from "./composer-strip";

type BriefingCounts = { waiting: number; running: number; openCount: number };

function briefing({ waiting, running, openCount }: BriefingCounts) {
  return {
    name: "오늘 브리핑",
    counts: [
      { label: "확인", count: waiting },
      { label: "진행", count: running },
      { label: "미결", count: openCount },
    ],
  };
}

export function briefingTriggerLabel(counts: BriefingCounts) {
  return stripLabel(briefing(counts));
}

export function TodayBriefingPopover({
  children,
  ...counts
}: BriefingCounts & { children: (close: () => void) => ReactNode }) {
  return (
    <ComposerStrip
      className="today-briefing-bar"
      items={[
        {
          ...briefing(counts),
          triggerLabel: "오늘 브리핑 열기",
          panelClass: "today-briefing-popover",
          icon: <Layers2 size={14} aria-hidden="true" />,
          content: children,
        },
      ]}
    />
  );
}
