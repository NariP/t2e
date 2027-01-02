import { type Text, useText } from "@/features/organizations/language";
import { attemptSync } from "@/lib/attempt";
import { captureSourceTarget, clearCaptureSource, useCaptureRecords } from "@/lib/capture-records";
import { ignoreOptional } from "@/lib/error-text";
import { type Notice, useInbox } from "@/lib/inbox-store";
import { isLiveId } from "@/lib/live-reply";
import { estimateRowHeight } from "@/lib/message-height";
import { modelLabel } from "@/lib/model-tiers";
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
import { useStopping } from "@/lib/use-stopping";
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
  useMemo,
  useRef,
  useState,
} from "react";
import { CaptureReceipts as CaptureReceiptsView } from "./capture-receipts";
import { ChatMarkdown } from "./chat-blocks/markdown";
import { ChatProgress } from "./chat-progress";
import { MessageAttachments } from "./composer-attachments";
import { CompactionNotice as CompactionNoticeView } from "./context-indicator";
import { FollowupList as FollowupListView } from "./followup-controls";
import { DecisionSlot, useDecisionEntries } from "./inline-decisions";
import { InquiryProgress as InquiryProgressView } from "./inquiry-progress";
import { type Feedback, MessageFeedback } from "./message-feedback";
import { ReplyButton } from "./reply-quote";
import { SessionServers } from "./session-servers";
import { TaskResults, waitingLabel } from "./task-results";
import { NoticePlatformGroup as NoticePlatformGroupView } from "./today-notices";
import "./virtual-messages.css";
import "./bots.css";
import { type BotRow, earlierChatIds, useBots, useSessionsById } from "@/lib/bots";
import { isFirstLoad } from "@/lib/chat-loading";
import { type DecisionEntry, placeDecisions } from "@/lib/decision-timeline";
import type { Session } from "@/lib/workspace";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";

const CaptureReceipts = memo(CaptureReceiptsView);
const CompactionNotice = memo(CompactionNoticeView);
const FollowupList = memo(FollowupListView);
const InquiryProgress = memo(InquiryProgressView);
const NoticePlatformGroup = memo(NoticePlatformGroupView);
type Message = Session["messages"][number];
const noNotices: Notice[] = [];
const noFeedback = () => {};
type Row =
  | (TranscriptRow & { from?: Session })
  | { key: string; divider: string }
  | { key: string; decision: DecisionEntry };
