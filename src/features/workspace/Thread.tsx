import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { readProfileSection } from "../../bridge/profile";
import { Icon } from "../../components/shell/SidebarIcon";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { LastRun } from "./LastRun";

import { type ArtifactReply, ArtifactReplyCard, handleArtifactChat } from "../artifacts/chat";
import { botAction } from "../bots/controls";
import { MessageBody } from "../chat-blocks/MessageBody";
import { trackReply, waitingReply } from "../desktop-addons/pet-events";
import { runInboxChat } from "../inbox/chat";
import { ChatLocation } from "../jobs/ChatLocation";
import { useJobUpdates } from "../jobs/useJobUpdates";
import { defaultTask, submitChatTask } from "../jobs/worker-client";
import { dateKey } from "../journal/period";
import { type GuideState, type Language, type RunnerId, runnerChoices } from "../onboarding/model";
import { KeyEditor } from "../organizations/Panel";
import { ProjectGit } from "../organizations/ProjectGit";
import { ProjectProcesses, proposedCommand } from "../organizations/ProjectProcesses";
import { effortChoices } from "../organizations/preferences";
import { handlePreferenceChat, usePreferences } from "../organizations/preferences-store";
import { handleSettingsChat } from "../organizations/settings-chat";
import { handleOrganizationChat } from "../organizations/store";
import { PanelOrganization } from "../organizations/store";
import { RoutinesPanel, isRoutineCommand } from "../routines/Panel";
import StoragePanel from "../storage/StoragePanel";
import { type MessageFile, WorkspaceMedia } from "../storage/WorkspaceMedia";
import { parseMaintenanceRequest } from "../storage/chat";
import { ProposalCard, selectedSuggestion } from "../today/ProposalCard";
import { SpeechButton } from "../voice/SpeechButton";
import { WorkbenchContent } from "../workbench/Content";
import { Workbench } from "../workbench/Workbench";
import { isPanel } from "../workbench/panels";
import { Assignments } from "./Assignments";
import { BotFlows } from "./BotFlows";
import { ConversationRelay } from "./ConversationRelay";
import { Decisions } from "./Decisions";
import { Followups } from "./Followups";
import { ContextSummary, type ConversationContext, LiveReply } from "./LiveReply";
import { listMemories } from "./Memories";
import { MutualReview } from "./MutualReview";
import { ResumeConversation } from "./ResumeConversation";
import { CommandList } from "./SlashTools";
import { VirtualMessages } from "./VirtualMessages";
import { type Message, type Project, mutate, query } from "./api";
import { createDraftWriter } from "./draft";
import { type MessageCursor, type MessagePage, reconcileMessages } from "./message-feed";
import { type SlashName, recognizedSlash } from "./slash";

interface Props {
  takeFirstMessage: () => string | null;
  today: boolean;
  bot?: import("./api").Bot;
  hasBots: boolean;
  projects: Project[];
  onOpen: (space: string, id: string) => void;
  focusMessage: number | null;
  id: string;
  archived: boolean;
  language: Language;
  organization: string | null;
  project?: string;
  onRename: () => void;
}
const isKeyEntry = (text: string) => /^\s*(?:\/key(?:\s|$)|키\s*추가(?:\s|$))/iu.test(text);

