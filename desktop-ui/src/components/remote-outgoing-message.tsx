import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import type { Provider } from "@/lib/providers";
import type { PermissionMode } from "@/lib/workspace";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChatLink } from "./chat-link";
import { AttachmentChip, type DraftAttachment } from "./composer-attachments";
import { Button } from "./ui/button";

export type Outgoing = {
  delivery?: "queue" | "now";
  clientMessageId: string;
  projectId: string;
  sessionId: string;
  acceptedId?: string;
  manualRunner?: boolean;
  provider: Provider;
  permissionMode: PermissionMode;
  model: string;
  effort: string;
  prompt: string;
  files: DraftAttachment[];
  phase: "sending" | "accepted" | "failed";
  error?: string;
  rejected?: boolean;
};

export function RemoteOutgoingMessage({
  item,
  canRetry,
  canEdit,
  onRetry,
  onEdit,
  onDismiss,
}: {
  item: Outgoing;
  canRetry: boolean;
  canEdit: boolean;
  onRetry: () => void;
  onEdit: () => void;
  onDismiss: () => void;
}) {
  const t = useText();
  return (
    <div className="remote-outgoing">
      <article
        className="work-message user"
        data-submitted-message=""
        aria-label={t("My message", "내 메시지")}
      >
        <div className="markdown">
          {item.files.length > 0 && (
            <div className="composer-attachments sent-attachments">
              {item.files.map((f) => (
                <AttachmentChip
                  key={f.id}
                  name={f.name}
                  image={f.dataUrl.startsWith("data:image/") ? f.dataUrl : undefined}
                />
              ))}
            </div>
          )}
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ChatLink }}>
            {item.prompt || t("Check the attached files.", "첨부 파일을 확인해 주세요.")}
          </ReactMarkdown>
        </div>
      </article>
      {item.phase === "failed" && <ErrorLine>{item.error}</ErrorLine>}
      {item.phase === "failed" && (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button variant="outline" size="xs" type="button" disabled={!canRetry} onClick={onRetry}>
            {t("Send again", "다시 보내기")}
          </Button>
          <Button variant="ghost" size="xs" type="button" disabled={!canEdit} onClick={onEdit}>
            {t("Back to input", "입력창으로")}
          </Button>
          <Button variant="ghost" size="xs" type="button" disabled={!canRetry} onClick={onDismiss}>
            {t("Cancel sending", "전송 취소")}
          </Button>
        </div>
      )}
    </div>
  );
}
