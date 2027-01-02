import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { botAlerts, recordHandoff, useBotView, useSyncedProjects } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { type Notice, refreshInbox, useInbox } from "@/lib/inbox-store";
import { type Session, call } from "@/lib/workspace";
import { Bot } from "lucide-react";
import { useState } from "react";
import { BotNextApproval } from "./bot-next-approval";
import { BotTaskBoard } from "./bot-task-board";
import { BotFlows } from "./chat-blocks/flow";
import { NoticeChatCard } from "./today-notices";
import { Button } from "./ui/button";
import "./bots.css";

export function BotSidePanel({
  id,
  canExecute,
  onOpenTask,
}: { id: string; canExecute: boolean; onOpenTask: (s: Session) => void }) {
  const t = useText();
  const data = useBotView(id);
  const bot = data.bot;
  const projects = useSyncedProjects();
  const { state } = useInbox("all");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  if (!bot)
    return (
      <div className="tool-pane">
        <p className="bot-board-empty">
          {t(
            "Choose a bot on the Bots page to see its work here.",
            "봇 페이지에서 봇을 고르면 그 봇의 일이 여기 보여요.",
          )}
        </p>
      </div>
    );
  const alerts = botAlerts(bot, state.items);
  async function hand(n: Notice) {
    if (!bot || busy) return;
    setBusy(n.id);
    setError("");
    await attempt(
      async () => {
        const r = await call("bot_control", {
          projectId: "",
          operation: "watchAlert",
          input: { id: bot.id, notice: Number(n.id) },
        });
        recordHandoff(n.id, {
          botId: bot.id,
          sessionId: r.sessionId,
          at: new Date().toISOString(),
        });
        await call("inbox_mark", { org: n.org, id: n.id, read: true, archived: null });
        await refreshInbox();
      },
      (e) => {
        setError(
          errorMessage(e, {
            en: "Could not hand the notification to the bot.",
            ko: "알림을 봇에게 맡기지 못했어요.",
          }),
        );
      },
      () => {
        setBusy("");
      },
    );
  }
  return (
    <div className="tool-pane bot-side-panel">
      <h2>{bot.name}</h2>
      <ErrorLine>{error}</ErrorLine>
      {alerts.length > 0 && (
        <section className="bot-side-alerts" aria-label={t("New notifications", "새 알림")}>
          <h3>{t("New notifications {count}", "새 알림 {count}", { count: alerts.length })}</h3>
          {alerts.slice(0, 20).map((n) => (
            <div key={n.id} className="bot-side-alert">
              <NoticeChatCard notice={n} />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canExecute || !!busy}
                onClick={() => void hand(n)}
                title={t(
                  "Sends this notification to the bot chat to handle. Replies are only drafted and need your review.",
                  "이 알림을 봇 대화로 보내 처리하게 해요. 답장은 초안만 만들고 확인받아요.",
                )}
              >
                <Bot aria-hidden />
                {busy === n.id
                  ? t("Sending to the bot…", "봇에게 보내는 중…")
                  : t("Hand to the bot", "봇에게 처리 맡기기")}
              </Button>
            </div>
          ))}
        </section>
      )}
      <BotNextApproval bot={bot} canExecute={canExecute} />
      <BotFlows bot={bot} projects={projects} canExecute={canExecute} />
      <section aria-label={t("Tasks", "task")}>
        <h3>{t("Tasks {count}", "task {count}", { count: bot.sessionIds?.length || 0 })}</h3>
        <BotTaskBoard
          bot={bot}
          sessions={data.sessions}
          projects={projects}
          onOpen={onOpenTask}
          empty={t(
            "No tasks yet. Describe work in the chat and the bot hands it to a project.",
            "아직 task가 없어요. 대화에서 일을 말하면 봇이 프로젝트에 맡겨요.",
          )}
        />
      </section>
    </div>
  );
}
