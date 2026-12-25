import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { refreshBots } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import type { BotCard } from "@/lib/ipc.generated";
import { ALL, PERSONAL, currentOrg, useOrganizations } from "@/lib/orgs";
import { isProvider, providerName } from "@/lib/providers";
import { call } from "@/lib/workspace";
import { Bot, Pause, Play, RefreshCw, Settings2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { Input, Textarea } from "../ui/input";
import { Select } from "../ui/select";
import { StatusBadge } from "../ui/status-badge";
import "./bot.css";
type BotRecord = BotCard & {
  tasks?: { id: string; title: string; status: string; lastReply?: string; archived: boolean }[];
};
const labels = (t: Text): Partial<Record<string, string>> => ({
  proposed: t("Suggested", "생성 제안"),
  active: t("Available", "사용 가능"),
  paused: t("Paused", "일시정지"),
  dismissed: t("Suggestion hidden", "제안 숨김"),
});
const taskStates = (t: Text): Partial<Record<string, string>> => ({
  completed: t("Answered", "답변 완료"),
  running: t("In progress", "진행 중"),
  waiting: t("Waiting for review", "확인 대기"),
  queued: t("Waiting", "대기 중"),
  failed: t("Failed", "실패"),
  stopped: t("Stopped", "중단"),
});
export function ChatBot({
  id,
  projectId,
  canExecute,
}: { id: string; projectId: string; canExecute: boolean }) {
  const t = useText();
  const [bot, setBot] = useState<BotRecord>();
  const [draft, setDraft] = useState<BotRecord>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [prompt, setPrompt] = useState("");
  const organizations = useOrganizations();
  const [owner, setOwner] = useState(PERSONAL);
  const choosesOwner = currentOrg === ALL && organizations.length > 1;
  const lock = useRef(false);
  const generation = useRef(0);
  const request = useRef<{ id: string; prompt: string } | undefined>(undefined);
  const load = useCallback(async () => {
    const n = ++generation.current;
    await attempt(
      async () => {
        const item = await call("bot_control", {
          projectId,
          operation: "get",
          input: { id },
        });
        if (n === generation.current) setBot(item);
      },
      (e) => {
        if (n === generation.current)
          setError(
            errorMessage(e, {
              en: "Couldn't load the bot card.",
              ko: "봇 카드를 불러오지 못했어요.",
            }),
          );
      },
    );
  }, [id, projectId]);
  const shown = `${projectId}\n${id}`;
  const [shownFor, setShownFor] = useState(shown);
  if (shownFor !== shown) {
    setShownFor(shown);
    setBot(undefined);
    setDraft(undefined);
    setError("");
  }
  useEffect(() => {
    const counter = generation;
    void load();
    return () => {
      counter.current++;
    };
  }, [load]);
  async function act(operation: "run" | "save" | "activate" | "dismiss" | "pause") {
    if (!bot || lock.current || !canExecute) return;
    lock.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        if (operation === "run") {
          if (!request.current || request.current.prompt !== prompt)
            request.current = { id: crypto.randomUUID(), prompt };
          await call("bot_control", {
            projectId,
            operation,
            input: { id, requestId: request.current.id, prompt },
          });
          setPrompt("");
          request.current = undefined;
          await load();
        } else {
          const next = await call("bot_control", {
            projectId,
            operation,
            input: {
              id,
              revision: bot.revision,
              patch: draft,
              ...(operation === "activate" && bot.status === "proposed" && choosesOwner
                ? { organization: owner }
                : {}),
            },
          });
          setBot(next);
          setDraft(undefined);
          if (next.scopeLabel) refreshBots();
        }
      },
      async (e) => {
        setError(
          errorMessage(e, t("Couldn't handle the bot suggestion.", "봇 제안을 처리하지 못했어요.")),
        );
        await load();
      },
      () => {
        lock.current = false;
        setBusy(false);
      },
    );
  }
  const liveTasks = (bot?.tasks || []).filter((task) => !task.archived);
  return (
    <section
      className="chat-block bot-card"
      aria-label={t("Agent bot", "에이전트 봇")}
      aria-busy={busy}
    >
      <header>
        <div className="icon-label">
          <Bot size={20} />
          <strong>{bot?.name || t("Loading bot", "봇 불러오는 중")}</strong>
        </div>
        <div className="icon-label">
          {bot && (
            <StatusBadge tone={bot.status === "active" ? "success" : "neutral"}>
              {labels(t)[bot.status]}
            </StatusBadge>
          )}
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("Refresh bot", "봇 새로고침")}
            disabled={busy}
            onClick={() => void load()}
          >
            <RefreshCw />
          </Button>
        </div>
      </header>
      <ErrorLine>{error}</ErrorLine>
      {bot && (
        <>
          <p>{bot.reason}</p>
          <div className="bot-responsibility">{bot.responsibility}</div>
          {bot.scopeLabel && (
            <p className="bot-meta">
              {t("Scope", "사용 범위")} · {bot.scopeLabel}
            </p>
          )}
          <p className="bot-meta">
            {bot.provider ? providerName(bot.provider, true) : t("Default runner", "기본 실행기")} ·{" "}
            {t(
              "Uses the project's connections and tools · Asks permission per task",
              "프로젝트의 연결과 도구 사용 · 작업별 권한 확인",
            )}
          </p>
          {!!bot.skills.length && (
            <p className="bot-meta">
              {t("Connected skills: {skills}", "연결 스킬: {skills}", {
                skills: bot.skills.join(", "),
              })}
            </p>
          )}
          {draft ? (
            <form
              className="bot-editor"
              onSubmit={(e) => {
                e.preventDefault();
                void act("save");
              }}
            >
              <label>
                {t("Name", "이름")}
                <Input
                  size="sm"
                  required
                  maxLength={80}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                {t("Responsibility", "담당 업무")}
                <Textarea
                  size="sm"
                  required
                  maxLength={6000}
                  value={draft.responsibility}
                  onChange={(e) => setDraft({ ...draft, responsibility: e.target.value })}
                />
              </label>
              <Select
                label={t("Default runner", "기본 실행기")}
                value={draft.provider ?? ""}
                options={[
                  { value: "claude", label: "Claude Code" },
                  { value: "codex", label: "Codex" },
                  { value: "gemini", label: "Gemini" },
                ]}
                onValueChange={(v) => {
                  if (isProvider(v)) setDraft({ ...draft, provider: v });
                }}
              />
              <label>
                {t("Memory", "기억")}
                <Textarea
                  size="sm"
                  maxLength={8000}
                  value={draft.memory}
                  onChange={(e) => setDraft({ ...draft, memory: e.target.value })}
                />
              </label>
              <p className="bot-meta">
                {t(
                  "A runner change applies from the next task. Change the model of an existing chat in that chat.",
                  "실행기 변경은 새 작업부터 적용돼요. 기존 대화의 모델은 그 대화에서 바꿀 수 있어요.",
                )}
              </p>
              <div className="bot-actions">
                <Button disabled={busy}>{t("Save", "저장")}</Button>
                <Button type="button" variant="outline" onClick={() => setDraft(undefined)}>
                  {t("Cancel", "취소")}
                </Button>
              </div>
            </form>
          ) : (
            <>
              {bot.status === "proposed" && (
                <p className="bot-meta">
                  {t(
                    "Creating it doesn't start or schedule any work. It starts when you give it a task.",
                    "만들기를 눌러도 바로 작업하거나 예약하지 않아요. 맡길 일을 입력하면 시작해요.",
                  )}
                </p>
              )}
              {bot.status === "proposed" && choosesOwner && (
                <div className="bot-owner">
                  <Select
                    label={t("Organization", "소속")}
                    value={owner}
                    disabled={!canExecute || busy}
                    onValueChange={setOwner}
                    options={organizations.map((o) => ({ value: o.id, label: o.name }))}
                  />
                </div>
              )}
              <div className="bot-actions">
                {bot.status === "proposed" && (
                  <>
                    <Button disabled={!canExecute || busy} onClick={() => void act("activate")}>
                      {t("Create bot", "봇 만들기")}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={!canExecute || busy}
                      onClick={() => void act("dismiss")}
                    >
                      {t("Hide this suggestion", "이 제안 숨기기")}
                    </Button>
                  </>
                )}
                {!bot.scopeLabel && ["active", "paused"].includes(bot.status) && (
                  <Button
                    variant="outline"
                    disabled={!canExecute || busy}
                    onClick={() => void act(bot.status === "active" ? "pause" : "activate")}
                  >
                    {bot.status === "active" ? <Pause size={15} /> : <Play size={15} />}{" "}
                    {bot.status === "active" ? t("Pause", "일시정지") : t("Resume", "재개")}
                  </Button>
                )}
                {!bot.scopeLabel && bot.status !== "dismissed" && (
                  <Button
                    variant="outline"
                    disabled={!canExecute || busy}
                    onClick={() => setDraft(bot)}
                  >
                    <Settings2 size={15} />
                    {t("Settings", "설정")}
                  </Button>
                )}
              </div>
              {bot.status === "paused" && (
                <p className="bot-meta">
                  {t(
                    "New tasks and the next scheduled run are blocked. Stop a task that is already running in its chat.",
                    "새 작업과 다음 예약 실행을 막아요. 이미 실행 중인 작업은 해당 대화에서 중단할 수 있어요.",
                  )}
                </p>
              )}
              {!bot.scopeLabel && bot.status === "active" && (
                <form
                  className="bot-task"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act("run");
                  }}
                >
                  <label>
                    {t("New task", "새로 맡길 일")}
                    <Textarea
                      size="sm"
                      value={prompt}
                      maxLength={20000}
                      onChange={(e) => setPrompt(e.target.value)}
                      placeholder={t("Write what to do this time", "이번에 할 일을 적어 주세요")}
                      disabled={!canExecute || busy}
                    />
                  </label>
                  <Button disabled={!canExecute || busy || !prompt.trim()}>
                    {t("Request task", "작업 요청")}
                  </Button>
                </form>
              )}
            </>
          )}
          {!!liveTasks.length && (
            <details>
              <summary>
                {liveTasks.length === 1
                  ? t("1 task chat", "작업 대화 1개")
                  : t("{count} task chats", "작업 대화 {count}개", { count: liveTasks.length })}
              </summary>
              {liveTasks.map((task) => (
                <article key={task.id} className="bot-task-row">
                  <Button
                    variant="outline"
                    onClick={() => openCaptureSource({ sessionId: task.id, messageId: "" })}
                  >
                    {task.title}
                  </Button>
                  <span>
                    {task.archived
                      ? t("Archived", "보관됨")
                      : taskStates(t)[task.status] || task.status}
                  </span>
                  {task.lastReply && <p>{task.lastReply}</p>}
                </article>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  );
}
