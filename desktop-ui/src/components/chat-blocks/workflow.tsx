import { type Text, useText } from "@/features/organizations/language";
import { flowSteps } from "@/lib/addon-draft";
import { requestFromUi } from "@/lib/agent-ui-catalog";
import { attempt } from "@/lib/attempt";
import type { WorkflowRunView } from "@/lib/ipc.generated";
import { useVisibleInterval } from "@/lib/use-event";
import { call } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { FlowButton, SavedFlow } from "./workflow-flow";
import { Approvals, AskPanel, CheckPanel } from "./workflow-panels";
import { AutoSwitch, Results, StepNote, lines } from "./workflow-parts";

const output = z.looseObject({ digest: z.string().nullish(), name: z.string() });
const usableFile = (value: unknown) => output.safeParse(value).data;
const checkItem = z.looseObject({
  id: z.string(),
  thumbnail: z.unknown().optional().transform(usableFile),
});
const risk = z.looseObject({ id: z.string(), tool: z.string() });
const stepItem = z.looseObject({
  id: z.string(),
  error: z.string().optional(),
  uncertain: z.boolean().optional(),
  reason: z.string().optional(),
  plan: z
    .looseObject({
      tool: z.string().optional(),
      input: z.unknown().optional(),
      unknown: z.string().optional(),
    })
    .optional(),
  result: z.unknown().optional(),
});
const result = z.looseObject({
  id: z.string(),
  outputs: z
    .unknown()
    .optional()
    .transform((value) => {
      if (!Array.isArray(value)) return [];
      return value.flatMap((item) => {
        const file = usableFile(item);
        return file ? [file] : [];
      });
    }),
  result: z.unknown().optional(),
  output: z.unknown().optional(),
});
const approval = z.looseObject({
  id: z.string(),
  review: z.looseObject({ title: z.string(), details: z.unknown().optional() }),
});
const question = z.looseObject({
  key: z.string(),
  text: z.unknown().transform(lines),
  type: z.enum(["text", "number", "choice", "file"]),
  choices: z.array(z.string()),
});
const step = z.looseObject({
  key: z.string().optional(),
  id: z.string(),
  round: z.string().nullish(),
  items: z.array(stepItem),
});
const marks = z.record(z.string(), z.enum(["now", "done", "failed", "skipped"]));

export type CheckItem = z.infer<typeof checkItem>;
export type Choice = "accept" | "redo" | "skip";
export type Question = z.infer<typeof question>;

export const readRisks = (rows: unknown) => z.array(risk).parse(rows ?? []);
export function readRun(raw: WorkflowRunView) {
  return {
    ...raw,
    approvals: z.array(approval).parse(raw.approvals),
    steps: z.array(step).parse(raw.steps),
    marks: marks.parse(raw.marks),
    risks: readRisks(raw.risks),
    question: question.nullable().parse(raw.question),
    items: z.array(checkItem).parse(raw.items),
    results: z.array(result).parse(raw.results),
  };
}
export type Run = ReturnType<typeof readRun>;

