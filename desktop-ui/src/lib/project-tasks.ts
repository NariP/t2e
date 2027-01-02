import type { BotRow } from "./bots";
import type { Project, Session } from "./workspace";

export const projectTaskSessions = (sessions: Session[], projectId: string) =>
  sessions.filter((s) => s.projectId === projectId && s.kind === "bot-task");

const NO_BOT: BotRow = {
  id: "",
  key: "",
  name: "",
  responsibility: "",
  reason: "",
  provider: "claude",
  skills: [],
  memory: "",
  revision: 0,
  status: "active",
  projectId: "",
  scope: { kind: "all" },
  sessionIds: [],
  taskInfo: {},
  chatHistory: [],
  dailyReport: { enabled: false, time: "" },
  autonomy: "suggest",
  chain: 0,
};

export function projectBot(project: Pick<Project, "id" | "name">, origin?: BotRow): BotRow {
  return { ...(origin ?? NO_BOT), id: project.id, name: project.name, projectId: project.id };
}
