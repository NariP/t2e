import { create } from "zustand";
import { botOrg } from "./bot-org.ts";
import { readStoredJson, watchStored, writeStoredJson } from "./stored.ts";
import type { Workspace } from "./workspace";
export type HideSettings = {
  on: boolean;
  orgs: string[];
  bots: string[];
  shared: boolean;
};
const KEY = "t2e.hide";
const initial: HideSettings = { on: false, orgs: [], bots: [], shared: true };
const load = (): HideSettings => ({
  ...initial,
  ...readStoredJson<Partial<HideSettings>>(KEY, {}),
});
export const useHide = create<HideSettings>(() => load());
export function setHide(patch: Partial<HideSettings>) {
  const next = { ...useHide.getState(), ...patch };
  useHide.setState(next, true);
  writeStoredJson(KEY, next);
}
watchStored(KEY, () => {
  const next = load();
  if (JSON.stringify(next) !== JSON.stringify(useHide.getState())) useHide.setState(next, true);
});
export const hidesOrg = (hide: HideSettings, org: string | undefined | null) =>
  hide.on && !!org && hide.orgs.includes(org);
export const visibleOrgs = <T extends string>(hide: HideSettings, orgs: readonly T[]): T[] =>
  orgs.filter((org) => !hidesOrg(hide, org));
type BotLike = {
  id: string;
  projectId: string;
  scope?: Parameters<typeof botOrg>[0]["scope"];
  sessionIds?: string[];
  chatSessionId?: string;
  chatHistory?: string[];
};
export const hidesBot = (hide: HideSettings, bot: BotLike, projects: Workspace["projects"]) =>
  hide.on && (hide.bots.includes(bot.id) || hide.orgs.includes(botOrg(bot, projects)));
const views = new WeakMap<Workspace, { hide: HideSettings; view: Workspace }>();
let last: { hide: HideSettings; view: Workspace } | undefined;
const steady = <T>(next: T[] | undefined, old: T[] | undefined) =>
  next && old && next.length === old.length && next.every((value, i) => value === old[i])
    ? old
    : next;
export function visibleWorkspace(data: Workspace, hide: HideSettings): Workspace {
  if (!hide.on || (!hide.orgs.length && !hide.bots.length)) return data;
  const cached = views.get(data);
  if (cached && cached.hide === hide) return cached.view;
  const before = last && last.hide === hide ? last.view : undefined;
  const projects = data.projects.filter((p) => !hide.orgs.includes(p.org));
  const shown = new Set(projects.map((p) => p.id));
  const gone = (data.bots ?? []).filter((bot) => hidesBot(hide, bot, data.projects));
  const goneIds = new Set(gone.map((bot) => bot.id));
  const sessions = new Set<string>();
  for (const bot of gone) {
    for (const id of [bot.chatSessionId, ...(bot.chatHistory ?? [])]) if (id) sessions.add(id);
    if (hide.shared) for (const id of bot.sessionIds ?? []) sessions.add(id);
  }
  const view: Workspace = {
    ...data,
    projects: steady(projects, before?.projects) ?? projects,
    sessions:
      steady(
        data.sessions.filter(
          (s) =>
            shown.has(s.projectId) && !sessions.has(s.id) && !(s.botId && goneIds.has(s.botId)),
        ),
        before?.sessions,
      ) ?? [],
    bots: steady(
      data.bots?.filter((bot) => !goneIds.has(bot.id)),
      before?.bots,
    ),
    suggestions: steady(
      data.suggestions?.filter((s) => !s.botId || !goneIds.has(s.botId)),
      before?.suggestions,
    ),
  };
  views.set(data, { hide, view });
  last = { hide, view };
  return view;
}
export function withoutHiddenOrgs<T>(value: T, hide: HideSettings): T {
  if (!hide.on || !hide.orgs.length) return value;
  const orgs = new Set(hide.orgs);
  const hiddenItem = (item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const row = item as { org?: unknown; organization?: unknown; organizations?: unknown };
    if (typeof row.org === "string" && orgs.has(row.org)) return true;
    if (typeof row.organization === "string" && orgs.has(row.organization)) return true;
    if (Array.isArray(row.organizations))
      return row.organizations.some((id) => typeof id === "string" && orgs.has(id));
    return false;
  };
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      let changed = false;
      const out: unknown[] = [];
      for (const item of node) {
        if (hiddenItem(item)) {
          changed = true;
          continue;
        }
        const next = walk(item);
        if (next !== item) changed = true;
        out.push(next);
      }
      return changed ? out : node;
    }
    if (node && typeof node === "object" && Object.getPrototypeOf(node) === Object.prototype) {
      let changed = false;
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(node)) {
        const next = walk(item);
        if (next !== item) changed = true;
        out[key] = next;
      }
      return changed ? out : node;
    }
    return node;
  };
  return walk(value) as T;
}
