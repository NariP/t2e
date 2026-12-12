import { useBots } from "@/lib/bots";
import { cacheRate, contextUsage } from "@/lib/context-usage";
import { visibleIn } from "@/lib/orgs";
import { providerName } from "@/lib/providers";
import { type UsageReport, dollars, shortNumber, summary as summarizeUsage } from "@/lib/usage";
import { useOrgSessions, useWorkspaceProjects } from "@/lib/use-workspace";
import type { Session } from "@/lib/workspace";
import { useMemo } from "react";
import type { WorkSeed } from "./project-workspace";
import { Button } from "./ui/button";
import { StatusBadge } from "./ui/status-badge";
import "./insights-panel.css";

export type InsightHotspot = {
  sessionId: string;
  projectId: string;
  projectName: string;
  title: string;
  provider: string;
  botName?: string;
  tokens: number;
  cacheHitRate: number | null;
  corrections: number;
  status: string;
};

export type LocalInsightsSummary = {
  totalSessions: number;
  totalTokens: number;
  avgCacheHitRate: number | null;
  totalCorrections: number;
  hotspots: InsightHotspot[];
  byProject: { projectId: string; name: string; tokens: number; sessions: number }[];
  byBot: { botId: string; name: string; tokens: number; sessions: number }[];
};

type InsightSessionInput = Partial<Session> & {
  botId?: string;
  usage?: unknown;
};

type InsightBotInput = {
  id: string;
  name: string;
  org?: string;
  sessionIds?: string[];
};

type InsightProjectInput = {
  id: string;
  name: string;
  org: string;
  path?: string;
};

function readRawTokenCount(usage: unknown): number {
  const ctxUsed = contextUsage(usage).used;
  if (ctxUsed !== null) return ctxUsed;
  if (!usage || typeof usage !== "object") return 0;
  const record = usage as Record<string, unknown>;
  const fields = [
    record.input_tokens,
    record.output_tokens,
    record.cache_read_input_tokens,
    record.cache_creation_input_tokens,
  ];
  let sum = 0;
  for (const field of fields) {
    if (typeof field === "number" && Number.isFinite(field) && field > 0) {
      sum += field;
    }
  }
  return sum;
}

