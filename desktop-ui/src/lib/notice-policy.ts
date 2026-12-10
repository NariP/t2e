import type { Notice, NotificationSource } from "./inbox-store";

export type TalkBucket = "reply_important" | "reply" | "fyi" | "low";
export function talkBucket(n: Pick<Notice, "service" | "classification">): TalkBucket | undefined {
  const c = n.classification;
  return n.service === "slack" &&
    c &&
    typeof c.score === "number" &&
    ["reply_important", "reply", "fyi", "low"].includes(c.label)
    ? (c.label as TalkBucket)
    : undefined;
}
export const talkRank = (n: Pick<Notice, "service" | "classification">) =>
  ({ reply_important: 0, reply: 1, fyi: 2, low: 3 })[talkBucket(n) ?? "reply"];
export function isTodayUnread(n: Notice, sources: NotificationSource[]) {
  if (n.read || n.archived) return false;
  if (n.classification?.rule) return n.classification.label === "important";
  const bucket = talkBucket(n);
  if (bucket) return bucket !== "low";
  if (n.service !== "gmail") return n.important;
  const label = n.classification?.label;
  if (label === "promotion" || label === "spam") return false;
  const official = sources.some(
    (s) => s.id === n.sourceId && s.service === "gmail" && s.keepClassifiedMail === true,
  );
  if (official) return label === "important" || label === "normal" || label === "service_impact";
  if (label === "service_impact") return n.summary?.status === "ready";
  return (
    label === "important" && n.summary?.status === "ready" && Boolean(n.summary.action?.trim())
  );
}
