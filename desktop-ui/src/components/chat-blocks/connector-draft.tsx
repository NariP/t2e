import { useText } from "@/features/organizations/language";
import { draftDetails, isOperation } from "@/lib/connector-actions";
import { signals } from "@/lib/signals";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { OperationBadge } from "../operation-badge";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { Select } from "../ui/select";
import { StatusBadge, type StatusTone } from "../ui/status-badge";
import { useWorkbench } from "../workbench";
import { reviewBadge, useReviewCard } from "./use-review-card";
import "./connector-draft.css";

const readDraft = (id: string) => call("connector_draft_review", { id });

export function ChatConnectorDraft({ id, canExecute }: { id: string; canExecute: boolean }) {
  const t = useText();
  const STATES: Partial<Record<string, { tone: StatusTone; label: string }>> = {
    draft: { tone: "warning", label: t("Not registered yet", "등록 전") },
    registered: { tone: "success", label: t("Registered", "등록함") },
    discarded: { tone: "neutral", label: t("Closed", "닫음") },
  };
  const { open } = useWorkbench();
  const { review, loadError, failure, busy, update, run } = useReviewCard(readDraft, id, {
    reloadOn: signals.vaultChange,
    reloadWhile: (r) => r.state === "draft",
  });
  const [account, setAccount] = useState("");
  function decide(decision: "register" | "discard") {
    if (!review || !canExecute) return;
    return run("decide", async () => {
      const next = await call("connector_draft_decide", {
        id,
        decision,
        account: decision === "register" && account ? account : null,
        context: review.context,
      });
      update(next);
    });
  }
  const failed = loadError ?? failure?.error ?? null;
  const manifest = review?.bundle.manifest;
  const accounts =
    review?.accounts.flatMap((a) =>
      a.id ? [{ value: a.id, label: `${a.name} · ${a.service}` }] : [],
    ) ?? [];
  const drafting = review?.state === "draft";
  const chosen = review?.accounts.some((a) => a.id === account) ? account : "";
  const badge = reviewBadge(failed != null, review ? (STATES[review.state] ?? null) : null);
  return (
    <section
      className="chat-block connector-draft-card"
      aria-label={t("Connector preview", "커넥터 미리보기")}
    >
      <header className="connector-draft-title">
        <strong>{manifest?.name ?? t("Connector", "커넥터")}</strong>
        {badge && <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>}
      </header>
      {!review && !loadError && (
        <output>{t("Checking the connector…", "커넥터 내용을 확인하는 중…")}</output>
      )}
      {review && manifest && (
        <>
          {review.region && (
            <p className="connector-draft-line">
              {t("Region {region}", "지역 {region}", { region: review.region })}
            </p>
          )}
          {draftDetails(review).map((line) => (
            <p key={line} className="connector-draft-line">
              {line}
            </p>
          ))}
          <ul className="connector-draft-actions" aria-label={t("Actions", "동작")}>
            {(manifest.kind === "connector" ? manifest.actions : []).map((action) => (
              <li key={action.id}>
                <span>{action.title}</span>
                {isOperation(action.operation) && <OperationBadge operation={action.operation} />}
              </li>
            ))}
          </ul>
          {drafting && review.requiresAuth && (
            <div className="connector-draft-account">
              {review.authHint && <p className="connector-draft-line">{review.authHint}</p>}
              {accounts.length > 0 ? (
                <Select
                  label={t("Account to use", "쓸 계정")}
                  required
                  compact
                  disabled={!canExecute || busy}
                  value={chosen}
                  onValueChange={setAccount}
                  options={accounts}
                />
              ) : (
                <>
                  <p className="connector-draft-line">
                    {t(
                      "There are no accounts to connect in this organization.",
                      "이 조직에 연결할 계정이 없어요.",
                    )}
                  </p>
                  {canExecute && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => open("vault-add", review.context.org)}
                    >
                      {t("Open key registration", "키 등록 열기")}
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          {drafting && (
            <small>
              {t(
                "Nothing is sent to this service before registration.",
                "등록하기 전에는 이 서비스에 아무것도 보내지 않아요.",
              )}
            </small>
          )}
        </>
      )}
      {drafting && canExecute && (
        <div className="connector-draft-buttons">
          <Button
            size="sm"
            disabled={busy || (review.requiresAuth && !chosen)}
            onClick={() => void decide("register")}
          >
            {t("Register", "등록")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("discard")}
          >
            {t("Close", "닫기")}
          </Button>
        </div>
      )}
      {review?.state === "registered" && (
        <output data-inline="small">
          {t(
            "Registered. You can now use this connector in chat.",
            "등록했어요. 이제 대화에서 이 커넥터를 쓸 수 있어요.",
          )}
        </output>
      )}
      {review?.state === "discarded" && (
        <output data-inline="small">
          {t("Closed without registering.", "닫았어요. 등록하지 않았어요.")}
        </output>
      )}
      {failed != null && (
        <ErrorLine
          error={failed}
          failed={
            loadError
              ? t(
                  "The connector preview couldn't be loaded.",
                  "커넥터 미리보기를 불러오지 못했어요.",
                )
              : t("The connector couldn't be registered.", "커넥터를 등록하지 못했어요.")
          }
        />
      )}
    </section>
  );
}
