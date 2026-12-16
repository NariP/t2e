import { useEffect, useState } from "react";
import { type SessionGit, mergeTarget, prLabel } from "./session-git-format";
import { call, nativeWorkspace, remoteWorkspace } from "./workspace";
export { type SessionGit, mergeTarget, prLabel };
const REFRESH_MS = 15000;
const cache = new Map<string, { at: number; key: string; value: SessionGit | null }>();
const stale = new Set<string>();
const queue = new Map<string, string>();
const listeners = new Set<() => void>();
let busy = false;
let timer: ReturnType<typeof setTimeout> | null = null;
const notify = () => {
  for (const l of listeners) l();
};
function pump() {
  if (busy || !queue.size) return;
  const entries = [...queue.entries()].slice(0, 12);
  const ids = entries.map(([id]) => id);
  for (const id of ids) queue.delete(id);
  busy = true;
  void call<Record<string, SessionGit | null>>("session_git", { ids, pr: true })
    .then((v) => {
      const at = Date.now();
      for (const [id, key] of entries) cache.set(id, { at, key, value: v[id] ?? null });
      notify();
    })
    .catch(() => {
      const at = Date.now();
      for (const [id, key] of entries) {
        if (!cache.has(id)) cache.set(id, { at, key, value: null });
      }
    })
    .finally(() => {
      busy = false;
      pump();
    });
}
function want(ids: string[], key: string) {
  const now = Date.now();
  let next = Number.POSITIVE_INFINITY;
  for (const id of ids) {
    const c = cache.get(id);
    if (!c || now - c.at >= REFRESH_MS) queue.set(id, key);
    else {
      stale.add(id);
      next = Math.min(next, c.at + REFRESH_MS - now);
    }
  }
  if (stale.size && next < Number.POSITIVE_INFINITY && !timer)
    timer = setTimeout(() => {
      timer = null;
      const pendingIds = [...stale];
      stale.clear();
      want(pendingIds, key);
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
  useEffect(() => {
    const list = joined ? joined.split(",") : [];
    if (nativeWorkspace && list.length) want(list, key);
  }, [joined, key]);
  const map: Record<string, SessionGit | null> = {};
  for (const id of ids) {
    const c = cache.get(id);
    if (c) map[id] = c.value;
  }
  return map;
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
export async function gitOp(
  sessionId: string,
  operation: GitOperation,
  input: Record<string, unknown> = {},
) {
  const args = { sessionId, operation, input };
  if (!remoteWorkspace) return call<{ result: string }>("git_op", args);
  const review = await call<{ token: string; subject: Record<string, unknown> }>("git_op", args);
  if (
    !review.token ||
    !window.confirm(`이 Git 작업을 실행할까요?\n${JSON.stringify(review.subject, null, 2)}`)
  )
    throw Error("Git 작업을 취소했어요.");
  return call<{ result: string }>("git_op", { ...args, token: review.token });
}
export function onBase(g: SessionGit) {
  return !!g.base && g.base.replace(/^origin\//, "") === g.branch;
}
export const shortSha = (sha?: string | null) => (sha ? sha.slice(0, 7) : "");
