import { attempt } from "@/lib/attempt";
import { refreshBots } from "@/lib/bots";
import { openCaptureSource } from "@/lib/capture-records";
import { errorMessage } from "@/lib/error-text";
import { ALL, PERSONAL, currentOrg, useOrganizations } from "@/lib/orgs";
import { type Provider, providerName } from "@/lib/providers";
import { call } from "@/lib/workspace";
import { Bot, Pause, Play, RefreshCw, Settings2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { Input, Textarea } from "../ui/input";
import { Select } from "../ui/select";
import { StatusBadge } from "../ui/status-badge";
import "./bot.css";
export type BotRecord = {
  id: string;
  name: string;
  projectId: string;
  status: "proposed" | "active" | "paused" | "dismissed";
  responsibility: string;
  reason: string;
  scopeLabel?: string;
  org?: string;
  provider: Provider;
  skills: string[];
  memory: string;
  revision: number;
  tasks?: { id: string; title: string; status: string; lastReply?: string; archived: boolean }[];
};
const labels = {
  proposed: "생성 제안",
  active: "사용 가능",
  paused: "일시정지",
  dismissed: "제안 숨김",
};
export function ChatBot({
  id,
  projectId,
  canExecute,
}: { id: string; projectId: string; canExecute: boolean }) {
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
        const item = await call<BotRecord>("bot_control", {
          projectId,
          operation: "get",
          input: { id },
        });
        if (n === generation.current) setBot(item);
      },
      (e) => {
        if (n === generation.current) setError(errorMessage(e, "봇 카드를 불러오지 못했어요."));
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
  async function act(operation: string) {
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
          const next = await call<BotRecord>("bot_control", {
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
        setError(errorMessage(e, "봇 제안을 처리하지 못했어요."));
        await load();
      },
      () => {
        lock.current = false;
        setBusy(false);
      },
    );
  }
  const liveTasks = (bot?.tasks || []).filter((t) => !t.archived);
  return (
    <section className="chat-block bot-card" aria-label="에이전트 봇" aria-busy={busy}>
      <header>
        <div className="icon-label">
          <Bot size={20} />
          <strong>{bot?.name || "봇 불러오는 중"}</strong>
        </div>
        <div className="icon-label">
          {bot && (
            <StatusBadge tone={bot.status === "active" ? "success" : "neutral"}>
              {labels[bot.status]}
            </StatusBadge>
          )}
          <Button
            size="icon"
            variant="ghost"
            aria-label="봇 새로고침"
            disabled={busy}
            onClick={() => void load()}
          >
            <RefreshCw size={15} />
          </Button>
        </div>
      </header>
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
      {bot && (
        <>
          <p>{bot.reason}</p>
          <div className="bot-responsibility">{bot.responsibility}</div>
          {bot.scopeLabel && <p className="bot-meta">사용 범위 · {bot.scopeLabel}</p>}
          <p className="bot-meta">
            {bot.provider ? providerName(bot.provider, true) : "기본 실행기"} · 프로젝트의 연결과
            도구 사용 · 작업별 권한 확인
          </p>
          {!!bot.skills.length && <p className="bot-meta">연결 스킬: {bot.skills.join(", ")}</p>}
          {draft ? (
            <form
              className="bot-editor"
              onSubmit={(e) => {
                e.preventDefault();
                void act("save");
              }}
            >
              <label>
                이름
                <Input
                  size="sm"
                  required
                  maxLength={80}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                담당 업무
                <Textarea
                  size="sm"
                  required
                  maxLength={6000}
                  value={draft.responsibility}
                  onChange={(e) => setDraft({ ...draft, responsibility: e.target.value })}
                />
              </label>
              <Select
                label="기본 실행기"
                value={draft.provider}
                options={[
                  { value: "claude", label: "Claude Code" },
                  { value: "codex", label: "Codex" },
                  { value: "gemini", label: "Gemini" },
                ]}
                onValueChange={(v) => setDraft({ ...draft, provider: v as BotRecord["provider"] })}
              />
              <label>
                기억
                <Textarea
                  size="sm"
                  maxLength={8000}
                  value={draft.memory}
                  onChange={(e) => setDraft({ ...draft, memory: e.target.value })}
                />
              </label>
              <p className="bot-meta">
                실행기 변경은 새 작업부터 적용돼요. 기존 대화의 모델은 그 대화에서 바꿀 수 있어요.
              </p>
              <div className="bot-actions">
                <Button disabled={busy}>저장</Button>
                <Button type="button" variant="outline" onClick={() => setDraft(undefined)}>
                  취소
                </Button>
              </div>
            </form>
          ) : (
            <>
              {bot.status === "proposed" && (
                <p className="bot-meta">
                  만들기를 눌러도 바로 작업하거나 예약하지 않아요. 맡길 일을 입력하면 시작해요.
                </p>
              )}
              {bot.status === "proposed" && choosesOwner && (
                <div className="bot-owner">
                  <Select
                    label="소속"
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
                      봇 만들기
                    </Button>
                    <Button
                      variant="outline"
                      disabled={!canExecute || busy}
                      onClick={() => void act("dismiss")}
                    >
                      이 제안 숨기기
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
                    {bot.status === "active" ? "일시정지" : "재개"}
                  </Button>
                )}
                {!bot.scopeLabel && bot.status !== "dismissed" && (
                  <Button
                    variant="outline"
                    disabled={!canExecute || busy}
                    onClick={() => setDraft(bot)}
                  >
                    <Settings2 size={15} />
                    설정
                  </Button>
                )}
              </div>
              {bot.status === "paused" && (
                <p className="bot-meta">
                  새 작업과 다음 예약 실행을 막아요. 이미 실행 중인 작업은 해당 대화에서 중단할 수
                  있어요.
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
                    새로 맡길 일
                    <Textarea
                      size="sm"
                      value={prompt}
                      maxLength={20000}
                      onChange={(e) => setPrompt(e.target.value)}
                      placeholder="이번에 할 일을 적어 주세요"
                      disabled={!canExecute || busy}
                    />
                  </label>
                  <Button disabled={!canExecute || busy || !prompt.trim()}>작업 요청</Button>
                </form>
              )}
            </>
          )}
          {!!liveTasks.length && (
            <details>
              <summary>작업 대화 {liveTasks.length}개</summary>
              {liveTasks.map((t) => (
                <article key={t.id} className="bot-task-row">
                  <Button
                    variant="outline"
                    onClick={() => openCaptureSource({ sessionId: t.id, messageId: "" })}
                  >
                    {t.title}
                  </Button>
                  <span>
                    {t.archived
                      ? "보관됨"
                      : (
                          {
                            completed: "답변 완료",
                            running: "진행 중",
                            waiting: "확인 대기",
                            queued: "대기 중",
                            failed: "실패",
                            stopped: "중단",
                          } as Record<string, string>
                        )[t.status] || t.status}
                  </span>
                  {t.lastReply && <p>{t.lastReply}</p>}
                </article>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  );
}
