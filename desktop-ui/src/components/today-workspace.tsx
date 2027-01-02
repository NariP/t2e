import { ErrorLine } from "@/components/ui/error-line";
import { useOnboardingRunner } from "@/features/onboarding/bridge";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { useComposerSession } from "@/lib/composer-session";
import { answerWithRefresh } from "@/lib/decision-format";
import { hasDeploymentActivity } from "@/lib/deployment-activity";
import { clearDraft, flushDraft, readDraft, updateDraft } from "@/lib/draft-storage";
import { errorMessage } from "@/lib/error-text";
import { shouldRouteInlineMeeting } from "@/lib/meeting-routing";
import {
  type OpenThreadItem,
  classifyOpenThreadDue,
  openThreadDueMeta,
  openThreadSourceLabel,
} from "@/lib/open-threads";
import { tagLabel } from "@/lib/orgs";
import { usePeerMentions } from "@/lib/peer-mentions";
import type { Provider } from "@/lib/providers";
import { setQuote, useQuote, withQuote } from "@/lib/reply-quote";
import {
  sessionStatusKind,
  sessionStatusLabel,
  sessionStatusText,
  shouldShowTodayStatus,
} from "@/lib/session-status";
import { signals } from "@/lib/signals";
import { asksForWeather } from "@/lib/slash-commands";
import { activityText, lastActivityText } from "@/lib/task-now";
import { textFor } from "@/lib/translation";
import { useHandler } from "@/lib/use-handler";
import { useUiRequest } from "@/lib/use-ui-request";
import { ChatComposer } from "./chat-composer";
import { ChatLoading } from "./chat-loading";
import { deferred } from "./deferred";
import { FollowupComposerContext, useFollowupComposer } from "./followup-composer";
import { LatestMessageButton } from "./latest-message-button";
import { ReplyChip } from "./reply-quote";
import { type FailedEntry, SubmittedMessage, useSubmittedDraft } from "./submitted-draft";
import { Button } from "./ui/button";
import { inputGroup } from "./ui/rows";
import { StatusBadge } from "./ui/status-badge";
import { useThreadActions } from "./use-thread-actions";
const DeploymentChatCard = deferred<
  React.ComponentProps<typeof import("./deployment-dashboard")["DeploymentChatCard"]>
