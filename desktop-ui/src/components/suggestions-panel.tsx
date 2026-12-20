import { ErrorLine } from "@/components/ui/error-line";
import { attempt } from "@/lib/attempt";
import {
  type Suggestion as WorkspaceSuggestion,
  refreshBots,
  useSuggestions,
  useWorkspacePart,
} from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import type { BotSuggestion } from "@/lib/ipc.generated";
import { signals } from "@/lib/signals";
import { useAction } from "@/lib/use-action";
import { call, remoteWorkspace } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ChatBot } from "./chat-blocks/bot";
import { resolveOrgScopeBadge } from "./session-banners";
import { Button } from "./ui/button";
import { Input, Textarea } from "./ui/input";
import { StatusBadge } from "./ui/status-badge";
import "./bots.css";

export type VerificationMetrics = {
  successRate: number;
  correctionRate: number;
  sampleCount?: number;
};

export type PatchVerificationData = {
  id: string;
  title: string;
  before: VerificationMetrics;
  after: VerificationMetrics;
  diffPreview?: string;
  orgScope?: string;
};

export function isVerificationRegressed(data: PatchVerificationData): boolean {
  return (
    data.after.successRate < data.before.successRate ||
    data.after.correctionRate > data.before.correctionRate
  );
}

export function BeforeAfterVerificationCard({
  data,
  busy = false,
  onApprove,
  onDismiss,
}: {
  data: PatchVerificationData;
  busy?: boolean;
  onApprove?: (data: PatchVerificationData) => void;
  onDismiss?: (data: PatchVerificationData) => void;
}) {
  const regressed = isVerificationRegressed(data);
  const scopeBadge = data.orgScope ? resolveOrgScopeBadge(data.orgScope) : null;
  const successDelta = data.after.successRate - data.before.successRate;
  const correctionDelta = data.after.correctionRate - data.before.correctionRate;
  return (
    <section
      className={`before-after-card${regressed ? " is-regressed" : ""}`}
      aria-label={`패치 검증: ${data.title}`}
    >
      <header className="before-after-head">
        <strong>{data.title}</strong>
        {scopeBadge && <StatusBadge tone={scopeBadge.tone}>{scopeBadge.label}</StatusBadge>}
        {regressed ? (
          <StatusBadge tone="warning">롤백 권장 · 성능 하락</StatusBadge>
        ) : (
          <StatusBadge tone="success">검증 통과</StatusBadge>
        )}
      </header>
      <div className="before-after-metrics">
        <div className="before-after-metric">
          <span>성공률</span>
          <strong>
            {data.before.successRate}% → {data.after.successRate}%
          </strong>
          <small>{successDelta >= 0 ? `+${successDelta}%p` : `${successDelta}%p`}</small>
        </div>
        <div className="before-after-metric">
          <span>수정률</span>
          <strong>
            {data.before.correctionRate}% → {data.after.correctionRate}%
          </strong>
          <small>{correctionDelta >= 0 ? `+${correctionDelta}%p` : `${correctionDelta}%p`}</small>
        </div>
        {(data.before.sampleCount !== undefined || data.after.sampleCount !== undefined) && (
          <div className="before-after-metric">
            <span>표본 수</span>
            <strong>
              {data.before.sampleCount ?? 0} → {data.after.sampleCount ?? 0}건
            </strong>
          </div>
        )}
      </div>
      {data.diffPreview && <pre className="before-after-diff">{data.diffPreview}</pre>}
      {(onApprove || onDismiss) && (
        <div className="before-after-actions">
          {onApprove && (
            <Button type="button" size="xs" disabled={busy} onClick={() => onApprove(data)}>
              {regressed ? "강제 적용" : "승인 · 적용"}
            </Button>
          )}
          {onDismiss && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => onDismiss(data)}
            >
              무시
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
type Suggestion = WorkspaceSuggestion | BotSuggestion;
const alternateResult = z.looseObject({
  open: z.string().optional(),
  prompt: z.string().optional(),
  title: z.string().optional(),
  skill: z.string().optional(),
  sessionId: z.string().optional(),
});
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
      await call("bot_suggestions", { operation: "list" })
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
  const { busy, error, run: execute } = useAction("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [script, setScript] = useState("");
  const [notice, setNotice] = useState("");
  const actionLabel = item.kind === "bot-change" ? "이렇게 바꾸기" : "만들기";
  const run = async (fn: () => Promise<void>) => {
    if (!canExecute || busy) return;
    await execute(fn, (e) => errorMessage(e, "제안을 처리하지 못했어요."));
  };
  const getDraft = () => call("bot_suggestions", { operation: "draft", id: item.id });
  function patchOf(d: Draft | null): object {
    if (!d) return item.kind === "bot" ? { name: item.title, responsibility: item.summary } : {};
    if (d.kind === "skill" && "content" in d) return { name: d.name, content: d.content };
    if (d.kind === "script") {
      const stored = "script" in d ? d.script : undefined;
      return { script: script ? JSON.parse(script) : stored };
    }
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
    const r = await call("bot_suggestions", { operation: "accept", id: item.id, patch });
    const result = r.result || {};
    const other = alternateResult.safeParse(result).data;
    if (other?.open === "routines") {
      if (remoteWorkspace) setNotice("예약은 Mac의 루틴 화면에서 마무리해 주세요.");
      else signals.openRoutine.send({ prompt: other.prompt, title: other.title });
    }
    if (result.bot?.id) onBot(result.bot.id);
    if (other?.skill) setNotice(`스킬 ${other.skill}을 저장했어요.`);
    else if (other?.sessionId) setNotice("봇 대화에 넣었어요.");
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
      if (d.kind === "script" && "script" in d) setScript(JSON.stringify(d.script, null, 2));
    });
  const dismiss = () =>
    run(async () => {
      await call("bot_suggestions", { operation: "dismiss", id: item.id });
      refreshBots();
      onDone();
    });
  const itemExtras = item as Suggestion & {
    orgScope?: string;
    org_scope?: string;
    verification?: PatchVerificationData | null;
  };
  const scope = itemExtras.orgScope ?? itemExtras.org_scope;
  const scopeBadge = scope ? resolveOrgScopeBadge(scope) : null;
  const verification = itemExtras.verification ?? null;
  return (
    <article className="suggestion-card" aria-busy={busy}>
      <header>
        <span className="suggestion-kind">{kindLabel[item.kind] || item.kind}</span>
        {scopeBadge && <StatusBadge tone={scopeBadge.tone}>{scopeBadge.label}</StatusBadge>}
        <strong>{item.title}</strong>
      </header>
      <p>{item.summary}</p>
      {verification && (
        <BeforeAfterVerificationCard
          data={verification}
          busy={busy}
          onApprove={() => accept(draft)}
          onDismiss={() => void dismiss()}
        />
      )}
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
      <ErrorLine>{error}</ErrorLine>
      {!draft && (
        <div className="bot-actions">
          <Button size="sm" disabled={!canExecute || busy} onClick={() => void make()}>
            {busy ? "준비 중…" : actionLabel}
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
            onClick={() => void dismiss()}
          >
            숨기기
          </Button>
        </div>
      )}
    </article>
  );
}
function closedSuggestionMessage(item?: Suggestion) {
  if (!item) return "이미 처리했거나 찾을 수 없는 제안이에요.";
  return item.status === "accepted" ? "승인한 제안이에요." : "숨긴 제안이에요.";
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
        <output className="bot-meta">{done || closedSuggestionMessage(item)}</output>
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
