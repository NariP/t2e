import { attemptSync } from "@/lib/attempt";
import {
  type RecordSource,
  captureSourceTarget,
  clearCaptureSource,
  useCaptureRecords,
} from "@/lib/capture-records";
import { ignoreOptional } from "@/lib/error-text";
import { useInbox } from "@/lib/inbox-store";
import type { Notice } from "@/lib/inbox-store";
import {
  type NoticeAnchors,
  type TranscriptRow,
  noticeTimeline,
  readNoticeAnchors,
} from "@/lib/notice-timeline";
import { providerName } from "@/lib/providers";
import { signals } from "@/lib/signals";
import { readStored, writeStoredJson } from "@/lib/stored";
import { useWindowEvent } from "@/lib/use-event";
import { useLiveReply } from "@/lib/use-live-reply";
import { useStreamingMessages } from "@/lib/use-streaming-messages";
import { poll } from "@/lib/workspace";
import { useWorkspaceDetails } from "@/lib/workspace-store";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BotFlowsLive as BotFlowsLiveView } from "./bot-flows-live";
import { BotTaskApprovals as BotTaskApprovalsView } from "./bot-task-approvals";
import { CaptureReceipts as CaptureReceiptsView } from "./capture-receipts";
import { ChatMarkdown } from "./chat-blocks/markdown";
import { ChatProgress } from "./chat-progress";
import { MessageAttachments } from "./composer-attachments";
import { FollowupList as FollowupListView } from "./followup-controls";
import { InquiryProgress as InquiryProgressView } from "./inquiry-progress";
import { type Feedback, MessageFeedback } from "./message-feedback";
import { ReplyButton } from "./reply-quote";
import { SessionServers } from "./session-servers";
import { NoticePlatformGroup as NoticePlatformGroupView } from "./today-notices";
import "./virtual-messages.css";
import "./bots.css";
import { type BotRow, earlierChatIds, useBots, useSessionsById } from "@/lib/bots";
import type { Session } from "@/lib/workspace";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";

const BotFlowsLive = memo(BotFlowsLiveView);
const BotTaskApprovals = memo(BotTaskApprovalsView);
const CaptureReceipts = memo(CaptureReceiptsView);
const FollowupList = memo(FollowupListView);
const InquiryProgress = memo(InquiryProgressView);
const NoticePlatformGroup = memo(NoticePlatformGroupView);
type Message = Session["messages"][number];
const noNotices: Notice[] = [];
const noFeedback = () => {};
type Row = (TranscriptRow & { from?: Session }) | { key: string; divider: string };
const dayLabel = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "이전 대화" : `${d.getMonth() + 1}월 ${d.getDate()}일 대화`;
};
const MessageRow = memo(
  function MessageRow({
    message,
    projectId,
    sessionId,
    name,
    variant,
    canExecute,
    feedback,
    onFeedback,
    bot,
  }: {
    feedback?: Feedback;
    onFeedback: (rows: Feedback[]) => void;
    canExecute: boolean;
    message: Message;
    projectId: string;
    sessionId: string;
    name: string;
    variant: "desktop" | "remote";
    bot?: BotRow;
  }) {
    if (message.author === "system") {
      const cut = message.text.indexOf("\n");
      const head = cut < 0 ? message.text : message.text.slice(0, cut);
      const rest = cut < 0 ? "" : message.text.slice(cut + 1).trim();
      return (
        <>
          <output className="system-notice">{head}</output>
          {rest && (
            <div className="system-notice-body markdown">
              <ChatMarkdown
                text={rest}
                sessionId={sessionId}
                messageId={message.id}
                projectId={projectId}
                assistant
                canExecute={canExecute}
              />
            </div>
          )}
        </>
      );
    }
    const botId = message.author?.startsWith("bot:") ? message.author.slice(4) : "";
    const author = botId ? bot?.name || "봇" : name;
    return (
      <article
        className={`${variant === "remote" ? "remote-message" : "work-message"} ${message.role}${botId ? " bot-authored" : ""}`}
        aria-label={message.role === "user" ? "내 메시지" : `${author} 답변`}
      >
        {botId ? (
          <strong className="bot-author">
            <BotAvatar spec={normalizeAvatar(bot?.avatar, botId)} mood="idle" size={28} />
            {author}
          </strong>
        ) : (
          variant === "desktop" &&
          message.role !== "user" && (
            <strong>
              <img
                className="chat-avatar"
                src="/brand/t2e-face-64.webp"
                width={28}
                height={28}
                alt=""
              />
              {name}
            </strong>
          )
        )}
        <div className="markdown">
          <MessageAttachments files={message.attachments} projectId={projectId} />
          <ChatMarkdown
            text={message.text}
            sessionId={sessionId}
            messageId={message.id}
            projectId={projectId}
            assistant={message.role === "assistant"}
            canExecute={canExecute}
          />
        </div>
        {message.role === "assistant" && (
          <MessageFeedback
            sessionId={sessionId}
            messageId={message.id}
            text={message.text}
            feedback={feedback}
            onUpdate={onFeedback}
            disabled={!canExecute}
            actions={
              variant === "desktop" &&
              canExecute && (
                <ReplyButton
                  sessionId={sessionId}
                  messageId={message.id}
                  author={author}
                  text={message.text}
                />
              )
            }
          />
        )}
        {message.role === "user" && variant === "desktop" && canExecute && (
          <div className="message-reply">
            <ReplyButton
              sessionId={sessionId}
              messageId={message.id}
              author="나"
              text={message.text}
            />
          </div>
        )}
      </article>
    );
  },
  (a, b) =>
    a.bot === b.bot &&
    a.message.author === b.message.author &&
    a.feedback === b.feedback &&
    a.onFeedback === b.onFeedback &&
    a.canExecute === b.canExecute &&
    a.sessionId === b.sessionId &&
    a.projectId === b.projectId &&
    a.name === b.name &&
    a.variant === b.variant &&
    a.message.id === b.message.id &&
    a.message.text === b.message.text &&
    a.message.role === b.message.role &&
    JSON.stringify(a.message.attachments) === JSON.stringify(b.message.attachments),
);

