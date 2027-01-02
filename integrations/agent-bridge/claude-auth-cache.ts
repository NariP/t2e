import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface ClaudeAuthStatus {
  loggedIn?: boolean;
  authMethod?: string;
  apiProvider?: string;
}

interface CachedClaudeAuth {
  executable: string;
  mtimeMs: number;
  checkedAt: number;
  auth: ClaudeAuthStatus;
}

const AUTH_CACHE_TTL_MS = 10 * 60 * 1000;

function executableMtime(executable: string): number | null {
  try {
    return statSync(executable).mtimeMs;
  } catch {
    return null;
  }
}

function printedStatus(executable: string, env: NodeJS.ProcessEnv): string {
  try {
    return execFileSync(executable, ["auth", "status", "--json"], {
      cwd: process.env.HOME || undefined,
      env,
      timeout: 15000,
      encoding: "utf8",
    });
  } catch (error) {
    const printed = (error as { stdout?: unknown }).stdout;
    if (typeof printed === "string" && printed.trim()) return printed;
    throw error;
  }
}

export function readClaudeAuth(
  claudePath: string | undefined,
  env: NodeJS.ProcessEnv,
): ClaudeAuthStatus {
  const executable = claudePath ?? "claude";
  const cacheDir = env.CLAUDE_CONFIG_DIR || tmpdir();
  const cacheFile = join(cacheDir, ".t2e-claude-auth-cache.json");
  const mtimeMs = executableMtime(executable);
  const now = Date.now();
  if (mtimeMs !== null) {
    try {
      const cached = JSON.parse(readFileSync(cacheFile, "utf8")) as CachedClaudeAuth;
      if (
        cached.executable === executable &&
        cached.mtimeMs === mtimeMs &&
        now - cached.checkedAt >= 0 &&
        now - cached.checkedAt < AUTH_CACHE_TTL_MS &&
        cached.auth.loggedIn &&
        cached.auth.authMethod === "claude.ai" &&
        cached.auth.apiProvider === "firstParty"
      ) {
        return cached.auth;
      }
    } catch {}
  }
  const auth = JSON.parse(printedStatus(executable, env)) as ClaudeAuthStatus;
  if (
    mtimeMs !== null &&
    auth.loggedIn &&
    auth.authMethod === "claude.ai" &&
    auth.apiProvider === "firstParty"
  ) {
    try {
      mkdirSync(dirname(cacheFile), { recursive: true });
      const payload: CachedClaudeAuth = { executable, mtimeMs, checkedAt: now, auth };
      writeFileSync(cacheFile, JSON.stringify(payload), { mode: 0o600 });
    } catch {}
  }
  return auth;
}
