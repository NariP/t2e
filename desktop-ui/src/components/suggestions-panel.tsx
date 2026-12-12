import { attempt } from "@/lib/attempt";
import { type Suggestion, refreshBots, useSuggestions, useWorkspacePart } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { call, remoteWorkspace } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatBot } from "./chat-blocks/bot";
import { Button } from "./ui/button";
import { Input, Textarea } from "./ui/input";
import "./bots.css";
type Draft =
  | { kind: "skill"; name: string; content: string }
  | { kind: "script"; script: unknown }
  | { kind: "bot"; name: string; responsibility: string }
  | { kind: string };
const kindLabel: Record<string, string> = {
  skill: "스킬",
  script: "스크립트",
  routine: "예약",
  bot: "봇",
  assign: "봇에게 맡기기",
  "bot-change": "봇 바꾸기",
  flow: "플로우 저장",
};
const editable = (k: string) => k === "skill" || k === "script" || k === "bot";
const fieldLabel: Record<string, string> = {
  responsibility: "담당 업무",
  skills: "연결 스킬",
  scope: "범위",
  provider: "실행기",
};
const shown = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 2));
function useRemoteSuggestions(enabled: boolean) {
  const revision = useWorkspacePart((d) => d.botsRevision);
  const [state, setState] = useState<{
    revision: number | undefined;
    rows: Suggestion[] | null;
  }>({
    revision: -1,
    rows: null,
  });
  const seqRef = useRef(0);
  const load = useCallback(
    async (targetRevision: number | undefined) => {
      if (!enabled) return;
      const seq = ++seqRef.current;
      await call<Suggestion[]>("bot_suggestions", { operation: "list" })
        .then((r) => {
          if (seq === seqRef.current)
            setState({ revision: targetRevision, rows: r.filter((s) => s.status === "new") });
        })
        .catch(() => {
          if (seq === seqRef.current) setState({ revision: targetRevision, rows: [] });
        });
    },
    [enabled],
  );
  useEffect(() => {
    void load(revision);
    return () => {
      seqRef.current++;
    };
  }, [load, revision]);
  return { rows: state.rows ?? [], reload: () => void load(revision) };
}
function SuggestionCard({
  item,
  canExecute,
  onDone,
  onBot,
}: { item: Suggestion; canExecute: boolean; onDone: () => void; onBot: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [script, setScript] = useState("");
  const [notice, setNotice] = useState("");
  const run = async (fn: () => Promise<void>) => {
    if (!canExecute || busy) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await fn();
      },
      (e) => {
        setError(errorMessage(e, "제안을 처리하지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  };
  const getDraft = () => call<Draft>("bot_suggestions", { operation: "draft", id: item.id });
  function patchOf(d: Draft | null): object {
    if (!d) return item.kind === "bot" ? { name: item.title, responsibility: item.summary } : {};
    if (d.kind === "skill" && "content" in d) return { name: d.name, content: d.content };
    if (d.kind === "script")
      return { script: script ? JSON.parse(script) : (d as { script: unknown }).script };
    if (d.kind === "bot" && "responsibility" in d)
      return { name: d.name, responsibility: d.responsibility };
    return {};
  }
  async function doAccept(d: Draft | null) {
    const patch: object = await attempt(
      () => patchOf(d),
      () => {
        throw new Error("스크립트 JSON 형식을 확인해 주세요.");
      },
    );
    const r = await call<{
      result?: {
        open?: string;
        prompt?: string;
        title?: string;
        bot?: { id: string };
        skill?: string;
        sessionId?: string;
      };
    }>("bot_suggestions", { operation: "accept", id: item.id, patch });
    const result = r.result || {};
    if (result.open === "routines") {
      if (remoteWorkspace) setNotice("예약은 Mac의 루틴 화면에서 마무리해 주세요.");
      else signals.openRoutine.send({ prompt: result.prompt, title: result.title });
    }
    if (result.bot?.id) onBot(result.bot.id);
    if (result.skill) setNotice(`스킬 ${result.skill}을 저장했어요.`);
    else if (result.sessionId) setNotice("봇 대화에 넣었어요.");
    refreshBots();
    onDone();
  }
  const accept = (d: Draft | null) => run(() => doAccept(d));
  const make = () =>
    run(async () => doAccept(editable(item.kind) && item.kind !== "bot" ? await getDraft() : null));
  const edit = () =>
    run(async () => {
      const d = await getDraft();
      setDraft(d);
      if (d.kind === "script")
        setScript(JSON.stringify((d as { script: unknown }).script, null, 2));
    });
  return (
    <article className="suggestion-card" aria-busy={busy}>
      <header>
        <span className="suggestion-kind">{kindLabel[item.kind] || item.kind}</span>
        <strong>{item.title}</strong>
      </header>
      <p>{item.summary}</p>
      {item.kind === "bot-change" && item.field && (
        <div className="suggestion-change">
          <span>{fieldLabel[item.field] || item.field}을(를) 이렇게 바꿔요</span>
          <pre>{shown(item.value)}</pre>
        </div>
      )}
      {item.kind !== "bot-change" && <small>근거 {item.evidence?.length || 0}건</small>}
      {draft && (
        <form
          className="suggestion-draft"
          onSubmit={(e) => {
            e.preventDefault();
            void accept(draft);
          }}
        >
          {draft.kind === "skill" && "content" in draft && (
            <>
              <label>
                스킬 이름
                <Input
                  value={draft.name}
                  maxLength={60}
                  pattern="[A-Za-z0-9-]+"
                  title="영문·숫자·하이픈"
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                내용
                <Textarea
                  value={draft.content}
                  onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                />
              </label>
            </>
          )}
          {draft.kind === "script" && (
            <label>
              스크립트(JSON)
              <Textarea
                className="suggestion-json"
                spellCheck={false}
                value={script}
                onChange={(e) => setScript(e.target.value)}
              />
            </label>
          )}
          {draft.kind === "bot" && "responsibility" in draft && (
            <>
              <label>
                이름
                <Input
                  value={draft.name}
                  maxLength={80}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                담당 업무
                <Textarea
                  value={draft.responsibility}
                  onChange={(e) => setDraft({ ...draft, responsibility: e.target.value })}
                />
              </label>
            </>
          )}
          <div className="bot-actions">
            <Button disabled={!canExecute || busy}>이대로 만들기</Button>
            <Button type="button" variant="outline" onClick={() => setDraft(null)}>
              취소
            </Button>
          </div>
        </form>
      )}
      {notice && <output className="bot-meta">{notice}</output>}
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
      {!draft && (
        <div className="bot-actions">
          <Button size="sm" disabled={!canExecute || busy} onClick={() => void make()}>
            {busy ? "준비 중…" : item.kind === "bot-change" ? "이렇게 바꾸기" : "만들기"}
          </Button>
          {editable(item.kind) && (
            <Button
              size="sm"
              variant="outline"
              disabled={!canExecute || busy}
              onClick={() => void edit()}
            >
              고쳐서 만들기
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={!canExecute || busy}
            onClick={() =>
              void run(async () => {
                await call("bot_suggestions", { operation: "dismiss", id: item.id });
                refreshBots();
                onDone();
              })
            }
          >
            숨기기
          </Button>
        </div>
      )}
    </article>
  );
}
export function ChatSuggestion({ id, canExecute }: { id: string; canExecute: boolean }) {
  const synced = useSuggestions();
  const remote = useRemoteSuggestions(true);
  const item = [...remote.rows, ...synced].find((s) => s.id === id);
  const [done, setDone] = useState("");
  const [created, setCreated] = useState("");
  if (created) return <ChatBot id={created} projectId="" canExecute={canExecute} />;
  if (!item || item.status !== "new")
    return (
      <div className="chat-block">
        <output className="bot-meta">
          {done ||
            (item?.status === "accepted"
              ? "승인한 제안이에요."
              : item
                ? "숨긴 제안이에요."
                : "이미 처리했거나 찾을 수 없는 제안이에요.")}
        </output>
      </div>
    );
  return (
    <div className="chat-block suggestions-list">
      <SuggestionCard
        item={item}
        canExecute={canExecute}
        onDone={() => {
          setDone("처리했어요.");
          remote.reload();
        }}
        onBot={setCreated}
      />
    </div>
  );
}
