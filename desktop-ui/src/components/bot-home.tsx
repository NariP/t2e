import { attempt } from "@/lib/attempt";
import {
  type BotRow,
  botAlerts,
  botState,
  botStatusLabel,
  markBotSeen,
  recordHandoff,
  scopeLabel,
  sessionIndex,
  useBotView,
  useSuggestions,
  useSyncedProjects,
  useWorkspacePart,
} from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { type Notice, refreshInbox, useInbox } from "@/lib/inbox-store";
import { readStoredJson, writeStoredJson } from "@/lib/stored";
import { useDocumentEvent, useWindowEvent } from "@/lib/use-event";
import { type Session, call, remoteWorkspace } from "@/lib/workspace";
import { ArrowLeft, Bot, Settings2 } from "lucide-react";
import {
  type CSSProperties,
  Suspense,
  lazy,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { BotNextApproval } from "./bot-next-approval";
import { BotLiveAvatar } from "./bot-roster";
import { SoulChangeNoticeBanner, normalizeSoulChangeNotice } from "./bot-settings";
import { BotTaskBoard } from "./bot-task-board";
import { ChatBot } from "./chat-blocks/bot";
import { BotFlows } from "./chat-blocks/flow";
import { CopyIdButton } from "./copy-id-button";
import { Timed } from "./render-probe";
import { NoticeChatCard } from "./today-notices";
import { Button } from "./ui/button";
import { useWorkbench } from "./workbench";
import "./bots.css";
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
const moodLabel: Record<string, string> = {
  wait: "결정 대기",
  fail: "실패",
  work: "작업 중",
  done: "방금 끝냄",
  think: "생각 중",
  paused: "멈춤",
  idle: "대기",
};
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
  const data = useBotView(id);
  const bot = data.bot;
  const projects = useSyncedProjects();
  const suggestions = useSuggestions();
  const state = useMemo(
    () => (bot ? botState(bot, data.sessions) : undefined),
    [bot, data.sessions],
  );
  const [error, setError] = useState("");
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
    void call<{ sessionId: string; projectId: string }>("bot_control", {
      projectId: "",
      operation: "chat",
      input: { id: botId },
    })
      .then((r) => {
        setChatId(r.sessionId);
        onChatSession?.(r.sessionId);
      })
      .catch((e) => setError(errorMessage(e, "봇 설정을 저장하지 못했어요.")));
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
              <ArrowLeft size={15} />봇 목록
            </Button>
          )}
          <output>
            {data.loaded
              ? "이 봇을 찾지 못했어요. 숨겼거나 이 기기에서 볼 수 없는 봇이에요."
              : "봇 정보를 불러오는 중…"}
          </output>
        </div>
      </section>
    );
  if (!live)
    return (
      <section className="bot-home">
        <div className="bot-home-content">
          {onBack && (
            <Button variant="ghost" onClick={onBack}>
              <ArrowLeft size={15} />봇 목록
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
              <BotLiveAvatar bot={bot} size={20} label={`${bot.name} 캐릭터`} />
              <span className="bot-pane-name">{bot.name}</span>
              <span
                className="bot-pane-badge"
                data-tone={
                  bot.status === "paused"
                    ? "neutral"
                    : ((state && moodTone[state.mood]) ?? "neutral")
                }
              >
                {bot.status === "paused" ? botStatusLabel.paused : state && moodLabel[state.mood]}
              </span>
              <span
                className="bot-pane-badge is-scope"
                style={{ "--scope-hue": scopeHue(bot) } as CSSProperties}
              >
                {scopeLabel(bot, projects)}
              </span>
              <div className="bot-pane-actions">
                <CopyIdButton id={bot.id} label="봇 ID" />
                <Button
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  aria-label="봇 설정"
                  title="봇 설정"
                  onClick={() => onEdit?.()}
                >
                  <Settings2 size={14} />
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
            {error && (
              <p role="alert" className="workspace-error bot-home-error">
                {error}
              </p>
            )}
            <BotNextApproval bot={bot} canExecute={canExecute} />
            {sessionId && (chat || remoteWorkspace) ? (
              <Suspense
                fallback={<p className="bot-board-empty bot-home-loading">대화를 여는 중…</p>}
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
                {canExecute ? "대화를 준비하는 중…" : "아직 나눈 대화가 없어요."}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function BotSidePanel({
  id,
  canExecute,
  onOpenTask,
}: { id: string; canExecute: boolean; onOpenTask: (s: Session) => void }) {
  const data = useBotView(id);
  const bot = data.bot;
  const projects = useSyncedProjects();
  const { state } = useInbox("all");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  if (!bot)
    return (
      <div className="tool-pane">
        <p className="bot-board-empty">봇 페이지에서 봇을 고르면 그 봇의 일이 여기 보여요.</p>
      </div>
    );
  const alerts = botAlerts(bot, state.items);
  async function hand(n: Notice) {
    if (!bot || busy) return;
    setBusy(n.id);
    setError("");
    await attempt(
      async () => {
        const r = await call<{ sessionId: string }>("bot_control", {
          projectId: "",
          operation: "chat",
          input: { id: bot.id },
        });
        const sender = n.context?.sender ? `보낸 사람: ${n.context.sender}\n` : "";
        const prompt = `[맡긴 알림] ${n.service} 새 알림이 왔어요. 내용을 확인하고 처리해 줘. 답장이나 외부로 보내는 건 초안만 만들고 나한테 확인받아.\n알림 ID: ${n.id}\n제목: ${n.title}\n${sender}링크: ${n.url}\n\n${n.body.slice(0, 4000)}`;
        await call("submit_followup", {
          sessionId: r.sessionId,
          clientMessageId: crypto.randomUUID(),
          prompt,
          immediate: false,
          attachments: [],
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
        setError(errorMessage(e, "봇 설정을 저장하지 못했어요."));
      },
      () => {
        setBusy("");
      },
    );
  }
  return (
    <div className="tool-pane bot-side-panel">
      <h2>{bot.name}</h2>
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
      {alerts.length > 0 && (
        <section className="bot-side-alerts" aria-label="새 알림">
          <h3>새 알림 {alerts.length}</h3>
          {alerts.slice(0, 20).map((n) => (
            <div key={n.id} className="bot-side-alert">
              <NoticeChatCard notice={n} />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canExecute || !!busy}
                onClick={() => void hand(n)}
                title="이 알림을 봇 대화로 보내 처리하게 해요. 답장은 초안만 만들고 확인받아요."
              >
                <Bot aria-hidden />
                {busy === n.id ? "봇에게 보내는 중…" : "봇에게 처리 맡기기"}
              </Button>
            </div>
          ))}
        </section>
      )}
      <BotNextApproval bot={bot} canExecute={canExecute} />
      <BotFlows bot={bot} projects={projects} canExecute={canExecute} />
      <section aria-label="task">
        <h3>task {bot.sessionIds?.length || 0}</h3>
        <BotTaskBoard
          bot={bot}
          sessions={data.sessions}
          projects={projects}
          onOpen={onOpenTask}
          empty="아직 task가 없어요. 대화에서 일을 말하면 봇이 프로젝트에 맡겨요."
        />
      </section>
    </div>
  );
}
