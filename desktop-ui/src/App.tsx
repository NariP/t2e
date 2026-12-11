import { IntegrationDialog, SearchDialog, TaskDialog } from "@/app/dialogs";
import { TasksPage, UsageHistory, UsageInfo } from "@/app/pages";
import { CodeViewPanel } from "@/components/code-view/panel";
import { ConnectorPanel } from "@/components/connector-panel";
import { EnergyPopover } from "@/components/energy-control";
import { FigmaConnectionPanel } from "@/components/figma-connection";
import { GoogleConnect } from "@/components/google-connect";
import { JournalPanel } from "@/components/journal-panel";
import { NotificationInbox } from "@/components/notification-inbox";
import { OrganizationTagSelect } from "@/components/organization-tag-select";
import { ProjectContextPanel } from "@/components/project-context-panel";
import { ProviderBalances } from "@/components/provider-balances";
import { CreativePanel, ProviderPanel } from "@/components/provider-panel";
import { ReleaseButton } from "@/components/release-button";
import { ReviewPanel } from "@/components/review-panel";
import { SecretEntry } from "@/components/secret-entry";
import { SettingsPanel } from "@/components/settings-panel";
import { SidebarIcon } from "@/components/sidebar-icon";
import { SubscriptionLimits } from "@/components/subscription-limits";
import { TaskPanel } from "@/components/task-list/panel";
import { ImportantNoticeBadge } from "@/components/today-notices";
import { AgentActivity, TodayWorkspace } from "@/components/today-workspace";
import { notify } from "@/components/ui/toast";
import { WeatherPanel } from "@/components/weather-panel";
import { type PanelId, Workbench, WorkbenchScope } from "@/components/workbench";
import { AddonTabView } from "@/features/addons/AddonTab";
import { NativeAddonHeader, NativeAddonPanel } from "@/features/addons/NativeAddon";
import {
  addonHeaders,
  findAddonTab,
  isAddonPanel,
  useInstalledAddons,
} from "@/features/addons/model";
import { EnvImport } from "@/features/organizations/EnvImport";
import { OrganizationLanguage } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { captureSourceTarget } from "@/lib/capture-records";
import { displayLanguage, errorMessage } from "@/lib/error-text";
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
import type { Provider } from "@/lib/providers";
import { usePersistentPreferences } from "@/lib/settings";
import { signals } from "@/lib/signals";
import { readStored, writeStored, writeStoredJson } from "@/lib/stored";
import { useDocumentEvent, useWindowEvent } from "@/lib/use-event";
import { usePetOpen } from "@/lib/use-pet-open";
import { workspaceStore } from "@/lib/workspace-store";
import { ConnectionGuideLabel } from "./components/connection-guide";
import { Timed } from "./components/render-probe";
import { Pressable } from "./components/ui/rows";
import { MenuButton } from "./components/ui/rows";
import "@/workbench.css";
import "@/shell-layout.css";
import "@/utility-pages.css";
import { RailBots } from "@/components/bot-roster";
import { type BrowserSeed, BrowserWorkspace } from "@/components/browser-workspace";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarTooltip } from "@/components/ui/sidebar-tooltip";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UsageOverview } from "@/components/usage-panel";
import { VaultPanel } from "@/components/vault-panel";
import { type UsageReport, readUsage } from "@/lib/usage";
import {
  AudioLines,
  ChevronsLeft,
  ChevronsRight,
  Globe,
  Menu,
  MoreHorizontal,
  Puzzle,
  Search,
  Settings2,
  Smartphone,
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
  nav,
  navGroups,
  secondaryPages,
} from "@/app/navigation";
import {
  BotSidePanel,
  BotsPanel,
  ChromePanel,
  DeploymentDashboard,
  McpPanel,
  PolishPanel,
  ProjectDesk,
  RoutinesPanel,
  ScopedDeploymentDashboard,
  SessionCommandPanel,
  SimulatorPanel,
  SkillManager,
  TerminalPanel,
  WorkerLocations,
} from "@/app/panels";
export default function App() {
  const ORGS = useOrganizations();
  usePersistentPreferences();
  const [settingsTab, setSettingsTab] = useState("general");
  const [vaultTab, setVaultTab] = useState("accounts");
  const [connectorService, setConnectorService] = useState<string | undefined>();
  const [addonHeaderOpen, setAddonHeaderOpen] = useState(false);
  const addons = useInstalledAddons().items;
  const headerItems = addonHeaders(addons);
  const [panelRequest, setPanelRequest] = useState<{
    id: PanelId;
    nonce: number;
    org?: string;
  } | null>(() => (location.hash === "#browser" ? { id: "browser", nonce: Date.now() } : null));
  const openPanel = (id: PanelId) => setPanelRequest({ id, nonce: Date.now() });
  const [browserSeed, setBrowserSeed] = useState<BrowserSeed | null>(null);
  const [page, setPage] = useState<Page>(() => {
    const target = location.hash.slice(1);
    return (
      (target === "today" || target === "browser"
        ? "home"
        : target === "connections"
          ? "connections"
          : nav.find((item) => item.id === target)?.id) ?? "home"
    );
  });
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
  const [selectedIntegration, setSelectedIntegration] = useState<string | null>(null);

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
        setError(errorMessage(e, "사용량을 불러오지 못했어요."));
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
  useWindowEvent("hashchange", () => {
    const target = location.hash.slice(1);
    if (target === "browser") openPanel("browser");
    else if (target === "today" || target === "home") setPage("home");
    else if (target === "connections") setPage("connections");
    else {
      const next = nav.find((item) => item.id === target);
      if (next) setPage(next.id);
    }
  });
  useEffect(() => {
    const next = page === "home" ? "today" : page;
    if (location.hash.slice(1) !== next) history.replaceState(history.state, "", `#${next}`);
  }, [page]);
  const navigate = (next: Page, service?: string) => {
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
    if (nav.some((n) => n.id === id)) navigate(id as Page);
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
    if (project?.assistant) {
      setPage("home");
      setTimeout(() => signals.assistantResume.send({ sessionId: session.id }), 0);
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
  const openBrowser = (url: string) => {
    const space =
      org === ALL
        ? (panelTags.browser ?? (currentOrg !== ALL ? currentOrg : (ORGS[0]?.id ?? ALL)))
        : org;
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
  const visibleTasks = tasks.filter((t) => visibleIn(t.org, org));
  const todayRows = (report?.rows ?? []).filter((r) => r.date === report?.today);
  const startRequest = (text = "") => {
    navigate("home");
    setWorkSeed({ prompt: text, provider: "claude", nonce: Date.now() });
    navigate("projects");
  };
  const title = nav.find((n) => n.id === page)?.label ?? "연결 및 설정";

  return (
    <Workbench
      request={panelRequest}
      render={(id, active, scope) => {
        const scopeOrg = scope.split(":")[0] ?? "";
        const scopedOrg = isScope(scopeOrg) ? scopeOrg : org;
        const addonTab = isAddonPanel(id) ? findAddonTab(addons, id) : null;
        const chooseAccount =
          scopedOrg === "all" &&
          (!!addonTab?.native?.chooseAccount ||
            [
              "browser",
              "chrome",
              "create",
              "polish",
              "gmail",
              "google-calendar",
              "vault-import",
              "vault-transfer",
            ].includes(id));
        const panelOrg = chooseAccount
          ? (panelTags[id] ?? (currentOrg !== ALL ? currentOrg : (ORGS[0]?.id ?? ALL)))
          : scopedOrg;
        const accountTool = (body: React.ReactNode) =>
          chooseAccount ? (
            <div className="account-tool">
              <div className="account-tool-toolbar">
                <OrganizationTagSelect
                  onOpenChange={setAccountTagOpen}
                  label="계정 태그"
                  value={panelOrg}
                  onChange={(tag) => {
                    if (tag !== "all") setPanelTags((prev) => ({ ...prev, [id]: tag }));
                  }}
                />
              </div>
              <div className="account-tool-body">{body}</div>
            </div>
          ) : (
            body
          );
        if (isAddonPanel(id)) {
          if (addonTab?.native)
            return (
              <NativeAddonPanel
                native={addonTab.native}
                addon={addonTab.addon.id}
                org={panelOrg}
                accountTag={
                  chooseAccount ? (
                    <OrganizationTagSelect
                      onOpenChange={setAccountTagOpen}
                      label="계정 태그"
                      value={panelOrg}
                      onChange={(tag) => {
                        if (tag !== "all") setPanelTags((prev) => ({ ...prev, [id]: tag }));
                      }}
                    />
                  ) : undefined
                }
                active={
                  active &&
                  !accountTagOpen &&
                  !sidebarOpen &&
                  !searchOpen &&
                  !selectedTask &&
                  !selectedIntegration &&
                  !addonHeaderOpen &&
                  !overflowMenu
                }
              />
            );
          return addonTab ? (
            <AddonTabView tab={addonTab} scope={scope} />
          ) : (
            <p className="tool-pane muted">설치한 애드온에서 이 탭을 찾을 수 없어요.</p>
          );
        }
        if (id === "tasks") return <TaskPanel />;
        if (id === "changes") return <CodeViewPanel projectId={scope.split(":")[2] || ""} />;
        if (id === "memory" || id === "artifacts")
          return <ProjectContextPanel scope={scope} kind={id} />;
        if (id === "rename" || id === "resume" || id === "compact" || id === "remote-control")
          return (
            <SessionCommandPanel
              scope={scope}
              command={id}
              onOpen={(seed) => {
                setWorkSeed(seed);
                navigate("projects");
              }}
            />
          );
        if (id === "todo" || id === "journal")
          return (
            <JournalPanel
              org={panelOrg}
              kind={id === "todo" ? "todo" : undefined}
              projectId={scope.split(":")[1] === "project" ? scope.split(":")[2] : undefined}
            />
          );
        if (id === "create")
          return accountTool(
            <ProviderPanel org={panelOrg} mode="create" onVault={() => navigate("providers")} />,
          );
        if (id === "deployments")
          return (
            <ScopedDeploymentDashboard
              scope={scope}
              active={active}
              onAccounts={() => navigate("vault")}
            />
          );
        if (id === "gmail" || id === "google-calendar")
          return accountTool(
            <div className="tool-pane">
              <GoogleConnect org={panelOrg} service={id} />
            </div>,
          );
        if (id === "vault-add") return <SecretEntry org={panelOrg} active={active} />;
        if (id === "vault-import" || id === "vault-transfer")
          return accountTool(
            <div className="tool-pane">
              <OrganizationLanguage.Provider value={displayLanguage()}>
                <EnvImport
                  key={`${id}:${panelOrg}`}
                  organization={panelOrg}
                  only={id === "vault-transfer" ? "transfer" : undefined}
                  onImported={() => signals.vaultChange.send()}
                />
              </OrganizationLanguage.Provider>
            </div>,
          );
        if (id === "figma-login")
          return (
            <div className="tool-pane">
              <FigmaConnectionPanel />
            </div>
          );
        if (id === "simulator") return <SimulatorPanel scope={scope} active={active} />;
        if (id === "chrome")
          return accountTool(
            <ChromePanel
              scope={[panelOrg, ...scope.split(":").slice(1)].join(":")}
              active={active}
            />,
          );
        if (id === "mcp") return <McpPanel scope={scope} active={active} />;
        if (id === "terminal") return <TerminalPanel scope={scope} active={active} />;
        if (id === "settings") return <SettingsPanel />;
        if (id === "review")
          return (
            <ReviewPanel
              org={panelOrg}
              onProject={(seed) => {
                setWorkSeed(seed);
                navigate("projects");
              }}
            />
          );
        if (id === "weather") return <WeatherPanel />;
        if (id === "browser")
          return (
            <BrowserWorkspace
              org={panelOrg}
              active={active}
              suspended={
                sidebarOpen ||
                searchOpen ||
                !!selectedTask ||
                !!selectedIntegration ||
                !!overflowMenu
              }
              seed={active ? browserSeed : null}
              onAccountTagChange={(tag) => {
                setPanelTags((prev) => ({ ...prev, browser: tag as OrganizationTag }));
                setPanelRequest({ id: "browser", org: tag, nonce: Date.now() });
              }}
            />
          );
        if (id === "polish")
          return accountTool(
            <PolishPanel key={panelOrg} org={panelOrg} onVault={() => navigate("providers")} />,
          );
        if (id === "skills") return <SkillManager org={panelOrg} />;
        if (id === "bot")
          return (
            <BotSidePanel
              id={botId.replace(/^edit:/, "")}
              canExecute
              onOpenTask={(s: { provider: Provider; projectId: string; id: string }) => {
                setWorkSeed({
                  prompt: "",
                  provider: s.provider,
                  projectId: s.projectId,
                  sessionId: s.id,
                  nonce: Date.now(),
                });
                navigate("projects");
              }}
            />
          );
        if (id === "agents")
          return (
            <AgentActivity
              org={panelOrg}
              onProject={(seed) => {
                setWorkSeed(seed);
                navigate("projects");
              }}
            />
          );
        return (
          <div className="tool-pane">
            <h2>사용량</h2>
            <SubscriptionLimits />
            <ProviderBalances
              key={panelOrg}
              org={panelOrg}
              active={active}
              openConsole={openBillingConsole}
            />
            <UsageOverview
              report={report}
              loading={loading}
              error={error}
              refresh={() => void refresh()}
            />
          </div>
        );
      }}
    >
      <div className="app-shell sidebar-collapsed icon-rail compact-shell">
        <WorkbenchScope value={["projects", "home"].includes(page) ? null : `${org}:${page}`} />
        {sidebarOpen && (
          <Pressable
            className="sidebar-scrim"
            aria-label="메뉴 닫기"
            onClick={() => setSidebarOpen(false)}
          />
        )}
        <TooltipProvider delayDuration={250} skipDelayDuration={150}>
          <aside
            id="main-navigation"
            aria-label="주 메뉴"
            className={`sidebar ${sidebarOpen ? "open" : ""}`}
          >
            <div className="sidebar-heading">
              <Pressable className="brand" onClick={() => navigate("home")} aria-label="T2E 홈">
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
              </Pressable>
              <SidebarTooltip label={sidebarCollapsed ? "사이드바 펼치기" : "사이드바 접기"}>
                <Button
                  variant="ghost"
                  size="icon"
                  className="sidebar-toggle"
                  aria-label={sidebarCollapsed ? "사이드바 펼치기" : "사이드바 접기"}
                  aria-expanded={!sidebarCollapsed}
                  onClick={() => setSidebarCollapsed((value) => !value)}
                >
                  {sidebarCollapsed ? (
                    <ChevronsRight size={16} strokeWidth={1.6} />
                  ) : (
                    <ChevronsLeft size={16} strokeWidth={1.6} />
                  )}
                </Button>
              </SidebarTooltip>

              <Button
                variant="ghost"
                size="icon-lg"
                className="mobile-menu-close"
                aria-label="메뉴 닫기"
                onClick={() => setSidebarOpen(false)}
              >
                <X size={22} />
              </Button>
            </div>
            <div className="sidebar-navigation">
              {[
                { id: "sidebar-primary-nav", label: "작업 공간", groups: navGroups.slice(0, 2) },
                { id: "sidebar-secondary-nav", label: "도구와 연결", groups: navGroups.slice(2) },
              ].map(({ id, label, groups }) => (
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
                        key={group.label}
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
              <SidebarTooltip label="빠르게 찾기">
                <MenuButton
                  className="search-trigger"
                  aria-label="빠르게 찾기"
                  onClick={() => setSearchOpen(true)}
                >
                  <Search size={15} />
                  <span>빠르게 찾기</span>
                  <kbd>⌘ K</kbd>
                </MenuButton>
              </SidebarTooltip>
              <DropdownMenu
                open={overflowMenu === "navigation"}
                onOpenChange={(value) => setOverflowMenu(value ? "navigation" : null)}
              >
                <SidebarTooltip label="더 보기">
                  <DropdownMenuTrigger asChild>
                    <MenuButton
                      className={`nav-item ${secondaryPages.includes(page) ? "active" : ""}`}
                      aria-label="더 보기"
                    >
                      <SidebarIcon icon={MoreHorizontal} active={secondaryPages.includes(page)} />
                      <span>더 보기</span>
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
                  <DropdownMenuSeparator />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div className="sidebar-bottom">
              <SidebarTooltip label="브라우저">
                <MenuButton
                  className="nav-item"
                  aria-label="브라우저"
                  onClick={() => openPanel("browser")}
                >
                  <Globe size={18} strokeWidth={1.7} />
                  <span>브라우저</span>
                </MenuButton>
              </SidebarTooltip>

              <SidebarTooltip label="연결 및 설정">
                <MenuButton
                  className={`nav-item ${page === "connections" ? "active" : ""}`}
                  aria-label="연결 및 설정"
                  onClick={() => navigate("connections")}
                >
                  <SidebarIcon icon={Settings2} active={page === "connections"} />
                  <span>연결 및 설정</span>
                </MenuButton>
              </SidebarTooltip>
            </div>
          </aside>
        </TooltipProvider>
        <div className="main-shell">
          <header className="topbar">
            <div className="breadcrumb">
              <Button
                variant="ghost"
                size="icon"
                className="mobile-menu"
                onClick={() => setSidebarOpen(true)}
                aria-label="메뉴 열기"
                aria-expanded={sidebarOpen}
                aria-controls="main-navigation"
              >
                <Menu size={20} />
              </Button>
            </div>
            <time className="header-date">
              {new Date().toLocaleDateString("ko-KR", {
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
              <DropdownMenu
                open={overflowMenu === "header"}
                onOpenChange={(value) => setOverflowMenu(value ? "header" : null)}
              >
                <DropdownMenuTrigger asChild>
                  <Button
                    className="header-overflow-trigger"
                    variant="ghost"
                    size="icon"
                    aria-label="화면 도구 더 보기"
                  >
                    <MoreHorizontal size={18} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  className="shell-overflow-menu"
                  align="end"
                  sideOffset={6}
                  collisionPadding={8}
                >
                  <DropdownMenuItem
                    onSelect={() => {
                      navigate("connections");
                      setSettingsTab("remote");
                    }}
                  >
                    <Smartphone />
                    <span>원격 연결</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openPanel("agents")}>
                    <AudioLines />
                    <span>실행 현황</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      navigate("connections");
                      setSettingsTab("addons");
                    }}
                  >
                    <Puzzle />
                    <span>애드온</span>
                  </DropdownMenuItem>
                  {headerItems
                    .filter((item) => item.placement === "menu")
                    .map((item) => (
                      <DropdownMenuItem key={item.key} onSelect={() => openPanel(item.target)}>
                        <Puzzle />
                        <span>{item.title}</span>
                      </DropdownMenuItem>
                    ))}
                  <DropdownMenuItem onSelect={() => navigate("connections")}>
                    <Settings2 />
                    <span>연결 및 설정</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => signals.openGuide.send()}>
                    <Settings2 />
                    <span>
                      <ConnectionGuideLabel />
                    </span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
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
                    {new Date().toLocaleDateString("ko-KR", {
                      timeZone: "Asia/Seoul",
                      month: "long",
                      day: "numeric",
                      weekday: "long",
                    })}
                  </div>
                )}
              </div>
            </div>

            {["vault", "connectors", "inbox", "studio"].includes(page) && (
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
                label="계정·금고 종류"
                items={[
                  { id: "accounts", label: "로그인 계정" },
                  { id: "secrets", label: "API 키·비밀번호" },
                  { id: "connections", label: "AI 연결" },
                ]}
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
                <ProjectDesk key={org} org={org} seed={workSeed} />
              </Timed>
            )}
            {page === "home" && (
              <Timed id="today">
                <TodayWorkspace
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
                    setPageTags((tags) => ({ ...tags, home: org }));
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
            {page === "studio" && <CreativePanel org={org} />}
            {page === "connections" && <SettingsPanel initialTab={settingsTab} />}
          </main>
        </div>
        <SearchDialog
          open={searchOpen}
          onOpenChange={setSearchOpen}
          tasks={tasks}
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
              old.map((t) =>
                t.id === task.id ? { ...t, state: t.state === "done" ? "draft" : "done" } : t,
              ),
            );
            setSelectedTask(null);
          }}
          onDelete={(task) => {
            setTasks((old) => old.filter((t) => t.id !== task.id));
            setSelectedTask(null);
            notify("요청을 삭제했어요.");
          }}
        />
        <IntegrationDialog
          name={selectedIntegration}
          onClose={() => setSelectedIntegration(null)}
          onNavigate={navigate}
        />
      </div>
    </Workbench>
  );
}
