import { useText } from "@/features/organizations/language";
import { noticeLink } from "@/lib/inbox-notice-map";
import type { Notice } from "@/lib/inbox-store";
import {
  Archive,
  ArchiveRestore,
  ExternalLink,
  Mail,
  MailOpen,
  MoreHorizontal,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import "./notice-service.css";

export function Hint({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent className="notice-brand-tooltip" side="top" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
export function NoticeActions({
  notice: n,
  busy = false,
  readOnly = false,
  showOriginalLabel = false,
  extra,
  onOpen,
  onMark,
}: {
  notice: Notice;
  busy?: boolean;
  readOnly?: boolean;
  showOriginalLabel?: boolean;
  extra?: ReactNode;
  onOpen: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  onMark: (change: { read?: boolean; archived?: boolean }) => void;
}) {
  const t = useText();
  const original = noticeLink(n.service, n.url);
  const readLabel = n.read
    ? t("Mark as unread", "읽지 않음으로 표시")
    : t("Mark as read", "읽음으로 표시");
  const originalLabel = t("View original", "원문 보기");
  return (
    <TooltipProvider delayDuration={250}>
      <div className="notice-card-actions">
        {original && (
          <Hint label={originalLabel}>
            <Button
              asChild
              variant="outline"
              size={showOriginalLabel ? "default" : "icon-xs"}
              aria-label={originalLabel}
            >
              <a href={original} target="_blank" rel="noopener noreferrer" onClick={onOpen}>
                <ExternalLink />
                {showOriginalLabel && originalLabel}
              </a>
            </Button>
          </Hint>
        )}
        {!readOnly && (
          <>
            {extra}
            <Hint label={readLabel}>
              <Button
                variant="outline"
                size="icon-xs"
                aria-label={readLabel}
                aria-pressed={n.read}
                disabled={busy}
                onClick={() => onMark({ read: !n.read })}
              >
                {n.read ? <MailOpen /> : <Mail />}
              </Button>
            </Hint>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="icon-xs"
                  aria-label={t("More notification actions", "알림 더보기")}
                  disabled={busy}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="notice-action-menu" align="end" sideOffset={6}>
                <DropdownMenuItem onSelect={() => onMark({ archived: !n.archived })}>
                  {n.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}{" "}
                  {n.archived
                    ? t("Unarchive", "보관 해제")
                    : t("Move to archive", "보관함으로 이동")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </div>
    </TooltipProvider>
  );
}
