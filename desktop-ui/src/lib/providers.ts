export const PROVIDERS = ["claude", "codex", "gemini"] as const;
export type Provider = (typeof PROVIDERS)[number];
const names: Record<Provider, [short: string, long: string]> = {
  claude: ["Claude", "Claude Code"],
  codex: ["Codex", "Codex"],
  gemini: ["Gemini", "Gemini"],
};
export const providerName = (p: string | undefined, long = false) =>
  names[(p as Provider) in names ? (p as Provider) : "claude"][long ? 1 : 0];
export const isProvider = (v: unknown): v is Provider => PROVIDERS.includes(v as Provider);
