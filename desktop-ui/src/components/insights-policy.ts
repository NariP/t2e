import type { Text } from "@/features/organizations/language";
import { cacheRate, contextUsage } from "@/lib/context-usage";
import { visibleIn } from "@/lib/orgs";
import { currentText } from "@/lib/translation";
import type { Session } from "@/lib/workspace";

export type InsightHotspot = {
  sessionId: string;
  projectId: string;
  projectName: string;
  title: string;
  provider: string;
  botName?: string;
  tokens: number;
  cacheHitRate: number | null;
  pendingFollowUps: number;
  status: string;
};

export type LocalInsightsSummary = {
  totalSessions: number;
  totalTokens: number;
  avgCacheHitRate: number | null;
  totalPendingFollowUps: number;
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
  path?: string | null;
};

export function buildLocalInsights(
  input: {
    org: string;
    projects: InsightProjectInput[];
    bots?: InsightBotInput[];
    sessions: InsightSessionInput[];
  },
  t: Text = currentText(),
): LocalInsightsSummary {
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
  let totalPendingFollowUps = 0;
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
    const tokens = contextUsage(session.usage).used ?? 0;
    const cacheHitRate = cacheRate(session.usage);
    const pendingFollowUps = session.followUps?.length ?? 0;

    totalTokens += tokens;
    totalPendingFollowUps += pendingFollowUps;
    if (cacheHitRate !== null) {
      cacheRateSum += cacheHitRate;
      cacheRateCount += 1;
    }

    const bot =
      (session.botId ? botById.get(session.botId) : undefined) ?? botBySession.get(sessionId);
    const projectName = project?.name ?? (projectId || t("General", "일반"));

    hotspots.push({
      sessionId,
      projectId,
      projectName,
      title: session.title?.trim() || t("Untitled session", "제목 없는 세션"),
      provider: session.provider ?? "claude",
      botName: bot?.name,
      tokens,
      cacheHitRate,
      pendingFollowUps,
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

  hotspots.sort((a, b) => b.tokens - a.tokens || b.pendingFollowUps - a.pendingFollowUps);
  const byProject = [...projectAgg.values()].sort((a, b) => b.tokens - a.tokens);
  const byBot = [...botAgg.values()].sort((a, b) => b.tokens - a.tokens);
  const avgCacheHitRate = cacheRateCount > 0 ? Math.round(cacheRateSum / cacheRateCount) : null;

  return {
    totalSessions,
    totalTokens,
    avgCacheHitRate,
    totalPendingFollowUps,
    hotspots,
    byProject,
    byBot,
  };
}

export const insightCounts = (t: Text) => ({
  sessions: (count: number) =>
    count === 1
      ? t("1 session", "{count}개", { count })
      : t("{count} sessions", "{count}개", { count }),
  pending: (count: number) =>
    count === 1
      ? t("1 request", "{count}건", { count })
      : t("{count} requests", "{count}건", { count }),
  hotspots: (count: number) =>
    count === 1
      ? t("1 session", "{count}건", { count })
      : t("{count} sessions", "{count}건", { count }),
  requests: (count: number, shown: string) =>
    count === 1
      ? t("1 request", "요청 {shown}회", { shown })
      : t("{shown} requests", "요청 {shown}회", { shown }),
  waiting: (count: number) => t("{count} waiting", "대기 {count}건", { count }),
  share: (count: number, tokens: string) =>
    count === 1
      ? t("1 session · {tokens} tok", "{count}세션 · {tokens} tok", { count, tokens })
      : t("{count} sessions · {tokens} tok", "{count}세션 · {tokens} tok", { count, tokens }),
  turns: (count: number) =>
    count === 1 ? t("1 turn", "{count}턴", { count }) : t("{count} turns", "{count}턴", { count }),
});
