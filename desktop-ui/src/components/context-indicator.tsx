import { type Text, useText } from "@/features/organizations/language";
import { cacheRate, contextUsage, isCompacting } from "@/lib/context-usage";
import { formatNumber } from "@/lib/format";
import { currentText } from "@/lib/translation";
import type { Session } from "@/lib/workspace";
import { ListCollapse } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { StatusBadge } from "./ui/status-badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import "./context-indicator.css";

export const COMPACTION_BOUNDARY_TOKENS = 130_000;

export type ContextSegmentKey = "cached" | "fresh";

export type ContextUsageSegment = {
  key: ContextSegmentKey;
  label: string;
  hint: string;
  tokens: number;
  percent: number;
};

export type ContextUsageSummary = {
  totalUsed: number | null;
  limit: number | null;
  compactionBoundary: number;
  compactionPercent: number | null;
  nearCompaction: boolean;
  cacheHitRate: number | null;
  segments: ContextUsageSegment[];
};

const objectOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

const tokenCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;

function inputSegments(t: Text, cached: number, fresh: number): ContextUsageSegment[] {
  const sum = cached + fresh;
  if (sum === 0) return [];
  const cachedPercent = Math.round((cached / sum) * 100);
  return [
    {
      key: "cached",
      label: t("Cache reuse", "캐시 재사용"),
      hint: t("Reused earlier context", "이전 맥락 재사용"),
      tokens: cached,
      percent: cachedPercent,
    },
    {
      key: "fresh",
      label: t("New input", "신규 입력"),
      hint: t("Read fresh this turn", "이번 턴 새로 읽음"),
      tokens: fresh,
      percent: 100 - cachedPercent,
    },
  ];
}

function measuredInputs(t: Text, usage: unknown): ContextUsageSegment[] {
  const data = objectOf(usage);
  const read = tokenCount(data.cache_read_input_tokens);
  if (read !== null) {
    const fresh =
      (tokenCount(data.input_tokens) ?? 0) + (tokenCount(data.cache_creation_input_tokens) ?? 0);
    return inputSegments(t, read, fresh);
  }
  const last = objectOf(data.last);
  const source = Object.keys(last).length ? last : data;
  const cached = tokenCount(source.cachedInputTokens);
  const input = tokenCount(source.inputTokens);
  if (cached === null || input === null || input === 0) return [];
  const reused = Math.min(cached, input);
  return inputSegments(t, reused, input - reused);
}

export function buildContextSummary(usage: unknown, t: Text = currentText()): ContextUsageSummary {
  const { used, limit } = contextUsage(usage);
  return {
    totalUsed: used,
    limit,
    compactionBoundary: COMPACTION_BOUNDARY_TOKENS,
    compactionPercent:
      used === null ? null : Math.min(100, Math.round((used / COMPACTION_BOUNDARY_TOKENS) * 100)),
    nearCompaction: used !== null && used >= COMPACTION_BOUNDARY_TOKENS * 0.85,
    cacheHitRate: cacheRate(usage),
    segments: measuredInputs(t, usage),
  };
}

function usageLine(t: Text, { totalUsed, limit }: ContextUsageSummary) {
  if (totalUsed === null)
    return t("Waiting for the runner's token report", "실행기 토큰 보고 대기 중");
  const used = formatNumber(totalUsed);
  if (limit === null) return t("{used} tokens", "{used} 토큰", { used });
  return t("{used} / {limit} tokens", "{used} / {limit} 토큰", {
    used,
    limit: formatNumber(limit),
  });
}

function remainingLabel(t: Text, percent: number | null) {
  return percent === null
    ? t("Remaining unknown", "잔여 미확인")
    : t("{percent}% left", "{percent}% 남음", { percent: 100 - percent });
}

function compactionLabel(t: Text, { compactionPercent, nearCompaction }: ContextUsageSummary) {
  if (compactionPercent === null) return "—";
  if (!nearCompaction) return `${compactionPercent}%`;
  return t("{percent}% · Compaction soon", "{percent}% · 압축 임박", {
    percent: compactionPercent,
  });
}

function indicatorLabel(t: Text, remaining: number | null, rate: number | null) {
  if (remaining === null && rate === null)
    return t("Context remaining unknown · View details", "컨텍스트 잔여량 미확인 · 자세히 보기");
  if (remaining === null)
    return t(
      "Context remaining unknown · Cache hits {rate}% · View details",
      "컨텍스트 잔여량 미확인 · 캐시 적중 {rate}% · 자세히 보기",
      { rate: rate ?? 0 },
    );
  if (rate === null)
    return t(
      "Context {remaining}% left · View details",
      "컨텍스트 {remaining}% 남음 · 자세히 보기",
      {
        remaining,
      },
    );
  return t(
    "Context {remaining}% left · Cache hits {rate}% · View details",
    "컨텍스트 {remaining}% 남음 · 캐시 적중 {rate}% · 자세히 보기",
    { remaining, rate },
  );
}