>(() => import("./deployment-dashboard").then((m) => ({ default: m.DeploymentChatCard })));
import { claimAddonText, readInstalledAddons } from "@/features/addons/model";
import { currentBots, perWorkspace, sameRows, useWorkspaceSelect } from "@/lib/bots";
import { type Preference, settingRequest } from "@/lib/settings";
import { useAppToolEvents } from "@/lib/use-app-tool-events";
import { useStopControls } from "@/lib/use-stopping";
import {
  currentToday,
  orgScope,
  useOrgSessions,
  useWorkspaceError,
  useWorkspaceProjects,
} from "@/lib/use-workspace";
import { type PermissionMode, call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useRunError, workspaceStore } from "@/lib/workspace-store";
import { ArrowRight, FolderOpen } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ApprovalCard } from "./approval-card";
import { useComposerAttachments } from "./composer-attachments";
import { DecisionRenderer } from "./inline-decisions";
import { JournalPanel } from "./journal-panel";
import { savedModelSelection, useChatRoute } from "./model-settings";
import type { WorkSeed } from "./project-workspace";
import { SettingsConfirmation } from "./settings-panel";
import type { useSlashLauncher } from "./slash-launcher";
import { TodayBriefingPopover } from "./today-briefing-popover";
import { NoticeGroups, useTodayNotices } from "./today-notices";
import { StorageNotice } from "./today-storage-notice";
import { TodaySuggestionsSection } from "./today-suggestions";
import { useFailureToast } from "./ui/toast";
import { activityKey, useTodayOverview } from "./use-today-overview";
import { VirtualMessages, useTranscriptFollow } from "./virtual-messages";
import { useWorkbench } from "./workbench";
type Launch = (text: string, projectId?: string, sessionId?: string, provider?: Provider) => void;
const briefing = perWorkspace((data) => {
  const scope = orgScope("all", data);
  const waiting = scope.sessions.filter((s) => s.status === "waiting");
  const running = scope.sessions.filter((s) => s.status === "running");
  return {
    projects: scope.projects.length,
    waiting: waiting.length,
    running: running.length,
    cards: [
      ...waiting,
      ...running,
      ...scope.sessions.filter((s) => !["running", "waiting"].includes(s.status)),
    ].map((s) => ({
      id: s.id,
      projectId: s.projectId,
      provider: s.provider,
      status: s.status,
      title: s.title,
      project: scope.projects.find((p) => p.id === s.projectId)?.name,
      statusKind: sessionStatusKind(s),
      last: s.activities.at(-1)?.text,
      lastDetail: s.activities.at(-1)?.detail,
    })),
  };
});
type Briefing = ReturnType<typeof briefing>;
export function OpenThreadsCard({
  items,
  busyId = "",
  error = "",
  onOpenSource,
  onComplete,
  onArchive,
}: {
  items: OpenThreadItem[];
  busyId?: string;
  error?: string;
  onOpenSource?: (item: OpenThreadItem) => void;
  onComplete?: (item: OpenThreadItem) => void;
  onArchive?: (item: OpenThreadItem) => void;
}) {
  const t = useText();
  return (
    <section className="open-threads-card" aria-label={t("Open threads", "미결 과제")}>
      <div className="open-threads-head">
        <h2>{t("Active Open Threads", "진행 중인 대화")}</h2>
        <StatusBadge tone={items.length ? "info" : "neutral"}>
          {t("{count}", "{count}개", { count: items.length })}
        </StatusBadge>
      </div>
      <ErrorLine>{error}</ErrorLine>
      {items.length ? (
        <ul className="open-threads-list">
          {items.map((item) => {
            const dueState = classifyOpenThreadDue(item.dueAt);
            const dueMeta = dueState === "none" ? null : openThreadDueMeta(t, dueState);
            const busy = busyId === item.id;
            return (
              <li key={item.id} className="open-threads-item">
                <div className="open-threads-meta">
                  <StatusBadge tone="neutral">
                    {openThreadSourceLabel(t, item.sourceKind) || item.sourceKind}
                  </StatusBadge>
                  <StatusBadge tone="neutral">{tagLabel(item.org)}</StatusBadge>
                  {dueMeta && <StatusBadge tone={dueMeta.tone}>{dueMeta.label}</StatusBadge>}
                  {item.routineId && <StatusBadge tone="info">{t("Routine", "루틴")}</StatusBadge>}
                  {item.dueAt && <time>{item.dueAt.slice(0, 10)}</time>}
                  <span className="open-threads-ref">{item.sourceRef}</span>
                </div>
                <strong>{item.title}</strong>
                <div className="open-threads-actions">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={() => onOpenSource?.(item)}
                  >
                    {item.routineId
                      ? t("Open routine", "루틴 열기")
                      : t("Open source", "출처 열기")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    onClick={() => onComplete?.(item)}
                  >
                    {t("Done", "완료")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={() => onArchive?.(item)}
                  >
                    {t("Archive", "보관")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="open-threads-empty">
          {t("No open threads to take care of right now.", "지금 챙겨야 할 미결 과제가 없어요.")}
        </p>
      )}
    </section>
  );
}
const stateLabels = (t: Text): Record<string, string> => ({
  waiting: t("Needs attention", "확인 필요"),
  running: t("Running", "실행 중"),
});
const useBriefing = (sessionId: string, onOpened: () => void) => {
  const t = useText();
  const local = useWorkspaceSelect(
    briefing,
    (a: Briefing, b: Briefing) =>
      a.projects === b.projects &&
      a.waiting === b.waiting &&
      a.running === b.running &&
      sameRows(a.cards, b.cards),
  );
  const { overview, ...status } = useTodayOverview(useWorkspaceSelect(activityKey, Object.is));
  const shared = {
    suggestions: overview?.suggestions ?? [],
    pendingProposals: overview?.pendingProposals,
    openThreads: overview?.openThreads ?? [],
    ...status,
    sessionId,
    onOpened,
  };
  const readable = local.cards.map((c) => ({
    ...c,
    last: c.last ? activityText(t, c.last, c.lastDetail) : undefined,
  }));
  if (!overview) {
    const cards = readable
      .slice(0, 5)
      .map((c) => ({ ...c, label: sessionStatusText(t, c.statusKind) }));
    return { ...local, ...shared, cards };
  }
  const state = new Map(overview.cards.map((c) => [c.thread, c.state]));
  const labels = stateLabels(t);
  const rank = (id: string) => ["waiting", "running"].indexOf(state.get(id) ?? "") + 1 || 3;
  return {
    ...overview,
    ...shared,
    cards: readable
      .map((c) => {
        const known = state.get(c.id) ?? "";
        return labels[known]
          ? { ...c, status: known as typeof c.status, label: labels[known] }
          : { ...c, label: sessionStatusText(t, c.statusKind) };
      })
      .sort((x, y) => rank(x.id) - rank(y.id))
      .slice(0, 5),
  };
};
function welcomeTitle(t: Text, waiting: number, running: number) {
  if (waiting) return t("Something needs your attention.", "확인이 필요한 일이 있어요.");
  if (running) return t("Working on the tasks you assigned.", "맡겨 둔 작업을 진행하고 있어요.");
  return t("Let's sort out today's to-dos together.", "오늘 할 일을 같이 정리해요.");
}
function projectCount(t: Text, count: number) {
  return count === 1
    ? t("1 project", "1개 프로젝트")
    : t("{count} projects", "{count}개 프로젝트", { count });
}
function TodayWelcome({ projects, waiting, running }: Briefing) {
  const t = useText();
  return (
    <>
      <div className="today-welcome">
        <div>
          <p>{t("Hello!", "안녕하세요!")}</p>
          <h1>{welcomeTitle(t, waiting, running)}</h1>
          <p>
            {t(
              "{projects} · Needs attention {waiting} · Running {running}",
              "{projects} · 확인 필요 {waiting} · 실행 중 {running}",
              { projects: projectCount(t, projects), waiting, running },
            )}
          </p>
        </div>
      </div>
      <div className="t2e-message">
        <strong>
          <img
            className="chat-avatar"
            src="/brand/t2e-face-64.webp"
            width={28}
            height={28}
            alt=""
          />
          {t("Tii", "티이")}
        </strong>
        <p>
          {nativeWorkspace
            ? t(
                "Ask about today's work or hand over a to-do. Development work runs in linked projects.",
                "오늘의 업무를 물어보거나 할 일을 맡겨 주세요. 개발 작업은 연결된 프로젝트에서 진행해요.",
              )
            : t(
                "This is a screen preview. Projects and real run status connect in the Mac app.",
                "화면 미리보기예요. 프로젝트와 실제 실행 상태는 Mac 앱에서 연결됩니다.",
              )}
        </p>
      </div>
    </>
  );
}
function TodayBriefing({
  summary,
  onOpen,
}: {
  summary: ReturnType<typeof useBriefing>;
  onOpen: Launch;
}) {
  const t = useText();
  const { projects, cards, openThreads, refresh, sessionId, onOpened } = summary;
  const { threadBusy, threadError, openSource, updateThread } = useThreadActions(refresh);
  return (
    <>
      <div className="briefing-cards">
        {cards.map((s) => (
          <article key={s.id}>
            <div className="briefing-meta">
              <span>{s.project}</span>
              <span>{s.label}</span>
            </div>
            <h3>{s.title}</h3>
            <p>
              {s.last ||
                t(
                  "You can check the chat and task history.",
                  "대화와 작업 기록을 확인할 수 있어요.",
                )}
            </p>
            <Button variant="outline" onClick={() => onOpen("", s.projectId, s.id, s.provider)}>
              {s.status === "waiting"
                ? t("Review request", "요청 확인하기")
                : t("Continue chat", "대화 이어가기")}
              <ArrowRight size={14} />
            </Button>
          </article>
        ))}
        {!cards.length && (
          <article>
            <FolderOpen size={22} />
            <h3>
              {projects
                ? t("Start a new task", "새 작업을 시작해 보세요")
                : t("Connect a project", "프로젝트를 연결해 주세요")}
            </h3>
            <p>
              {t(
                "Claude Code and Codex read the same project memory as they work.",
                "Claude Code와 Codex가 같은 프로젝트 기억을 읽고 작업해요.",
              )}
            </p>
            <Button variant="outline" onClick={() => onOpen("")}>
              {t("Open project", "프로젝트 열기")}
            </Button>
          </article>
        )}
      </div>
      <OpenThreadsCard
        items={openThreads}
        busyId={threadBusy}
        error={threadError}
        onOpenSource={openSource}
        onComplete={(item) => void updateThread(item, "complete")}
        onArchive={(item) => void updateThread(item, "archive")}
      />
      <JournalPanel org="all" compact />
      <TodaySuggestionsSection
        items={summary.pendingProposals ?? []}
        sessionId={sessionId}
        onRefresh={refresh}
        onOpened={onOpened}
      />
    </>
  );
}
export function TodayWorkspace({
  historyId,
  setHistoryId,
  org,
  composeBot = false,
  onDraftOpened,
  onProject,
}: {
  org: string;
  historyId: string;
  setHistoryId: (id: string) => void;
  composeBot?: boolean;
  onDraftOpened?: () => void;
  onProject: (seed: WorkSeed) => void;
}) {
  const t = useText();
  const notices = useTodayNotices();
  const [voiceActive, setVoiceActive] = useState(false);
  const draftKey = historyId ? `t2e.today.draft:${historyId}` : "t2e.today.draft";
  const attachment = useComposerAttachments(`today:${historyId || "all"}`);
  const { assistantProjects } = useWorkspaceProjects("all");
  const assistantSessions = useOrgSessions("all", "assistant");
  const syncError = useWorkspaceError();
  const data = { assistantProjects, assistantSessions, error: syncError };
  const { open, setScope } = useWorkbench();
  const chosenRunnerThread = useRef<string | null>(null);
  const onboardingRunner = useOnboardingRunner();
  const [seenOnboardingRunner, setSeenOnboardingRunner] = useState<Provider | null>(null);
  const [provider, setProvider] = useState<Provider>("claude");
  const [settings, setSettings] = useState(() => ({
    claude: savedModelSelection("claude"),
    codex: savedModelSelection("codex"),
    gemini: savedModelSelection("gemini"),
  }));
  const [pendingSettings, setPendingSettings] = useState<Preference[] | null>(null);
  signals.settingsChange.useOn(() =>
    setSettings({
      claude: savedModelSelection("claude"),
      codex: savedModelSelection("codex"),
      gemini: savedModelSelection("gemini"),
    }),
  );
  const [permission, setPermission] = useState<PermissionMode>("guarded");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const globalProject =
    data.assistantProjects.find((p) => p.org === org) ??
    data.assistantProjects.find((p) => p.org === "all");
  const current = currentToday(data.assistantSessions, globalProject?.id);
  const history = data.assistantSessions.find((s) => s.id === historyId);
  const assistant = history ?? current;
  useUiRequest(assistant?.projectId, assistant?.id, draftKey);
  const assistantId = assistant?.id || "";
  const assistantProject = history
    ? data.assistantProjects.find((p) => p.id === history.projectId)
    : globalProject;
  const sessionPermission = assistant?.permissionMode;
  const [seenPermission, setSeenPermission] = useState<{
    id: string;
    mode?: PermissionMode;
  } | null>(null);
  if (
    !seenPermission ||
    seenPermission.id !== assistantId ||
    seenPermission.mode !== sessionPermission
  ) {
    setSeenPermission({ id: assistantId, mode: sessionPermission });
    setPermission(sessionPermission ?? "guarded");
  }
  const quote = useQuote(assistant?.id);
  const editForm = useRef<HTMLFormElement>(null);
  const queueEdit = useFollowupComposer(assistant?.id, !busy, editForm);
  const active = !!assistant && ["running", "waiting", "queued"].includes(assistant.status);
  const sessionProvider = assistant?.provider;
  const [seenProvider, setSeenProvider] = useState<{ id: string; provider?: Provider } | null>(
    null,
  );
  if (
    !seenProvider ||
    seenProvider.id !== assistantId ||
    seenProvider.provider !== sessionProvider
  ) {
    setSeenProvider({ id: assistantId, provider: sessionProvider });
    if (sessionProvider) setProvider(sessionProvider);
  }
  useEffect(() => {
    const isNewChoice = !!onboardingRunner && seenOnboardingRunner !== onboardingRunner;
    const isRunnerDecided = !!sessionProvider || !!chosenRunnerThread.current;
    if (!isNewChoice || isRunnerDecided) return;
    setSeenOnboardingRunner(onboardingRunner);
    setProvider(onboardingRunner);
  });
  const { context, target } = useComposerSession(assistant, provider);
  const chatOrg = assistantProject?.org || org;
  const route = useChatRoute(assistant, provider, chatOrg);
  const selection = route.selection ?? settings[provider];
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (!composeBot || !input.current) return;
    const field = input.current;
    updateDraft(draftKey, (draft) => {
      const botPrefix = (text: Text) => text("Create a bot: ", "봇 만들어 줘: ");

      const last = draft.split("\n\n").at(-1) ?? "";
      if (last.startsWith(botPrefix(textFor("ko"))) || last.startsWith(botPrefix(textFor("en"))))
        return draft;
      const prefix = botPrefix(t);
      return draft.trim() ? `${draft}\n\n${prefix}` : prefix;
    });
    const next = readDraft(draftKey) ?? "";
    if (field.value !== next) field.value = next;
    field.focus({ preventScroll: true });
    field.setSelectionRange(next.length, next.length);
    onDraftOpened?.();
  }, [composeBot, draftKey, t, onDraftOpened]);
  const peers = usePeerMentions(chatOrg);
  useAppToolEvents(assistant, true, open);
  const runError = useRunError(assistantId);
  const todayFailed = { en: "Could not finish today's task.", ko: "오늘 작업을 마치지 못했어요." };
  useFailureToast(`today-${useId()}`, error || runError.reason, todayFailed);
  const submission = useSubmittedDraft(`today:${historyId || "all"}`, data.assistantSessions);
  const stopControls = useStopControls(assistant, active, call, submission.pending.at(-1)?.text);
  const conversation =
    !!assistant?.messages.length || !!submission.pending.length || !!submission.failedItems.length;
  const follow = useTranscriptFollow(
    scroll,
    stick,
    assistantId,
    submission.pending.length ? submission.pending : assistant?.messages,
  );
  useEffect(() => {
    setScope(`all:assistant:${assistantProject?.id || ""}:${assistantId}`);
  }, [assistantId, assistantProject?.id, setScope]);
  const newAssistant = () =>
    history
      ? setHistoryId("")
      : setError(
          t(
            "Today continues as one chat. You can open a new session in a project.",
            "오늘은 한 대화로 이어져요. 새 세션은 프로젝트에서 열 수 있어요.",
          ),
        );
  async function sendDraft(input: string | FailedEntry, immediate = false) {
    if (voiceActive || (!active && route.pending) || route.error) return;
    if (!submission.claim()) return;
    const draft =
      typeof input === "string"
        ? {
            text: withQuote(slash.current?.prepare(input) ?? input, quote),
            files: attachment.files,
          }
        : input;
    const { text } = draft;
    stick.current = true;
    setBusy(true);
    runError.clear();
    setError("");
    const clientMessageId = submission.begin(draft, assistant);
    if (typeof input === "string") {
      if (assistant) setQuote(assistant.id, null);
      clearDraft(draftKey);
      attachment.clear();
    }
    return await attempt(
      async () => {
        const attachments = draft.files.map(({ name, dataUrl }) => ({ name, dataUrl }));
        if (
          shouldRouteInlineMeeting({
            spaceKind: "today",
            text,
            bots: currentBots(),
            peers,
            org: chatOrg,
            hasCustomProvider: !!selection.customProviderId,
            isFollowup: !!history || active || !!assistant?.followUps?.length,
            hasAttachments: !!attachments.length,
          })
        ) {
          const council = await call("today_council", {
            prompt: text,
            clientMessageId,
            org: chatOrg,
            peers,
            sessionId: assistantId,
            provider,
            model: settings[provider].model,
          });
          if (council.council) {
            const meeting =
              council.sessionId && council.sessionId !== assistantId ? council.sessionId : "";
            if (council.sessionId) submission.landed(clientMessageId, council.sessionId);
            submission.accepted(clientMessageId, meeting ? `today:${meeting}` : undefined);
            if (meeting) setHistoryId(meeting);
            void workspaceStore.refresh();
            return;
          }
        }
        if (assistant && (active || assistant.followUps?.length)) {
          await call("submit_followup", {
            sessionId: assistant.id,
            clientMessageId,
            prompt: text,
            provider,
            manualRunner: !!assistantId && chosenRunnerThread.current === assistantId,
            immediate,
            attachments,
          });
        } else {
          const started = await call("start_assistant", {
            manualRunner: !!assistantId && chosenRunnerThread.current === assistantId,
            clientMessageId,
            org: assistantProject?.org || org,
            provider,
            prompt: text,
            sessionId: assistantId || null,
            ...selection,
            model: selection.model || null,
            effort: selection.effort || null,
            permissionMode: permission,
            attachments,
          });
          chosenRunnerThread.current = null;
          if (typeof started === "string") submission.landed(clientMessageId, started);
        }
        submission.accepted(clientMessageId);
        void workspaceStore.refresh();
      },
      () => submission.reject(draft, clientMessageId),
      () => {
        submission.release();
        setBusy(false);
      },
    );
  }
  const [modelRequest, setModelRequest] = useState(0);
  const slash = useRef<ReturnType<typeof useSlashLauncher> | null>(null);
  const launcher = {
    provider,
    projectId: assistantProject?.id,
    session: target,
    mention: { peers, org: chatOrg, disabled: queueEdit.editing },
    onAttach: attachment.pick,
    onModel: () => setModelRequest((v) => v + 1),
    onNew: useHandler(newAssistant),
  };
  const launch = (text: string, projectId?: string, sessionId?: string, p = provider) => {
    if (queueEdit.editing) {
      void queueEdit.save();
      return;
    }
    if (slash.current?.execute(text)) return;
    if (assistant && (active || assistant.followUps?.length) && !projectId && !sessionId) {
      void sendDraft(text);
      return;
    }
    const change = attachment.files.length ? null : settingRequest(text);
    if (change !== null) {
      if (change.length) setPendingSettings(change);
      else open("settings");
      clearDraft(draftKey);
      return;
    }
    if (!attachment.files.length && asksForWeather(text)) {
      open("weather");
      return;
    }
    const claimed = attachment.files.length
      ? null
      : claimAddonText(readInstalledAddons(), text, org);
    if (claimed) {
      open(claimed);
      clearDraft(draftKey);
      return;
    }
    if ((text.trim() || attachment.files.length) && !projectId && !sessionId) {
      if (nativeWorkspace && !remoteWorkspace) void sendDraft(text);
      else
        setError(
          t(
            "This screen is a preview. Open the T2E app on the Mac to send a chat.",
            "이 화면은 미리보기예요. 대화를 보내려면 Mac의 T2E 앱을 열어 주세요.",
          ),
        );
      return;
    }
    openProject(text, projectId, sessionId, p, attachment.files);
    attachment.clear();
  };
  const openProject = (
    text: string,
    projectId?: string,
    sessionId?: string,
    p = provider,
    attachments?: WorkSeed["attachments"],
  ) => {
    onProject({
      prompt: text,
      provider: p,
      ...settings[p],
      projectId,
      sessionId,
      attachments,
      nonce: Date.now(),
    });
  };
  const summary = useBriefing(current?.id || "", () => setHistoryId(""));
  const shouldShowStatus =
    assistant && shouldShowTodayStatus(assistant) && !submission.isPreviousFailure(assistant);
  const lastActivity = lastActivityText(t, assistant?.activities);
  const transcriptMeta = shouldShowStatus ? (
    <div className="transcript-meta">
      <output className="muted">
        {sessionStatusLabel(assistant, t)}
        {active && lastActivity ? ` · ${lastActivity}` : ""}
      </output>
    </div>
  ) : undefined;
  useEffect(() => () => flushDraft(draftKey), [draftKey]);
  const reply = quote && assistantId && <ReplyChip sessionId={assistantId} quote={quote} />;
  const send = useHandler(() => launch(readDraft(draftKey) ?? ""));
  const stop = useHandler(() => {
    void stopControls.stop().catch((e) => setError(errorMessage(e, todayFailed)));
  });
  return (
    <FollowupComposerContext.Provider value={queueEdit.context}>
      <section className={`today-workspace ${conversation ? "is-conversation" : ""}`}>
        <ChatLoading session={assistant} />
        <div className="today-scroll" ref={scroll} onScroll={follow.onScroll}>
          <div className="today-content">
            {!conversation && <TodayWelcome {...summary} />}
            <ErrorLine>{data.error}</ErrorLine>
            <StorageNotice
              onCleanup={(request) => {
                updateDraft(draftKey, (draft) => {
                  if (draft.includes(request)) return draft;
                  return draft.trim() ? `${draft}\n\n${request}` : request;
                });
                input.current?.focus({ preventScroll: true });
              }}
            />
            {pendingSettings && (
              <SettingsConfirmation
                items={pendingSettings}
                onDone={() => setPendingSettings(null)}
              />
            )}
            <div className="today-conversation" aria-live="polite">
              {assistant && (
                <DecisionRenderer
                  value={(a, sessionId) => (
                    <ApprovalCard
                      key={a.id}
                      approval={a}
                      onAnswer={async (allow, answers) => {
                        await attempt(
                          () =>
                            answerWithRefresh(
                              () =>
                                call("answer_work", {
                                  sessionId,
                                  approvalId: a.id,
                                  allow,
                                  answers,
                                }),
                              () => workspaceStore.refresh(),
                            ),
                          (e) => {
                            setError(errorMessage(e, todayFailed));
                          },
                        );
                      }}
                    />
                  )}
                >
                  <VirtualMessages
                    key={assistant.id}
                    session={assistant}
                    projectId={assistant.projectId}
                    name={t("Tii", "티이")}
                    scrollRef={scroll}
                    beforeReply={transcriptMeta}
                    notices={notices}
                  />
                </DecisionRenderer>
              )}
              {!assistant && <NoticeGroups notices={notices} />}
              <SubmittedMessage
                drafts={submission.pending}
                failed={submission.failedItems}
                retryDisabled={busy}
                onRetry={(item) => void sendDraft(item)}
                onDismiss={(id) => {
                  submission.dismissFailed(id);
                  setError("");
                }}
                projectId={assistantProject?.id || ""}
              />
              {history && (
                <Button type="button" variant="outline" onClick={() => setHistoryId("")}>
                  {t("Back to all of Today", "전체 오늘로 돌아가기")}
                </Button>
              )}
              {hasDeploymentActivity(assistant) && <DeploymentChatCard session={assistant} />}
              {assistant?.error && !submission.isPreviousFailure(assistant) && (
                <ErrorLine>{errorMessage(assistant.error, todayFailed)}</ErrorLine>
              )}
            </div>
            {!conversation && <TodayBriefing summary={summary} onOpen={launch} />}
          </div>
        </div>
        <div className="today-composer-dock">
          {conversation && follow.away && (
            <LatestMessageButton className="transcript-latest" onClick={follow.latest} />
          )}
          <TodayBriefingPopover {...summary} />
          <ChatComposer
            formRef={editForm}
            inputRef={input}
            editor={queueEdit}
            attachment={attachment}
            className={`today-composer ${inputGroup}`}
            toolbarClass="today-composebar"
            label={t("Ask T2E", "T2E에게 요청")}
            placeholder={t("Tell T2E what to do", "T2E에게 할 일을 알려주세요")}
            draftKey={draftKey}
            voiceActive={voiceActive}
            onSend={send}
            deferSend={route.pending ? route.submitWhenReady : undefined}
            launcher={launcher}
            commands={slash}
            header={<ErrorLine>{route.error}</ErrorLine>}
            beforeFiles={reply}
            tools={{
              permission: { value: permission, onChange: setPermission, disabled: active },
              runner: {
                onChooseRunner: () => {
                  chosenRunnerThread.current = assistantId || null;
                },
                provider,
                disabled: active || busy || !!assistant?.followUps?.length,
                onChangeProvider: setProvider,
              },
              context,
              model: {
                openRequest: modelRequest,
                provider,
                ...selection,
                orgId: chatOrg === "all" ? null : chatOrg,
                disabled: active || busy || route.pending || !!assistant?.followUps?.length,
                newChat: !assistantId,
                onChange: (next) => {
                  route.choose(next);
                  if (!next.customProviderId)
                    setSettings((old) => ({
                      ...old,
                      [provider]: { model: next.model, effort: next.effort },
                    }));
                },
              },
              voice: {
                scope: `today:${assistantId}`,
                onActiveChange: setVoiceActive,
                disabled: busy,
              },
            }}
            actions={{
              running: active,
              busy,
              sendDisabled: route.pending || !!route.error,
              sendLabel: t("Send request", "요청 보내기"),
              stopping: stopControls.stopping,
              lastSent: stopControls.lastSent,
              onStop: stop,
            }}
          />
        </div>
      </section>
    </FollowupComposerContext.Provider>
  );
}
