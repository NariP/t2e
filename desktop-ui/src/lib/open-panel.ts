import type { PanelId } from "../components/workbench";
import type { AddonPanelId } from "../features/addons/model";
import { builtinPanelIds, panelCatalog } from "./panel-catalog.ts";

const panels = new Set<string>(builtinPanelIds.filter((id) => panelCatalog[id].agent));

export const isAddonPanelId = (id: string): id is AddonPanelId => /^addon:[^:]+:[^:]+$/.test(id);

export function isOpenablePanel(panel: unknown): panel is PanelId {
  return typeof panel === "string" && (panels.has(panel) || isAddonPanelId(panel));
}
