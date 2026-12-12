import { attemptSync, attempt as settle } from "@/lib/attempt";
import { answerWithRefresh } from "@/lib/decision-format";
import { hasDeploymentActivity } from "@/lib/deployment-activity";
import { clearDraft, flushDraft, readDraft, saveDraft } from "@/lib/draft-storage";
import { errorMessage } from "@/lib/error-text";
import { tagLabel, visibleIn } from "@/lib/orgs";
import { type Provider, providerName } from "@/lib/providers";
import { setQuote, useQuote, withQuote } from "@/lib/reply-quote";
import { sessionStatusLabel } from "@/lib/session-status";
import { signals } from "@/lib/signals";
import { readStored, readStoredJson, writeStored, writeStoredJson } from "@/lib/stored";
import { useExternalSessionSync } from "@/lib/use-external-session-sync";
import { useUiRequest } from "@/lib/use-ui-request";
import { useLeadLabel } from "./bot-chat-model";
import { moveAttachmentDraft, setAttachmentDraft } from "./composer-attachments";
import { ConnectProjectDialog } from "./connect-project-dialog";
import { CompactionNotice, ContextIndicator } from "./context-indicator";
import { deferred } from "./deferred";
import { FollowupComposerContext, useFollowupComposer } from "./followup-composer";
import { FollowupControls } from "./followup-controls";
import { LatestMessageButton } from "./latest-message-button";
import { ProjectDiffTab, ProjectMemoryDialog, ProjectMemoryTab } from "./project-tabs";
import { ReplyChip } from "./reply-quote";
import {
  BuildLockBanner,
  InterruptedWorkBanner,
  SkillPromotionBanner,
  type SkillPromotionSuggestion,
  extractInterruptedWorkForThread,
} from "./session-banners";
import { FailedDraft, SubmittedMessage, useSubmittedDraft } from "./submitted-draft";
import { Checkbox } from "./ui/checkbox";
import { Input, Textarea } from "./ui/input";
import { inputGroup } from "./ui/rows";
import { Pressable } from "./ui/rows";
import { VoiceInput } from "./voice-input";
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
  useWorkspaceSelect,
} from "@/lib/bots";
import { type Preference, settingRequest } from "@/lib/settings";
import { useAppToolEvents } from "@/lib/use-app-tool-events";
import { useAutoGrow } from "@/lib/use-auto-grow";
import { useWorkspaceError } from "@/lib/use-workspace";
import { workspaceStore } from "@/lib/workspace-store";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { ApprovalCard } from "./approval-card";
import { type DraftAttachment, useComposerAttachments } from "./composer-attachments";
import { ComposerTools } from "./composer-tools";
import { PermissionControl } from "./permission-control";
import { ProjectArtifacts } from "./project-artifacts";
import { Timed } from "./render-probe";
import { SettingsConfirmation } from "./settings-panel";
import { useSlashLauncher } from "./slash-launcher";
import { VirtualMessages, useTranscriptFollow } from "./virtual-messages";
import { useWorkbench } from "./workbench";

import { ModelSettings, savedModelSelection, useChatRoute } from "@/components/model-settings";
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
import { ArrowUp, ChevronRight, FolderPlus, Plus, RefreshCw, Square } from "lucide-react";
import "@/workspace.css";
import { setCodeViewSession } from "@/lib/code-view";
import { withKeys } from "@/lib/keys";
import { useProjectMemories } from "@/lib/project-memories";
import { useSessionGit } from "@/lib/session-git";
import { GitActions } from "./git-actions";
import { SessionGitLine } from "./session-git-line";

