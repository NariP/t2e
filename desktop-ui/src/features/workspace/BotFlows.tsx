import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { useInterval } from "@/lib/use-event";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { attempt } from "../attempt";
import type { Project } from "./api";
type Step = {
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
type Flow = { id: string; rev: number; state: string; draft: { title: string }; steps: Step[] };
type Snapshot = { flows: Flow[]; templates: { id: string; title: string }[] };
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
  useInterval(reload, 1000, busy);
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
    <section aria-label="Bot plans and flows">
      <h3 className="text-sm font-semibold">Plans and flows</h3>
      {!selectedFlow && !readOnly && (
        <>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            Flow title <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Label>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            Flow steps{" "}
            <Textarea rows={6} value={draft} onChange={(e) => setDraft(e.target.value)} />
          </Label>
          <div>
            Use work, design, decision or user steps. Project IDs
            {projects.length
              ? `: ${projects.map((p) => `${p.name} · ${p.id}`).join(", ")}`
              : " are available after connecting a project."}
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
            Propose flow
          </Button>
          {snapshot.templates.map((t) => (
            <Button
              key={t.id}
              disabled={busy || readOnly}
              variant="outline"
              onClick={() =>
                void act(() => ({
                  op: "useTemplate",
                  id: crypto.randomUUID(),
                  source: t.id,
                  options,
                }))
              }
            >
              Use template · {t.title}
            </Button>
          ))}
        </>
      )}
      {snapshot.flows
        .filter((f) => !selectedFlow || f.id === selectedFlow)
        .map((f) => {
          const step = f.steps.find((s) => s.state !== "done");
          const fire = (op: string, extra?: Record<string, unknown>) =>
            void act(() => ({ op, id: f.id, rev: f.rev, ...extra }));
          return (
            <article key={f.id}>
              <h4 className="text-sm font-semibold">{f.draft.title}</h4>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {f.state === "done" ? "Flow completed" : f.state} ·{" "}
                {f.steps.filter((s) => s.state === "done").length}/{f.steps.length}
              </p>
              <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[13px]">
                {f.steps.map((s, i) => (
                  <li key={`${i}-${s.title}`}>
                    {s.title} · {s.state}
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
                        Open task · {s.title}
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
                  Approve flow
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
                  Mark my step complete
                </Button>
              )}
              {f.state === "failed" && (
                <Button disabled={busy || readOnly} onClick={() => fire("retry")}>
                  Retry failed step
                </Button>
              )}
              {f.state === "running" && (
                <Button disabled={busy || readOnly} onClick={() => fire("resume")}>
                  Check interrupted step
                </Button>
              )}
              {["draft", "waiting", "failed"].includes(f.state) && (
                <Button variant="ghost" disabled={busy || readOnly} onClick={() => fire("cancel")}>
                  Cancel flow
                </Button>
              )}
              {f.state === "done" && (
                <Button disabled={busy || readOnly} onClick={() => fire("template")}>
                  Save flow template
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
