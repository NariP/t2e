import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { formatBytes, formatTime } from "@/lib/format";
import { type StorageItem, type StorageReview, storageItemLabel } from "@/lib/storage";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { StatusBadge } from "../ui/status-badge";
import { reviewBadge, useReviewCard } from "./use-review-card";
import "./storage.css";

function Rows({ items, label }: { items: StorageItem[]; label: string }) {
  const t = useText();
  return (
    <ul className="storage-card-rows" aria-label={label}>
      {items.map((item) => {
        const { group, name } = storageItemLabel(t, item.id);
        return (
          <li key={item.id}>
            <span>
              <small>{group}</small> {name}
            </span>
            <span>
              {item.busy ? t("In use, so left out", "사용 중이라 빼요") : formatBytes(item.bytes)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const readStorage = (ticket: string) => call("storage_review", { ticket });

export function ChatStorage({
  ticket,
  sessionId,
  canExecute,
}: { ticket: string; sessionId: string; canExecute: boolean }) {
  const t = useText();
  const {
    review,
    loadError,
    failure,
    busy: cleaning,
    run,
    fail,
  } = useReviewCard<StorageReview, "clean" | "ask">(readStorage, ticket);
  const [done, setDone] = useState(false);
  const [asked, setAsked] = useState(false);
  const chosen = review?.items.filter((i) => !i.busy && !i.id.startsWith("attachments/")) ?? [];
  const along = review?.items.filter((i) => !i.busy && i.id.startsWith("attachments/")) ?? [];
  const busy = review?.items.filter((i) => i.busy) ?? [];
  const total = [...chosen, ...along].reduce((sum, i) => sum + i.bytes, 0);
  const until = review
    ? formatTime(review.expires * 1000, {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
  function clean() {
    if (!canExecute) return;
    return run("clean", async () => {
      await call("storage_clean_reviewed", { ticket });
      setDone(true);
    });
  }
  async function reviewAgain() {
    if (asked || !sessionId) return;
    setAsked(true);
    await attempt(
      async () => {
        await call("submit_followup", {
          sessionId,
          clientMessageId: crypto.randomUUID(),
          attachments: [],
          immediate: false,
          prompt: t(
            "Check the storage items to clean up again and show me a new preview card.",
            "정리할 저장 공간 항목을 다시 확인해서 새 미리보기 카드로 보여 줘.",
          ),
        });
      },
      (e) => {
        setAsked(false);
        fail("ask", e);
      },
    );
  }
  const again = canExecute && sessionId && !asked ? reviewAgain : undefined;
  const failed = loadError ?? failure?.error ?? null;
  const state = done
    ? { tone: "success" as const, label: t("Cleaned up", "정리함") }
    : (reviewBadge(!!failed, null) ?? {
        tone: "warning" as const,
        label: t("Waiting for approval", "승인 대기"),
      });
  return (
    <section
      className="chat-block storage-card"
      aria-label={t("Storage cleanup", "저장 공간 정리")}
    >
      <header className="storage-card-title">
        <strong>{t("Storage cleanup", "저장 공간 정리")}</strong>
        <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
      </header>
      {!review && !loadError && (
        <output>{t("Checking what to clean up…", "정리할 항목을 확인하는 중…")}</output>
      )}
      {review && (
        <>
          <Rows items={chosen} label={t("Items to clean up", "정리할 항목")} />
          {along.length > 0 && (
            <div className="storage-card-along">
              <p>{t("Attachments only used here, cleaned up too", "함께 정리되는 전용 첨부")}</p>
              <Rows
                items={along}
                label={t("Attachments only used here, cleaned up too", "함께 정리되는 전용 첨부")}
              />
            </div>
          )}
          {busy.length > 0 && (
            <Rows items={busy} label={t("Left out because in use", "사용 중이라 제외")} />
          )}
          <p className="storage-card-line">
            {t("Total {size}", "모두 {size}", { size: formatBytes(total) })} ·{" "}
            {t(
              "Attachments other chats share and files in use are kept.",
              "다른 대화가 함께 쓰는 첨부와 사용 중인 파일은 남겨요.",
            )}
          </p>
          {!done && (
            <small>
              {t(
                "You can approve until {time}. After 15 minutes it needs checking again.",
                "{time}까지 승인할 수 있어요. 확인하고 15분이 지나면 다시 확인해야 해요.",
                { time: until },
              )}
            </small>
          )}
        </>
      )}
      {review && !done && !failed && canExecute && (
        <div className="storage-card-actions">
          <Button size="sm" disabled={cleaning} onClick={() => void clean()}>
            {t("Clean up", "정리")}
          </Button>
        </div>
      )}
      {done && (
        <output data-inline="small">
          {t("Cleaned up. Freed {size} in total.", "정리했어요. 모두 {size} 비웠어요.", {
            size: formatBytes(total),
          })}
        </output>
      )}
      {failed != null && (
        <ErrorLine
          error={failed}
          failed={
            loadError
              ? t("Couldn't load the cleanup details.", "정리 내용을 불러오지 못했어요.")
              : t("Couldn't clean up.", "정리하지 못했어요.")
          }
          onRetry={again ? () => void again() : undefined}
          retryLabel={t("Check again", "다시 확인하기")}
        />
      )}
      {asked && (
        <output data-inline="small">
          {t("Asked to check again.", "다시 확인해 달라고 했어요.")}
        </output>
      )}
    </section>
  );
}
