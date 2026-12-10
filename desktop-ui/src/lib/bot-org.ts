import type { BotScope } from "./bots";
import { ORGS, SHARED } from "./orgs.ts";
type ProjectOrg = { id: string; org: string };
export function botOrg(
  bot: { scope?: BotScope; projectId: string },
  projects: ProjectOrg[],
): string {
  const scope = bot.scope ?? { kind: "projects", ids: [bot.projectId] };
  if (scope.kind === "orgs") return scope.orgs[0] ?? SHARED;
  if (scope.kind === "all") return SHARED;
  return (
    projects.find((p) => scope.ids.includes(p.id))?.org ??
    projects.find((p) => p.id === bot.projectId)?.org ??
    SHARED
  );
}
const groups = () => [
  ...[...ORGS].reverse().map((o) => ({ id: o.id, label: o.label })),
  { id: SHARED, label: SHARED },
];
export function groupByOrg<T>(rows: T[], orgOf: (row: T) => string) {
  const BOT_ORG_GROUPS = groups();
  const known = BOT_ORG_GROUPS.map((g) => ({ ...g, rows: rows.filter((r) => orgOf(r) === g.id) }));
  const others = [
    ...new Set(rows.map(orgOf).filter((o) => !BOT_ORG_GROUPS.some((g) => g.id === o))),
  ].map((o) => ({ id: o, label: o, rows: rows.filter((r) => orgOf(r) === o) }));
  return [...known, ...others].filter((g) => g.rows.length);
}
