import { ConversationStrip } from "@/features/creative/Progress";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { useBotRoute } from "@/lib/bot-route";
import { earlierChatIds, publishRemoteWorkspace } from "@/lib/bots";
import { captureSourceTarget, openCapture } from "@/lib/capture-records";
import { revealCodeView, showInCodeView } from "@/lib/code-view";
import { useComposerSession } from "@/lib/composer-session";
import { asksForCreationStatus } from "@/lib/creation-status";
import { filterEngineCommands, resolveEngineCommand } from "@/lib/engine-commands";
import { errorMessage } from "@/lib/error-text";
import { setOrganizations } from "@/lib/orgs";
import { phoneMeeting, phoneMentions, usePeerMentions } from "@/lib/peer-mentions";
import { applyPhoneLanguage } from "@/lib/phone-pack";
import { type PhoneRoute, openPhonePanel } from "@/lib/phone-panels";
import { PROVIDERS, type Provider, providerName } from "@/lib/providers";
import {
  type Identity,
  actionError,
  deviceIdentity,
  pairingError,
  phoneError,
  usePairingCode,
} from "@/lib/remote-pairing";
import { linkedSession, remoteTarget, startTarget } from "@/lib/remote-session-link";
import { type PhoneCommand, matchPhoneCommands, phoneCommand } from "@/lib/remote-slash";
import { forgetVisit, lastVisit, rememberVisit, returnTarget, useReturn } from "@/lib/remote-visit";
import { signals } from "@/lib/signals";
import { setTaskViewOnly } from "@/lib/task-access";
import { useEngineCommands } from "@/lib/use-engine-commands";
import { useDocumentEvent, useInterval, useWindowEvent } from "@/lib/use-event";
import { useExternalSessionSync } from "@/lib/use-external-session-sync";
import { useStopControls } from "@/lib/use-stopping";
import { useUiRequest } from "@/lib/use-ui-request";
import {
  type PermissionMode,
  RemoteRpcError,
  type Session,
  type Workspace,
  call,
} from "@/lib/workspace";
import { createWorkspaceSync } from "@/lib/workspace-sync";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { AgentMark } from "./agent-mark";
import { ApprovalCard } from "./approval-card";
import { BotNextApproval } from "./bot-next-approval";
import { BotsPanel } from "./bots-panel";
import { ChatComposer } from "./chat-composer";
import { ChatLoading } from "./chat-loading";
import { setAttachmentDraft, useComposerAttachments } from "./composer-attachments";
import { DeploymentChatCard, DeploymentDashboard } from "./deployment-dashboard";
import { FollowupComposerContext, useFollowupComposer } from "./followup-composer";
import { InlineMenu } from "./inline-menu";
import { notifyMacOnly } from "./mac-only";
import { savedModelSelection } from "./model-settings";
import { NotificationInbox } from "./notification-inbox";
import {
  remotePromptPlaceholder,
  remoteSendFailure,
  remoteSkillSendError,
} from "./remote-app-text";
import { RemoteArtifacts } from "./remote-artifacts";
import { RemoteCode } from "./remote-code";
import { type PhoneDialog, RemoteDialogs } from "./remote-dialogs";
import { RemoteConnecting, RemoteMissingChat, RemotePairing } from "./remote-login";
import { RemoteNavigation } from "./remote-navigation";
import { type Outgoing, RemoteOutgoingMessage } from "./remote-outgoing-message";
import { REMOTE_SIDE_PAGES, RemoteSidePage } from "./remote-pages";
import { RemoteEmptyChat, RemoteTranscript } from "./remote-transcript";
import { RemoteTodayDrawers } from "./today-briefing-popover";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { useChatViewport } from "./use-chat-viewport";
import { useHomeScreenInstall } from "./use-home-screen-install";
import { useRemoteTheme } from "./use-remote-theme";
import { WorkActivities } from "./work-activities";
import { PanelOpener } from "./workbench";
import "./remote.css";
export default function RemoteApp() {
  const t = useText();
  const [voiceActive, setVoiceActive] = useState(false);
  const [identity, setIdentity] = useState<Identity | null>(null);
  useEffect(() => setTaskViewOnly(!!identity && !identity.execute), [identity]);
  const [ready, setReady] = useState(false);
  const [code, setCode] = usePairingCode();
  const [name, setName] = useState(() => t("My phone", "나의 휴대폰"));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<Workspace>({ projects: [], sessions: [] });
  const [projectId, setProjectId] = useState(
    () => new URLSearchParams(location.search).get("project") || "",
  );
  const [dialog, setDialog] = useState<PhoneDialog | null>(null);
  const [sessionId, setSessionId] = useState("");
  const [provider, setProvider] = useState<Provider>("claude");
  const [settings, setSettings] = useState(() => ({
    claude: savedModelSelection("claude"),
    codex: savedModelSelection("codex"),
    gemini: savedModelSelection("gemini"),
  }));
  const [prompt, setPrompt] = useState("");
  const [page, setPage] = useState(() =>
    new URLSearchParams(location.search).has("preview") ? "artifacts" : "work",
  );
  const [deploymentOrg, setDeploymentOrg] = useState("");
  const [manage, setManage] = useState(false);
  const [target, setTarget] = useState("");
  const [handoff, setHandoff] = useState("");
  const theme = useRemoteTheme();
  const home = useHomeScreenInstall();
  const input = useRef<HTMLTextAreaElement>(null);
  const [permission, setPermission] = useState<PermissionMode>("guarded");
  const [outbox, setOutbox] = useState<Outgoing[]>([]);
  const sending = useRef(false);
  const attachment = useComposerAttachments(`remote:${projectId}:${sessionId}`);
  const initialized = useRef(false);
  const pendingLink = useRef(remoteTarget(location.search));
  const requested = useRef(new URLSearchParams(location.search).get("project"));
  const [missingLink, setMissingLink] = useState(false);
  const workspaceSync = useRef(
    createWorkspaceSync((request) => call("workspace_sync", { request })),
  );
  const detailId = useRef(sessionId);
  useLayoutEffect(() => {
    detailId.current = sessionId;
  });
  const [botId, setBotId] = useState("");
  const botChatId = useRef("");
  const [pendingBotChat, setPendingBotChat] = useState("");
  const refreshVersion = useRef(0);
  const appliedVersion = useRef(0);
  function choose(s: Session) {
    setProjectId(s.projectId);
    setTarget("");
    setHandoff("");
    setManage(false);
    setMissingLink(false);
    setSessionId(s.id);
    setProvider(s.provider);
    setPermission(s.permissionMode ?? "guarded");
    setPrompt("");
    setSettings((old) => ({
      ...old,
      [s.provider]: { model: s.model ?? "", effort: s.effort ?? "" },
    }));
  }
  function changeProject(id: string) {
    setMissingLink(false);
    setProjectId(id);
    setSessionId("");
    setPrompt("");
    setPermission("guarded");
    setTarget("");
    setHandoff("");
    setManage(false);
    rememberVisit(id);
  }
  function openConversation(to: { projectId: string; session?: Session }) {
    setPage("work");
    if (to.session) choose(to.session);
    else changeProject(to.projectId);
  }
  const syncFailures = useRef(0);
  const [syncNotice, setSyncNotice] = useState("");
  const reconnecting = t("Reconnecting to the Mac…", "Mac에 다시 연결하는 중이에요.");
  function detailIds(extraId?: string) {
    const bots = workspaceSync.current.getSnapshot().bots;
    return [
      ...new Set(
        [
          extraId || detailId.current,
          detailId.current,
          botChatId.current,
          ...[detailId.current, botChatId.current].flatMap((id) =>
            id ? earlierChatIds(bots, id) : [],
          ),
        ].filter(Boolean),
      ),
    ];
  }
  async function refresh(targetSessionId?: string) {
    const version = ++refreshVersion.current;
    return await attempt(
      async () => {
        const [device, workspace] = await Promise.all([
          deviceIdentity(),
          workspaceSync.current.read(detailIds(targetSessionId)),
        ]);
        if (version < appliedVersion.current) return;
        appliedVersion.current = version;
        syncFailures.current = 0;
        setSyncNotice("");
        setReady(true);
        applyPhoneLanguage(device.language, device.pack);
        setOrganizations(device.directory);
        setIdentity(device);
        const orgs = device.organizations;
        setDeploymentOrg((o) => (orgs.includes(o) ? o : orgs[0] || ""));
        setData(workspace);
        publishRemoteWorkspace(workspace);
        signals.generationChange.send();
        const target = pendingLink.current;
        if (target) {
          initialized.current = true;
          pendingLink.current = null;
          const selected = linkedSession(workspace, target);
          setMissingLink(!selected);
          if (selected) {
            setProjectId(selected.projectId);
            choose(selected);
          }
        } else if (
          !initialized.current &&
          (workspace.projects.length || workspace.sessions.length)
        ) {
          initialized.current = true;
          const first = startTarget(workspace, requested.current, lastVisit());
          if (first.session) choose(first.session);
          else setProjectId(first.projectId);
        } else {
          const viewed = data.sessions.find((s) => s.id === detailId.current);
          const back = returnTarget(workspace, viewed);
          if (back) openConversation(back);
          setProjectId((id) =>
            workspace.projects.some((p) => p.id === id) ||
            workspace.sessions.some((s) => s.id === detailId.current && s.projectId === id)
              ? id
              : workspace.projects[0]?.id || "",
          );
        }
      },
      (e) => {
        if (version < appliedVersion.current) return;
        appliedVersion.current = version;
        if (e instanceof RemoteRpcError && e.status === 401) {
          if (identity) {
            initialized.current = false;
            botChatId.current = "";
            setOutbox([]);
            changeProject("");
            forgetVisit();
          }
          setOrganizations([]);
          setIdentity(null);
          setData({ projects: [], sessions: [] });
          publishRemoteWorkspace({ projects: [], sessions: [] });
          workspaceSync.current = createWorkspaceSync((request) =>
            call("workspace_sync", { request }),
          );
          setReady(true);
          syncFailures.current = 0;
          setSyncNotice(
            errorMessage(e, t("Couldn't connect to the Mac.", "Mac과 연결하지 못했어요.")),
          );
        } else if (e instanceof RemoteRpcError && e.status < 500) {
          setSyncNotice(
            phoneError(
              e,
              t("Couldn't get the latest from the Mac.", "Mac의 최신 내용을 받지 못했어요."),
            ),
          );
        } else {
          syncFailures.current++;
          setSyncNotice(syncFailures.current > 1 ? reconnecting : "");
        }
      },
    );
  }
  const sync = useEffectEvent(() => {
    void refresh();
  });
  const syncIfSignedIn = useEffectEvent((targetSessionId: string) => {
    if (identity) void refresh(targetSessionId);
  });
  const resume = () => {
    if (!document.hidden) void refresh();
  };
  useEffect(() => {
    sync();
  }, []);
  useInterval(resume, 4000);
  useWindowEvent("online", resume);
  useDocumentEvent("visibilitychange", resume);
  useEffect(() => {
    syncIfSignedIn(sessionId);
  }, [sessionId]);
  signals.captureSource.useOn(() => {
    const target = captureSourceTarget();
    if (!target) return;
    const session = data.sessions.find((s) => s.id === target.sessionId);
    if (session) {
      choose(session);
      setPage("work");
    }
  });
  const matches = (item: Outgoing, m: Session["messages"][number]) =>
    m.request === item.clientMessageId || m.id === `remote-${item.clientMessageId}`;
  const receipt = (item: Outgoing) => {
    const targetId = item.acceptedId || item.sessionId;
    return data.sessions.find(
      (s) =>
        s.projectId === item.projectId &&
        (!targetId || s.id === targetId) &&
        (s.messages.some((m) => matches(item, m)) ||
          s.followUps?.some((q) => matches(item, q.message))),
    );
  };
  const settled = (item: Outgoing) => item.phase !== "sending" && !!receipt(item);
  const scopeOutbox = outbox.filter(
    (item) => item.projectId === projectId && (item.acceptedId || item.sessionId) === sessionId,
  );
  const pendingOutbox = scopeOutbox.filter((item) => !settled(item));
  const inFlightOutgoing = pendingOutbox.find((item) => item.phase !== "failed");
  const acknowledged = scopeOutbox.map(receipt).find(Boolean);
  const settledSession = scopeOutbox.find(settled);
  const settledReceipt = settledSession && receipt(settledSession);
  if (settledReceipt && !sessionId) setSessionId(settledReceipt.id);
  useEffect(() => {
    if (sessionId) rememberVisit(projectId, sessionId);
  }, [projectId, sessionId]);
  useUiRequest(projectId, sessionId, setPrompt);
  const editForm = useRef<HTMLFormElement>(null);
  const queueEdit = useFollowupComposer(sessionId, !!identity?.execute && !busy, editForm);
  const project = data.projects.find((p) => p.id === projectId);
  const session =
    data.sessions.find((s) => s.id === sessionId && s.projectId === projectId) || acknowledged;
  const org = project?.org || "all";
  const sessionEngine = session ? `${session.id}\n${session.provider}` : "";
  const [engineFor, setEngineFor] = useState("");
  if (engineFor !== sessionEngine) {
    setEngineFor(sessionEngine);
    if (session) setProvider(session.provider);
  }
  const bot = useBotRoute(session);
  const scope = project?.assistant ? undefined : projectId;
  const peers = usePeerMentions(identity && !bot ? project?.org : undefined, scope);
  const mentions = phoneMentions(data.bots ?? [], peers, prompt, org, scope, t);
  const currentProvider = bot?.provider ?? provider;
  const { context } = useComposerSession(session, currentProvider);
  const skillCatalog = useEngineCommands(
    currentProvider,
    projectId,
    !!identity?.execute && /^[/\$]/.test(prompt.trimStart()),
  );
  const skillMatches = filterEngineCommands(prompt, skillCatalog.commands);
  const skillInvocation = resolveEngineCommand(prompt, skillCatalog.commands);
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await fn();
        await refresh();
      },
      (e) => {
        setError(actionError(e));
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function pair() {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const r = await fetch("/api/pair", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, name }),
        });
        const v = await r.json();
        if (!r.ok) throw new RemoteRpcError(v.error, r.status);
        setCode("");
        await refresh();
      },
      (e) => {
        setError(pairingError(e));
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function openBotChat(id: string) {
    const known = data.sessions.find(
      (x) => x.id === data.bots?.find((b) => b.id === id)?.chatSessionId,
    );
    if (known) {
      botChatId.current = known.id;
      setPage("work");
      choose(known);
    } else {
      setBotId("");
      setPage("bots");
    }
    return await attempt(
      async () => {
        const sid = identity?.execute
          ? (
              await call("bot_control", {
                projectId: "",
                operation: "chat",
                input: { id },
              })
            ).sessionId
          : data.bots?.find((b) => b.id === id)?.chatSessionId || "";
        if (!sid) {
          setError(t("You haven't chatted with this bot yet.", "아직 이 봇과 나눈 대화가 없어요."));
          return;
        }
        if (known?.id === sid) return;
        botChatId.current = sid;
        setPendingBotChat(sid);
        void refresh();
      },
      (e) => {
        setError(errorMessage(e, t("Couldn't open the bot chat.", "봇 대화를 열지 못했어요.")));
      },
    );
  }
  signals.openRoutine.useOn(() => setPage("routines"));
  signals.openBot.useOn((id) => void openBotChat(id));
  const arrived = pendingBotChat ? data.sessions.find((x) => x.id === pendingBotChat) : undefined;
  if (arrived) {
    setPendingBotChat("");
    setPage("work");
    choose(arrived);
  }
  const canMoveAway =
    !prompt && !attachment.files.length && !attachment.loading && !inFlightOutgoing && !voiceActive;
  useReturn(canMoveAway);
  async function transmit(item: Outgoing) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    const update = (patch: Partial<Outgoing>) =>
      setOutbox((items) =>
        items.map((x) => (x.clientMessageId === item.clientMessageId ? { ...x, ...patch } : x)),
      );
    return await attempt(
      async () => {
        update({ phase: "sending", error: undefined });
        const {
          clientMessageId,
          projectId,
          sessionId,
          provider,
          permissionMode,
          prompt,
          model,
          effort,
          files,
        } = item;
        const meeting = await phoneMeeting(item, data, peers);
        const id =
          meeting ||
          (await call(item.delivery ? "submit_followup" : "start_work", {
            immediate: item.delivery === "now",
            clientMessageId,
            projectId,
            sessionId: sessionId || null,
            provider,
            permissionMode,
            prompt,
            manualRunner: item.manualRunner,
            model: model || null,
            effort: effort || null,
            attachments: files.map(({ name, dataUrl }) => ({ name, dataUrl })),
          }));
        update({ phase: "accepted", acceptedId: id });
        setSessionId(id);
        rememberVisit(projectId, id);
      },
      (e) => {
        const rejected = e instanceof RemoteRpcError && e.status >= 400 && e.status < 500;
        update({
          phase: "failed",
          rejected,
          error: rejected ? phoneError(e, remoteSendFailure(t, true)) : remoteSendFailure(t, false),
        });
      },
      () => {
        sending.current = false;
        setBusy(false);
        void refresh();
      },
    );
  }
  function send(delivery?: Outgoing["delivery"], request?: string) {
    if (voiceActive) return;
    if (sending.current || inFlightOutgoing) return;
    if (!request && /^[/\$]/.test(prompt.trimStart()) && !skillInvocation) {
      setError(remoteSkillSendError(t, skillCatalog.loading, skillCatalog.error));
      return;
    }
    const nextPrompt = request ?? skillInvocation?.text ?? prompt;
    const nextFiles = JSON.stringify(attachment.files);
    const item: Outgoing = {
      delivery,
      clientMessageId: crypto.randomUUID(),
      projectId,
      sessionId,
      provider: currentProvider,
      permissionMode: bot?.permission ?? permission,
      prompt: nextPrompt,
      files: attachment.files,
      ...(bot?.send ?? settings[currentProvider]),
      phase: "sending",
    };
    setOutbox((items) => [
      ...items.filter(
        (x) =>
          !settled(x) &&
          !(
            x.phase === "failed" &&
            x.projectId === projectId &&
            (x.acceptedId || x.sessionId) === sessionId &&
            x.prompt === nextPrompt &&
            JSON.stringify(x.files) === nextFiles
          ),
      ),
      item,
    ]);
    setPrompt("");
    attachment.clear();
    void transmit(item);
  }
  function editOutgoing(item: Outgoing) {
    if (prompt || attachment.files.length || attachment.loading) return;
    setPrompt(item.prompt);
    setAttachmentDraft(`remote:${projectId}:${sessionId}`, item.files);
    setOutbox((items) => items.filter((x) => x.clientMessageId !== item.clientMessageId));
    input.current?.focus();
  }
  function dismissOutgoing(item: Outgoing) {
    setOutbox((items) => items.filter((x) => x.clientMessageId !== item.clientMessageId));
  }
  const text = prompt.trim();
  const typedCommand = phoneCommand(text, t);
  const isCommand = !!typedCommand;
  const active = ["queued", "running", "waiting"].includes(session?.status || "");
  const stopControls = useStopControls(session, active, call, inFlightOutgoing?.prompt);
  function editTitle() {
    if (!session) return;
    setPrompt(`/rename ${session.title}`);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(8, 8 + session.title.length);
    });
  }
  const phoneOpen: Record<PhoneRoute, (panelOrg?: string) => void> = {
    create: () => setDialog("create"),
    workflow: () => setDialog("workflow"),
    resume: () => setDialog("resume"),
    tasks: () => setDialog("tasks"),
    rename: editTitle,
    changes: revealCodeView,
    todo: () => openCapture({ view: "todo", readOnly: !identity?.execute }),
    memory: () => setPage("memory"),
    journal: () => setPage("journal"),
    artifacts: () => setPage("artifacts"),
    deployments: (panelOrg) => {
      if (panelOrg && identity?.organizations.includes(panelOrg)) setDeploymentOrg(panelOrg);
      setPage("deployments");
    },
  };
  const openPanel = (id: string, panelOrg?: string) =>
    openPhonePanel(id, phoneOpen, notifyMacOnly, panelOrg);
  function manageSession(command: PhoneCommand) {
    if (!session) {
      setError(t("Open an existing chat first.", "기존 대화를 연 뒤 사용할 수 있어요."));
      return;
    }
    if (command.run === "handoff") {
      setManage(true);
      setPrompt("");
      return;
    }
    if (command.run === "archive") {
      if (active) {
        setError(
          t(
            "You can archive the chat once the task ends.",
            "작업이 끝나면 대화를 보관할 수 있어요.",
          ),
        );
        return;
      }
      void act(async () => {
        await call("manage_session", { sessionId: session.id, archived: true });
        changeProject(projectId);
      });
      return;
    }
    const title = text.slice(command.name.length + 1).trim();
    if (!title) {
      editTitle();
      return;
    }
    void act(async () => {
      await call("manage_session", { sessionId: session.id, title });
      setPrompt("");
    });
  }
  function runCommand(command: PhoneCommand) {
    switch (command.run) {
      case "rename":
      case "archive":
      case "handoff":
        manageSession(command);
        return;
      case "prompt":
        if (command.prompt)
          send(active || session?.followUps?.length ? "queue" : undefined, command.prompt);
        return;
      case "panel":
        if (command.panel) openPanel(command.panel);
        break;
      case "code":
        showInCodeView({ sessionId, tab: "changes", path: undefined });
        break;
      case "new":
        changeProject(projectId);
        break;
      case "page":
        if (command.page) setPage(command.page);
        break;
    }
    setPrompt("");
  }
  function submit() {
    if (busy || !identity?.execute || !projectId || attachment.loading || session?.archived) return;
    if (asksForCreationStatus(text)) {
      setDialog("create");
      setPrompt("");
      return;
    }
    if (typedCommand) runCommand(typedCommand);
    else if (text || attachment.files.length)
      send(active || session?.followUps?.length ? "queue" : undefined);
  }
  const botChat = session?.kind === "bot-chat";
  const isMissingSession = sessionId && !session && !pendingOutbox.length;
  const canTrackViewport =
    ready && !!identity && page === "work" && !missingLink && !isMissingSession;
  const viewportRef = useChatViewport(canTrackViewport);
  useExternalSessionSync(identity?.execute ? session : undefined, refresh);
  if (!ready) return <RemoteConnecting notice={syncNotice} />;
  if (!identity)
    return (
      <RemotePairing
        name={name}
        onName={setName}
        code={code}
        onCode={setCode}
        busy={busy}
        notice={syncNotice}
        error={error}
        onPair={() => void pair()}
      />
    );
  if (missingLink || isMissingSession)
    return <RemoteMissingChat onBack={() => changeProject(data.projects[0]?.id || "")} />;
  const getTranscriptName = () => {
    if (botChat) return session?.title ?? "";
    return project?.assistant ? t("T2E", "티투이") : providerName(currentProvider, true);
  };
  const renderHandoff = () => {
    if (!session || !manage) return null;
    const canHandoff = !busy && identity.execute && !!target && !!handoff.trim();
    const targets = [
      { value: "", label: t("Chat to hand off to", "결과를 전달할 대화") },
      ...data.sessions
        .filter(
          (s) =>
            s.id !== session.id &&
            !s.archived &&
            data.projects.find((p) => p.id === s.projectId)?.org === org,
        )
        .map((s) => ({ value: s.id, label: s.title })),
    ];
    return (
      <section className="remote-session-tools" aria-label={t("Hand off results", "결과 전달")}>
        <Button variant="ghost" size="xs" type="button" onClick={() => setManage(false)}>
          {t("Close", "닫기")}
        </Button>
        <Select
          label={t("Session to hand off to", "전달할 세션")}
          value={target}
          onValueChange={setTarget}
          options={targets}
        />
        <Input
          aria-label={t("Handoff request", "전달 요청")}
          value={handoff}
          onChange={(e) => setHandoff(e.target.value)}
          placeholder={t("Review this result and carry on", "이 결과를 검토하고 이어서 진행해 줘")}
        />
        <Button
          disabled={!canHandoff}
          onClick={() =>
            void act(() =>
              call("session_handoff", {
                sourceId: session.id,
                targetId: target,
                instruction: handoff,
              }),
            )
          }
        >
          {t("Hand off results", "결과 전달")}
        </Button>
      </section>
    );
  };
  const renderSlashMenu = () => {
    if (queueEdit.editing || !identity.execute) return null;
    if (!bot && mentions.items.length)
      return (
        <InlineMenu
          touch
          label={t("Mentions", "멘션")}
          items={mentions.items}
          onPick={(index) => {
            setPrompt(mentions.pick(index));
            input.current?.focus();
          }}
        />
      );
    const matches = text.startsWith("/") && !text.includes(" ") ? matchPhoneCommands(text, t) : [];
    const shouldShowCommands = matches.length > 0;
    if (shouldShowCommands)
      return (
        <InlineMenu
          touch
          label={t("Chat commands", "대화 명령")}
          items={matches.map((c) => ({
            key: c.name,
            group: t("Commands", "명령"),
            name: `/${c.name}`,
            kind: c.label,
            description: c.description,
          }))}
          onPick={(index) => {
            const picked = matches[index];
            if (!picked) return;
            const needsConfirm = picked.run === "archive" || picked.run === "handoff";
            if (!needsConfirm) return runCommand(picked);
            setPrompt(`/${picked.name}`);
            input.current?.focus();
          }}
        />
      );
    const shouldShowSkills =
      /^[/\$]/.test(text) && !matches.length && !isCommand && !skillInvocation?.args;
    if (!shouldShowSkills) return null;
    const hasNoSkills = !skillMatches.length && !skillCatalog.loading && !skillCatalog.error;
    return (
      <InlineMenu
        touch
        label={t("Choose a skill", "스킬 선택")}
        items={skillMatches.map((c) => ({
          key: c.insert,
          group: t("Skills", "스킬"),
          name: c.insert.trim(),
          kind: t("Skill", "스킬"),
          description: c.description,
        }))}
        onPick={(index) => {
          setPrompt(skillMatches[index]?.insert ?? "");
          input.current?.focus();
        }}
      >
        {skillCatalog.loading && (
          <output>{t("Checking installed skills…", "설치된 스킬 확인 중…")}</output>
        )}
        {skillCatalog.error && (
          <p role="alert">
            {skillCatalog.error}{" "}
            <Button variant="outline" size="xs" type="button" onClick={skillCatalog.retry}>
              {t("Load again", "다시 불러오기")}
            </Button>
          </p>
        )}
        {hasNoSkills && <p>{t("No matching skills.", "일치하는 스킬이 없어요.")}</p>}
      </InlineMenu>
    );
  };
  const renderComposer = () => {
    const canChangeSettings = identity.execute && !active && !busy;
    const canChangeProvider = canChangeSettings && !inFlightOutgoing && !session?.followUps?.length;
    const isVoiceDisabled =
      !identity.execute || busy || !!inFlightOutgoing || !projectId || !!session?.archived;
    const isSending = !!inFlightOutgoing && !isCommand;
    return (
      <div className="remote-compose-dock">
        {project?.assistant && !botChat && (
          <RemoteTodayDrawers readOnly={!identity.execute} sessionId={sessionId} />
        )}
        {session && project?.org && !project.assistant && (
          <ConversationStrip
            key={session.id}
            sessionId={session.id}
            org={project.org}
            bot={botChat}
            writable={identity.execute}
            onFull={() => setDialog("create")}
          />
        )}
        {session?.archived && identity.execute && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
            <span>
              {t(
                "This chat is archived. Restore it to keep sending messages.",
                "보관된 대화예요. 복원하면 이어서 메시지를 보낼 수 있어요.",
              )}
            </span>
            <Button
              variant="outline"
              size="xs"
              type="button"
              disabled={busy}
              onClick={() =>
                void act(() => call("manage_session", { sessionId: session.id, archived: false }))
              }
            >
              {t("Restore chat", "대화 복원")}
            </Button>
          </div>
        )}
        <ChatComposer
          formRef={editForm}
          inputRef={input}
          editor={queueEdit}
          attachment={attachment}
          className="today-composer"
          toolbarClass="today-composebar"
          label={t("Remote task request", "원격 작업 요청")}
          placeholder={remotePromptPlaceholder(t, {
            execute: identity.execute,
            projectId,
            archived: session?.archived,
            assistant: project?.assistant,
          })}
          value={prompt}
          onChange={setPrompt}
          voiceActive={voiceActive}
          onSend={submit}
          modifiedEnter
          readOnly={!identity.execute}
          ignoreDrop={!!inFlightOutgoing && !sessionId}
          slash={{ ...mentions.slash, menu: <></> }}
          beforeFiles={renderSlashMenu()}
          tools={{
            attachmentOnly: true,
            attachmentDisabled:
              !identity.execute ||
              !projectId ||
              !!session?.archived ||
              (!!inFlightOutgoing && !sessionId),
            permission: bot
              ? undefined
              : {
                  value: permission,
                  onChange: setPermission,
                  disabled: !canChangeSettings,
                },
            runner: {
              control: (
                <Select
                  label={t("Runner", "실행기")}
                  iconOnly
                  disabled={!canChangeProvider}
                  value={currentProvider}
                  onValueChange={(v) => {
                    if (!v) bot?.reset();
                    else if (bot) bot.choose(v as typeof provider);
                    else setProvider(v as typeof provider);
                  }}
                  options={[
                    ...(bot?.pinned
                      ? [{ value: "", label: t("Back to the tier table", "등급표대로 되돌리기") }]
                      : []),
                    ...PROVIDERS.map((v) => ({
                      value: v as string,
                      label: providerName(v, true),
                      icon: <AgentMark provider={v} />,
                    })),
                  ]}
                />
              ),
            },
            context,
            model: bot
              ? { tier: bot }
              : {
                  provider: currentProvider,
                  ...settings[currentProvider],
                  onChange: (s) => setSettings((v) => ({ ...v, [currentProvider]: s })),
                },
            voice: {
              scope: `remote:${projectId}:${sessionId}`,
              onActiveChange: setVoiceActive,
              disabled: isVoiceDisabled,
            },
          }}
          actions={{
            running: !!session && active && !isCommand,
            busy: busy || isSending,
            stopDisabled: busy || !identity.execute,
            ...stopControls,
            onStop: () => void act(stopControls.stop),
            sendDisabled: !projectId || session?.archived,
            sendLabel: t("Send", "전송"),
          }}
        />
      </div>
    );
  };

  const renderWorkPage = () => {
    const canEditOutgoing = !busy && !prompt && !attachment.files.length && !attachment.loading;
    const activeBot = botChat && data.bots?.find((b) => b.id === session?.botId);
    const isEmptyBotChat = botChat && !session?.messages.length && !pendingOutbox.length;
    return (
      <>
        {renderHandoff()}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <ChatLoading session={session} />
          <RemoteTranscript
            today={!!project?.assistant && !botChat}
            beforeReply={
              <div className="transcript-meta">
                <WorkActivities activities={session?.activities ?? []} />
              </div>
            }
            renderDecision={(a, decisionSession) => {
              const disabled = busy || !identity.execute;
              const answer = (allow: boolean, answers: Record<string, string>) =>
                act(() =>
                  call("answer_work", {
                    sessionId: decisionSession,
                    approvalId: a.id,
                    allow,
                    answers,
                  }),
                );
              if (a.kind === "gitConnection")
                return (
                  <article className="tool-card" key={a.id}>
                    <h3>{a.title}</h3>
                    <p>{a.details}</p>
                    <p>{t("Connect GitHub on the Mac.", "GitHub 연결은 Mac에서 진행해 주세요.")}</p>
                  </article>
                );
              return <ApprovalCard key={a.id} approval={a} disabled={disabled} onAnswer={answer} />;
            }}
            canExecute={identity.execute}
            key={`${projectId}:${sessionId}`}
            outgoingId={pendingOutbox.at(-1)?.clientMessageId}
            session={session}
            projectId={projectId}
            name={getTranscriptName()}
          >
            {activeBot && <BotNextApproval bot={activeBot} canExecute={identity.execute} />}
            {pendingOutbox
              .filter((item) => !receipt(item))
              .map((item) => (
                <RemoteOutgoingMessage
                  key={item.clientMessageId}
                  item={item}
                  canRetry={identity.execute && !busy && !inFlightOutgoing}
                  canEdit={canEditOutgoing}
                  onRetry={() => void transmit(item)}
                  onEdit={() => editOutgoing(item)}
                  onDismiss={() => dismissOutgoing(item)}
                />
              ))}
            {isEmptyBotChat && (
              <p className="bot-board-empty">
                {t(
                  "No messages yet. Write something below.",
                  "아직 나눈 대화가 없어요. 아래에 할 말을 적어 보세요.",
                )}
              </p>
            )}
            {!session && !pendingOutbox.length && <RemoteEmptyChat connected={!!project} />}
            {session && identity.organizations?.includes(org) && (
              <DeploymentChatCard
                session={session}
                canExecute={identity.execute}
                onOpen={() => {
                  setDeploymentOrg(org);
                  setPage("deployments");
                }}
              />
            )}
            {session?.error && (
              <p role="alert">
                {errorMessage(session.error, t("That didn't finish.", "작업을 마치지 못했어요."))}
              </p>
            )}
          </RemoteTranscript>
          {renderComposer()}
        </div>
      </>
    );
  };
  const show = (id?: string) => {
    const found = data.sessions.find((s) => s.id === id);
    if (!found) return;
    setPage("work");
    choose(found);
  };
  const renderPage = () => {
    switch (page) {
      case "deployments":
        return (
          <section className="remote-deployments">
            {identity.organizations?.length ? (
              <>
                <Select
                  label={t("Deployment organization", "배포 조직")}
                  value={deploymentOrg}
                  onValueChange={setDeploymentOrg}
                  options={identity.directory.map(({ id, name }) => ({ value: id, label: name }))}
                />
                {deploymentOrg && (
                  <DeploymentDashboard
                    key={deploymentOrg}
                    org={deploymentOrg}
                    canExecute={identity.execute}
                  />
                )}
              </>
            ) : (
              <p>
                {t(
                  "The deployment board works on devices connected per organization. Choose an organization in the Mac's remote access settings and connect again.",
                  "배포 대시보드은 조직 단위로 연결한 기기에서 사용할 수 있어요. Mac의 원격 연결 설정에서 조직을 선택해 다시 연결해 주세요.",
                )}
              </p>
            )}
          </section>
        );
      case "bots":
        return (
          <section className="remote-bots-page">
            {pendingBotChat && (
              <output className="bot-board-empty">
                {t("Opening the bot chat…", "봇 대화를 여는 중…")}
              </output>
            )}
            <BotsPanel
              botId={botId.startsWith("edit:") ? botId : ""}
              onBot={(id) => {
                if (id && !id.startsWith("edit:")) {
                  void openBotChat(id);
                  return;
                }
                setBotId(id);
                if (!id) botChatId.current = "";
              }}
              canExecute={identity.execute}
              onProject={(seed) => show(seed.sessionId)}
              onChatSession={(sid) => {
                if (botChatId.current !== sid) {
                  botChatId.current = sid;
                  void refresh();
                }
              }}
            />
          </section>
        );
      case "artifacts":
        return <RemoteArtifacts projectId={projectId} canEdit={identity.execute} />;
      case "inbox":
        return (
          <NotificationInbox
            org={org}
            refreshWorkspace={refresh}
            remote
            readOnly={!identity.execute}
          />
        );
      default: {
        const side = REMOTE_SIDE_PAGES.find((id) => id === page);
        if (!side) return renderWorkPage();
        const canEdit = identity.execute;
        return <RemoteSidePage page={side} project={project} canEdit={canEdit} onSession={show} />;
      }
    }
  };
  return (
    <FollowupComposerContext.Provider value={queueEdit.context}>
      <PanelOpener open={openPanel}>
        <main ref={viewportRef} className="remote-app" data-page={page}>
          {projectId && <RemoteCode key={projectId} projectId={projectId} />}
          <RemoteDialogs
            open={dialog}
            onClose={() => setDialog(null)}
            sessionId={sessionId}
            projectId={projectId}
            org={org}
            canExecute={identity.execute}
            sessions={data.sessions}
            projects={data.projects}
            onResume={async (s) => {
              await refresh();
              choose(s);
              setDialog(null);
            }}
          />
          <RemoteNavigation
            theme={theme}
            data={data}
            project={project}
            session={session}
            page={page}
            name={identity.name}
            execute={identity.execute}
            busy={busy}
            onConversation={(p, s) => openConversation({ projectId: p.id, session: s })}
            onPage={(id) => {
              if (id === "create") return setDialog("create");
              if (id === "code")
                return showInCodeView({ sessionId, tab: "changes", path: undefined });
              if (id === "bots") setBotId("");
              setPage(id);
            }}
            onBot={(id) => {
              if (id && !id.startsWith("edit:")) {
                void openBotChat(id);
                return;
              }
              setBotId(id);
              setPage("bots");
            }}
            botId={botId}
            home={home}
            onLogout={() =>
              void act(async () => {
                const response = await fetch("/api/logout", { method: "POST" });
                if (!response.ok)
                  throw new Error(t("Couldn't disconnect.", "연결을 해제하지 못했어요."));
                initialized.current = false;
                setOutbox([]);
                changeProject("");
                forgetVisit();
                setOrganizations([]);
                setIdentity(null);
              })
            }
          />
          {syncNotice && <output className="remote-sync-notice">{syncNotice}</output>}
          {error && (
            <p className="remote-error" role="alert">
              {error}
            </p>
          )}
          {renderPage()}
        </main>
      </PanelOpener>
    </FollowupComposerContext.Provider>
  );
}
