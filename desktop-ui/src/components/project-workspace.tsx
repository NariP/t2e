import { ErrorLine } from "@/components/ui/error-line";
import { ConversationStrip } from "@/features/creative/Progress";
import { useOnboardingRunner } from "@/features/onboarding/bridge";
import { useText } from "@/features/organizations/language";
import { attemptSync, attempt as settle } from "@/lib/attempt";
import { useBotRoute } from "@/lib/bot-route";
import { answerWithRefresh } from "@/lib/decision-format";
import { defaultRunner } from "@/lib/default-runner";
import { hasDeploymentActivity } from "@/lib/deployment-activity";
import { clearDraft, flushDraft, readDraft, saveDraft } from "@/lib/draft-storage";
import { errorMessage } from "@/lib/error-text";
import { formatTime } from "@/lib/format";
import { tagLabel, visibleIn } from "@/lib/orgs";
import { projectMeeting, usePeerMentions } from "@/lib/peer-mentions";
import { type Provider, providerName } from "@/lib/providers";
import { setQuote, useQuote, withQuote } from "@/lib/reply-quote";
import { sessionStatusKind, sessionStatusLabel, sessionStatusText } from "@/lib/session-status";
import { signals } from "@/lib/signals";
import { readStored, readStoredJson, writeStored, writeStoredJson } from "@/lib/stored";
import { useAction } from "@/lib/use-action";
import { useExternalSessionSync } from "@/lib/use-external-session-sync";
import { useUiRequest } from "@/lib/use-ui-request";
import { ChatComposer } from "./chat-composer";
import { ChatLoading } from "./chat-loading";
import { ConnectProjectDialog } from "./connect-project-dialog";
import { deferred } from "./deferred";
import { FollowupComposerContext, useFollowupComposer } from "./followup-composer";
import { LatestMessageButton } from "./latest-message-button";
import { ProjectDiffTab, ProjectMemoryDialog, ProjectMemoryTab } from "./project-tabs";
import { ReplyChip } from "./reply-quote";
import {
  BuildLockBanner,
  SkillPromotionBanner,
  type SkillPromotionSuggestion,
} from "./session-banners";
import { type FailedEntry, SubmittedMessage, useSubmittedDraft } from "./submitted-draft";
import { TaskOutcomeCard } from "./task-outcome-card";
import { Checkbox } from "./ui/checkbox";
import { Input, Textarea } from "./ui/input";
import { Pressable, inputGroup } from "./ui/rows";
import { LazyDetails, WorkActivities } from "./work-activities";
const DeploymentChatCard = deferred<
  React.ComponentProps<typeof import("./deployment-dashboard")["DeploymentChatCard"]>
>(() => import("./deployment-dashboard").then((m) => ({ default: m.DeploymentChatCard })));
import { AgentMark } from "@/components/agent-mark";
import { Select } from "@/components/ui/select";
import { claimAddonText, readInstalledAddons } from "@/features/addons/model";
import {
  currentWorkspace,
  perWorkspace,
  sameList,
  sameRows,
  sessionIndex,
  useBots,
  useWorkspaceSelect,
} from "@/lib/bots";
import { type Preference, settingRequest } from "@/lib/settings";
import { useAppToolEvents } from "@/lib/use-app-tool-events";
import { useStopControls } from "@/lib/use-stopping";
import { useWorkspaceError } from "@/lib/use-workspace";
import { useRunError, workspaceStore } from "@/lib/workspace-store";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { ApprovalCard } from "./approval-card";
import {
  type DraftAttachment,
  moveAttachmentDraft,
  useComposerAttachments,
} from "./composer-attachments";
import { ProjectArtifacts } from "./project-artifacts";
import { completedStatus, describeSetting, engineStatus } from "./project-workspace-text";
import { Timed } from "./render-probe";
import { SettingsConfirmation } from "./settings-panel";
import { useSlashLauncher } from "./slash-launcher";
import { useFailureToast } from "./ui/toast";
import { VirtualMessages, useTranscriptFollow } from "./virtual-messages";
import { useWorkbench } from "./workbench";

import { savedModelSelection, useChatRoute } from "@/components/model-settings";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type Engines,
  type Memory,
  type PermissionMode,
  type Project,
  type Session,
  type Workspace,
  call,
  nativeWorkspace,
} from "@/lib/workspace";
import { ChevronRight, FolderPlus, Plus, RefreshCw } from "lucide-react";
import "@/workspace.css";
import { setCodeViewSession } from "@/lib/code-view";
import { withKeys } from "@/lib/keys";
import { useProjectMemories } from "@/lib/project-memories";
import { useSessionGit } from "@/lib/session-git";
import { GitActions } from "./git-actions";
import { DecisionRenderer } from "./inline-decisions";
import { SessionGitLine } from "./session-git-line";

export type WorkSeed = {
  historyPane?: string;
  projectId?: string;
  sessionId?: string;
  prompt: string;
  provider: Provider;
  nonce: number;
  model?: string;
  effort?: string;
  attachments?: DraftAttachment[];
};
const toolCounts = new WeakMap<Session["activities"], number>();
const toolCount = (s: Session) => {
  let n = toolCounts.get(s.activities);
  if (n === undefined) {
    n = s.activities.filter((a) => a.detail.includes("t2e-tool")).length;
    toolCounts.set(s.activities, n);
  }
  return n;
};
const sameWhilePaused = (a: Session | undefined, b: Session | undefined) =>
  !!a &&
  !!b &&
  a.id === b.id &&
  a.title === b.title &&
  a.provider === b.provider &&
  toolCount(a) === toolCount(b);
const noSessions: Session[] = [];
type ConversationRow = Pick<
  Session,
  "id" | "projectId" | "title" | "provider" | "model" | "effort" | "archived"
