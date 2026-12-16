import type { StatusTone } from "@/components/ui/status-badge";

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

export const OPEN_THREAD_SOURCE_LABEL: Record<string, string> = {
  journal: "할 일",
  notice: "답장 필요",
  routine: "리마인더",
};
export const OPEN_THREAD_DUE_META: Record<
  Exclude<OpenThreadDueState, "none">,
  { label: string; tone: StatusTone }
> = {
  overdue: { label: "마감 지남", tone: "error" },
  soon: { label: "마감 임박", tone: "warning" },
  scheduled: { label: "예정", tone: "info" },
};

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
