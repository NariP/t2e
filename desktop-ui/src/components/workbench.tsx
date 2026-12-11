import {
  type AddonPanelId,
  addonTabs,
  isAddonPanel,
  useInstalledAddons,
} from "@/features/addons/model";
import type { MediaItem } from "@/lib/creative-media";
import { KeptScope, dropKept } from "@/lib/kept-state";
import { isScope } from "@/lib/orgs";
import { panelMaximum, panelWidth } from "@/lib/panel-width";
import { readStoredJson, writeStoredJson } from "@/lib/stored";
import { Maximize2, Minimize2, PanelRightClose, PanelRightOpen, X } from "lucide-react";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { MediaLightbox } from "./media-lightbox";
import { MediaViewer } from "./media-viewer";
import { Timed } from "./render-probe";
import { Button } from "./ui/button";
import { Pressable } from "./ui/rows";
export type PanelId =
  | "simulator"
  | "mcp"
  | "deployments"
  | "terminal"
  | "chrome"
  | "gmail"
  | "google-calendar"
  | "vault-add"
  | "vault-import"
  | "vault-transfer"
  | "figma-login"
  | "rename"
  | "resume"
  | "status"
  | "compact"
  | "remote-control"
  | "todo"
  | "journal"
  | "create"
  | "browser"
  | "usage"
  | "agents"
  | "media"
  | "polish"
  | "skills"
  | "review"
  | "weather"
  | "changes"
  | "memory"
  | "artifacts"
  | "settings"
  | "bot"
  | "tasks"
  | AddonPanelId;
const names: Record<Exclude<PanelId, AddonPanelId>, string> = {
  simulator: "시뮬레이터",
  mcp: "MCP 연결",
  deployments: "배포 상황판",
  terminal: "터미널",
  chrome: "기존 Chrome 연결",
  gmail: "Gmail 연결",
  "google-calendar": "Google 캘린더 연결",
  "vault-add": "키 등록",
  "vault-import": "키·비밀번호 가져오기",
  "vault-transfer": "금고 이전",
  "figma-login": "Figma 로그인",
  rename: "이름 변경",
  resume: "대화 이어하기",
  status: "사용량",
  compact: "대화 압축",
  "remote-control": "원격 제어",
  todo: "할 일",
  journal: "일지",
  create: "생성 요청",
  browser: "브라우저",
  usage: "사용량",
  agents: "실행 현황",
  media: "소재 뷰어",
  polish: "윤문",
  skills: "도구·스킬",
  review: "상호 리뷰",
  weather: "날씨",
  changes: "변경 파일",
  memory: "메모리",
  artifacts: "결과물",
  settings: "설정",
  bot: "봇 일",
  tasks: "task",
};

type WindowState = {
  tabs: PanelId[];
  active: PanelId | null;
  lastActive?: PanelId | null;
  orgs?: Partial<Record<PanelId, string>>;
  width: number;
};
const known = (id: string): id is PanelId => Object.hasOwn(names, id) || isAddonPanel(id);
const initial = (): WindowState => ({ tabs: [], active: null, width: 440 });
function savedWindows(): Record<string, WindowState> {
  try {
    const raw = readStoredJson<Record<string, unknown>>("t2e.panels", {});
    return Object.fromEntries(
      Object.entries(raw)
        .filter(([k]) => k.length < 200)
        .map(([k, value]) => {
          const v = value as WindowState;
          const tabs = (Array.isArray(v.tabs) ? v.tabs : []).filter(known);
          const lastActive =
            v.lastActive && known(v.lastActive)
              ? v.lastActive
              : tabs.includes(v.active as PanelId)
                ? v.active
                : tabs.at(-1) || null;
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
              active: tabs.includes(v.active as PanelId) ? v.active : null,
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
  pinMedia?: (item: MediaItem) => void;
  open: (id: PanelId, org?: string) => void;
  active: PanelId | null;
  tabs: PanelId[];
  setScope: (scope: string) => void;
}>({ scope: "", open: () => {}, active: null, tabs: [], setScope: () => {} });
export const useWorkbench = () => useContext(Context);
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
  const installed = useInstalledAddons().items;
  const addonTitles = new Map(addonTabs(installed).map((tab) => [tab.id, tab.title]));
  const label = (id: PanelId) => (isAddonPanel(id) ? (addonTitles.get(id) ?? "애드온") : names[id]);
  const [media, setMedia] = useState<Record<string, MediaItem>>({});
  const [lightbox, setLightbox] = useState<{ items: MediaItem[]; start: string } | null>(null);
  const [scope, setScope] = useState("today");
  const [windows, setWindows] = useState<Record<string, WindowState>>(savedWindows);
  const host = useRef<HTMLDivElement>(null);
  const [kept, setKept] = useState<PanelId[]>([]);
  const lasting = addonTabs(installed)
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    if (!request || lastRequest.current === request.nonce) return;
    lastRequest.current = request.nonce;
    open(request.id, request.org);
  }, [request, open, scope]);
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
  const reopen = () =>
    change((w) => {
      const id = w.lastActive || w.tabs.at(-1);
      return id
        ? { ...w, tabs: w.tabs.includes(id) ? w.tabs : [...w.tabs, id], active: id, lastActive: id }
        : w;
    });
  const pinMedia = (item: MediaItem) => {
    setMedia((old) => ({ ...old, [scope]: { ...item } }));
    open("media");
  };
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
        pinMedia,
      }}
    >
      {lightbox && (
        <MediaLightbox
          key={lightbox.start}
          items={lightbox.items}
          start={lightbox.start}
          onClose={() => setLightbox(null)}
          onPin={pinMedia}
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
            aria-label={active ? "패널 접기" : "작업 패널 열기"}
            aria-expanded={!!active}
            aria-controls="workbench-panel"
            onClick={() => (active ? change((w) => ({ ...w, active: null })) : reopen())}
          >
            {active ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}
          </Button>
        )}
        <aside
          id="workbench-panel"
          className="workbench-panel"
          hidden={!active}
          aria-label="작업 패널"
        >
          <div
            className="workbench-resizer resize-handle"
            role="separator"
            tabIndex={0}
            aria-label="패널 너비 조절"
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
            <div className="app-tablist" role="tablist" aria-label="작업 탭">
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
                    size="icon-xs"
                    aria-label={`${label(id)} 닫기`}
                    onClick={() => close(id)}
                  >
                    <X size={13} />
                  </Button>
                </div>
              ))}
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={expanded ? "패널 너비 복원" : "패널 넓게 보기"}
              aria-pressed={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </Button>
          </div>
          {active && !mounted.includes(active) && tabs.includes(active) && (
            <div
              className="workbench-tab-body"
              key={`${scope}:${active}`}
              role="tabpanel"
              aria-label={label(active)}
            >
              {active === "media" ? (
                <MediaViewer request={media[scope]} active />
              ) : (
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
              )}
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
