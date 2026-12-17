import { attempt } from "@/lib/attempt";
import { useVisibleInterval } from "@/lib/use-event";
import { call } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import {
  AutoSwitch,
  type Output,
  OutputThumb,
  type Result,
  Results,
  lines,
} from "./workflow-parts";

type CheckItem = { id: string; thumbnail?: Output };
export type Risk = { id: string; tool: string };
type Choice = "accept" | "redo" | "skip";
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
  steps: {
    id: string;
    items: {
      id: string;
      error?: string;
      uncertain?: boolean;
      reason?: string;
      plan?: { tool: string; input: unknown };
      result?: unknown;
    }[];
  }[];
  results?: Result[];
};
const watching = new Set(["running", "check", "approval", "failed", "uncertain"]);
const states: Record<string, string> = {
  running: "실행 중",
  check: "확인 대기",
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

function ChoiceItem({
  item,
  position,
  thread,
  projectId,
  value,
  choose,
  disabled,
}: {
  item: CheckItem;
  position: number;
  thread: string;
  projectId: string;
  value?: Choice;
  choose: (choice: Choice) => void;
  disabled: boolean;
}) {
  const thumb = item.thumbnail;
  const choices: [Choice, string][] = [
    ["accept", "맞음"],
    ["redo", "다시"],
    ["skip", "빼기"],
  ];
  return (
    <li className="flex flex-wrap items-center gap-2">
      {thumb ? (
        <OutputThumb id={item.id} file={thumb} thread={thread} projectId={projectId} />
      ) : (
        <span>{position}번</span>
      )}
      {choices.map(([choice, label]) => (
        <Button
          key={choice}
          size="sm"
          variant={value === choice ? "default" : "outline"}
          aria-pressed={value === choice}
          disabled={disabled}
          onClick={() => choose(choice)}
        >
          {label}
        </Button>
      ))}
    </li>
  );
}

function CheckPanel({
  run,
  thread,
  projectId,
  disabled,
  answer,
}: {
  run: Run;
  thread: string;
  projectId: string;
  disabled: boolean;
  answer: (picks: Record<string, Choice>) => void;
}) {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const complete = run.items.every((item) => choices[item.id]);
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label="확인할 항목" className="m-0 flex list-none flex-col gap-2 p-0">
        {run.items.map((item, index) => (
          <ChoiceItem
            key={item.id}
            item={item}
            position={index + 1}
            projectId={projectId}
            thread={thread}
            value={choices[item.id]}
            disabled={disabled}
            choose={(choice) => setChoices((old) => ({ ...old, [item.id]: choice }))}
          />
        ))}
      </ul>
      <Button
        size="sm"
        className="self-start"
        disabled={disabled || !complete}
        onClick={() =>
          answer(
            Object.fromEntries(
              run.items.flatMap((item) => {
                const choice = choices[item.id];
                return choice ? [[item.id, choice]] : [];
              }),
            ),
          )
        }
      >
        선택 저장
      </Button>
    </div>
  );
}

function Approvals({
  rows,
  disabled,
  approve,
}: { rows: Run["approvals"]; disabled: boolean; approve: (ids: string[]) => void }) {
  return (
    <>
      {rows.map(({ id, review }) => (
        <div key={id}>
          <strong>{review.title}</strong>
          <pre className="my-1 whitespace-pre-wrap font-sans">{lines(review.details)}</pre>
          <Button size="sm" disabled={disabled} onClick={() => approve([id])}>
            승인
          </Button>
        </div>
      ))}
      {rows.length > 1 && (
        <Button
          size="sm"
          className="self-start"
          disabled={disabled}
          onClick={() => approve(rows.map(({ id }) => id))}
        >
          {rows.length}개 모두 승인
        </Button>
      )}
    </>
  );
}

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
      <strong>
        {run.title}
        {run.test ? " · 시험" : ""}
      </strong>
      <output className="text-muted-foreground">
        {states[run.state] ?? run.state} · {run.completed}/{run.total} 단계
        {run.step && <> · {run.step}</>}
        {run.itemsTotal > 0 && (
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
      <Approvals
        rows={run.approvals}
        disabled={disabled}
        approve={(items) => update({ action: "approve", items }, { state: "running" })}
      />
      {run.state === "done" && !!run.results?.length && (
        <Results rows={run.results} thread={thread} projectId={projectId} />
      )}
      {run.steps.map((step) =>
        step.items.map((item) => {
          if (item.uncertain)
            return (
              <div key={item.id} className="flex flex-wrap items-center gap-2">
                <span>{step.id} · 응답을 받지 못했어요. 됐는지 봐 주세요</span>
                {item.reason && <small className="text-muted-foreground">{item.reason}</small>}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => update({ action: "resolve", itemId: item.id }, {})}
                >
                  됐어요
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => update({ action: "resolve", itemId: item.id, again: true }, {})}
                >
                  다시 하기
                </Button>
              </div>
            );
          if (item.error)
            return (
              <p key={item.id}>
                {step.id} · {item.error}
              </p>
            );
          if (item.plan)
            return (
              <p key={item.id}>
                {step.id} · 건너뜀 · {item.plan.tool} {lines(item.plan.input)}
              </p>
            );
          if (run.test && item.result)
            return (
              <p key={item.id}>
                {step.id} · {lines(item.result)}
              </p>
            );
          return null;
        }),
      )}
      <ErrorLine failed="워크플로우를 갱신하지 못했어요." error={problem} />
    </section>
  );
}
