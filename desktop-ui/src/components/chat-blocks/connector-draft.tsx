import { attempt } from "@/lib/attempt";
import { type DraftReview, isOperation } from "@/lib/connector-actions";
import { signals } from "@/lib/signals";
import { call } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { OperationBadge } from "../operation-badge";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { Select } from "../ui/select";
import { StatusBadge, type StatusTone } from "../ui/status-badge";
import { useWorkbench } from "../workbench";
import "./connector-draft.css";

const STATES: Record<DraftReview["state"], { tone: StatusTone; label: string }> = {
  draft: { tone: "warning", label: "등록 전" },
  registered: { tone: "success", label: "등록함" },
  discarded: { tone: "neutral", label: "닫음" },
};

export function ChatConnectorDraft({ id, canExecute }: { id: string; canExecute: boolean }) {
  const { open } = useWorkbench();
  const [review, setReview] = useState<DraftReview | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [decideError, setDecideError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [account, setAccount] = useState("");
  const lock = useRef(false);
  const live = useRef(true);
  const load = useCallback(async () => {
    await attempt(
      async () => {
        const next = await call<DraftReview>("connector_draft_review", { id });
        if (!live.current) return;
        setReview(next);
        setLoadError(null);
      },
      (e) => {
        if (live.current) setLoadError(e);
      },
    );
  }, [id]);
  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);
  signals.vaultChange.useOn(() => void load(), review?.state === "draft");
  async function decide(decision: "register" | "discard") {
    if (lock.current || !review || !canExecute) return;
    lock.current = true;
    setBusy(true);
    setDecideError(null);
    await attempt(
      async () => {
        const next = await call<DraftReview>("connector_draft_decide", {
          id,
          decision,
          account: decision === "register" && account ? account : null,
          context: review.context,
        });
        if (live.current) setReview(next);
        if (next.state === "registered") {
          signals.connectorsChange.send();
          signals.vaultChange.send();
        }
      },
      (e) => {
        if (live.current) setDecideError(e);
      },
      () => {
        lock.current = false;
        if (live.current) setBusy(false);
      },
    );
  }
  const failed = loadError ?? decideError;
  const manifest = review?.bundle.manifest;
  const drafting = review?.state === "draft";
  const chosen = review?.accounts.some((a) => a.id === account) ? account : "";
  const state = review ? STATES[review.state] : null;
  return (
    <section className="chat-block connector-draft-card" aria-label="커넥터 미리보기">
      <header className="connector-draft-title">
        <strong>{manifest?.name ?? "커넥터"}</strong>
        {failed != null ? (
          <StatusBadge tone="error">다시 확인 필요</StatusBadge>
        ) : (
          state && <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
        )}
      </header>
      {!review && !loadError && <output>커넥터 내용을 확인하는 중…</output>}
      {review && manifest && (
        <>
          {review.region && <p className="connector-draft-line">지역 {review.region}</p>}
          <ul className="connector-draft-actions" aria-label="동작">
            {(manifest.actions ?? []).map((action) => (
              <li key={action.id}>
                <span>{action.title}</span>
                {isOperation(action.operation) && <OperationBadge operation={action.operation} />}
              </li>
            ))}
          </ul>
          {drafting && review.requiresAuth && (
            <div className="connector-draft-account">
              {review.authHint && <p className="connector-draft-line">{review.authHint}</p>}
              {review.accounts.length > 0 ? (
                <Select
                  label="쓸 계정"
                  required
                  compact
                  disabled={!canExecute || busy}
                  value={chosen}
                  onValueChange={setAccount}
                  options={review.accounts.map((a) => ({
                    value: a.id,
                    label: `${a.name} · ${a.service}`,
                  }))}
                />
              ) : (
                <>
                  <p className="connector-draft-line">이 조직에 연결할 계정이 없어요.</p>
                  {canExecute && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => open("vault-add", review.context.organization)}
                    >
                      키 등록 열기
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          {drafting && <small>등록하기 전에는 이 서비스에 아무것도 보내지 않아요.</small>}
        </>
      )}
      {drafting && canExecute && (
        <div className="connector-draft-buttons">
          <Button
            size="sm"
            disabled={busy || (review.requiresAuth && !chosen)}
            onClick={() => void decide("register")}
          >
            등록
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("discard")}
          >
            닫기
          </Button>
        </div>
      )}
      {review?.state === "registered" && (
        <output data-inline="small">등록했어요. 이제 대화에서 이 커넥터를 쓸 수 있어요.</output>
      )}
      {review?.state === "discarded" && (
        <output data-inline="small">닫았어요. 등록하지 않았어요.</output>
      )}
      {failed != null && (
        <ErrorLine
          error={failed}
          failed={
            loadError ? "커넥터 미리보기를 불러오지 못했어요." : "커넥터를 등록하지 못했어요."
          }
        />
      )}
    </section>
  );
}
