import type { Session } from "./workspace";
export function projectSessions(
  sessions: Session[],
  projectId: string,
  archived = false,
  groupId: (id: string) => string = (id) => id,
) {
  return sessions
    .filter(
      (s) =>
        groupId(s.projectId) === projectId && !!s.archived === archived && s.kind !== "bot-chat",
    )
    .sort(
      (a, b) =>
        (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) || a.id.localeCompare(b.id),
    );
}

export function projectGroups(projects: import("./workspace").Project[]) {
  const connected = projects.filter((p) => !p.assistant);
  const path = (s: string | null) => s?.replace(/\/+$/, "") ?? "";
  const groupId = (id: string) => {
    const own = connected.find((p) => p.id === id);
    if (!own || !own.path) return id;
    return (
      connected
        .filter(
          (p) =>
            p.org === own.org &&
            p.path &&
            (p.id === id || path(own.path).startsWith(`${path(p.path)}/`)),
        )
        .sort((a, b) => path(a.path).length - path(b.path).length)[0]?.id || id
    );
  };
  return { groupId, roots: connected.filter((p) => groupId(p.id) === p.id) };
}
