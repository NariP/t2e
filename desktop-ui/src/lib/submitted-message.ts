import type { Session } from "./workspace";
export type SubmittedMark = {
  clientMessageId: string;
  text: string;
  files: unknown[];
  sessionId?: string;
  seen: string[];
};
const messageKey = (id: string) => `message:${id}`;
const queueKey = (id: string) => `queue:${id}`;
export function sessionEntries(session?: Session) {
  if (!session) return [];
  return [
    ...session.messages.map((m) => messageKey(m.id)),
    ...(session.followUps ?? []).map((q) => queueKey(q.message.id)),
  ];
}
export function hasSubmittedMessage(sessions: Session[], item: SubmittedMark) {
  const id = `remote-${item.clientMessageId}`;
  const seen = new Set(item.seen);
  const wanted = item.text.trim();
  const matches = (text: string) =>
    wanted ? text.trim() === wanted : item.files.length > 0 || !text.trim();
  return sessions.some(
    (s) =>
      s.messages.some((m) => m.id === id || m.request === item.clientMessageId) ||
      s.followUps?.some((q) => q.message.id === id || q.message.request === item.clientMessageId) ||
      (s.id === item.sessionId &&
        (s.messages.some(
          (m) => m.role === "user" && !m.request && !seen.has(messageKey(m.id)) && matches(m.text),
        ) ||
          !!s.followUps?.some(
            (q) =>
              !q.message.request && !seen.has(queueKey(q.message.id)) && matches(q.message.text),
          ))),
  );
}
