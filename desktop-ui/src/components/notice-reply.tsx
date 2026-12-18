import { ErrorLine } from "@/components/ui/error-line";
import { errorMessage } from "@/lib/error-text";
import { type Notice, refreshInbox } from "@/lib/inbox-store";
import { noticeCardDisplay } from "@/lib/notice-display";
import { OrganizationName } from "@/lib/orgs";
import { useAction } from "@/lib/use-action";
import { call } from "@/lib/workspace";
import { Check, ExternalLink, MessageSquareReply, Send } from "lucide-react";
import { useState } from "react";
import { ChatLink } from "./chat-link";
import { Hint } from "./notice-actions";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { Textarea } from "./ui/input";
import "./notice-todo.css";
type Draft = {
  target: string;
  ticket: string;
  account: string;
  body: string;
  status: "draft" | "sent" | "needs_check" | "rejected";
  url: string;
  error?: string;
};
function replyActionLabel(busy: boolean, draft: Draft | null) {
  if (busy) return "처리 중";
  return draft ? "확인 후 전송" : "답장 검토";
}
export function NoticeReply({ notice, compact = false }: { notice: Notice; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run: execute, setError } = useAction("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [body, setBody] = useState("");
  const display = noticeCardDisplay(notice);
  if (!["slack", "notion", "figma"].includes(notice.service)) return null;
  function close() {
    setOpen(false);
    if (draft?.status === "sent") void refreshInbox();
  }
  function begin() {
    setError("");
    setOpen(true);
    setBody("");
    setDraft(null);
  }
  async function send() {
    if (!body.trim() || busy) return;
    await execute(
      async () => {
        if (!draft) {
          const reviewed = await call<{
            ticket: string;
            source: string;
            body: string;
            target: string;
          }>("inbox_action", {
            request: {
              kind: "draftReply",
              organization: notice.org,
              id: Number(notice.id),
              text: body,
            },
          });
          setDraft({
            ticket: reviewed.ticket,
            account: reviewed.source,
            body: reviewed.body,
            url: notice.url,
            status: "draft",
            target: reviewed.target,
          });
        } else {
          await call("inbox_reply", { organization: notice.org, ticket: draft.ticket });
          setDraft({ ...draft, status: "sent" });
        }
      },
      (e) => {
        if (draft) setDraft({ ...draft, status: "needs_check" });
        return errorMessage(e, "답장을 보내지 못했어요.");
      },
    );
  }
  return (
    <>
      {compact ? (
        <Hint label="답장하기">
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            aria-label="답장하기"
            onClick={begin}
            disabled={busy}
          >
            <MessageSquareReply />
          </Button>
        </Hint>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={begin} disabled={busy}>
          <MessageSquareReply size={14} />
          답장하기
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (busy) return;
          if (value) setOpen(true);
          else close();
        }}
      >
        <DialogContent className="notice-todo-dialog notice-reply-dialog">
          <DialogTitle>답장하기</DialogTitle>
          <DialogDescription>
            {draft?.account || <OrganizationName id={notice.org} />} 계정으로 원문 스레드에
            답장해요. 전송을 누르기 전에는 보내지 않아요.
          </DialogDescription>
          <div className="notice-reply-source">
            <strong>{display.context?.sender || display.title}</strong>
            {display.context?.location && <small>{display.context.location}</small>}
            <p>{[display.title, display.body].filter(Boolean).join("\n")}</p>
            <ChatLink org={notice.org} href={notice.url}>
              <ExternalLink size={14} />
              원문 보기
            </ChatLink>
          </div>
          {!draft && (
            <label>
              답장 내용
              <Textarea
                aria-label="답장 내용"
                value={body}
                maxLength={2000}
                disabled={busy}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
          )}
          {draft?.status === "draft" && (
            <div>
              <strong>
                {draft.account} · {draft.target}
              </strong>
              <p>{draft.body}</p>
            </div>
          )}
          {draft?.status === "sent" && (
            <output>
              <Check size={14} />
              답장을 보냈어요.
            </output>
          )}
          {draft?.status === "needs_check" && (
            <ErrorLine>서비스에서 전송 결과를 확인해 주세요.</ErrorLine>
          )}
          <ErrorLine>{error}</ErrorLine>
          <div className="notice-todo-actions">
            <Button variant="outline" disabled={busy} onClick={close}>
              {draft?.status === "sent" ? "닫기" : "취소"}
            </Button>
            {(!draft || draft.status === "draft") && (
              <Button type="button" disabled={busy || !body.trim()} onClick={() => void send()}>
                <Send size={14} />
                {replyActionLabel(busy, draft)}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
