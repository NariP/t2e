import { SearchDialog, TaskDialog } from "@/app/dialogs";
import { getInitialPage, usePageLinks } from "@/app/navigation";
import { TasksPage, UsageHistory, UsageInfo } from "@/app/pages";
import { NotificationInbox, ProviderBalances, SubscriptionLimits } from "@/app/panels";
import { historySeed, useAppHistory } from "@/app/use-app-history";
import { EnergyPopover } from "@/components/energy-control";
import { JournalPanel } from "@/components/journal-panel";
import { OrganizationTagSelect } from "@/components/organization-tag-select";
import { ReleaseButton } from "@/components/release-button";
import { SettingsPanel } from "@/components/settings-panel";
import { SidebarIcon } from "@/components/sidebar-icon";
import { ImportantNoticeBadge } from "@/components/today-notices";
import { TodayWorkspace } from "@/components/today-workspace";
import { notify } from "@/components/ui/toast";
import { type PanelId, Workbench, WorkbenchScope } from "@/components/workbench";
import { AddonTabView } from "@/features/addons/AddonTab";
import { NativeAddonHeader, NativeAddonPanel } from "@/features/addons/NativeAddon";
import {
  addonHeaders,
  findAddonTab,
  isAddonPanel,
  useInstalledAddons,
} from "@/features/addons/model";
import { useDisplayLanguage, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { captureSourceTarget } from "@/lib/capture-records";
import { defaultRunner } from "@/lib/default-runner";
import { errorMessage } from "@/lib/error-text";
import { formatDate } from "@/lib/format";
import { hidesOrg, setHide, useHide } from "@/lib/hide-mode";
import {
  ALL,
  type OrganizationTag,
  currentOrg,
  isScope,
  isTag,
  useOrganizations,
  visibleIn,
} from "@/lib/orgs";
import { ReadingPositions } from "@/lib/reading-positions";
import { usePersistentPreferences } from "@/lib/settings";
import { signals } from "@/lib/signals";
import { readStored, writeStored, writeStoredJson } from "@/lib/stored";
import { useDocumentEvent, useWindowEvent } from "@/lib/use-event";
import { usePetOpen } from "@/lib/use-pet-open";
import { todayHistoryId } from "@/lib/use-workspace";
import { workspaceStore } from "@/lib/workspace-store";
import { Timed } from "./components/render-probe";
import { Pressable } from "./components/ui/rows";
import { MenuButton } from "./components/ui/rows";
import "@/workbench.css";
import "@/shell-layout.css";
import "@/utility-pages.css";
import { RailBots } from "@/components/bot-roster";
import type { BrowserSeed } from "@/components/browser-workspace";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarTooltip } from "@/components/ui/sidebar-tooltip";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type UsageReport, readUsage } from "@/lib/usage";
import {
  ChevronsLeft,
  ChevronsRight,
  Globe,
  Menu,
  MoreHorizontal,
  Puzzle,
  Search,
  Settings,
  X,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { AppTabPanel, AppTabs } from "./components/ui/tabs";

import type { WorkSeed } from "@/components/project-workspace";

import {
  type Org,
  type Page,
  type Task,
  getTasks,
  navItems,
  navPages,
  secondaryPages,
  sidebarSections,
  vaultTabs,
} from "@/app/navigation";
import { MissingAddonTab, panelRegistry } from "@/app/panel-registry";
import {
  BotsPanel,
  ConnectorPanel,
  DeploymentDashboard,
  ProjectDesk,
  ProviderPanel,
  RoutinesPanel,
  SkillManager,
  VaultPanel,
  WorkerLocations,
} from "@/app/panels";
export default function App() {
  const [positions] = useState(() => new Map<string, number>());
  return (
    <ReadingPositions.Provider value={positions}>
      <DesktopApp />
    </ReadingPositions.Provider>
  );
}
function DesktopApp() {
  const t = useText();
  const nav = navItems(t);
  const ORGS = useOrganizations();
  usePersistentPreferences();
  const [settingsTab, setSettingsTab] = useState("general");
  const [vaultTab, setVaultTab] = useState("accounts");
  const [connectorService, setConnectorService] = useState<string | undefined>();
  const [addonHeaderOpen, setAddonHeaderOpen] = useState(false);
  const addons = useInstalledAddons().items;
  const language = useDisplayLanguage();
  const headerItems = addonHeaders(addons, language);
  const [panelRequest, setPanelRequest] = useState<{
    id: PanelId;
    nonce: number;
    org?: string;
  } | null>(() => (location.hash === "#browser" ? { id: "browser", nonce: Date.now() } : null));
  const openPanel = (id: PanelId) => setPanelRequest({ id, nonce: Date.now() });
  const [browserSeed, setBrowserSeed] = useState<BrowserSeed | null>(null);
  const [page, setPage] = useState<Page>(() => getInitialPage(location.hash.slice(1)));
  const [workSeed, setWorkSeed] = useState<WorkSeed | null>(null);
  const [botId, setBotId] = useState("");
  const [composeBot, setComposeBot] = useState(false);
  const [routineSeed, setRoutineSeed] = useState<{
    prompt: string;
    title: string;
    nonce: number;
  } | null>(null);
  const [pageTags, setPageTags] = useState<Partial<Record<Page, Org>>>({});
  const [accountTagOpen, setAccountTagOpen] = useState(false);
  const [panelTags, setPanelTags] = useState<Partial<Record<PanelId, OrganizationTag>>>({});
  usePetOpen();
  const hide = useHide();
  const pageOrg = pageTags[page] ?? currentOrg;
  const org = hidesOrg(hide, pageOrg) ? "all" : pageOrg;
  const fallbackOrg = currentOrg !== ALL ? currentOrg : ORGS[0]?.id;
  const workerOrg = org !== ALL ? org : fallbackOrg;
  const [tasks, setTasks] = useState<Task[]>(getTasks);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [dark, setDark] = useState(() => readStored("my-agent.theme") === "dark");
  const [searchOpen, setSearchOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => readStored("my-agent.sidebar-collapsed") === "true",
  );
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [todaySession, setTodaySession] = useState("");
  const tabs: Partial<Record<Page, string>> = { connections: settingsTab, vault: vaultTab };
  const navigation = useAppHistory(
    {
      page,
      org,
      tab: tabs[page],
      botId: page === "bots" ? botId : undefined,
      sessionId: page === "home" ? todaySession : undefined,
    },
    (target) => {
      setPageTags((tags) => ({ ...tags, [target.page]: target.org }));
      setPage(target.page);
      setSidebarOpen(false);
      setWorkSeed(historySeed(target));
      if (target.page === "bots") setBotId(target.botId || "");
      if (target.page === "home") setTodaySession(target.sessionId || "");
      if (target.page === "connections") setSettingsTab(target.tab || "general");
      if (target.page === "vault") setVaultTab(target.tab || "accounts");
    },
  );
  const resumeToday = (id: string) => {
    setTodaySession(todayHistoryId("all", id));
    setPage("home");
  };
  signals.assistantResume.useOn((detail) =>
    resumeToday((detail as { sessionId: string }).sessionId),
  );
  signals.openBot.useOn((detail) => {
    const id =
      typeof detail === "string"
        ? detail
        : String((detail as { id?: string } | undefined)?.id || "");
    setBotId(id);
    setPage("bots");
    setSidebarOpen(false);
  });
  signals.openRoutine.useOn((detail) => {
    const d = (detail || {}) as { prompt?: string; title?: string };
    setRoutineSeed({
      prompt: String(d.prompt || ""),
      title: String(d.title || ""),
      nonce: Date.now(),
    });
    setPage("routines");
  });
  const [overflowMenu, setOverflowMenu] = useState<"navigation" | "header" | null>(null);
  useEffect(() => {
    if (!sidebarOpen || !window.matchMedia("(max-width: 700px)").matches) return;
    const previous = document.activeElement as HTMLElement | null;
    const sidebar = document.getElementById("main-navigation");
    const main = document.querySelector<HTMLElement>(".main-shell");
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (main) main.inert = true;
    sidebar?.querySelector<HTMLElement>(".mobile-menu-close")?.focus();
    return () => {
      document.body.style.overflow = oldOverflow;
      if (main) main.inert = false;
      previous?.focus();
    };
  }, [sidebarOpen]);
  useDocumentEvent(
    "keydown",
    (event) => {
      if (!window.matchMedia("(max-width: 700px)").matches) return;
      const sidebar = document.getElementById("main-navigation");
      if (event.key === "Escape") {
        setSidebarOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const elements = Array.from(
        sidebar?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]") || [],
      ).filter((el) => el.getClientRects().length);
      const first = elements[0];
      const last = elements.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      }
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    },
    { on: sidebarOpen },
  );
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);

  const fetching = useRef(false);
  const refresh = useCallback(async () => {
    if (fetching.current) return;
    fetching.current = true;
    setLoading(true);
    setError("");
    await attempt(
      async () => {
        setReport(await readUsage());
      },
      (e) => {
        setError(
          errorMessage(e, { en: "Could not load usage.", ko: "사용량을 불러오지 못했어요." }),
        );
      },
      () => {
        fetching.current = false;
        setLoading(false);
      },
    );
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  signals.settingsChange.useOn(() => {
    setDark(readStored("my-agent.theme") === "dark");
    setSidebarCollapsed(readStored("my-agent.sidebar-collapsed") === "true");
  });
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    writeStored("my-agent.theme", dark ? "dark" : "light");
  }, [dark]);
  useEffect(() => {
    writeStored("my-agent.sidebar-collapsed", String(sidebarCollapsed));
  }, [sidebarCollapsed]);
  useEffect(() => {
    writeStoredJson("my-agent.tasks", tasks);
  }, [tasks]);
  useWindowEvent("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "k") {
      e.preventDefault();
      setSearchOpen((s) => !s);
    }
    if (e.metaKey && e.shiftKey && e.key.toLowerCase() === "h") {
      e.preventDefault();
      setHide({ on: !hide.on });
    }
  });
  usePageLinks(page, setPage, openPanel);
  const navigate = (next: Page, service?: string) => {
    if (next === "home") setTodaySession("");
    if (next === "connections") setSettingsTab("general");
    if (next === "bots") setBotId("");
    if (next === "vault" || next === "providers") setConnectorService(service);
    if (next === "browser") {
      openPanel("browser");
      setSidebarOpen(false);
      return;
    }
    if (next === "providers") {
      setVaultTab("secrets");
      setPage("vault");
    } else {
      if (next === "vault") setVaultTab("accounts");
      setPage(next);
    }
    setSidebarOpen(false);
    window.scrollTo({ top: 0 });
  };
  signals.navigate.useOn((id) => {
    if (id === "studio") {
      navigate("home");
      window.setTimeout(() => openPanel("create"), 0);
      return;
    }
    if (navPages.includes(id as Page)) navigate(id as Page);
  });
  signals.remoteSettings.useOn(() => {
    setPage("connections");
    setSettingsTab("remote");
    setSidebarOpen(false);
  });
  signals.settingsTab.useOn((tab) => {
    setPage("connections");
    setSettingsTab(tab);
    setSidebarOpen(false);
  });
  signals.captureSource.useOn(() => {
    const target = captureSourceTarget();
    if (!target) return;
    const data = workspaceStore.getSnapshot().data;
    const session = data.sessions.find((s) => s.id === target.sessionId);
    if (!session) return;
    const project = data.projects.find((p) => p.id === session.projectId);
    if (session.kind === "bot-chat" && session.botId) {
      setBotId(session.botId);
      setPage("bots");
    } else if (project?.assistant) {
      resumeToday(session.id);
    } else {
      setWorkSeed({
        prompt: "",
        provider: session.provider,
        projectId: session.projectId,
        sessionId: session.id,
        nonce: Date.now(),
      });
      setPage("projects");
    }
  });
  const openBillingConsole = (url: string, space: string) => {
    if (!isTag(space)) return;
    setBrowserSeed({ org: space, url, nonce: Date.now() });
    setPanelRequest({ id: "browser", org: space, nonce: Date.now() });
  };
  const getDefaultOrg = () => (currentOrg !== ALL ? currentOrg : (ORGS[0]?.id ?? ALL));
  const openBrowser = (url: string) => {
    const space = org === ALL ? (panelTags.browser ?? getDefaultOrg()) : org;
    openBillingConsole(url, space);
  };
  signals.openBrowser.useOn((detail) => {
    const value = detail as { org: string; url: string; id?: string };
    if (!isTag(value.org) || !/^https?:\/\//.test(value.url)) return;
    setBrowserSeed({ ...value, nonce: Date.now() });
  });
  signals.openChatLink.useOn((detail) => {
    const value = detail as { url: string; org: string } | undefined;
    if (value && /^https?:\/\//.test(value.url) && isTag(value.org))
      openBillingConsole(value.url, value.org);
  });
  const visibleTasks = tasks.filter(
    (task) => visibleIn(task.org, org) && !hidesOrg(hide, task.org),
  );
  const todayRows = (report?.rows ?? []).filter((r) => r.date === report?.today);
  const startRequest = (text = "") => {
    navigate("home");
    setWorkSeed({ prompt: text, provider: defaultRunner(), nonce: Date.now() });
    navigate("projects");
  };
  const title =
    nav.find((n) => n.id === page)?.label ?? t("Connections & Settings", "연결 및 설정");
  const sidebarToggle = sidebarCollapsed
    ? t("Expand sidebar", "사이드바 펼치기")
    : t("Collapse sidebar", "사이드바 접기");
  const isPanelSuspended = sidebarOpen || searchOpen || !!selectedTask || !!overflowMenu;

  return (
    <Workbench
      request={panelRequest}
      render={(id, active, scope) => {
        const scopeOrg = scope.split(":")[0] ?? "";
        const scopedOrg = isScope(scopeOrg) ? scopeOrg : org;
        const addonTab = isAddonPanel(id) ? findAddonTab(addons, id, language) : null;
        const entry = isAddonPanel(id) ? null : panelRegistry[id];
        const chooseAccount =
          scopedOrg === "all" && (!!addonTab?.native?.chooseAccount || !!entry?.accountTag);
        const panelOrg = chooseAccount ? (panelTags[id] ?? getDefaultOrg()) : scopedOrg;
        const tagSelect = (
          <OrganizationTagSelect
            onOpenChange={setAccountTagOpen}
            label={t("Account tag", "계정 태그")}
            value={panelOrg}
            onChange={(tag) => {
              if (tag !== "all") setPanelTags((prev) => ({ ...prev, [id]: tag }));
            }}
          />
        );
        if (!entry) {
          const isNativePanelActive =
            active && !isPanelSuspended && !accountTagOpen && !addonHeaderOpen;
          if (addonTab?.native)
            return (
              <NativeAddonPanel
                native={addonTab.native}
                addon={addonTab.addon.id}
                org={panelOrg}
                accountTag={chooseAccount ? tagSelect : undefined}
                active={isNativePanelActive}
              />
            );
          return addonTab ? <AddonTabView tab={addonTab} scope={scope} /> : <MissingAddonTab />;
        }
        const body = entry.render({
          scope,
          active,
          org: panelOrg,
          botId,
          browserSeed,
          suspended: isPanelSuspended,
          usage: { report, loading, error, refresh: () => void refresh() },
          navigate,
          openProject: (seed) => {
            setWorkSeed(seed);
            navigate("projects");
          },
          openBillingConsole,
          onBrowserAccountTag: (tag) => {
            setPanelTags((prev) => ({ ...prev, browser: tag as OrganizationTag }));
            setPanelRequest({ id: "browser", org: tag, nonce: Date.now() });
          },
        });
        return chooseAccount && entry.accountTag === "toolbar" ? (
          <div className="account-tool">
            <div className="account-tool-toolbar">{tagSelect}</div>
            <div className="account-tool-body">{body}</div>
          </div>
        ) : (
          body
        );
      }}
    >
      <div className="app-shell sidebar-collapsed icon-rail compact-shell">
        <WorkbenchScope value={["projects", "home"].includes(page) ? null : `${org}:${page}`} />
        {sidebarOpen && (
          <Pressable
            className="sidebar-scrim"
            aria-label={t("Close menu", "메뉴 닫기")}
            onClick={() => setSidebarOpen(false)}
          />
        )}
        <TooltipProvider delayDuration={250} skipDelayDuration={150}>
          <aside
            id="main-navigation"
            aria-label={t("Main menu", "주 메뉴")}
            className={`sidebar ${sidebarOpen ? "open" : ""}`}
          >
            <div className="sidebar-heading" data-tauri-drag-region>
              <Pressable
                className="brand"
                onClick={() => navigate("home")}
                aria-label={t("T2E home", "T2E 홈")}
              >
                <img
                  className="brand-lockup"
                  src="/brand/t2e-logo.webp"
                  alt={"T2E" as const}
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
              </Pressable>
              <SidebarTooltip label={sidebarToggle}>
                <Button
                  variant="ghost"
                  size="icon"
                  className="sidebar-toggle"
                  aria-label={sidebarToggle}
                  aria-expanded={!sidebarCollapsed}
                  onClick={() => setSidebarCollapsed((value) => !value)}
                >
                  {sidebarCollapsed ? <ChevronsRight /> : <ChevronsLeft />}
                </Button>
              </SidebarTooltip>

              <Button
                variant="ghost"
                size="icon-lg"
                className="mobile-menu-close"
                aria-label={t("Close menu", "메뉴 닫기")}
                onClick={() => setSidebarOpen(false)}
              >
                <X />
              </Button>
            </div>
            <div className="sidebar-navigation">
              {sidebarSections(t).map(({ id, label, groups }) => (
                <nav key={id} className={id} aria-label={label}>
                  {groups
                    .filter((group) =>
                      nav.some((n) => group.pages.includes(n.id) && !secondaryPages.includes(n.id)),
                    )
                    .map((group) => (
                      <fieldset
                        data-block="div"
                        className="sidebar-nav-group"
                        aria-label={group.label}
                        key={group.id}
                      >
                        {nav
                          .filter(
                            (n) => group.pages.includes(n.id) && !secondaryPages.includes(n.id),
                          )
                          .map((n) => (
                            <Fragment key={n.id}>
                              <SidebarTooltip label={n.label}>
                                <MenuButton
                                  aria-label={n.label}
                                  aria-current={page === n.id ? "page" : undefined}
                                  className={`nav-item ${page === n.id ? "active" : ""}`}
                                  onClick={() => navigate(n.id)}
                                >
                                  <SidebarIcon icon={n.icon} active={page === n.id} />
                                  <span>{n.label}</span>
                                  {n.id === "home" && <ImportantNoticeBadge />}
                                </MenuButton>
                              </SidebarTooltip>
                              {n.id === "bots" && (
                                <RailBots
                                  selected={page === "bots" ? botId : undefined}
                                  onOpen={(id) => {
                                    setBotId(id);
                                    setPage("bots");
                                    setSidebarOpen(false);
                                  }}
                                />
                              )}
                            </Fragment>
                          ))}
                      </fieldset>
                    ))}
                </nav>
              ))}
              <SidebarTooltip label={t("Quick find", "빠르게 찾기")}>
                <MenuButton
                  className="nav-item"
                  aria-label={t("Quick find", "빠르게 찾기")}
                  onClick={() => setSearchOpen(true)}
                >
                  <SidebarIcon icon={Search} />
                  <span>{t("Quick find", "빠르게 찾기")}</span>
                  <kbd>{"⌘ K" as const}</kbd>
                </MenuButton>
              </SidebarTooltip>
              <DropdownMenu
                open={overflowMenu === "navigation"}
                onOpenChange={(value) => setOverflowMenu(value ? "navigation" : null)}
              >
                <SidebarTooltip label={t("More", "더 보기")}>
                  <DropdownMenuTrigger asChild>
                    <MenuButton
                      className={`nav-item ${secondaryPages.includes(page) ? "active" : ""}`}
                      aria-label={t("More", "더 보기")}
                    >
                      <SidebarIcon icon={MoreHorizontal} active={secondaryPages.includes(page)} />
                      <span>{t("More", "더 보기")}</span>
                    </MenuButton>
                  </DropdownMenuTrigger>
                </SidebarTooltip>
                <DropdownMenuContent
                  className="shell-overflow-menu"
                  side={sidebarOpen ? "top" : "right"}
                  align={sidebarOpen ? "start" : "end"}
                  sideOffset={8}
                  collisionPadding={8}
                >
                  {nav
                    .filter((n) => secondaryPages.includes(n.id))
                    .map((n) => (
                      <DropdownMenuItem
                        key={n.id}
                        data-current={page === n.id}
                        onSelect={() => navigate(n.id)}
                      >
                        <n.icon />
                        <span>{n.label}</span>
                      </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div className="sidebar-bottom">
              <SidebarTooltip label={t("Browser", "브라우저")}>
                <MenuButton
                  className="nav-item"
                  aria-label={t("Browser", "브라우저")}
                  onClick={() => openPanel("browser")}
                >
                  <SidebarIcon icon={Globe} />
                  <span>{t("Browser", "브라우저")}</span>
                </MenuButton>
              </SidebarTooltip>

              <SidebarTooltip label={t("Connections & Settings", "연결 및 설정")}>
                <MenuButton
                  className={`nav-item ${page === "connections" ? "active" : ""}`}
                  aria-label={t("Connections & Settings", "연결 및 설정")}
                  onClick={() => navigate("connections")}
                >
                  <SidebarIcon icon={Settings} active={page === "connections"} />
                  <span>{t("Connections & Settings", "연결 및 설정")}</span>
                </MenuButton>
              </SidebarTooltip>
            </div>
          </aside>
        </TooltipProvider>
        <div className="main-shell">
          <header className="topbar" data-tauri-drag-region>
            <div className="breadcrumb" data-tauri-drag-region>
              {navigation.controls}
              <Button
                variant="ghost"
                size="icon"
                className="mobile-menu"
                onClick={() => setSidebarOpen(true)}
                aria-label={t("Open menu", "메뉴 열기")}
                aria-expanded={sidebarOpen}
                aria-controls="main-navigation"
              >
                <Menu />
              </Button>
            </div>
            <time className="header-date" data-tauri-drag-region>
              {formatDate(new Date(), {
                month: "long",
                day: "numeric",
                weekday: "long",
              })}
            </time>
            <div className="topbar-right">
              <ReleaseButton />
              {headerItems
                .filter((item) => item.placement === "button")
                .map((item) =>
                  item.native ? (
                    <NativeAddonHeader
                      key={item.key}
                      native={item.native}
                      org={
                        panelTags[item.target] ??
                        (currentOrg !== ALL ? currentOrg : (ORGS[0]?.id ?? ALL))
                      }
                      onVisibilityChange={setAddonHeaderOpen}
                      onOpen={() => openPanel(item.target)}
                    />
                  ) : (
                    <Button
                      key={item.key}
                      variant="ghost"
                      size="sm"
                      className="addon-header-button"
                      onClick={() => openPanel(item.target)}
                    >
                      {item.title}
                    </Button>
                  ),
                )}
              <EnergyPopover />
              {(() => {
                const menuHeaderItems = headerItems.filter((item) => item.placement === "menu");
                if (!menuHeaderItems.length) return null;
                return (
                  <DropdownMenu
                    open={overflowMenu === "header"}
                    onOpenChange={(value) => setOverflowMenu(value ? "header" : null)}
                  >
                    <DropdownMenuTrigger asChild>
                      <Button
                        className="header-overflow-trigger"
                        variant="ghost"
                        size="icon"
                        aria-label={t("More screen tools", "화면 도구 더 보기")}
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      className="shell-overflow-menu"
                      align="end"
                      sideOffset={6}
                      collisionPadding={8}
                    >
                      {menuHeaderItems.map((item) => (
                        <DropdownMenuItem key={item.key} onSelect={() => openPanel(item.target)}>
                          <Puzzle />
                          <span>{item.title}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                );
              })()}
            </div>
          </header>
          <main
            className={`page-${page} ${page === "bots" ? "page-projects" : ""} ${["home", "projects", "bots"].includes(page) ? "" : "utility-page"}`}
          >
            <div
              className="page-header"
              hidden={[
                "home",
                "projects",
                "bots",
                "journal",
                "providers",
                "routines",
                "skills",
                "connections",
                "inbox",
                "deployments",
              ].includes(page)}
            >
              <div>
                <div className="page-title-row">
                  <h1>{title}</h1>
                  {page === "usage" && <UsageInfo />}
                </div>
                {page === "home" && (
                  <div className="page-date">
                    {formatDate(new Date(), {
                      month: "long",
                      day: "numeric",
                      weekday: "long",
                    })}
                  </div>
                )}
              </div>
            </div>

            {["vault", "connectors", "inbox"].includes(page) && (
              <OrganizationTagSelect
                allowAll
                value={org}
                onChange={(tag) => setPageTags((prev) => ({ ...prev, [page]: tag }))}
              />
            )}
            {page === "vault" && (
              <AppTabs
                value={vaultTab}
                onValueChange={(value) => {
                  setVaultTab(value);
                  setConnectorService(undefined);
                }}
                className="account-vault-page"
                label={t("Account and vault type", "계정·금고 종류")}
                items={vaultTabs(t)}
              >
                <AppTabPanel value="accounts">
                  <VaultPanel
                    key={`accounts:${org}`}
                    org={org}
                    initialService={connectorService}
                    onOpenBrowser={openBrowser}
                  />
                </AppTabPanel>
                <AppTabPanel value="secrets">
                  <VaultPanel
                    key={`secrets:${org}`}
                    org={org}
                    initialService={connectorService}
                    mode="secrets"
                    onOpenBrowser={openBrowser}
                  />
                </AppTabPanel>
                <AppTabPanel value="connections">
                  <ProviderPanel
                    org={org}
                    onVault={() => {
                      setConnectorService(undefined);
                      setVaultTab("secrets");
                    }}
                  />
                </AppTabPanel>
              </AppTabs>
            )}
            {page === "projects" && (
              <Timed id="projects-page">
                <ProjectDesk record={navigation.record} key={org} org={org} seed={workSeed} />
              </Timed>
            )}
            {page === "home" && (
              <Timed id="today">
                <TodayWorkspace
                  key={todaySession}
                  historyId={todaySession}
                  setHistoryId={setTodaySession}
                  org={org}
                  composeBot={composeBot}
                  onDraftOpened={() => setComposeBot(false)}
                  onProject={(seed) => {
                    setWorkSeed(seed);
                    navigate("projects");
                  }}
                />
              </Timed>
            )}
            {page === "deployments" && (
              <DeploymentDashboard key={org} org={org} onAccounts={() => navigate("vault")} />
            )}
            {page === "connectors" && (
              <ConnectorPanel
                org={org}
                onOpenBrowser={openBrowser}
                onAccounts={(service, secret) => {
                  setPageTags((prev) => ({ ...prev, vault: org }));
                  navigate(secret ? "providers" : "vault", service);
                }}
              />
            )}
            {page === "journal" && <JournalPanel org={org} />}
            {page === "skills" && <SkillManager org={org} />}
            {page === "bots" && (
              <Timed id="bots-page">
                <BotsPanel
                  org={org}
                  botId={botId}
                  onBot={setBotId}
                  onCreate={() => {
                    setComposeBot(true);
                    navigate("home");
                  }}
                  onProject={(seed) => {
                    setWorkSeed(seed);
                    navigate("projects");
                  }}
                />
              </Timed>
            )}
            {page === "routines" && (
              <RoutinesPanel
                org={org}
                seed={routineSeed}
                onProject={(seed) => {
                  if (seed.projectId === "today") {
                    resumeToday(seed.sessionId ?? "");
                    return;
                  }
                  setWorkSeed(seed);
                  navigate("projects");
                }}
              />
            )}
            {page === "routines" && workerOrg && (
              <WorkerLocations key={workerOrg} org={workerOrg} />
            )}
            {page === "tasks" && (
              <TasksPage
                tasks={visibleTasks}
                onTask={setSelectedTask}
                onNew={() => startRequest()}
              />
            )}
            {page === "usage" && (
              <>
                <SubscriptionLimits />
                <ProviderBalances key={org} org={org} openConsole={openBillingConsole} />
              </>
            )}
            {page === "usage" && (
              <UsageHistory
                rows={todayRows}
                report={report}
                loading={loading}
                error={error}
                refresh={() => void refresh()}
              />
            )}
            {page === "inbox" && (
              <NotificationInbox org={org} onVault={() => navigate("providers")} />
            )}
            {page === "connections" && (
              <SettingsPanel initialTab={settingsTab} onTabChange={setSettingsTab} />
            )}
          </main>
        </div>
        <SearchDialog
          open={searchOpen}
          onOpenChange={setSearchOpen}
          tasks={visibleTasks}
          onNavigate={navigate}
          onTask={setSelectedTask}
        />
        <TaskDialog
          task={selectedTask}
          onClose={() => setSelectedTask(null)}
          onRun={(task) => {
            setWorkSeed({
              prompt: task.text,
              provider: task.agent === "Claude Code" ? "claude" : "codex",
              nonce: Date.now(),
            });
            setSelectedTask(null);
            navigate("projects");
          }}
          onToggle={(task) => {
            setTasks((old) =>
              old.map((item) => {
                if (item.id !== task.id) return item;
                return { ...item, state: item.state === "done" ? "draft" : "done" };
              }),
            );
            setSelectedTask(null);
          }}
          onDelete={(task) => {
            setTasks((old) => old.filter((item) => item.id !== task.id));
            setSelectedTask(null);
            notify(t("Request deleted.", "요청을 삭제했어요."));
          }}
        />
      </div>
    </Workbench>
  );
}
