import { useText } from "@/features/organizations/language";
import { type Quote, quoteText, setQuote } from "@/lib/reply-quote";
import { Reply, X } from "lucide-react";
import { Button } from "./ui/button";
import "./reply-quote.css";
export function ReplyButton({
  sessionId,
  messageId,
  author,
  text,
}: { sessionId: string; messageId: string; author: string; text: string }) {
  const t = useText();
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={t("Reply to this message", "이 메시지에 답글")}
      title={t("Reply", "답글")}
      onClick={(e) => {
        const selection = window.getSelection();
        const article = e.currentTarget.closest("article");
        const inside =
          !!selection &&
          !selection.isCollapsed &&
          !!article &&
          article.contains(selection.anchorNode) &&
          article.contains(selection.focusNode);
        setQuote(sessionId, {
          messageId,
          author,
          text: quoteText(text, inside ? selection.toString() : ""),
        });
      }}
    >
      <Reply />
    </Button>
  );
}
function ReplyTarget({ task, author }: { task: boolean; author: string }) {
  const t = useText();
  const sentence = task
    ? t("Answering {author}", "{author}에 답하기")
    : t("Replying to {author}", "{author}에게 답글");
  const [before, after] = sentence.split("{author}");
  return (
    <>
      {before}
      <b>{author}</b>
      {after}
    </>
  );
}
export function ReplyChip({ sessionId, quote }: { sessionId: string; quote: Quote }) {
  const t = useText();
  return (
    <output data-block="div" className="reply-chip">
      <Reply size={14} aria-hidden="true" />
      <span>
        <ReplyTarget task={!!quote.task} author={quote.author} />
      </span>
      <q>{quote.text}</q>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t("Cancel reply", "답글 취소")}
        onClick={() => setQuote(sessionId, null)}
      >
        <X />
      </Button>
    </output>
  );
}
