import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { scopeProjects, useBotView, useBots, useSyncedProjects } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { signals } from "@/lib/signals";
import { useStored } from "@/lib/stored";
import { Check } from "lucide-react";
import { useId, useState } from "react";
import { type Option, readChoice, sendChoices, useSending } from "./next-actions";
export { nextSchema } from "./next-actions";
import { BotTaskBoard } from "../bot-task-board";
import { Button } from "../ui/button";
import { type PanelId, useWorkbench } from "../workbench";
import "../bots.css";
const panels: PanelId[] = [
  "journal",
  "todo",
  "weather",
  "deployments",
  "usage",
  "memory",
  "artifacts",
  "settings",
  "skills",
  "review",
  "changes",
];

function Tasks({ botId, ids }: { botId: string; ids: string[] }) {
  const t = useText();
  const work = useBotView(botId);
  const projects = useSyncedProjects();
  if (!work.bot) return null;
  return (
    <div className="chat-next-task">
      <BotTaskBoard
        bot={work.bot}
        sessions={work.sessions}
        projects={projects}
        only={ids}
        empty={t("Assigned. Opening the task chat…", "맡겼어요. 작업 대화를 여는 중…")}
        onOpen={(s) => openCaptureSource({ sessionId: s.id, messageId: "" })}
      />
    </div>
  );
}

type Props = {
  options: Option[];
  sessionId: string;
  messageId: string;
  canExecute: boolean;
  exclusive?: boolean;
};
export function ChatNext(props: Props) {
  const id = useId();
  const storage = `t2e.next-choice:${props.sessionId}:${props.messageId || id}`;
  return <Choices key={storage} {...props} storage={storage} />;
}

function Choices({
  options,
  sessionId,
  canExecute,
  exclusive,
  storage,
}: Props & { storage: string }) {
  const t = useText();
  const bots = useBots();
  const projects = useSyncedProjects();
  const { open } = useWorkbench();
  const [raw] = useStored(storage);
  const choice = readChoice(storage, raw);
  const progress = useSending((state) => state[storage]);
  const [selected, setSelected] = useState<number[]>([]);
  const [error, setError] = useState("");
  const valid = options
    .map((o, index) => ({ o, index }))
    .filter(({ o, index }) => {
      if (choice.done.includes(index)) return true;
      if (o.type === "reply") return !!sessionId;
      if (o.type === "open") {
        const panel = o.panel || o.target || "";
        return panel === "routines" || panels.includes(panel as PanelId);
      }
      const bot = bots.find((b) => b.id === o.botId);
      return (
        bot?.status === "active" && scopeProjects(bot, projects).some((p) => p.id === o.projectId)
      );
    });
  if (!valid.length) return null;
  const tasks = new Map<string, string[]>();
  for (const [index, id] of Object.entries(choice.tasks)) {
    const option = options[Number(index)];
    if (option?.type === "bot_run")
      tasks.set(option.botId, [...(tasks.get(option.botId) ?? []), id]);
  }
  function locked(index: number) {
    if (!canExecute) return true;
    if (options[index]?.type === "open") return false;
    if (progress) return true;
    return choice.done.length > 0 && !choice.retry.includes(index);
  }
  const pending = selected.filter(
    (index) => !locked(index) && valid.some((item) => item.index === index),
  );
  async function send(indexes: number[]) {
    setError("");
    setSelected([]);
    const message = await sendChoices(storage, sessionId, options, indexes, choice);
    setError(message);
  }
  function pick(o: Option, index: number) {
    if (o.type === "open") {
      const panel = o.panel || o.target || "";
      if (panel === "routines") signals.openRoutine.send({});
      else open(panel as PanelId);
      return;
    }
    if (exclusive) return void send([index]);
    setSelected(pending.includes(index) ? pending.filter((i) => i !== index) : [...pending, index]);
  }
  const count = pending.length;
  const showSend = !exclusive && count > 0;
  const sendLabel =
    count > 1 ? t("Send {count}", "{count}개 보내기", { count }) : t("Send", "보내기");
  function status() {
    if (progress?.waiting) return t("Waiting for the bot's task", "봇 작업 대기 중");
    if (progress) return t("Sending…", "보내는 중…");
    if (choice.retry.length)
      return t(
        "Choose only the items that didn't finish, then send again.",
        "완료되지 않은 항목만 다시 선택해 주세요.",
      );
    if (choice.done.length)
      return t("{count} done", "{count}개 완료", { count: choice.done.length });
    return "";
  }
  return (
    <fieldset data-block="div" className="chat-next" aria-label={t("Next steps", "이어서 할 일")}>
      {valid.map(({ o, index }) => {
        const completed = choice.done.includes(index);
        const pressed = completed || (progress?.selected ?? pending).includes(index);
        const toggle = !exclusive && o.type !== "open";
        return (
          <Button
            key={index}
            type="button"
            size="sm"
            variant={pressed ? "default" : "outline"}
            aria-pressed={toggle ? pressed : undefined}
            aria-label={
              completed ? t("{label} done", "{label} 완료", { label: o.label }) : undefined
            }
            disabled={locked(index)}
            onClick={() => pick(o, index)}
          >
            {pressed && <Check size={14} aria-hidden="true" />}
            {o.label}
          </Button>
        );
      })}
      {showSend && (
        <Button type="button" size="sm" onClick={() => void send(pending)}>
          {sendLabel}
        </Button>
      )}
      <small aria-live="polite">{status()}</small>
      {[...tasks].map(([botId, ids]) => (
        <Tasks key={botId} botId={botId} ids={ids} />
      ))}
      <ErrorLine>{error}</ErrorLine>
    </fieldset>
  );
}
