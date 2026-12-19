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
