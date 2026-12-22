import type { Workspace } from "./workspace";

export type RemoteTarget = { project: string; session: string };

export function sessionLink(base: string, project: string, session: string) {
  const url = new URL(base);
  url.searchParams.set("project", project);
  url.searchParams.set("session", session);
  return url.href;
}

export function remoteTarget(search: string): RemoteTarget | null {
  const params = new URLSearchParams(search);
  if (!params.has("session")) return null;
  return { project: params.get("project") ?? "", session: params.get("session") ?? "" };
}

export function linkedSession(workspace: Workspace, target: RemoteTarget) {
  const session = workspace.sessions.find(
    (s) => s.id === target.session && s.projectId === target.project,
  );
  if (session?.kind === "bot-chat") return session;
  return workspace.projects.some((p) => p.id === target.project) ? session : undefined;
}

const latestFirst = (a: { updatedAt: string }, b: { updatedAt: string }) =>
  b.updatedAt.localeCompare(a.updatedAt);

export function startTarget(
  workspace: Workspace,
  requested: string | null,
  remembered: RemoteTarget | null,
) {
  const open = workspace.sessions.filter((s) => !s.archived && s.kind !== "bot-chat");
  if (requested) {
    const session = open.filter((s) => s.projectId === requested).sort(latestFirst)[0];
    const projectId = workspace.projects.find((p) => p.id === requested)?.id;
    return {
      projectId: session?.projectId ?? projectId ?? workspace.projects[0]?.id ?? "",
      session,
    };
  }
  const today = workspace.projects.find((p) => p.assistant && p.id === "today");
  if (today) {
    const session = open.filter((s) => s.projectId === today.id && !s.kind).sort(latestFirst)[0];
    return { projectId: today.id, session };
  }
  const last = remembered ? linkedSession(workspace, remembered) : undefined;
  const session = last && !last.archived ? last : open.sort(latestFirst)[0];
  return { projectId: session?.projectId ?? workspace.projects[0]?.id ?? "", session };
}
