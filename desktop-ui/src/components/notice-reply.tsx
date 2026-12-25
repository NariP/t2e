import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { type Notice, refreshInbox } from "@/lib/inbox-store";
import { noticeCardDisplay } from "@/lib/notice-display";
import { organizationName, useOrganizations } from "@/lib/orgs";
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
function replyActionLabel(t: Text, busy: boolean, draft: Draft | null) {
  if (busy) return t("Working…", "처리 중");
  return draft ? t("Confirm and send", "확인 후 전송") : t("Review reply", "답장 검토");
}
export function NoticeReply({ notice, compact = false }: { notice: Notice; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const t = useText();
  const organizations = useOrganizations();
  const { busy, error, run: execute, setError } = useAction("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [body, setBody] = useState("");
  const display = noticeCardDisplay(notice, t);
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
          const reviewed = await call("inbox_action", {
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
        return errorMessage(e, { en: "Could not send the reply.", ko: "답장을 보내지 못했어요." });
      },
    );
  }
  return (
    <>
      {compact ? (
        <Hint label={t("Reply", "답장하기")}>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            aria-label={t("Reply", "답장하기")}
            onClick={begin}
            disabled={busy}
          >
            <MessageSquareReply />
          </Button>
        </Hint>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={begin} disabled={busy}>
          <MessageSquareReply size={14} />
          {t("Reply", "답장하기")}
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
          <DialogTitle>{t("Reply", "답장하기")}</DialogTitle>
          <DialogDescription>
            {t(
              "Replies to the original thread as {account}. Nothing is sent until you press send.",
              "{account} 계정으로 원문 스레드에 답장해요. 전송을 누르기 전에는 보내지 않아요.",
              { account: draft?.account || organizationName(notice.org, t, organizations) },
            )}
          </DialogDescription>
          <div className="notice-reply-source">
            <strong>{display.context?.sender || display.title}</strong>
            {display.context?.location && <small>{display.context.location}</small>}
            <p>{[display.title, display.body].filter(Boolean).join("\n")}</p>
            <ChatLink org={notice.org} href={notice.url}>
              <ExternalLink size={14} />
              {t("View original", "원문 보기")}
            </ChatLink>
          </div>
          {!draft && (
            <label>
              {t("Reply text", "답장 내용")}
              <Textarea
                aria-label={t("Reply text", "답장 내용")}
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
              {t("Reply sent.", "답장을 보냈어요.")}
            </output>
          )}
          {draft?.status === "needs_check" && (
            <ErrorLine>
              {t("Check the send result in the service.", "서비스에서 전송 결과를 확인해 주세요.")}
            </ErrorLine>
          )}
          <ErrorLine>{error}</ErrorLine>
          <div className="notice-todo-actions">
            <Button variant="outline" disabled={busy} onClick={close}>
              {draft?.status === "sent" ? t("Close", "닫기") : t("Cancel", "취소")}
            </Button>
            {(!draft || draft.status === "draft") && (
              <Button type="button" disabled={busy || !body.trim()} onClick={() => void send()}>
                <Send size={14} />
                {replyActionLabel(t, busy, draft)}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
