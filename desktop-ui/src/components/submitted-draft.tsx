import { useText } from "@/features/organizations/language";
import { hasSubmittedMessage, sessionEntries } from "@/lib/submitted-message";
import type { Session } from "@/lib/workspace";
import { RotateCw, X } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { ChatMarkdown } from "./chat-blocks/markdown";
import { AttachmentChip } from "./composer-attachments";
import type { DraftAttachment } from "./composer-attachments";
import { Button } from "./ui/button";
type Draft = { text: string; files: DraftAttachment[] };
export type FailedEntry = Draft & { id: string };
type Submitted = Draft & {
  scope: string;
  clientMessageId: string;
  sessionId?: string;
  seen: string[];
};
const failureKey = (session: Session) => JSON.stringify([session.id, session.runId, session.error]);
export function useSubmittedDraft(scope: string, sessions: Session[]) {
  const inFlight = useRef(false);
  const [failures, setFailures] = useState<Record<string, FailedEntry[]>>({});
  const failedItems = failures[scope] ?? [];
  function dismissFailed(id: string) {
    setFailures((old) => ({
      ...old,
      [scope]: (old[scope] ?? []).filter((item) => item.id !== id),
    }));
  }
  const [resetFailures, setResetFailures] = useState<Record<string, string>>({});
  const isPreviousFailure = useCallback(
    (session?: Session) =>
      !!session &&
      ["failed", "stopped"].includes(session.status) &&
      resetFailures[scope] === failureKey(session),
    [resetFailures, scope],
  );
  const [submitted, setSubmitted] = useState<Submitted[]>([]);
  const acknowledged = submitted
    .filter((item) => hasSubmittedMessage(sessions, item))
    .map((item) => item.clientMessageId)
    .join(",");
  if (acknowledged) {
    const ids = new Set(acknowledged.split(","));
    setSubmitted((old) => old.filter((item) => !ids.has(item.clientMessageId)));
  }
  const pending = useMemo(
    () =>
      submitted.filter(
        (item) => item.scope === scope && !acknowledged.split(",").includes(item.clientMessageId),
      ),
    [submitted, scope, acknowledged],
  );
  function begin(draft: Draft, session?: Session) {
    if (session && ["failed", "stopped"].includes(session.status))
      setResetFailures((old) => ({ ...old, [scope]: failureKey(session) }));
    setFailures((old) => ({
      ...old,
      [scope]: (old[scope] || []).filter(
        (item) =>
          item.text !== draft.text || JSON.stringify(item.files) !== JSON.stringify(draft.files),
      ),
    }));
    const clientMessageId = crypto.randomUUID();
    setSubmitted((old) => [
      ...old,
      { ...draft, scope, clientMessageId, sessionId: session?.id, seen: sessionEntries(session) },
    ]);
    return clientMessageId;
  }
  function landed(clientMessageId: string, sessionId: string) {
    setSubmitted((old) =>
      old.map((item) => (item.clientMessageId === clientMessageId ? { ...item, sessionId } : item)),
    );
  }
  function accepted(clientMessageId: string, nextScope = scope) {
    setSubmitted((old) =>
      old.map((item) =>
        item.clientMessageId === clientMessageId ? { ...item, scope: nextScope } : item,
      ),
    );
  }
  function reject(draft: Draft, clientMessageId: string) {
    setSubmitted((old) => old.filter((item) => item.clientMessageId !== clientMessageId));
    setFailures((old) => ({
      ...old,
      [scope]: [...(old[scope] ?? []), { ...draft, id: clientMessageId }],
    }));
  }
  const claim = () => {
    if (inFlight.current) return false;
    inFlight.current = true;
    return true;
  };
  const release = () => {
    inFlight.current = false;
  };
  const sending = () => inFlight.current;
  return {
    claim,
    release,
    sending,
    failedItems,
    dismissFailed,
    pending,
    begin,
    landed,
    accepted,
    reject,
    isPreviousFailure,
  };
}
function DraftBubble({ draft, projectId }: { draft: Draft; projectId: string }) {
  const t = useText();
  return (
    <div className="markdown">
      {draft.files.length > 0 && (
        <div className="composer-attachments sent-attachments">
          {draft.files.map((f) => (
            <AttachmentChip
              key={f.id}
              name={f.name}
              image={f.dataUrl.startsWith("data:image/") ? f.dataUrl : undefined}
            />
          ))}
        </div>
      )}
      <ChatMarkdown
        text={draft.text || t("Check the attached files.", "첨부 파일을 확인해 주세요.")}
        projectId={projectId}
        assistant={false}
        canExecute={false}
      />
    </div>
  );
}

export function SubmittedMessage({
  drafts,
  projectId,
  failed = [],
  retryDisabled,
  onRetry,
  onDismiss,
}: {
  drafts: Submitted[];
  projectId: string;
  failed?: FailedEntry[];
  retryDisabled?: boolean;
  onRetry?: (item: FailedEntry) => void;
  onDismiss?: (id: string) => void;
}) {
  const t = useText();
  return (
    <>
      {drafts.map((draft) => (
        <article
          key={draft.clientMessageId}
          className="work-message user"
          aria-label={t("My message", "내 메시지")}
          data-submitted-message={draft.clientMessageId}
        >
          <DraftBubble draft={draft} projectId={projectId} />
        </article>
      ))}
      {failed.map((item) => (
        <article
          key={item.id}
          className="work-message user is-failed"
          aria-label={t("My message", "내 메시지")}
          data-failed-message={item.id}
        >
          <div className="failed-message-row">
            <div className="failed-message-actions">
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                aria-label={t("Send again", "다시 보내기")}
                title={t("Send again", "다시 보내기")}
                disabled={retryDisabled}
                onClick={() => onRetry?.(item)}
              >
                <RotateCw />
              </Button>
              <Button
                variant="destructive"
                size="icon-xs"
                type="button"
                aria-label={t("Cancel sending", "전송 취소")}
                title={t("Cancel sending", "전송 취소")}
                onClick={() => onDismiss?.(item.id)}
              >
                <X />
              </Button>
            </div>
            <DraftBubble draft={item} projectId={projectId} />
          </div>
          <span className="failed-message-note">{t("Couldn't send", "전송하지 못했어요")}</span>
        </article>
      ))}
    </>
  );
}
