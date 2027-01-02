import { useText } from "@/features/organizations/language";
import { withKeys } from "@/lib/keys";
import { activityDetail } from "@/lib/task-now";
import type { Session } from "@/lib/workspace";
import { memo, useState } from "react";

type Activity = Session["activities"][number];

function ActivityEntry({ activity }: { activity: Activity }) {
  const t = useText();
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{activity.text}</summary>
      {open && <pre>{activityDetail(t, activity.detail)}</pre>}
    </details>
  );
}

export const WorkActivities = memo(function WorkActivities({
  activities,
}: { activities: Activity[] }) {
  const t = useText();
  const [open, setOpen] = useState(false);
  if (!activities.length) return null;
  return (
    <details
      className="work-activities"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        {activities.length === 1
          ? t("1 task record", "작업 기록 {count}개", { count: 1 })
          : t("{count} task records", "작업 기록 {count}개", { count: activities.length })}
      </summary>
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
