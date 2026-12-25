import { PROVIDERS, type Provider } from "./providers.ts";
import { currentText } from "./translation.ts";
export type Pane = {
  id: string;
  projectId?: string;
  groupId?: string;
  sessionId?: string;
  provider: Provider;
  title: string;
  projectName?: string;
  weight: number;
};
export type DeskTab = { id: string; panes: Pane[]; focused: string };
export type Desk = { tabs: DeskTab[]; active: string };
const uid = () => crypto.randomUUID();
export function newPane(source?: Partial<Pane>): Pane {
  const t = currentText();
  return { id: uid(), provider: "claude", title: t("New chat", "새 대화"), weight: 1, ...source };
}
export function newTab(pane = newPane()): DeskTab {
  return { id: uid(), panes: [pane], focused: pane.id };
}
export function fresh(): Desk {
  const tab = newTab();
  return { tabs: [tab], active: tab.id };
}
export function currentTab(d: Desk): DeskTab {
  return d.tabs.find((t) => t.id === d.active) || d.tabs[0] || newTab();
}
export function focusedPane(t: DeskTab): Pane {
  return t.panes.find((p) => p.id === t.focused) || t.panes[0] || newPane();
}
export function projectId(t: DeskTab) {
  return t.panes[0]?.groupId || t.panes[0]?.projectId;
}
export function changeTab(d: Desk, id: string, fn: (t: DeskTab) => DeskTab): Desk {
  return { ...d, tabs: d.tabs.map((t) => (t.id === id ? fn(t) : t)) };
}
export function select(d: Desk, id: string): Desk {
  return d.tabs.some((t) => t.id === id) ? { ...d, active: id } : d;
}
export function focusSession(d: Desk, sessionId: string): Desk | undefined {
  const tab = d.tabs.find((t) => t.panes.some((p) => p.sessionId === sessionId));
  if (!tab) return;
  return {
    ...changeTab(d, tab.id, (t) => ({
      ...t,
      focused: t.panes.find((p) => p.sessionId === sessionId)?.id ?? t.focused,
    })),
    active: tab.id,
  };
}
export function addTab(d: Desk, pane: Pane): Desk {
  if (pane.sessionId) {
    const existing = focusSession(d, pane.sessionId);
    if (existing) return existing;
  }
  const target = d.tabs.find((t) => projectId(t) === (pane.groupId || pane.projectId));
  if (target)
    return {
      ...changeTab(d, target.id, (t) => ({ ...t, panes: [...t.panes, pane], focused: pane.id })),
      active: target.id,
    };
  const tab = newTab(pane);
  const tabs = d.tabs.filter((t) => projectId(t) || t.panes.some((p) => p.sessionId));
  return { tabs: [...tabs, tab], active: tab.id };
}
export function openProject(d: Desk, id: string, name?: string): Desk {
  const target = d.tabs.find((t) => projectId(t) === id);
  return target ? select(d, target.id) : addTab(d, newPane({ projectId: id, projectName: name }));
}
export function split(d: Desk): Desk {
  const t = currentTab(d);
  const p = focusedPane(t);
  if (!p.projectId) return d;
  return addTab(
    d,
    newPane({
      projectId: p.projectId,
      groupId: p.groupId,
      projectName: p.projectName,
      provider: p.provider,
    }),
  );
}
export function closeTab(d: Desk, id: string): Desk {
  const at = d.tabs.findIndex((t) => t.id === id);
  const tabs = d.tabs.filter((t) => t.id !== id);
  const next = tabs[Math.max(0, at - 1)];
  return next ? { tabs, active: d.active === id ? next.id : d.active } : fresh();
}
export function closePane(d: Desk): Desk {
  const t = currentTab(d);
  if (t.panes.length === 1) return closeTab(d, t.id);
  const at = t.panes.findIndex((p) => p.id === t.focused);
  const panes = t.panes.filter((p) => p.id !== t.focused);
  const next = panes[Math.max(0, at - 1)];
  return next ? changeTab(d, t.id, (t) => ({ ...t, panes, focused: next.id })) : closeTab(d, t.id);
}
export function selectPane(d: Desk, tabId: string, id: string): Desk {
  return changeTab(d, tabId, (t) => (t.panes.some((p) => p.id === id) ? { ...t, focused: id } : t));
}
export function reorderPane(d: Desk, tabId: string, id: string, direction: -1 | 1): Desk {
  return changeTab(d, tabId, (t) => {
    const i = t.panes.findIndex((p) => p.id === id);
    const j = i + direction;
    const a = t.panes[i];
    const b = t.panes[j];
    if (i < 0 || !a || !b) return t;
    const panes = [...t.panes];
    panes[i] = b;
    panes[j] = a;
    return { ...t, panes };
  });
}
export function dropPane(
  d: Desk,
  tabId: string,
  id: string,
  targetId: string,
  after: boolean,
): Desk {
  return changeTab(d, tabId, (t) => {
    const source = t.panes.find((p) => p.id === id);
    if (!source || id === targetId || !t.panes.some((p) => p.id === targetId)) return t;
    const panes = t.panes.filter((p) => p.id !== id);
    const at = panes.findIndex((p) => p.id === targetId) + (after ? 1 : 0);
    panes.splice(at, 0, source);
    return { ...t, panes, focused: id };
  });
}
function valid(p: Pane) {
  return p && typeof p.id === "string" && (PROVIDERS as readonly string[]).includes(p.provider);
}
export function groupProjects(d: Desk): Desk {
  const activePane = focusedPane(currentTab(d));
  const groups = new Map<string, DeskTab>();
  const seen = new Set<string>();
  for (const t of d.tabs)
    for (const p of t.panes) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      const key = p.groupId || p.projectId || "";
      const existing = groups.get(key);
      if (existing) {
        existing.panes.push(p);
        if (
          p.id === activePane.id ||
          (p.id === t.focused && !existing.panes.some((v) => v.id === activePane.id))
        )
          existing.focused = p.id;
      } else
        groups.set(key, {
          id: [...groups.values()].some((g) => g.id === t.id) ? uid() : t.id,
          panes: [p],
          focused: p.id,
        });
    }
  const tabs = [...groups.values()];
  const first = tabs[0];
  return first
    ? {
        tabs,
        active: tabs.find((t) => t.panes.some((p) => p.id === activePane.id))?.id || first.id,
      }
    : fresh();
}
function grouped(tabs: DeskTab[], active?: string): Desk {
  const first = tabs[0];
  return first ? groupProjects({ tabs, active: active || first.id }) : fresh();
}
export function restore(value: unknown, legacy?: unknown): Desk {
  const d = value as Desk;
  if (
    d?.tabs?.length &&
    d.tabs.every(
      (t) => t.panes?.length && t.panes.every(valid) && t.panes.some((p) => p.id === t.focused),
    ) &&
    d.tabs.some((t) => t.id === d.active)
  )
    return groupProjects(d);
  const flat = value as { tabs?: Pane[]; visible?: string[]; active?: string };
  if (flat?.tabs?.length && flat.tabs.every(valid)) {
    const tabs = flat.tabs.map((p) => newTab(p));
    return grouped(tabs, tabs.find((t) => t.focused === flat.active)?.id);
  }
  const old = legacy as {
    panes?: { active: string; weight: number }[];
    tabs?: Record<string, Pane>;
  };
  if (old?.tabs) {
    const panes = Object.values(old.tabs).filter(valid);
    if (panes.length) {
      const tabs = panes.map((p) =>
        newTab({ ...p, weight: old.panes?.find((v) => v.active === p.id)?.weight || 1 }),
      );
      return grouped(tabs);
    }
  }
  return fresh();
}

