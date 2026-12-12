import { attempt } from "@/lib/attempt";
import { earlierChatIds, publishRemoteWorkspace } from "@/lib/bots";
import { captureSourceTarget } from "@/lib/capture-records";
import { filterEngineCommands, resolveEngineCommand } from "@/lib/engine-commands";
import { errorMessage } from "@/lib/error-text";
import { useProjectMemories } from "@/lib/project-memories";
import { PROVIDERS, type Provider, providerName } from "@/lib/providers";
import { linkedSession, remoteTarget } from "@/lib/remote-session-link";
import { signals } from "@/lib/signals";
import { readStored, writeStored } from "@/lib/stored";
import { useAutoGrow } from "@/lib/use-auto-grow";
import { useEngineCommands } from "@/lib/use-engine-commands";
import { useDocumentEvent, useInterval, useWindowEvent } from "@/lib/use-event";
import { useExternalSessionSync } from "@/lib/use-external-session-sync";
import { useUiRequest } from "@/lib/use-ui-request";
import {
  type PermissionMode,
  type Project,
  RemoteRpcError,
  type Session,
  type Workspace,
  call,
} from "@/lib/workspace";
import { type SyncResponse, createWorkspaceSync } from "@/lib/workspace-sync";
import { ArrowUp, Plus, Square } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { AgentMark } from "./agent-mark";
import { useLeadLabel } from "./bot-chat-model";
import { BotsPanel } from "./bots-panel";
import { setAttachmentDraft, useComposerAttachments } from "./composer-attachments";
import { CompactionNotice, ContextIndicator } from "./context-indicator";
import { DeploymentChatCard, DeploymentDashboard } from "./deployment-dashboard";
import { FollowupComposerContext, useFollowupComposer } from "./followup-composer";
import { FollowupControls } from "./followup-controls";
import { ModelSettings, savedModelSelection } from "./model-settings";
import { NotificationInbox } from "./notification-inbox";
import { PermissionControl } from "./permission-control";
import { RemoteArtifacts } from "./remote-artifacts";
import { RemoteNavigation } from "./remote-navigation";
import { type Outgoing, RemoteOutgoingMessage } from "./remote-outgoing-message";
import { RemoteTranscript } from "./remote-transcript";
import { ResumeSessionPicker } from "./resume-session-picker";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input, Textarea } from "./ui/input";
import { Item } from "./ui/rows";
import { Select } from "./ui/select";
import { useChatViewport } from "./use-chat-viewport";
import { useHomeScreenInstall } from "./use-home-screen-install";
import { useRemoteTheme } from "./use-remote-theme";
import { VoiceInput } from "./voice-input";
import "./remote.css";
import { withKeys } from "@/lib/keys";
type Identity = { name: string; execute: boolean; expires: number; organizations: string[] };
async function deviceIdentity(): Promise<Identity> {
  const response = await fetch("/api/command", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "identity" }),
  });
  if (!response.ok) throw new RemoteRpcError("이 기기의 연결을 확인해 주세요.", response.status);
  const row = await response.json();
  return {
    name: row.name ?? row.organization,
    execute: row.writable === true,
    expires: row.expires,
    organizations: [row.organization],
  };
}

