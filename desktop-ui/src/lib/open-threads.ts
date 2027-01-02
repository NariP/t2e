import type { StatusTone } from "@/components/ui/status-badge";
import type { Text } from "@/features/organizations/language";

export type OpenThreadItem = {
  id: string;
  org: string;
  sourceKind: "journal" | "notice" | "routine" | string;
  sourceId: string;
  sourceRef: string;
  title: string;
  dueAt?: string | null;
  projectId?: string | null;
  routineId?: string | null;
};
export type OpenThreadDueState = "overdue" | "soon" | "scheduled" | "none";

function sourceLabels(t: Text): Record<string, string> {
  return {
    journal: t("To-do", "할 일"),
    notice: t("Needs a reply", "답장 필요"),
    routine: t("Reminder", "리마인더"),
  };
}
export const openThreadSourceLabel = (t: Text, kind: string): string | undefined =>
  sourceLabels(t)[kind];
export function openThreadDueMeta(
  t: Text,
  state: Exclude<OpenThreadDueState, "none">,
): { label: string; tone: StatusTone } {
  switch (state) {
    case "overdue":
      return { label: t("Overdue", "마감 지남"), tone: "error" };
    case "soon":
      return { label: t("Due soon", "마감 임박"), tone: "warning" };
    default:
      return { label: t("Scheduled", "예정"), tone: "info" };
  }
}

export function classifyOpenThreadDue(
  dueAt: string | null | undefined,
  now = Date.now(),
): OpenThreadDueState {
  const raw = dueAt?.trim();
  if (!raw) return "none";
  const ts = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? new Date(`${raw}T23:59:59`).getTime()
    : Date.parse(raw);
  if (!Number.isFinite(ts)) return "none";
  if (ts < now) return "overdue";
  if (ts - now <= 24 * 60 * 60 * 1000) return "soon";
  return "scheduled";
}
