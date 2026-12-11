export type SessionGit = {
  repo: string;
  branch: string;
  worktree: string | null;
  changed: number;
  upstream: string | null;
  mergeInto: string | null;
  base?: string | null;
  ahead?: number | null;
  behind?: number | null;
  inProgress?: "rebase" | "merge" | "cherry-pick" | null;
  conflicts?: string[] | null;
  undo?: string | null;
  pr: { number: number; url: string; state: string; base: string; draft: boolean } | null;
};

export function mergeTarget(g: SessionGit) {
  return g.pr?.base || g.mergeInto || (g.upstream ? g.upstream.replace(/^origin\//, "") : null);
}

export function prLabel(g: SessionGit) {
  if (!g.pr) return null;
  const state =
    g.pr.state === "MERGED"
      ? "머지됨"
      : g.pr.state === "CLOSED"
        ? "닫힘"
        : g.pr.draft
          ? "초안"
          : "열림";
  return `PR #${g.pr.number} ${state}`;
}
