import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { refreshBots, sessionIndex, useBotView, useBotViewOfChat } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { showTaskPanel } from "@/lib/task-panel";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useState } from "react";
import { ApprovalCard } from "../approval-card";
import { BotAvatar, normalizeAvatar } from "../bot-avatar";
import { botTaskSummary, useBotTaskRows } from "../bot-flows-live";
import { Button } from "../ui/button";
import { useWorkbench } from "../workbench";

export function ChatBotTasks({ id, sessionId: chatId }: { id: string; sessionId: string }) {
  const t = useText();
  const data = useBotView(id);
  const isOwnChat = useBotViewOfChat(chatId).bot?.id === id;
  const workbench = useWorkbench();
  const bot = data.bot;
  const { open, counts } = useBotTaskRows(data);
  const [error, setError] = useState("");
  if (!bot)
    return (
      <div className="chat-block">
        <output>
          {data.loaded
            ? t("Can't show this bot's tasks.", "이 봇의 작업을 볼 수 없어요.")
            : t("Loading the task board…", "작업 보드를 불러오는 중…")}
        </output>
      </div>
    );
  const sessions = sessionIndex(data.sessions);
  const canAnswerHere = nativeWorkspace && !isOwnChat;
  const pending = canAnswerHere
    ? open.flatMap((row) => {
        const session = row.sessionId ? sessions.get(row.sessionId) : undefined;
        if (!session || session.archived) return [];
        return (session.approvals ?? []).map((approval) => ({ sessionId: session.id, approval }));
      })
    : [];
  const more = () => {
    showTaskPanel({ botId: bot.id, from: chatId });
    workbench.open("tasks");
  };
  return (
    <section className="chat-block bot-tasks-block" aria-label={`${bot.name} task`}>
      <div className="bot-tasks-summary">
        <BotAvatar spec={normalizeAvatar(bot.avatar, bot.id)} mood="idle" size={22} />
        <strong>
          {bot.name} {"· task" as const}
        </strong>
        <span>
          {botTaskSummary({ ...counts, today: 0 })}
          {open.length > 0 &&
            counts.done > 0 &&
            ` · ${t("Done {count}", "완료 {count}", { count: counts.done })}`}
        </span>
        <Button type="button" size="xs" variant="ghost" onClick={more}>
          {t("View larger", "크게 보기")}
        </Button>
      </div>
      {pending.map(({ sessionId, approval }) => (
        <div key={`${sessionId}:${approval.id}`} className="bot-tasks-approval">
          <ApprovalCard
            approval={approval}
            onAnswer={async (allow, answers) => {
              setError("");
              await attempt(
                async () => {
                  await call("answer_work", { sessionId, approvalId: approval.id, allow, answers });
                  refreshBots();
                },
                (e) =>
                  setError(
                    errorMessage(
                      e,
                      t("Couldn't change the assigned task.", "맡긴 일을 바꾸지 못했어요."),
                    ),
                  ),
              );
            }}
          />
        </div>
      ))}
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
    </section>
  );
}
