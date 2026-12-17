import { useMemo } from "react";
import { useStore } from "zustand";
import { type StoreApi, createStore } from "zustand/vanilla";
import {
  currentWorkspace,
  perWorkspace,
  sameList,
  sameRows,
  useSyncedProjects,
  useWorkspaceSelect,
} from "./bots";
import { visibleIn } from "./orgs.ts";
import { type Project, type Session, type Workspace, remoteWorkspace } from "./workspace";
import { workspaceStore } from "./workspace-store";
export type OrgScope = {
  projects: Project[];
  assistantProjects: Project[];
  allProjects: Project[];
  sessions: Session[];
  assistantSessions: Session[];
};
const scopes = new Map<string, (data: Workspace) => OrgScope>();
export function orgScope(org: string, data: Workspace): OrgScope {
  let scope = scopes.get(org);
  if (!scope) {
    scope = perWorkspace((data) => {
      const assistantProjects = data.projects.filter(
        (p) => p.assistant && (org === "all" || p.org === org),
      );
      const assistantIds = new Set(assistantProjects.map((p) => p.id));
      const projects = data.projects.filter((p) => !p.assistant && visibleIn(p.org, org));
      const ids = new Set(projects.map((p) => p.id));
      return {
        projects,
        assistantProjects,
        allProjects: [...projects, ...assistantProjects],
        assistantSessions: data.sessions.filter(
          (s) => assistantIds.has(s.projectId) && s.kind !== "bot-chat",
        ),
        sessions: data.sessions
          .filter((s) => ids.has(s.projectId) && s.kind !== "bot-chat")
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      };
    });
    scopes.set(org, scope);
  }
  return scope(data);
}
export const currentOrgScope = (org: string) => orgScope(org, currentWorkspace());
export function currentToday(sessions: Session[], projectId?: string) {
  return sessions
    .filter((s) => s.projectId === projectId && !s.archived && !s.kind)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}
export function todayHistoryId(org: string, id: string) {
  const { assistantProjects, assistantSessions } = currentOrgScope(org);
  const project = assistantProjects.find((p) => p.org === org);
  return currentToday(assistantSessions, project?.id)?.id === id ? "" : id;
}
export type SessionSource = "projects" | "assistant" | "both";
function sessionsOf(scope: OrgScope, from: SessionSource) {
  if (from === "projects") return scope.sessions;
  if (from === "assistant") return scope.assistantSessions;
  return [...scope.sessions, ...scope.assistantSessions];
}
export function useOrgSessionRows<T extends object>(
  org: string,
  row: (session: Session) => T | undefined,
  from: SessionSource = "projects",
): T[] {
  return useWorkspaceSelect((data) => {
    const rows: T[] = [];
    for (const s of sessionsOf(orgScope(org, data), from)) {
      const r = row(s);
      if (r) rows.push(r);
    }
    return rows;
  }, sameRows);
}
export function useOrgSessions(org: string, from: SessionSource): Session[] {
  return useWorkspaceSelect((data) => sessionsOf(orgScope(org, data), from), sameList);
}
const errorStore: Pick<
  StoreApi<{ error: string }>,
  "getState" | "getInitialState" | "subscribe"
> = remoteWorkspace ? createStore(() => ({ error: "" })) : workspaceStore;
export function useWorkspaceError() {
  return useStore(errorStore, (state) => state.error);
}
export function useWorkspaceProjects(org: string) {
  const all = useSyncedProjects();
  return useMemo(() => {
    const assistantProjects = all.filter((p) => p.assistant && (org === "all" || p.org === org));
    const projects = all.filter((p) => !p.assistant && visibleIn(p.org, org));
    return { projects, assistantProjects, allProjects: [...projects, ...assistantProjects] };
  }, [all, org]);
}
