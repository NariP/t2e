import { deferred } from "@/components/deferred";

export const ScopedDeploymentDashboard = deferred<
  React.ComponentProps<
    typeof import("@/components/deployment-dashboard")["ScopedDeploymentDashboard"]
  >
>(() =>
  import("@/components/deployment-dashboard").then((m) => ({
    default: m.ScopedDeploymentDashboard,
  })),
);
export const McpPanel = deferred<
  React.ComponentProps<typeof import("@/components/mcp-panel")["McpPanel"]>
>(() => import("@/components/mcp-panel").then((m) => ({ default: m.McpPanel })));
export const DeploymentDashboard = deferred<
  React.ComponentProps<typeof import("@/components/deployment-dashboard")["DeploymentDashboard"]>
>(() =>
  import("@/components/deployment-dashboard").then((m) => ({ default: m.DeploymentDashboard })),
);
export const TerminalPanel = deferred<
  React.ComponentProps<typeof import("@/components/terminal-panel")["TerminalPanel"]>
>(() => import("@/components/terminal-panel").then((m) => ({ default: m.TerminalPanel })));
export const ChromePanel = deferred<
  React.ComponentProps<typeof import("@/components/chrome-panel")["ChromePanel"]>
>(() => import("@/components/chrome-panel").then((m) => ({ default: m.ChromePanel })));
export const SimulatorPanel = deferred<
  React.ComponentProps<typeof import("@/components/simulator-panel")["SimulatorPanel"]>
>(() => import("@/components/simulator-panel").then((m) => ({ default: m.SimulatorPanel })));
export const SessionCommandPanel = deferred<
  React.ComponentProps<typeof import("@/components/session-command-panel")["SessionCommandPanel"]>
>(() =>
  import("@/components/session-command-panel").then((m) => ({ default: m.SessionCommandPanel })),
);
export const ProjectDesk = deferred<
  React.ComponentProps<typeof import("@/components/project-desk")["ProjectDesk"]>
>(() => import("@/components/project-desk").then((m) => ({ default: m.ProjectDesk })));
export const SkillManager = deferred<
  React.ComponentProps<typeof import("@/components/skill-manager")["SkillManager"]>
>(() => import("@/components/skill-manager").then((m) => ({ default: m.SkillManager })));
export const PolishPanel = deferred<
  React.ComponentProps<typeof import("@/components/polish-panel")["PolishPanel"]>
>(() => import("@/components/polish-panel").then((m) => ({ default: m.PolishPanel })));
export const BotSidePanel = deferred<
  React.ComponentProps<typeof import("@/components/bot-home")["BotSidePanel"]>
>(() => import("@/components/bot-home").then((m) => ({ default: m.BotSidePanel })));
export const BotsPanel = deferred<
  React.ComponentProps<typeof import("@/components/bots-panel")["BotsPanel"]>
>(() => import("@/components/bots-panel").then((m) => ({ default: m.BotsPanel })));
export const RoutinesPanel = deferred<
  React.ComponentProps<typeof import("@/components/routines-panel")["RoutinesPanel"]>
>(() => import("@/components/routines-panel").then((m) => ({ default: m.RoutinesPanel })));
export const WorkerLocations = deferred<
  React.ComponentProps<typeof import("@/components/worker-locations")["WorkerLocations"]>
>(() => import("@/components/worker-locations").then((m) => ({ default: m.WorkerLocations })));
export const VaultPanel = deferred<
  React.ComponentProps<typeof import("@/components/vault-panel")["VaultPanel"]>
>(() => import("@/components/vault-panel").then((m) => ({ default: m.VaultPanel })));
export const ConnectorPanel = deferred<
  React.ComponentProps<typeof import("@/components/connector-panel")["ConnectorPanel"]>
>(() => import("@/components/connector-panel").then((m) => ({ default: m.ConnectorPanel })));
export const ProviderPanel = deferred<
  React.ComponentProps<typeof import("@/components/provider-panel")["ProviderPanel"]>
>(() => import("@/components/provider-panel").then((m) => ({ default: m.ProviderPanel })));
export const CreativePanel = deferred<
  React.ComponentProps<typeof import("@/components/provider-panel")["CreativePanel"]>
>(() => import("@/components/provider-panel").then((m) => ({ default: m.CreativePanel })));
export const CodeViewPanel = deferred<
  React.ComponentProps<typeof import("@/components/code-view/panel")["CodeViewPanel"]>
>(() => import("@/components/code-view/panel").then((m) => ({ default: m.CodeViewPanel })));
export const SecretEntry = deferred<
  React.ComponentProps<typeof import("@/components/secret-entry")["SecretEntry"]>
>(() => import("@/components/secret-entry").then((m) => ({ default: m.SecretEntry })));
export const WeatherPanel = deferred<Record<string, never>>(() =>
  import("@/components/weather-panel").then((m) => ({ default: m.WeatherPanel })),
);
export const ProjectContextPanel = deferred<
  React.ComponentProps<typeof import("@/components/project-context-panel")["ProjectContextPanel"]>
>(() =>
  import("@/components/project-context-panel").then((m) => ({ default: m.ProjectContextPanel })),
);
export const ReviewPanel = deferred<
  React.ComponentProps<typeof import("@/components/review-panel")["ReviewPanel"]>
>(() => import("@/components/review-panel").then((m) => ({ default: m.ReviewPanel })));
