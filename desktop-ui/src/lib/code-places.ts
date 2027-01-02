import type { Text } from "@/features/organizations/language";
import type { BotRow } from "./bots";
import type { Project, Session, Workspace } from "./workspace";

export type CodeScope = { sessionId?: string; projectId: string };
export type CodePlace = CodeScope & { value: string; label: string };
const RECENT_TASKS = 8;

function owner(bots: BotRow[], projectId: string, session?: Session) {
  return bots.find(
    (bot) => bot.id === projectId || bot.id === session?.botId || bot.projectId === projectId,
  );
}

function inScope(bot: BotRow, projects: Project[]) {
  const scope = bot.scope ?? { kind: "projects", ids: [bot.projectId] };
  if (scope.kind === "all") return projects;
  if (scope.kind === "orgs") return projects.filter((p) => scope.orgs.includes(p.org));
  return projects.filter((p) => scope.ids.includes(p.id));
}

export function codePlaces(
  data: Workspace,
  projectId: string,
  sessionId: string | undefined,
  t: Text,
): { direct: CodeScope | null; places: CodePlace[] } {
  const bots = data.bots ?? [];
  const botIds = new Set(bots.map((bot) => bot.id));
  const real = data.projects.filter((p) => !p.assistant && !botIds.has(p.id));
  const names = new Map(real.map((p) => [p.id, p.name]));
  if (names.has(projectId)) return { direct: { projectId, sessionId }, places: [] };

  const current = data.sessions.find((s) => s.id === sessionId);
  const bot = owner(bots, projectId, current);
  const org = data.projects.find((p) => p.id === projectId)?.org ?? "all";
  const projects = bot ? inScope(bot, real) : real.filter((p) => org === "all" || p.org === org);
  const ids = new Set<string>();
  if (current?.kind === "bot-task" && current.featureId?.trim()) ids.add(current.featureId.trim());
  const tasks = data.sessions
    .filter((s) => bot && s.botId === bot.id && s.kind === "bot-task" && names.has(s.projectId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .filter((s) => {
      const key = s.featureId?.trim();
      if (!key) return true;
      if (ids.has(key)) return false;
      ids.add(key);
      return true;
    })
    .slice(0, RECENT_TASKS);
  const opened = current && names.has(current.projectId) ? [current] : [];
  const sessions = [...new Map([...opened, ...tasks].map((s) => [s.id, s])).values()];
  const own =
    current && !names.has(current.projectId)
      ? [
          {
            value: `session:${current.id}`,
            label: t("This chat's folder", "이 대화 폴더"),
            sessionId: current.id,
            projectId: current.projectId,
          },
        ]
      : [];
  return {
    direct: null,
    places: [
      ...own,
      ...sessions.map((s) => ({
        value: `session:${s.id}`,
        label: [s.title, s.featureBranch?.trim(), names.get(s.projectId)]
          .filter(Boolean)
          .join(" · "),
        sessionId: s.id,
        projectId: s.projectId,
      })),
      ...projects.map((p) => ({ value: `project:${p.id}`, label: p.name, projectId: p.id })),
    ],
  };
}

type Places = ReturnType<typeof codePlaces>;
export const samePlaces = (a: Places, b: Places) => JSON.stringify(a) === JSON.stringify(b);
