import { useText } from "@/features/organizations/language";
import { useBots } from "@/lib/bots";
import { formatNumber } from "@/lib/format";
import { providerName } from "@/lib/providers";
import {
  type UsageReport,
  estimateLabel,
  shortNumber,
  summary as summarizeUsage,
} from "@/lib/usage";
import { useOrgSessions, useWorkspaceProjects } from "@/lib/use-workspace";
import { useMemo } from "react";
import { type LocalInsightsSummary, buildLocalInsights, insightCounts } from "./insights-policy";
import type { WorkSeed } from "./project-workspace";
import { Button } from "./ui/button";
import { StatusBadge } from "./ui/status-badge";
import "./insights-panel.css";

export {
  buildLocalInsights,
  type InsightHotspot,
  type LocalInsightsSummary,
} from "./insights-policy";

export function InsightsPanel({
  org,
  report,
  onOpenSession,
  overrideData,
}: {
  org: string;
  report?: UsageReport | null;
  onOpenSession?: (seed: WorkSeed) => void;
  overrideData?: LocalInsightsSummary;
}) {
  const t = useText();
  const { allProjects } = useWorkspaceProjects(org);
  const sessions = useOrgSessions(org, "both");
  const bots = useBots();

  const computed = useMemo(
    () =>
      overrideData ??
      buildLocalInsights(
        {
          org,
          projects: allProjects,
          bots,
          sessions,
        },
        t,
      ),
    [overrideData, org, allProjects, bots, sessions, t],
  );

  const reportTotals = report?.rows.length ? summarizeUsage(report.rows) : null;
  const backendInsights = report?.insights;
  const cacheAlerts = backendInsights?.cacheAlerts ?? [];
  const turn1Alerts = backendInsights?.turn1Alerts ?? [];
  const rawRecommendations = backendInsights?.recommendations ?? [];
  const seenRecs = new Set<string>();
  const recommendations = rawRecommendations.filter((rec) => {
    const key = `${rec.category}:${rec.targetId}:${rec.message}`;
    if (seenRecs.has(key)) return false;
    seenRecs.add(key);
    return true;
  });
  let resolvedCacheRate = computed.avgCacheHitRate;
  if (resolvedCacheRate === null && typeof backendInsights?.cacheHitRate === "number") {
    resolvedCacheRate = Math.round(backendInsights.cacheHitRate * 100);
  }
  const counts = insightCounts(t);
  const cacheLabel = resolvedCacheRate === null ? "—" : `${resolvedCacheRate}%`;

  return (
    <div className="tool-pane insights-panel">
      <header className="insights-header">
        <div>
          <h2>{t("Local insights", "로컬 인사이트")}</h2>
          <p className="insights-subtitle">
            {t(
              "Totals each session's current context, cache hit rate and pending follow-ups on this device, without sending anything out.",
              "외부 전송 없이 이 기기에서 세션별 현재 컨텍스트, 캐시 히트율, 대기 중인 후속 요청을 집계합니다.",
            )}
          </p>
        </div>
        <StatusBadge tone="info">{t("Local-only totals", "로컬 전용 집계")}</StatusBadge>
      </header>

      <div className="insights-kpis">
        <div className="insights-kpi">
          <span>{t("Sessions analyzed", "분석 세션")}</span>
          <strong>{counts.sessions(computed.totalSessions)}</strong>
        </div>
        <div className="insights-kpi">
          <span>{t("Current context total", "현재 컨텍스트 합계")}</span>
          <strong>{shortNumber(computed.totalTokens)}</strong>
          <small>
            {formatNumber(computed.totalTokens)} {"tok" as const}
          </small>
        </div>
        <div className="insights-kpi">
          <span>{t("Average cache hit rate", "평균 캐시 히트율")}</span>
          <strong>{cacheLabel}</strong>
        </div>
        <div className="insights-kpi">
          <span>{t("Pending follow-ups", "대기 중인 후속 요청")}</span>
          <strong>{counts.pending(computed.totalPendingFollowUps)}</strong>
        </div>
      </div>

      {reportTotals && (
        <section
          className="insights-section"
          aria-label={t("Local CLI usage summary", "로컬 CLI 사용량 요약")}
        >
          <h3>{t("Local CLI totals", "로컬 CLI 기록 합계")}</h3>
          <div className="insights-meta-row">
            <span>
              {t("Total tokens {count}", "총 토큰 {count}", {
                count: shortNumber(reportTotals.total),
              })}
            </span>
            <span>
              {t("Cache reads {count}", "캐시 읽기 {count}", {
                count: shortNumber(reportTotals.cached),
              })}
            </span>
            <span>
              {counts.requests(reportTotals.requests, formatNumber(reportTotals.requests))}
            </span>
            <span>
              {t("Estimated cost {cost}", "추정 비용 {cost}", {
                cost: estimateLabel(
                  t,
                  reportTotals.priced ? reportTotals.cost : null,
                  reportTotals.unpriced > 0,
                ),
              })}
            </span>
          </div>
        </section>
      )}

      <section
        className="insights-section"
        aria-label={t("Token hotspot sessions", "토큰 핫스팟 세션")}
      >
        <div className="insights-section-head">
          <h3>{t("Token hotspots", "토큰 핫스팟")}</h3>
          <StatusBadge tone="neutral">{counts.hotspots(computed.hotspots.length)}</StatusBadge>
        </div>
        {computed.hotspots.length > 0 && (
          <ul className="insights-hotspot-list">
            {computed.hotspots.slice(0, 10).map((item) => (
              <li key={item.sessionId} className="insights-hotspot-item">
                <div className="insights-hotspot-main">
                  <strong>{item.title}</strong>
                  <div className="insights-hotspot-tags">
                    <StatusBadge tone="neutral">{item.projectName}</StatusBadge>
                    <StatusBadge tone="neutral">{providerName(item.provider, true)}</StatusBadge>
                    {item.botName && <StatusBadge tone="info">{item.botName}</StatusBadge>}
                  </div>
                </div>
                <div className="insights-hotspot-stats">
                  <span>
                    {shortNumber(item.tokens)} {"tok" as const}
                  </span>
                  <span>
                    {t("Cache {rate}", "캐시 {rate}", {
                      rate: item.cacheHitRate === null ? "—" : `${item.cacheHitRate}%`,
                    })}
                  </span>
                  <span>{counts.waiting(item.pendingFollowUps)}</span>
                  {onOpenSession && item.projectId && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        onOpenSession({
                          projectId: item.projectId,
                          sessionId: item.sessionId,
                          prompt: "",
                          nonce: Date.now(),
                          provider:
                            item.provider === "codex" || item.provider === "gemini"
                              ? item.provider
                              : "claude",
                        })
                      }
                    >
                      {t("Open", "열기")}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {computed.hotspots.length === 0 && (
          <p className="insights-empty">
            {t("No active session data to total yet.", "아직 집계할 활성 세션 데이터가 없어요.")}
          </p>
        )}
      </section>

      {(computed.byProject.length > 0 || computed.byBot.length > 0) && (
        <div className="insights-breakdowns">
          {computed.byProject.length > 0 && (
            <section className="insights-section">
              <h3>{t("Share by project", "프로젝트별 비중")}</h3>
              <ul className="insights-breakdown-list">
                {computed.byProject.slice(0, 6).map((row) => (
                  <li key={row.projectId}>
                    <span>{row.name}</span>
                    <small>{counts.share(row.sessions, shortNumber(row.tokens))}</small>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {computed.byBot.length > 0 && (
            <section className="insights-section">
              <h3>{t("Share by bot", "봇별 비중")}</h3>
              <ul className="insights-breakdown-list">
                {computed.byBot.slice(0, 6).map((row) => (
                  <li key={row.botId}>
                    <span>{row.name}</span>
                    <small>{counts.share(row.sessions, shortNumber(row.tokens))}</small>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {(turn1Alerts.length > 0 || cacheAlerts.length > 0 || recommendations.length > 0) && (
        <section
          className="insights-section"
          aria-label={t("Cache and first-turn alerts", "캐시·첫 턴 진단 경보")}
        >
          <div className="insights-section-head">
            <h3>{t("Cache and first-turn alerts", "캐시·첫 턴 진단 경보")}</h3>
            <span className="insights-section-note">
              {t("Live analysis of local SQLite", "로컬 SQLite 실시간 분석")}
            </span>
          </div>
          <ul className="insights-breakdown-list">
            {turn1Alerts.slice(0, 4).map((alert) => (
              <li key={`turn1:${alert.runner}:${alert.sessionId}`}>
                <span>
                  <StatusBadge tone="warning">{t("Turn-1 bloat", "Turn-1 비대화")}</StatusBadge>{" "}
                  {alert.botId ?? alert.runner} ({alert.sessionId})
                </span>
                <small>
                  {shortNumber(alert.totalInputTokens)} {"tok" as const}
                </small>
              </li>
            ))}
            {cacheAlerts.slice(0, 4).map((alert) => {
              const rateText =
                typeof alert.cacheHitRate === "number"
                  ? ` · ${Math.round(alert.cacheHitRate * 100)}%`
                  : "";
              return (
                <li key={`cache:${alert.entity}:${alert.targetId}:${alert.reason}`}>
                  <span>
                    <StatusBadge tone="warning">
                      {alert.reason === "writeBurst"
                        ? t("Cache thrashing", "캐시 스래싱")
                        : t("Low cache hits", "캐시 적중 낮음")}
                    </StatusBadge>{" "}
                    {alert.targetId}
                  </span>
                  <small>
                    {counts.turns(alert.turns)}
                    {rateText}
                  </small>
                </li>
              );
            })}
            {recommendations.slice(0, 4).map((rec) => (
              <li key={`rec:${rec.category}:${rec.targetId}:${rec.message}`}>
                <span>
                  <StatusBadge tone="info">{t("Recommendation", "권고")}</StatusBadge> {rec.message}
                </span>
                <small>{rec.targetId}</small>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
