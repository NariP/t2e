import type { SessionGitState } from "./ipc.generated";

export type SessionGit = SessionGitState;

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
