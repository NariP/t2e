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
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label="이 메시지에 답글"
      title="답글"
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
export function ReplyChip({ sessionId, quote }: { sessionId: string; quote: Quote }) {
  return (
    <output data-block="div" className="reply-chip">
      <Reply size={14} aria-hidden="true" />
      <span>
        <b>{quote.author}</b>
        {quote.task ? "에 답하기" : "에게 답글"}
      </span>
      <q>{quote.text}</q>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="답글 취소"
        onClick={() => setQuote(sessionId, null)}
      >
        <X />
      </Button>
    </output>
  );
}
