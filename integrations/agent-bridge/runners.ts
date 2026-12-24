import {CONTEXT_BUDGET_TOKENS} from './context-budget.ts';

export const PROVIDERS = ['claude', 'codex', 'gemini'] as const;
export type Provider = (typeof PROVIDERS)[number];
type Env = Record<string, string | undefined>;

export interface Runner {
  name: string;
  host: string;
  behavioralHint: string;
  compaction: {env(env: Env): Record<string, string>; args(): string[]};
  profileEnv(env: Env, dir: string, realHome: string | undefined, active: boolean): void;
  oneShot: boolean;
  externalHistory: boolean;
  toolListFrozen: boolean;
  toolResultFormat: 'content' | 'input';
}

export const DEFAULT_API_BEHAVIORAL_HINT =
  'Model guidance (API): Stay within the requested scope, check callers and edge cases before editing, and report concrete verification results concisely.';

const budget = String(CONTEXT_BUDGET_TOKENS);
export const runners: Record<Provider, Runner> = {
  claude: {
    name: 'Claude',
    host: 'api.anthropic.com',
    behavioralHint:
      'Model guidance (Claude): When requirements are clear, proceed directly with reasonable defaults instead of pausing for confirmation, and summarize assumptions briefly at the end. Keep tool calls focused and verify concrete results before reporting done.',
    compaction: {
      env: (env): Record<string, string> => env.CLAUDE_CODE_AUTO_COMPACT_WINDOW || env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ? {} : {CLAUDE_CODE_AUTO_COMPACT_WINDOW: budget},
      args: () => [],
    },
    profileEnv: (env, dir) => {
      env.CLAUDE_CONFIG_DIR = dir;
    },
    oneShot: true, externalHistory: true, toolListFrozen: false, toolResultFormat: 'content',
  },
  codex: {
    name: 'Codex',
    host: 'chatgpt.com',
    behavioralHint:
      'Model guidance (Codex): Before editing, inspect existing callers, edge cases (empty/null values, path or type mismatches), and affected tests. Never silently work around out-of-scope traps or broken invariants—surface them clearly instead.',
    compaction: {env: () => ({}), args: () => ['-c', `model_auto_compact_token_limit=${budget}`]},
    profileEnv: (env, dir) => {
      env.CODEX_HOME = dir;
    },
    oneShot: true, externalHistory: true, toolListFrozen: true, toolResultFormat: 'input',
  },
  gemini: {
    name: 'Gemini',
    host: 'cloudcode-pa.googleapis.com',
    behavioralHint:
      'Model guidance (Gemini): Stay strictly within the requested scope without expanding into unrequested refactors. Keep decisions and final summaries concise and structured, and verify concrete outputs before concluding.',
    compaction: {
      env: (env): Record<string, string> => env.AGY_CLI_AUTO_COMPACT_OVERRIDE ? {} : {AGY_CLI_AUTO_COMPACT_OVERRIDE: budget},
      args: () => [],
    },
    profileEnv: (env, dir, realHome, active) => {
      if (!active) return;
      if (realHome) {
        if (!env.CARGO_HOME) env.CARGO_HOME = `${realHome}/.cargo`;
        if (!env.RUSTUP_HOME) env.RUSTUP_HOME = `${realHome}/.rustup`;
        if (!env.GOPATH) env.GOPATH = `${realHome}/go`;
        if (!env.PNPM_HOME) env.PNPM_HOME = `${realHome}/Library/pnpm`;
        if (!env.NPM_CONFIG_CACHE) env.NPM_CONFIG_CACHE = `${realHome}/.npm`;
      }
      env.HOME = dir;
      env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';
    },
    oneShot: false, externalHistory: false, toolListFrozen: false, toolResultFormat: 'content',
  },
};
export const isProvider = (value: unknown): value is Provider => PROVIDERS.includes(value as Provider);
