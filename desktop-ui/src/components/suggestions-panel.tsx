import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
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
import {
  closedSuggestionMessage,
  suggestionFieldLabels,
  suggestionKindLabels,
} from "./suggestions-policy";
import { Button } from "./ui/button";
import { Input, Textarea } from "./ui/input";
import { StatusBadge } from "./ui/status-badge";
import "./bots.css";

import { BeforeAfterVerificationCard, type PatchVerificationData } from "./before-after-card";
export {
  BeforeAfterVerificationCard,
  isVerificationRegressed,
  type PatchVerificationData,
  type VerificationMetrics,
} from "./before-after-card";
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
const editable = (k: string) => k === "skill" || k === "script" || k === "bot";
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
  const t = useText();
  const { busy, error, run: execute } = useAction("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [script, setScript] = useState("");
  const [notice, setNotice] = useState("");
  const actionLabel =
    item.kind === "bot-change" ? t("Change it like this", "이렇게 바꾸기") : t("Create", "만들기");
  const run = async (fn: () => Promise<void>) => {
    if (!canExecute || busy) return;
    await execute(fn, (e) =>
      errorMessage(e, { en: "Could not handle the suggestion.", ko: "제안을 처리하지 못했어요." }),
    );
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
        throw new Error(t("Check the script JSON format.", "스크립트 JSON 형식을 확인해 주세요."));
      },
    );
    const r = await call("bot_suggestions", { operation: "accept", id: item.id, patch });
    const result = r.result || {};
    const other = alternateResult.safeParse(result).data;
    if (other?.open === "routines") {
      if (remoteWorkspace)
        setNotice(
          t(
            "Finish the schedule on the Mac's Routines screen.",
            "예약은 Mac의 루틴 화면에서 마무리해 주세요.",
          ),
        );
      else signals.openRoutine.send({ prompt: other.prompt, title: other.title });
    }
    if (result.bot?.id) onBot(result.bot.id);
    if (other?.skill)
      setNotice(t("Saved skill {skill}.", "스킬 {skill}을 저장했어요.", { skill: other.skill }));
    else if (other?.sessionId) setNotice(t("Added to the bot chat.", "봇 대화에 넣었어요."));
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
        <span className="suggestion-kind">{suggestionKindLabels(t)[item.kind] || item.kind}</span>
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
          <span>
            {t("Changes {field} to this", "{field}을(를) 이렇게 바꿔요", {
              field: suggestionFieldLabels(t)[item.field] || item.field,
            })}
          </span>
          <pre>{shown(item.value)}</pre>
        </div>
      )}
      {item.kind !== "bot-change" && (
        <small>
          {t("Evidence: {count}", "근거 {count}건", { count: item.evidence?.length || 0 })}
        </small>
      )}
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
                {t("Skill name", "스킬 이름")}
                <Input
                  value={draft.name}
                  maxLength={60}
                  pattern="[A-Za-z0-9-]+"
                  title={t("Letters, numbers and hyphens", "영문·숫자·하이픈")}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                {t("Content", "내용")}
                <Textarea
                  value={draft.content}
                  onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                />
              </label>
            </>
          )}
          {draft.kind === "script" && (
            <label>
              {t("Script (JSON)", "스크립트(JSON)")}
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
                {t("Name", "이름")}
                <Input
                  value={draft.name}
                  maxLength={80}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                {t("Responsibility", "담당 업무")}
                <Textarea
                  value={draft.responsibility}
                  onChange={(e) => setDraft({ ...draft, responsibility: e.target.value })}
                />
              </label>
            </>
          )}
          <div className="bot-actions">
            <Button disabled={!canExecute || busy}>{t("Create as is", "이대로 만들기")}</Button>
            <Button type="button" variant="outline" onClick={() => setDraft(null)}>
              {t("Cancel", "취소")}
            </Button>
          </div>
        </form>
      )}
      {notice && <output className="bot-meta">{notice}</output>}
      <ErrorLine>{error}</ErrorLine>
      {!draft && (
        <div className="bot-actions">
          <Button size="sm" disabled={!canExecute || busy} onClick={() => void make()}>
            {busy ? t("Preparing…", "준비 중…") : actionLabel}
          </Button>
          {editable(item.kind) && (
            <Button
              size="sm"
              variant="outline"
              disabled={!canExecute || busy}
              onClick={() => void edit()}
            >
              {t("Edit and create", "고쳐서 만들기")}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={!canExecute || busy}
            onClick={() => void dismiss()}
          >
            {t("Hide", "숨기기")}
          </Button>
        </div>
      )}
    </article>
  );
}
export function ChatSuggestion({ id, canExecute }: { id: string; canExecute: boolean }) {
  const t = useText();
  const synced = useSuggestions();
  const remote = useRemoteSuggestions(true);
  const item = [...remote.rows, ...synced].find((s) => s.id === id);
  const [done, setDone] = useState("");
  const [created, setCreated] = useState("");
  if (created) return <ChatBot id={created} projectId="" canExecute={canExecute} />;
  if (!item || item.status !== "new")
    return (
      <div className="chat-block">
        <output className="bot-meta">{done || closedSuggestionMessage(t, item)}</output>
      </div>
    );
  return (
    <div className="chat-block suggestions-list">
      <SuggestionCard
        item={item}
        canExecute={canExecute}
        onDone={() => {
          setDone(t("Done.", "처리했어요."));
          remote.reload();
        }}
        onBot={setCreated}
      />
    </div>
  );
}
