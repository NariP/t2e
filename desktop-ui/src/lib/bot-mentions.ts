import type { BotRow } from "./bots.ts";

function botCoversOrg(bot: BotRow, org: string): boolean {
  if (!org) return true;
  if (bot.org === org) return true;
  return bot.scope.kind === "orgs" && bot.scope.orgs.includes(org);
}

function botCoversProject(bot: BotRow, projectId?: string): boolean {
  if (!projectId) return true;
  if (bot.scope.kind !== "projects") return true;
  return bot.scope.ids.includes(projectId);
}

const typedMention = (prompt: string) => /(?:^|\s)@([^\s@{}]*)$/.exec(prompt);

export function matchMentionBots(
  bots: readonly BotRow[],
  prompt: string,
  options?: MentionOptions,
  limit = 6,
): BotRow[] {
  if (options?.disabled) return [];
  const mention = typedMention(prompt)?.[1];
  if (mention === undefined) return [];
  const query = mention.toLowerCase();
  const org = options?.org ?? "";
  const projectId = options?.projectId;
  return bots
    .filter(
      (b) =>
        b.status === "active" &&
        botCoversOrg(b, org) &&
        botCoversProject(b, projectId) &&
        b.name.toLowerCase().startsWith(query),
    )
    .slice(0, limit);
}

export type PeerMentionRow = {
  id: string;
  packageId: string;
  name: string;
  displayName?: string;
  org: string;
  grants?: string[];
  driver: string;
  description?: string;
  canJoinMeeting?: boolean;
};

export type MentionOptions = { org?: string; projectId?: string; disabled?: boolean };

function peerCoversOrg(peer: PeerMentionRow, org?: string) {
  return !org || org === "all" || peer.org === org || !!peer.grants?.includes(org);
}

export function matchMentionTargets(
  bots: readonly BotRow[],
  peers: readonly PeerMentionRow[],
  prompt: string,
  options?: MentionOptions,
  limit = 6,
) {
  const query = typedMention(prompt)?.[1]?.toLowerCase();
  if (options?.disabled || query === undefined) return { bots: [], peers: [] };
  const org = options?.org === "all" ? "" : options?.org;
  return {
    bots: matchMentionBots(bots, prompt, { ...options, org }, limit),
    peers: peers
      .filter(
        (peer) =>
          peer.canJoinMeeting !== false &&
          peerCoversOrg(peer, org) &&
          [peer.name, peer.displayName].some((name) => name?.toLowerCase().startsWith(query)),
      )
      .slice(0, limit),
  };
}

export function peerLabels(t: import("./translation.ts").Text) {
  return { group: t("External peers", "외부 동료"), kind: t("External", "외부") };
}
