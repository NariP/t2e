import {
  type AddonPanelId,
  addonTabs,
  isAddonPanel,
  useInstalledAddons,
} from "@/features/addons/model";
import { useDisplayLanguage, useText } from "@/features/organizations/language";
import { closesPanel } from "@/lib/close-target";
import type { MediaItem } from "@/lib/creative-media";
import { KeptScope, dropKept } from "@/lib/kept-state";
import { isScope } from "@/lib/orgs";
import { type BuiltinPanelId, isBuiltinPanel, panelTitle } from "@/lib/panel-catalog";
import { panelMaximum, panelWidth } from "@/lib/panel-width";
import { signals } from "@/lib/signals";
import { readStoredJson, writeStoredJson } from "@/lib/stored";
import { Maximize2, Minimize2, PanelRightClose, PanelRightOpen, X } from "lucide-react";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { MediaLightbox } from "./media-lightbox";
import { Timed } from "./render-probe";
import { Button } from "./ui/button";
import { Pressable } from "./ui/rows";
export type PanelId = BuiltinPanelId | AddonPanelId;

type WindowState = {
  tabs: PanelId[];
  active: PanelId | null;
  lastActive?: PanelId | null;
  orgs?: Partial<Record<PanelId, string>>;
  width: number;
};
const known = (id: string): id is PanelId => isBuiltinPanel(id) || isAddonPanel(id);
const initial = (): WindowState => ({ tabs: [], active: null, width: 440 });
function restoreLastActive(
  saved: WindowState["lastActive"],
  active: WindowState["active"],
  tabs: PanelId[],
) {
  if (saved && known(saved)) return saved;
  return active ?? tabs.at(-1) ?? null;
}
function savedWindows(): Record<string, WindowState> {
  try {
    const raw = readStoredJson<Record<string, unknown>>("t2e.panels", {});
    return Object.fromEntries(
      Object.entries(raw)
        .filter(([k]) => k.length < 200)
        .map(([k, value]) => {
          const v = value as WindowState;
          const tabs = (Array.isArray(v.tabs) ? v.tabs : []).filter(known);
          const active = tabs.includes(v.active as PanelId) ? v.active : null;
          const lastActive = restoreLastActive(v.lastActive, active, tabs);
          const orgs = Object.fromEntries(
            Object.entries(v.orgs || {}).filter(
              ([id, org]) =>
                (tabs.includes(id as PanelId) || id === lastActive) && isScope(org as string),
            ),
          );
          return [
            k,
            {
              tabs,
              orgs,
              lastActive,
              active,
              width: Math.max(320, Number.isFinite(v.width) ? v.width : 440),
            },
          ];
        }),
    );
  } catch {
    return {};
  }
}
const Context = createContext<{
  scope: string;
  openMedia?: (item: MediaItem, siblings?: MediaItem[]) => void;
  open: (id: PanelId, org?: string) => void;
  active: PanelId | null;
  tabs: PanelId[];
  setScope: (scope: string) => void;
}>({ scope: "", open: () => {}, active: null, tabs: [], setScope: () => {} });
export const useWorkbench = () => useContext(Context);
export function PanelOpener({
  open,
  children,
}: { open: (id: PanelId, org?: string) => void; children: ReactNode }) {
  const latest = useRef(open);
  useLayoutEffect(() => {
    latest.current = open;
  });
  const [value] = useState(() => ({
    scope: "",
    open: (id: PanelId, org?: string) => latest.current(id, org),
    active: null,
    tabs: [],
    setScope: () => {},
  }));
  return <Context value={value}>{children}</Context>;
}
export function WorkbenchScope({ value }: { value: string | null }) {
  const { setScope } = useWorkbench();
  useEffect(() => {
    if (value) setScope(value);
  }, [value, setScope]);
  return null;
}
export function Workbench({
  children,
  render,
  request,
}: {
  children: ReactNode;
  request: { id: PanelId; nonce: number; org?: string } | null;
  render: (id: PanelId, active: boolean, scope: string) => ReactNode;
}) {
  const t = useText();
  const installed = useInstalledAddons().items;
  const language = useDisplayLanguage();
  const addonTitles = new Map(addonTabs(installed, language).map((tab) => [tab.id, tab.title]));
  const label = (id: PanelId) =>
    isAddonPanel(id) ? (addonTitles.get(id) ?? t("Add-on", "애드온")) : panelTitle(t, id);
  const [lightbox, setLightbox] = useState<{ items: MediaItem[]; start: string } | null>(null);
  const [scope, setScope] = useState("today");
  const [windows, setWindows] = useState<Record<string, WindowState>>(savedWindows);
  const host = useRef<HTMLDivElement>(null);
  const [kept, setKept] = useState<PanelId[]>([]);
  const lasting = addonTabs(installed, language)
    .filter((tab) => tab.native?.keepMounted)
    .map((tab) => tab.id);
  const opened = lasting.filter(
    (id) => !kept.includes(id) && Object.values(windows).some((w) => w.tabs.includes(id)),
  );
  if (opened.length) setKept([...kept, ...opened]);
  const mounted = kept.filter((id) => lasting.includes(id as (typeof lasting)[number]));
  const [expanded, setExpanded] = useState(false);
  const [bounds, setBounds] = useState({ width: 1100, sidebar: 200 });
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () =>
      setBounds({
        width: el.clientWidth,
        sidebar: el.querySelector(".sidebar")?.getBoundingClientRect().width || 0,
      });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const sidebar = el.querySelector(".sidebar");
    if (sidebar) observer.observe(sidebar);
    measure();
    return () => observer.disconnect();
  }, []);
  const [shownScope, setShownScope] = useState(scope);
  if (shownScope !== scope) {
    setShownScope(scope);
    setExpanded(false);
  }
  useEffect(() => {
    writeStoredJson("t2e.panels", windows);
  }, [windows]);
  const current = windows[scope] || initial();
  const { tabs, active, width } = current;
  const change = useCallback(
    (fn: (w: WindowState) => WindowState) =>
      setWindows((old) => ({ ...old, [scope]: fn(old[scope] || initial()) })),
    [scope],
  );
  const open = useCallback(
    (id: PanelId, org?: string) =>
      change((w) => ({
        ...w,
        orgs: { ...w.orgs, [id]: org },
        tabs: w.tabs.includes(id) ? w.tabs : [...w.tabs, id],
        active: id,
        lastActive: id,
      })),
    [change],
  );
  const lastRequest = useRef(0);
  useEffect(() => {
    if (!request || lastRequest.current === request.nonce) return;
    lastRequest.current = request.nonce;
    open(request.id, request.org);
  }, [request, open]);
  const maximum = panelMaximum(bounds.width, bounds.sidebar);
  const clamp = (value: number) => panelWidth(value, bounds.width, bounds.sidebar);
  const visibleWidth = expanded ? bounds.width : clamp(width);
  const close = (id: PanelId) => {
    dropKept(`${scope}:${id}`);
    change((w) => {
      const next = w.tabs.filter((t) => t !== id);
      const active = w.active === id ? next.at(-1) || null : w.active;
      return { ...w, tabs: next, active, lastActive: active || w.lastActive || id };
    });
  };
  signals.closeActiveTab.useOn(() => {
    if (active && closesPanel()) close(active);
  });
  const reopen = () =>
    change((w) => {
      const id = w.lastActive || w.tabs.at(-1);
      return id
        ? { ...w, tabs: w.tabs.includes(id) ? w.tabs : [...w.tabs, id], active: id, lastActive: id }
        : w;
    });
  return (
    <Context.Provider
      value={{
        scope,
        open,
        active,
        tabs,
        setScope,
        openMedia: (item, siblings) =>
          setLightbox({
            items: siblings?.some((i) => i.id === item.id) ? siblings : [item],
            start: item.id,
          }),
      }}
    >
      {lightbox && (
        <MediaLightbox
          key={lightbox.start}
          items={lightbox.items}
          start={lightbox.start}
          onClose={() => setLightbox(null)}
        />
      )}
      <div
        className={`workbench ${active ? "panel-visible" : ""} ${active && expanded ? "panel-expanded" : ""}`}
        ref={host}
        style={{ "--panel-width": `${visibleWidth}px` } as React.CSSProperties}
      >
        <div className="workbench-main">{children}</div>
        {(active || current.lastActive || tabs.length > 0) && (
          <Button
            variant="outline"
            size="icon"
            className="panel-reopen"
            aria-label={
              active ? t("Collapse panel", "패널 접기") : t("Open work panel", "작업 패널 열기")
            }
            aria-expanded={!!active}
            aria-controls="workbench-panel"
            onClick={() => (active ? change((w) => ({ ...w, active: null })) : reopen())}
          >
            {active ? <PanelRightClose /> : <PanelRightOpen />}
          </Button>
        )}
        <aside
          id="workbench-panel"
          className="workbench-panel"
          hidden={!active}
          aria-label={t("Work panel", "작업 패널")}
        >
          <div
            className="workbench-resizer resize-handle"
            role="separator"
            tabIndex={0}
            aria-label={t("Resize panel", "패널 너비 조절")}
            aria-orientation="vertical"
            aria-valuemin={320}
            aria-valuemax={maximum}
            aria-valuenow={clamp(width)}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              e.preventDefault();
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                const width = clamp(
                  (host.current?.getBoundingClientRect().right || innerWidth) - e.clientX,
                );
                change((w) => ({ ...w, width }));
              }
            }}
            onPointerUp={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                e.currentTarget.releasePointerCapture(e.pointerId);
            }}
            onKeyDown={(e) => {
              if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
                e.preventDefault();
                change((w) => ({
                  ...w,
                  width: clamp(w.width + (e.key === "ArrowLeft" ? 20 : -20)),
                }));
              }
            }}
          />
          <div className="workbench-tabs app-tabbar">
            <div className="app-tablist" role="tablist" aria-label={t("Work tabs", "작업 탭")}>
              {tabs.map((id) => (
                <div key={id} className={`app-tab ${active === id ? "selected" : ""}`}>
                  <Pressable
                    role="tab"
                    aria-selected={active === id}
                    onClick={() => change((w) => ({ ...w, active: id, lastActive: id }))}
                  >
                    {label(id)}
                  </Pressable>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("Close {name}", "{name} 닫기", { name: label(id) })}
                    onClick={() => close(id)}
                  >
                    <X />
                  </Button>
                </div>
              ))}
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={
                expanded
                  ? t("Restore panel width", "패널 너비 복원")
                  : t("Widen panel", "패널 넓게 보기")
              }
              aria-pressed={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </Button>
          </div>
          {active && !mounted.includes(active) && tabs.includes(active) && (
            <div
              className="workbench-tab-body"
              key={`${scope}:${active}`}
              role="tabpanel"
              aria-label={label(active)}
            >
              <KeptScope value={`${scope}:${active}`}>
                <Timed id={`panel:${active}`}>
                  {render(
                    active,
                    true,
                    current.orgs?.[active]
                      ? [current.orgs[active], ...scope.split(":").slice(1)].join(":")
                      : scope,
                  )}
                </Timed>
              </KeptScope>
            </div>
          )}
          {mounted.map((id) => (
            <div
              className="workbench-tab-body"
              key={id}
              hidden={active !== id}
              role="tabpanel"
              aria-label={label(id)}
            >
              {render(id, active === id, "all:addon")}
            </div>
          ))}
        </aside>
      </div>
    </Context.Provider>
  );
}
