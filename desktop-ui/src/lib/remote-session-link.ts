import type { Session, Workspace } from "./workspace";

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

export function conversationSearch(project: string, session: string) {
  return `?${new URLSearchParams({ project, session })}`;
}

export function withoutConversation(href: string) {
  const url = new URL(href);
  if (!url.searchParams.has("project") && !url.searchParams.has("session")) return null;
  url.searchParams.delete("project");
  url.searchParams.delete("session");
  return url.href;
}

export function buildSignature(html: string) {
  const scripts = [...html.matchAll(/<script\b[^>]*>/g)]
    .filter(([tag]) => /\btype="module"/.test(tag))
    .flatMap(([tag]) => /\bsrc="([^"]+)"/.exec(tag)?.[1] ?? []);
  return scripts.length ? scripts.join("\n") : null;
}

const latestFirst = (a: { updatedAt: string }, b: { updatedAt: string }) =>
  b.updatedAt.localeCompare(a.updatedAt);

const openSessions = (workspace: Workspace) =>
  workspace.sessions.filter((s) => !s.archived && s.kind !== "bot-chat");

export function todayTarget(workspace: Workspace) {
  const today = workspace.projects.find((p) => p.assistant && p.id === "today");
  if (!today) return null;
  const session = openSessions(workspace)
    .filter((s) => s.projectId === today.id && !s.kind)
    .sort(latestFirst)[0];
  return { projectId: today.id, session };
}

export function targetAfterReturn(workspace: Workspace, viewed: Session | undefined) {
  if (!viewed || viewed.archived) return null;
  const now = workspace.sessions.find((s) => s.id === viewed.id);
  return now && !now.archived ? null : todayTarget(workspace);
}

export function startTarget(
  workspace: Workspace,
  requested: string | null,
  remembered: RemoteTarget | null,
) {
  const open = openSessions(workspace);
  if (requested) {
    const session = open.filter((s) => s.projectId === requested).sort(latestFirst)[0];
    const projectId = workspace.projects.find((p) => p.id === requested)?.id;
    return {
      projectId: session?.projectId ?? projectId ?? workspace.projects[0]?.id ?? "",
      session,
    };
  }
  const linked = remembered ? linkedSession(workspace, remembered) : undefined;
  const last = linked?.archived ? undefined : linked;
  if (last) return { projectId: last.projectId, session: last };
  const today = todayTarget(workspace);
  if (today) return today;
  const session = open.sort(latestFirst)[0];
  return { projectId: session?.projectId ?? workspace.projects[0]?.id ?? "", session };
}
