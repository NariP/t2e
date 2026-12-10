import type { Session } from "./workspace";

export type ReplyUpdate = Pick<Session, "runId" | "updatedAt" | "messages"> & { sessionId: string };

function upsert(base: Session["messages"], changes: Session["messages"]) {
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

export function visibleMessages(session: Session, live: ReplyUpdate | null) {
  if (
    !live ||
    live.sessionId !== session.id ||
    live.runId !== session.runId ||
    live.updatedAt <= session.updatedAt
  )
    return session.messages;
  return upsert(session.messages, live.messages);
}
