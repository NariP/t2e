import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-text";
import { onChangeEventsReady, useHostEvent } from "@/lib/host-events";
import { signals } from "@/lib/signals";
import { useInterval } from "@/lib/use-event";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { attempt } from "../attempt";
import { useText } from "../organizations/language";
import type { Project } from "./api";
type Step = {
  attempts?: number;
  after?: string[];
  id?: string;
  kind: "user" | "decision" | "work" | "design" | "review";
  title: string;
  project?: string;
  branch?: string;
  base?: string;
  result?: string;
  state: string;
  choices: string[];
  child?: string;
  answer?: string;
  error?: string;
};
type Flow = {
  current?: number;
  id: string;
  rev: number;
  state: string;
  draft: { title: string };
  steps: Step[];
};
type Snapshot = { flows: Flow[]; templates: { id: string; title: string }[] };
const FLOW_STATE: Record<string, [string, string]> = {
  draft: ["Draft", "초안"],
  running: ["Running", "진행 중"],
  waiting: ["Waiting", "기다리는 중"],
  failed: ["Failed", "실패"],
  done: ["Flow completed", "플로우 완료"],
  cancelled: ["Cancelled", "취소됨"],
};
const STEP_STATE: Record<string, [string, string]> = {
  pending: ["Not started", "시작 전"],
  running: ["Running", "진행 중"],
  done: ["Done", "끝남"],
  failed: ["Failed", "실패"],
};
export function BotFlows({
  thread,
  projects,
  options,
  onOpen,
  onChange,
  selectedFlow,
  readOnly = false,
}: {
  thread: string;
  selectedFlow?: string;
  readOnly?: boolean;
  projects: Pick<Project, "id" | "name">[];
  options: { runner: string; model: string; effort: string | null };
  onOpen: (project: string, thread: string) => void;
  onChange: () => Promise<void>;
}) {
  const t = useText();
  const named = (table: Record<string, [string, string]>, key: string) =>
    table[key] ? t(...table[key]) : key;
  const [snapshot, setSnapshot] = useState<Snapshot>({ flows: [], templates: [] });
  const [title, setTitle] = useState("");
  const [draft, setDraft] = useState(() =>
    JSON.stringify([{ kind: "work", title: "", project: projects[0]?.id ?? "" }], null, 2),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const generation = useRef(0);
  const reload = () => {
    const seq = ++generation.current;
    invoke<Snapshot>("bot_flow", { thread, action: { op: "list" } }).then(
      (value) => {
        if (seq === generation.current) setSnapshot(value);
      },
      (e) => {
        if (seq === generation.current) setError(errorMessage(e, "플로우를 불러오지 못했어요."));
      },
    );
  };
  const read = useEffectEvent((_thread: string, _busy: boolean) => reload());
  useEffect(() => {
    read(thread, busy);
    return () => {
      generation.current++;
    };
  }, [thread, busy]);
  const [heard, setHeard] = useState(false);
  useEffect(() => {
    if (!busy) return;
    return onChangeEventsReady(() => setHeard(true));
  }, [busy]);
  useHostEvent("t2e:jobs", reload);
  useHostEvent(
    "t2e:workspace-changed",
    () => {
      setHeard(true);
      reload();
    },
    busy,
  );
  useInterval(reload, 1000, busy && !heard);
  signals.workspaceChange.useOn(reload);
  async function act(action: () => Record<string, unknown>) {
    if (readOnly || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const next = await invoke<Snapshot>("bot_flow", { thread, action: action() });
        generation.current++;
        setSnapshot(next);
        await onChange();
      },
      async (e) => {
        setError(errorMessage(e, "플로우를 처리하지 못했어요."));
      },
      async () => {
        lock.current = false;
        setBusy(false);
      },
    );
  }
  return (
    <section aria-label={t("Bot plans and flows", "봇 계획과 플로우")}>
      <h3 className="text-sm font-semibold">{t("Plans and flows", "계획과 플로우")}</h3>
      {!selectedFlow && !readOnly && (
        <>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("Flow title", "플로우 이름")}{" "}
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Label>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("Flow steps", "플로우 단계")}{" "}
            <Textarea rows={6} value={draft} onChange={(e) => setDraft(e.target.value)} />
          </Label>
          <p>
            {t(
              "Give steps an id. Steps with the same after list run together. Omit after for sequential work.",
              "단계마다 id를 정하세요. after에 같은 선행 단계 목록을 넣으면 함께 실행돼요. 생략하면 순서대로 실행돼요.",
            )}
          </p>
          <div>
            {t(
              "Use work, design, decision or user steps. Project IDs",
              "work, design, decision, user 단계를 쓸 수 있어요. 프로젝트 ID",
            )}
            {projects.length
              ? `: ${projects.map((p) => `${p.name} · ${p.id}`).join(", ")}`
              : t(
                  " are available after connecting a project.",
                  "는 프로젝트를 연결하면 볼 수 있어요.",
                )}
          </div>
          <Button
            disabled={busy || !title.trim()}
            onClick={() =>
              void act(() => ({
                op: "propose",
                id: crypto.randomUUID(),
                draft: { title, steps: JSON.parse(draft) },
                options,
              }))
            }
          >
            {t("Propose flow", "플로우 제안")}
          </Button>
          {snapshot.templates.map((saved) => (
            <Button
              key={saved.id}
              disabled={busy || readOnly}
              variant="outline"
              onClick={() =>
                void act(() => ({
                  op: "useTemplate",
                  id: crypto.randomUUID(),
                  source: saved.id,
                  options,
                }))
              }
            >
              {t("Use template", "템플릿으로 만들기")} · {saved.title}
            </Button>
          ))}
        </>
      )}
      {snapshot.flows
        .filter((f) => !selectedFlow || f.id === selectedFlow)
        .map((f) => {
          const step = f.steps[f.current ?? -1] ?? f.steps.find((s) => s.state !== "done");
          const fire = (op: string, extra?: Record<string, unknown>) =>
            void act(() => ({ op, id: f.id, rev: f.rev, ...extra }));
          const asking = f.state === "waiting" && step?.state === "running" && !!step.child;
          return (
            <article key={f.id}>
              <h4 className="text-sm font-semibold">{f.draft.title}</h4>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {named(FLOW_STATE, f.state)} · {f.steps.filter((s) => s.state === "done").length}/
                {f.steps.length}
              </p>
              <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[13px]">
                {f.steps.map((s, i) => (
                  <li key={`${i}-${s.title}`}>
                    {s.id && <code>{s.id} · </code>}
                    {s.title} ·{" "}
                    {asking && s === step
                      ? t("Waiting for your answer", "답을 기다리는 중")
                      : named(STEP_STATE, s.state)}
                    {!!s.after?.length && (
                      <small>
                        {" "}
                        · {t("After", "선행")} {s.after.join(", ")}
                      </small>
                    )}
                    {(s.attempts ?? 0) > 1 && (
                      <small>
                        {" "}
                        · {s.attempts}
                        {t(" attempts", "회 시도")}
                      </small>
                    )}
                    {s.branch && (
                      <code>
                        {" "}
                        {s.base ? `${s.base} → ` : ""}
                        {s.branch}
                      </code>
                    )}
                    {s.result && (
                      <p className="text-[13px] leading-relaxed text-muted-foreground">
                        {s.result}
                      </p>
                    )}
                    {s.answer && <span> · {s.answer}</span>}
                    {s.child && s.project && (
                      <Button
                        variant="ghost"
                        onClick={() => onOpen(s.project as string, s.child as string)}
                      >
                        {t("Open task", "작업 대화 열기")} · {s.title}
                      </Button>
                    )}
                    {s.error && (
                      <p role="alert" className="text-[13px] text-destructive">
                        {s.error}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
              {f.state === "draft" && (
                <Button disabled={busy || readOnly} onClick={() => fire("approve")}>
                  {t("Approve flow", "플로우 승인")}
                </Button>
              )}
              {f.state === "waiting" &&
                step?.kind === "decision" &&
                step.choices.map((c) => (
                  <Button
                    key={c}
                    disabled={busy || readOnly}
                    onClick={() => fire("answer", { choice: c })}
                  >
                    {c}
                  </Button>
                ))}
              {f.state === "waiting" && step?.kind === "user" && (
                <Button disabled={busy || readOnly} onClick={() => fire("complete")}>
                  {t("Mark my step complete", "내 할 일 완료")}
                </Button>
              )}
              {asking && (
                <>
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    {t(
                      "The task is waiting for your answer. Answer in the task, then continue.",
                      "작업 대화가 답을 기다리고 있어요. 작업 대화에서 답한 뒤 이어 하기를 눌러 주세요.",
                    )}
                  </p>
                  <Button disabled={busy || readOnly} onClick={() => fire("resume")}>
                    {t("Continue", "이어 하기")}
                  </Button>
                </>
              )}
              {f.state === "failed" && (step?.attempts ?? 0) < 3 && (
                <Button disabled={busy || readOnly} onClick={() => fire("retry")}>
                  {t("Retry failed step", "실패한 단계 다시 시도")}
                </Button>
              )}
              {f.state === "running" && (
                <Button disabled={busy || readOnly} onClick={() => fire("resume")}>
                  {t("Check interrupted step", "중단된 단계 확인")}
                </Button>
              )}
              {["draft", "waiting", "failed"].includes(f.state) && (
                <Button variant="ghost" disabled={busy || readOnly} onClick={() => fire("cancel")}>
                  {t("Cancel flow", "플로우 취소")}
                </Button>
              )}
              {f.state === "done" && (
                <Button disabled={busy || readOnly} onClick={() => fire("template")}>
                  {t("Save flow template", "템플릿으로 저장")}
                </Button>
              )}
            </article>
          );
        })}
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
