import { attempt } from "@/lib/attempt";
import { type StorageItem, type StorageReview, storageItemLabel, storageSize } from "@/lib/storage";
import { call } from "@/lib/workspace";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";
import { StatusBadge, type StatusTone } from "../ui/status-badge";
import "./storage.css";

const REVIEW_AGAIN = "정리할 저장 공간 항목을 다시 확인해서 새 미리보기 카드로 보여 줘.";

function Rows({ items, label }: { items: StorageItem[]; label: string }) {
  return (
    <ul className="storage-card-rows" aria-label={label}>
      {items.map((item) => {
        const { group, name } = storageItemLabel(item.id);
        return (
          <li key={item.id}>
            <span>
              <small>{group}</small> {name}
            </span>
            <span>{item.busy ? "사용 중이라 빼요" : storageSize(item.bytes)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function ChatStorage({
  ticket,
  sessionId,
  canExecute,
}: { ticket: string; sessionId: string; canExecute: boolean }) {
  const [review, setReview] = useState<StorageReview | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [cleanError, setCleanError] = useState<unknown>(null);
  const [cleaning, setCleaning] = useState(false);
  const [done, setDone] = useState(false);
  const [asked, setAsked] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let live = true;
    void attempt(
      async () => {
        const next = await call<StorageReview>("storage_review", { ticket });
        if (live) setReview(next);
      },
      (e) => {
        if (live) setLoadError(e);
      },
    );
    return () => {
      live = false;
    };
  }, [ticket]);
  const chosen = review?.items.filter((i) => !i.busy && !i.id.startsWith("attachments/")) ?? [];
  const along = review?.items.filter((i) => !i.busy && i.id.startsWith("attachments/")) ?? [];
  const busy = review?.items.filter((i) => i.busy) ?? [];
  const total = [...chosen, ...along].reduce((sum, i) => sum + i.bytes, 0);
  const until = review
    ? new Date(review.expires * 1000).toLocaleTimeString("ko-KR", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
  async function clean() {
    if (lock.current || !canExecute) return;
    lock.current = true;
    setCleaning(true);
    setCleanError(null);
    await attempt(
      async () => {
        await call("storage_clean_reviewed", { ticket });
        setDone(true);
      },
      (e) => {
        setCleanError(e);
      },
      () => {
        setCleaning(false);
      },
    );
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
          prompt: REVIEW_AGAIN,
        });
      },
      (e) => {
        setAsked(false);
        setCleanError(e);
      },
    );
  }
  const again = canExecute && sessionId && !asked ? reviewAgain : undefined;
  const failed = loadError ?? cleanError;
  let state = { tone: "warning" as StatusTone, label: "승인 대기" };
  if (failed) state = { tone: "error", label: "다시 확인 필요" };
  if (done) state = { tone: "success", label: "정리함" };
  return (
    <section className="chat-block storage-card" aria-label="저장 공간 정리">
      <header className="storage-card-title">
        <strong>저장 공간 정리</strong>
        <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
      </header>
      {!review && !loadError && <output>정리할 항목을 확인하는 중…</output>}
      {review && (
        <>
          <Rows items={chosen} label="정리할 항목" />
          {along.length > 0 && (
            <div className="storage-card-along">
              <p>함께 정리되는 전용 첨부</p>
              <Rows items={along} label="함께 정리되는 전용 첨부" />
            </div>
          )}
          {busy.length > 0 && <Rows items={busy} label="사용 중이라 제외" />}
          <p className="storage-card-line">
            모두 {storageSize(total)} · 다른 대화가 함께 쓰는 첨부와 사용 중인 파일은 남겨요.
          </p>
          {!done && (
            <small>{until}까지 승인할 수 있어요. 확인하고 15분이 지나면 다시 확인해야 해요.</small>
          )}
        </>
      )}
      {review && !done && !failed && canExecute && (
        <div className="storage-card-actions">
          <Button size="sm" disabled={cleaning} onClick={() => void clean()}>
            정리
          </Button>
        </div>
      )}
      {done && <output data-inline="small">정리했어요. 모두 {storageSize(total)} 비웠어요.</output>}
      {failed != null && (
        <ErrorLine
          error={failed}
          failed={loadError ? "정리 내용을 불러오지 못했어요." : "정리하지 못했어요."}
          onRetry={again ? () => void again() : undefined}
          retryLabel="다시 확인하기"
        />
      )}
      {asked && <output data-inline="small">다시 확인해 달라고 했어요.</output>}
    </section>
  );
}
