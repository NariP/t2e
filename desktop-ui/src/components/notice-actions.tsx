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
  const original = noticeLink(n.service, n.url);
  const readLabel = n.read ? "읽지 않음으로 표시" : "읽음으로 표시";
  return (
    <TooltipProvider delayDuration={250}>
      <div className="notice-card-actions">
        {original && (
          <Hint label="원문 보기">
            <Button
              asChild
              variant="outline"
              size={showOriginalLabel ? "default" : "icon-xs"}
              aria-label="원문 보기"
            >
              <a href={original} target="_blank" rel="noopener noreferrer" onClick={onOpen}>
                <ExternalLink />
                {showOriginalLabel && "원문 보기"}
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
                <Button variant="outline" size="icon-xs" aria-label="알림 더보기" disabled={busy}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="notice-action-menu" align="end" sideOffset={6}>
                <DropdownMenuItem onSelect={() => onMark({ archived: !n.archived })}>
                  {n.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}{" "}
                  {n.archived ? "보관 해제" : "보관함으로 이동"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </div>
    </TooltipProvider>
  );
}