export function retainProjects(d: Desk, ids: Set<string>): Desk {
  let next = d;
  for (const tab of d.tabs) {
    const id = projectId(tab);
    if (id && !ids.has(id)) next = closeTab(next, tab.id);
  }
  return next;
}

export function reconcileProjects(
  d: Desk,
  removed: Set<string>,
  groupId: (id: string) => string,
): Desk {
  const tabs = d.tabs
    .map((t) => ({
      ...t,
      panes: t.panes
        .filter((p) => !p.projectId || !removed.has(p.projectId))
        .map((p) => ({ ...p, groupId: p.projectId ? groupId(p.projectId) : undefined })),
    }))
    .filter((t) => t.panes.length);
  if (!tabs.length) return fresh();
  for (const t of tabs) {
    const first = t.panes[0];
    if (first && !t.panes.some((p) => p.id === t.focused)) t.focused = first.id;
  }
  return grouped(tabs, tabs.some((t) => t.id === d.active) ? d.active : undefined);
}

export function visibleDesk(d: Desk, hiddenProjectIds: Set<string>): Desk {
  if (!hiddenProjectIds.size) return d;
  const tabs = d.tabs
    .map((t) => {
      const panes = t.panes.filter((p) => !p.projectId || !hiddenProjectIds.has(p.projectId));
      const focused = panes.some((p) => p.id === t.focused) ? t.focused : panes[0]?.id || "";
      return { ...t, panes, focused };
    })
    .filter((t) => t.panes.length);
  const first = tabs[0];
  if (!first) return fresh();
  return { tabs, active: tabs.some((t) => t.id === d.active) ? d.active : first.id };
}
