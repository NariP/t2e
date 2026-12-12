import { tagLabel } from "@/lib/orgs";
import type { Provider } from "@/lib/providers";
import type { Project, Session } from "@/lib/workspace";
import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./session-banners.css";

export type InterruptedWorkItem = {
  id: string;
  threadId?: string;
  label: string;
  interruptedAt: string;
  reason?: string;
  acknowledged?: boolean;
};

export type SkillPromotionSuggestion = {
  id: string;
  title: string;
  promptPattern: string;
  repeatCount: number;
  orgScope: string;
  reason?: string;
};

function parseActivityTimestamp(detail: string): string {
  const idx = detail.indexOf("t2e:job:interrupted:");
  if (idx >= 0) {
    const rest = detail.slice(idx + "t2e:job:interrupted:".length).trim();
    if (rest) return rest;
  }
  return "";
}

export function extractInterruptedWorkForThread(
  session:
    | (Partial<Session> & {
        interruptedWork?: unknown;
        interrupted_work_for_thread?: unknown;
      })
    | undefined,
  explicit?: unknown,
): InterruptedWorkItem[] {
  const source =
    explicit ?? session?.interruptedWork ?? session?.interrupted_work_for_thread ?? null;
  const items: InterruptedWorkItem[] = [];
  const seen = new Set<string>();

  if (Array.isArray(source)) {
    for (const raw of source) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as Record<string, unknown>;
      if (row.acknowledged === true) continue;
      const id = String(row.id ?? row.jobId ?? row.job_id ?? row.label ?? row.job_label ?? "");
      const label = String(row.label ?? row.jobLabel ?? row.job_label ?? row.title ?? "").trim();
      const interruptedAt = String(row.interruptedAt ?? row.interrupted_at ?? row.at ?? "").trim();
      if (!id || !label || seen.has(id)) continue;
      seen.add(id);
      items.push({
        id,
        threadId:
          typeof (row.threadId ?? row.thread_id) === "string"
            ? String(row.threadId ?? row.thread_id)
            : session?.id,
        label,
        interruptedAt,
        reason: typeof row.reason === "string" ? row.reason : undefined,
      });
    }
  }

  for (const [idx, activity] of (session?.activities ?? []).entries()) {
    const detail = activity.detail ?? "";
    if (!detail.startsWith("t2e:job:interrupted") && !detail.startsWith("t2e:interrupted_work")) {
      continue;
    }
    const id = `activity-${idx}-${activity.text}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      threadId: session?.id,
      label: activity.text || "백그라운드 작업",
      interruptedAt: parseActivityTimestamp(detail) || session?.updatedAt || "",
    });
  }

  return items;
}

export function InterruptedWorkBanner({
  items,
  busy = false,
  onDismiss,
  onAcknowledgeAll,
}: {
  items: InterruptedWorkItem[];
  busy?: boolean;
  onDismiss: (item: InterruptedWorkItem) => void;
  onAcknowledgeAll?: () => void;
}) {
  if (!items.length) return null;
  return (
    <section className="session-banner is-interrupted" aria-label="재시작으로 중단된 작업 알림">
      <div className="session-banner-head">
        <strong>앱 재시작으로 중단된 작업 {items.length}건</strong>
        <StatusBadge tone="warning">Uncertain 중단 통지</StatusBadge>
        {items.length > 1 && onAcknowledgeAll && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={onAcknowledgeAll}
          >
            모두 확인
          </Button>
        )}
      </div>
      <ul className="session-banner-list">
        {items.map((item) => (
          <li key={item.id} className="session-banner-item">
            <span className="session-banner-text">
              <strong>{item.label}</strong>
              {item.interruptedAt && (
                <time>{item.interruptedAt.slice(0, 19).replace("T", " ")}</time>
              )}
              {item.reason && <small>{item.reason}</small>}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => onDismiss(item)}
            >
              확인
            </Button>
          </li>
        ))}
      </ul>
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