export function buildLocalInsights(input: {
  org: string;
  projects: InsightProjectInput[];
  bots?: InsightBotInput[];
  sessions: InsightSessionInput[];
}): LocalInsightsSummary {
  const scopedProjects = input.projects.filter(
    (project) => input.org === "all" || visibleIn(project.org, input.org),
  );
  const projectMap = new Map(scopedProjects.map((project) => [project.id, project]));
  const botById = new Map<string, InsightBotInput>();
  const botBySession = new Map<string, InsightBotInput>();
  for (const bot of input.bots ?? []) {
    botById.set(bot.id, bot);
    for (const sid of bot.sessionIds ?? []) {
      botBySession.set(sid, bot);
    }
  }

  const projectAgg = new Map<
    string,
    { projectId: string; name: string; tokens: number; sessions: number }
  >();
  const botAgg = new Map<
    string,
    { botId: string; name: string; tokens: number; sessions: number }
  >();
  const hotspots: InsightHotspot[] = [];
  let totalTokens = 0;
  let totalCorrections = 0;
  let cacheRateSum = 0;
  let cacheRateCount = 0;
  let totalSessions = 0;

  for (const session of input.sessions) {
    if (session.archived) continue;
    const projectId = session.projectId ?? "";
    const project = projectMap.get(projectId);
    if (!project && scopedProjects.length > 0 && input.org !== "all") continue;

    totalSessions += 1;
    const sessionId = session.id ?? `session-${totalSessions}`;
    const tokens = readRawTokenCount(session.usage);
    const cacheHitRate = cacheRate(session.usage);
    const corrections = session.followUps?.length ?? 0;

    totalTokens += tokens;
    totalCorrections += corrections;
    if (cacheHitRate !== null) {
      cacheRateSum += cacheHitRate;
      cacheRateCount += 1;
    }

    const bot =
      (session.botId ? botById.get(session.botId) : undefined) ?? botBySession.get(sessionId);
    const projectName = project?.name ?? (projectId || "일반");

    hotspots.push({
      sessionId,
      projectId,
      projectName,
      title: session.title?.trim() || "제목 없는 세션",
      provider: session.provider ?? "claude",
      botName: bot?.name,
      tokens,
      cacheHitRate,
      corrections,
      status: session.status ?? "idle",
    });

    if (projectId) {
      const prevProj = projectAgg.get(projectId) ?? {
        projectId,
        name: projectName,
        tokens: 0,
        sessions: 0,
      };
      prevProj.tokens += tokens;
      prevProj.sessions += 1;
      projectAgg.set(projectId, prevProj);
    }

    if (bot) {
      const prevBot = botAgg.get(bot.id) ?? {
        botId: bot.id,
        name: bot.name,
        tokens: 0,
        sessions: 0,
      };
      prevBot.tokens += tokens;
      prevBot.sessions += 1;
      botAgg.set(bot.id, prevBot);
    }
  }

  hotspots.sort((a, b) => b.tokens - a.tokens || b.corrections - a.corrections);
  const byProject = [...projectAgg.values()].sort((a, b) => b.tokens - a.tokens);
  const byBot = [...botAgg.values()].sort((a, b) => b.tokens - a.tokens);
  const avgCacheHitRate = cacheRateCount > 0 ? Math.round(cacheRateSum / cacheRateCount) : null;

  return {
    totalSessions,
    totalTokens,
    avgCacheHitRate,
    totalCorrections,
    hotspots,
    byProject,
    byBot,
  };
}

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
  const { allProjects } = useWorkspaceProjects(org);
  const sessions = useOrgSessions(org, "both");
  const bots = useBots();

  const computed = useMemo(
    () =>
      overrideData ??
      buildLocalInsights({
        org,
        projects: allProjects,
        bots,
        sessions,
      }),
    [overrideData, org, allProjects, bots, sessions],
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
  const cacheLabel = resolvedCacheRate === null ? "—" : `${resolvedCacheRate}%`;

  return (
    <div className="tool-pane insights-panel">
      <header className="insights-header">
        <div>
          <h2>로컬 인사이트</h2>
          <p className="insights-subtitle">
            외부 전송 없이 기기 내 세션·토큰·캐시 히트율·반복 수정 지표를 집계합니다.
          </p>
        </div>
        <StatusBadge tone="info">로컬 전용 집계</StatusBadge>
      </header>

      <div className="insights-kpis">
        <div className="insights-kpi">
          <span>분석 세션</span>
          <strong>{computed.totalSessions}개</strong>
        </div>
        <div className="insights-kpi">
          <span>누적 컨텍스트 토큰</span>
          <strong>{shortNumber(computed.totalTokens)}</strong>
          <small>{computed.totalTokens.toLocaleString("en-US")} tok</small>
        </div>
        <div className="insights-kpi">
          <span>평균 캐시 히트율</span>
          <strong>{cacheLabel}</strong>
        </div>
        <div className="insights-kpi">
          <span>후속 수정·재시도</span>
          <strong>{computed.totalCorrections}회</strong>
        </div>
      </div>

      {reportTotals && (
        <section className="insights-section" aria-label="로컬 CLI 사용량 요약">
          <h3>로컬 CLI 기록 합계</h3>
          <div className="insights-meta-row">
            <span>총 토큰 {shortNumber(reportTotals.total)}</span>
            <span>캐시 읽기 {shortNumber(reportTotals.cached)}</span>
            <span>요청 {reportTotals.requests.toLocaleString("en-US")}회</span>
            <span>추정 비용 {dollars(reportTotals.cost)}</span>
          </div>
        </section>
      )}

      <section className="insights-section" aria-label="토큰 핫스팟 세션">
        <div className="insights-section-head">
          <h3>토큰 핫스팟</h3>
          <StatusBadge tone="neutral">{computed.hotspots.length}건</StatusBadge>
        </div>
        {computed.hotspots.length ? (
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
                  <span>{shortNumber(item.tokens)} tok</span>
                  <span>캐시 {item.cacheHitRate === null ? "—" : `${item.cacheHitRate}%`}</span>
                  <span>수정 {item.corrections}회</span>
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
                      열기
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="insights-empty">아직 집계할 활성 세션 데이터가 없어요.</p>
        )}
      </section>

      {(computed.byProject.length > 0 || computed.byBot.length > 0) && (
        <div className="insights-breakdowns">
          {computed.byProject.length > 0 && (
            <section className="insights-section">
              <h3>프로젝트별 비중</h3>
              <ul className="insights-breakdown-list">
                {computed.byProject.slice(0, 6).map((row) => (
                  <li key={row.projectId}>
                    <span>{row.name}</span>
                    <small>
                      {row.sessions}세션 · {shortNumber(row.tokens)} tok
                    </small>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {computed.byBot.length > 0 && (
            <section className="insights-section">
              <h3>봇별 비중</h3>
              <ul className="insights-breakdown-list">
                {computed.byBot.slice(0, 6).map((row) => (
                  <li key={row.botId}>
                    <span>{row.name}</span>
                    <small>
                      {row.sessions}세션 · {shortNumber(row.tokens)} tok
                    </small>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {(turn1Alerts.length > 0 || cacheAlerts.length > 0 || recommendations.length > 0) && (
        <section className="insights-section" aria-label="캐시·첫 턴 진단 경보">
          <div className="insights-section-head">
            <h3>캐시·첫 턴 진단 경보</h3>
            <span className="insights-section-note">로컬 SQLite 실시간 분석</span>
          </div>
          <ul className="insights-breakdown-list">
            {turn1Alerts.slice(0, 4).map((alert) => (
              <li key={`turn1:${alert.runner}:${alert.sessionId}`}>
                <span>
                  <StatusBadge tone="warning">Turn-1 비대화</StatusBadge>{" "}
                  {alert.botId ?? alert.runner} ({alert.sessionId})
                </span>
                <small>{shortNumber(alert.totalInputTokens)} tok</small>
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
                      {alert.reason === "writeBurst" ? "캐시 스래싱" : "캐시 적중 낮음"}
                    </StatusBadge>{" "}
                    {alert.targetId}
                  </span>
                  <small>
                    {alert.turns}턴{rateText}
                  </small>
                </li>
              );
            })}
            {recommendations.slice(0, 4).map((rec) => (
              <li key={`rec:${rec.category}:${rec.targetId}:${rec.message}`}>
                <span>
                  <StatusBadge tone="info">권고</StatusBadge> {rec.message}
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
