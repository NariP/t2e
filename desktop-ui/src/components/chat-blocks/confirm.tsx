import { ConnectorKeySettings } from "@/features/organizations/ConnectorKeySettings";
import { useText } from "@/features/organizations/language";
import { applyTicketOutcome, confirmStates } from "@/lib/confirm-ticket";
import { errorMessage } from "@/lib/error-text";
import { formatTime } from "@/lib/format";
import { call } from "@/lib/workspace";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { StatusBadge } from "../ui/status-badge";
import { reviewBadge, useReviewCard } from "./use-review-card";
import "./confirm.css";

function failurePrefix(loadError: unknown, actionError: unknown) {
  if (loadError != null) return "확인 카드를 불러오지 못했어요.";
  if (actionError != null) return "작업을 확인하지 못했어요.";
  return "작업을 완료하지 못했어요.";
}

const readTicket = (ticket: string) => call("ticket_review", { ticket });

export function ChatConfirm({ ticket, canExecute }: { ticket: string; canExecute: boolean }) {
  const t = useText();
  const { review, loadError, failure, busy, update, refresh, run } = useReviewCard(
    readTicket,
    ticket,
  );
  const actionError = failure?.error ?? null;

  function act(command: "ticket_commit" | "ticket_cancel") {
    if (!review || review.state !== "pending" || !canExecute) return;
    return run(
      "decide",
      async () => {
        const outcome = await call(command, { ticket });
        update((prev) => (prev ? applyTicketOutcome(prev, outcome) : prev));
      },
      refresh,
    );
  }

  const badge = reviewBadge(loadError != null, review ? confirmStates(t)[review.state] : null);
  const pending = review?.state === "pending";
  const shownError =
    loadError ??
    actionError ??
    (review?.state === "failed" ? errorMessage(review.error, "작업을 완료하지 못했어요.") : null);
  const until = review
    ? formatTime(review.expires * 1000, {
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
          {pending && review.generationKey && canExecute && (
            <div>
              <p>생성 서비스에 사용할 키를 연결해 주세요.</p>
              <ConnectorKeySettings {...review.generationKey} onSaved={refresh} />
            </div>
          )}
          {pending && <small>{until}까지 확인할 수 있어요.</small>}
        </>
      )}
      {pending && canExecute && (
        <div className="confirm-card-buttons">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void act("ticket_cancel")}
          >
            취소
          </Button>
          <Button
            size="sm"
            variant={review.danger ? "destructive" : "default"}
            disabled={busy || !!review.generationKey}
            onClick={() => void act("ticket_commit")}
          >
            {review.confirmLabel}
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