export function Thread({
  takeFirstMessage,
  today,
  bot,
  hasBots,
  id,
  archived,
  language,
  organization,
  project,
  onRename,
  focusMessage,
  projects,
  onOpen,
}: Props) {
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const [text, setText] = useState("");
  const [workerTask, setWorkerTask] = useState(defaultTask);
  const [messages, setMessages] = useState<Message[]>([]);
  const feed = useRef<{
    cursor: MessageCursor | null;
    oldest: number | null;
    generation: number;
    inFlight: Promise<void> | null;
    pending: boolean;
  }>({ cursor: null, oldest: null, generation: 0, inFlight: null, pending: false });
  const [suggestionMessage, setSuggestionMessage] = useState<number | null>(null);
  const [context, setContext] = useState<ConversationContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [readingEarlier, setReadingEarlier] = useState(false);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<MessageFile[]>([]);
  const [filesVersion, refreshFiles] = useState(0);
  const [savingFiles, setSavingFiles] = useState(false);
  const [error, setError] = useState("");
  const [runner, setRunner] = useState<RunnerId>("claude");
  const [permission, setPermission] = useState<"allow" | "risky" | "ask">("risky");
  const [savingPermission, setSavingPermission] = useState(false);
  const [maintenanceRequest, setMaintenanceRequest] =
    useState<ReturnType<typeof parseMaintenanceRequest>>(null);
  const preferences = usePreferences();
  const [customModel, setModel] = useState<string | null>(null);
  const model = customModel ?? preferences.value?.models[runner] ?? "";
  const [saved, setSaved] = useState<number | null>(null);
  const [customEffort, setEffort] = useState<string | null>(null);
  const effort = customEffort ?? preferences.value?.efforts[runner] ?? "";
  const [recording, setRecording] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [relayOpen, setRelayOpen] = useState(false);
  const [decisionRevision, wakeDecisions] = useState(0);
  const [queue, setQueue] = useState(false);
  const [tasks, setTasks] = useState(false);
  const [flowsOpen, setFlowsOpen] = useState(false);
  const [inlineCommand, setInlineCommand] = useState<"help" | null>(null);
  const composer = useRef<HTMLFormElement>(null);
  const [editKey, setEditKey] = useState(false);
  const [processPanel, setProcessPanel] = useState(false);
  const [proposal, setProposal] = useState<string | null>(null);
  const [reply, updateReply] = useState<ArtifactReply | null>(() => waitingReply(id));
  const setReply = (next: ArtifactReply | null) => {
    trackReply(id, next);
    updateReply(next);
  };
  const [feedback, setFeedback] = useState<{ id: number; text: string; rating: string } | null>(
    null,
  );
  const locked = useRef(false);
  const [writer] = useState(() =>
    createDraftWriter(
      async (id, text) => {
        await mutate({ kind: "draft", id, text });
      },
      (e) => setError(String(e)),
    ),
  );
  function change(value: string) {
    setText(value);
    writer.change(id, isKeyEntry(value) ? "" : value);
  }
  useEffect(() => {
    let live = true;
    const generation = ++feed.current.generation;
    feed.current.cursor = null;
    void Promise.all([
      query<{ draft: string; permission: "allow" | "risky" | "ask" }>({ kind: "thread", id }),
      query<MessagePage>({
        kind: "messageFeed",
        id,
        before: focusMessage === null ? null : focusMessage + 1,
      }),
      readProfileSection<GuideState>("onboarding"),
    ])
      .then(([thread, page, guide]) => {
        if (live) {
          setPermission(thread.permission);
          setText(thread.draft);
          feed.current.cursor = page.cursor;
          feed.current.oldest = page.messages[0]?.id ?? null;
          setMessages(page.messages);
          setContext(page.context ?? null);
          setSuggestionMessage(page.suggestion ?? null);
          setMore(page.more);
          if (bot?.runner ?? guide?.runner) setRunner(bot?.runner ?? guide?.runner ?? "claude");
          setLoading(false);
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    const flush = () => {
      void writer.flush(id).catch((e) => setError(String(e)));
    };
    window.addEventListener("pagehide", flush);
    return () => {
      live = false;
      if (generation === feed.current.generation) ++feed.current.generation;
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [id, writer, focusMessage, bot?.runner]);
  function refresh(): Promise<void> {
    const state = feed.current;
    if (!state.cursor) return Promise.resolve();
    state.pending = true;
    if (state.inFlight) return state.inFlight;
    const generation = state.generation;
    const run = async () => {
      while (state.pending && generation === state.generation) {
        state.pending = false;
        const page = await query<MessagePage>({
          kind: "messageFeed",
          id,
          cursor: state.cursor,
          oldest: state.oldest,
        });
        if (generation !== state.generation) return;
        state.cursor = page.cursor;
        setContext(page.context ?? null);
        setSuggestionMessage(page.suggestion ?? null);
        for (const row of page.messages) state.oldest = Math.min(state.oldest ?? row.id, row.id);
        if (page.messages.length)
          setMessages((previous) => reconcileMessages(previous, page.messages));
        if (page.more) state.pending = true;
      }
    };
    state.inFlight = run().finally(() => {
      state.inFlight = null;
    });
    return state.inFlight;
  }
  useJobUpdates(() => {
    void refresh().catch((e) => setError(String(e)));
  });
  async function local(prompt: string, answer: string) {
    await mutate({ kind: "localExchange", id, text: prompt, answer });
  }
  useJobUpdates(() => {
    void refresh().catch((e) => setError(String(e)));
  }, "external-log-changed");
  function openSlash(name: SlashName) {
    if (isPanel(name) && !["compact", "review", "resume", "rename", "memory"].includes(name)) {
      window.dispatchEvent(new CustomEvent("t2e:workbench", { detail: { scope: id, id: name } }));
      return true;
    }
    const routes: Partial<Record<SlashName, string>> = {
      routines: "jobs",
      connectors: "artifacts",
      inbox: "inbox",
    };
    if (routes[name]) {
      window.location.assign(`#${routes[name]}`);
      return true;
    }
    if (name === "model" || name === "effort") {
      const el = composer.current?.querySelector<HTMLElement>(`[data-shortcut="${name}"]`);
      el?.focus();
      return true;
    }
    if (name === "new" || name === "projects") {
      window.dispatchEvent(new CustomEvent("t2e:workspace-command", { detail: name }));
      return true;
    }
    if (name === "memory" && !project) {
      setError(t("Open a project conversation.", "프로젝트 대화를 열어 주세요."));
      return true;
    }
    return false;
  }
  async function send(command?: string, first?: string) {
    const input =
      (command ?? first ?? text).trim() ||
      (files.length ? t("Review the attached files.", "첨부 파일을 확인해 줘.") : "");
    if (locked.current || loading || savingFiles || savingPermission || archived || !input) return;
    if (input.toLowerCase() === "/attach") {
      composer.current?.querySelector<HTMLInputElement>('[data-shortcut="attach"]')?.click();
      change("");
      return;
    }
    locked.current = true;
    setBusy(true);
    setError("");
    setEditKey(false);
    setReply(null);
    return await attempt(
      async () => {
        await writer.flush(id);
        const setting =
          command === undefined ? await handleSettingsChat(input, organization) : null;
        if (setting !== null) {
          await local(input, setting);
          change("");
          await refresh();
          return;
        }
        if (command === undefined && workerTask.operation !== "chat" && organization) {
          const task = workerTask;
          const token = await submitChatTask(organization, id, task, input);
          await local(
            input,
            t(`Accepted on ${task.name} · ${token.id}`, `${task.name}에서 접수 · ${token.id}`),
          );
          token.accepted();
          setWorkerTask({ ...task, location: "mac", name: "This Mac" });
          change("");
          await refresh();
          return;
        }
        const selected = recognizedSlash(input);
        if (input === "/" || selected) {
          if (input === "/" || selected?.name === "help") {
            setInlineCommand("help");
            change("");
            return;
          }
          setInlineCommand(null);
          if (selected?.name === "rename") {
            change("/rename ");
            composer.current?.querySelector("textarea")?.focus();
            return;
          }
          if (
            selected &&
            (selected.name !== "routines" || command !== undefined) &&
            openSlash(selected.name)
          ) {
            change("");
            return;
          }
        }
        const kind = /^(?:\/brief(?:ing)?|오늘 브리핑|브리핑)$/iu.test(input)
          ? "briefing"
          : /(?:^|\s)@(?:\{|[\p{L}\p{N}_])/u.test(input)
            ? "meeting"
            : null;
        if (today && kind) {
          if (!organization)
            throw Error(
              t(
                "Choose the organization for this Today conversation.",
                "오늘 대화의 조직을 선택하세요.",
              ),
            );
          await invoke("today_dialogue", {
            request: {
              thread: id,
              organization,
              request: crypto.randomUUID(),
              language,
              kind,
              text: input,
            },
            options: { runner, model, effort: effort || null },
          });
          change("");
          await refresh();
          return;
        }
        if (isKeyEntry(input)) {
          change("");
          setEditKey(true);
          return;
        }
        if (project && input === "/review") {
          setReviewOpen(true);
          change("");
          return;
        }
        if (input === "/resume") {
          setResumeOpen(true);
          change("");
          return;
        }
        if (/^\/rename(?:\s|$)/u.test(input)) {
          const title = input.slice(7).trim();
          await mutate({ kind: "rename", id, title });
          change("");
          onRename();
          return;
        }
        if (bot && /^(?:\/flows?|\/plan|플로우|계획 카드)$/iu.test(input)) {
          setFlowsOpen(true);
          change("");
          await local(input, "Opened this bot’s plans and flows.");
          await refresh();
          return;
        }
        if (/^(?:\/delegate|프로젝트로 보내기|일 맡기기)$/u.test(input)) {
          change("");
          setTasks(true);
          return;
        }
        if (
          project &&
          /^(?:\/terminal|\/dev|open terminal|start dev server|터미널 열어(?:줘)?|개발 서버 (?:켜줘|시작))$/iu.test(
            input,
          )
        ) {
          setProcessPanel(true);
          setProposal(null);
          await local(
            input,
            t(
              "Review the project process in this conversation.",
              "이 대화에서 프로젝트 프로세스를 확인해 주세요.",
            ),
          );
          change("");
          await refresh();
          return;
        }
        if (
          /^(?:저 대화에 (?:물어봐|알려줘)|다른 대화에 (?:묻기|알리기)|\/(?:ask-conversation|notify-conversation|forward))$/iu.test(
            input,
          )
        ) {
          change("");
          setRelayOpen(true);
          return;
        }
        if (isRoutineCommand(input)) {
          await local(
            input,
            t(
              "Scheduled routine controls are available in this conversation.",
              "이 대화에서 예약 루틴을 확인하고 설정할 수 있어요.",
            ),
          );
          change("");
          await refresh();
          return;
        }
        const selector = selectedSuggestion(input);
        if (today && selector) {
          if (!organization)
            throw new Error(
              t("Choose an organization for this suggestion.", "제안을 확인할 조직을 선택하세요."),
            );
          await invoke("today_control", {
            organization,
            action: { kind: "selectSuggestion", thread: id, selector },
          });
          change("");
          await refresh();
          return;
        }
        const maintenance = parseMaintenanceRequest(input);
        if (maintenance) {
          change("");
          setMaintenanceRequest(maintenance);
          return;
        }
        if (project && /^(?:\/memory|프로젝트 기억)(?:\s|$)/u.test(input)) {
          const entry = input.replace(/^(?:\/memory|프로젝트 기억)\s*/u, "");
          let answer: string;
          if (entry) {
            await mutate({
              kind: "saveMemory",
              space: project,
              id: null,
              category: "note",
              text: entry,
            });
            answer = t("Saved to project memory.", "프로젝트 기억에 저장했어요.");
          } else {
            const memories = await listMemories(project);
            answer =
              memories.map((m) => `${m.category} · ${m.text}`).join("\n") ||
              t("No saved memories.", "저장한 기억이 없어요.");
          }
          await local(input, answer);
          change("");
          await refresh();
          return;
        }
        if (
          bot &&
          /^(?:don.t ask again|다시 묻지 마)\s+(?:publish|merge|send|delete-outside)$/iu.test(input)
        ) {
          const category = input.split(/\s+/u).at(-1)?.toLowerCase();
          await botAction(bot.org, { kind: "setAsk", bot: bot.id, category, allowed: true });
          await local(
            input,
            t(
              `Saved this bot’s approval choice for ${category}.`,
              `이 봇의 ${category} 승인 설정을 저장했어요.`,
            ),
          );
          onRename();
          change("");
          await refresh();
          return;
        }
        const artifact = await handleArtifactChat(
          input,
          organization ? { organization, project } : null,
          {
            runWorkflow: async (text) => {
              await invoke("workspace_run", {
                request: { id, text, request: crypto.randomUUID() },
                options: { runner, model, effort: effort || null },
              });
              await refresh();
            },
            mode: permission,
            threadId: id,
            botAsk: bot?.ask,
          },
        );
        if (artifact) {
          await local(input, artifact.text);
          if (artifact.bundle || artifact.run || artifact.keys || artifact.choices)
            setReply(artifact);
        } else {
          const organizationReply =
            (await runInboxChat(input, organization, language === "ko")) ??
            (await handlePreferenceChat(input)) ??
            (await handleOrganizationChat(input));
          if (organizationReply) await local(input, organizationReply);
          else {
            if (today && organization && hasBots && !files.length && !input.startsWith("/")) {
              const addressed =
                input.match(/^ask (.+?) to (.+)$/isu) ??
                input.match(/^(.+?)(?:에게|한테) (.+?)(?: 맡겨줘| 맡겨)$/su);
              const task = addressed?.[2] ?? input;
              const routed = await botAction<{
                bot: string;
                thread: string;
                runner: RunnerId | null;
                duplicate: boolean;
              } | null>(organization, {
                kind: "handoff",
                source: id,
                bot: addressed?.[1] ?? null,
                text: task,
                request: crypto.randomUUID(),
              });
              if (routed) {
                change("");
                await writer.flush(id);
                await attempt(
                  async () => {
                    if (!routed.duplicate)
                      await invoke("workspace_run", {
                        request: { id: routed.thread, text: task, request: crypto.randomUUID() },
                        options: {
                          runner: routed.runner ?? runner,
                          model: routed.runner && routed.runner !== runner ? "" : model,
                          effort: null,
                        },
                      });
                  },
                  undefined,
                  async () => {
                    onOpen(routed.bot, routed.thread);
                  },
                );
                return;
              }
            }
            await invoke("workspace_run", {
              request: { id, text: input, request: crypto.randomUUID() },
              options: {
                runner,
                model,
                effort: effort || null,
                ...(files.length ? { attachments: files } : {}),
              },
            });
          }
        }
        change("");
        await refresh();
      },
      async (e) => {
        setError(String(e));
        try {
          const thread = await query<{ draft: string }>({ kind: "thread", id });
          setText(thread.draft);
          await refresh();
        } catch (loadError) {
          setError(`${String(e)} · ${String(loadError)}`);
        }
      },
      async () => {
        if (files.length) refreshFiles((v) => v + 1);
        wakeDecisions((v) => v + 1);
        locked.current = false;
        setBusy(false);
      },
    );
  }
  const start = useEffectEvent(() => {
    const first = takeFirstMessage();
    if (first !== null) {
      change(first);
      void send(undefined, first);
    }
  });
  useEffect(() => {
    if (!loading) start();
  }, [loading]);
  async function earlier() {
    if (!messages[0] || readingEarlier) return;
    setReadingEarlier(true);
    await attempt(
      async () => {
        const rows = await query<Message[]>({ kind: "messages", id, before: messages[0].id });
        if (rows.length)
          feed.current.oldest = Math.min(feed.current.oldest ?? rows[0].id, rows[0].id);
        setMessages((prev) => reconcileMessages(prev, rows));
        setMore(rows.length === 50);
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setReadingEarlier(false);
      },
    );
  }
  return (
    <Workbench
      key={id}
      thread={id}
      ko={language === "ko"}
      render={(panel) => (
        <PanelOrganization.Provider value={organization}>
          <WorkbenchContent
            panel={panel}
            thread={id}
            language={language}
            org={organization}
            project={project}
            bot={bot}
            projects={projects}
            runner={runner}
            model={model}
            effort={effort}
            archived={archived}
            send={async (command) => {
              const draft = text;
              await send(command);
              change(draft);
            }}
            attach={(output) => change([text, output].filter(Boolean).join("\n"))}
            onChange={refresh}
            onOpen={onOpen}
          />
        </PanelOrganization.Provider>
      )}
    >
      <div className="thread">
        {project && (
          <>
            <ProjectGit thread={id} language={language} />
            <Button
              variant="outline"
              aria-expanded={processPanel}
              onClick={() => setProcessPanel((v) => !v)}
            >
              {t("Terminal and servers", "터미널과 개발 서버")}
            </Button>
            {processPanel && (
              <ProjectProcesses
                key={id}
                thread={id}
                language={language}
                proposal={proposal}
                reset={() => setProposal(null)}
                attach={(output) => change([text, output].filter(Boolean).join("\n"))}
              />
            )}
          </>
        )}
        {more && (
          <Button variant="ghost" disabled={readingEarlier} onClick={() => void earlier()}>
            {t("Earlier messages", "이전 메시지")}
          </Button>
        )}
        <VirtualMessages label={t("Messages", "메시지")} messages={messages} focus={focusMessage}>
          {(m) => (
            <article
              key={m.id}
              aria-current={focusMessage === m.id ? "location" : undefined}
              ref={(element) => {
                if (focusMessage === m.id) element?.scrollIntoView?.({ block: "center" });
              }}
            >
              <h4>
                {m.role === "assistant"
                  ? t("Assistant", "AI")
                  : m.role === "system"
                    ? t("System", "시스템")
                    : m.role === "error"
                      ? t("Run error", "실행 오류")
                      : t("You", "나")}
              </h4>
              {m.role === "assistant" ? (
                <MessageBody
                  thread={id}
                  bot={bot?.id}
                  message={m.id}
                  options={{ runner, model, effort: effort || null }}
                  language={language}
                  text={m.text}
                  organization={organization}
                  project={project}
                  onDraft={archived ? undefined : change}
                />
              ) : (
                <p>{m.text}</p>
              )}
              {project && m.role === "assistant" && proposedCommand(m.text) && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setProposal(proposedCommand(m.text));
                    setProcessPanel(true);
                  }}
                >
                  {t("Review terminal command", "터미널 명령 검토")}
                </Button>
              )}
              {m.id === suggestionMessage && today && organization && (
                <ProposalCard
                  key={m.id}
                  language={language}
                  organization={organization}
                  thread={id}
                  runner={runner}
                />
              )}
              {m.role === "user" && isRoutineCommand(m.text) && (
                <RoutinesPanel
                  inline
                  language={language}
                  organization={organization}
                  project={project}
                />
              )}
              {m.role !== "error" && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (!organization) {
                      setError(
                        t(
                          "Choose an organization to save this message.",
                          "메시지를 저장할 조직을 선택하세요.",
                        ),
                      );
                      return;
                    }
                    void mutate({
                      kind: "saveEntry",
                      entry: {
                        kind: "memo",
                        id: null,
                        day: dateKey(),
                        org: organization,
                        project: project ?? null,
                        title: [...m.text].slice(0, 80).join("") || t("Memo", "메모"),
                        body: m.text,
                        tag: "",
                        source: m.id,
                      },
                    })
                      .then(() => setSaved(m.id))
                      .catch((e) => setError(String(e)));
                  }}
                >
                  {saved === m.id
                    ? t("Saved to journal", "일지에 저장됨")
                    : t("Save to journal", "일지에 저장")}
                </Button>
              )}
              {m.role === "assistant" && (
                <div className="workspace-toolbar">
                  <Button
                    variant="ghost"
                    onClick={() =>
                      void navigator.clipboard.writeText(m.text).catch((e) => setError(String(e)))
                    }
                  >
                    {t("Copy", "복사")}
                  </Button>
                  {!archived &&
                    ["up", "down"].map((r) => (
                      <Button
                        key={r}
                        variant="ghost"
                        aria-pressed={m.rating === r}
                        onClick={() => setFeedback({ id: m.id, text: m.feedback, rating: r })}
                      >
                        {r === "up" ? t("Like", "좋아요") : t("Dislike", "싫어요")}
                      </Button>
                    ))}
                </div>
              )}
            </article>
          )}
        </VirtualMessages>
        {bot &&
          !archived &&
          (flowsOpen ? (
            <BotFlows
              thread={id}
              projects={projects.filter((p) => p.org === bot.org)}
              options={{ runner, model, effort: effort || null }}
              onOpen={onOpen}
              onChange={refresh}
            />
          ) : (
            <Button variant="ghost" onClick={() => setFlowsOpen(true)}>
              Plans and flows
            </Button>
          ))}
        {reviewOpen && project && <MutualReview id={id} ko={language === "ko"} onDone={refresh} />}
        {resumeOpen && (
          <ResumeConversation
            id={id}
            ko={language === "ko"}
            onOpen={(space, target) => {
              setResumeOpen(false);
              onOpen(space, target);
            }}
          />
        )}
        <LiveReply key={id} id={id} language={language} />
        <ContextSummary value={context} language={language} />
        <LastRun key={id} id={id} ko={language === "ko"} />
        {!archived && (
          <Decisions
            id={id}
            ko={language === "ko"}
            revision={decisionRevision}
            onChange={refresh}
          />
        )}
        {feedback && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void mutate({
                kind: "feedback",
                id: feedback.id,
                rating: feedback.rating,
                feedback: feedback.text,
              })
                .then(() => {
                  setFeedback(null);
                  return refresh();
                })
                .catch((err) => setError(String(err)));
            }}
          >
            <Label>
              {t("Feedback (optional)", "의견 (선택)")}
              <Input
                value={feedback.text}
                onChange={(e) => setFeedback({ ...feedback, text: e.target.value })}
              />
            </Label>
            <Button type="submit">{t("Save feedback", "평가 저장")}</Button>
            <Button variant="ghost" onClick={() => setFeedback(null)}>
              {t("Cancel", "취소")}
            </Button>
          </form>
        )}
        {!archived && (
          <Button variant="ghost" aria-expanded={tasks} onClick={() => setTasks((v) => !v)}>
            {t("Project tasks", "프로젝트 작업")}
          </Button>
        )}
        {!archived && (
          <Button variant="ghost" aria-expanded={queue} onClick={() => setQueue((v) => !v)}>
            {t("Queued messages", "대기 메시지")}
          </Button>
        )}
        {!archived && (
          <Button variant="ghost" aria-expanded={relayOpen} onClick={() => setRelayOpen((v) => !v)}>
            {t("Send to conversation", "다른 대화에 전달")}
          </Button>
        )}
        {relayOpen && (
          <ConversationRelay
            id={id}
            ko={language === "ko"}
            runner={runner}
            model={model}
            effort={effort}
            onResult={refresh}
          />
        )}
        {queue && (
          <Followups id={id} ko={language === "ko"} runner={runner} model={model} effort={effort} />
        )}
        {tasks && (
          <Assignments
            id={id}
            org={organization}
            projects={projects}
            ko={language === "ko"}
            runner={runner}
            model={model}
            effort={effort}
            onDone={refresh}
            onOpen={onOpen}
          />
        )}
        {maintenanceRequest && (
          <section>
            <StoragePanel request={maintenanceRequest} language={language} />
            <Button variant="ghost" onClick={() => setMaintenanceRequest(null)}>
              {t("Close", "닫기")}
            </Button>
          </section>
        )}
        {reply && <ArtifactReplyCard reply={reply} onResult={() => trackReply(id, null)} />}
        {(inlineCommand === "help" || /^\/[^\s]*$/u.test(text)) && (
          <CommandList
            text={inlineCommand === "help" ? "/" : text}
            ko={language === "ko"}
            select={(name) => void send(`/${name}`)}
          />
        )}
        {editKey && <KeyEditor onClose={() => setEditKey(false)} />}
        {error && <p role="alert">{error}</p>}
        {!archived && (
          <form
            className="work-compose"
            ref={composer}
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <Label>
              <span className="sr-only">{t("Message", "메시지")}</span>
              <Textarea
                placeholder={t("Tell t2e what to work on", "티투이에게 할 일을 알려주세요")}
                disabled={busy || loading || recording}
                value={text}
                onChange={(e) => change(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    e.nativeEvent.keyCode !== 229
                  ) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
            </Label>
            <div className="work-compose-toolbar compact-composebar">
              <details className="composer-tools">
                <summary
                  aria-label={t("Message options", "메시지 옵션")}
                  title={t("Message options", "메시지 옵션")}
                >
                  <Icon name="ListFilter" size={16} />
                </summary>
                <div className="composer-tools-content">
                  {" "}
                  {organization && (project || bot) && (
                    <ChatLocation
                      org={organization}
                      ko={language === "ko"}
                      task={workerTask}
                      change={setWorkerTask}
                    />
                  )}
                  <WorkspaceMedia
                    key={`${id}:${filesVersion}`}
                    threadId={id}
                    language={language}
                    onSelection={setFiles}
                    onSaving={setSavingFiles}
                    disabled={busy}
                  />
                  <div className="workspace-options">
                    <Label>
                      {t("🛡 Approval", "🛡 승인")}
                      <Select
                        disabled={busy || loading || savingPermission || recording}
                        value={permission}
                        onChange={(e) => {
                          const mode = e.target.value as typeof permission;
                          setSavingPermission(true);
                          void mutate({ kind: "permission", id, mode })
                            .then(() => setPermission(mode))
                            .catch((e) => setError(String(e)))
                            .finally(() => setSavingPermission(false));
                        }}
                      >
                        <option value="allow">{t("Allow all", "전체 허용")}</option>
                        <option value="risky">
                          {t("Ask for risky actions", "위험한 작업만 확인")}
                        </option>
                        <option value="ask">{t("Always ask", "항상 확인")}</option>
                      </Select>
                    </Label>
                    <Label>
                      {t("Runner", "실행기")}
                      <Select
                        value={runner}
                        onChange={(e) => {
                          setModel(null);
                          setEffort(null);
                          setRunner(e.target.value as RunnerId);
                        }}
                      >
                        {runnerChoices.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </Select>
                    </Label>
                    <Label>
                      {t("Model", "모델")}
                      <Input
                        data-shortcut="model"
                        placeholder={t("CLI default", "CLI 기본값")}
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                      />
                    </Label>
                    <Label>
                      {t("Effort", "추론 강도")}
                      <Select
                        data-shortcut="effort"
                        value={effort}
                        onChange={(e) => setEffort(e.target.value)}
                      >
                        {effortChoices.map((v) => (
                          <option key={v} value={v}>
                            {v || t("CLI default", "CLI 기본값")}
                          </option>
                        ))}
                      </Select>
                    </Label>
                  </div>
                </div>
              </details>{" "}
              <SpeechButton
                language={language}
                value={text}
                change={change}
                onActive={setRecording}
                disabled={busy || loading}
              />
              <Button
                type="submit"
                disabled={
                  busy ||
                  loading ||
                  savingFiles ||
                  recording ||
                  savingPermission ||
                  (!text.trim() && !files.length)
                }
              >
                <Icon name="ArrowUp" />
                <span className="sr-only">
                  {busy ? t("Working…", "실행 중…") : t("Send", "보내기")}
                </span>
              </Button>
            </div>
          </form>
        )}
      </div>
    </Workbench>
  );
}
