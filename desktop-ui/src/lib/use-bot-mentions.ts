import { type BotRow, useBots } from "@/lib/bots";
import { useMemo } from "react";
import { applyMention, matchMentionBots } from "./bot-mentions.ts";

export { applyMention, matchMentionBots };

export function useBotMentions(
  prompt: string,
  options?: { org?: string; projectId?: string; disabled?: boolean },
): BotRow[] {
  const bots = useBots();
  const org = options?.org;
  const projectId = options?.projectId;
  const disabled = options?.disabled;
  return useMemo(
    () => matchMentionBots(bots, prompt, { org, projectId, disabled }),
    [bots, prompt, org, projectId, disabled],
  );
}
