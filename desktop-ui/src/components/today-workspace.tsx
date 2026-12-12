import { attempt } from "@/lib/attempt";
import { openCapture } from "@/lib/capture-records";
import { answerWithRefresh } from "@/lib/decision-format";
import { hasDeploymentActivity } from "@/lib/deployment-activity";
import { clearDraft, flushDraft, readDraft, saveDraft } from "@/lib/draft-storage";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { type JournalEntry, setTodoStatus } from "@/lib/journal-view";
import { tagLabel } from "@/lib/orgs";
import { PROVIDERS, type Provider, providerName } from "@/lib/providers";
import { mutateRecord, readRecords } from "@/lib/records";
import { setQuote, useQuote, withQuote } from "@/lib/reply-quote";
import { sessionStatusLabel } from "@/lib/session-status";
import { signals } from "@/lib/signals";
import { readStoredJson, writeStoredJson } from "@/lib/stored";
import { useUiRequest } from "@/lib/use-ui-request";
import { setAttachmentDraft } from "./composer-attachments";
import { CompactionNotice, ContextIndicator } from "./context-indicator";
import { deferred } from "./deferred";
import { FollowupComposerContext, useFollowupComposer } from "./followup-composer";
import { FollowupControls } from "./followup-controls";
import { LatestMessageButton } from "./latest-message-button";
import { ReplyChip } from "./reply-quote";
import {
  ContinueInProjectAction,
  InterruptedWorkBanner,
  extractInterruptedWorkForThread,
} from "./session-banners";
import { FailedDraft, SubmittedMessage, useSubmittedDraft } from "./submitted-draft";
import { Textarea } from "./ui/input";
import { inputGroup } from "./ui/rows";
import { Item } from "./ui/rows";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import { VoiceInput } from "./voice-input";
const DeploymentChatCard = deferred<
  React.ComponentProps<typeof import("./deployment-dashboard")["DeploymentChatCard"]>
>(() => import("./deployment-dashboard").then((m) => ({ default: m.DeploymentChatCard })));
import { claimAddonText, readInstalledAddons } from "@/features/addons/model";
import {
  mentionOf,
  perWorkspace,
  sameList,
  sameRows,
  useBots,
  useSession,
  useWorkspaceSelect,
} from "@/lib/bots";
import { withKeys } from "@/lib/keys";
import { type Preference, settingRequest } from "@/lib/settings";
import { useAppToolEvents } from "@/lib/use-app-tool-events";
import { useAutoGrow } from "@/lib/use-auto-grow";
import {
  orgScope,
  useOrgSessions,
  useWorkspaceError,
  useWorkspaceProjects,
} from "@/lib/use-workspace";
import {
  type PermissionMode,
  type Session,
  call,
  nativeWorkspace,
  remoteWorkspace,
} from "@/lib/workspace";
import { workspaceStore } from "@/lib/workspace-store";
import { ArrowRight, ArrowUp, FolderOpen, Square } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AgentMark } from "./agent-mark";
import { ApprovalCard } from "./approval-card";
import { useComposerAttachments } from "./composer-attachments";
import { ComposerTools } from "./composer-tools";
import { JournalPanel } from "./journal-panel";
import { ModelSettings, savedModelSelection, useChatRoute } from "./model-settings";
import { PermissionControl } from "./permission-control";
import type { WorkSeed } from "./project-workspace";
import { SettingsConfirmation } from "./settings-panel";
import { useSlashLauncher } from "./slash-launcher";
import { NoticeGroups, useTodayNotices } from "./today-notices";
import { StorageNotice } from "./today-storage-notice";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { VirtualMessages, useTranscriptFollow } from "./virtual-messages";
import { LazyDetails } from "./work-activities";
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
      label: sessionStatusLabel(s),
      last: s.activities.at(-1)?.text,
    })),
  };
});
type Briefing = ReturnType<typeof briefing>;
export type OpenThreadItem = {
  id: string;
  org: string;
  sourceKind: "journal" | "notice" | "routine" | string;
  sourceId: string;
  sourceRef: string;
  title: string;
  dueAt?: string | null;
  projectId?: string | null;
  routineId?: string | null;
};

