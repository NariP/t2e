import { create } from "zustand";
import type { ChangedFile, CodeListing, FileDiff, FileView } from "./ipc.generated";
import type { PageKind } from "./page-view";
import { readStored, writeStored } from "./stored";
import { call } from "./workspace";
export type CodeTarget = {
  sessionId?: string;
  path?: string;
  line?: number;
  tab?: "changes" | "files";
  nonce: number;
};
export type { ChangedFile };
export type FilePair = FileView | FileDiff;
export type FileList = CodeListing;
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
export const revealCodeView = () => set({});
export function useCodeTarget() {
  return useTarget();
}
export function codeView<W extends "changes" | "files" | "file" | "reveal" | "open" | "page">(
  t: { sessionId?: string; projectId?: string },
  what: W,
  input: Record<string, unknown> = {},
) {
  return call("code_view", {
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
const PAGE_MODE = {
  html: "t2e.code-view.html-mode",
  markdown: "t2e.code-view.markdown-mode",
} as const satisfies Record<PageKind, string>;
export type PageMode = "code" | "page";
export function readPageMode(kind: PageKind): PageMode {
  return readStored(PAGE_MODE[kind]) === "page" ? "page" : "code";
}
export function savePageMode(kind: PageKind, mode: PageMode) {
  writeStored(PAGE_MODE[kind], mode);
}