function scrollToCaptureSource(
  rows: Row[],
  sessionId: string,
  virtual: {
    scrollToIndex: (
      index: number,
      options?: { align?: "auto" | "start" | "center" | "end" },
    ) => void;
  },
) {
  const target = captureSourceTarget();
  if (!target || target.sessionId !== sessionId) return;
  const index = rows.findIndex(
    (r) => "message" in r && !r.from && r.message.id === target.messageId,
  );
  if (index >= 0) {
    virtual.scrollToIndex(index, { align: "center" });
    clearCaptureSource();
  }
}

const LoadedVirtualMessages = memo(function LoadedVirtualMessages({
  session,
  projectId,
  name,
  scrollRef,
  variant = "desktop",
  canExecute = true,
  beforeReply,
  notices = noNotices,
}: {
  notices?: Notice[];
  beforeReply?: ReactNode;
  canExecute?: boolean;
  variant?: "desktop" | "remote";
  session: Session;
  projectId: string;
  name: string;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  "use no memo";
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const reloadFeedback = useRef(() => {});
  useEffect(() => {
    let disposed = false;
    setFeedback([]);
    const load = () => {
      ignoreOptional(
        poll<Feedback[]>("message_feedback", { sessionId: session.id }).then((rows) => {
          if (!disposed) setFeedback(rows);
        }),
      );
    };
    load();
    reloadFeedback.current = load;
    return () => {
      disposed = true;
    };
  }, [session.id]);
  useWindowEvent("focus", () => reloadFeedback.current());
  const captures = useCaptureRecords();
  const bots = useBots();
  const botOf = (m: Message) => {
    const author = m.author;
    return author?.startsWith("bot:") ? bots.find((b) => b.id === author.slice(4)) : undefined;
  };
  const messages = useStreamingMessages(
    useLiveReply(session, scrollRef),
    session.status === "running" && !session.summaryOnly,
  );
  const replyName = (index: number) => {
    if (name !== "Claude Code" && name !== "Codex") return name;
    const change = session.settingsHistory?.find(
      (h) =>
        h.event === "provider_switch" && h.messageCount !== undefined && index < h.messageCount,
    );
    const p = change?.from ?? session.provider;
    return providerName(p, true);
  };
  const lastUser = messages.reduce((last, m, i) => (m.role === "user" ? i : last), -1);
  const replyIndex = messages.findIndex((m, i) => i > lastUser && m.role === "assistant");
  const list = useRef<HTMLDivElement>(null);
  const [measuredMargin, setMargin] = useState<number | null>(null);
  const margin = measuredMargin ?? 0;
  useEffect(() => {
    const element = list.current;
    const scroll = scrollRef.current;
    if (!element || !scroll) return;
    const update = () =>
      setMargin(
        element.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop,
      );
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    if (element.parentElement) observer.observe(element.parentElement);
    return () => observer.disconnect();
  }, [scrollRef]);
  const { state: inboxState } = useInbox("all");
  const noticeLookup = useMemo(
    () =>
      session.kind === "bot-chat"
        ? new Map<string, Notice>(inboxState.items.map((n: Notice) => [n.id, n]))
        : undefined,
    [session.kind, inboxState.items],
  );
  const anchorKey = `t2e.notice-arrivals:v2:${session.id}`;
  const anchors = useRef<NoticeAnchors>({});
  const loadedAnchorKey = useRef("");
  const currentTimeline = useMemo(() => {
    if (loadedAnchorKey.current !== anchorKey) {
      loadedAnchorKey.current = anchorKey;
      attemptSync(
        () => {
          anchors.current = readNoticeAnchors(JSON.parse(readStored(anchorKey) || "{}"));
        },
        () => {
          anchors.current = {};
        },
      );
    }
    const timeline = noticeTimeline(messages, notices, anchors.current, noticeLookup);
    if (!session.summaryOnly) anchors.current = timeline.anchors;
    return timeline;
  }, [messages, notices, session.summaryOnly, anchorKey, noticeLookup]);
  const earlierIds = useMemo(
    () => (session.kind === "bot-chat" ? earlierChatIds(bots, session.id) : []),
    [bots, session.kind, session.id],
  );
  const earlierSessions = useSessionsById(earlierIds);
  const earlier = useMemo(
    () => earlierSessions.filter((s) => !s.summaryOnly && s.messages.length > 0),
    [earlierSessions],
  );
  const rows = useMemo<Row[]>(() => {
    if (!earlier.length) return currentTimeline.rows;
    const before = earlier.flatMap((s) => [
      { key: `day:${s.id}`, divider: dayLabel(s.updatedAt) },
      ...noticeTimeline(s.messages, [], {}, noticeLookup).rows.map((r) => ({
        ...r,
        key: `${s.id}:${r.key}`,
        from: s,
      })),
    ]);
    return [...before, { key: "day:now", divider: "지금 이어지는 대화" }, ...currentTimeline.rows];
  }, [earlier, currentTimeline.rows, noticeLookup]);
  useEffect(() => {
    if (!session.summaryOnly) writeStoredJson(anchorKey, currentTimeline.anchors);
  }, [anchorKey, currentTimeline.anchors, session.summaryOnly]);
  const getItemKey = useCallback((index: number) => rows[index]?.key ?? index, [rows]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 180,
    getItemKey,
    overscan: 3,
    scrollMargin: margin,
    anchorTo: "end",
    followOnAppend: "auto",
  });
  useEffect(() => {
    scrollToCaptureSource(rows, session.id, virtual);
  }, [rows, session.id, virtual]);
  signals.captureSource.useOn(() => scrollToCaptureSource(rows, session.id, virtual));
  const thinking = session.status === "running" && messages.at(-1)?.role === "user";
  return (
    <>
      <div
        ref={list}
        className="virtual-messages"
        style={{ height: virtual.getTotalSize() }}
        data-message-count={messages.length}
      >
        {virtual.getVirtualItems().map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          return (
            <div
              key={item.key}
              ref={virtual.measureElement}
              data-index={item.index}
              className={
                "message" in row &&
                !row.from &&
                session.status === "running" &&
                row.index === messages.length - 1 &&
                row.message.role === "assistant"
                  ? "virtual-message is-streaming"
                  : "virtual-message"
              }
              style={{ transform: `translateY(${item.start - margin}px)` }}
            >
              {"divider" in row ? (
                <p className="transcript-day">
                  <span>{row.divider}</span>
                </p>
              ) : "group" in row ? (
                <NoticePlatformGroup group={row.group} readOnly={!canExecute} chronological />
              ) : row.from ? (
                <MessageRow
                  bot={botOf(row.message)}
                  onFeedback={noFeedback}
                  sessionId={row.from.id}
                  message={row.message}
                  projectId={row.from.projectId}
                  name={name}
                  variant={variant}
                  canExecute={canExecute}
                />
              ) : (
                <>
                  {row.index === replyIndex && beforeReply}
                  <MessageRow
                    bot={botOf(row.message)}
                    feedback={feedback.find((f) => f.messageId === row.message.id)}
                    onFeedback={setFeedback}
                    sessionId={session.id}
                    message={row.message}
                    projectId={projectId}
                    name={replyName(row.index)}
                    variant={variant}
                    canExecute={canExecute}
                  />
                  {row.message.role === "user" && (
                    <CaptureReceipts
                      entries={captures.entries}
                      routines={captures.routines}
                      sessionId={session.id}
                      messageId={row.message.id}
                      activities={session.activities}
                      running={session.status === "running" && row.index === lastUser}
                      readOnly={!canExecute}
                    />
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
      {replyIndex < 0 && beforeReply}
      <InquiryProgress sessionId={session.id} />
      {session.kind === "bot-chat" && (
        <>
          <BotFlowsLive sessionId={session.id} />
          <BotTaskApprovals sessionId={session.id} canExecute={canExecute} />
        </>
      )}
      {thinking && (
        <div className="reply-thinking">
          <ChatProgress>
            {session.status === "queued"
              ? "동시에 돌릴 수 있는 수가 차서 순서를 기다리는 중이에요…"
              : thinkingLabel(messages.at(-1))}
          </ChatProgress>
        </div>
      )}
      <FollowupList session={session} canExecute={canExecute} variant={variant} />
    </>
  );
});

function thinkingLabel(last?: { internal?: boolean; text: string }) {
  if (last?.internal && /^\[봇 보고\]/.test(last.text)) {
    const n = /맡긴 일 (\d+)건/.exec(last.text)?.[1];
    return `task${n && n !== "1" ? ` ${n}개` : ""}가 끝났어요. 결과를 정리하는 중…`;
  }
  if (last?.internal && /^\[맡긴 알림\]/.test(last.text))
    return "새 알림을 읽고 할 일을 정리하는 중…";
  return "생각 중…";
}
export function useTranscriptFollow(
  scrollRef: RefObject<HTMLDivElement | null>,
  stickRef: RefObject<boolean>,
  identity: string,
  revision: unknown,
) {
  const jumpingTo = (id: string) => {
    const target = captureSourceTarget();
    return !!target && id.includes(target.sessionId);
  };
  const [mark, setMark] = useState<{ identity: string; away: boolean } | null>(null);
  const away = mark?.identity === identity ? mark.away : jumpingTo(identity);
  const setAway = useCallback((value: boolean) => setMark({ identity, away: value }), [identity]);
  const lastIdentity = useRef(identity);
  const lastRevision = useRef(revision);
  const latest = useCallback(() => {
    stickRef.current = true;
    setAway(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scrollRef, stickRef, setAway]);
  signals.captureSource.useOn((detail) => {
    const target = detail as RecordSource | undefined;
    if (target && identity.includes(target.sessionId)) {
      stickRef.current = false;
      setAway(true);
    }
  });
  const jumpingNow = useEffectEvent(jumpingTo);
  useLayoutEffect(() => {
    if (jumpingNow(identity)) {
      lastIdentity.current = identity;
      lastRevision.current = revision;
      stickRef.current = false;
      return;
    }
    if (lastIdentity.current !== identity) {
      lastIdentity.current = identity;
      stickRef.current = true;
    }
    lastRevision.current = revision;
    if (!stickRef.current) return;
    const frame = requestAnimationFrame(latest);
    return () => cancelAnimationFrame(frame);
  }, [identity, revision, latest, stickRef]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !identity) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (stickRef.current) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(latest);
      }
    });
    for (const child of el.children) observer.observe(child);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [identity, latest, scrollRef, stickRef]);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setAway(!stickRef.current);
  };
  return { away, latest, onScroll };
}

export const VirtualMessages = memo(function VirtualMessages(
  props: React.ComponentProps<typeof LoadedVirtualMessages>,
) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = props.scrollRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setVisible(entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [props.scrollRef]);
  const bots = useBots();
  const earlier = props.session.kind === "bot-chat" ? earlierChatIds(bots, props.session.id) : [];
  useWorkspaceDetails(props.variant === "remote" || !visible ? [] : [props.session.id, ...earlier]);
  return (
    <>
      <SessionServers
        sessionId={props.session.id}
        active={visible || props.variant === "remote"}
        canExecute={props.canExecute !== false}
      />
      {props.session.summaryOnly && (
        <output data-block="div" className="muted">
          {props.session.messages.length ? "이전 대화 불러오는 중…" : "대화 불러오는 중…"}
        </output>
      )}
      <LoadedVirtualMessages {...props} />
    </>
  );
});