export type WorkSeed = {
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
> & { label: string };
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
          label: sessionStatusLabel(s),
        })),
    );
    rowsByProject.set(projectId, rows);
  }
  return rows(data);
}
type SettingsEntry = Session["settingsHistory"][number];
function SettingsHistory({ entries }: { entries: SettingsEntry[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="work-context" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>실행 설정 이력</summary>
      {open &&
        withKeys(entries, (s) => JSON.stringify(s)).map(({ key, item: s }) => (
          <p key={key}>
            {new Date(s.at).toLocaleTimeString("ko-KR")} ·{" "}
            {s.event === "external_session"
              ? "기존 세션 연결"
              : s.event === "compaction"
                ? "대화 압축 완료"
                : s.event === "context"
                  ? `프로젝트 기억 ${s.injectedChars || 0}자 전달`
                  : `${s.model} · 에포트 ${s.effort === "default" ? "실행기 기본값" : s.effort}`}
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
        label="받을 세션"
        value={recipient}
        onValueChange={onRecipient}
        options={[{ value: "", label: "세션 선택" }, ...options]}
      />
      <Textarea aria-label="전달 지시" value={text} onChange={(e) => onText(e.target.value)} />
      <Button disabled={!recipient || busy} onClick={onSend}>
        전달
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
  const [voiceActive, setVoiceActive] = useState(false);
  const [pendingSettings, setPendingSettings] = useState<Preference[] | null>(null);
  const { open: openPanel, setScope, pinMedia } = useWorkbench();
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
  const [provider, setProvider] = useState<Provider>(seed?.provider || "claude");
  const [prompt, setPrompt] = useState(seed?.prompt || "");
  const [model, setModel] = useState(
    () => seed?.model ?? savedModelSelection(seed?.provider || "claude").model,
  );
  const [effort, setEffort] = useState(
    () => seed?.effort ?? savedModelSelection(seed?.provider || "claude").effort,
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
  const [handoffText, setHandoffText] = useState("전달된 결과를 검토하고 이어서 진행해 주세요.");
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
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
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
      void call<Engines>("engines_status")
        .then((v) => {
          if (alive) setEngines(v);
        })
        .catch((e) => {
          if (alive) setError(errorMessage(e, "대화를 불러오지 못했어요."));
        });
    }
    return () => {
      alive = false;
    };
  }, []);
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
      setPrompt(seed.prompt || readStored(key) || "");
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
    { value: "", label: "새 대화" },
    ...sessions
      .filter((s) => !!s.archived === showArchived)
      .map((s) => ({
        value: s.id,
        label: `${s.title} · ${providerName(s.provider)} · ${s.label}`,
      })),
  ];
  useExternalSessionSync(session, () => workspaceStore.refresh());
  useAppToolEvents(session, controlsPanel, openPanel, pinMedia);
  const sessionKey = `${session?.id ?? ""}\n${session?.provider ?? ""}`;
  const [shownSession, setShownSession] = useState<string | null>(null);
  if (shownSession !== sessionKey) {
    setShownSession(sessionKey);
    if (session) {
      setProvider(session.provider);
      if (session.kind === "bot-chat") {
        setModel("");
        setEffort("");
      } else {
        setModel(session.model || savedModelSelection(session.provider).model);
        setEffort(session.effort || savedModelSelection(session.provider).effort);
      }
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
  useEffect(() => {
    if (currentProjectId && projectName !== undefined && (!sessionId || actualSessionId))
      onIdentity?.({
        projectId: currentProjectId,
        sessionId: actualSessionId,
        provider: sessionProvider || provider,
        title: sessionTitle || "새 대화",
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
  ]);
  const editForm = useRef<HTMLFormElement>(null);
  const queueEdit = useFollowupComposer(session?.id, !busy && !session?.reviewOnly, editForm);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const quote = useQuote(session?.id);
  useEffect(() => {
    if (quote) composerInput.current?.focus();
  }, [quote]);
  useAutoGrow(composerInput, queueEdit.value ?? prompt);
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
  const submission = useSubmittedDraft(draftKey, landing);
  if (awaiting !== submission.pending.length > 0) setAwaiting(submission.pending.length > 0);
  const follow = useTranscriptFollow(
    scroll,
    stick,
    session?.id || "",
    submission.pending.length ? submission.pending : session?.messages,
  );
  async function attempt(fn: () => Promise<void>) {
    setError("");
    setBusy(true);
    await settle(
      async () => {
        await fn();
      },
      (e) => {
        setError(errorMessage(e, "대화 작업을 마치지 못했어요."));
      },
      () => {
        setBusy(false);
      },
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
  const slash = useSlashLauncher({
    provider,
    projectId: project?.id,
    session: session,
    value: prompt,
    onChange: (v) => {
      setPrompt(v);
      saveDraft(draftKey, v);
    },
    onAttach: attachment.pick,
    onModel: () => setModelRequest((v) => v + 1),
    onNew: () => newSession(),
  });
  const route = useChatRoute(session, provider, projectId);
  const selection = route.selection ?? { model, effort };
  const [sending, setSending] = useState(false);
  const launch = async (immediate = false) => {
    if (voiceActive || route.pending || route.error) return;
    if (queueEdit.editing) {
      await queueEdit.save();
      return;
    }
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
    if (!project) {
      setError("프로젝트 폴더를 먼저 연결해 주세요.");
      return;
    }
    if (!submission.claim()) return;
    setSending(true);
    setError("");
    const draft = { text: withQuote(slash.prepare(prompt), quote), files: attachment.files };
    if (session) setQuote(session.id, null);
    const clientMessageId = submission.begin(draft, session);
    stick.current = true;
    setTab("chat");
    setPrompt("");
    attachment.clear();
    clearDraft(draftKey);
    await settle(
      async () => {
        const attachments = draft.files.map(({ name, dataUrl }) => ({ name, dataUrl }));
        if (session && (active || session.followUps?.length)) {
          await call("submit_followup", {
            sessionId: session.id,
            clientMessageId,
            prompt: draft.text,
            immediate,
            attachments,
          });
        } else {
          const sid = await call<string>("start_work", {
            clientMessageId,
            permissionMode: permission,
            projectId: project.id,
            sessionId: session?.id || null,
            provider,
            prompt: draft.text,
            attachments,
            ...selection,
            model: selection.model || null,
            effort: selection.effort || null,
          });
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
      (e) => {
        submission.reject(draft, clientMessageId);
        setError(errorMessage(e, "대화 작업을 마치지 못했어요."));
      },
      () => {
        submission.release();
        setSending(false);
      },
    );
  };
  const leadLabel = useLeadLabel(session, provider);
  const changeProvider = (p: Provider) => {
    setProvider(p);
    setModel(session?.kind === "bot-chat" ? "" : savedModelSelection(p).model);
    setEffort(session?.kind === "bot-chat" ? "" : savedModelSelection(p).effort);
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
    session && !submission.isPreviousFailure(session)
      ? sessionStatusLabel(session) +
        (session.status === "completed" ? " · 프로젝트 작업 기록에 저장됨" : "")
      : null;
  const sessionStatus = session?.status;
  const transcriptMeta = useMemo(() => {
    const settings = (settingsHistory || []).filter(
      (s) => !["owned_run_stopped", "owned_run_ended", "task_outcome"].includes(s.event || ""),
    );
    return (
      <div className="transcript-meta">
        {activities && <WorkActivities activities={activities} />}
        {!!settings.length && <SettingsHistory entries={settings} />}
        {context && (
          <LazyDetails
            className="work-context"
            summary="이번 작업에 전달한 프로젝트 메모리"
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
  }, [activities, settingsHistory, context, statusText, sessionStatus]);
  useEffect(() => () => flushDraft(draftKey), [draftKey]);

  return (
    <FollowupComposerContext.Provider value={queueEdit.context}>
      <div className="project-workspace">
        <div
          className="session-tabbar app-tabbar app-tablist"
          hidden={compact}
          role="tablist"
          aria-label="열린 세션"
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
                  size="icon-xs"
                  aria-label={`${s.title} 탭 닫기`}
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
            <Plus size={15} />새 대화
          </Button>
        </div>
        {!nativeWorkspace && (
          <div className="workspace-notice">
            프로젝트 연결과 실제 실행은 설치한 <strong>T2E Mac 앱</strong>
            에서 이용해 주세요.
          </div>
        )}

        {route.error && <p role="alert">{route.error}</p>}
        {error && (
          <div role="alert" className="workspace-error">
            {error}
          </div>
        )}
        <div className="work-layout">
          <div className="workspace-toolbar" hidden={compact}>
            {projects.length > 0 && (
              <div className="workspace-picker">
                프로젝트
                <Select
                  label="프로젝트 선택"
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
                대화
                <Select
                  label="대화 선택"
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
              aria-label="프로젝트 연결"
              title="프로젝트 연결"
              disabled={!nativeWorkspace}
              onClick={() => {
                setConnecting(true);
              }}
            >
              <FolderPlus size={16} />
            </Button>
          </div>
          <details className="session-management" hidden={compact && !settingsOpen}>
            <summary>세션 관리</summary>
            <div className="session-actions">
              <Checkbox checked={showArchived} onChange={(on) => setShowArchived(on)}>
                아카이브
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
                    이름 변경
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
                    {session.archived ? "복원" : "아카이브"}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setHandoff(true)}>
                    세션에 전달
                  </Button>
                </>
              )}
            </div>{" "}
            <details className="engine-connection-details">
              <summary>실행기 연결 상태</summary>
              <div className="engine-status">
                <span className={engines?.claude.subscription ? "ready" : ""}>
                  Claude Code ·{" "}
                  {engines
                    ? engines.claude.subscription
                      ? "구독 연결"
                      : engines.claude.installed
                        ? "구독 로그인 필요"
                        : "설치 필요"
                    : "확인 중"}
                </span>
                <span className={engines?.codex.subscription ? "ready" : ""}>
                  Codex ·{" "}
                  {engines
                    ? engines.codex.subscription
                      ? "구독 연결"
                      : engines.codex.installed
                        ? "ChatGPT 로그인 필요"
                        : "설치 필요"
                    : "확인 중"}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!nativeWorkspace || busy}
                  onClick={() => void attempt(async () => setEngines(await call("engines_status")))}
                >
                  <RefreshCw size={14} />
                  연결 확인
                </Button>
              </div>
            </details>
          </details>
          <section className="work-main">
            {!project ? (
              <div className="work-empty">
                <FolderPlus size={28} />
                <h2>프로젝트 폴더를 연결하세요</h2>
                <p>조직을 선택하고 로컬 폴더를 연결하면 대화·작업·메모리를 함께 관리합니다.</p>
                <Button disabled={!nativeWorkspace} onClick={() => setConnecting(true)}>
                  폴더 연결
                </Button>
              </div>
            ) : (
              <>
                <div className="work-project-heading">
                  <div>
                    <p title={project.path}>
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
                      {sessionStatusLabel(active)}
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
                          {session && (
                            <>
                              <InterruptedWorkBanner
                                thread={session.id}
                                items={extractInterruptedWorkForThread(session)}
                              />
                              {!project.assistant && (
                                <BuildLockBanner key={session.id} thread={session.id} />
                              )}
                            </>
                          )}
                          {visibleSkillPromo && (
                            <SkillPromotionBanner
                              suggestion={visibleSkillPromo}
                              onPromote={(suggestion) => {
                                dismissSkillPromo(suggestion.id);
                                setPrompt((draft) =>
                                  draft.trim()
                                    ? `${draft}\n\n다음 반복 지시를 "${suggestion.title}" (${suggestion.orgScope}) 스킬로 저장해 줘:\n${suggestion.promptPattern}`
                                    : `다음 반복 지시를 "${suggestion.title}" (${suggestion.orgScope}) 스킬로 저장해 줘:\n${suggestion.promptPattern}`,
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
                      {!session && !submission.pending.length && (
                        <div className="chat-start">
                          <img
                            className="project-greeting-avatar"
                            src="/brand/t2e-face-128.webp"
                            alt="T2E"
                          />
                          <h3>{project.name}에서 무엇을 할까요?</h3>
                          <p>이 프로젝트의 고정 메모리와 최근 작업 기록을 전달합니다.</p>
                          <p>
                            작업은 연결된 폴더에서 실행됩니다. 변경 사항은 ‘변경 파일’에서 확인할 수
                            있습니다.
                          </p>
                        </div>
                      )}
                      {session && (
                        <Timed id="transcript">
                          <VirtualMessages
                            key={session.id}
                            session={session}
                            projectId={project.id}
                            name={providerName(session.provider, true)}
                            scrollRef={scroll}
                            beforeReply={transcriptMeta}
                          />
                        </Timed>
                      )}
                      <SubmittedMessage drafts={submission.pending} projectId={project.id} />
                      {hasDeploymentActivity(session) && <DeploymentChatCard session={session} />}
                      {session?.error && !submission.isPreviousFailure(session) && (
                        <div className="workspace-error">
                          {errorMessage(session.error, "대화 작업을 마치지 못했어요.")}
                        </div>
                      )}
                      {session?.approvals.map((a) => (
                        <ApprovalCard
                          key={a.id}
                          approval={a}
                          onAnswer={(allow, answers) =>
                            attempt(() =>
                              answerWithRefresh(
                                () =>
                                  call("answer_work", {
                                    sessionId: session.id,
                                    approvalId: a.id,
                                    allow,
                                    answers,
                                  }),
                                refresh,
                              ),
                            )
                          }
                        />
                      ))}
                    </div>
                    {pendingSettings && (
                      <SettingsConfirmation
                        items={pendingSettings}
                        onDone={() => setPendingSettings(null)}
                      />
                    )}
                    <form
                      ref={editForm}
                      className={`work-compose ${inputGroup} ${attachment.dragging ? "attachment-dragging" : ""}`}
                      {...(queueEdit.editing ? {} : attachment.events)}
                      onSubmit={(e) => {
                        e.preventDefault();
                        void launch();
                      }}
                    >
                      {follow.away && (
                        <LatestMessageButton
                          className="transcript-latest"
                          onClick={follow.latest}
                        />
                      )}
                      <CompactionNotice session={session} />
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
                            saveDraft(draftKey, submission.failed.text);
                            setAttachmentDraft(draftKey, submission.failed.files);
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
                        </>
                      )}
                      {quote && session && !queueEdit.editing && (
                        <ReplyChip sessionId={session.id} quote={quote} />
                      )}
                      <Textarea
                        bare
                        ref={composerInput}
                        {...slash.inputProps}
                        aria-label="프로젝트 작업 요청"
                        placeholder={
                          session ? "이어서 요청하세요" : "이 프로젝트에서 할 일을 입력하세요"
                        }
                        value={queueEdit.value ?? prompt}
                        disabled={queueEdit.busy || voiceActive}
                        maxLength={queueEdit.editing ? 50000 : undefined}
                        onChange={(e) => {
                          if (queueEdit.editing) queueEdit.change(e.target.value);
                          else {
                            setPrompt(e.target.value);
                            saveDraft(draftKey, e.target.value);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (queueEdit.editing) {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              queueEdit.cancel();
                              return;
                            }
                            if (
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
                            if (
                              (prompt.trim() || attachment.files.length) &&
                              !attachment.loading &&
                              !busy
                            )
                              void launch();
                          }
                        }}
                      />
                      {queueEdit.editing ? (
                        queueEdit.actions
                      ) : (
                        <div className="work-compose-toolbar compact-composebar">
                          <ComposerTools onAttach={attachment.pick} />
                          <PermissionControl
                            value={session?.reviewOnly ? "ask" : permission}
                            onChange={setPermission}
                            disabled={!!active || !!session?.reviewOnly}
                          />
                          <Select
                            label="실행기 선택"
                            iconOnly
                            value={provider}
                            disabled={!!active || busy || sending || !!session?.followUps?.length}
                            onValueChange={(value) => changeProvider(value as Provider)}
                            options={[
                              {
                                value: "claude",
                                label: "Claude Code",
                                icon: <AgentMark provider="claude" />,
                              },
                              {
                                value: "codex",
                                label: "Codex",
                                icon: <AgentMark provider="codex" />,
                              },
                              {
                                value: "gemini",
                                label: "Gemini",
                                icon: <AgentMark provider="gemini" />,
                              },
                            ]}
                          />
                          <fieldset
                            data-block="div"
                            className="composer-model-group"
                            aria-label="컨텍스트와 모델"
                          >
                            <ContextIndicator
                              session={session?.provider === provider ? session : undefined}
                            />
                            {
                              <ModelSettings
                                openRequest={modelRequest}
                                autoLabel={leadLabel}
                                remember={session?.kind !== "bot-chat"}
                                compact
                                provider={provider}
                                {...selection}
                                orgId={project.org || null}
                                newChat={!session}
                                disabled={
                                  !!active ||
                                  busy ||
                                  sending ||
                                  route.pending ||
                                  !!session?.followUps?.length
                                }
                                onChange={(next) => {
                                  route.choose(next);
                                  if (!next.customProviderId) {
                                    setModel(next.model);
                                    setEffort(next.effort);
                                  }
                                }}
                              />
                            }
                          </fieldset>

                          <VoiceInput
                            scope={draftKey}
                            value={prompt}
                            onChange={(text) => {
                              setPrompt(text);
                              saveDraft(draftKey, text);
                            }}
                            onActiveChange={setVoiceActive}
                            disabled={busy || sending || !!session?.reviewOnly}
                          />
                          {active && (prompt.trim() || attachment.files.length) ? (
                            <FollowupControls
                              disabled={voiceActive || busy || sending || attachment.loading}
                            />
                          ) : active ? (
                            <Button
                              type="button"
                              className="work-send"
                              aria-label="작업 중단"
                              disabled={busy}
                              onClick={() =>
                                void attempt(async () => {
                                  await call("stop_work", { sessionId: active.id });
                                  await refresh();
                                })
                              }
                            >
                              <Square size={12} fill="currentColor" />
                            </Button>
                          ) : (
                            <Button
                              type="submit"
                              className="work-send"
                              aria-label={session ? "이어서 실행" : "실행"}
                              disabled={
                                voiceActive ||
                                busy ||
                                sending ||
                                (!prompt.trim() && !attachment.files.length) ||
                                attachment.loading ||
                                !engines?.nodeFound ||
                                route.pending ||
                                !!route.error ||
                                (!selection.customProviderId &&
                                  !engines?.[session?.provider || provider].subscription)
                              }
                            >
                              <ArrowUp size={17} />
                            </Button>
                          )}
                        </div>
                      )}
                    </form>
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
              <DialogTitle>세션 이름 변경</DialogTitle>
              <DialogDescription>실행기와 관계없이 이름을 바꿀 수 있어요.</DialogDescription>
            </DialogHeader>
            <Input
              aria-label="새 세션 이름"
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
              저장
            </Button>
          </DialogContent>
        </Dialog>
        <Dialog open={handoff} onOpenChange={setHandoff}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>다른 세션에 전달</DialogTitle>
              <DialogDescription>
                현재 세션의 마지막 응답을 전달하고, 선택한 세션이 실행 중이면 작업을 마친 뒤
                전달합니다.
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
