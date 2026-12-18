import { taskSessions, useWorkspaceSelect } from "@/lib/bots";
import {
  type DecisionEntry,
  type PendingDecision,
  decisionDetails,
  decisionEntries,
  decisionTitle,
  isClosedDecision,
  receiptText,
} from "@/lib/decision-timeline";
import type { Approval, DecisionRecord, Session } from "@/lib/workspace";
import { ChevronRight } from "lucide-react";
import { type ReactNode, createContext, use, useLayoutEffect, useRef, useState } from "react";
import { Pressable } from "./ui/rows";

export type RenderPendingDecision = (approval: Approval, sessionId: string) => ReactNode;
const RendererContext = createContext<RenderPendingDecision | undefined>(undefined);
export const DecisionRenderer = RendererContext;

type TaskApprovals = { pending: PendingDecision[]; labels: Record<string, string> };
const noTaskApprovals: TaskApprovals = { pending: [], labels: {} };
const sameTaskApprovals = (a: TaskApprovals, b: TaskApprovals) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

function useTaskApprovals(sessionId: string) {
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
      const project = data.projects.find((p) => p.id === task.projectId)?.name || "프로젝트";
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
  const tasks = useTaskApprovals(session.id);
  const pending: PendingDecision[] = [
    ...(session.approvals ?? []).map((approval) => ({ approval, sessionId: session.id })),
    ...tasks.pending,
  ];
  const entries = decisionEntries(session.decisions ?? [], pending);
  const origin = (sessionId: string) =>
    sessionId === session.id ? undefined : tasks.labels[sessionId] || "프로젝트";
  return { entries, origin };
}

function receiptTone(record: DecisionRecord) {
  if (isClosedDecision(record)) return "closed";
  if (record.state === "denied" || record.answer === "deny") return "denied";
  return "done";
}

function DecisionReceipt({ record, from }: { record: DecisionRecord; from?: string }) {
  const [open, setOpen] = useState(false);
  const details = decisionDetails(record);
  const isQuestion = record.kind === "question";
  return (
    <div
      className="decision-receipt px-2 py-1.5 text-muted-foreground text-xs"
      data-tone={receiptTone(record)}
    >
      <Pressable
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full min-w-0 items-center gap-1.5"
      >
        <ChevronRight
          size={13}
          aria-hidden="true"
          className={open ? "shrink-0 rotate-90" : "shrink-0"}
        />
        <span className="min-w-0 truncate">{receiptText(record)}</span>
        {from && <span className="min-w-0 shrink truncate opacity-70">· {from}</span>}
      </Pressable>
      {open && (
        <div className="decision-receipt-details mt-1 ml-1.5 grid gap-1 border-l pl-3">
          <strong className="font-medium text-foreground">{decisionTitle(record)}</strong>
          {details && <p className="m-0 whitespace-pre-wrap break-words">{details}</p>}
          {isQuestion && record.answer && (
            <p className="m-0 whitespace-pre-wrap break-words">답: {record.answer}</p>
          )}
        </div>
      )}
    </div>
  );
}

function useKeptHeight(isPending: boolean, release: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const card = useRef(0);
  const [hold, setHold] = useState({ height: 0, release });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (isPending) {
      card.current = el.offsetHeight;
      const observer = new ResizeObserver(() => {
        card.current = el.offsetHeight;
      });
      observer.observe(el);
      return () => observer.disconnect();
    }
    if (card.current) setHold({ height: card.current, release });
    card.current = 0;
  }, [isPending, release]);
  return { ref, minHeight: hold.release === release ? hold.height : 0 };
}

export function DecisionSlot({
  entry,
  from,
  release,
}: {
  entry: DecisionEntry;
  from?: string;
  release?: unknown;
}) {
  const isPending = !!entry.approval;
  const { ref, minHeight } = useKeptHeight(isPending, release);
  return (
    <div
      ref={ref}
      className="decision-slot min-w-0"
      data-decision={entry.id}
      style={minHeight ? { minHeight } : undefined}
    >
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
