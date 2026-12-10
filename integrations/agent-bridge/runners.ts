import {CONTEXT_BUDGET_TOKENS} from './context-budget.ts';

export const PROVIDERS = ['claude', 'codex', 'gemini'] as const;
export type Provider = (typeof PROVIDERS)[number];
type Env = Record<string, string | undefined>;

export interface Runner {
  name: string;
  compaction: {env(env: Env): Record<string, string>; args(): string[]};
  oneShot: boolean;
  externalHistory: boolean;
  toolListFrozen: boolean;
  toolResultFormat: 'content' | 'input';
}

const budget = String(CONTEXT_BUDGET_TOKENS);
export const runners: Record<Provider, Runner> = {
  claude: {
    name: 'Claude',
    compaction: {
      env: (env): Record<string, string> => env.CLAUDE_CODE_AUTO_COMPACT_WINDOW || env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ? {} : {CLAUDE_CODE_AUTO_COMPACT_WINDOW: budget},
      args: () => [],
    },
    oneShot: true, externalHistory: true, toolListFrozen: false, toolResultFormat: 'content',
  },
  codex: {
    name: 'Codex',
    compaction: {env: () => ({}), args: () => ['-c', `model_auto_compact_token_limit=${budget}`]},
    oneShot: true, externalHistory: true, toolListFrozen: true, toolResultFormat: 'input',
  },
  gemini: {
    name: 'Gemini',
    compaction: {
      env: (env): Record<string, string> => env.AGY_CLI_AUTO_COMPACT_OVERRIDE ? {} : {AGY_CLI_AUTO_COMPACT_OVERRIDE: budget},
      args: () => [],
    },
    oneShot: false, externalHistory: false, toolListFrozen: false, toolResultFormat: 'content',
  },
};
export const isProvider = (value: unknown): value is Provider => PROVIDERS.includes(value as Provider);
