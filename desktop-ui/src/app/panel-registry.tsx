import type { Page } from "@/app/navigation";
import {
  BotSidePanel,
  ChromePanel,
  McpPanel,
  PolishPanel,
  ScopedDeploymentDashboard,
  SessionCommandPanel,
  SimulatorPanel,
  SkillManager,
  TerminalPanel,
} from "@/app/panels";
import { type BrowserSeed, BrowserWorkspace } from "@/components/browser-workspace";
import { CodeViewPanel } from "@/components/code-view/panel";
import { FigmaConnectionPanel } from "@/components/figma-connection";
import { GoogleConnect } from "@/components/google-connect";
import { JournalPanel } from "@/components/journal-panel";
import { ProjectContextPanel } from "@/components/project-context-panel";
import type { WorkSeed } from "@/components/project-workspace";
import { ProviderBalances } from "@/components/provider-balances";
import { ProviderPanel } from "@/components/provider-panel";
import { ReviewPanel } from "@/components/review-panel";
import { SecretEntry } from "@/components/secret-entry";
import { SettingsPanel } from "@/components/settings-panel";
import { SubscriptionLimits } from "@/components/subscription-limits";
import { TaskPanel } from "@/components/task-list/panel";
import { AgentActivity } from "@/components/today-workspace";
import { UsageOverview } from "@/components/usage-panel";
import { WeatherPanel } from "@/components/weather-panel";
import { EnvImport } from "@/features/organizations/EnvImport";
import { OrganizationLanguage } from "@/features/organizations/language";
import { displayLanguage } from "@/lib/error-text";
import {
  type BuiltinPanelId,
  type PanelMeta,
  builtinPanelIds,
  panelCatalog,
} from "@/lib/panel-catalog";
import type { Provider } from "@/lib/providers";
import { signals } from "@/lib/signals";
import type { UsageReport } from "@/lib/usage";
import type { ReactNode } from "react";

export type PanelContext = {
  scope: string;
  active: boolean;
  org: string;
  botId: string;
  browserSeed: BrowserSeed | null;
  suspended: boolean;
  usage: { report: UsageReport | null; loading: boolean; error: string; refresh: () => void };
  navigate: (page: Page) => void;
  openProject: (seed: WorkSeed) => void;
  openBillingConsole: (url: string, space: string) => void;
  onBrowserAccountTag: (tag: string) => void;
};
export type PanelRender = (panel: PanelContext) => ReactNode;
type RenderedPanelId = Exclude<BuiltinPanelId, "media">;

const sessionCommand =
  (command: "rename" | "resume" | "compact" | "remote-control"): PanelRender =>
  (p) => <SessionCommandPanel scope={p.scope} command={command} onOpen={p.openProject} />;
const projectContext =
  (kind: "memory" | "artifacts"): PanelRender =>
  (p) => <ProjectContextPanel scope={p.scope} kind={kind} />;
const journal =
  (id: "todo" | "journal"): PanelRender =>
  (p) => (
    <JournalPanel
      org={p.org}
      kind={id === "todo" ? "todo" : undefined}
      projectId={p.scope.split(":")[1] === "project" ? p.scope.split(":")[2] : undefined}
    />
  );
const google =
  (service: "gmail" | "google-calendar"): PanelRender =>
  (p) => (
    <div className="tool-pane">
      <GoogleConnect org={p.org} service={service} />
    </div>
  );
const envImport =
  (id: "vault-import" | "vault-transfer"): PanelRender =>
  (p) => (
    <div className="tool-pane">
      <OrganizationLanguage.Provider value={displayLanguage()}>
        <EnvImport
          key={`${id}:${p.org}`}
          organization={p.org}
          only={id === "vault-transfer" ? "transfer" : undefined}
          onImported={() => signals.vaultChange.send()}
        />
      </OrganizationLanguage.Provider>
    </div>
  );
const usagePane: PanelRender = (p) => (
  <div className="tool-pane">
    <h2>사용량</h2>
    <SubscriptionLimits />
    <ProviderBalances
      key={p.org}
      org={p.org}
      active={p.active}
      openConsole={p.openBillingConsole}
    />
    <UsageOverview
      report={p.usage.report}
      loading={p.usage.loading}
      error={p.usage.error}
      refresh={p.usage.refresh}
    />
  </div>
);

const panelRenderers: Record<RenderedPanelId, PanelRender> = {
  tasks: () => <TaskPanel />,
  changes: (p) => <CodeViewPanel projectId={p.scope.split(":")[2] || ""} />,
  memory: projectContext("memory"),
  artifacts: projectContext("artifacts"),
  rename: sessionCommand("rename"),
  resume: sessionCommand("resume"),
  compact: sessionCommand("compact"),
  "remote-control": sessionCommand("remote-control"),
  todo: journal("todo"),
  journal: journal("journal"),
  create: (p) => (
    <ProviderPanel org={p.org} mode="create" onVault={() => p.navigate("providers")} />
  ),
  deployments: (p) => (
    <ScopedDeploymentDashboard
      scope={p.scope}
      active={p.active}
      onAccounts={() => p.navigate("vault")}
    />
  ),
  gmail: google("gmail"),
  "google-calendar": google("google-calendar"),
  "vault-add": (p) => <SecretEntry org={p.org} active={p.active} />,
  "vault-import": envImport("vault-import"),
  "vault-transfer": envImport("vault-transfer"),
  "figma-login": () => (
    <div className="tool-pane">
      <FigmaConnectionPanel />
    </div>
  ),
  simulator: (p) => <SimulatorPanel scope={p.scope} active={p.active} />,
  chrome: (p) => (
    <ChromePanel scope={[p.org, ...p.scope.split(":").slice(1)].join(":")} active={p.active} />
  ),
  mcp: (p) => <McpPanel scope={p.scope} active={p.active} />,
  terminal: (p) => <TerminalPanel scope={p.scope} active={p.active} />,
  settings: () => <SettingsPanel />,
  review: (p) => <ReviewPanel org={p.org} onProject={p.openProject} />,
  weather: () => <WeatherPanel />,
  browser: (p) => (
    <BrowserWorkspace
      org={p.org}
      active={p.active}
      suspended={p.suspended}
      seed={p.active ? p.browserSeed : null}
      onAccountTagChange={p.onBrowserAccountTag}
    />
  ),
  polish: (p) => <PolishPanel key={p.org} org={p.org} onVault={() => p.navigate("providers")} />,
  skills: (p) => <SkillManager org={p.org} />,
  bot: (p) => (
    <BotSidePanel
      id={p.botId.replace(/^edit:/, "")}
      canExecute
      onOpenTask={(s: { provider: Provider; projectId: string; id: string }) =>
        p.openProject({
          prompt: "",
          provider: s.provider,
          projectId: s.projectId,
          sessionId: s.id,
          nonce: Date.now(),
        })
      }
    />
  ),
  agents: (p) => <AgentActivity org={p.org} onProject={p.openProject} />,
  status: usagePane,
  usage: usagePane,
};

export type PanelEntry = PanelMeta & { id: BuiltinPanelId; render: PanelRender };

export const panelRegistry = Object.fromEntries(
  builtinPanelIds.map((id) => [
    id,
    { ...panelCatalog[id], id, render: id === "media" ? usagePane : panelRenderers[id] },
  ]),
) as Record<BuiltinPanelId, PanelEntry>;
