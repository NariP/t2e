import profiles from "../../../src-tauri/declarations/inbox-profiles.json" with { type: "json" };
import type { Notice, NotificationSource } from "./inbox-store";
import { noticeService } from "./notice-services.ts";

export const inboxProfiles = Object.values(profiles);

type InboxProfile = (typeof inboxProfiles)[number] & { requiredReadAction?: string };

export function inboxProfile(service: string): InboxProfile {
  const id = Object.hasOwn(profiles, service) ? service : noticeService(service)?.id;
  return id && Object.hasOwn(profiles, id)
    ? profiles[id as keyof typeof profiles]
    : profiles.generic;
}

export type TalkBucket = "reply_important" | "reply" | "fyi" | "low";
export function talkBucket(n: Pick<Notice, "service" | "classification">): TalkBucket | undefined {
  const c = n.classification;
  return inboxProfile(n.service).mode === "talk" &&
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
  if (inboxProfile(n.service).mode !== "mail") return n.important;
  const label = n.classification?.label;
  if (label === "promotion" || label === "spam") return false;
  const official = sources.some(
    (s) =>
      s.id === n.sourceId &&
      inboxProfile(s.service).mode === "mail" &&
      s.keepClassifiedMail === true,
  );
  if (official) return label === "important" || label === "normal" || label === "service_impact";
  if (label === "service_impact") return n.summary?.status === "ready";
  return (
    label === "important" && n.summary?.status === "ready" && Boolean(n.summary.action?.trim())
  );
}