> & { statusKind: string };
const noRows: ConversationRow[] = [];
const rowsByProject = new Map<string, (data: Workspace) => ConversationRow[]>();
function conversationRows(projectId: string | undefined, data: Workspace) {
  if (!projectId) return noRows;
  let rows = rowsByProject.get(projectId);
  if (!rows) {
    rows = perWorkspace((data) =>
      data.sessions
        .filter((s) => s.projectId === projectId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((s) => ({
          id: s.id,
          projectId: s.projectId,
          title: s.title,
          provider: s.provider,
          model: s.model,
          effort: s.effort,
          archived: !!s.archived,
          statusKind: sessionStatusKind(s),
        })),
    );
    rowsByProject.set(projectId, rows);
  }
  return rows(data);
}
type SettingsEntry = Session["settingsHistory"][number];
function MacAppNotice() {
  const t = useText();
  const sentence = t(
    "Connect projects and run them in the installed {app}.",
    "프로젝트 연결과 실제 실행은 설치한 {app}에서 이용해 주세요.",
  );
  const [before, after] = sentence.split("{app}");
  return (
    <div className="workspace-notice">
      {before}
      <strong>{t("T2E Mac app", "T2E Mac 앱")}</strong>
      {after}
    </div>
  );
}
function SettingsHistory({ entries }: { entries: SettingsEntry[] }) {
  const t = useText();
  const [open, setOpen] = useState(false);
  return (
    <details className="work-context" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("Run settings history", "실행 설정 이력")}</summary>
      {open &&
        withKeys(entries, (s) => JSON.stringify(s)).map(({ key, item: s }) => (
          <p key={key}>
            {formatTime(s.at)} · {describeSetting(s, t)}
          </p>
        ))}
    </details>
  );
}
function HandoffForm({
  sessionId,
  org,
  recipient,
  onRecipient,
  text,
  onText,
  busy,
  onSend,
}: {
  sessionId?: string;
  org?: string;
  recipient: string;
  onRecipient: (id: string) => void;
  text: string;
  onText: (text: string) => void;
  busy: boolean;
  onSend: () => void;
}) {
  const t = useText();
  const options = useWorkspaceSelect(
    (data) =>
      data.sessions
        .filter(
          (s) =>
            s.id !== sessionId &&
            !s.archived &&
            data.projects.find((p) => p.id === s.projectId)?.org === org,
        )
        .map((s) => ({ value: s.id, label: `${s.title} · ${s.provider}` })),
    sameRows,
  );
  return (
    <>
      <Select
        label={t("Receiving session", "받을 세션")}
        value={recipient}
        onValueChange={onRecipient}
        options={[{ value: "", label: t("Choose session", "세션 선택") }, ...options]}
      />
      <Textarea
        aria-label={t("Handoff instruction", "전달 지시")}
        value={text}
        onChange={(e) => onText(e.target.value)}
      />
      <Button disabled={!recipient || busy} onClick={onSend}>
        {t("Hand off", "전달")}
      </Button>
    </>
  );
}
export function ProjectWorkspace({
  org,
  seed,
  controlsPanel = true,
  ownsScope = controlsPanel,
  paneId = "primary",
  compact = false,
  settingsOpen = false,
  onIdentity,
  onNewTab,
  paused = false,
  allowProject,
}: {
  org: string;
  seed: WorkSeed | null;
  controlsPanel?: boolean;
  ownsScope?: boolean;
  paneId?: string;
  compact?: boolean;
  settingsOpen?: boolean;
  onIdentity?: (value: {
    projectId: string;
    sessionId?: string;
    provider: Provider;
    title: string;
    projectName: string;
  }) => void;
  onNewTab?: () => void;
  paused?: boolean;
  allowProject?: string;
}) {
  const t = useText();
  const [voiceActive, setVoiceActive] = useState(false);
  const [pendingSettings, setPendingSettings] = useState<Preference[] | null>(null);
  const { open: openPanel, setScope } = useWorkbench();
  const allProjects = useWorkspaceSelect((data) => data.projects, sameList);
  const workspaceError = useWorkspaceError();
  const [engines, setEngines] = useState<Engines | null>(null);
  const [projectId, setProjectId] = useState(
    () =>
      seed?.projectId ||
      readStored(`t2e.project.${paneId}`) ||
      readStored("my-agent.project") ||
      "",
  );
  const [sessionId, setSessionId] = useState(
    () => seed?.sessionId || readStored(`t2e.session.${paneId}`) || "",
  );
  const chosenRunnerThread = useRef<string | null>(null);
  const onboardingRunner = useOnboardingRunner();
  const [seenOnboardingRunner, setSeenOnboardingRunner] = useState<Provider | null>(null);
  const [chosenProvider, setProvider] = useState<Provider>(seed?.provider || defaultRunner());
  const [prompt, setPrompt] = useState(seed?.prompt || "");
  const [model, setModel] = useState(
    () => seed?.model ?? savedModelSelection(seed?.provider || defaultRunner()).model,
  );
  const [effort, setEffort] = useState(
    () => seed?.effort ?? savedModelSelection(seed?.provider || defaultRunner()).effort,
  );
  const [pinned, setPinned] = useState<string[]>(() => {
    return attemptSync(
      () => {
        return JSON.parse(
          readStored(`t2e.session-tabs.${paneId}`) || readStored("t2e.session-tabs") || "[]",
        );
      },
      () => {
        return [];
      },
    );
  });
  const [showArchived, setShowArchived] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [sessionName, setSessionName] = useState("");
  const [handoff, setHandoff] = useState(false);
  const [recipient, setRecipient] = useState("");
  const [handoffText, setHandoffText] = useState(() =>
    t("Review the handoff and continue the work.", "전달된 결과를 검토하고 이어서 진행해 주세요."),
  );
  useUiRequest(projectId, sessionId, setPrompt);
  const draftKey = `t2e.draft:${projectId}:${sessionId || `new-${paneId}`}`;
  const attachment = useComposerAttachments(draftKey);
  const currentDraftKey = useRef(draftKey);
  useEffect(() => {
    currentDraftKey.current = draftKey;
  }, [draftKey]);
  const [shownDraftKey, setShownDraftKey] = useState<string | null>(null);
  if (shownDraftKey !== draftKey) {
    setShownDraftKey(draftKey);
    setPrompt(readDraft(draftKey) || "");
  }
  signals.sessionsDeleted.useOn((ids) => {
    setSessionId((id) => (ids.includes(id) ? "" : id));
    setPinned((old) => old.filter((id) => !ids.includes(id)));
  });
  const storePinned = useEffectEvent((ids: string[]) =>
    writeStoredJson(`t2e.session-tabs.${paneId}`, ids),
  );
  useEffect(() => {
    storePinned(pinned);
  }, [pinned]);
  const [tab, setTab] = useState<"chat" | "diff" | "memory" | "artifacts">("chat");
  const { busy, error, run: execute, setError } = useAction("");
  const [dismissedPromos, setDismissedPromos] = useState<string[]>(() =>
    readStoredJson<string[]>("t2e.skill-promo-dismissed", []),
  );
  const dismissSkillPromo = (promoId: string) => {
    const next = dismissedPromos.includes(promoId)
      ? dismissedPromos
      : [...dismissedPromos, promoId];
    setDismissedPromos(next);
    writeStoredJson("t2e.skill-promo-dismissed", next);
  };
  const [connecting, setConnecting] = useState(false);
  const [memory, setMemory] = useState<Partial<Memory> | null>(null);
  const [diff, setDiff] = useState<{
    git: boolean;
    status: string;
    diff: string;
  } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const refresh = workspaceStore.refresh;
  const [seenWorkspaceError, setSeenWorkspaceError] = useState<typeof workspaceError | null>(null);
  if (seenWorkspaceError !== workspaceError) {
    setSeenWorkspaceError(workspaceError);
    if (workspaceError) setError(workspaceError);
  }
  useEffect(() => {
    let alive = true;
    if (nativeWorkspace) {
      void call("engines_status")
        .then((v) => {
          if (alive) setEngines(v);
        })
        .catch((e) => {
          if (alive)
            setError(
              errorMessage(e, { en: "Couldn't load the chat.", ko: "대화를 불러오지 못했어요." }),
            );
        });
    }
    return () => {
      alive = false;
    };
  }, [setError]);
  const [seenSeed, setSeenSeed] = useState<WorkSeed | null | undefined>(undefined);
  const [seedDraft, setSeedDraft] = useState<{ key: string; text: string } | null>(null);
  if (seenSeed !== seed) {
    setSeenSeed(seed);
    if (seed) {
      const key = `t2e.draft:${seed.projectId || projectId}:${seed.sessionId || `new-${paneId}`}`;
      if (seed.prompt) {
        setSeedDraft({ key, text: seed.prompt });
        setShownDraftKey(key);
      }
      setPrompt(seed.prompt || readDraft(key) || "");
      setProvider(seed.provider);
      setModel(seed.model ?? savedModelSelection(seed.provider).model);
      setEffort(seed.effort ?? savedModelSelection(seed.provider).effort);
      if (seed.projectId) setProjectId(seed.projectId);
      setSessionId(seed.sessionId || "");
      setTab("chat");
    }
  }
  useEffect(() => {
    if (seedDraft) writeStored(seedDraft.key, seedDraft.text);
  }, [seedDraft]);
  const botSpace = useWorkspaceSelect(
    (data) =>
      allowProject && !data.projects.some((p) => p.id === allowProject)
        ? data.bots?.find((b) => b.id === allowProject)
        : undefined,
    (a, b) => a === b || (!!a && !!b && a.id === b.id && a.name === b.name && a.org === b.org),
  );
  const botProject = useMemo<Project | undefined>(
    () =>
      botSpace && {
        id: botSpace.id,
        name: botSpace.name,
        org: botSpace.org ?? org,
        path: "",
        assistant: true,
      },
    [botSpace, org],
  );
  const projects = useMemo(() => {
    const shown = allProjects.filter(
      (p) => p.id === allowProject || (!p.assistant && visibleIn(p.org, org)),
    );
    return botProject ? [botProject, ...shown] : shown;
  }, [allProjects, allowProject, org, botProject]);
  const project =
    projects.find((p) => p.id === projectId) ||
    (compact && seed?.projectId ? undefined : projects[0]);
  if (project && project.id !== projectId) {
    setProjectId(project.id);
    setSessionId("");
  }
  const shownProjectId = project?.id;
  const sessions = useWorkspaceSelect(
    (data) => conversationRows(shownProjectId, data),
    (a, b) => paused || sameRows(a, b),
  );
  const ownSession = useWorkspaceSelect(
    (data) => (sessionId ? sessionIndex(data.sessions).get(sessionId) : undefined),
    (a, b) => a === b || (paused && sameWhilePaused(a, b)),
  );
  const session = ownSession && ownSession.projectId === shownProjectId ? ownSession : undefined;
  const tabs = useWorkspaceSelect(
    (data) => {
      const index = sessionIndex(data.sessions);
      return pinned.flatMap((id) => {
        const s = index.get(id);
        return s
          ? [
              {
                id: s.id,
                projectId: s.projectId,
                title: s.title,
                provider: s.provider,
                model: s.model,
                effort: s.effort,
                status: s.status,
                archived: !!s.archived,
              },
            ]
          : [];
      });
    },
    (a, b) => paused || sameRows(a, b),
  );
  const memoryRevision = useWorkspaceSelect(
    (data) => data.memoryRevision,
    (a, b) => paused || a === b,
  );
  useEffect(() => {
    setCodeViewSession(session?.id);
  }, [session?.id]);
  const sessionGit = useSessionGit(
    session ? [session.id] : [],
    session ? `${session.status}|${session.activities.length}` : "",
  );
  const currentGit = session ? sessionGit[session.id] : undefined;
  const conversationOptions = [
    { value: "", label: t("New chat", "새 대화") },
    ...sessions
      .filter((s) => !!s.archived === showArchived)
      .map((s) => ({
        value: s.id,
        label: `${s.title} · ${providerName(s.provider)} · ${sessionStatusText(t, s.statusKind)}`,
      })),
  ];
  useExternalSessionSync(session, () => workspaceStore.refresh());
  useAppToolEvents(session, controlsPanel, openPanel);
  const bot = useBotRoute(session);
  const provider = bot?.provider ?? chosenProvider;
  const sessionKey = `${session?.id ?? ""}\n${session?.provider ?? ""}`;
  const [shownSession, setShownSession] = useState<string | null>(null);
  if (shownSession !== sessionKey) {
    setShownSession(sessionKey);
    if (session) {
      setProvider(session.provider);
      setModel(session.model || savedModelSelection(session.provider).model);
      setEffort(session.effort || savedModelSelection(session.provider).effort);
    }
  }
  useEffect(() => {
    if (ownsScope)
      setScope(
        `${project?.org || org}:project:${project?.id || "none"}:${sessionId || `new-${paneId}`}`,
      );
  }, [org, project?.org, project?.id, sessionId, setScope, ownsScope, paneId]);
  useEffect(() => {
    if (project?.id) writeStored(`t2e.project.${paneId}`, project.id);
    writeStored(`t2e.session.${paneId}`, sessionId);
  }, [paneId, project?.id, sessionId]);
  const currentProjectId = project?.id;
  const projectName = project?.name;
  const actualSessionId = session?.id;
  const sessionTitle = session?.title;
  const sessionProvider = session?.provider;
  const seededProvider = seed?.provider;
  useEffect(() => {
    const isNewChoice = !!onboardingRunner && seenOnboardingRunner !== onboardingRunner;
    const isRunnerDecided = !!seededProvider || !!sessionProvider || !!chosenRunnerThread.current;
    if (!isNewChoice || isRunnerDecided) return;
    setSeenOnboardingRunner(onboardingRunner);
    const saved = savedModelSelection(onboardingRunner);
    setProvider(onboardingRunner);
    setModel(saved.model);
    setEffort(saved.effort);
  });
  useEffect(() => {
    if (currentProjectId && projectName !== undefined && (!sessionId || actualSessionId))
      onIdentity?.({
        projectId: currentProjectId,
        sessionId: actualSessionId,
        provider: sessionProvider || provider,
        title: sessionTitle || t("New chat", "새 대화"),
        projectName,
      });
  }, [
    currentProjectId,
    projectName,
    sessionId,
    actualSessionId,
    sessionTitle,
    sessionProvider,
    provider,
    onIdentity,
    t,
  ]);
  const editForm = useRef<HTMLFormElement>(null);
  const queueEdit = useFollowupComposer(session?.id, !busy && !session?.reviewOnly, editForm);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const quote = useQuote(session?.id);
  useEffect(() => {
    if (quote) composerInput.current?.focus();
  }, [quote]);
  const active =
    session && ["running", "waiting", "queued"].includes(session.status) ? session : undefined;
  const memories = useProjectMemories(project?.id, memoryRevision, tab === "memory");
  useEffect(() => {
    if (project) {
      writeStored("my-agent.project", project.id);
    }
  }, [project]);
  const [awaiting, setAwaiting] = useState(false);
  const landing = useWorkspaceSelect(
    (data) => (awaiting ? data.sessions.filter((s) => s.projectId === shownProjectId) : noSessions),
    (a, b) => paused || sameList(a, b),
  );
  const runError = useRunError(session?.id);
  useFailureToast(`workspace-${useId()}`, error || runError.reason, {
    en: "Couldn't finish the chat action.",
    ko: "대화 작업을 마치지 못했어요.",
  });
  const submission = useSubmittedDraft(draftKey, landing);
  const stopControls = useStopControls(active, !!active, call, submission.pending.at(-1)?.text);
  if (awaiting !== submission.pending.length > 0) setAwaiting(submission.pending.length > 0);
  const follow = useTranscriptFollow(
    scroll,
    stick,
    session?.id || "",
    submission.pending.length ? submission.pending : session?.messages,
  );
  async function attempt(fn: () => Promise<void>) {
    await execute(fn, (e) =>
      errorMessage(e, t("Couldn't finish the chat action.", "대화 작업을 마치지 못했어요.")),
    );
  }
  const selectSession = (
    s: Pick<Session, "id" | "projectId" | "provider" | "model" | "effort">,
  ) => {
    setProjectId(s.projectId);
    setSessionId(s.id);
    setPinned((old) => (old.includes(s.id) ? old : [...old, s.id]));
    setProvider(s.provider);
    setModel(s.model || "");
    setEffort(s.effort || "");
    setTab("chat");
    stick.current = true;
  };
  const [permission, setPermission] = useState<PermissionMode>("guarded");
  const permissionKey = `${session?.id ?? ""}\n${session?.permissionMode ?? ""}`;
  const [shownPermission, setShownPermission] = useState<string | null>(null);
  if (shownPermission !== permissionKey) {
    setShownPermission(permissionKey);
    setPermission(session?.permissionMode || "guarded");
  }
  const [modelRequest, setModelRequest] = useState(0);
  const bots = useBots();
  const peers = usePeerMentions(bot ? undefined : project?.org, project?.id);
  const slash = useSlashLauncher({
    provider,
    projectId: project?.id,
    session: session,
    value: prompt,
    onChange: (v) => {
      setPrompt(v);
      saveDraft(draftKey, v);
    },
    mention: {
      peers,
      org: project?.org,
      projectId: project?.id,
      disabled: !!bot || queueEdit.editing,
    },
    onAttach: attachment.pick,
    onModel: () => setModelRequest((v) => v + 1),
    onNew: () => newSession(),
  });
  const route = useChatRoute(session, provider, projectId);
  const selection = (!bot && route.selection) || { model, effort };
  const [sending, setSending] = useState(false);
  const sendDraft = async (retry?: FailedEntry, immediate = false) => {
    if (voiceActive || (!active && route.pending) || route.error) return;
    if (!retry) {
      if (submission.sending() || (!prompt.trim() && !attachment.files.length)) return;
      if (slash.execute(prompt)) return;
      if (!active && !session?.followUps?.length) {
        const claimed = attachment.files.length
          ? null
          : claimAddonText(readInstalledAddons(), prompt, project?.org || org);
        if (claimed) {
          openPanel(claimed);
          setPrompt("");
          return;
        }
        const settings = attachment.files.length ? null : settingRequest(prompt);
        if (settings !== null) {
          if (settings.length) setPendingSettings(settings);
          else openPanel("settings");
          setPrompt("");
          return;
        }
      }
    }
    if (!project) {
      setError(t("Connect a project folder first.", "프로젝트 폴더를 먼저 연결해 주세요."));
      return;
    }
    if (!submission.claim()) return;
    setSending(true);
    runError.clear();
    setError("");
    const draft = retry ?? {
      text: withQuote(slash.prepare(prompt), quote),
      files: attachment.files,
    };
    const clientMessageId = submission.begin(draft, session);
    stick.current = true;
    setTab("chat");
    if (!retry) {
      if (session) setQuote(session.id, null);
      setPrompt("");
      attachment.clear();
      clearDraft(draftKey);
    }
    await settle(
      async () => {
        const attachments = draft.files.map(({ name, dataUrl }) => ({ name, dataUrl }));
        if (session && (active || session.followUps?.length)) {
          await call("submit_followup", {
            sessionId: session.id,
            clientMessageId,
            prompt: draft.text,
            provider,
            manualRunner: chosenRunnerThread.current === session.id,
            ...bot?.send,
            immediate,
            attachments,
          });
        } else {
          const message = {
            clientMessageId,
            provider,
            prompt: draft.text,
            sessionId: session?.id || null,
          };
          const meetingId = await projectMeeting(message, {
            bots,
            peers,
            org: project.org,
            projectId: project.id,
            disabled: !!bot,
            hasAttachments: !!attachments.length,
            hasCustomProvider: !!selection.customProviderId,
            model: selection.model,
          });
          const sid =
            meetingId ||
            (await call("start_work", {
              manualRunner: !!session?.id && chosenRunnerThread.current === session?.id,
              ...message,
              permissionMode: bot?.permission ?? permission,
              projectId: project.id,
              attachments,
              ...selection,
              model: selection.model || null,
              effort: selection.effort || null,
              ...bot?.send,
            }));
          chosenRunnerThread.current = null;
          submission.landed(clientMessageId, sid);
          if (currentDraftKey.current === draftKey) {
            const nextKey = `t2e.draft:${project.id}:${sid}`;
            submission.accepted(clientMessageId, nextKey);
            if (nextKey !== draftKey) {
              const nextText = readDraft(draftKey);
              if (nextText) writeStored(nextKey, nextText);
              clearDraft(draftKey);
              moveAttachmentDraft(draftKey, nextKey);
            }
            setSessionId(sid);
            setTab("chat");
            stick.current = true;
          }
          setPinned((old) => (old.includes(sid) ? old : [...old, sid]));
        }
        void refresh();
      },
      () => submission.reject(draft, clientMessageId),
      () => {
        submission.release();
        setSending(false);
      },
    );
  };
  const changeProvider = (p: Provider) => {
    if (bot) return bot.choose(p);
    setProvider(p);
    setModel(savedModelSelection(p).model);
    setEffort(savedModelSelection(p).effort);
  };
  const newSession = () => {
    if (onNewTab) {
      onNewTab();
      return;
    }
    setSessionId("");
    setModel(savedModelSelection(provider).model);
    setEffort(savedModelSelection(provider).effort);
    setTab("chat");
    setError("");
    stick.current = true;
  };
  const activities = session?.activities;
  const settingsHistory = session?.settingsHistory;
  const context = session?.context;
  const statusText =
    session && !submission.isPreviousFailure(session) ? completedStatus(session, t) : null;
  const sessionStatus = session?.status;
  const sessionKind = session?.kind;
  const sessionRunId = session?.runId;
  const hasProvider =
    !!selection.customProviderId ||
    !!engines?.[bot?.provider || session?.provider || provider].subscription;
  const providerLocked = !!active || busy || sending || !!session?.followUps?.length;
  const transcriptMeta = useMemo(() => {
    const settings = (settingsHistory || []).filter(
      (s) => !["owned_run_stopped", "owned_run_ended", "task_outcome"].includes(s.event || ""),
    );
    const latestOutcome = [...(settingsHistory || [])]
      .reverse()
      .find((s) => s.event === "task_outcome" && s.outcome)?.outcome;
    const isBotTask = sessionKind === "bot-task";
    return (
      <div className="transcript-meta">
        {latestOutcome && (
          <TaskOutcomeCard
            key={sessionRunId || "outcome"}
            outcome={latestOutcome}
            defaultOpen={isBotTask}
          />
        )}
        {activities && <WorkActivities activities={activities} />}
        {!!settings.length && <SettingsHistory entries={settings} />}
        {context && (
          <LazyDetails
            className="work-context"
            summary={t("Project memory passed to this task", "이번 작업에 전달한 프로젝트 메모리")}
            text={context}
          />
        )}
        {statusText !== null && (
          <output data-block="div" className={`work-state ${sessionStatus}`}>
            {statusText}
          </output>
        )}
      </div>
    );
  }, [
    activities,
    settingsHistory,
    context,
    statusText,
    sessionStatus,
    sessionKind,
    sessionRunId,
    t,
  ]);
  useEffect(() => () => flushDraft(draftKey), [draftKey]);

  return (
    <FollowupComposerContext.Provider value={queueEdit.context}>
      <div className="project-workspace">
        <div
          className="session-tabbar app-tabbar app-tablist"
          hidden={compact}
          role="tablist"
          aria-label={t("Open sessions", "열린 세션")}
        >
          {tabs
            .filter((s) => projects.some((p) => p.id === s.projectId) && !s.archived)
            .map((s) => (
              <div className={`app-tab ${session?.id === s.id ? "selected" : ""}`} key={s.id}>
                <Pressable
                  role="tab"
                  aria-selected={session?.id === s.id}
                  onClick={() => selectSession(s)}
                >
                  <AgentMark provider={s.provider} />
                  <span>
                    {allProjects.find((p) => p.id === s.projectId)?.name}
                    <strong>{s.title}</strong>
                  </span>
                  <i className={s.status} />
                </Pressable>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("Close {title} tab", "{title} 탭 닫기", { title: s.title })}
                  onClick={() => {
                    setPinned((old) => old.filter((id) => id !== s.id));
                    if (sessionId === s.id) newSession();
                  }}
                >
                  ×
                </Button>
              </div>
            ))}
          <Button variant="ghost" onClick={newSession}>
            <Plus size={15} />
            {t("New chat", "새 대화")}
          </Button>
        </div>
        {!nativeWorkspace && <MacAppNotice />}

        <ErrorLine>{route.error}</ErrorLine>
        <div className="work-layout">
          <div className="workspace-toolbar" hidden={compact}>
            {projects.length > 0 && (
              <div className="workspace-picker">
                {t("Project", "프로젝트")}
                <Select
                  label={t("Choose project", "프로젝트 선택")}
                  value={project?.id || ""}
                  onValueChange={(value) => {
                    setProjectId(value);
                    setSessionId("");
                    setDiff(null);
                    setTab("chat");
                  }}
                  options={projects.map((p) => ({
                    value: p.id,
                    label: `${p.name} · ${tagLabel(p.org)}`,
                  }))}
                />
              </div>
            )}
            {project && (
              <div className="workspace-picker conversation-picker">
                {t("Chat", "대화")}
                <Select
                  label={t("Choose chat", "대화 선택")}
                  value={session?.id || ""}
                  onValueChange={(value) => {
                    const selected = sessions.find((s) => s.id === value);
                    if (selected) selectSession(selected);
                    else newSession();
                  }}
                  options={conversationOptions}
                />
              </div>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("Connect project", "프로젝트 연결")}
              disabled={!nativeWorkspace}
              onClick={() => {
                setConnecting(true);
              }}
            >
              <FolderPlus />
            </Button>
          </div>
          <details className="session-management" hidden={compact && !settingsOpen}>
            <summary>{t("Manage session", "세션 관리")}</summary>
            <div className="session-actions">
              <Checkbox checked={showArchived} onChange={(on) => setShowArchived(on)}>
                {t("Archive", "아카이브")}
              </Checkbox>
              {session && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSessionName(session.title);
                      setRenaming(true);
                    }}
                  >
                    {t("Rename", "이름 변경")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!!active}
                    onClick={() =>
                      void attempt(async () => {
                        await call("manage_session", {
                          sessionId: session.id,
                          title: null,
                          archived: !session.archived,
                        });
                        await refresh();
                        setSessionId("");
                      })
                    }
                  >
                    {session.archived ? t("Restore", "복원") : t("Archive", "아카이브")}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setHandoff(true)}>
                    {t("Hand off to session", "세션에 전달")}
                  </Button>
                </>
              )}
            </div>{" "}
            <details className="engine-connection-details">
              <summary>{t("Runner connection status", "실행기 연결 상태")}</summary>
              {engines?.nodeNotice && <output>{engines.nodeNotice}</output>}
              <div className="engine-status">
                <span className={engines?.claude.subscription ? "ready" : ""}>
                  {"Claude Code ·" as const}{" "}
                  {engineStatus(
                    engines?.claude,
                    t("Subscription sign-in needed", "구독 로그인 필요"),
                    t,
                  )}
                </span>
                <span className={engines?.codex.subscription ? "ready" : ""}>
                  {"Codex ·" as const}{" "}
                  {engineStatus(
                    engines?.codex,
                    t("ChatGPT sign-in needed", "ChatGPT 로그인 필요"),
                    t,
                  )}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!nativeWorkspace || busy}
                  onClick={() => void attempt(async () => setEngines(await call("engines_status")))}
                >
                  <RefreshCw size={14} />
                  {t("Check connection", "연결 확인")}
                </Button>
              </div>
            </details>
          </details>
          <section className="work-main relative">
            {tab === "chat" && <ChatLoading session={session} />}
            {!project ? (
              <div className="work-empty">
                <FolderPlus size={28} />
                <h2>{t("Connect a project folder", "프로젝트 폴더를 연결하세요")}</h2>
                <p>
                  {t(
                    "Choose an organization and connect a local folder to manage chats, tasks and memory together.",
                    "조직을 선택하고 로컬 폴더를 연결하면 대화·작업·메모리를 함께 관리합니다.",
                  )}
                </p>
                <Button disabled={!nativeWorkspace} onClick={() => setConnecting(true)}>
                  {t("Connect folder", "폴더 연결")}
                </Button>
              </div>
            ) : (
              <>
                <div className="work-project-heading">
                  <div>
                    <p title={project.path ?? undefined}>
                      {[tagLabel(project.org), project.path].filter(Boolean).join(" · ")}
                    </p>
                    {currentGit && <SessionGitLine git={currentGit} />}
                    {session && currentGit && nativeWorkspace && (
                      <GitActions
                        git={currentGit}
                        sessionId={session.id}
                        running={session.status === "running" || session.status === "queued"}
                      />
                    )}
                  </div>
                  {active && (
                    <Button
                      variant="ghost"
                      size="xs"
                      className="running-link"
                      onClick={() => selectSession(active)}
                    >
                      {sessionStatusLabel(active, t)}
                      <ChevronRight size={14} />
                    </Button>
                  )}
                </div>
                {tab === "chat" && (
                  <>
                    {(() => {
                      const sessionExtras = session as
                        | (typeof session & {
                            skillPromotion?: SkillPromotionSuggestion | null;
                            skill_promotion?: SkillPromotionSuggestion | null;
                          })
                        | undefined;
                      const skillPromo =
                        sessionExtras?.skillPromotion ?? sessionExtras?.skill_promotion ?? null;
                      const visibleSkillPromo =
                        skillPromo && !dismissedPromos.includes(skillPromo.id) ? skillPromo : null;
                      return (
                        <>
                          {session && !project.assistant && (
                            <BuildLockBanner key={session.id} thread={session.id} />
                          )}
                          {visibleSkillPromo && (
                            <SkillPromotionBanner
                              suggestion={visibleSkillPromo}
                              onPromote={(suggestion) => {
                                dismissSkillPromo(suggestion.id);
                                const instruction = t(
                                  'Save this recurring instruction as the "{title}" skill ({orgScope}):\n{promptPattern}',
                                  '다음 반복 지시를 "{title}" ({orgScope}) 스킬로 저장해 줘:\n{promptPattern}',
                                  suggestion,
                                );
                                setPrompt((draft) =>
                                  draft.trim() ? [draft, instruction].join("\n\n") : instruction,
                                );
                                openPanel("skills");
                              }}
                              onDismiss={(suggestion) => dismissSkillPromo(suggestion.id)}
                            />
                          )}
                        </>
                      );
                    })()}
                    <div className="work-transcript" ref={scroll} onScroll={follow.onScroll}>
                      {!session && !submission.pending.length && !submission.failedItems.length && (
                        <div className="chat-start">
                          <img
                            className="project-greeting-avatar"
                            src="/brand/t2e-face-128.webp"
                            alt={"T2E" as const}
                          />
                          <h3>
                            {t("What should we do in {name}?", "{name}에서 무엇을 할까요?", {
                              name: project.name,
                            })}
                          </h3>
                          <p>
                            {t(
                              "The pinned memory and recent task records of this project are passed along.",
                              "이 프로젝트의 고정 메모리와 최근 작업 기록을 전달합니다.",
                            )}
                          </p>
                          <p>
                            {t(
                              "Tasks run in the connected folder. Check the changes in ‘Changed files’.",
                              "작업은 연결된 폴더에서 실행됩니다. 변경 사항은 ‘변경 파일’에서 확인할 수 있습니다.",
                            )}
                          </p>
                        </div>
                      )}
                      {session && (
                        <Timed id="transcript">
                          <DecisionRenderer
                            value={(a, sessionId) => (
                              <ApprovalCard
                                key={a.id}
                                approval={a}
                                onAnswer={(allow, answers) =>
                                  attempt(() =>
                                    answerWithRefresh(
                                      () =>
                                        call("answer_work", {
                                          sessionId,
                                          approvalId: a.id,
                                          allow,
                                          answers,
                                        }),
                                      refresh,
                                    ),
                                  )
                                }
                              />
                            )}
                          >
                            <VirtualMessages
                              key={session.id}
                              session={session}
                              projectId={project.id}
                              name={providerName(session.provider, true)}
                              scrollRef={scroll}
                              beforeReply={transcriptMeta}
                            />
                          </DecisionRenderer>
                        </Timed>
                      )}
                      <SubmittedMessage
                        drafts={submission.pending}
                        failed={submission.failedItems}
                        retryDisabled={sending || busy}
                        onRetry={(item) => void sendDraft(item)}
                        onDismiss={(id) => {
                          submission.dismissFailed(id);
                          setError("");
                        }}
                        projectId={project.id}
                      />
                      {hasDeploymentActivity(session) && <DeploymentChatCard session={session} />}
                      {session?.error && !submission.isPreviousFailure(session) && (
                        <ErrorLine>
                          {errorMessage(
                            session.error,
                            t("Couldn't finish the chat action.", "대화 작업을 마치지 못했어요."),
                          )}
                        </ErrorLine>
                      )}
                    </div>
                    {pendingSettings && (
                      <SettingsConfirmation
                        items={pendingSettings}
                        onDone={() => setPendingSettings(null)}
                      />
                    )}
                    {!paused && session && project && (
                      <ConversationStrip
                        projectId={project.id}
                        key={session.id}
                        sessionId={session.id}
                        org={project.org}
                        bot={session.kind === "bot-chat"}
                      />
                    )}
                    <ChatComposer
                      formRef={editForm}
                      inputRef={composerInput}
                      editor={queueEdit}
                      attachment={attachment}
                      className={`work-compose ${inputGroup}`}
                      toolbarClass="work-compose-toolbar"
                      label={t("Project task request", "프로젝트 작업 요청")}
                      placeholder={
                        session
                          ? t("Ask a follow-up", "이어서 요청하세요")
                          : t(
                              "Type what to do in this project",
                              "이 프로젝트에서 할 일을 입력하세요",
                            )
                      }
                      value={prompt}
                      onChange={(text) => {
                        setPrompt(text);
                        saveDraft(draftKey, text);
                      }}
                      voiceActive={voiceActive}
                      onSend={() => void sendDraft()}
                      deferSend={route.pending ? route.submitWhenReady : undefined}
                      slash={slash}
                      header={
                        follow.away && (
                          <LatestMessageButton
                            className="transcript-latest"
                            onClick={follow.latest}
                          />
                        )
                      }
                      afterFiles={
                        quote && session && <ReplyChip sessionId={session.id} quote={quote} />
                      }
                      tools={{
                        permission: bot
                          ? undefined
                          : {
                              value: session?.reviewOnly ? "ask" : permission,
                              onChange: setPermission,
                              disabled: !!active || !!session?.reviewOnly,
                            },
                        runner: {
                          onChooseRunner: () => {
                            chosenRunnerThread.current = session?.id || null;
                          },
                          label: t("Choose runner", "실행기 선택"),
                          provider,
                          disabled: providerLocked,
                          onChangeProvider: changeProvider,
                          onFollowTable: bot?.pinned ? bot.reset : undefined,
                        },
                        context: session?.provider === provider ? session : undefined,
                        model: bot
                          ? { tier: { ...bot, openRequest: modelRequest } }
                          : {
                              openRequest: modelRequest,
                              provider,
                              ...selection,
                              orgId: project.org || null,
                              newChat: !session,
                              disabled: providerLocked || route.pending,
                              onChange: (next) => {
                                route.choose(next);
                                if (!next.customProviderId) {
                                  setModel(next.model);
                                  setEffort(next.effort);
                                }
                              },
                            },
                        voice: {
                          scope: draftKey,
                          onActiveChange: setVoiceActive,
                          disabled: busy || sending || !!session?.reviewOnly,
                        },
                      }}
                      actions={{
                        running: !!active,
                        busy: busy || sending,
                        sendDisabled:
                          !engines?.nodeFound || !hasProvider || route.pending || !!route.error,
                        sendLabel: session ? t("Continue", "이어서 실행") : t("Run", "실행"),
                        className: "work-send",
                        stopDisabled: busy,
                        ...stopControls,
                        stopFill: "currentColor",
                        onStop: () => {
                          if (active)
                            void attempt(async () => {
                              await stopControls.stop();
                              await refresh();
                            });
                        },
                      }}
                    />
                  </>
                )}
                {tab === "artifacts" && (
                  <div className="work-memory">
                    <ProjectArtifacts projectId={project.id} />
                  </div>
                )}
                {tab === "diff" && (
                  <ProjectDiffTab diff={diff} onRefresh={() => openPanel("changes")} />
                )}
                {tab === "memory" && (
                  <ProjectMemoryTab
                    memories={memories}
                    onEdit={setMemory}
                    onDelete={(m) =>
                      void attempt(async () => {
                        await call("delete_project_memory", {
                          projectId: project.id,
                          memoryId: m.id,
                        });
                        await refresh();
                      })
                    }
                    onSource={(id) => {
                      const s = sessions.find((s) => s.id === id);
                      if (s) selectSession(s);
                    }}
                  />
                )}
              </>
            )}
          </section>
        </div>
        <Dialog open={renaming} onOpenChange={setRenaming}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("Rename session", "세션 이름 변경")}</DialogTitle>
              <DialogDescription>
                {t(
                  "You can rename it whatever the runner.",
                  "실행기와 관계없이 이름을 바꿀 수 있어요.",
                )}
              </DialogDescription>
            </DialogHeader>
            <Input
              aria-label={t("New session name", "새 세션 이름")}
              value={sessionName}
              onChange={(e) => setSessionName(e.target.value)}
            />
            <Button
              onClick={() =>
                void attempt(async () => {
                  if (!session) return;
                  await call("manage_session", {
                    sessionId: session.id,
                    title: sessionName,
                    archived: null,
                  });
                  setRenaming(false);
                  await refresh();
                })
              }
            >
              {t("Save", "저장")}
            </Button>
          </DialogContent>
        </Dialog>
        <Dialog open={handoff} onOpenChange={setHandoff}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("Hand off to another session", "다른 세션에 전달")}</DialogTitle>
              <DialogDescription>
                {t(
                  "Passes the last reply of this session. If the chosen session is running, it is passed after that task finishes.",
                  "현재 세션의 마지막 응답을 전달하고, 선택한 세션이 실행 중이면 작업을 마친 뒤 전달합니다.",
                )}
              </DialogDescription>
            </DialogHeader>
            <HandoffForm
              sessionId={session?.id}
              org={project?.org}
              recipient={recipient}
              onRecipient={setRecipient}
              text={handoffText}
              onText={setHandoffText}
              busy={busy}
              onSend={() =>
                void attempt(async () => {
                  if (!session) return;
                  await call("session_handoff", {
                    sourceId: session.id,
                    targetId: recipient,
                    instruction: handoffText,
                  });
                  setHandoff(false);
                  await refresh();
                  const target = sessionIndex(currentWorkspace().sessions).get(recipient);
                  if (target) selectSession(target);
                })
              }
            />
          </DialogContent>
        </Dialog>
        <ConnectProjectDialog
          open={connecting}
          onOpenChange={setConnecting}
          org={org}
          busy={busy}
          error={error}
          attempt={attempt}
          onConnected={async (id) => {
            await refresh();
            setProjectId(id);
            setSessionId("");
            setConnecting(false);
          }}
        />
        <ProjectMemoryDialog
          memory={memory}
          busy={busy}
          error={error}
          onChange={setMemory}
          onSave={() =>
            void attempt(async () => {
              if (!project) return;
              await call("save_project_memory", {
                projectId: project.id,
                memoryId: memory?.id || null,
                title: memory?.title,
                content: memory?.content,
              });
              setMemory(null);
              await refresh();
            })
          }
        />
      </div>
    </FollowupComposerContext.Provider>
  );
}
