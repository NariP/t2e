import { type MentionOptions, type PeerMentionRow, matchMentionTargets } from "./bot-mentions.ts";
import type { BotRow } from "./bots.ts";
import { displayLanguage } from "./error-text.ts";

export function findMentionedTargets(
  bots: readonly BotRow[],
  peers: readonly PeerMentionRow[],
  text: string,
  options: MentionOptions,
) {
  const visible = matchMentionTargets(bots, peers, "@", options, Number.POSITIVE_INFINITY);
  function mentioned(target: { name: string; displayName?: string }) {
    const labels =
      target.displayName && target.displayName !== target.name
        ? [target.name, target.displayName]
        : [target.name];
    return labels.some((label) =>
      [`@${label}`, `@{${label}}`].some((tag) =>
        text
          .split(tag)
          .some(
            (prefix, i, parts) =>
              i < parts.length - 1 &&
              (!prefix || /\s$/u.test(prefix)) &&
              !/^[\p{L}\p{N}_]/u.test(parts[i + 1] ?? ""),
          ),
      ),
    );
  }
  return { bots: visible.bots.filter(mentioned), peers: visible.peers.filter(mentioned) };
}

type MeetingInput = MentionOptions & {
  spaceKind: "today" | "project";
  text: string;
  bots: readonly BotRow[];
  peers: readonly PeerMentionRow[];
  hasAttachments?: boolean;
  hasCustomProvider?: boolean;
  isFollowup?: boolean;
};

export function shouldRouteInlineMeeting(input: MeetingInput) {
  if (
    input.hasAttachments ||
    input.hasCustomProvider ||
    input.isFollowup ||
    !input.text.includes("@")
  )
    return false;
  const { bots, peers } = findMentionedTargets(input.bots, input.peers, input.text, input);
  return peers.length > 0 || bots.length >= (input.spaceKind === "today" ? 1 : 2);
}

export function meetingContext(
  bots: readonly BotRow[],
  peers: readonly PeerMentionRow[],
  args: Record<string, unknown>,
) {
  const spaceId = String(args.spaceId || "today");
  const org = String(args.org || "all");
  const projectId = spaceId === "today" ? undefined : spaceId;
  const targets = findMentionedTargets(bots, peers, String(args.prompt), { org, projectId });
  if (!targets.bots.length && !targets.peers.length) return null;
  const organizations = new Set([
    ...targets.bots.flatMap((b) => (b.scope.kind === "orgs" ? b.scope.orgs : [b.org])),
    ...targets.peers.map((p) => p.org),
  ]);
  let organization = org;
  if (org === "all" && organizations.size === 1) organization = [...organizations][0] || org;
  return { organization, spaceId, language: args.language || displayLanguage() };
}
