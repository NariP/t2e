import { ErrorLine } from "@/components/ui/error-line";
import { errorMessage } from "@/lib/error-text";
import { tagLabel } from "@/lib/orgs";
import { type BuildLock, p2, p2Available } from "@/lib/p2-commands";
import type { Provider } from "@/lib/providers";
import { useVisibleInterval } from "@/lib/use-event";
import type { Project } from "@/lib/workspace";
import { ArrowRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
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
        (cause) => setError(errorMessage(cause, "빌드 상태를 불러오지 못했어요.")),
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
    <section className="session-banner" aria-label="빌드 및 테스트 상태">
      <div className="session-banner-head">
        <strong>
          {lock.owner_thread === thread ? "이 대화" : "다른 대화"}에서 {lock.command} 실행 중
        </strong>
        {lock.queued_waiters > 0 && (
          <StatusBadge tone="info">대기 {lock.queued_waiters}건</StatusBadge>
        )}
      </div>
    </section>
  );
}

export function resolveOrgScopeBadge(orgScope: string | undefined | null): {
  scope: string;
  label: string;
  tone: StatusTone;
} {
  const scope = (orgScope ?? "").trim() || "personal";
  if (scope === "personal") return { scope, label: "개인 (personal)", tone: "info" };
  if (scope === "all" || scope === "shared") return { scope, label: "공통", tone: "neutral" };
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
  if (!suggestion) return null;
  const orgBadge = resolveOrgScopeBadge(suggestion.orgScope);
  return (
    <section className="session-banner is-skill" aria-label="스킬 승격 제안">
      <div className="session-banner-head">
        <strong>반복 지시 → Skill 승격 제안</strong>
        <StatusBadge tone="info">반복 {suggestion.repeatCount}회 감지</StatusBadge>
        <StatusBadge tone={orgBadge.tone}>{orgBadge.label}</StatusBadge>
      </div>
      <div className="session-banner-body">
        <strong>{suggestion.title}</strong>
        <p>{suggestion.promptPattern}</p>
        {suggestion.reason && <small>{suggestion.reason}</small>}
      </div>
      <div className="session-banner-actions">
        <Button type="button" size="xs" disabled={busy} onClick={() => onPromote(suggestion)}>
          스킬로 승격
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={busy}
          onClick={() => onDismiss(suggestion)}
        >
          닫기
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

export function ContinueInProjectAction({
  projects,
  defaultProjectId = "",
  session,
  provider = "claude",
  onContinue,
  compact = false,
}: {
  projects: Project[];
  defaultProjectId?: string;
  session: { title?: string; messages?: { role: string; text: string }[]; provider?: Provider };
  provider?: Provider;
  onContinue: (seed: { prompt: string; projectId: string; provider: Provider }) => void;
  compact?: boolean;
}) {
  const own = projects.filter((p) => !p.assistant);
  const [targetId, setTargetId] = useState(() => defaultProjectId || own[0]?.id || "");
  const effectiveId = own.some((p) => p.id === targetId) ? targetId : (own[0]?.id ?? "");

  if (!own.length) return null;
  return (
    <div className={`continue-in-project${compact ? " is-compact" : ""}`}>
      {own.length > 1 && !compact && (
        <Select
          label="이어갈 프로젝트"
          value={effectiveId}
          onValueChange={setTargetId}
          options={own.map((p) => ({ value: p.id, label: `${p.name} · ${tagLabel(p.org)}` }))}
        />
      )}
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={!effectiveId}
        onClick={() =>
          onContinue({
            projectId: effectiveId,
            provider: session.provider ?? provider,
            prompt: buildContinueInProjectPrompt(session),
          })
        }
      >
        프로젝트에서 이어가기
        <ArrowRight size={13} />
      </Button>
    </div>
  );
}
