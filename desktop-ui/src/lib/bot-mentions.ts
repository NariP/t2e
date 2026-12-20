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

export function matchMentionBots(
  bots: readonly BotRow[],
  prompt: string,
  options?: { org?: string; projectId?: string; disabled?: boolean },
): BotRow[] {
  if (options?.disabled) return [];
  const mention = /(?:^|\s)@([^\s@{}]*)$/.exec(prompt)?.[1];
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
    .slice(0, 6);
}
