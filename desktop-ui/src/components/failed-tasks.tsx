import { type BotRow, refreshBots } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import type { TaskRow } from "@/lib/task-list";
import { useAction } from "@/lib/use-action";
import { useTaskProgress } from "@/lib/use-task-progress";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { Button } from "./ui/button";
import { ErrorLine } from "./ui/error-line";
import { StatusBadge } from "./ui/status-badge";

const again = (reason: string) =>
  `지난 실행이 실패했어요: ${reason}\n이미 끝낸 일은 반복하지 말고, 남은 일을 이어서 끝내 주세요.`;
const elsewhere = (row: TaskRow, reason: string) =>
  `실패한 "${row.title}" 작업을 다른 AI로 다시 맡겨 줘.\n작업 ID: ${row.sessionId}\n실패 이유: ${reason}`;

function FailedTask({ row, bot, onGone }: { row: TaskRow; bot: BotRow; onGone: () => void }) {
  const { busy, error, run } = useAction("");
  const [requestId] = useState(() => crypto.randomUUID());
  const reason = useTaskProgress(row.sessionId, true)?.error?.split("\n")[0] || row.now;
  const act = (work: () => Promise<unknown>, message: string) =>
    void run(
      async () => {
        await work();
        onGone();
        refreshBots();
      },
      (cause) => errorMessage(cause, message),
    );
  const retry = () =>
    call("bot_control", {
      projectId: "",
      operation: "run",
      input: {
        id: bot.id,
        projectId: row.projectId,
        sessionId: row.sessionId,
        prompt: again(reason),
        requestId,
      },
    });
  const reassign = () =>
    call("submit_followup", {
      sessionId: bot.chatSessionId,
      clientMessageId: requestId,
      prompt: elsewhere(row, reason),
      attachments: [],
      immediate: false,
    });
  const dismiss = () => call("manage_session", { sessionId: row.sessionId, archived: true });
  return (
    <li className="flex flex-col gap-2 px-3.5 py-2 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <StatusBadge tone="error">실패</StatusBadge>
        <b className="truncate" title={row.title}>
          {row.title}
        </b>
      </div>
      <span className="break-words text-muted-foreground">{reason}</span>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={busy}
          onClick={() => act(retry, "작업을 다시 시작하지 못했어요.")}
        >
          이어서 다시
        </Button>
        {bot.chatSessionId && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => act(reassign, "봇에게 다시 맡기지 못했어요.")}
          >
            다른 AI로
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={() => openCaptureSource({ sessionId: row.sessionId ?? "", messageId: "" })}
        >
          대화 열기
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => act(dismiss, "작업을 치우지 못했어요.")}
        >
          치우기
        </Button>
      </div>
      <ErrorLine>{error}</ErrorLine>
    </li>
  );
}

export function FailedTasks({ rows, bot }: { rows: TaskRow[]; bot: BotRow }) {
  const [gone, setGone] = useState<Record<string, string | undefined>>({});
  const shown = rows.filter((row) => gone[row.id] !== (row.endedAt ?? ""));
  if (!shown.length) return null;
  return (
    <section aria-label="실패한 task">
      <p className="bot-tasklist-section">실패 {shown.length} · 어떻게 할지 골라 주세요</p>
      <ul className="m-0 flex list-none flex-col p-0">
        {shown.map((row) => (
          <FailedTask
            key={row.id}
            row={row}
            bot={bot}
            onGone={() => setGone((old) => ({ ...old, [row.id]: row.endedAt ?? "" }))}
          />
        ))}
      </ul>
    </section>
  );
}
