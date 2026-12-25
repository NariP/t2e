import type { Text } from "@/features/organizations/language";
import { type BuiltinPanelId, isBuiltinPanel, panelTitle } from "./panel-catalog.ts";
import { currentText } from "./translation.ts";

export type PhoneRoute =
  | "deployments"
  | "memory"
  | "artifacts"
  | "create"
  | "workflow"
  | "resume"
  | "tasks"
  | "rename"
  | "changes"
  | "todo"
  | "journal";

const MAC_ONLY = null;

export const phonePanels = {
  deployments: "deployments",
  memory: "memory",
  artifacts: "artifacts",
  create: "create",
  workflow: "workflow",
  resume: "resume",
  tasks: "tasks",
  rename: "rename",
  changes: "changes",
  todo: "todo",
  journal: "journal",
  simulator: MAC_ONLY,
  mcp: MAC_ONLY,
  terminal: MAC_ONLY,
  chrome: MAC_ONLY,
  gmail: MAC_ONLY,
  "google-calendar": MAC_ONLY,
  "vault-add": MAC_ONLY,
  "vault-import": MAC_ONLY,
  "vault-transfer": MAC_ONLY,
  "figma-login": MAC_ONLY,
  status: MAC_ONLY,
  compact: MAC_ONLY,
  "remote-control": MAC_ONLY,
  browser: MAC_ONLY,
  usage: MAC_ONLY,
  polish: MAC_ONLY,
  skills: MAC_ONLY,
  review: MAC_ONLY,
  weather: MAC_ONLY,
  settings: MAC_ONLY,
  bot: MAC_ONLY,
  swarm: MAC_ONLY,
  insights: MAC_ONLY,
} as const satisfies Record<BuiltinPanelId, PhoneRoute | null>;

export function phoneRoute(id: string): PhoneRoute | null {
  return isBuiltinPanel(id) ? phonePanels[id] : null;
}

export const macOnlyNotice = (t: Text, name: string) =>
  t("{name} · Only on the Mac", "{name} · Mac 전용 기능이에요", { name });

export function openPhonePanel(
  id: string,
  open: Record<PhoneRoute, (org?: string) => void>,
  macOnly: (name: string) => void,
  org?: string,
) {
  const route = phoneRoute(id);
  if (route) open[route](org);
  else {
    const t = currentText();
    macOnly(isBuiltinPanel(id) ? panelTitle(t, id) : t("Add-on", "애드온"));
  }
}
