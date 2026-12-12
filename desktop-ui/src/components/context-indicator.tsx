import { cacheRate, contextUsage, isCompacting } from "@/lib/context-usage";
import type { Session } from "@/lib/workspace";
import { ListCollapse } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { StatusBadge } from "./ui/status-badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import "./context-indicator.css";

export const COMPACTION_BOUNDARY_TOKENS = 130_000;

export type ContextSegmentKey =
  | "frozenPrefix"
  | "toolSchemas"
  | "pinnedContext"
  | "skills"
  | "conversation";

export type ContextXRaySegment = {
  key: ContextSegmentKey;
  label: string;
  hint: string;
  tokens: number;
  percent: number;
  cacheable: boolean;
};

export type ContextXRayBreakdown = {
  totalUsed: number | null;
  limit: number | null;
  compactionBoundary: number;
  compactionPercent: number | null;
  nearCompaction: boolean;
  cacheHitRate: number | null;
  estimated: boolean;
  segments: ContextXRaySegment[];
};

const objectOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

const tokenCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;

export function buildContextXRay(usage: unknown): ContextXRayBreakdown {
  const { used, limit } = contextUsage(usage);
  const hitRate = cacheRate(usage);
  const data = objectOf(usage);
  const raw = objectOf(data.breakdown ?? data.sections ?? objectOf(data.context).breakdown);

  const explicitFrozen =
    tokenCount(raw.frozenPrefix) ?? tokenCount(raw.systemPrompt) ?? tokenCount(raw.system);
  const explicitTools =
    tokenCount(raw.toolSchemas) ?? tokenCount(raw.tools) ?? tokenCount(raw.toolDefinitions);
  const explicitPinned =
    tokenCount(raw.pinnedContext) ?? tokenCount(raw.pinned) ?? tokenCount(raw.memory);
  const explicitSkills = tokenCount(raw.skills);
  const explicitConversation =
    tokenCount(raw.conversation) ?? tokenCount(raw.messages) ?? tokenCount(raw.history);

  const hasExplicit = [
    explicitFrozen,
    explicitTools,
    explicitPinned,
    explicitSkills,
    explicitConversation,
  ].some((v) => v !== null);

  let frozenPrefix = explicitFrozen ?? 0;
  let toolSchemas = explicitTools ?? 0;
  let pinnedContext = explicitPinned ?? 0;
  let skills = explicitSkills ?? 0;
  let conversation = explicitConversation ?? 0;

  if (!hasExplicit && used !== null && used > 0) {
    frozenPrefix = Math.min(used, Math.round(used * 0.14));
    toolSchemas = Math.min(Math.max(0, used - frozenPrefix), Math.round(used * 0.12));
    pinnedContext = Math.min(
      Math.max(0, used - frozenPrefix - toolSchemas),
      Math.min(1200, Math.round(used * 0.04)),
    );
    skills = Math.min(
      Math.max(0, used - frozenPrefix - toolSchemas - pinnedContext),
      Math.round(used * 0.06),
    );
    conversation = Math.max(0, used - frozenPrefix - toolSchemas - pinnedContext - skills);
  }

  const segmentSum = frozenPrefix + toolSchemas + pinnedContext + skills + conversation;
  const totalUsed = used ?? (segmentSum > 0 ? segmentSum : null);
  let denominator = 1;
  if (totalUsed && totalUsed > 0) denominator = totalUsed;
  else if (segmentSum > 0) denominator = segmentSum;

  const pct = (tokens: number) =>
    totalUsed || segmentSum > 0 ? Math.round((tokens / denominator) * 100) : 0;

  const compactionPercent =
    totalUsed !== null
      ? Math.min(100, Math.round((totalUsed / COMPACTION_BOUNDARY_TOKENS) * 100))
      : null;

  return {
    totalUsed,
    limit,
    compactionBoundary: COMPACTION_BOUNDARY_TOKENS,
    compactionPercent,
    nearCompaction: totalUsed !== null && totalUsed >= COMPACTION_BOUNDARY_TOKENS * 0.85,
    cacheHitRate: hitRate,
    estimated: !hasExplicit,
    segments: [
      {
        key: "frozenPrefix",
        label: "Frozen Prefix",
        hint: "시스템 프롬프트",
        tokens: frozenPrefix,
        percent: pct(frozenPrefix),
        cacheable: true,
      },
      {
        key: "toolSchemas",
        label: "도구 스키마",
        hint: "고정 Tool 정의",
        tokens: toolSchemas,
        percent: pct(toolSchemas),
        cacheable: true,
      },
      {
        key: "pinnedContext",
        label: "Pinned Context",
        hint: "핵심 기억 Tail Delta",
        tokens: pinnedContext,
        percent: pct(pinnedContext),
        cacheable: false,
      },
      {
        key: "skills",
        label: "스킬",
        hint: "세션 허용 스킬",
        tokens: skills,
        percent: pct(skills),
        cacheable: true,
      },
      {
        key: "conversation",
        label: "대화 본문",
        hint: "메시지·도구 결과",
        tokens: conversation,
        percent: pct(conversation),
        cacheable: false,
      },
    ],
  };
}

