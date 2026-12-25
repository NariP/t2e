import { type Text, useText } from "@/features/organizations/language";
import { type BotRow, refreshBots } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import { setQuote } from "@/lib/reply-quote";
import { interruptedLabel } from "@/lib/session-status";
import type { TaskRow } from "@/lib/task-list";
import { failureReason } from "@/lib/task-now";
import { useAction } from "@/lib/use-action";
import { useTaskProgress } from "@/lib/use-task-progress";
import { call } from "@/lib/workspace";
import { Reply } from "lucide-react";
import { useState } from "react";
import { HandBackButton } from "./hand-back-button";
import { Button } from "./ui/button";
import { ErrorLine } from "./ui/error-line";
import { Item } from "./ui/rows";
import { StatusBadge } from "./ui/status-badge";

const SHOWN = 3;

const moreFailedLabel = (t: Text, count: number) =>
  count === 1
    ? t("1 more failed", "실패 {count}개 더", { count })
    : t("{count} more failed", "실패 {count}개 더", { count });

function FailedTask({
  row,
  botId,
  chatId,
  onReply,
}: { row: TaskRow; botId: string; chatId?: string; onReply?: () => void }) {
  const t = useText();
  const reason = failureReason(t, useTaskProgress(row.sessionId, true)?.error || row.now);
  const reply = () => {
    if (!chatId) return;
    setQuote(chatId, {
      messageId: row.id,
      author: row.interrupted
        ? t("Interrupted task", "중단된 작업")
        : t("Failed task", "실패한 작업"),
      text: `${row.title} — ${reason}`,
      task: row.sessionId,
    });
    onReply?.();
  };
  return (
    <li className="task-line flex flex-wrap items-center pr-2">
      <Item
        size="sm"
        type="button"
        className="task-line-row min-w-0 flex-1"
        title={`${row.title}\n${reason}`}
        aria-label={t("Open {title} chat", "{title} 대화 열기", { title: row.title })}
        onClick={() => openCaptureSource({ sessionId: row.sessionId ?? "", messageId: "" })}
      >
        {row.interrupted ? (
          <StatusBadge tone="warning">{interruptedLabel(t)}</StatusBadge>
        ) : (
          <StatusBadge tone="error">{t("Failed", "실패")}</StatusBadge>
        )}
        <span className="task-line-text">
          <b>{row.title}</b>
          <small>{reason}</small>
        </span>
      </Item>
      {row.canHandBack && (
        <HandBackButton
          botId={botId}
          sessionId={row.sessionId ?? ""}
          projectId={row.projectId ?? ""}
          title={row.title}
        />
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={t("Say what to do with {title}", "{title} 어떻게 할지 말하기", {
          title: row.title,
        })}
        title={t("Say what to do", "어떻게 할지 말하기")}
        disabled={!chatId}
        onClick={reply}
      >
        <Reply aria-hidden />
      </Button>
    </li>
  );
}

export function FailedTasks({
  rows,
  bot,
  onReply,
}: { rows: TaskRow[]; bot: BotRow; onReply?: () => void }) {
  const t = useText();
  const [gone, setGone] = useState<string[]>([]);
  const [all, setAll] = useState(false);
  const { busy, error, run } = useAction("");
  const left = rows.filter((row) => !gone.includes(`${row.id}:${row.endedAt}`));
  if (!left.length) return null;
  const clear = () =>
    void run(
      async () => {
        for (const row of left) {
          await call("manage_session", { sessionId: row.sessionId, archived: true });
          setGone((old) => [...old, `${row.id}:${row.endedAt}`]);
        }
        refreshBots();
      },
      (cause) => errorMessage(cause, t("Could not clear the tasks.", "작업을 치우지 못했어요.")),
    );
  const more = left.length - SHOWN;
  return (
    <section aria-label={t("Failed tasks", "실패한 task")}>
      <ul className="m-0 list-none p-0">
        {(all ? left : left.slice(0, SHOWN)).map((row) => (
          <FailedTask
            key={row.id}
            row={row}
            botId={bot.id}
            chatId={bot.chatSessionId}
            onReply={onReply}
          />
        ))}
      </ul>
      {left.length > 1 && (
        <div className="flex justify-end gap-1 px-2 pb-1 text-muted-foreground [&_button]:text-xs!">
          {more > 0 && (
            <Button size="xs" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? t("Collapse", "접기") : moreFailedLabel(t, more)}
            </Button>
          )}
          <Button size="xs" variant="ghost" disabled={busy} onClick={clear}>
            {t("Clear all failed", "실패 모두 치우기")}
          </Button>
        </div>
      )}
      <ErrorLine>{error}</ErrorLine>
    </section>
  );
}
