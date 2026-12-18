import { execFileSync, spawnSync } from "node:child_process";

export const gitEnv = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_TERMINAL_PROMPT: "0",
};

export const isolatedGitEnv = (env = process.env) => ({ ...env, ...gitEnv });

export function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: isolatedGitEnv() });
}

export function gitResult(cwd, ...args) {
  return spawnSync("git", args, { cwd, encoding: "utf8", env: isolatedGitEnv() });
}
