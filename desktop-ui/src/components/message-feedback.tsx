import { ErrorLine } from "@/components/ui/error-line";
import { attempt } from "@/lib/attempt";
import { errorMessage, optionalRead } from "@/lib/error-text";
import catalog from "@/lib/feedback-catalog.json";
import { call } from "@/lib/workspace";
import {
  normalizeFeedback,
  selectedReactions,
  toggleReaction,
} from "@agent-kit/chat-core/feedback";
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
        const value = normalizeFeedback(catalog, { keys, note: body });
        onUpdate(
          await call<Feedback[]>("message_feedback", {
            sessionId,
            messageId,
            value,
            expected: feedback || null,
          }),
        );
        return true;
      },
      async (e) => {
        setError(errorMessage(e, "평가를 저장하지 못했어요."));
        await optionalRead(async () => {
          onUpdate(await call<Feedback[]>("message_feedback", { sessionId }));
        });
        return false;
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function toggle(key: string) {
    const next = toggleReaction(catalog, feedback?.keys || [], key);
    if (await save(next.keys, note)) {
      if (next.askForCorrection) setEditing(true);
    }
  }
  return (
    <div className="message-feedback">
      <div className="message-feedback-actions">
        {selectedReactions(catalog, feedback?.keys || []).map((r) => (
          <Button
            key={r.key}
            variant="outline"
            size="sm"
            disabled={disabled || busy}
            aria-label={`${r.label} 취소`}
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
              <Button variant="ghost" size="icon-xs" aria-label="답변 평가" title="답변 평가">
                <SmilePlus />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              className="message-feedback-popover"
              sideOffset={6}
              collisionPadding={12}
              align="start"
              aria-label="여러 반응 선택"
            >
              <div className="message-feedback-options">
                {catalog.map((r) => (
                  <Button
                    key={r.key}
                    variant={feedback?.keys.includes(r.key) ? "secondary" : "ghost"}
                    size="sm"
                    aria-pressed={feedback?.keys.includes(r.key) || false}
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
                의견 남기기
              </Button>
              <PopoverClose asChild>
                <Button variant="outline" size="sm">
                  닫기
                </Button>
              </PopoverClose>
            </PopoverContent>
          </Popover>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={copied ? "복사됨" : "답변 복사"}
          title={copied ? "복사됨" : "답변 복사"}
          onClick={async () => {
            await attempt(
              async () => {
                await navigator.clipboard.writeText(text);
                setCopied(true);
              },
              () => {
                setError("복사하지 못했어요.");
              },
            );
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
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
            if (await save(feedback?.keys || [], note)) setEditing(false);
          }}
        >
          <Input
            size="sm"
            aria-label="답변 수정 의견"
            value={note}
            maxLength={2000}
            onChange={(e) => setNote(e.target.value)}
            placeholder="어떻게 고치면 좋을까요?"
          />
          <Button size="sm" disabled={busy}>
            저장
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
            취소
          </Button>
        </form>
      )}
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
