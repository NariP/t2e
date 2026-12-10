import { invoke } from "@tauri-apps/api/core";
import { type ReactNode, useEffect, useState } from "react";
import { z } from "zod";
import { Button } from "../../components/ui/button";
import { attempt, attemptSync } from "../../lib/attempt";
import { TelegramAccount } from "../artifacts/TelegramAccount";
import { library } from "../artifacts/client";
import { dateKey, periodRange } from "../journal/period";
import { isPanel } from "../workbench/panels";
import { mutate, query } from "../workspace/api";
import { SavedReference, type Scope } from "./References";
import { schemas } from "./catalog";
const id = z.string().trim().min(1).max(200);
const str = z.string().max(600);
const ref = z.strictObject({ id });
const git = z.object({
  op: id,
  result: id,
  state: z.object({
    branch: id,
    base: id,
    ahead: z.number().int().nonnegative().nullish(),
    behind: z.number().int().nonnegative().nullish(),
    head: str.nullish(),
    conflicts: z.array(str).max(500).nullish(),
  }),
});
const stack = z.object({
  branch: id,
  root: id,
  prs: z
    .array(
      z.object({
        number: z.number().int().positive(),
        head: id,
        base: id,
        title: str.nullish(),
        state: str.nullish(),
        ci: str.nullish(),
        review: str.nullish(),
      }),
    )
    .max(40),
});
const review = z.object({
  verdict: z.enum(["pass", "fix"]),
  summary: str.optional(),
  title: str.optional(),
  design: id,
  review: id,
  round: z.number().int().min(1).max(9).optional(),
  issues: z
    .array(z.object({ text: str, where: str.optional() }))
    .max(12)
    .default([]),
});
const nextAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("reply"), label: id, prompt: z.string().min(1).max(4000) }),
  z.object({ type: z.literal("open"), label: id, panel: id.optional(), target: id.optional() }),
  z.object({
    type: z.literal("bot_run"),
    label: id,
    prompt: z.string().min(1).max(4000),
    botId: id,
    projectId: id,
  }),
]);
import { type ResponseType, names } from "./response-types";
function invalid(source: string) {
  return (
    <details data-invalid-card="">
      <summary>Invalid response card</summary>
      <pre>{source.slice(0, 20000)}</pre>
    </details>
  );
}
function Diagram({ source }: { source: string }) {
  const plain = source.replace(/<br\s*\/?>/gi, " ");
  if (
    source.length > 20000 ||
    source.split("\n").length > 250 ||
    /%%\s*\{|^\s*---|\bclick\s|<\/?[a-z]|(?:https?|javascript|data):|@\{|\burl\s*\(|@import|^\s*(?:style|classDef|linkStyle)\s/im.test(
      plain,
    ) ||
    !/^\s*(?:flowchart|graph|sequenceDiagram|stateDiagram-v2|classDiagram|erDiagram|gantt|pie|mindmap|timeline)\b/.test(
      plain,
    )
  )
    return invalid(source);
  return (
    <>
      <iframe
        key={source}
        title="Diagram"
        sandbox="allow-scripts"
        src="/diagrams/index.html"
        onLoad={(e) =>
          e.currentTarget.contentWindow?.postMessage({ type: "t2e-diagram", source }, "*")
        }
      />
      <details>
        <summary>Diagram source</summary>
        <pre>{source}</pre>
      </details>
    </>
  );
}
type Props = {
  kind: ResponseType;
  source: string;
  scope: Scope;
  thread?: string;
  bot?: string;
  message?: number;
  options?: { runner: string; model: string; effort: string | null };
  onDraft?: (s: string) => void;
};
function RemoteCard({ load }: { load: () => Promise<ReactNode> }) {
  const [result, show] = useState<ReactNode>(null);
  useEffect(() => {
    let live = true;
    show(null);
    void load().then(
      (value) => {
        if (live) show(value);
      },
      () => {
        if (live) show(<p>Record unavailable in this conversation.</p>);
      },
    );
    return () => {
      live = false;
    };
  }, [load]);
  return <>{result ?? <output>Loading saved record…</output>}</>;
}
type Row = { id: number; title: string; day: string; kind: string; org: string };
type Flow = {
  id: string;
  state: string;
  draft: { title: string };
  steps: { title: string; state: string; branch?: string; result?: string }[];
};
function records(items: ReactNode[]) {
  return items.length ? <ul>{items}</ul> : <p>No matching saved records.</p>;
}
function TaskChoice({ card, index, label }: { card: Props; index: number; label: string }) {
  const [busy, work] = useState(false);
  const [status, report] = useState("");
  const [done, finish] = useState(false);
  const [child, setChild] = useState("");
  async function run() {
    if (!card.thread || !card.message || !card.options || busy || done) return;
    work(true);
    await attempt(
      async () => {
        let task = child;
        if (!task) {
          const target = await mutate<{
            id: string;
            request: string;
            prompt: string;
            state: string;
          }>({
            kind: "cardTask",
            thread: card.thread,
            message: card.message,
            source: card.source,
            option: index,
          });
          task = target.id;
          if (target.state === "ready") {
            await invoke("workspace_run", {
              request: { id: task, request: target.request, text: target.prompt },
              options: card.options,
            });
          }
          setChild(task);
        }
        const links = await query<{ child: string; state: string }[]>({
          kind: "relations",
          id: task,
        });
        const state = links.find((link) => link.child === task)?.state;
        if (!state) throw Error("Task unavailable");
        const labels: Record<string, string> = {
          done: "Task completed",
          archived: "Task completed",
          failed: "Task failed",
          cancelled: "Task cancelled",
        };
        report(labels[state] ?? "Task is waiting");
        finish(Object.hasOwn(labels, state));
      },
      async (e) => {
        report(String(e));
      },
      async () => {
        work(false);
      },
    );
  }
  return (
    <>
      <Button disabled={busy || done || !card.onDraft} onClick={() => void run()}>
        {child && !done ? "Check task status" : label}
      </Button>
      {status && <output>{status}</output>}
    </>
  );
}
function body(card: Props): ReactNode {
  const { kind, source, scope, thread, bot, onDraft } = card;
  if (kind === "diagram") return <Diagram source={source} />;
  if (source.length > 20000) throw Error();
  const value = JSON.parse(source);
  switch (kind) {
    case "git": {
      const c = git.parse(value);
      return (
        <>
          <strong>
            {c.op} · {c.result}
          </strong>
          <div>
            {c.state.branch} → {c.state.base}
          </div>
          <div>
            ↑ {c.state.ahead ?? 0} · ↓ {c.state.behind ?? 0} {c.state.head}
          </div>
          {c.state.conflicts?.map((p) => (
            <code key={p}>{p} </code>
          ))}
        </>
      );
    }
    case "pr-stack": {
      const c = stack.parse(value);
      return (
        <>
          <p>
            {c.root} → {c.branch}
          </p>
          {records(
            c.prs.map((p) => (
              <li key={p.number}>
                #{p.number} {p.title} · {p.base} → {p.head} · {p.state} {p.review} {p.ci}
              </li>
            )),
          )}
        </>
      );
    }
    case "review": {
      const c = review.parse(value);
      return (
        <>
          <strong>{c.title || c.verdict}</strong>
          <p>{c.summary}</p>
          {records(
            c.issues.map((i, n) => (
              <li key={`${n}-${i.text}`}>
                {i.text} {i.where}
              </li>
            )),
          )}
        </>
      );
    }
    case "next": {
      const options = z
        .array(nextAction)
        .min(1)
        .max(3)
        .parse(Array.isArray(value) ? value : value.options);
      return (
        <>
          {options.map((o, i) => {
            if (o.type === "reply")
              return (
                <Button
                  key={`${i}-${o.label}`}
                  disabled={!onDraft}
                  onClick={() => onDraft?.(o.prompt)}
                >
                  {o.label}
                </Button>
              );
            if (o.type === "open") {
              const panel = o.panel ?? o.target;
              if (!isPanel(panel) || !thread) return null;
              return (
                <Button
                  key={`${i}-${o.label}`}
                  onClick={() =>
                    window.dispatchEvent(
                      new CustomEvent("t2e:workbench", { detail: { scope: thread, id: panel } }),
                    )
                  }
                >
                  {o.label}
                </Button>
              );
            }
            if (!scope.organization || !onDraft) return null;
            return (
              <RemoteCard
                key={`${i}-${o.label}`}
                load={async () => {
                  const [bots, projects] = await Promise.all([
                    query<{ id: string; org: string; name: string }[]>({ kind: "bots" }),
                    query<{ id: string; org: string; name: string }[]>({ kind: "projects" }),
                  ]);
                  const owner = bots.find((b) => b.id === o.botId && b.org === scope.organization);
                  const project = projects.find(
                    (p) => p.id === o.projectId && p.org === scope.organization,
                  );
                  return owner && project ? (
                    <TaskChoice card={card} index={i} label={o.label} />
                  ) : null;
                }}
              />
            );
          })}
        </>
      );
    }
    case "bot":
    case "bot-tasks":
    case "routine":
    case "handoff": {
      const props =
        kind === "handoff"
          ? { id: z.strictObject({ botId: id }).parse(value).botId }
          : ref.parse(value);
      const type = kind === "routine" ? "Routine" : kind === "bot-tasks" ? "BotTasks" : "Bot";
      return <SavedReference scope={scope} node={{ id: props.id, type, props, children: [] }} />;
    }
    case "plan":
    case "flow": {
      const plan = kind === "plan" ? z.strictObject({ botId: id, planId: id }).parse(value) : null;
      const target = plan?.planId ?? ref.parse(value).id;
      if (!thread || !bot || !scope.organization || (plan && plan.botId !== bot))
        return <p>Record unavailable in this conversation.</p>;
      return (
        <RemoteCard
          load={async () => {
            const snap = await invoke<{ flows: Flow[] }>("bot_flow", {
              thread,
              action: { op: "list" },
            });
            const f = snap.flows.find((v) => v.id === target);
            return f ? (
              <>
                <strong>{f.draft.title}</strong> · {f.state}
                {records(
                  f.steps.map((s, i) => (
                    <li key={`${i}-${s.title}`}>
                      {s.title} · {s.state} {s.branch} {s.result}
                    </li>
                  )),
                )}
              </>
            ) : (
              <p>No matching saved records.</p>
            );
          }}
        />
      );
    }
    case "journal": {
      const filter = schemas.TodoBoard.parse(value);
      if (!scope.organization) return <p>Choose an organization.</p>;
      return (
        <RemoteCard
          load={async () =>
            records(
              (
                await query<Row[]>({
                  kind: "entries",
                  org: scope.organization,
                  project: scope.project ?? null,
                  tag: filter.tag ?? "",
                  ...periodRange(filter.date ?? dateKey(), filter.period),
                })
              )
                .filter((r) => r.org === scope.organization)
                .map((r) => (
                  <li key={r.id}>
                    {r.day} · {r.title}
                  </li>
                )),
            )
          }
        />
      );
    }
    case "saved": {
      const filter = z.strictObject({ id: z.number().int().positive().optional() }).parse(value);
      if (!scope.organization) return <p>Choose an organization.</p>;
      return (
        <RemoteCard
          load={async () =>
            records(
              (
                await invoke<{ id: number; text: string; done: boolean }[]>("today_control", {
                  organization: scope.organization,
                  action: { kind: "drafts" },
                })
              )
                .filter((r) => filter.id === undefined || r.id === filter.id)
                .map((r) => (
                  <li key={r.id}>
                    {r.text} · {r.done ? "Completed" : "Draft"}
                  </li>
                )),
            )
          }
        />
      );
    }
    case "suggestion": {
      const { id: target } = ref.parse(value);
      return scope.organization && onDraft ? (
        <Button onClick={() => onDraft(`/suggestion ${target}`)}>Open suggestion {target}</Button>
      ) : null;
    }
    case "telegram": {
      const { org } = z.strictObject({ org: id }).parse(value);
      if (org !== scope.organization) return <p>Choose the matching organization.</p>;
      return (
        <RemoteCard
          load={async () => {
            const connector = (
              await library.list({ organization: org, project: scope.project })
            ).find((a) => a.bundle.manifest.provider === "telegram");
            return connector && onDraft ? (
              <TelegramAccount item={connector} organization={org} />
            ) : (
              <p>Telegram connection unavailable.</p>
            );
          }}
        />
      );
    }
  }
}
export function ResponseCard(props: Props) {
  return (
    <section aria-label={names[props.kind]} className="response-card">
      <header>
        <strong>{names[props.kind]}</strong>
      </header>
      {attemptSync(
        () => body(props),
        () => invalid(props.source),
      )}
    </section>
  );
}
