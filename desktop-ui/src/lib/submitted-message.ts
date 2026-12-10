import type { Session } from "./workspace";
export function hasSubmittedMessage(sessions: Session[], clientMessageId: string) {
  const id = `remote-${clientMessageId}`;
  return sessions.some(
    (s) => s.messages.some((m) => m.id === id) || s.followUps?.some((q) => q.message.id === id),
  );
}
