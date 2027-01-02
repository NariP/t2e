import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { type Session, call } from "@/lib/workspace";
import { type RefObject, createContext, useContext, useRef, useState } from "react";
import { MessageAttachments } from "./composer-attachments";
import { Button } from "./ui/button";

type QueuedMessage = NonNullable<Session["followUps"]>[number];
type Edit = {
  sessionId: string;
  projectId: string;
  messageId: string;
  expected: string;
  text: string;
  files: QueuedMessage["message"]["attachments"];
  error?: string;
};
type EditorContext = {
  begin: (session: Session, q: QueuedMessage) => void;
  messageId?: string;
  busy: boolean;
  saved: Record<string, { before: string[]; text: string }>;
};
export const FollowupComposerContext = createContext<EditorContext | null>(null);
export const useFollowupComposerContext = () => useContext(FollowupComposerContext);

export function useFollowupComposer(
  sessionId: string | undefined,
  enabled: boolean,
  formRef: RefObject<HTMLFormElement | null>,
) {
  const t = useText();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [saved, setSaved] = useState<Record<string, { before: string[]; text: string }>>({});
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const edit = sessionId ? edits[sessionId] : undefined;
  const focus = () =>
    requestAnimationFrame(() => formRef.current?.querySelector("textarea")?.focus());
  const clear = (draft: Edit) =>
    setEdits((old) => {
      if (old[draft.sessionId] !== draft) return old;
      const next = { ...old };
      delete next[draft.sessionId];
      return next;
    });
  const cancel = () => {
    if (edit && !inFlight.current) {
      const draft = edit;
      clear(draft);
      focus();
      ignoreOptional(
        call("hold_followup", {
          sessionId: draft.sessionId,
          messageId: draft.messageId,
          hold: false,
        }),
      );
    }
  };
  const save = async () => {
    if (!edit || !enabled || !edit.text.trim() || inFlight.current) return;
    const draft = edit;
    inFlight.current = true;
    setSaving(true);
    await attempt(
      async () => {
        await call("edit_followup", {
          sessionId: draft.sessionId,
          messageId: draft.messageId,
          expected: draft.expected,
          prompt: draft.text,
        });
        const savedKey = `${draft.sessionId}:${draft.messageId}`;
        setSaved((old) => ({
          ...old,
          [savedKey]: {
            before: [...new Set([...(old[savedKey]?.before ?? []), draft.expected])],
            text: draft.text,
          },
        }));
        clear(draft);
        focus();
      },
      (e) => {
        setEdits((old) =>
          old[draft.sessionId] === draft
            ? {
                ...old,
                [draft.sessionId]: {
                  ...draft,
                  error: errorMessage(
                    e,
                    t("Couldn't send the follow-up message.", "추가 메시지를 보내지 못했어요."),
                  ),
                },
              }
            : old,
        );
      },
      () => {
        inFlight.current = false;
        setSaving(false);
      },
    );
  };
  return {
    editing: !!edit,
    value: edit?.text,
    busy: saving,
    save,
    cancel,
    change: (text: string) => {
      if (edit && !inFlight.current)
        setEdits((old) => ({ ...old, [edit.sessionId]: { ...edit, text, error: undefined } }));
    },
    context: {
      saved,
      messageId: edit?.messageId,
      busy: saving || !enabled,
      begin: (session: Session, q: QueuedMessage) => {
        if (!enabled || inFlight.current || session.id !== sessionId) return;
        if (edit && edit.messageId !== q.message.id) return;
        if (edit) {
          focus();
          return;
        }
        inFlight.current = true;
        void call("hold_followup", { sessionId: session.id, messageId: q.message.id, hold: true })
          .then(() => {
            setEdits((old) => ({
              ...old,
              [session.id]: {
                sessionId: session.id,
                projectId: session.projectId,
                messageId: q.message.id,
                expected: q.message.text,
                text: q.message.text,
                files: q.message.attachments,
              },
            }));
            focus();
          })
          .catch(() => signals.workspaceChange.send())
          .finally(() => {
            inFlight.current = false;
          });
      },
    },
    header: edit ? (
      <div className="followup-composer-heading">
        <span>{t("Editing a waiting message", "대기 메시지 수정 중")}</span>
        <MessageAttachments files={edit.files} projectId={edit.projectId} />
        <ErrorLine>{edit.error}</ErrorLine>
      </div>
    ) : null,
    actions: edit ? (
      <div className="followup-edit-actions">
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={cancel}>
          {t("Cancel", "취소")}
        </Button>
        <Button type="submit" size="sm" disabled={saving || !enabled || !edit.text.trim()}>
          {saving ? t("Saving…", "저장 중…") : t("Save edit", "수정 저장")}
        </Button>
      </div>
    ) : null,
  };
}
