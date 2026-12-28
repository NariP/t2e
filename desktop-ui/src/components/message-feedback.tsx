import { CopyButton } from "@/components/copy-button";
import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage, optionalRead } from "@/lib/error-text";
import catalog from "@/lib/feedback-catalog.json";
import { call } from "@/lib/workspace";
import { normalizeFeedback, scoreReactions, toggleReaction } from "@agent-kit/chat-core/feedback";
import { Check, Copy, SmilePlus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "./ui/popover";
import "./message-feedback.css";
export type Feedback = {
  messageId: string;
  keys: string[];
  note: string;
  score: number;
  excerpt: string;
};
export function MessageFeedback({
  sessionId,
  messageId,
  text,
  feedback,
  onUpdate,
  disabled = false,
  actions,
}: {
  sessionId: string;
  messageId: string;
  text: string;
  feedback?: Feedback;
  onUpdate: (rows: Feedback[]) => void;
  disabled?: boolean;
  actions?: ReactNode;
}) {
  const t = useText();
  const choices = catalog
    .filter(({ key }) => key === "good" || key === "bad")
    .map((r) => ({ ...r, label: r.good ? t("Good", "좋아요") : t("Not good", "별로예요") }));
  const score = scoreReactions(catalog, feedback?.keys || []);
  const selected = choices.filter((r) => (r.good ? 1 : -1) === score).map((r) => r.key);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(feedback?.note || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const savedNote = feedback?.note;
  const [seenNote, setSeenNote] = useState(savedNote);
  if (seenNote !== savedNote) {
    setSeenNote(savedNote);
    setNote(savedNote || "");
  }
  async function save(keys: string[], body: string) {
    setBusy(true);
    setError("");
    return await attempt(
      async () => {
        const value = normalizeFeedback(choices, { keys, note: body });
        onUpdate(
          await call("message_feedback", {
            sessionId,
            messageId,
            value,
            expected: feedback || null,
          }),
        );
        return true;
      },
      async (e) => {
        setError(errorMessage(e, t("Couldn't save the rating.", "평가를 저장하지 못했어요.")));
        await optionalRead(async () => {
          onUpdate(await call("message_feedback", { sessionId }));
        });
        return false;
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function toggle(key: string) {
    const next = toggleReaction(choices, selected.includes(key) ? selected : [], key);
    if (await save(next.keys, note)) {
      if (next.askForCorrection) setEditing(true);
    }
  }
  return (
    <div className="message-feedback">
      <div className="message-feedback-actions">
        {choices
          .filter((r) => selected.includes(r.key))
          .map((r) => (
            <Button
              key={r.key}
              variant="outline"
              size="sm"
              disabled={disabled || busy}
              aria-label={t("Remove {label}", "{label} 취소", { label: r.label })}
              title={r.label}
              onClick={() => void toggle(r.key)}
            >
              {r.emoji}
              <span>1</span>
            </Button>
          ))}
        {!disabled && (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("Rate answer", "답변 평가")}
                title={t("Rate answer", "답변 평가")}
              >
                <SmilePlus />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              className="message-feedback-popover"
              sideOffset={6}
              collisionPadding={12}
              align="start"
              aria-label={t("Choose a rating", "평가 선택")}
            >
              <div className="message-feedback-options">
                {choices.map((r) => (
                  <Button
                    key={r.key}
                    variant={selected.includes(r.key) ? "secondary" : "ghost"}
                    size="sm"
                    aria-pressed={selected.includes(r.key)}
                    disabled={busy}
                    onClick={() => void toggle(r.key)}
                  >
                    {r.emoji} {r.label}
                  </Button>
                ))}
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setEditing(true);
                  setOpen(false);
                }}
              >
                {t("Leave feedback", "의견 남기기")}
              </Button>
              <PopoverClose asChild>
                <Button variant="outline" size="sm">
                  {t("Close", "닫기")}
                </Button>
              </PopoverClose>
            </PopoverContent>
          </Popover>
        )}
        <CopyButton
          variant="ghost"
          size="icon-xs"
          aria-label={copied ? t("Copied", "복사됨") : t("Copy answer", "답변 복사")}
          title={copied ? t("Copied", "복사됨") : t("Copy answer", "답변 복사")}
          text={text}
          onCopied={() => setCopied(true)}
          onFailure={() => setError(t("Couldn't copy.", "복사하지 못했어요."))}
        >
          {copied ? <Check /> : <Copy />}
        </CopyButton>
        {actions}
      </div>
      {feedback?.note && !editing && (
        <Button
          variant="ghost"
          size="xs"
          type="button"
          className="message-feedback-note"
          disabled={disabled}
          onClick={() => setEditing(true)}
        >
          ✍️ {feedback.note}
        </Button>
      )}
      {editing && !disabled && (
        <form
          className="message-feedback-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await save(selected, note)) setEditing(false);
          }}
        >
          <Input
            size="sm"
            aria-label={t("Feedback on how to fix the answer", "답변 수정 의견")}
            value={note}
            maxLength={2000}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("How should it be fixed?", "어떻게 고치면 좋을까요?")}
          />
          <Button size="sm" disabled={busy}>
            {t("Save", "저장")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setEditing(false);
              setNote(feedback?.note || "");
            }}
          >
            {t("Cancel", "취소")}
          </Button>
        </form>
      )}
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
