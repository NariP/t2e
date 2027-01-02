import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { botState, useBotView, useBots, useSyncedProjects } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import type { BotProposal } from "@/lib/ipc.generated";
import { type Session, call, remoteWorkspace } from "@/lib/workspace";
import { MessageSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";
import { BotHome } from "./bot-home";
import { BotNavigator, BotRoster } from "./bot-roster";
import { BotSettings } from "./bot-settings";
import { ChatBot } from "./chat-blocks/bot";
import type { WorkSeed } from "./project-workspace";
import { Timed } from "./render-probe";
import { Button } from "./ui/button";
import "./bots.css";
export function BotHowTo() {
  const t = useText();
  return (
    <div className="bot-howto">
      <h3>{t("Create bot", "봇 만들기")}</h3>
      <ol>
        <li>
          {t(
            "In Today or a project chat, say “Create a bot to take on this work.” T2E shows a bot proposal card.",
            "오늘이나 프로젝트 대화에서 “이 일을 맡을 봇 만들어 줘”라고 말해 보세요. 티투이가 봇 제안 카드를 보여 줘요.",
          )}
        </li>
        <li>
          {t(
            "On the proposal card, check the name, responsibility and scope, then press “Create bot”.",
            "제안 카드에서 이름, 담당 업무, 사용 범위를 확인하고 “봇 만들기”를 눌러 주세요.",
          )}
        </li>
      </ol>
    </div>
  );
}
export function BotsPanel({
  botId = "",
  onBot,
  onCreate,
  onProject,
  onChatSession,
  canExecute = true,
}: {
  org?: string;
  botId?: string;
  onBot: (id: string) => void;
  onCreate?: () => void;
  onProject?: (seed: WorkSeed) => void;
  onChatSession?: (sessionId: string) => void;
  canExecute?: boolean;
}) {
  const t = useText();
  const bots = useBots();
  const projects = useSyncedProjects();
  const editing = botId.startsWith("edit:") ? botId.slice(5) : "";
  const editingSessions = useBotView(editing).sessions;
  const managing = !botId || !!editing;
  const [hidden, setHidden] = useState(false);
  const [dismissed, setDismissed] = useState<BotProposal[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!hidden || remoteWorkspace) return;
    let live = true;
    void call("bot_control", { projectId: "", operation: "list", input: {} })
      .then((rows) => {
        if (live) setDismissed(rows.filter((b) => b.status === "dismissed"));
      })
      .catch((e) => {
        if (live)
          setError(
            errorMessage(e, {
              en: "Could not load the bot list.",
              ko: "봇 목록을 불러오지 못했어요.",
            }),
          );
      });
    return () => {
      live = false;
    };
  }, [hidden]);
  const open = (s: Session) =>
    onProject
      ? onProject({
          prompt: "",
          provider: s.provider,
          projectId: s.projectId,
          sessionId: s.id,
          nonce: Date.now(),
        })
      : undefined;
  const proposed = bots.filter((b) => b.status === "proposed");
  const current = bots.find(
    (b) => b.id === editing && (b.status === "active" || b.status === "paused"),
  );
  const currentMood = current ? botState(current, editingSessions, t).mood : "idle";
  const overview = (
    <div className="bots-manage-overview">
      <div className="tool-controls">
        <h2>{t("Manage bots", "봇 관리")}</h2>
        {!remoteWorkspace && (
          <Button variant="outline" onClick={() => setHidden(!hidden)}>
            {hidden
              ? t("Hide hidden proposals", "숨긴 제안 감추기")
              : t("Show hidden proposals", "숨긴 제안 보기")}
          </Button>
        )}
      </div>
      <ErrorLine>{error}</ErrorLine>
      <p className="bot-meta">
        {t(
          "Click a bot on the left to open its chat. Use the settings button above the chat or the manage button in the list to change its name, responsibility, memory, scope and character.",
          "왼쪽에서 봇을 누르면 그 봇과의 대화가 열려요. 대화 위의 설정 버튼이나 목록의 관리 버튼을 누르면 이름, 담당 업무, 기억, 범위, 캐릭터를 바꿀 수 있어요.",
        )}
      </p>
      {!!(proposed.length || (hidden && dismissed.length)) && (
        <section className="bots-manage-proposed">
          <h3>{t("Proposed bots", "제안된 봇")}</h3>
          <div className="bots-grid">
            {[...proposed, ...(hidden ? dismissed : [])].map((b) => (
              <ChatBot key={b.id} id={b.id} projectId={b.projectId} canExecute={canExecute} />
            ))}
          </div>
        </section>
      )}
      <BotHowTo />
    </div>
  );
  const detail = current && (
    <div className="bots-manage-detail">
      <header className="bots-manage-head">
        <BotAvatar
          spec={normalizeAvatar(current.avatar, current.id)}
          mood={currentMood}
          size={64}
        />
        <div>
          <h3>{current.name}</h3>
          <p>{t("Tasks: {count}", "task {count}개", { count: current.sessionIds?.length || 0 })}</p>
        </div>
        <Button variant="outline" onClick={() => onBot(current.id)}>
          <MessageSquare size={15} />
          {t("Open chat", "대화 열기")}
        </Button>
      </header>
      <BotSettings
        key={`${current.id}:${current.revision}`}
        bot={current}
        projects={projects}
        canExecute={canExecute}
        minimal={!!remoteWorkspace}
      />
    </div>
  );
  if (remoteWorkspace) {
    if (botId && !editing)
      return (
        <BotHome
          id={botId}
          canExecute={canExecute}
          variant="remote"
          onBack={() => onBot("")}
          onEdit={() => onBot(`edit:${botId}`)}
          onOpenTask={(s) => open(s)}
          onChatSession={onChatSession}
        />
      );
    return (
      <div className="tool-pane bots-page">
        {current ? (
          <>
            {
              <Button variant="ghost" onClick={() => onBot("")}>
                {t("Bot list", "봇 목록")}
              </Button>
            }
            {detail}
          </>
        ) : (
          <>
            <div className="tool-controls">
              <h2>{t("Bots", "봇")}</h2>
            </div>
            {bots.some((b) => b.status === "active" || b.status === "paused") ? (
              <BotRoster onOpen={(id) => id && onBot(id)} create={false} />
            ) : (
              <p>{t("No bots at work yet.", "아직 일하는 봇이 없어요.")}</p>
            )}
            {!!proposed.length && (
              <section className="bots-manage-proposed">
                <h3>{t("Proposed bots", "제안된 봇")}</h3>
                {proposed.map((b) => (
                  <ChatBot key={b.id} id={b.id} projectId={b.projectId} canExecute={canExecute} />
                ))}
              </section>
            )}
            <BotHowTo />
          </>
        )}
      </div>
    );
  }
  function toggleManagement() {
    if (editing) return onBot(editing);
    onBot(botId ? `edit:${botId}` : "");
  }
  return (
    <div className="project-shell bots-shell">
      <Timed id="bot-nav">
        <BotNavigator
          selected={editing || botId}
          managing={managing}
          proposed={proposed.length}
          onOpen={(id) => onBot(editing ? `edit:${id}` : id)}
          onManage={toggleManagement}
          onCreate={onCreate}
        />
      </Timed>
      <div className="bots-shell-content">
        {!managing ? (
          <Timed id="bot-home">
            <BotHome
              id={botId}
              canExecute={canExecute}
              variant="desktop"
              onEdit={() => onBot(`edit:${botId}`)}
              onOpenTask={(s) => open(s)}
              onChatSession={onChatSession}
            />
          </Timed>
        ) : (
          <div className="tool-pane bots-page">{detail || overview}</div>
        )}
      </div>
    </div>
  );
}
