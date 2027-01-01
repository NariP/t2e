import type { EngineCommand } from "./engine-commands";

export const engineCommandCache = new Map<string, { at: number; commands: EngineCommand[] }>();
const combined = new Map<
  string | undefined,
  { lists: EngineCommand[][]; commands: EngineCommand[] }
>();
export function cachedSkills(provider?: string) {
  const lists = [...engineCommandCache]
    .filter(([key]) => !provider || key.startsWith(`${provider}:`))
    .map(([, saved]) => saved.commands);
  const saved = combined.get(provider);
  if (
    saved &&
    saved.lists.length === lists.length &&
    lists.every((list, i) => saved.lists[i] === list)
  )
    return saved.commands;
  const commands = lists.flat();
  combined.set(provider, { lists, commands });
  return commands;
}
