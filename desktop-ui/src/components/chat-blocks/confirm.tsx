import { attempt } from "@/lib/attempt";
import {
  CONFIRM_STATES,
  type ConfirmOutcome,
  type ConfirmTicket,
  applyTicketOutcome,
} from "@/lib/confirm-ticket";
import { errorMessage, optionalRead } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { call } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { StatusBadge, type StatusTone } from "../ui/status-badge";
import "./confirm.css";

function badgeOf(review: ConfirmTicket | null, loadError: unknown) {
  if (loadError != null) return { tone: "error" as StatusTone, label: "다시 확인 필요" };
  return review ? CONFIRM_STATES[review.state] : null;
}

function failurePrefix(loadError: unknown, actionError: unknown) {
  if (loadError != null) return "확인 카드를 불러오지 못했어요.";
  if (actionError != null) return "작업을 확인하지 못했어요.";
  return "작업을 완료하지 못했어요.";
}

export function ChatConfirm({ ticket, canExecute }: { ticket: string; canExecute: boolean }) {
  const [review, setReview] = useState<ConfirmTicket | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const live = useRef(true);

  const load = useCallback(async () => {
    await attempt(
      async () => {
        const next = await call<ConfirmTicket>("ticket_review", { ticket });
        if (!live.current) return;
        setReview(next);
        setLoadError(null);
      },
      (e) => {
        if (live.current) setLoadError(e);
      },
    );
  }, [ticket]);

  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);

  async function act(command: "ticket_commit" | "ticket_cancel") {
    if (lock.current || !review || review.state !== "pending" || !canExecute) return;
    lock.current = true;
    setBusy(true);
    setActionError(null);
    await attempt(
      async () => {
        const outcome = await call<ConfirmOutcome>(command, { ticket });
        if (live.current) {
          setReview((prev) => (prev ? applyTicketOutcome(prev, outcome) : prev));
        }
        if (outcome.state === "done") signals.workspaceChange.send();
      },
      async (e) => {
        if (live.current) setActionError(e);
        const refreshed = await optionalRead(call<ConfirmTicket>("ticket_review", { ticket }));
        if (refreshed && live.current) setReview(refreshed);
      },
      () => {
        lock.current = false;
        if (live.current) setBusy(false);
      },
    );
  }

  const badge = badgeOf(review, loadError);
  const pending = review?.state === "pending";
  const shownError =
    loadError ??
    actionError ??
    (review?.state === "failed" ? errorMessage(review.error, "작업을 완료하지 못했어요.") : null);
  const until = review
    ? new Date(review.expires * 1000).toLocaleTimeString("ko-KR", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

  return (
    <section
      className="chat-block confirm-card"
      data-danger={review?.danger ? "true" : undefined}
      aria-label="작업 확인"
    >
      <header className="confirm-card-title">
        <strong>{review?.title ?? "작업 확인"}</strong>
        {badge && <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>}
      </header>
      {!review && !loadError && <output>확인 내용을 불러오는 중…</output>}
      {review && (
        <>
          {review.summary && <p className="confirm-card-summary">{review.summary}</p>}
          <ul className="confirm-card-rows" aria-label="대상">
            {review.rows.map((row, index) => (
              <li key={`${row.label}-${row.value}-${index}`}>
                <small>{row.label}</small>
                <span>{row.value}</span>
              </li>
            ))}
          </ul>
          {!!review.warnings?.length && (
            <ul className="confirm-card-warnings" aria-label="주의">
              {review.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
          {pending && <small>{until}까지 확인할 수 있어요.</small>}
        </>
      )}
      {pending && canExecute && (
        <div className="confirm-card-buttons">
          <Button
            size="sm"
            variant={review.danger ? "destructive" : "default"}
            disabled={busy}
            onClick={() => void act("ticket_commit")}
          >
            {review.confirmLabel}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void act("ticket_cancel")}
          >
            취소
          </Button>
        </div>
      )}
      {review?.state === "done" && (
        <output data-inline="small">{review.message || "작업을 완료했어요."}</output>
      )}
      {review?.state === "running" && <output data-inline="small">작업을 실행하는 중…</output>}
      {review?.state === "cancelled" && (
        <output data-inline="small">취소했어요. 아무것도 바꾸지 않았어요.</output>
      )}
      {review?.state === "expired" && (
        <output data-inline="small">확인 기한이 지났어요. 다시 요청해 주세요.</output>
      )}
      {shownError != null && (
        <ErrorLine error={shownError} failed={failurePrefix(loadError, actionError)} />
      )}
    </section>
  );
}
