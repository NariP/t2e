import { PROVIDERS, type Provider } from "./providers.ts";

let connectedInGuide: Provider | null = null;

export function rememberGuideRunner(runner: string | null) {
  const known = (PROVIDERS as readonly string[]).includes(runner ?? "");
  connectedInGuide = known ? (runner as Provider) : null;
}

export const defaultRunner = (): Provider => connectedInGuide ?? "claude";
