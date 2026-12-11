import type { PanelId } from "../components/workbench";
import type { AddonPanelId } from "../features/addons/model";

const panels = new Set<string>([
  "deployments",
  "terminal",
  "chrome",
  "gmail",
  "google-calendar",
  "vault-add",
  "browser",
  "usage",
  "agents",
  "media",
  "polish",
  "skills",
  "review",
  "weather",
  "youtube",
  "changes",
  "memory",
  "artifacts",
  "settings",
  "todo",
  "journal",
  "create",
  "simulator",
  "mcp",
  "remote-control",
  "status",
  "tasks",
  "bot",
]);

export const isAddonPanelId = (id: string): id is AddonPanelId => /^addon:[^:]+:[^:]+$/.test(id);

export function isOpenablePanel(panel: unknown): panel is PanelId {
  return typeof panel === "string" && (panels.has(panel) || isAddonPanelId(panel));
}
