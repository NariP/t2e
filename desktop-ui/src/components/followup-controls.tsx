import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { type Session, call } from "@/lib/workspace";
import { ArrowUp, Pencil, RotateCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { MessageAttachments } from "./composer-attachments";
import { useFollowupComposerContext } from "./followup-composer";
import { Button } from "./ui/button";
import { ErrorLine } from "./ui/error-line";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";

export function FollowupControls({ disabled }: { disabled: boolean }) {
  return (
    <fieldset data-block="div" className="composer-send-actions" aria-label="추가 메시지 전송">
      <TooltipProvider delayDuration={250}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="submit"
              size="icon-sm"
              className="followup-action followup-send"
              data-icon-primary=""
              aria-label="다음 차례에 보내기"
              disabled={disabled}
            >
              <ArrowUp aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent className="composer-action-tooltip" side="top" sideOffset={8}>
            다음 차례에 보내기
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </fieldset>
  );
}
type QueuedMessage = NonNullable<Session["followUps"]>[number];
const HEADINGS: Record<string, string> = {
  editing: "수정 중 · 보내지 않고 기다려요",
  pending: "대기 중",
  sending: "전달 중…",
  running: "보내는 중…",
  uncertain: "전달 확인 필요",
};
function FollowupIconAction({
  danger,
  label,
  disabled,
  onClick,
  children,
}: {
  danger?: boolean;
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <TooltipProvider delayDuration={250}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant={danger ? "destructive" : "ghost"}
            size="icon-xs"
            type="button"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          >
            {children}
          </Button>
        </TooltipTrigger>
        <TooltipContent className="composer-action-tooltip" side="top" sideOffset={6}>
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
function FollowupMessage({
  session,
  q,
  canExecute,
  variant,
  passing,
}: {
  session: Session;
  q: QueuedMessage;
  canExecute: boolean;
  variant: "desktop" | "remote";
  passing: boolean;
}) {
  const composer = useFollowupComposerContext();
  const saved = composer?.saved[`${session.id}:${q.message.id}`];
  const [busy, setBusy] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [error, setError] = useState("");
  const text = saved?.before.includes(q.message.text) ? saved.text : q.message.text;
  const held = q.state === "editing";
  const pending = q.state === "pending" || held;
  const editing = composer?.messageId === q.message.id;
  const act = async (command: string, args: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    return await attempt(
      async () => {
        await call(command, { sessionId: session.id, messageId: q.message.id, ...args });
        return true;
      },
      (e) => {
        setError(errorMessage(e, "대기 메시지를 바꾸지 못했어요."));
        return false;
      },
      () => {
        setBusy(false);
      },
    );
  };
  if (deleted) return null;
  return (
    <div className={`followup-message ${variant}${editing ? " is-editing" : ""}`}>
      <div className="followup-heading">
        <span>{HEADINGS[q.state] ?? "전송 실패"}</span>
        {canExecute && pending && !held && !editing && (
          <div className="followup-heading-actions">
            <Button
              variant="ghost"
              size="xs"
              type="button"
              disabled={busy || !composer || composer.busy || !!composer.messageId}
              aria-label="대기 메시지 수정"
              onClick={() => {
                setError("");
                composer?.begin(session, { ...q, message: { ...q.message, text } });
              }}
            >
              <Pencil size={13} aria-hidden="true" />
              수정
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              disabled={busy}
              aria-label="대기 메시지 삭제"
              data-danger="true"
              onClick={() =>
                void act("delete_followup", { expected: text }).then((ok) => {
                  if (ok) setDeleted(true);
                })
              }
            >
              <Trash2 size={13} aria-hidden="true" />
              삭제
            </Button>
          </div>
        )}
      </div>
      <article
        className={`${variant === "remote" ? "remote-message" : "work-message"} user`}
        aria-label="대기 메시지"
      >
        <MessageAttachments files={q.message.attachments} projectId={session.projectId} />
        <div className="markdown">
          <p className="followup-text">{q.message.internal ? "데일리 브리프 생성 요청" : text}</p>
        </div>
        {editing && <small>입력창에서 수정 중</small>}
      </article>
      {error && (
        <p className="followup-error" role="alert">
          {error}
        </p>
      )}
      <ErrorLine
        className="followup-error"
        error={q.error}
        failed="메시지를 보내지 못했어요. 대화를 확인한 뒤 다시 보내 주세요."
      />
      {canExecute && !editing && (
        <div className="followup-actions">
          {held && (
            <Button
              variant="outline"
              size="xs"
              type="button"
              disabled={busy}
              onClick={() => void act("hold_followup", { hold: false })}
            >
              다시 대기시키기
            </Button>
          )}
          {pending && !held && !q.immediate && (
            <Button
              variant="outline"
              size="xs"
              type="button"
              disabled={busy || passing}
              onClick={() => void act("prioritize_followup", {})}
            >
              지금 반영
            </Button>
          )}
          {["failed", "uncertain"].includes(q.state) && (
            <>
              <FollowupIconAction
                label="다시 보내기"
                disabled={busy}
                onClick={() => void act("retry_followup", {})}
              >
                <RotateCw aria-hidden="true" />
              </FollowupIconAction>
              <FollowupIconAction
                danger
                label="목록에서 삭제"
                disabled={busy}
                onClick={() =>
                  void act("delete_followup", { expected: text }).then((ok) => {
                    if (ok) setDeleted(true);
                  })
                }
              >
                <Trash2 aria-hidden="true" />
              </FollowupIconAction>
            </>
          )}
        </div>
      )}
    </div>
  );
}
export function FollowupList({
  session,
  canExecute,
  variant = "desktop",
}: { session: Session; canExecute: boolean; variant?: "desktop" | "remote" }) {
  const visible =
    session.followUps?.filter(
      (q) => !q.message.internal || ["failed", "uncertain"].includes(q.state),
    ) ?? [];
  if (!visible.length) return null;
  const passing = !!session.followUps?.some((q) => q.state === "sending");
  return (
    <div className="followup-list">
      {visible.map((q) => (
        <FollowupMessage
          key={`${session.id}:${q.message.id}`}
          session={session}
          q={q}
          canExecute={canExecute}
          variant={variant}
          passing={passing}
        />
      ))}
    </div>
  );
}
