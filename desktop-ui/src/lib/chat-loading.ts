export function isFirstLoad(session: { summaryOnly?: boolean; messages: readonly unknown[] }) {
  return !!session.summaryOnly && session.messages.length === 0;
}
