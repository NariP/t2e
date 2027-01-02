import type { Text } from "@/features/organizations/language";
import type { SessionGitState } from "./ipc.generated";
import { currentText } from "./translation.ts";

export type SessionGit = SessionGitState;

export function mergeTarget(g: SessionGit) {
  return g.pr?.base || g.mergeInto || (g.upstream ? g.upstream.replace(/^origin\//, "") : null);
}

function prState(t: Text, pr: NonNullable<SessionGit["pr"]>) {
  if (pr.state === "MERGED") return t("merged", "머지됨");
  if (pr.state === "CLOSED") return t("closed", "닫힘");
  return pr.draft ? t("draft", "초안") : t("open", "열림");
}

export function prLabel(g: SessionGit, t: Text) {
  if (!g.pr) return null;
  const state = prState(t, g.pr);
  return `PR #${g.pr.number} ${state}`;
}

export function gitConfirmText(subject: unknown) {
  const t = currentText();
  return t("Run this Git action?\n{subject}", "이 Git 작업을 실행할까요?\n{subject}", {
    subject: JSON.stringify(subject, null, 2),
  });
}
