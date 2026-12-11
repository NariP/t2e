import { hasSubmittedMessage, sessionEntries } from "@/lib/submitted-message";
import type { Session } from "@/lib/workspace";
import { X } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { ChatMarkdown } from "./chat-blocks/markdown";
import { AttachmentChip } from "./composer-attachments";
import type { DraftAttachment } from "./composer-attachments";
import { Button } from "./ui/button";
type Draft = { text: string; files: DraftAttachment[] };
type Submitted = Draft & {
  scope: string;
  clientMessageId: string;
  sessionId?: string;
  seen: string[];
};
const failureKey = (session: Session) => JSON.stringify([session.id, session.runId, session.error]);
export function useSubmittedDraft(scope: string, sessions: Session[]) {
  const inFlight = useRef(false);
  const [failures, setFailures] = useState<Record<string, Draft[]>>({});
  const failed = failures[scope]?.[0] ?? null;
  const setFailed = (draft: Draft | null) =>
    setFailures((old) => ({
      ...old,
      [scope]: draft ? [draft, ...(old[scope] || []).slice(1)] : (old[scope] || []).slice(1),
    }));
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
    setFailures((old) => ({ ...old, [scope]: [...(old[scope] || []), draft] }));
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
    failed,
    setFailed,
    pending,
    begin,
    landed,
    accepted,
    reject,
    isPreviousFailure,
  };
}
export function FailedDraft({
  draft,
  canRestore,
  onRestore,
  onDismiss,
}: { draft: Draft | null; canRestore: boolean; onRestore: () => void; onDismiss: () => void }) {
  if (!draft) return null;
  return (
    <div className="failed-draft" role="alert">
      <p>전송하지 못한 내용을 보관했어요.</p>
      <p>{draft.text}</p>
      {!!draft.files.length && <small>첨부 {draft.files.length}개</small>}
      <Button variant="outline" size="xs" type="button" disabled={!canRestore} onClick={onRestore}>
        입력창으로 복원
      </Button>
      {!canRestore && <small>지금 작성 중인 내용을 먼저 비워 주세요.</small>}
      <Button
        variant="ghost"
        size="icon-xs"
        type="button"
        aria-label="보관한 미전송 내용 삭제"
        title="보관한 미전송 내용 삭제"
        onClick={onDismiss}
      >
        <X size={14} />
      </Button>
    </div>
  );
}

export function SubmittedMessage({
  drafts,
  projectId,
}: { drafts: Submitted[]; projectId: string }) {
  return (
    <>
      {drafts.map((draft) => (
        <article
          key={draft.clientMessageId}
          className="work-message user"
          aria-label="내 메시지"
          data-submitted-message={draft.clientMessageId}
        >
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
              text={draft.text || "첨부 파일을 확인해 주세요."}
              projectId={projectId}
              assistant={false}
              canExecute={false}
            />
          </div>
        </article>
      ))}
    </>
  );
}