export type OpenThreadDueState = "overdue" | "soon" | "scheduled" | "none";

export function classifyOpenThreadDue(
  dueAt: string | null | undefined,
  now = Date.now(),
): OpenThreadDueState {
  const raw = dueAt?.trim();
  if (!raw) return "none";
  const ts = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? new Date(`${raw}T23:59:59`).getTime()
    : Date.parse(raw);
  if (!Number.isFinite(ts)) return "none";
  if (ts < now) return "overdue";
  if (ts - now <= 24 * 60 * 60 * 1000) return "soon";
  return "scheduled";
}

const OPEN_THREAD_SOURCE_LABEL: Record<string, string> = {
  journal: "할 일",
  notice: "답장 필요",
  routine: "리마인더",
};

const OPEN_THREAD_DUE_META: Record<
  Exclude<OpenThreadDueState, "none">,
  { label: string; tone: StatusTone }
> = {
  overdue: { label: "마감 지남", tone: "error" },
  soon: { label: "마감 임박", tone: "warning" },
  scheduled: { label: "예정", tone: "info" },
};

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
  return (
    <section className="open-threads-card" aria-label="미결 과제">
      <div className="open-threads-head">
        <h2>Active Open Threads</h2>
        <StatusBadge tone={items.length ? "info" : "neutral"}>{items.length}개</StatusBadge>
      </div>
      {error && <p role="alert">{error}</p>}
      {items.length ? (
        <ul className="open-threads-list">
          {items.map((item) => {
            const dueState = classifyOpenThreadDue(item.dueAt);
            const dueMeta = dueState === "none" ? null : OPEN_THREAD_DUE_META[dueState];
            const busy = busyId === item.id;
            return (
              <li key={item.id} className="open-threads-item">
                <div className="open-threads-meta">
                  <StatusBadge tone="neutral">
                    {OPEN_THREAD_SOURCE_LABEL[item.sourceKind] || item.sourceKind}
                  </StatusBadge>
                  <StatusBadge tone="neutral">{tagLabel(item.org)}</StatusBadge>
                  {dueMeta && <StatusBadge tone={dueMeta.tone}>{dueMeta.label}</StatusBadge>}
                  {item.routineId && <StatusBadge tone="info">루틴</StatusBadge>}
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
                    {item.routineId ? "루틴 열기" : "출처 열기"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    onClick={() => onComplete?.(item)}
                  >
                    완료
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={() => onArchive?.(item)}
                  >
                    보관
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="open-threads-empty">지금 챙겨야 할 미결 과제가 없어요.</p>
      )}
    </section>
  );
}

type Overview = {
  projects: number;
  waiting: number;
  running: number;
  cards: { thread: string; state: string }[];
  openThreads?: OpenThreadItem[];
};
const activityKey = perWorkspace((data) =>
  data.sessions.map((s) => `${s.id}:${s.status}:${s.updatedAt}:${s.archived}`).join("|"),
);
const stateLabels: Record<string, string> = { waiting: "확인 필요", running: "실행 중" };
const useBriefing = () => {
  const local = useWorkspaceSelect(
    briefing,
    (a: Briefing, b: Briefing) =>
      a.projects === b.projects &&
      a.waiting === b.waiting &&
      a.running === b.running &&
      sameRows(a.cards, b.cards),
  );
  const key = useWorkspaceSelect(activityKey, Object.is);
  const [refreshNonce, setRefreshNonce] = useState(0);
  signals.recordsChange.useOn(() => setRefreshNonce((n) => n + 1));
  signals.noticeChange.useOn(() => setRefreshNonce((n) => n + 1));
  const [overviewState, setOverviewState] = useState<{ key: string; value: Overview } | null>(null);
  useEffect(() => {
    if (!nativeWorkspace || remoteWorkspace) return;
    let live = true;
    const marker = `${key}:${refreshNonce}`;
    ignoreOptional(
      call<Overview>("today_overview", { organization: null }).then((value) => {
        if (live) setOverviewState({ key: marker, value });
      }),
    );
    return () => {
      live = false;
    };
  }, [key, refreshNonce]);
  const refresh = () => setRefreshNonce((n) => n + 1);
  const overview = overviewState?.value ?? null;
  if (!overview)
    return {
      ...local,
      cards: local.cards.slice(0, 5),
      openThreads: [] as OpenThreadItem[],
      refresh,
    };
  const state = new Map(overview.cards.map((c) => [c.thread, c.state]));
  const rank = (id: string) => ["waiting", "running"].indexOf(state.get(id) ?? "") + 1 || 3;
  return {
    projects: overview.projects,
    waiting: overview.waiting,
    running: overview.running,
    openThreads: overview.openThreads ?? [],
    refresh,
    cards: local.cards
      .map((c) => {
        const known = state.get(c.id) ?? "";
        return stateLabels[known]
          ? { ...c, status: known as typeof c.status, label: stateLabels[known] }
          : c;
      })
      .sort((x, y) => rank(x.id) - rank(y.id))
      .slice(0, 5),
  };
};
function TodayWelcome() {
  const { projects, waiting, running } = useBriefing();
  return (
    <>
      <div className="today-welcome">
        <div>
          <p>안녕하세요!</p>
          <h1>
            {waiting
              ? "확인이 필요한 일이 있어요."
              : running
                ? "맡겨 둔 작업을 진행하고 있어요."
                : "오늘 할 일을 같이 정리해요."}
          </h1>
          <p>
            {projects}개 프로젝트 · 확인 필요 {waiting} · 실행 중 {running}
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
          티이
        </strong>
        <p>
          {nativeWorkspace
            ? "오늘의 업무를 물어보거나 할 일을 맡겨 주세요. 개발 작업은 연결된 프로젝트에서 진행해요."
            : "화면 미리보기예요. 프로젝트와 실제 실행 상태는 Mac 앱에서 연결됩니다."}
        </p>
      </div>
    </>
  );
}
function TodayBriefing({
  onOpen,
  onAgents,
  onRoutines,
}: { onOpen: Launch; onAgents: () => void; onRoutines: () => void }) {
  const { projects, waiting, running, cards, openThreads, refresh } = useBriefing();
  const [threadBusy, setThreadBusy] = useState("");
  const [threadError, setThreadError] = useState("");

  function openSource(item: OpenThreadItem) {
    if (item.routineId) {
      onRoutines();
      return;
    }
    if (/^https?:\/\//i.test(item.sourceRef)) {
      signals.openChatLink.send({ url: item.sourceRef, org: item.org });
      return;
    }
    if (item.sourceKind === "notice") {
      setThreadError("");
      void attempt(
        () => call("inbox_open", { org: item.org, id: item.sourceId }),
        (e) => setThreadError(errorMessage(e, "원문 알림을 열지 못했어요.")),
      );
      return;
    }
    openCapture({ view: "todo", id: item.sourceId });
  }

  async function completeThread(item: OpenThreadItem) {
    setThreadBusy(item.id);
    setThreadError("");
    await attempt(
      async () => {
        if (item.sourceKind === "journal") {
          const rows = await readRecords<JournalEntry[]>("journal", []);
          const row = rows.find((r) => r.id === item.sourceId);
          if (row) {
            await mutateRecord(
              "journal",
              row.id,
              setTodoStatus(row, "done", undefined, "오늘에서 완료"),
              row,
            );
          }
        } else if (item.sourceKind === "notice") {
          await call("inbox_mark", { org: item.org, id: item.sourceId, read: true });
        } else if (item.sourceKind === "routine") {
          await call("chat_routine_toggle", {
            id: item.routineId ?? item.sourceId,
            enabled: false,
            expected: true,
          });
        }
        refresh();
      },
      (e) => setThreadError(errorMessage(e, "미결 과제를 완료하지 못했어요.")),
      () => setThreadBusy(""),
    );
  }

  async function archiveThread(item: OpenThreadItem) {
    setThreadBusy(item.id);
    setThreadError("");
    await attempt(
      async () => {
        if (item.sourceKind === "notice") {
          await call("inbox_mark", { org: item.org, id: item.sourceId, archived: true });
        } else if (item.sourceKind === "journal") {
          const rows = await readRecords<JournalEntry[]>("journal", []);
          const row = rows.find((r) => r.id === item.sourceId);
          if (row) {
            await mutateRecord("journal", row.id, null, row);
          }
        } else if (item.sourceKind === "routine") {
          await call("chat_routine_toggle", {
            id: item.routineId ?? item.sourceId,
            enabled: false,
            expected: true,
          });
        }
        refresh();
      },
      (e) => setThreadError(errorMessage(e, "미결 과제를 보관하지 못했어요.")),
      () => setThreadBusy(""),
    );
  }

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
            <p>{s.last || "대화와 작업 기록을 확인할 수 있어요."}</p>
            <ResumeButton session={s} onOpen={onOpen} />
          </article>
        ))}
        {!cards.length && (
          <article>
            <FolderOpen size={22} />
            <h3>{projects ? "새 작업을 시작해 보세요" : "프로젝트를 연결해 주세요"}</h3>
            <p>Claude Code와 Codex가 같은 프로젝트 기억을 읽고 작업해요.</p>
            <Button variant="outline" onClick={() => onOpen("")}>
              프로젝트 열기
            </Button>
          </article>
        )}
      </div>
      <OpenThreadsCard
        items={openThreads}
        busyId={threadBusy}
        error={threadError}
        onOpenSource={openSource}
        onComplete={(item) => void completeThread(item)}
        onArchive={(item) => void archiveThread(item)}
      />
      <JournalPanel org="all" compact />
      <Button variant="ghost" size="xs" className="today-status" onClick={onAgents}>
        실행 중 {running} · 확인 대기 {waiting}
        <ArrowRight size={15} />
      </Button>
    </>
  );
}
function ResumeButton({
  session: s,
  onOpen,
}: {
  session: Pick<Session, "id" | "projectId" | "provider" | "status">;
  onOpen: (text: string, projectId?: string, sessionId?: string, provider?: Provider) => void;
}) {
  return (
    <Button variant="outline" onClick={() => onOpen("", s.projectId, s.id, s.provider)}>
      {s.status === "waiting" ? "요청 확인하기" : "대화 이어가기"}
      <ArrowRight size={14} />
    </Button>
  );
}
export function TodayWorkspace({
  org,
  composeBot = false,
  onDraftOpened,
  onProject,
}: {
  org: string;
  composeBot?: boolean;
  onDraftOpened?: () => void;
  onProject: (seed: WorkSeed) => void;
}) {
  const notices = useTodayNotices();
  const [voiceActive, setVoiceActive] = useState(false);
  const attachment = useComposerAttachments("today:all");
  const { projects: ownProjects, assistantProjects } = useWorkspaceProjects("all");
  const assistantSessions = useOrgSessions("all", "assistant");
  const syncError = useWorkspaceError();
  const data = { assistantProjects, assistantSessions, error: syncError };
  const { open, setScope, pinMedia } = useWorkbench();
  const [prompt, setPrompt] = useState(() => {
    const draft = readDraft("t2e.today.draft") || "";
    const prefix = "봇 만들어 줘: ";
    if (!composeBot || draft.split("\n\n").at(-1)?.startsWith(prefix)) return draft;
    return draft.trim() ? `${draft}\n\n${prefix}` : prefix;
  });
  useEffect(() => {
    saveDraft("t2e.today.draft", prompt);
  }, [prompt]);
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
  const [ackedInterrupted, setAckedInterrupted] = useState<string[]>(() =>
    readStoredJson<string[]>("t2e.interrupted-work-acked", []),
  );
  const acknowledgeInterrupted = (ids: string[]) => {
    const next = [...new Set([...ackedInterrupted, ...ids])];
    setAckedInterrupted(next);
    writeStoredJson("t2e.interrupted-work-acked", next);
  };
  const globalProject = data.assistantProjects.find((p) => p.org === org);
  const [historyId, setHistoryId] = useState("");
  signals.assistantResume.useOn((detail) =>
    setHistoryId((detail as { sessionId: string }).sessionId),
  );
  const history = data.assistantSessions.find(
    (s) => s.id === historyId && s.projectId !== globalProject?.id,
  );
  const assistant =
    history ??
    data.assistantSessions
      .filter((s) => s.projectId === globalProject?.id && !s.archived && !s.kind)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  useUiRequest(assistant?.projectId, assistant?.id, setPrompt);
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
  const engine = provider;
  const chatOrg = assistantProject?.org || org;
  const route = useChatRoute(assistant, engine, chatOrg);
  const selection = route.selection ?? settings[engine];
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (!composeBot || !input.current) return;
    const field = input.current;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    onDraftOpened?.();
  }, [composeBot, onDraftOpened]);
  const bots = useBots();
  const activeBots = useMemo(() => bots.filter((b) => b.status === "active"), [bots]);
  const mention = /(?:^|\s)@([^\s@{}]*)$/.exec(prompt)?.[1];
  const mentionMatches =
    mention === undefined || queueEdit.editing
      ? []
      : activeBots
          .filter((b) => b.name.toLowerCase().startsWith(mention.toLowerCase()))
          .slice(0, 6);
  useAutoGrow(input, queueEdit.value ?? prompt);
  useAppToolEvents(assistant, true, open, pinMedia);
  const submission = useSubmittedDraft(`today:${historyId || "all"}`, data.assistantSessions);
  const conversation = !!assistant?.messages.length || !!submission.pending.length;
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
      : setError("오늘은 한 대화로 이어져요. 새 세션은 프로젝트에서 열 수 있어요.");
  async function chat(input: string, immediate = false) {
    if (voiceActive || route.pending || route.error) return;
    if (slash.execute(input)) return;
    const text = withQuote(slash.prepare(input), quote);
    if (!submission.claim()) return;
    if (assistant) setQuote(assistant.id, null);
    stick.current = true;
    setBusy(true);
    setError("");
    const draft = { text, files: attachment.files };
    const clientMessageId = submission.begin(draft, assistant);
    setPrompt("");
    attachment.clear();
    clearDraft("t2e.today.draft");
    return await attempt(
      async () => {
        const attachments = draft.files.map(({ name, dataUrl }) => ({ name, dataUrl }));
        if (
          !selection.customProviderId &&
          !history &&
          !draft.files.length &&
          text.includes("@") &&
          activeBots.length
        ) {
          const council = await call<{ council: boolean; sessionId?: string }>("today_council", {
            prompt: text,
            clientMessageId,
            org: assistantProject?.org || org,
            sessionId: assistantId,
            provider: engine,
            model: settings[engine].model,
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
            immediate,
            attachments,
          });
        } else {
          const started = await call<string>("start_assistant", {
            clientMessageId,
            org: assistantProject?.org || org,
            provider: engine,
            prompt: text,
            sessionId: assistantId || null,
            ...selection,
            model: selection.model || null,
            effort: selection.effort || null,
            permissionMode: permission,
            attachments,
          });
          if (typeof started === "string") submission.landed(clientMessageId, started);
        }
        submission.accepted(clientMessageId);
        void workspaceStore.refresh();
      },
      (e) => {
        submission.reject(draft, clientMessageId);
        setError(errorMessage(e, "오늘 작업을 마치지 못했어요."));
      },
      () => {
        submission.release();
        setBusy(false);
      },
    );
  }

  const [modelRequest, setModelRequest] = useState(0);
  const slash = useSlashLauncher({
    provider: engine,
    projectId: assistantProject?.id,
    session: assistant,
    value: prompt,
    onChange: setPrompt,
    onAttach: attachment.pick,
    onModel: () => setModelRequest((v) => v + 1),
    onNew: newAssistant,
  });
  const launch = (text: string, projectId?: string, sessionId?: string, p = provider) => {
    if (queueEdit.editing) {
      void queueEdit.save();
      return;
    }
    if (slash.execute(text)) return;
    if (assistant && (active || assistant.followUps?.length) && !projectId && !sessionId) {
      void chat(text);
      return;
    }
    const change = attachment.files.length ? null : settingRequest(text);
    if (change !== null) {
      if (change.length) setPendingSettings(change);
      else open("settings");
      setPrompt("");
      return;
    }
    if (!attachment.files.length && /^날씨|날씨.*보여/.test(text.trim())) {
      open("weather");
      return;
    }
    const claimed = attachment.files.length
      ? null
      : claimAddonText(readInstalledAddons(), text, org);
    if (claimed) {
      open(claimed);
      setPrompt("");
      return;
    }
    if ((text.trim() || attachment.files.length) && !projectId && !sessionId) {
      if (nativeWorkspace && !remoteWorkspace) void chat(text);
      else setError("이 화면은 미리보기예요. 대화를 보내려면 Mac의 T2E 앱을 열어 주세요.");
      return;
    }
    onProject({
      prompt: text,
      provider: p,
      ...settings[p],
      projectId,
      sessionId,
      attachments: attachment.files,
      nonce: Date.now(),
    });
    attachment.clear();
  };
  const transcriptMeta = (
    <div className="transcript-meta">
      {assistant && !submission.isPreviousFailure(assistant) && (
        <output className="muted">
          {sessionStatusLabel(assistant)}
          {active && assistant.activities.at(-1)?.text
            ? ` · ${assistant.activities.at(-1)?.text}`
            : ""}
        </output>
      )}
    </div>
  );
  useEffect(() => () => flushDraft("t2e.today.draft"), []);
  return (
    <FollowupComposerContext.Provider value={queueEdit.context}>
      <section className={`today-workspace ${conversation ? "is-conversation" : ""}`}>
        <div className="today-scroll" ref={scroll} onScroll={follow.onScroll}>
          <div className="today-content">
            {!conversation && <TodayWelcome />}
            {data.error && <p role="alert">{data.error}</p>}
            <StorageNotice
              onCleanup={(request) => {
                setPrompt((draft) => {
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
              {(() => {
                const interruptedItems = extractInterruptedWorkForThread(assistant).filter(
                  (item) => !ackedInterrupted.includes(item.id),
                );
                if (!interruptedItems.length) return null;
                return (
                  <InterruptedWorkBanner
                    items={interruptedItems}
                    onDismiss={(item) => acknowledgeInterrupted([item.id])}
                    onAcknowledgeAll={() =>
                      acknowledgeInterrupted(interruptedItems.map((item) => item.id))
                    }
                  />
                );
              })()}
              {assistant && (
                <VirtualMessages
                  key={assistant.id}
                  session={assistant}
                  projectId={assistant.projectId}
                  name="티이"
                  scrollRef={scroll}
                  beforeReply={transcriptMeta}
                  notices={notices}
                />
              )}
              {!assistant && <NoticeGroups notices={notices} />}
              <SubmittedMessage
                drafts={submission.pending}
                projectId={assistantProject?.id || ""}
              />
              {history && (
                <Button type="button" variant="outline" onClick={() => setHistoryId("")}>
                  전체 오늘로 돌아가기
                </Button>
              )}
              {hasDeploymentActivity(assistant) && <DeploymentChatCard session={assistant} />}
              {conversation && assistant && ownProjects.length > 0 && (
                <ContinueInProjectAction
                  projects={ownProjects}
                  session={assistant}
                  provider={engine}
                  onContinue={(nextSeed) =>
                    onProject({
                      prompt: nextSeed.prompt,
                      projectId: nextSeed.projectId,
                      provider: nextSeed.provider,
                      ...settings[nextSeed.provider],
                      nonce: Date.now(),
                    })
                  }
                />
              )}
              {assistant?.approvals.map((a) => (
                <ApprovalCard
                  key={a.id}
                  approval={a}
                  onAnswer={async (allow, answers) => {
                    await attempt(
                      () =>
                        answerWithRefresh(
                          () =>
                            call("answer_work", {
                              sessionId: assistant.id,
                              approvalId: a.id,
                              allow,
                              answers,
                            }),
                          () => workspaceStore.refresh(),
                        ),
                      (e) => {
                        setError(errorMessage(e, "오늘 작업을 마치지 못했어요."));
                      },
                    );
                  }}
                />
              ))}
              {assistant?.error && !submission.isPreviousFailure(assistant) && (
                <p role="alert">{errorMessage(assistant.error, "오늘 작업을 마치지 못했어요.")}</p>
              )}
            </div>
            {!conversation && (
              <TodayBriefing
                onOpen={launch}
                onAgents={() => open("agents")}
                onRoutines={() => signals.navigate.send("routines")}
              />
            )}
          </div>
        </div>
        <div className="today-composer-dock">
          {conversation && follow.away && (
            <LatestMessageButton className="transcript-latest" onClick={follow.latest} />
          )}
          <form
            ref={editForm}
            className={`today-composer ${inputGroup} ${attachment.dragging ? "attachment-dragging" : ""}`}
            {...(queueEdit.editing ? {} : attachment.events)}
            onSubmit={(e) => {
              e.preventDefault();
              if (voiceActive) return;
              if (queueEdit.editing) {
                void queueEdit.save();
                return;
              }
              if ((prompt.trim() || attachment.files.length) && !attachment.loading) launch(prompt);
            }}
          >
            <CompactionNotice session={assistant} />
            {route.error && <p role="alert">{route.error}</p>}
            {error && (
              <p className="attachment-error" role="alert">
                {error}
              </p>
            )}
            {quote && assistant && !queueEdit.editing && (
              <ReplyChip sessionId={assistant.id} quote={quote} />
            )}
            <FailedDraft
              onDismiss={() => {
                submission.setFailed(null);
                setError("");
              }}
              draft={submission.failed}
              canRestore={!queueEdit.editing && !prompt && !attachment.files.length}
              onRestore={() => {
                if (submission.failed) {
                  setPrompt(submission.failed.text);
                  setAttachmentDraft("today:all", submission.failed.files);
                  submission.setFailed(null);
                  setError("");
                }
              }}
            />
            {queueEdit.editing ? (
              queueEdit.header
            ) : (
              <>
                {attachment.picker}
                {attachment.preview}
                {slash.menu}
                {!!mentionMatches.length && (
                  <div className="slash-menu mention-menu" aria-label="봇 부르기">
                    {mentionMatches.map((b) => (
                      <Item
                        size="sm"
                        type="button"
                        key={b.id}
                        onClick={() => {
                          setPrompt((p) => p.replace(/@[^\s@{}]*$/, `${mentionOf(b.name)} `));
                          input.current?.focus();
                        }}
                      >
                        <span>
                          <strong>{mentionOf(b.name)}</strong>
                          <small>{(b.responsibility.split("\n")[0] ?? "").slice(0, 60)}</small>
                        </span>
                      </Item>
                    ))}
                  </div>
                )}
              </>
            )}
            <Textarea
              bare
              ref={input}
              {...slash.inputProps}
              aria-label="T2E에게 요청"
              placeholder="T2E에게 할 일을 알려주세요"
              value={queueEdit.value ?? prompt}
              disabled={queueEdit.busy || voiceActive}
              maxLength={queueEdit.editing ? 50000 : undefined}
              onChange={(e) =>
                queueEdit.editing ? queueEdit.change(e.target.value) : setPrompt(e.target.value)
              }
              onKeyDown={(e) => {
                if (queueEdit.editing) {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    queueEdit.cancel();
                  } else if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    e.keyCode !== 229
                  ) {
                    e.preventDefault();
                    void queueEdit.save();
                  }
                  return;
                }
                if (slash.onKeyDown(e)) return;
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing &&
                  e.keyCode !== 229
                ) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />
            {queueEdit.editing ? (
              queueEdit.actions
            ) : (
              <div className="today-composebar compact-composebar">
                <ComposerTools onAttach={attachment.pick} />
                <PermissionControl value={permission} onChange={setPermission} disabled={active} />
                <Select
                  label="실행기"
                  disabled={active || busy || !!assistant?.followUps?.length}
                  iconOnly
                  value={engine}
                  onValueChange={(v) => setProvider(v as typeof provider)}
                  options={PROVIDERS.map((value) => ({
                    value,
                    label: providerName(value, true),
                    icon: <AgentMark provider={value} />,
                  }))}
                />
                <fieldset
                  data-block="div"
                  className="composer-model-group"
                  aria-label="컨텍스트와 모델"
                >
                  <ContextIndicator
                    session={assistant?.provider === engine ? assistant : undefined}
                  />
                  <ModelSettings
                    compact
                    openRequest={modelRequest}
                    provider={engine}
                    {...selection}
                    orgId={chatOrg === "all" ? null : chatOrg}
                    disabled={active || busy || route.pending || !!assistant?.followUps?.length}
                    newChat={!assistant}
                    onChange={(next) => {
                      route.choose(next);
                      if (!next.customProviderId)
                        setSettings((old) => ({
                          ...old,
                          [engine]: { model: next.model, effort: next.effort },
                        }));
                    }}
                  />
                </fieldset>
                <VoiceInput
                  scope={`today:${assistantId}`}
                  value={prompt}
                  onChange={setPrompt}
                  onActiveChange={setVoiceActive}
                  disabled={busy}
                />
                {active && (prompt.trim() || attachment.files.length) ? (
                  <FollowupControls disabled={voiceActive || busy || attachment.loading} />
                ) : active ? (
                  <Button
                    type="button"
                    aria-label="작업 중단"
                    onClick={() =>
                      assistant &&
                      void call("stop_work", { sessionId: assistant.id }).catch((e) =>
                        setError(errorMessage(e, "오늘 작업을 마치지 못했어요.")),
                      )
                    }
                  >
                    <Square size={16} />
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    disabled={
                      voiceActive ||
                      busy ||
                      route.pending ||
                      !!route.error ||
                      attachment.loading ||
                      (!prompt.trim() && !attachment.files.length)
                    }
                    aria-label="요청 보내기"
                  >
                    <ArrowUp size={18} />
                  </Button>
                )}
              </div>
            )}
          </form>
        </div>
      </section>
    </FollowupComposerContext.Provider>
  );
}
export function AgentActivity({
  org,
  onProject,
}: { org: string; onProject: (seed: WorkSeed) => void }) {
  const ids = useWorkspaceSelect((data) => orgScope(org, data).sessions.map((s) => s.id), sameList);
  const error = useWorkspaceError();
  const [message, setMessage] = useState("");
  return (
    <div className="tool-pane">
      <h2>실행 현황</h2>
      <p>이 앱에서 실행한 작업과 도구 호출입니다.</p>
      {error && <p role="alert">{error}</p>}
      {message && <output>{message}</output>}
      {!ids.length && <p>아직 실행한 작업이 없어요.</p>}
      {ids.map((id) => (
        <AgentActivityCard
          key={id}
          id={id}
          org={org}
          onProject={onProject}
          onMessage={setMessage}
        />
      ))}
    </div>
  );
}
function AgentActivityCard({
  id,
  org,
  onProject,
  onMessage,
}: {
  id: string;
  org: string;
  onProject: (seed: WorkSeed) => void;
  onMessage: (text: string) => void;
}) {
  const s = useSession(id);
  const { projects } = useWorkspaceProjects(org);
  if (!s) return null;
  return (
    <article className="tool-card">
      <div className="briefing-meta">
        <AgentMark provider={s.provider} />
        {sessionStatusLabel(s)} · {projects.find((p) => p.id === s.projectId)?.name}
      </div>
      <h3>{s.title}</h3>
      {withKeys(s.activities.slice(-5), (a) => `${a.text}:${a.detail}`).map(({ key, item: a }) => (
        <LazyDetails key={key} summary={a.text} text={a.detail} />
      ))}
      <Button
        variant="outline"
        onClick={() =>
          onProject({
            prompt: "",
            provider: s.provider,
            projectId: s.projectId,
            sessionId: s.id,
            nonce: Date.now(),
          })
        }
      >
        대화 열기
      </Button>
      {["running", "waiting"].includes(s.status) && (
        <Button
          variant="ghost"
          onClick={() =>
            void call("stop_work", { sessionId: s.id })
              .then(() => onMessage("작업을 중단했습니다."))
              .catch((e) => onMessage(errorMessage(e, "오늘 작업을 마치지 못했어요.")))
          }
        >
          중단
        </Button>
      )}
    </article>
  );
}
