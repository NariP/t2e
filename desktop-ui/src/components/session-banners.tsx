import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { tagLabel } from "@/lib/orgs";
import { type BuildLock, p2, p2Available } from "@/lib/p2-commands";
import { type Text, currentText } from "@/lib/translation";
import { useVisibleInterval } from "@/lib/use-event";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./session-banners.css";
export type SkillPromotionSuggestion = {
  id: string;
  title: string;
  promptPattern: string;
  repeatCount: number;
  orgScope: string;
  reason?: string;
};

export function BuildLockBanner({ thread }: { thread: string }) {
  const t = useText();
  const [lock, setLock] = useState<BuildLock | null>(null);
  const [error, setError] = useState("");
  const [supported, setSupported] = useState(p2Available);
  const pending = useRef(false);
  const refresh = useCallback(() => {
    if (!supported || pending.current) return;
    pending.current = true;
    void p2
      .workspaceBuildLockStatus(thread)
      .then(
        (result) => {
          if (result === undefined) setSupported(false);
          setLock(result ?? null);
          setError("");
        },
        (cause) =>
          setError(
            errorMessage(cause, {
              en: "Couldn't load the build status.",
              ko: "빌드 상태를 불러오지 못했어요.",
            }),
          ),
      )
      .finally(() => {
        pending.current = false;
      });
  }, [supported, thread]);
  useEffect(() => {
    refresh();
  }, [refresh]);
  useVisibleInterval(refresh, 5000, { on: supported, first: false });
  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!lock) return null;
  return (
    <section
      className="session-banner"
      aria-label={t("Build and test status", "빌드 및 테스트 상태")}
    >
      <div className="session-banner-head">
        <strong>
          {lock.owner_thread === thread
            ? t("Running {command} in this chat", "이 대화에서 {command} 실행 중", {
                command: lock.command,
              })
            : t("Running {command} in another chat", "다른 대화에서 {command} 실행 중", {
                command: lock.command,
              })}
        </strong>
        {lock.queued_waiters > 0 && (
          <StatusBadge tone="info">
            {t("{count} waiting", "대기 {count}건", { count: lock.queued_waiters })}
          </StatusBadge>
        )}
      </div>
    </section>
  );
}

export function resolveOrgScopeBadge(
  orgScope: string | undefined | null,
  t: Text = currentText(),
): {
  scope: string;
  label: string;
  tone: StatusTone;
} {
  const scope = (orgScope ?? "").trim() || "personal";
  if (scope === "personal")
    return { scope, label: t("Personal (personal)", "개인 (personal)"), tone: "info" };
  if (scope === "all" || scope === "shared")
    return { scope, label: t("Shared", "공통"), tone: "neutral" };
  return { scope, label: `${tagLabel(scope)} (${scope})`, tone: "warning" };
}

export function SkillPromotionBanner({
  suggestion,
  busy = false,
  onPromote,
  onDismiss,
}: {
  suggestion: SkillPromotionSuggestion | null;
  busy?: boolean;
  onPromote: (suggestion: SkillPromotionSuggestion) => void;
  onDismiss: (suggestion: SkillPromotionSuggestion) => void;
}) {
  const t = useText();
  if (!suggestion) return null;
  const orgBadge = resolveOrgScopeBadge(suggestion.orgScope, t);
  return (
    <section
      className="session-banner is-skill"
      aria-label={t("Skill promotion suggestion", "스킬 승격 제안")}
    >
      <div className="session-banner-head">
        <strong>
          {t("Repeated instruction → Skill promotion suggestion", "반복 지시 → Skill 승격 제안")}
        </strong>
        <StatusBadge tone="info">
          {t("Repeated {count} times", "반복 {count}회 감지", { count: suggestion.repeatCount })}
        </StatusBadge>
        <StatusBadge tone={orgBadge.tone}>{orgBadge.label}</StatusBadge>
      </div>
      <div className="session-banner-body">
        <strong>{suggestion.title}</strong>
        <p>{suggestion.promptPattern}</p>
        {suggestion.reason && <small>{suggestion.reason}</small>}
      </div>
      <div className="session-banner-actions">
        <Button type="button" size="xs" disabled={busy} onClick={() => onPromote(suggestion)}>
          {t("Promote to skill", "스킬로 승격")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={busy}
          onClick={() => onDismiss(suggestion)}
        >
          {t("Close", "닫기")}
        </Button>
      </div>
    </section>
  );
}

export function buildContinueInProjectPrompt(
  session: {
    title?: string;
    messages?: { role: string; text: string }[];
  },
  extraNote = "",
): string {
  const messages = session.messages ?? [];
  const lastUser =
    [...messages]
      .reverse()
      .find((m) => m.role === "user")
      ?.text.trim() ?? "";
  const lastReply =
    [...messages]
      .reverse()
      .find((m) => m.role === "assistant")
      ?.text.trim() ?? "";
  const lines = [
    `[프로젝트에서 이어가기] ${session.title?.trim() || "오늘 대화 요약"}`,
    lastUser ? `- 최근 요청: ${lastUser.slice(0, 400)}` : "",
    lastReply ? `- 핵심 맥락·결론: ${lastReply.slice(0, 800)}` : "",
    extraNote.trim() ? `- 추가 메모: ${extraNote.trim()}` : "",
  ].filter(Boolean);
  return lines.join("\n");
}