const watching = new Set(["running", "check", "ask", "approval", "failed", "uncertain"]);
const states = (t: Text): Record<string, string> => ({
  running: t("Running", "실행 중"),
  check: t("Waiting for review", "확인 대기"),
  ask: t("Waiting for input", "입력 대기"),
  approval: t("Waiting for approval", "승인 대기"),
  failed: t("Failed", "실패"),
  uncertain: t("Needs checking", "확인이 필요해요"),
  done: t("Done", "완료"),
  stopped: t("Stopped", "중단"),
});
export const request = <const Request extends Record<string, unknown>>(
  thread: string,
  args: Request,
) => call("workflow_card", { thread, request: args });
export const readFlow = async (
  thread: string,
  args: { runId: string } | { id: string; org: string },
) => {
  const response = await request(thread, { action: "flow", ...args });
  return { ...response, steps: flowSteps(response.steps) };
};
export const riskText = (risks: ReturnType<typeof readRisks>) =>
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
  const t = useText();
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
        const next = readRun(await request(thread, { action: "status", runId: id }));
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
    (step: string) => request(thread, { action: "flow", runId: id, step }),
    [id, thread],
  );
  const askStep = (step: string) =>
    requestFromUi({
      projectId,
      sessionId: thread,
      text: t(
        "Fix step {step} of workflow ‘{title}’: ",
        "워크플로우 ‘{title}’의 {step} 단계를 고쳐 줘: ",
        {
          title: run?.title ?? "",
          step,
        },
      ),
    });
  useVisibleInterval(() => void refresh(), run?.state === "running" ? 1200 : 5000, {
    on: !!run && watching.has(run.state),
    first: false,
  });
  if (!run)
    return (
      <ErrorLine
        failed={t("Couldn't read the workflow.", "워크플로우를 읽지 못했어요.")}
        error={problem}
      />
    );
  const update = (args: Record<string, unknown>, patch: Partial<Run>) => {
    if (!canExecute || pending.current) return;
    pending.current = true;
    const turn = ++gate.current;
    setBusy(true);
    setRun({ ...run, ...patch });
    void attempt(
      async () => {
        const next = readRun(await request(thread, { ...args, runId: id }));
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
          {run.test ? ` · ${t("Test", "시험")}` : ""}
        </strong>
        <FlowButton
          title={run.title}
          load={() => readFlow(thread, { runId: id })}
          marks={run.marks}
          rounds={roundMarks(run)}
          read={readStep}
          ask={canExecute ? askStep : undefined}
        />
      </div>
      <output className="text-muted-foreground">
        {states(t)[run.state] ?? run.state} ·{" "}
        {t("{done}/{total} steps", "{done}/{total} 단계", {
          done: run.completed,
          total: run.total,
        })}
        {run.step && <> · {run.step}</>}
        {run.rounds?.map(({ id, round, max }) => (
          <span key={id}>
            {" "}
            ·{" "}
            {t("{id} round {round}/{max}", "{id} {round}/{max}번째", { id, round, max: max ?? "" })}
          </span>
        ))}
        {run.itemsTotal > 1 && (
          <>
            {" "}
            ·{" "}
            {t("{done}/{total} items", "{done}/{total} 항목", {
              done: run.count,
              total: run.itemsTotal,
            })}
          </>
        )}
      </output>
      {run.risks?.length > 0 && watching.has(run.state) && (
        <p className="text-muted-foreground">
          {t(
            "Steps that may send data or cost money: {steps}",
            "전송·비용이 생길 수 있는 단계: {steps}",
            {
              steps: riskText(run.risks),
            },
          )}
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
            {t("Stop", "멈추기")}
          </Button>
        )}
        {run.state === "failed" && (
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => update({ action: "retry" }, { state: "running" })}
          >
            {t("Retry only the failed ones", "실패한 것만 다시")}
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
            name={
              step.round
                ? t("{id} (round {round})", "{id} ({round}번째)", {
                    id: step.id,
                    round: step.round,
                  })
                : step.id
            }
            item={item}
            test={run.test}
            disabled={disabled}
            resolve={(again) =>
              update({ action: "resolve", itemId: item.id, ...(again && { again }) }, {})
            }
          />
        )),
      )}
      <ErrorLine
        failed={t("Couldn't update the workflow.", "워크플로우를 갱신하지 못했어요.")}
        error={problem}
      />
    </section>
  );
}

export function SavedWorkflow({
  id,
  org,
  thread,
  projectId,
}: { id: string; org: string; thread: string; projectId: string }) {
  const t = useText();
  const load = useCallback(() => readFlow(thread, { id, org }), [id, org, thread]);
  return (
    <SavedFlow
      load={load}
      ask={(step) =>
        requestFromUi({
          projectId,
          sessionId: thread,
          text: t("Fix step {step} of the workflow: ", "워크플로우의 {step} 단계를 고쳐 줘: ", {
            step,
          }),
        })
      }
    />
  );
}
