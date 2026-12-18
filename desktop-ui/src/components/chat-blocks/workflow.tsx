import type { FlowStep } from "@/features/artifacts/author";
import { requestFromUi } from "@/lib/agent-ui-catalog";
import { attempt } from "@/lib/attempt";
import { useVisibleInterval } from "@/lib/use-event";
import { call } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { FlowButton, type Mark, SavedFlow } from "./workflow-flow";
import { Approvals, AskPanel, CheckPanel } from "./workflow-panels";
import {
  AutoSwitch,
  type Output,
  type Result,
  Results,
  type StepItem,
  StepNote,
} from "./workflow-parts";

export type CheckItem = { id: string; thumbnail?: Output };
export type Risk = { id: string; tool: string };
export type Choice = "accept" | "redo" | "skip";
export type Question = {
  key: string;
  text: string;
  type: "text" | "number" | "choice" | "file";
  choices: string[];
};
export type Run = {
  id: string;
  title: string;
  state: string;
  step: string | null;
  completed: number;
  total: number;
  count: number;
  itemsTotal: number;
  auto: boolean;
  canToggle: boolean;
  test: boolean;
  risks: Risk[];
  items: CheckItem[];
  approvals: { id: string; review: { title: string; details: unknown } }[];
  rounds?: { id: string; round: number; max: number }[];
  marks?: Record<string, Mark>;
  question?: Question | null;
  steps: {
    key?: string;
    id: string;
    round?: string | null;
    items: StepItem[];
  }[];
  results?: Result[];
};
const watching = new Set(["running", "check", "ask", "approval", "failed", "uncertain"]);
const states: Record<string, string> = {
  running: "실행 중",
  check: "확인 대기",
  ask: "입력 대기",
  approval: "승인 대기",
  failed: "실패",
  uncertain: "확인이 필요해요",
  done: "완료",
  stopped: "중단",
};
export const request = <T,>(thread: string, args: Record<string, unknown>) =>
  call<T>("workflow_card", { thread, request: args });
export const riskText = (risks: Risk[]) =>
  risks.map(({ id, tool }) => `${id} (${tool})`).join(", ");

const roundMarks = (run: Run) =>
  Object.fromEntries((run.rounds ?? []).map(({ id, round, max }) => [id, `${round}/${max}`]));

const sameRun = (before: Run | null, after: Run) =>
  JSON.stringify(before) === JSON.stringify(after);