const rowMessageId = (row: Row) => ("message" in row ? row.message.id : undefined);
const dayLabel = (t: Text, iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return t("Earlier chat", "이전 대화");
  return t("Chat on {month}/{day}", "{month}월 {day}일 대화", {
    month: d.getMonth() + 1,
    day: d.getDate(),
  });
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
    const t = useText();
    const isNextNotice =
      message.role === "system" && /^[^\n]+\n```t2e-next\n[^\n]+\n```$/u.test(message.text);
    if (message.author === "system" || isNextNotice) {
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
    const author = botId ? bot?.name || t("Bot", "봇") : name;
    return (
      <article
        className={`work-message ${message.role}${botId ? " bot-authored" : ""}`}
        aria-label={
          message.role === "user"
            ? t("My message", "내 메시지")
            : t("Answer from {author}", "{author} 답변", { author })
        }
      >
        {botId ? (
          <strong className="bot-author">
            <BotAvatar spec={normalizeAvatar(bot?.avatar, botId)} mood="idle" size={28} />
            {author}
          </strong>
        ) : (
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
          <TaskResults reports={message.reports} />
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
              author={t("me", "나")}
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
    a.message.reports === b.message.reports &&
    a.message.role === b.message.role &&
    JSON.stringify(a.message.attachments) === JSON.stringify(b.message.attachments),
);

const ACTIVE = ["running", "waiting", "queued"];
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
  const t = useText();
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const reloadFeedback = useRef(() => {});
  useEffect(() => {
    let disposed = false;
    setFeedback([]);
    const load = () => {
      ignoreOptional(
        poll("message_feedback", { sessionId: session.id }).then((rows) => {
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
  const replyName = (message: Message, index: number) => {
    const ran = isLiveId(message.id) ? session.runModel : message.model;
    if (ran && message.role === "assistant") return modelLabel(ran, t);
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
  const persisted = useRef<NoticeAnchors | null>(null);
  const loadedAnchorKey = useRef("");
  const currentTimeline = useMemo(() => {
    if (loadedAnchorKey.current !== anchorKey) {
      loadedAnchorKey.current = anchorKey;
      anchors.current = attemptSync(
        () => readNoticeAnchors(JSON.parse(readStored(anchorKey) || "{}")),
        () => ({}),
      );
      persisted.current = anchors.current;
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
  const decisions = useDecisionEntries(session);
  const currentRows = useMemo<Row[]>(
    () =>
      placeDecisions<Row>(currentTimeline.rows, rowMessageId, decisions.entries, (decision) => ({
        key: decision.key,
        decision,
      })),
    [currentTimeline.rows, decisions.entries],
  );
  const rows = useMemo<Row[]>(() => {
    if (!earlier.length) return currentRows;
    const before = earlier.flatMap((s) => [
      { key: `day:${s.id}`, divider: dayLabel(t, s.updatedAt) },
      ...noticeTimeline(s.messages, [], {}, noticeLookup).rows.map((r) => ({
        ...r,
        key: `${s.id}:${r.key}`,
        from: s,
      })),
    ]);
    return [
      ...before,
      { key: "day:now", divider: t("Continuing now", "지금 이어지는 대화") },
      ...currentRows,
    ];
  }, [earlier, currentRows, noticeLookup, t]);
  useEffect(() => {
    if (session.summaryOnly || persisted.current === currentTimeline.anchors) return;
    writeStoredJson(anchorKey, currentTimeline.anchors);
    persisted.current = currentTimeline.anchors;
  }, [anchorKey, currentTimeline.anchors, session.summaryOnly]);
  const getItemKey = useCallback((index: number) => rows[index]?.key ?? index, [rows]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => estimateRowHeight(rows[index], scrollRef.current),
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
  const thinking =
    session.reporting || (session.status === "running" && messages.at(-1)?.role === "user");
  const isStopping = useStopping(session.id, ACTIVE.includes(session.status));
  function renderRow(row: Row) {
    if ("divider" in row)
      return (
        <p className="transcript-day">
          <span>{row.divider}</span>
        </p>
      );
    if ("decision" in row)
      return <DecisionSlot entry={row.decision} from={decisions.origin(row.decision.sessionId)} />;
    if ("group" in row)
      return <NoticePlatformGroup group={row.group} readOnly={!canExecute} chronological />;
    if (row.from)
      return (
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
      );
    return (
      <>
        {row.index === replyIndex && beforeReply}
        <MessageRow
          bot={botOf(row.message)}
          feedback={feedback.find((f) => f.messageId === row.message.id)}
          onFeedback={setFeedback}
          sessionId={session.id}
          message={row.message}
          projectId={projectId}
          name={replyName(row.message, row.index)}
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
    );
  }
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
          const isStreaming =
            "message" in row &&
            !row.from &&
            session.status === "running" &&
            row.index === messages.length - 1 &&
            row.message.role === "assistant";
          return (
            <div
              key={item.key}
              ref={virtual.measureElement}
              data-index={item.index}
              className={isStreaming ? "virtual-message is-streaming" : "virtual-message"}
              style={{ transform: `translateY(${item.start - margin}px)` }}
            >
              {renderRow(row)}
            </div>
          );
        })}
      </div>
      {replyIndex < 0 && beforeReply}
      <InquiryProgress sessionId={session.id} />
      {(thinking || isStopping) && (
        <div className="reply-thinking">
          <ChatProgress>
            {isStopping ? t("Stopping…", "중단하는 중…") : waitingLabel(session, messages.at(-1))}
          </ChatProgress>
        </div>
      )}
      <CompactionNotice session={session} />
      <FollowupList session={session} canExecute={canExecute} variant={variant} />
    </>
  );
});

export { useTranscriptFollow } from "@/lib/reading-positions";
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
  const firstLoad = isFirstLoad(props.session);
  const t = useText();
  return (
    <>
      <SessionServers
        sessionId={props.session.id}
        active={visible || props.variant === "remote"}
        canExecute={props.canExecute !== false}
      />
      {props.session.summaryOnly && !firstLoad && (
        <output data-block="div" className="muted">
          {t("Loading earlier chat…", "이전 대화 불러오는 중…")}
        </output>
      )}
      {!firstLoad && <LoadedVirtualMessages {...props} />}
    </>
  );
});
