import { attempt } from "@/lib/attempt";
import { refreshBots, scopeProjects, useBotView, useBots, useSyncedProjects } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { readStored, writeStored } from "@/lib/stored";
import { call, remoteWorkspace } from "@/lib/workspace";
import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import { z } from "zod";
import { BotTaskBoard } from "../bot-task-board";
import { Button } from "../ui/button";
import { type PanelId, useWorkbench } from "../workbench";
import "../bots.css";
const label = z.string().trim().min(1).max(80);
const prompt = z.string().trim().min(1).max(20000);
const option = z.discriminatedUnion("type", [
  z.object({ type: z.literal("reply"), label, prompt }),
  z.object({
    type: z.literal("bot_run"),
    label,
    botId: z.string().min(1).max(100),
    projectId: z.string().min(1).max(200),
    prompt,
    sessionId: z.string().min(1).max(100).optional(),
    parentId: z.string().min(1).max(100).optional(),
    tier: z.enum(["design", "build", "review"]).optional(),
  }),
  z.object({
    type: z.literal("open"),
    label,
    panel: z.string().max(40).optional(),
    target: z.string().max(40).optional(),
  }),
]);
export const nextSchema = z.preprocess(
  (value) => (Array.isArray(value) ? { options: value } : value),
  z.object({ options: z.array(option).min(1).max(3) }),
);
type Option = z.infer<typeof option>;
const panels: PanelId[] = [
  "journal",
  "todo",
  "weather",
  "deployments",
  "usage",
  "agents",
  "memory",
  "artifacts",
  "settings",
  "skills",
  "review",
  "changes",
];
const key = (sessionId: string, messageId: string) => `t2e.next-choice:${sessionId}:${messageId}`;
function readTask(k: string) {
  return readStored(`${k}:task`) || "";
}
function readChoice(k: string) {
  const v = readStored(k);
  return v === null ? null : Number(v);
}
export function ChatNext({
  options,
  sessionId,
  messageId,
  canExecute,
}: { options: Option[]; sessionId: string; messageId: string; canExecute: boolean }) {
  const bots = useBots();
  const projects = useSyncedProjects();
  const { open } = useWorkbench();
  const storage = key(sessionId, messageId);
  const [chosen, setChosen] = useState(() => (messageId ? readChoice(storage) : null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [task, setTask] = useState(() => (messageId ? readTask(storage) : ""));
  const picked = options[chosen ?? -1];
  const work = useBotView(task && picked?.type === "bot_run" ? picked.botId : "");
  const valid = useMemo(
    () =>
      options
        .map((o, index) => ({ o, index }))
        .filter(({ o }) => {
          if (o.type === "reply") return !!sessionId;
          if (o.type === "open") {
            const panel = o.panel || o.target;
            return !remoteWorkspace && (panel === "routines" || panels.includes(panel as PanelId));
          }
          const bot = bots.find((b) => b.id === o.botId);
          return (
            !!bot &&
            bot.status === "active" &&
            scopeProjects(bot, projects).some((p) => p.id === o.projectId)
          );
        }),
    [options, bots, projects, sessionId],
  );
  if (!valid.length) return null;
  async function pick(o: Option, index: number) {
    if (busy || chosen !== null || !canExecute) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        if (o.type === "reply")
          await call("submit_followup", {
            sessionId,
            clientMessageId: crypto.randomUUID(),
            prompt: o.prompt,
            attachments: [],
            immediate: false,
          });
        else if (o.type === "bot_run") {
          const r = await call<{ sessionId?: string }>("bot_control", {
            projectId: "",
            operation: "run",
            input: {
              id: o.botId,
              projectId: o.projectId,
              prompt: o.prompt,
              requestId: crypto.randomUUID(),
              ...(o.sessionId ? { sessionId: o.sessionId } : {}),
              ...(o.parentId ? { parentId: o.parentId } : {}),
              ...(o.tier ? { tier: o.tier } : {}),
            },
          });
          if (r?.sessionId) {
            setTask(r.sessionId);
            writeStored(`${storage}:task`, r.sessionId);
          }
        } else {
          const panel = o.panel || o.target || "";
          if (panel === "routines") signals.openRoutine.send({});
          else open(panel as PanelId);
        }
        setChosen(index);
        writeStored(storage, String(index));
        refreshBots();
      },
      (e) => {
        setError(errorMessage(e, "다음 행동을 실행하지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <fieldset data-block="div" className="chat-next" aria-label="이어서 할 일">
      {valid.map(({ o, index }) => (
        <Button
          key={index}
          type="button"
          size="sm"
          variant={chosen === index ? "default" : "outline"}
          disabled={!canExecute || busy || chosen !== null}
          onClick={() => void pick(o, index)}
        >
          {chosen === index && <Check size={14} />}
          {o.label}
        </Button>
      ))}
      {chosen !== null && !task && <small>선택함</small>}
      {task &&
        (() => {
          const bot = work.bot;
          return bot ? (
            <div className="chat-next-task">
              <BotTaskBoard
                bot={bot}
                sessions={work.sessions}
                projects={projects}
                only={[task]}
                empty="맡겼어요. 작업 대화를 여는 중…"
                onOpen={(s) => openCaptureSource({ sessionId: s.id, messageId: "" })}
              />
            </div>
          ) : null;
        })()}
      {error && (
        <p role="alert" className="chat-block-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}