export function ContextXRayPanel({ session }: { session?: Session }) {
  const { used, limit, percent } = contextUsage(session?.usage);
  const xray = buildContextXRay(session?.usage);

  return (
    <section className="context-xray" aria-label="Context X-Ray">
      <header className="context-xray-head">
        <div>
          <strong>Context X-Ray</strong>
          <small>
            {used === null
              ? "실행기 토큰 보고 대기 중"
              : `${used.toLocaleString()}${limit === null ? "" : ` / ${limit.toLocaleString()}`} 토큰`}
          </small>
        </div>
        <div className="context-xray-badges">
          <StatusBadge tone={percent !== null && percent >= 80 ? "warning" : "neutral"}>
            {percent === null ? "잔여 미확인" : `${100 - percent}% 남음`}
          </StatusBadge>
          {xray.cacheHitRate !== null && (
            <StatusBadge tone={xray.cacheHitRate >= 80 ? "success" : "info"}>
              캐시 {xray.cacheHitRate}%
            </StatusBadge>
          )}
        </div>
      </header>

      <div className="context-xray-compaction">
        <div className="context-xray-compaction-row">
          <span>{COMPACTION_BOUNDARY_TOKENS.toLocaleString()} Compaction 경계</span>
          <span>
            {xray.compactionPercent === null
              ? "—"
              : `${xray.compactionPercent}%${xray.nearCompaction ? " · 압축 임박" : ""}`}
          </span>
        </div>
        <div className="context-xray-track" aria-hidden="true">
          <span
            className={`context-xray-fill${xray.nearCompaction ? " is-near" : ""}`}
            style={{ width: `${xray.compactionPercent ?? 0}%` }}
          />
        </div>
      </div>

      <div className="context-xray-bar" aria-label="컨텍스트 항목별 비중">
        {xray.segments.map((seg) => (
          <span
            key={seg.key}
            className="context-xray-bar-segment"
            data-segment={seg.key}
            style={{ width: `${seg.percent}%` }}
            title={`${seg.label}: ${seg.tokens.toLocaleString()} (${seg.percent}%)`}
          />
        ))}
      </div>

      <ul className="context-xray-list">
        {xray.segments.map((seg) => (
          <li key={seg.key} className="context-xray-row">
            <span className="context-xray-swatch" data-segment={seg.key} aria-hidden="true" />
            <span className="context-xray-name">
              <strong>{seg.label}</strong>
              <small>{seg.hint}</small>
            </span>
            <span className="context-xray-value">
              {seg.tokens.toLocaleString()} · {seg.percent}%
            </span>
          </li>
        ))}
      </ul>

      <p className="context-xray-note">
        {xray.estimated
          ? "세부 토큰 보고 전이라 현재 사용량을 기준으로 비중을 추정했어요."
          : "Frozen Prefix·도구 스키마를 고정하고 변동 맥락만 Tail로 붙여 캐시를 보호해요."}
      </p>
    </section>
  );
}

export function ContextUsageDetails({ session }: { session?: Session }) {
  return <ContextXRayPanel session={session} />;
}

export function ContextIndicator({ session }: { session?: Session }) {
  const [expanded, setExpanded] = useState(false);
  const { percent } = contextUsage(session?.usage);
  const remaining = percent === null ? null : 100 - percent;
  const rate = cacheRate(session?.usage);
  const label = `컨텍스트 ${remaining === null ? "잔여량 미확인" : `${remaining}% 남음`}${rate === null ? "" : ` · 캐시 적중 ${rate}%`} · X-Ray 보기`;

  return (
    <Popover open={expanded} onOpenChange={setExpanded}>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                type="button"
                className="context-indicator"
                aria-label={label}
                aria-expanded={expanded}
              >
                <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
                  <circle className="context-ring-track" cx="10" cy="10" r="7" />
                  {remaining !== null && (
                    <circle
                      className="context-ring-value"
                      cx="10"
                      cy="10"
                      r="7"
                      pathLength="100"
                      strokeDasharray={`${remaining} 100`}
                      transform="rotate(-90 10 10)"
                    />
                  )}
                </svg>
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent className="context-tooltip" side="top" sideOffset={8}>
            {label}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent className="context-xray-popover" side="top" align="end" sideOffset={8}>
        <ContextXRayPanel session={session} />
      </PopoverContent>
    </Popover>
  );
}

export function CompactionNotice({ session }: { session?: Session }) {
  return isCompacting(session) ? (
    <output data-block="div" className="compaction-notice">
      <ListCollapse size={15} aria-hidden="true" />
      <span>대화 최적화 중 · 몇 분 정도 걸릴 수 있습니다</span>
    </output>
  ) : null;
}