export function WorkflowCard({
  id,
  thread,
  projectId,
  canExecute,
  initial,
}: {
  id: string;
  thread: string;
  projectId: string;
  canExecute: boolean;
  initial?: Run;
}) {
  const [run, setRun] = useState<Run | null>(initial ?? null);
  const [problem, setProblem] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const gate = useRef(0);
  const pending = useRef(false);
  const refresh = useCallback(async () => {
    if (pending.current) return;
    const turn = ++gate.current;
    await attempt(
      async () => {
        const next = await request<Run>(thread, { action: "status", runId: id });
        if (turn === gate.current) {
          setRun((old) => (sameRun(old, next) ? old : next));
          setProblem(null);
        }
      },
      (error) => {
        if (turn === gate.current) setProblem(error);
      },
    );
  }, [id, thread]);
  useEffect(() => {
    void refresh();
    return () => {
      gate.current += 1;
    };
  }, [refresh]);
  const readStep = useCallback(
    (step: string) => request<{ rows: object[] }>(thread, { action: "flow", runId: id, step }),
    [id, thread],
  );
  const askStep = (step: string) =>
    requestFromUi({
      projectId,
      sessionId: thread,
      text: `워크플로우 ‘${run?.title ?? ""}’의 ${step} 단계를 고쳐 줘: `,
    });
  useVisibleInterval(() => void refresh(), run?.state === "running" ? 1200 : 5000, {
    on: !!run && watching.has(run.state),
    first: false,
  });
  if (!run) return <ErrorLine failed="워크플로우를 읽지 못했어요." error={problem} />;
  const update = (args: Record<string, unknown>, patch: Partial<Run>) => {
    if (!canExecute || pending.current) return;
    pending.current = true;
    const turn = ++gate.current;
    setBusy(true);
    setRun({ ...run, ...patch });
    void attempt(
      async () => {
        const next = await request<Run>(thread, { ...args, runId: id });
        if (turn !== gate.current) return;
        setRun((old) => (sameRun(old, next) ? old : next));
        setProblem(null);
      },
      (error) => {
        if (turn !== gate.current) return;
        setRun(run);
        setProblem(error);
      },
    ).finally(() => {
      if (turn === gate.current) {
        pending.current = false;
        setBusy(false);
      }
    });
  };
  const disabled = !canExecute || busy;
  const canStop = watching.has(run.state);
  return (
    <section
      className="chat-block flex flex-col gap-2 rounded-xl border p-3 text-sm [&_p]:m-0!"
      aria-label={run.title}
    >
      <div className="flex items-center gap-2">
        <strong className="min-w-0 flex-1 truncate">
          {run.title}
          {run.test ? " · 시험" : ""}
        </strong>
        <FlowButton
          title={run.title}
          load={() => request(thread, { action: "flow", runId: id })}
          marks={run.marks}
          rounds={roundMarks(run)}
          read={readStep}
          ask={canExecute ? askStep : undefined}
        />
      </div>
      <output className="text-muted-foreground">
        {states[run.state] ?? run.state} · {run.completed}/{run.total} 단계
        {run.step && <> · {run.step}</>}
        {run.rounds?.map(({ id, round, max }) => (
          <span key={id}>
            {" "}
            · {id} {round}/{max}번째
          </span>
        ))}
        {run.itemsTotal > 1 && (
          <>
            {" "}
            · {run.count}/{run.itemsTotal} 항목
          </>
        )}
      </output>
      {run.risks?.length > 0 && watching.has(run.state) && (
        <p className="text-muted-foreground">
          전송·비용이 생길 수 있는 단계: {riskText(run.risks)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <AutoSwitch
          auto={run.auto}
          disabled={disabled || !run.canToggle}
          onChange={(auto) => update({ action: "auto", enabled: auto }, { auto })}
        />
        {canStop && (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => update({ action: "stop" }, { state: "stopped" })}
          >
            멈추기
          </Button>
        )}
        {run.state === "failed" && (
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => update({ action: "retry" }, { state: "running" })}
          >
            실패한 것만 다시
          </Button>
        )}
      </div>
      {run.state === "check" && (
        <CheckPanel
          key={run.step}
          run={run}
          thread={thread}
          projectId={projectId}
          disabled={disabled}
          answer={(choices) =>
            update({ action: "answer", step: run.step, choices }, { state: "running" })
          }
        />
      )}
      {run.state === "ask" && run.question && (
        <AskPanel
          key={run.question.key}
          question={run.question}
          disabled={disabled}
          reply={(value) =>
            update({ action: "reply", key: run.question?.key, value }, { state: "running" })
          }
        />
      )}
      <Approvals
        rows={run.approvals}
        disabled={disabled}
        approve={(items) => update({ action: "approve", items }, { state: "running" })}
      />
      {run.state === "done" && !!run.results?.length && (
        <Results rows={run.results} thread={thread} projectId={projectId} />
      )}
      {run.steps.map((step) =>
        step.items.map((item) => (
          <StepNote
            key={item.id}
            name={step.round ? `${step.id} (${step.round}번째)` : step.id}
            item={item}
            test={run.test}
            disabled={disabled}
            resolve={(again) =>
              update({ action: "resolve", itemId: item.id, ...(again && { again }) }, {})
            }
          />
        )),
      )}
      <ErrorLine failed="워크플로우를 갱신하지 못했어요." error={problem} />
    </section>
  );
}

export function SavedWorkflow({
  id,
  org,
  thread,
  projectId,
}: { id: string; org: string; thread: string; projectId: string }) {
  const load = useCallback(
    () => request<{ title: string; steps: FlowStep[] }>(thread, { action: "flow", id, org }),
    [id, org, thread],
  );
  return (
    <SavedFlow
      load={load}
      ask={(step) =>
        requestFromUi({
          projectId,
          sessionId: thread,
          text: `워크플로우의 ${step} 단계를 고쳐 줘: `,
        })
      }
    />
  );
}
