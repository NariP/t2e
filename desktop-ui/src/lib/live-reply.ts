import type { Session } from "./workspace";

type Messages = Session["messages"];
export type ReplyUpdate = Pick<Session, "runId" | "updatedAt" | "messages"> & {
  sessionId: string;
  ended?: boolean;
};

const liveKeys = new Map<string, string>();
const keptKeys = 400;
const active = new Set(["running", "waiting", "queued"]);
const unfinished = new Set(["failed", "stopped"]);

export const isLiveId = (id: string) => String(id).startsWith("live:");
export const rowKey = (message: Messages[number]) => liveKeys.get(message.id) ?? message.id;

function upsert(base: Messages, changes: Messages) {
  const changed = new Map(changes.map((m) => [m.id, m]));
  const result = base.map((m) => {
    const replacement = changed.get(m.id);
    changed.delete(m.id);
    return replacement ?? m;
  });
  return result.concat([...changed.values()]);
}

export function collectReply(previous: ReplyUpdate | null, next: ReplyUpdate): ReplyUpdate {
  if (!previous || previous.sessionId !== next.sessionId) return next;
  if (previous.updatedAt > next.updatedAt) return previous;
  if (previous.runId !== next.runId) return next;
  return { ...next, messages: upsert(previous.messages, next.messages) };
}

function savedReply(messages: Messages, runId: string | undefined) {
  let saved: Messages[number] | undefined;
  let isTurn = false;
  for (const message of messages) {
    if (message.role === "user") {
      isTurn = !!runId && message.request === runId;
      if (isTurn) saved = undefined;
    } else if (isTurn && message.role === "assistant" && !message.internal) saved = message;
  }
  return saved;
}

function keepPlace(saved: string, live: string) {
  if (liveKeys.has(saved)) return;
  liveKeys.set(saved, live);
  const [oldest] = liveKeys.keys();
  if (liveKeys.size > keptKeys && oldest !== undefined) liveKeys.delete(oldest);
}

export function visibleMessages(session: Session, live: ReplyUpdate | null) {
  if (!live || live.sessionId !== session.id || live.runId !== session.runId)
    return session.messages;
  const saved = savedReply(session.messages, live.runId);
  const draft = live.messages.find((m) => isLiveId(m.id));
  if (saved && draft) {
    keepPlace(saved.id, draft.id);
    return session.messages;
  }
  if (live.ended && unfinished.has(session.status)) return session.messages;
  const isWriting = !!draft && active.has(session.status);
  if (!isWriting && live.updatedAt <= session.updatedAt) return session.messages;
  return upsert(session.messages, live.messages);
}
