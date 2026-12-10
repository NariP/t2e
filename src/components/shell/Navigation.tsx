import { useEffect, useRef, useState } from "react";
import { ImportantNoticeBadge } from "../../features/inbox/ImportantNoticeBadge";
import { Button } from "../ui/button";
import { QuickFind } from "./QuickFind";
import { Icon, SidebarIcon } from "./SidebarIcon";

export const routes = {
  today: ["Today", "오늘", "Layers2"],
  projects: ["Projects", "프로젝트", "FolderOpen"],
  bots: ["Bots", "봇", "Bot"],
  workspace: ["Workspace", "작업 공간", "Layers2"],
  inbox: ["Inbox", "알림함", "Mail"],
  usage: ["Usage", "사용량", "ChartPie"],
  journal: ["Journal and to-dos", "일지·투두", "ClipboardList"],
  deployments: ["Deployments", "배포 상황판", "Cloud"],
  routines: ["Routines", "루틴", "RefreshCw"],
  skills: ["Skills", "스킬 관리", "Sparkles"],
  creative: ["Creative", "크리에이티브", "WandSparkles"],
  vault: ["Accounts and vault", "계정·금고", "Vault"],
  connectors: ["Connectors", "커넥터", "Plug"],
  jobs: ["Execution queue", "실행 대기열", "AudioLines"],
  organizations: ["Organizations", "조직", "Network"],
  artifacts: ["Library", "제작물", "Layers"],
  storage: ["Storage", "저장 공간", "HardDrive"],
  remote: ["Remote devices", "원격 기기", "Smartphone"],
  onboarding: ["Connections", "연결", "Plug"],
  browser: ["Browser", "브라우저", "Globe"],
  settings: ["Settings", "연결 및 설정", "Settings2"],
} as const;
export type Route = keyof typeof routes;
const secondary = [
  "journal",
  "deployments",
  "routines",
  "skills",
  "creative",
  "vault",
  "connectors",
  "jobs",
  "artifacts",
  "organizations",
  "storage",
  "remote",
  "workspace",
  "onboarding",
] as const;
type Props = { route: Route; ko: boolean; onNavigate: (route: Route) => void };

export function Navigation({ route, ko, onNavigate }: Props) {
  const lang = ko ? 1 : 0;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState(false);
  const quick = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const mobile = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    function dismiss(event: Event) {
      if (!menu.current?.contains(event.target as Node)) menu.current?.removeAttribute("open");
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearch((v) => !v);
        return;
      }
      if (event.key !== "Escape") return;
      if (menu.current?.open) {
        menu.current.open = false;
        menu.current.querySelector("summary")?.focus();
      } else if (open) {
        setOpen(false);
        mobile.current?.focus();
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [open]);
  const go = (id: Route) => {
    setOpen(false);
    if (menu.current) menu.current.open = false;
    onNavigate(id);
  };
  function item(id: Route, overflow = false) {
    const label = routes[id][lang];
    const active = id === route || (id === "today" && route === "workspace");
    return (
      <Button
        key={id}
        variant="ghost"
        className={`nav-item${active ? " active" : ""}`}
        aria-label={label}
        title={label}
        aria-current={active ? "page" : undefined}
        onClick={() => go(id)}
      >
        <SidebarIcon icon={routes[id][2]} active={active} />
        <span className={overflow ? undefined : "nav-label"}>{label}</span>
        {id === "today" && route !== "onboarding" && <ImportantNoticeBadge ko={ko} />}
      </Button>
    );
  }
  return (
    <>
      <Button
        ref={mobile}
        variant="ghost"
        className="mobile-menu-toggle"
        aria-label={ko ? "메뉴 열기" : "Open navigation"}
        aria-controls="main-navigation"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="Menu" />
      </Button>
      {open && (
        <Button
          variant="ghost"
          className="sidebar-scrim"
          aria-label={ko ? "메뉴 닫기" : "Close navigation"}
          onClick={() => setOpen(false)}
        />
      )}
      <aside id="main-navigation" className={`sidebar${open ? " open" : ""}`}>
        <div className="sidebar-heading">
          <Button
            className="brand"
            variant="ghost"
            title={ko ? "티투이 홈" : "t2e home"}
            aria-label={ko ? "티투이 홈" : "t2e home"}
            onClick={() => go("today")}
          >
            <img
              className="brand-lockup"
              src="/brand/t2e-logo.webp"
              alt="T2E"
              width={120}
              height={42}
            />
            <img
              className="brand-compact"
              src="/brand/t2e-icon-128.webp"
              alt=""
              width={36}
              height={36}
            />
          </Button>
        </div>
        <nav className="sidebar-navigation" aria-label={ko ? "기본 탐색" : "Main navigation"}>
          <div className="sidebar-primary-nav">
            <div className="sidebar-nav-group">
              {item("today")}
              {item("projects")}
            </div>
            <div className="sidebar-nav-group">{item("bots")}</div>
          </div>
          <div className="sidebar-secondary-nav">
            <div className="sidebar-nav-group">
              {item("inbox")}
              {item("usage")}
            </div>
            <Button
              ref={quick}
              variant="ghost"
              className="nav-item search-trigger"
              aria-label={ko ? "빠르게 찾기" : "Quick find"}
              title={ko ? "빠르게 찾기 (⌘K)" : "Quick find (⌘K)"}
              onClick={() => setSearch(true)}
            >
              <Icon name="Search" size={15} />
              <span className="nav-label">{ko ? "빠르게 찾기" : "Quick find"}</span>
            </Button>
            <details ref={menu} className="rail-overflow">
              <summary
                className="nav-item"
                aria-label={ko ? "더 보기" : "More"}
                title={ko ? "더 보기" : "More"}
              >
                <SidebarIcon icon="MoreHorizontal" active={secondary.some((id) => id === route)} />
                <span className="nav-label">{ko ? "더 보기" : "More"}</span>
              </summary>
              <div className="shell-overflow-menu">{secondary.map((id) => item(id, true))}</div>
            </details>
          </div>
          <div className="sidebar-bottom">
            {item("browser")}
            {item("settings")}
          </div>
        </nav>
      </aside>
      {search && (
        <QuickFind
          ko={ko}
          screens={(Object.keys(routes) as Route[]).map((id) => ({
            id,
            label: routes[id][lang],
            icon: routes[id][2],
          }))}
          onNavigate={go}
          onClose={() => {
            setSearch(false);
            quick.current?.focus();
          }}
        />
      )}
    </>
  );
}
