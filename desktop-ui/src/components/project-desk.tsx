import { hidesOrg, useHide } from "@/lib/hide-mode";
import * as layout from "@/lib/project-layout";
import { projectGroups } from "@/lib/project-navigation";
import { signals } from "@/lib/signals";
import { readStored, writeStored, writeStoredJson } from "@/lib/stored";
import { useWindowEvent } from "@/lib/use-event";
import { usePaneFocus } from "@/lib/use-pane-focus";
import type { Project } from "@/lib/workspace";
import { workspaceLoaded, workspaceStore } from "@/lib/workspace-store";
import { GripVertical, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { AgentMark } from "./agent-mark";
import { setAttachmentDraft } from "./composer-attachments";
import { CopyIdButton } from "./copy-id-button";
import { ProjectNavigator } from "./project-navigator";
import { ProjectWorkspace, type WorkSeed } from "./project-workspace";
import { Timed } from "./render-probe";
import { Button } from "./ui/button";
const key = "t2e.project-desk.v6";
function load(org: string) {
  try {
    return layout.restore(
      JSON.parse(
        readStored(`${key}:${org}`) ||
          readStored(`t2e.project-desk.v5:${org}`) ||
          readStored(`t2e.project-desk.v4:${org}`) ||
          readStored(`t2e.project-desk.v3:${org}`) ||
          "null",
      ),
      JSON.parse(readStored(`t2e.project-desk.v2:${org}`) || "null"),
    );
  } catch {
    return layout.fresh();
  }
}
function WorkspacePane({
  pane,
  org,
  focused,
  paused,
  onIdentity,
  onNew,
}: {
  pane: layout.Pane;
  org: string;
  focused: boolean;
  paused: boolean;
  onIdentity: (v: Partial<layout.Pane>) => void;
  onNew: () => void;
}) {
  const [seed] = useState<WorkSeed>(() => ({
    projectId: pane.projectId,
    sessionId: pane.sessionId,
    provider: pane.provider,
    prompt: "",
    nonce: Date.now(),
  }));
  return (
    <Timed id={paused ? "pane-hidden" : "pane"}>
      <ProjectWorkspace
        org={org}
        seed={seed}
        controlsPanel={focused}
        paneId={pane.id}
        compact
        paused={paused}
        onIdentity={onIdentity}
        onNewTab={onNew}
      />
    </Timed>
  );
}
export function ProjectDesk({ org, seed }: { org: string; seed: WorkSeed | null }) {
  const paneFocus = usePaneFocus();
  const hide = useHide();
  const rawProjects = useStoreWithEqualityFn(workspaceStore, (s) => s.data.projects);
  const [projects, setProjects] = useState<Project[]>([]);
  const [desk, setDesk] = useState(() => load(org));
  const knownProjects = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!workspaceLoaded()) return;
    const ids = new Set(rawProjects.map((p) => p.id));
    const removed = new Set([...knownProjects.current].filter((id) => !ids.has(id)));
    knownProjects.current = ids;
    setDesk((d) => layout.reconcileProjects(d, removed, projectGroups(rawProjects).groupId));
  }, [rawProjects]);
  const updateProjects = useCallback((items: Project[]) => {
    setProjects(items);
  }, []);
  const hiddenIds = useMemo(
    () => new Set(rawProjects.filter((p) => hidesOrg(hide, p.org)).map((p) => p.id)),
    [rawProjects, hide],
  );
  const shownDesk = useMemo(() => layout.visibleDesk(desk, hiddenIds), [desk, hiddenIds]);
  const host = useRef<HTMLDivElement>(null);
  const deskRef = useRef(desk);
  const shownDeskRef = useRef(shownDesk);
  useLayoutEffect(() => {
    deskRef.current = desk;
    shownDeskRef.current = shownDesk;
  });
  const tab = layout.currentTab(shownDesk);
  const focused = layout.focusedPane(tab);
  useEffect(() => {
    writeStoredJson(`${key}:${org}`, desk);
  }, [desk, org]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    host.current
      ?.querySelector<HTMLElement>(`[data-desk-pane="${tab.focused}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shownDesk.active, tab.focused]);
  const unplaced = useRef<WorkSeed | null>(null);
  function add(request?: WorkSeed) {
    const old = deskRef.current;
    if (request?.sessionId) {
      const existing = layout.focusSession(old, request.sessionId);
      if (existing) {
        setDesk(existing);
        return;
      }
    }
    const current = layout.focusedPane(layout.currentTab(shownDeskRef.current));
    const pane = layout.newPane({
      projectId: request?.projectId || current.projectId || undefined,
      groupId: projectGroups(projects).groupId(request?.projectId || current.projectId || ""),
      sessionId: request?.sessionId,
      provider: request?.provider || current.provider,
      projectName:
        projects.find((p) => p.id === (request?.projectId || current.projectId))?.name ||
        current.projectName,
    });
    if (!pane.projectId) {
      if (request?.prompt || request?.attachments?.length) unplaced.current = request;
      return;
    }
    const draft = `t2e.draft:${pane.projectId || ""}:${pane.sessionId || `new-${pane.id}`}`;
    if (request?.prompt) writeStored(draft, request.prompt);
    if (request?.attachments?.length) setAttachmentDraft(draft, request.attachments);
    setDesk((d) => layout.addTab(d, pane));
  }
  function openProject(id: string, name: string) {
    const request = unplaced.current;
    unplaced.current = null;
    if (request) add({ ...request, projectId: id, sessionId: undefined });
    else setDesk((d) => layout.openProject(d, projectGroups(projects).groupId(id), name));
  }
  const consumed = useRef(Number(readStored(`t2e.project-desk.v2:${org}:last-seed`)) || 0);
  const onSeed = useEffectEvent((next: WorkSeed) => {
    consumed.current = next.nonce;
    writeStored(`t2e.project-desk.v2:${org}:last-seed`, String(next.nonce));
    add(next);
  });
  useEffect(() => {
    if (seed && seed.nonce !== consumed.current) onSeed(seed);
  }, [seed]);
  function mutateVisibleTab(fn: (d: layout.Desk) => layout.Desk) {
    const visibleTabId = layout.currentTab(shownDeskRef.current).id;
    setDesk((d) =>
      d.tabs.some((t) => t.id === visibleTabId) ? fn(layout.select(d, visibleTabId)) : d,
    );
  }
  useWindowEvent("keydown", (e) => {
    if (!e.metaKey || e.shiftKey || e.altKey || e.ctrlKey || e.isComposing || e.repeat) return;
    if (e.key.toLowerCase() === "d") {
      e.preventDefault();
      mutateVisibleTab(layout.split);
    } else if (e.key.toLowerCase() === "w") {
      e.preventDefault();
      mutateVisibleTab(layout.closePane);
    }
  });
  signals.closeActiveTab.useOn(() => mutateVisibleTab(layout.closePane));
  function identity(id: string, change: Partial<layout.Pane>) {
    const value = change.projectId
      ? { ...change, groupId: projectGroups(projects).groupId(change.projectId) }
      : change;
    setDesk((old) => {
      const t = old.tabs.find((t) => t.panes.some((p) => p.id === id));
      const p = t?.panes.find((p) => p.id === id);
      if (!t || !p || Object.entries(value).every(([k, v]) => p[k as keyof layout.Pane] === v))
        return old;
      const next = layout.changeTab(old, t.id, (t) => ({
        ...t,
        panes: t.panes.map((p) => (p.id === id ? { ...p, ...value } : p)),
      }));
      return value.projectId && value.projectId !== p.projectId ? layout.groupProjects(next) : next;
    });
  }
  function focus(tabId: string, id: string) {
    setDesk((old) => {
      const t = old.tabs.find((t) => t.id === tabId);
      if (!t || t.focused === id) return old;
      return layout.changeTab(old, tabId, (t) => ({ ...t, focused: id }));
    });
  }
  function resize(tabId: string, index: number, ratio: number) {
    setDesk((old) => {
      const t = old.tabs.find((t) => t.id === tabId);
      const a = t?.panes[index];
      const b = t?.panes[index + 1];
      if (!a || !b) return old;
      const total = a.weight + b.weight;
      const r = Math.max(0.25, Math.min(0.75, ratio));
      return layout.changeTab(old, tabId, (t) => ({
        ...t,
        panes: t.panes.map((p) =>
          p.id === a.id
            ? { ...p, weight: total * r }
            : p.id === b.id
              ? { ...p, weight: total * (1 - r) }
              : p,
        ),
      }));
    });
  }
  const drag = useRef<{
    id: string;
    tabId: string;
    x: number;
    y: number;
    active: boolean;
    target?: { id: string; after: boolean };
  } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const cancelDrag = () => {
    drag.current = null;
    setDragging(null);
    setDrop(null);
  };
  const moveDrag = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.active && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
    d.active = true;
    setDragging(d.id);
    const node = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>("[data-desk-pane]");
    const tab = deskRef.current.tabs.find((t) => t.id === d.tabId);
    if (
      !node ||
      node.dataset.deskPane === d.id ||
      !tab?.panes.some((p) => p.id === node.dataset.deskPane)
    ) {
      d.target = undefined;
      setDrop(null);
      return;
    }
    d.target = {
      id: node.dataset.deskPane ?? "",
      after:
        tab.panes.findIndex((p) => p.id === d.id) <
        tab.panes.findIndex((p) => p.id === node.dataset.deskPane),
    };
    setDrop(d.target);
  };
  const dropDrag = (e: PointerEvent) => {
    if (drag.current?.active) moveDrag(e);
    const d = drag.current;
    if (d?.active && d.target) {
      const target = d.target;
      setDesk((old) => layout.dropPane(old, d.tabId, d.id, target.id, target.after));
    }
    cancelDrag();
  };
  useWindowEvent("pointermove", moveDrag);
  useWindowEvent("pointerup", dropDrag);
  useWindowEvent("pointercancel", cancelDrag);
  useWindowEvent("blur", cancelDrag);
  useWindowEvent("keydown", (e) => {
    if (e.key === "Escape") cancelDrag();
  });
  return (
    <div className="project-shell">
      <Timed id="nav">
        <ProjectNavigator
          org={org}
          sessionId={focused.sessionId}
          onOpen={add}
          onOpenProject={openProject}
          onProjects={updateProjects}
        />
      </Timed>
      <div className="project-desk terminal-desk">
        <div className="desk-tab-contents" ref={host}>
          {shownDesk.tabs
            .filter((t) => t.id === shownDesk.active)
            .map((t) => (
              <div className="project-panes" key={t.id}>
                {t.panes.map((pane, index) => {
                  const next = t.panes[index + 1];
                  return (
                    <div
                      className={`desk-pane ${t.focused === pane.id ? "focused" : ""}`}
                      key={pane.id}
                      data-desk-pane={pane.id}
                      data-dragging={dragging === pane.id || undefined}
                      data-drop-side={
                        drop?.id === pane.id ? (drop.after ? "after" : "before") : undefined
                      }
                      style={{ flexGrow: pane.weight }}
                      {...paneFocus(() => focus(t.id, pane.id))}
                    >
                      {pane.projectId && (
                        <div
                          className="session-pane-heading"
                          // biome-ignore lint/a11y/noNoninteractiveTabindex: 패널을 키보드로 옮기는 손잡이다. 안에 버튼이 있어 button으로 바꿀 수 없다
                          tabIndex={0}
                          aria-label={`${pane.title} 패널 이동`}
                          aria-describedby={`desk-move-help-${pane.id}`}
                          onPointerDown={(e) => {
                            if (
                              e.button !== 0 ||
                              (e.target as HTMLElement).closest("button") ||
                              t.panes.length < 2
                            )
                              return;
                            e.preventDefault();
                            e.currentTarget.setPointerCapture(e.pointerId);
                            drag.current = {
                              id: pane.id,
                              tabId: t.id,
                              x: e.clientX,
                              y: e.clientY,
                              active: false,
                            };
                          }}
                          onKeyDown={(e) => {
                            if (e.altKey && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
                              e.preventDefault();
                              setDesk((d) =>
                                layout.reorderPane(
                                  d,
                                  t.id,
                                  pane.id,
                                  e.key === "ArrowLeft" ? -1 : 1,
                                ),
                              );
                            }
                          }}
                        >
                          <span id={`desk-move-help-${pane.id}`} hidden>
                            제목을 끌어서 위치를 바꿀 수 있어요. 키보드는 Option과 좌우 화살표를
                            누르세요.
                          </span>
                          {t.panes.length > 1 && (
                            <GripVertical size={14} className="pane-drag-grip" aria-hidden="true" />
                          )}
                          <AgentMark provider={pane.provider} />
                          <span title={pane.title}>{pane.title}</span>
                          <div>
                            {pane.sessionId && <CopyIdButton id={pane.sessionId} label="대화 ID" />}
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`${pane.title} 패널 닫기`}
                              onClick={() =>
                                setDesk((d) =>
                                  layout.closePane({
                                    ...layout.selectPane(d, t.id, pane.id),
                                    active: t.id,
                                  }),
                                )
                              }
                            >
                              <X size={12} />
                            </Button>
                          </div>
                        </div>
                      )}
                      {pane.projectId ? (
                        <WorkspacePane
                          pane={pane}
                          org={org}
                          focused={shownDesk.active === t.id && t.focused === pane.id}
                          paused={shownDesk.active !== t.id}
                          onIdentity={(v) => identity(pane.id, v)}
                          onNew={() => add()}
                        />
                      ) : (
                        <div className="project-tab-empty">
                          <p>왼쪽 목록에서 프로젝트를 선택해 주세요.</p>
                        </div>
                      )}
                      {next && (
                        <div
                          className="desk-resizer resize-handle"
                          role="separator"
                          tabIndex={0}
                          aria-label={`패널 ${index + 1} 너비 조절`}
                          aria-orientation="vertical"
                          aria-valuemin={25}
                          aria-valuemax={75}
                          aria-valuenow={Math.round(
                            (pane.weight / (pane.weight + next.weight)) * 100,
                          )}
                          onPointerDown={(e) => {
                            e.preventDefault();
                            e.currentTarget.setPointerCapture(e.pointerId);
                          }}
                          onPointerMove={(e) => {
                            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                            const left = e.currentTarget.parentElement;
                            if (!left) return;
                            const right = left.nextElementSibling;
                            if (!right) return;
                            const l = left.getBoundingClientRect();
                            const r = right.getBoundingClientRect();
                            resize(t.id, index, (e.clientX - l.left) / (r.right - l.left));
                          }}
                          onPointerUp={(e) => e.currentTarget.releasePointerCapture(e.pointerId)}
                          onKeyDown={(e) => {
                            if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
                              e.preventDefault();
                              resize(
                                t.id,
                                index,
                                pane.weight / (pane.weight + next.weight) +
                                  (e.key === "ArrowLeft" ? -0.05 : 0.05),
                              );
                            }
                          }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
