import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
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
  useEffect(() => {
    let live = true;
    const read = () => {
      const seq = ++generation.current;
      invoke<Snapshot>("bot_flow", { thread, action: { op: "list" } }).then(
        (value) => {
          if (live && seq === generation.current) setSnapshot(value);
        },
        (e) => {
          if (live && seq === generation.current) setError(String(e));
        },
      );
    };
    read();
    const timer = busy ? setInterval(read, 1000) : undefined;
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [thread, busy]);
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
        setError(String(e));
      },
      async () => {
        lock.current = false;
        setBusy(false);
      },
    );
  }
  return (
    <section aria-label="Bot plans and flows">
      <h3>Plans and flows</h3>
      {!selectedFlow && !readOnly && (
        <>
          <Label>
            Flow title <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Label>
          <Label>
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
              <h4>{f.draft.title}</h4>
              <p>
                {f.state === "done" ? "Flow completed" : f.state} ·{" "}
                {f.steps.filter((s) => s.state === "done").length}/{f.steps.length}
              </p>
              <ol>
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
                    {s.result && <p>{s.result}</p>}
                    {s.answer && <span> · {s.answer}</span>}
                    {s.child && s.project && (
                      <Button
                        variant="ghost"
                        onClick={() => onOpen(s.project as string, s.child as string)}
                      >
                        Open task · {s.title}
                      </Button>
                    )}
                    {s.error && <p role="alert">{s.error}</p>}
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
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