function actionError(error: unknown) {
  return error instanceof TypeError
    ? "Mac의 응답을 받지 못했어요. 연결 상태를 확인해 주세요."
    : errorMessage(error, "Mac에서 요청을 처리하지 못했어요.");
}
function updateLocation(project: string, session = "") {
  const url = new URL(location.href);
  if (project) url.searchParams.set("project", project);
  else url.searchParams.delete("project");
  if (session) url.searchParams.set("session", session);
  else url.searchParams.delete("session");
  window.history.replaceState(null, "", url);
  if (session) writeStored("t2e.remote.lastConversation", url.search);
}
export default function RemoteApp() {
  const [voiceActive, setVoiceActive] = useState(false);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [ready, setReady] = useState(false);
  const [code, setCode] = useState("");
  const [name, setName] = useState("나의 휴대폰");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<Workspace>({ projects: [], sessions: [] });
  const [projectId, setProjectId] = useState(
    () => new URLSearchParams(location.search).get("project") || "",
  );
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
  const [approvalAnswers, setApprovalAnswers] = useState<Record<string, Record<string, string>>>(
    {},
  );
  const [resumeOpen, setResumeOpen] = useState(false);
  const memories = useProjectMemories(projectId, data.memoryRevision, page === "memory");
  const [botPick, setBotPick] = useState({ model: "", effort: "" });
  const theme = useRemoteTheme();
  const home = useHomeScreenInstall();
  const input = useRef<HTMLTextAreaElement>(null);
  const [permission, setPermission] = useState<PermissionMode>("bypass");
  const [outbox, setOutbox] = useState<Outgoing[]>([]);
  const sending = useRef(false);
  const attachment = useComposerAttachments(`remote:${projectId}:${sessionId}`);
  const initialized = useRef(false);
  const pendingLink = useRef(remoteTarget(location.search));
  const [missingLink, setMissingLink] = useState(false);
  const workspaceSync = useRef(
    createWorkspaceSync((request) => call<SyncResponse>("workspace_sync", { request })),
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
    setPermission(s.permissionMode ?? "bypass");
    setPrompt("");
    setSettings((old) => ({
      ...old,
      [s.provider]: { model: s.model ?? "", effort: s.effort ?? "" },
    }));
  }
  const syncFailures = useRef(0);
  const [syncNotice, setSyncNotice] = useState("");
  const reconnecting = "Mac에 다시 연결하는 중이에요.";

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
        setIdentity(device);
        setDeploymentOrg((o) =>
          device.organizations?.includes(o) ? o : device.organizations?.[0] || "",
        );
        setData(workspace);
        publishRemoteWorkspace(workspace);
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
        } else if (!initialized.current && workspace.projects.length) {
          initialized.current = true;
          const requested = new URLSearchParams(location.search).get("project");
          const remembered = remoteTarget(readStored("t2e.remote.lastConversation") || "");
          const last = remembered && linkedSession(workspace, remembered);
          const recent = workspace.sessions
            .filter(
              (s) =>
                !s.archived && s.kind !== "bot-chat" && (!requested || s.projectId === requested),
            )
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
          const first = !requested && last && !last.archived ? last : recent;
          if (first) choose(first);
          else
            setProjectId(
              workspace.projects.find((p) => p.id === requested)?.id ||
                workspace.projects[0]?.id ||
                "",
            );
        } else {
          setProjectId((id) =>
            workspace.projects.some((p) => p.id === id) ? id : workspace.projects[0]?.id || "",
          );
        }
      },
      (e) => {
        if (version < appliedVersion.current) return;
        appliedVersion.current = version;
        if (e instanceof RemoteRpcError && e.status === 401) {
          setIdentity(null);
          setData({ projects: [], sessions: [] });
          publishRemoteWorkspace({ projects: [], sessions: [] });
          workspaceSync.current = createWorkspaceSync((request) =>
            call<SyncResponse>("workspace_sync", { request }),
          );
          setReady(true);
          syncFailures.current = 0;
          const notice = errorMessage(e, "Mac과 연결하지 못했어요.");
          setSyncNotice(notice === "기기를 연결해 주세요." ? "" : notice);
        } else if (e instanceof RemoteRpcError && e.status < 500) {
          setSyncNotice(errorMessage(e, "Mac의 최신 내용을 받지 못했어요."));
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
      setProjectId(session.projectId);
      setSessionId(session.id);
      setPage("work");
    }
  });
  const receipt = (item: Outgoing) =>
    data.sessions.find(
      (s) =>
        s.projectId === item.projectId &&
        (!item.sessionId || s.id === item.sessionId) &&
        (s.messages.some((m) => m.id === `remote-${item.clientMessageId}`) ||
          s.followUps?.some((q) => q.message.id === `remote-${item.clientMessageId}`)),
    );
  const settled = (item: Outgoing) => item.phase !== "sending" && !!receipt(item);
  const sent = outbox.find(
    (item) => item.projectId === projectId && (item.acceptedId || item.sessionId) === sessionId,
  );
  const acknowledged = sent && receipt(sent);
  const outgoing = sent && !settled(sent) ? sent : undefined;
  if (sent && acknowledged && settled(sent) && !sessionId) setSessionId(acknowledged.id);
  useEffect(() => {
    if (sessionId) updateLocation(projectId, sessionId);
  }, [projectId, sessionId]);
  useUiRequest(projectId, sessionId, setPrompt);
  const editForm = useRef<HTMLFormElement>(null);
  const queueEdit = useFollowupComposer(sessionId, !!identity?.execute && !busy, editForm);
  useAutoGrow(input, queueEdit.value ?? prompt);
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
  const currentProvider = provider;
  const leadLabel = useLeadLabel(session, currentProvider);
  const pickScope = `${sessionId}\n${currentProvider}`;
  const [pickFor, setPickFor] = useState(pickScope);
  if (pickFor !== pickScope) {
    setPickFor(pickScope);
    setBotPick({ model: "", effort: "" });
  }
  const skillCatalog = useEngineCommands(
    currentProvider,
    projectId,
    !!identity?.execute && /^[/\$]/.test(prompt.trimStart()),
  );
  const skillMatches = filterEngineCommands(prompt, skillCatalog.commands);
  const skillInvocation = resolveEngineCommand(prompt, skillCatalog.commands);
  function changeProject(id: string) {
    setMissingLink(false);
    setProjectId(id);
    setSessionId("");
    setPrompt("");
    setPermission("bypass");
    setTarget("");
    setHandoff("");
    setManage(false);
    updateLocation(id);
  }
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
        if (!r.ok) throw new Error(v.error);
        setCode("");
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
              await call<{ sessionId: string }>("bot_control", {
                projectId: "",
                operation: "chat",
                input: { id },
              })
            ).sessionId
          : data.bots?.find((b) => b.id === id)?.chatSessionId || "";
        if (!sid) {
          setError("아직 이 봇과 나눈 대화가 없어요.");
          return;
        }
        if (known?.id === sid) return;
        botChatId.current = sid;
        setPendingBotChat(sid);
        void refresh();
      },
      (e) => {
        setError(errorMessage(e, "봇 대화를 열지 못했어요."));
      },
    );
  }
  const arrived = pendingBotChat ? data.sessions.find((x) => x.id === pendingBotChat) : undefined;
  if (arrived) {
    setPendingBotChat("");
    setPage("work");
    choose(arrived);
  }
  function openConversation(p: Project, s?: Session) {
    setPage("work");
    if (s) choose(s);
    else changeProject(p.id);
  }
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
        const today = data.projects.find((p) => p.id === projectId);
        if (
          !item.delivery &&
          !files.length &&
          today?.assistant &&
          today.org === "all" &&
          prompt.includes("@") &&
          data.bots?.some((b) => b.status === "active")
        ) {
          const council = await call<{ council: boolean }>("today_council", {
            prompt,
            clientMessageId,
            org: today.org,
            sessionId,
            provider,
            model,
          });
          if (council.council) {
            update({ phase: "accepted", acceptedId: sessionId });
            return;
          }
        }
        const id = await call<string>(item.delivery ? "submit_followup" : "start_work", {
          immediate: item.delivery === "now",
          clientMessageId,
          projectId,
          sessionId: sessionId || null,
          provider,
          permissionMode,
          prompt,
          model: model || null,
          effort: effort || null,
          attachments: files.map(({ name, dataUrl }) => ({ name, dataUrl })),
        });
        update({ phase: "accepted", acceptedId: id });
        setSessionId(id);
        updateLocation(projectId, id);
      },
      (e) => {
        const rejected = e instanceof RemoteRpcError && e.status >= 400 && e.status < 500;
        update({
          phase: "failed",
          rejected,
          error: rejected
            ? errorMessage(e, "Mac이 이 요청을 받지 않았어요.")
            : "Mac의 전송 확인을 받지 못했어요.",
        });
      },
      () => {
        sending.current = false;
        setBusy(false);
        void refresh();
      },
    );
  }
  function send(delivery?: Outgoing["delivery"]) {
    if (voiceActive) return;
    if (sending.current || outgoing) return;
    if (/^[/\$]/.test(prompt.trimStart()) && !skillInvocation) {
      setError(
        skillCatalog.loading
          ? "설치된 스킬을 확인 중이에요. 잠시 후 다시 보내 주세요."
          : skillCatalog.error || "일치하는 명령어나 스킬이 없어요.",
      );
      return;
    }
    const item: Outgoing = {
      delivery,
      clientMessageId: crypto.randomUUID(),
      projectId,
      sessionId,
      provider: currentProvider,
      permissionMode: permission,
      prompt: skillInvocation?.text ?? prompt,
      files: attachment.files,
      ...(botChat ? botPick : settings[currentProvider]),
      phase: "sending",
    };
    setOutbox((items) => [...items.filter((x) => !settled(x)), item]);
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
  const text = prompt.trim();
  const command = text.split(/\s+/)[0]?.toLowerCase();
  const commands: [string, string][] = [
    ["/resume", "대화 이어하기"],
    ["/rename", "대화 이름 변경"],
    ["/archive", "대화 보관"],
    ["/handoff", "결과 전달"],
  ];
  const isCommand = commands.some(([id]) => command === id);
  const active = ["queued", "running", "waiting"].includes(session?.status || "");
  function editTitle() {
    if (!session) return;
    setPrompt(`/rename ${session.title}`);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(8, 8 + session.title.length);
    });
  }
  function submit() {
    if (voiceActive) return;
    if (queueEdit.editing) {
      void queueEdit.save();
      return;
    }
    if (busy || !identity?.execute || !projectId || attachment.loading || session?.archived) return;
    if (isCommand) {
      if (command === "/resume") {
        setResumeOpen(true);
        setPrompt("");
        return;
      }
      if (!session) {
        setError("기존 대화를 연 뒤 사용할 수 있어요.");
        return;
      }
      if (command === "/rename") {
        const title = text.slice(7).trim();
        if (!title) {
          editTitle();
          return;
        }
        void act(async () => {
          await call("manage_session", { sessionId: session.id, title });
          setPrompt("");
        });
      } else if (command === "/archive") {
        if (active) {
          setError("작업이 끝나면 대화를 보관할 수 있어요.");
          return;
        }
        void act(async () => {
          await call("manage_session", { sessionId: session.id, archived: true });
          changeProject(projectId);
        });
      } else {
        setManage(true);
        setPrompt("");
      }
    } else if (text || attachment.files.length)
      send(active || session?.followUps?.length ? "queue" : undefined);
  }
  const botChat = session?.kind === "bot-chat";
  const viewportRef = useChatViewport(
    ready && !!identity && page === "work" && !missingLink && !(sessionId && !session && !outgoing),
  );
  useExternalSessionSync(identity ? session : undefined, refresh);
  if (!ready)
    return (
      <main className="remote-login">
        <output>{syncNotice || "Mac에 연결하고 있어요…"}</output>
      </main>
    );
  if (!identity)
    return (
      <main className="remote-login">
        <img src="/brand/paro-icon-128.png" alt="파로" width={64} height={64} />
        <h1>T2E</h1>
        <p>Mac에서 만든 연결 코드를 입력해 주세요.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void pair();
          }}
        >
          <label>
            기기 이름
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              autoComplete="off"
            />
          </label>
          <label>
            8자리 연결 코드
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))}
              inputMode="numeric"
              pattern="[0-9]{8}"
              autoComplete="one-time-code"
              required
            />
          </label>
          <Button disabled={busy || code.length !== 8}>연결</Button>
        </form>
        {syncNotice && <output>{syncNotice}</output>}
        {error && <p role="alert">{error}</p>}
        <p>Mac과 휴대폰 모두 Tailscale에 연결되어 있어야 해요.</p>
      </main>
    );
  if (missingLink || (sessionId && !session && !outgoing))
    return (
      <main className="remote-login">
        <h1>이 대화를 열 수 없어요</h1>
        <p>대화가 삭제됐거나 이 기기에 해당 프로젝트 접근 권한이 없어요.</p>
        <Button onClick={() => changeProject(data.projects[0]?.id || "")}>내 대화 목록</Button>
      </main>
    );
  return (
    <FollowupComposerContext.Provider value={queueEdit.context}>
      <main ref={viewportRef} className="remote-app" data-page={page}>
        <RemoteNavigation
          theme={theme}
          data={data}
          project={project}
          session={session}
          page={page}
          name={identity.name}
          execute={identity.execute}
          busy={busy}
          onConversation={openConversation}
          onPage={(id) => {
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
              if (!response.ok) throw new Error("연결을 해제하지 못했어요.");
              initialized.current = false;
              setOutbox([]);
              changeProject("");
              writeStored("t2e.remote.lastConversation", null);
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
        {page === "deployments" ? (
          <section className="remote-deployments">
            {identity.organizations?.length ? (
              <>
                <Select
                  label="배포 조직"
                  value={deploymentOrg}
                  onValueChange={setDeploymentOrg}
                  options={identity.organizations.map((o) => ({ value: o, label: o }))}
                />
                {deploymentOrg && (
                  <DeploymentDashboard
                    key={deploymentOrg}
                    org={deploymentOrg}
                    context={{ project, session }}
                    canExecute={identity.execute}
                  />
                )}
              </>
            ) : (
              <p>
                배포 상황판은 조직 단위로 연결한 기기에서 사용할 수 있어요. Mac의 원격 연결 설정에서
                조직을 선택해 다시 연결해 주세요.
              </p>
            )}
          </section>
        ) : page === "bots" ? (
          <section className="remote-bots-page">
            {pendingBotChat && <output className="bot-board-empty">봇 대화를 여는 중…</output>}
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
              onProject={(seed) => {
                const s = data.sessions.find((x) => x.id === seed.sessionId);
                if (s) {
                  setPage("work");
                  choose(s);
                }
              }}
              onChatSession={(sid) => {
                if (botChatId.current !== sid) {
                  botChatId.current = sid;
                  void refresh();
                }
              }}
            />
          </section>
        ) : page === "artifacts" ? (
          <RemoteArtifacts projectId={projectId} canEdit={identity.execute} />
        ) : page === "inbox" ? (
          <NotificationInbox org={org} remote readOnly={!identity.execute} />
        ) : page === "memory" ? (
          <section className="remote-memories">
            <h2>프로젝트 메모리</h2>
            {memories.map((m) => (
              <article className="tool-card" key={m.id}>
                <h3>{m.title}</h3>
                <ReactMarkdown>{m.content}</ReactMarkdown>
              </article>
            ))}
            {!memories.length && <p>저장된 프로젝트 메모리가 없어요.</p>}
          </section>
        ) : (
          <>
            {session && manage && (
              <section className="remote-session-tools" aria-label="결과 전달">
                <Button variant="ghost" size="xs" type="button" onClick={() => setManage(false)}>
                  닫기
                </Button>
                <Select
                  label="전달할 세션"
                  value={target}
                  onValueChange={setTarget}
                  options={[
                    { value: "", label: "결과를 전달할 대화" },
                    ...data.sessions
                      .filter(
                        (s) =>
                          s.id !== session.id &&
                          !s.archived &&
                          data.projects.find((p) => p.id === s.projectId)?.org === org,
                      )
                      .map((s) => ({ value: s.id, label: s.title })),
                  ]}
                />
                <Input
                  aria-label="전달 요청"
                  value={handoff}
                  onChange={(e) => setHandoff(e.target.value)}
                  placeholder="이 결과를 검토하고 이어서 진행해 줘"
                />
                <Button
                  disabled={busy || !identity.execute || !target || !handoff.trim()}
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
                  결과 전달
                </Button>
              </section>
            )}
            <RemoteTranscript
              today={!!project?.assistant && !botChat}
              beforeReply={
                <div className="transcript-meta work-activities">
                  {withKeys(
                    session?.activities.slice(-4) ?? [],
                    (a) => `${a.text}:${a.detail}`,
                  ).map(({ key, item: a }) => (
                    <details key={key}>
                      <summary>{a.text}</summary>
                      <pre>{a.detail}</pre>
                    </details>
                  ))}
                </div>
              }
              canExecute={identity.execute}
              key={`${projectId}:${sessionId}`}
              outgoingId={outgoing?.clientMessageId}
              session={session}
              projectId={projectId}
              name={
                botChat
                  ? (session?.title ?? "")
                  : project?.assistant
                    ? "티투이"
                    : providerName(currentProvider, true)
              }
            >
              {outgoing && !acknowledged && (
                <RemoteOutgoingMessage
                  item={outgoing}
                  canRetry={identity.execute && !busy}
                  canEdit={!busy && !prompt && !attachment.files.length && !attachment.loading}
                  onRetry={() => void transmit(outgoing)}
                  onEdit={() => editOutgoing(outgoing)}
                />
              )}
              {botChat && !session?.messages.length && !outgoing && (
                <p className="bot-board-empty">
                  아직 나눈 대화가 없어요. 아래에 할 말을 적어 보세요.
                </p>
              )}
              {!session && !outgoing && (
                <div className="remote-empty">
                  <img src="/brand/paro-icon-128.png" alt="파로" width={64} height={64} />
                  <h2>{project ? "새 대화를 시작해요" : "공유된 프로젝트가 없어요"}</h2>
                  <p>
                    {project
                      ? "오른쪽 위 메뉴에서 Mac에서 쓰던 대화를 열 수 있어요."
                      : "Mac의 원격 연결 설정에서 이 기기에 공유한 조직을 확인해 주세요."}
                  </p>
                </div>
              )}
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
                <p role="alert">{errorMessage(session.error, "작업을 마치지 못했어요.")}</p>
              )}
              {session?.approvals.map((a) => (
                <article className="tool-card" key={a.id}>
                  <h3>{a.title}</h3>
                  <pre>{a.details}</pre>
                  {a.questions?.map((q) => {
                    const key = q.id || q.question;
                    return (
                      <label key={key}>
                        {q.question}
                        <Input
                          value={approvalAnswers[a.id]?.[key] || ""}
                          onChange={(e) =>
                            setApprovalAnswers((v) => ({
                              ...v,
                              [a.id]: { ...v[a.id], [key]: e.target.value },
                            }))
                          }
                        />
                        {q.options?.map((o) => (
                          <Button
                            variant="outline"
                            size="sm"
                            key={o.label}
                            onClick={() =>
                              setApprovalAnswers((v) => ({
                                ...v,
                                [a.id]: { ...v[a.id], [key]: o.label },
                              }))
                            }
                          >
                            {o.label}
                          </Button>
                        ))}
                      </label>
                    );
                  })}
                  <Button
                    disabled={
                      busy ||
                      !identity.execute ||
                      a.questions?.some((q) => !approvalAnswers[a.id]?.[q.id || q.question]?.trim())
                    }
                    onClick={() =>
                      session &&
                      void act(() =>
                        call("answer_work", {
                          sessionId: session.id,
                          approvalId: a.id,
                          allow: true,
                          answers: approvalAnswers[a.id] || {},
                        }),
                      )
                    }
                  >
                    승인·답변
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy || !identity.execute}
                    onClick={() =>
                      session &&
                      void act(() =>
                        call("answer_work", {
                          sessionId: session.id,
                          approvalId: a.id,
                          allow: false,
                          answers: {},
                        }),
                      )
                    }
                  >
                    거절
                  </Button>
                </article>
              ))}
            </RemoteTranscript>
            <Dialog open={resumeOpen} onOpenChange={setResumeOpen}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>대화 이어하기</DialogTitle>
                </DialogHeader>
                <ResumeSessionPicker
                  sessions={data.sessions}
                  projects={data.projects}
                  onOpen={async (s) => {
                    await refresh();
                    choose(s);
                    setResumeOpen(false);
                  }}
                />
              </DialogContent>
            </Dialog>
            <div className="remote-compose-dock">
              <CompactionNotice session={session} />
              <form
                ref={editForm}
                className={`today-composer ${attachment.dragging ? "attachment-dragging" : ""}`}
                {...(queueEdit.editing || (outgoing && !sessionId) ? {} : attachment.events)}
                onSubmit={(e) => {
                  e.preventDefault();
                  submit();
                }}
              >
                {!queueEdit.editing &&
                  identity.execute &&
                  session &&
                  text.startsWith("/") &&
                  !text.includes(" ") &&
                  commands.some(([id]) => id.startsWith(text)) && (
                    <div className="slash-menu" aria-label="대화 명령">
                      {commands
                        .filter(([id]) => id.startsWith(text))
                        .map(([id, label]) => (
                          <Item
                            size="sm"
                            type="button"
                            key={id}
                            onClick={() => {
                              if (id === "/resume") {
                                setResumeOpen(true);
                                setPrompt("");
                              } else if (id === "/rename") editTitle();
                              else {
                                setPrompt(id);
                                input.current?.focus();
                              }
                            }}
                          >
                            <span>
                              <strong>{id}</strong>
                              <small>{label}</small>
                            </span>
                          </Item>
                        ))}
                    </div>
                  )}
                {!queueEdit.editing &&
                  identity.execute &&
                  /^[/\$]/.test(text) &&
                  !commands.some(([id]) => id.startsWith(text) || command === id) &&
                  !skillInvocation?.args && (
                    <div className="slash-menu" aria-label="스킬 선택">
                      {skillMatches.map((c) => (
                        <Item
                          size="sm"
                          type="button"
                          key={c.insert}
                          onClick={() => {
                            setPrompt(c.insert);
                            input.current?.focus();
                          }}
                        >
                          <span>
                            <strong>{c.insert.trim()}</strong>
                            <small>스킬</small>
                          </span>
                          <span>
                            {c.description.slice(0, 180)}
                            {c.description.length > 180 ? "…" : ""}
                          </span>
                        </Item>
                      ))}
                      {skillCatalog.loading && <output>설치된 스킬 확인 중…</output>}
                      {skillCatalog.error && (
                        <p role="alert">
                          {skillCatalog.error}{" "}
                          <Button
                            variant="outline"
                            size="xs"
                            type="button"
                            onClick={skillCatalog.retry}
                          >
                            다시 불러오기
                          </Button>
                        </p>
                      )}
                      {!skillMatches.length &&
                        !skillCatalog.loading &&
                        !skillCatalog.error &&
                        !commands.some(([id]) => id.startsWith(text)) && (
                          <p>일치하는 스킬이 없어요.</p>
                        )}
                    </div>
                  )}
                {queueEdit.editing ? (
                  queueEdit.header
                ) : (
                  <>
                    {attachment.picker}
                    {attachment.preview}
                  </>
                )}
                <Textarea
                  bare
                  ref={input}
                  aria-label="원격 작업 요청"
                  placeholder={
                    identity.execute
                      ? project?.assistant
                        ? "T2E에게 할 일을 알려주세요"
                        : "이어서 요청하세요"
                      : "조회 전용으로 연결되어 있어요"
                  }
                  value={queueEdit.value ?? prompt}
                  disabled={!identity.execute || queueEdit.busy || voiceActive}
                  maxLength={queueEdit.editing ? 50000 : undefined}
                  onChange={(e) =>
                    queueEdit.editing ? queueEdit.change(e.target.value) : setPrompt(e.target.value)
                  }
                  enterKeyHint="enter"
                  onKeyDown={(e) => {
                    if (queueEdit.editing && e.key === "Escape") {
                      e.preventDefault();
                      queueEdit.cancel();
                      return;
                    }
                    if (
                      e.key === "Enter" &&
                      (e.metaKey || e.ctrlKey) &&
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
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      type="button"
                      className="composer-tools-trigger"
                      aria-label="파일 첨부"
                      disabled={!identity.execute || (!!outgoing && !sessionId)}
                      onClick={attachment.pick}
                    >
                      <Plus size={18} />
                    </Button>
                    <PermissionControl
                      value={permission}
                      onChange={setPermission}
                      disabled={!identity.execute || active || busy}
                    />
                    <Select
                      label="실행기"
                      iconOnly
                      disabled={
                        !identity.execute ||
                        active ||
                        busy ||
                        !!outgoing ||
                        !!session?.followUps?.length
                      }
                      value={currentProvider}
                      onValueChange={(v) => setProvider(v as typeof provider)}
                      options={PROVIDERS.map((v) => ({
                        value: v,
                        label: providerName(v, true),
                        icon: <AgentMark provider={v} />,
                      }))}
                    />
                    <fieldset
                      data-block="div"
                      className="composer-model-group"
                      aria-label="컨텍스트와 모델"
                    >
                      <ContextIndicator
                        session={session?.provider === currentProvider ? session : undefined}
                      />
                      {botChat ? (
                        <ModelSettings
                          compact
                          provider={currentProvider}
                          {...botPick}
                          autoLabel={leadLabel}
                          remember={false}
                          onChange={setBotPick}
                        />
                      ) : (
                        <ModelSettings
                          compact
                          provider={currentProvider}
                          {...settings[currentProvider]}
                          onChange={(s) => setSettings((v) => ({ ...v, [currentProvider]: s }))}
                        />
                      )}
                    </fieldset>
                    <VoiceInput
                      scope={`remote:${projectId}:${sessionId}`}
                      value={prompt}
                      onChange={setPrompt}
                      onActiveChange={setVoiceActive}
                      disabled={!identity.execute || busy || !!outgoing || !!session?.archived}
                    />
                    {session && active && !isCommand && (text || attachment.files.length) ? (
                      <FollowupControls
                        disabled={
                          voiceActive ||
                          busy ||
                          !!outgoing ||
                          !identity.execute ||
                          attachment.loading
                        }
                      />
                    ) : session && active && !isCommand ? (
                      <Button
                        type="button"
                        disabled={busy || !identity.execute}
                        onClick={() => void act(() => call("stop_work", { sessionId: session.id }))}
                        aria-label="작업 중단"
                      >
                        <Square size={12} />
                      </Button>
                    ) : (
                      <Button
                        aria-label="전송"
                        disabled={
                          voiceActive ||
                          busy ||
                          (!!outgoing && !isCommand) ||
                          !identity.execute ||
                          !projectId ||
                          attachment.loading ||
                          (!prompt.trim() && !attachment.files.length) ||
                          session?.archived
                        }
                      >
                        <ArrowUp size={17} />
                      </Button>
                    )}
                  </div>
                )}
              </form>
            </div>
          </>
        )}
      </main>
    </FollowupComposerContext.Provider>
  );
}
