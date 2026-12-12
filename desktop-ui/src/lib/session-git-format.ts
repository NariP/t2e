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

function prState(pr: NonNullable<SessionGit["pr"]>) {
  if (pr.state === "MERGED") return "머지됨";
  if (pr.state === "CLOSED") return "닫힘";
  return pr.draft ? "초안" : "열림";
}

export function prLabel(g: SessionGit) {
  if (!g.pr) return null;
  const state = prState(g.pr);
  return `PR #${g.pr.number} ${state}`;
}
