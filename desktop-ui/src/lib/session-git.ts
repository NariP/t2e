import { useEffect, useState } from "react";
import { call, nativeWorkspace } from "./workspace";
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
const REFRESH_MS = 15000;
const cache = new Map<string, { at: number; value: SessionGit | null }>();
const stale = new Set<string>();
const queue = new Set<string>();
const listeners = new Set<() => void>();
let busy = false;
let timer: ReturnType<typeof setTimeout> | null = null;
const notify = () => {
  for (const l of listeners) l();
};
function pump() {
  if (busy || !queue.size) return;
  const ids = [...queue].slice(0, 12);
  for (const id of ids) queue.delete(id);
  busy = true;
  void call<Record<string, SessionGit | null>>("session_git", { ids, pr: true })
    .then((v) => {
      const at = Date.now();
      for (const id of ids) cache.set(id, { at, value: v[id] ?? null });
      notify();
    })
    .catch(() => {
      const at = Date.now();
      for (const id of ids) if (!cache.has(id)) cache.set(id, { at, value: null });
    })
    .finally(() => {
      busy = false;
      pump();
    });
}
function want(ids: string[]) {
  const now = Date.now();
  let next = Number.POSITIVE_INFINITY;
  for (const id of ids) {
    const c = cache.get(id);
    if (!c || now - c.at >= REFRESH_MS) queue.add(id);
    else {
      stale.add(id);
      next = Math.min(next, c.at + REFRESH_MS - now);
    }
  }
  if (stale.size && next < Number.POSITIVE_INFINITY && !timer)
    timer = setTimeout(() => {
      timer = null;
      const ids = [...stale];
      stale.clear();
      want(ids);
    }, next);
  pump();
}
export function useSessionGit(ids: string[], key: string, _pr = true) {
  const joined = ids.join(",");
  const [, bump] = useState(0);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    const list = joined ? joined.split(",") : [];
    if (nativeWorkspace && list.length) want(list);
  }, [joined, key]);
  const map: Record<string, SessionGit | null> = {};
  for (const id of ids) {
    const c = cache.get(id);
    if (c) map[id] = c.value;
  }
  return map;
}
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
export type GitOperation =
  | "rebase"
  | "pull"
  | "continue"
  | "abort"
  | "amend"
  | "reset"
  | "push"
  | "stack"
  | "restack";
export function gitOp(
  sessionId: string,
  operation: GitOperation,
  input: Record<string, unknown> = {},
) {
  return call<{ result: string }>("git_op", { sessionId, operation, input });
}
export function onBase(g: SessionGit) {
  return !!g.base && g.base.replace(/^origin\//, "") === g.branch;
}
export const shortSha = (sha?: string | null) => (sha ? sha.slice(0, 7) : "");
