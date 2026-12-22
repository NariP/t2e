import type { Notice } from "@/lib/inbox-store";
import { CaptureShortcuts } from "./capture-receipts";
const emptyNotices: Notice[] = [];
import { useSessionGit } from "@/lib/session-git";
import type { Session } from "@/lib/workspace";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { DecisionRenderer, type RenderPendingDecision } from "./inline-decisions";
import { LatestMessageButton } from "./latest-message-button";
import { SessionGitLine } from "./session-git-line";
import { NoticeGroups, useTodayNotices } from "./today-notices";
import { VirtualMessages, useTranscriptFollow } from "./virtual-messages";

export function RemoteTranscript({
  session,
  projectId,
  name,
  children,
  beforeReply,
  outgoingId,
  canExecute,
  today = false,
  top,
  renderDecision,
}: {
  renderDecision?: RenderPendingDecision;
  top?: ReactNode;
  today?: boolean;
  canExecute: boolean;
  outgoingId?: string;
  session?: Session;
  projectId: string;
  name: string;
  children?: ReactNode;
  beforeReply?: ReactNode;
}) {
  const allNotices = useTodayNotices();
  const notices = today ? allNotices : emptyNotices;
  const hasRepo = !!session && !today && session.kind !== "bot-chat";
  const git = useSessionGit(
    hasRepo ? [session.id] : [],
    hasRepo ? `${session.status}|${session.activities.length}` : "",
  );
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const follow = useTranscriptFollow(scroll, stick, `${projectId}:${session?.id ?? ""}`, session);
  const { latest } = follow;
  useLayoutEffect(() => {
    if (outgoingId) latest();
  }, [outgoingId, latest]);
  return (
    <div className="remote-transcript">
      <div
        ref={scroll}
        className="remote-messages"
        onScroll={follow.onScroll}
        aria-label="대화 내용"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 스크롤 영역은 키보드로 스크롤하려면 포커스를 받아야 한다
        tabIndex={0}
      >
        <div className="remote-transcript-content">
          {top}
          {session && <SessionGitLine git={git[session.id]} />}
          {today && <CaptureShortcuts readOnly={!canExecute} />}
          {session && (
            <DecisionRenderer value={renderDecision}>
              <VirtualMessages
                canExecute={canExecute}
                session={session}
                projectId={projectId}
                name={name}
                scrollRef={scroll}
                variant="remote"
                beforeReply={beforeReply}
                notices={notices}
              />
            </DecisionRenderer>
          )}
          {!session && <NoticeGroups notices={notices} readOnly={!canExecute} />}
          <div className="remote-transcript-status" aria-live="polite">
            {children}
          </div>
        </div>
      </div>
      {follow.away && <LatestMessageButton className="remote-latest" onClick={follow.latest} />}
    </div>
  );
}
