import { withKeys } from "@/lib/keys";
import type { Session } from "@/lib/workspace";
import { memo, useState } from "react";

type Activity = Session["activities"][number];

function ActivityEntry({ activity }: { activity: Activity }) {
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{activity.text}</summary>
      {open && <pre>{activity.detail}</pre>}
    </details>
  );
}

export const WorkActivities = memo(function WorkActivities({
  activities,
}: { activities: Activity[] }) {
  const [open, setOpen] = useState(false);
  if (!activities.length) return null;
  return (
    <details
      className="work-activities"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>작업 기록 {activities.length}개</summary>
      {open &&
        withKeys(activities, (a) => `${a.text}:${a.detail}`).map(({ key, item: a }) => (
          <ActivityEntry key={key} activity={a} />
        ))}
    </details>
  );
});

export const LazyDetails = memo(function LazyDetails({
  className,
  summary,
  text,
}: { className?: string; summary: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className={className} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{summary}</summary>
      {open && <pre>{text}</pre>}
    </details>
  );
});
