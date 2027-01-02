import { useText } from "@/features/organizations/language";
import { taskSessions, useWorkspaceSelect } from "@/lib/bots";
import {
  type DecisionEntry,
  type PendingDecision,
  answeredApproval,
  decisionEntries,
  isClosedDecision,
  outcomeText,
} from "@/lib/decision-timeline";
import type { Approval, DecisionRecord, Session } from "@/lib/workspace";
import { type ReactNode, createContext, use } from "react";
import { ApprovalContent } from "./approval-content";
import { StatusBadge, type StatusTone } from "./ui/status-badge";

export type RenderPendingDecision = (approval: Approval, sessionId: string) => ReactNode;
const RendererContext = createContext<RenderPendingDecision | undefined>(undefined);
export const DecisionRenderer = RendererContext;

type TaskApprovals = { pending: PendingDecision[]; labels: Record<string, string> };
const noTaskApprovals: TaskApprovals = { pending: [], labels: {} };
const sameTaskApprovals = (a: TaskApprovals, b: TaskApprovals) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

function useTaskApprovals(sessionId: string) {
  const t = useText();
  return useWorkspaceSelect((data) => {
    const chat = data.sessions.find((s) => s.id === sessionId);
    const bot = chat?.kind === "bot-chat" ? data.bots?.find((b) => b.id === chat.botId) : undefined;
    if (!bot) return noTaskApprovals;
    const tasks = taskSessions(bot, data.sessions).filter(
      (s) => !s.archived && s.id !== sessionId && (s.approvals?.length ?? 0) > 0,
    );
    if (!tasks.length) return noTaskApprovals;
    const labels: Record<string, string> = {};
    for (const task of tasks) {
      const project =
        data.projects.find((p) => p.id === task.projectId)?.name || t("Project", "프로젝트");
      labels[task.id] = `${project} · ${task.title}`;
    }
    return {
      pending: tasks.flatMap((s) =>
        (s.approvals ?? []).map((approval) => ({ approval, sessionId: s.id })),
      ),
      labels,
    };
  }, sameTaskApprovals);
}

export function useDecisionEntries(session: Session) {
  const t = useText();
  const tasks = useTaskApprovals(session.id);
  const pending: PendingDecision[] = [
    ...(session.approvals ?? []).map((approval) => ({ approval, sessionId: session.id })),
    ...tasks.pending,
  ];
  const entries = decisionEntries(session.decisions ?? [], pending);
  const origin = (sessionId: string) =>
    sessionId === session.id ? undefined : tasks.labels[sessionId] || t("Project", "프로젝트");
  return { entries, origin };
}

function receiptTone(record: DecisionRecord): StatusTone {
  if (isClosedDecision(record)) return "neutral";
  if (record.state === "denied" || record.answer === "deny") return "error";
  return "success";
}

function DecisionReceipt({ record, from }: { record: DecisionRecord; from?: string }) {
  const t = useText();
  return (
    <div className="grid min-w-0 gap-1.5 py-2">
      {from && <p className="m-0 text-muted-foreground text-xs break-words">{from}</p>}
      <div className="decision-receipt">
        <ApprovalContent approval={answeredApproval(record)} />
        <p className="decision-outcome">
          <StatusBadge tone={receiptTone(record)}>{outcomeText(record, t)}</StatusBadge>
        </p>
      </div>
    </div>
  );
}

export function DecisionSlot({
  entry,
  from,
}: {
  entry: DecisionEntry;
  from?: string;
}) {
  return (
    <div className="decision-slot min-w-0" data-decision={entry.id}>
      <DecisionBody entry={entry} from={from} />
    </div>
  );
}

function DecisionBody({ entry, from }: { entry: DecisionEntry; from?: string }) {
  const renderPending = use(RendererContext);
  if (entry.approval)
    return (
      <div className="grid min-w-0 gap-1.5 py-2">
        {from && <p className="m-0 text-muted-foreground text-xs break-words">{from}</p>}
        {renderPending?.(entry.approval, entry.sessionId)}
      </div>
    );
  if (!entry.record) return null;
  return <DecisionReceipt record={entry.record} from={from} />;
}
