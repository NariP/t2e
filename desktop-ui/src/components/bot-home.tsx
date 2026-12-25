import { useText } from "@/features/organizations/language";
import { botScopeLabel } from "@/lib/bot-org";
import {
  type BotRow,
  botAlerts,
  botState,
  botStatusLabel,
  markBotSeen,
  sessionIndex,
  useBotView,
  useSuggestions,
  useSyncedProjects,
  useWorkspacePart,
} from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { useInbox } from "@/lib/inbox-store";
import { useOrganizations } from "@/lib/orgs";
import { readStoredJson, writeStoredJson } from "@/lib/stored";
import { useDocumentEvent, useWindowEvent } from "@/lib/use-event";
import { type Session, call, remoteWorkspace } from "@/lib/workspace";
import { ArrowLeft, Settings2 } from "lucide-react";
import {
  type CSSProperties,
  Suspense,
  lazy,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { botSaveFailed, missingBotText, moodLabels } from "./bot-home-policy";
import { BotNextApproval } from "./bot-next-approval";
import { BotLiveAvatar } from "./bot-roster";
import { SoulChangeNoticeBanner, normalizeSoulChangeNotice } from "./bot-settings";
import { ChatBot } from "./chat-blocks/bot";
import { CopyIdButton } from "./copy-id-button";
import { Timed } from "./render-probe";
import { Button } from "./ui/button";
import { useFailureToast } from "./ui/toast";
import { useWorkbench } from "./workbench";
import "./bots.css";
export { BotSidePanel } from "./bot-side-panel";
const ProjectWorkspace = lazy(() =>
  import("./project-workspace").then((m) => ({ default: m.ProjectWorkspace })),
);
const moodTone: Record<string, string> = {
  wait: "warning",
  fail: "error",
  work: "info",
  think: "info",
  done: "success",
};
const SCOPE_HUES = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--scope-${n})`);
function scopeHue(bot: BotRow) {
  const scope = bot.scope ?? { kind: "projects" as const, ids: [bot.projectId] };
  if (scope.kind === "all") return "var(--scope-all)";
  const key = scope.kind === "orgs" ? (scope.orgs[0] ?? "") : [...scope.ids].sort().join(",");
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return SCOPE_HUES[h % SCOPE_HUES.length];
}
export function BotHome({
  id,
  canExecute,
  onBack,
  onEdit,
  onOpenTask,
  onChatSession,
}: {
  id: string;
  canExecute: boolean;
  variant?: "desktop" | "remote";
  onBack?: () => void;
  onEdit?: () => void;
  onOpenTask: (s: Session) => void;
  onChatSession?: (sessionId: string) => void;
}) {
  void onOpenTask;
  const t = useText();
  const data = useBotView(id);
  const bot = data.bot;
  const projects = useSyncedProjects();
  const orgs = useOrganizations();
  const suggestions = useSuggestions();
  const state = useMemo(
    () => (bot ? botState(bot, data.sessions, t) : undefined),
    [bot, data.sessions, t],
  );
  const [error, setError] = useState("");
  useFailureToast(`bot-${useId()}`, error, botSaveFailed);
  const [chatId, setChatId] = useState("");
  const panel = useWorkbench();
  const panelScope = panel.scope;
  const lastBotScope = useRef("");
  const onPanelScope = useEffectEvent((botId: string, scopeValue: string) => {
    lastBotScope.current = `${botId}:${scopeValue}`;
    if (scopeValue.endsWith(":bots") && !panel.tabs.includes("bot")) panel.open("bot");
  });
  useEffect(() => {
    onPanelScope(id, panelScope);
  }, [id, panelScope]);
  const live = bot && (bot.status === "active" || bot.status === "paused");
  const { state: inbox } = useInbox("all");
  const freshness = `${state?.at ?? ""}|${state?.waiting ?? ""}|${suggestions.filter((s) => s.botId === id && s.status === "new").length}|${
    bot
      ? botAlerts(bot, inbox.items)
          .map((n) => n.id)
          .join(",")
      : ""
  }`;
  const look = () => {
    if (!document.hidden && document.hasFocus()) markBotSeen(id);
  };
  const seenKey = useRef("");
  const lookNow = useEffectEvent((botId: string, freshnessKey: string) => {
    const nextKey = `${botId}|${freshnessKey}`;
    if (seenKey.current === nextKey) return;
    seenKey.current = nextKey;
    if (!document.hidden && document.hasFocus()) markBotSeen(botId);
  });
  useEffect(() => {
    if (live) lookNow(id, freshness);
  }, [id, live, freshness]);
  useWindowEvent("focus", look, { on: !!live });
  useDocumentEvent("visibilitychange", look, { on: !!live });
  useWindowEvent("pointerdown", look, { on: !!live });
  const sessionId = chatId || bot?.chatSessionId || "";
  const openChat = useEffectEvent((botId: string) => {
    if (!bot) return;
    void call("bot_control", {
      projectId: "",
      operation: "chat",
      input: { id: botId },
    })
      .then((r) => {
        setChatId(r.sessionId);
        onChatSession?.(r.sessionId);
      })
      .catch((e) => setError(errorMessage(e, botSaveFailed)));
  });
  const [seenId, setSeenId] = useState(id);
  const [ackedSoulNotices, setAckedSoulNotices] = useState<string[]>(() =>
    readStoredJson<string[]>("t2e.soul-change-acked", []),
  );
  if (seenId !== id) {
    setSeenId(id);
    setChatId("");
    setError("");
  }
  const botExtras = bot as
    | (BotRow & { soulChangeNotice?: unknown; soul_change_notice?: unknown })
    | undefined;
  const soulNotice = botExtras
    ? normalizeSoulChangeNotice(botExtras.soulChangeNotice ?? botExtras.soul_change_notice)
    : null;
  const soulNoticeKey = bot && soulNotice ? `${bot.id}:${soulNotice.afterRev}` : "";
  const showSoulNotice = !!(
    soulNotice &&
    soulNoticeKey &&
    !ackedSoulNotices.includes(soulNoticeKey)
  );
  useEffect(() => {
    if (live && canExecute) openChat(id);
  }, [id, live, canExecute]);
  const chatProject = useWorkspacePart((d) =>
    sessionId ? sessionIndex(d.sessions).get(sessionId)?.projectId : undefined,
  );
  const chat = chatProject !== undefined;
  const seedProject = chatProject ?? bot?.projectId ?? "";
  const seed = useMemo(
    () => ({
      projectId: seedProject,
      sessionId,
      prompt: "",
      provider: bot?.provider ?? "claude",
      nonce: 0,
    }),
    [seedProject, sessionId, bot?.provider],
  );
  if (!bot)
    return (
      <section className="bot-home">
        <div className="bot-home-content">
          {onBack && (
            <Button variant="ghost" onClick={onBack}>
              <ArrowLeft size={15} />
              {t("Bot list", "봇 목록")}
            </Button>
          )}
          <output>{missingBotText(t, data.loaded)}</output>
        </div>
      </section>
    );
  if (!live)
    return (
      <section className="bot-home">
        <div className="bot-home-content">
          {onBack && (
            <Button variant="ghost" onClick={onBack}>
              <ArrowLeft size={15} />
              {t("Bot list", "봇 목록")}
            </Button>
          )}
          <ChatBot id={bot.id} projectId={bot.projectId} canExecute={canExecute} />
        </div>
      </section>
    );
  return (
    <div className="project-desk terminal-desk bot-desk">
      <div className="desk-tab-contents">
        <div className="project-panes">
          <div className="desk-pane focused bot-chat-pane">
            <div className="session-pane-heading bot-pane-heading">
              <BotLiveAvatar
                bot={bot}
                size={20}
                label={t("{name} character", "{name} 캐릭터", { name: bot.name })}
              />
              <span className="bot-pane-name">{bot.name}</span>
              <span
                className="bot-pane-badge"
                data-tone={
                  bot.status === "paused"
                    ? "neutral"
                    : ((state && moodTone[state.mood]) ?? "neutral")
                }
              >
                {bot.status === "paused"
                  ? botStatusLabel(t, "paused")
                  : state && moodLabels(t)[state.mood]}
              </span>
              <span
                className="bot-pane-badge is-scope"
                style={{ "--scope-hue": scopeHue(bot) } as CSSProperties}
              >
                {botScopeLabel(bot, projects, t, orgs)}
              </span>
              <div className="bot-pane-actions">
                <CopyIdButton id={bot.id} label={t("Bot ID", "봇 ID")} />
                <Button
                  variant="ghost"
                  size="icon"
                  type="button"
                  aria-label={t("Bot settings", "봇 설정")}
                  title={t("Bot settings", "봇 설정")}
                  onClick={() => onEdit?.()}
                >
                  <Settings2 />
                </Button>
              </div>
            </div>
            {showSoulNotice && soulNotice && (
              <SoulChangeNoticeBanner
                notice={soulNotice}
                onViewDiff={() => onEdit?.()}
                onAcknowledge={() => {
                  const next = ackedSoulNotices.includes(soulNoticeKey)
                    ? ackedSoulNotices
                    : [...ackedSoulNotices, soulNoticeKey];
                  setAckedSoulNotices(next);
                  writeStoredJson("t2e.soul-change-acked", next);
                }}
              />
            )}
            <BotNextApproval bot={bot} canExecute={canExecute} />
            {sessionId && (chat || remoteWorkspace) ? (
              <Suspense
                fallback={
                  <p className="bot-board-empty bot-home-loading">
                    {t("Opening the chat…", "대화를 여는 중…")}
                  </p>
                }
              >
                <Timed id="bot-chat">
                  <ProjectWorkspace
                    key={sessionId}
                    org="all"
                    compact
                    paneId={`bot-${bot.id}`}
                    allowProject={seedProject}
                    ownsScope={false}
                    seed={seed}
                  />
                </Timed>
              </Suspense>
            ) : (
              <p className="bot-board-empty bot-home-loading">
                {canExecute
                  ? t("Preparing the chat…", "대화를 준비하는 중…")
                  : t("No chats yet.", "아직 나눈 대화가 없어요.")}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