export function ContextUsagePanel({ session }: { session?: Pick<Session, "usage"> }) {
  const { percent } = contextUsage(session?.usage);
  const t = useText();
  const summary = buildContextSummary(session?.usage, t);

  return (
    <section className="context-usage" aria-label={t("Context usage", "컨텍스트 사용량")}>
      <header className="context-usage-head">
        <div>
          <strong>{t("Context usage", "컨텍스트 사용량")}</strong>
          <small>{usageLine(t, summary)}</small>
        </div>
        <div className="context-usage-badges">
          <StatusBadge tone={percent !== null && percent >= 80 ? "warning" : "neutral"}>
            {remainingLabel(t, percent)}
          </StatusBadge>
          {summary.cacheHitRate !== null && (
            <StatusBadge tone={summary.cacheHitRate >= 80 ? "success" : "info"}>
              {t("Cache {rate}%", "캐시 {rate}%", { rate: summary.cacheHitRate })}
            </StatusBadge>
          )}
        </div>
      </header>

      <div className="context-usage-compaction">
        <div className="context-usage-compaction-row">
          <span>
            {t("Auto-compaction threshold · {tokens} tokens", "자동 압축 기준 · {tokens} 토큰", {
              tokens: formatNumber(summary.compactionBoundary),
            })}
          </span>
          <span>{compactionLabel(t, summary)}</span>
        </div>
        <div className="context-usage-track" aria-hidden="true">
          <span
            className={`context-usage-fill${summary.nearCompaction ? " is-near" : ""}`}
            style={{ width: `${summary.compactionPercent ?? 0}%` }}
          />
        </div>
      </div>

      {summary.segments.length > 0 && (
        <>
          <div className="context-usage-bar" aria-hidden="true">
            {summary.segments.map((seg) => (
              <span
                key={seg.key}
                className="context-usage-bar-segment"
                data-segment={seg.key}
                style={{ width: `${seg.percent}%` }}
                title={t(
                  "{label} · {tokens} tokens ({percent}%)",
                  "{label} · {tokens} 토큰 ({percent}%)",
                  {
                    label: seg.label,
                    tokens: formatNumber(seg.tokens),
                    percent: seg.percent,
                  },
                )}
              />
            ))}
          </div>
          <ul className="context-usage-list">
            {summary.segments.map((seg) => (
              <li key={seg.key} className="context-usage-row">
                <span className="context-usage-swatch" data-segment={seg.key} aria-hidden="true" />
                <span className="context-usage-name">
                  <strong>{seg.label}</strong>
                  <small>{seg.hint}</small>
                </span>
                <span className="context-usage-value">
                  {formatNumber(seg.tokens)} · {seg.percent}%
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      <p className="context-usage-note">
        {t(
          "Based on this turn's input tokens as reported by the runner.",
          "실행기가 보고한 이번 턴 입력 토큰 기준이에요.",
        )}
      </p>
    </section>
  );
}

type IndicatorData = Pick<Session, "usage"> & {
  compacting?: boolean;
  status?: Session["status"];
  activities?: Session["activities"];
};
export function ContextIndicator({ session }: { session?: IndicatorData }) {
  const t = useText();
  const [expanded, setExpanded] = useState(false);
  const { percent } = contextUsage(session?.usage);
  const remaining = percent === null ? null : 100 - percent;
  const rate = cacheRate(session?.usage);
  const label = indicatorLabel(t, remaining, rate);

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
                data-compacting={isCompacting(session) || undefined}
              >
                <svg
                  className="context-ring"
                  width="16"
                  height="16"
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                >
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
      <PopoverContent className="context-usage-popover" side="top" align="end" sideOffset={8}>
        <ContextUsagePanel session={session} />
      </PopoverContent>
    </Popover>
  );
}

export function CompactionNotice({ session }: { session?: Session }) {
  const t = useText();
  return isCompacting(session) ? (
    <output data-block="div" className="compaction-notice">
      <ListCollapse size={15} aria-hidden="true" />
      <span>
        {t(
          "Optimizing the chat · This may take a few minutes",
          "대화 최적화 중 · 몇 분 정도 걸릴 수 있습니다",
        )}
      </span>
    </output>
  ) : null;
}
