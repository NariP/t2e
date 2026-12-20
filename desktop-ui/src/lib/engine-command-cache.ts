import type { EngineCommand } from "./engine-commands";

export const engineCommandCache = new Map<string, { at: number; commands: EngineCommand[] }>();
export function cachedSkills(provider?: string) {
  return [...engineCommandCache]
    .filter(([key]) => !provider || key.startsWith(`${provider}:`))
    .flatMap(([, saved]) => saved.commands);
}
