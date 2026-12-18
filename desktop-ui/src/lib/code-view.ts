import { create } from "zustand";
import { readStored, writeStored } from "./stored";
import { call } from "./workspace";
export type CodeTarget = {
  sessionId?: string;
  path?: string;
  line?: number;
  tab?: "changes" | "files";
  nonce: number;
};
export type ChangedFile = {
  path: string;
  added: number | null;
  deleted: number | null;
  status: "modified" | "untracked" | "deleted";
};
type Side = { text?: string; skipped?: "binary" | "too-large"; truncated?: boolean };
export type FilePair = { path: string; from?: string; before?: Side; after: Side };
export type FileList = { files: string[]; git?: boolean; truncated?: boolean };
const useTarget = create<CodeTarget>(() => ({ nonce: 0 }));
const set = (next: Partial<CodeTarget>) =>
  useTarget.setState((old) => ({ ...old, ...next, nonce: old.nonce + 1 }), true);
export function setCodeViewSession(sessionId?: string) {
  if (useTarget.getState().sessionId !== sessionId)
    set({ sessionId, path: undefined, line: undefined });
}
export function showInCodeView(next: {
  sessionId?: string;
  path?: string;
  line?: number;
  tab?: "changes" | "files";
}) {
  set({ ...next, sessionId: next.sessionId ?? useTarget.getState().sessionId });
}
export function useCodeTarget() {
  return useTarget();
}
export function codeView<T>(
  t: { sessionId?: string; projectId?: string },
  what: "changes" | "files" | "file" | "reveal",
  input: Record<string, unknown> = {},
) {
  return call<T>("code_view", {
    sessionId: t.sessionId || null,
    projectId: t.projectId || null,
    what,
    input,
  });
}
export { fileReference } from "./file-reference";
const MODE = "t2e.code-view.diff-mode";
export type DiffMode = "unified" | "split";
export function readDiffMode(): DiffMode {
  return readStored(MODE) === "split" ? "split" : "unified";
}
export function saveDiffMode(mode: DiffMode) {
  writeStored(MODE, mode);
}
