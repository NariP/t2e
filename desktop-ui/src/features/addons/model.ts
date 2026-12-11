import { signals } from "@/lib/signals";
import { create } from "zustand";
import billingManifest from "../../../../addons/billing-console/artifact.json";
import billingPanel from "../../../../addons/billing-console/panels/balance.json";
import creativeManifest from "../../../../addons/creative-studio/artifact.json";
import creativePanel from "../../../../addons/creative-studio/panels/materials.json";
import deploymentsManifest from "../../../../addons/deployment-dashboard/artifact.json";
import deploymentsPanel from "../../../../addons/deployment-dashboard/panels/deployments.json";
import petManifest from "../../../../addons/desktop-pet/artifact.json";
import petPanel from "../../../../addons/desktop-pet/panels/pet.json";
import nativeManifest from "../../../../addons/native-controls/artifact.json";
import nativePanel from "../../../../addons/native-controls/panels/native.json";
import { nativeAddons } from "../../../../addons/native.ts";
import simulatorManifest from "../../../../addons/simulator/artifact.json";
import simulatorPanel from "../../../../addons/simulator/panels/devices.json";
import editorManifest from "../../../../addons/text-editor/artifact.json";
import editorPanel from "../../../../addons/text-editor/panels/edit.json";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import { reviewedAddon } from "../artifacts/reviewed";
import type { NativeAddon } from "./native-types";

export type BuiltinPanel =
  | "simulator"
  | "deployments"
  | "create"
  | "polish"
  | "usage"
  | "pet"
  | "native";
const builtins: [BuiltinPanel, (item: Artifact) => boolean][] = [
  ["create", reviewedAddon(creativeManifest, { "panels/materials.json": creativePanel })],
  ["polish", reviewedAddon(editorManifest, { "panels/edit.json": editorPanel })],
  ["usage", reviewedAddon(billingManifest, { "panels/balance.json": billingPanel })],
  ["pet", reviewedAddon(petManifest, { "panels/pet.json": petPanel })],
  ["native", reviewedAddon(nativeManifest, { "panels/native.json": nativePanel })],
  ["simulator", reviewedAddon(simulatorManifest, { "panels/devices.json": simulatorPanel })],
  [
    "deployments",
    reviewedAddon(deploymentsManifest, { "panels/deployments.json": deploymentsPanel }),
  ],
];
export const builtinOf = (item: Artifact) =>
  builtins.find(([, matches]) => matches(item))?.[0] ?? null;

export type AddonPanelId = `addon:${string}:${string}`;
export const addonPanelId = (addon: string, panel: string): AddonPanelId =>
  `addon:${addon}:${panel}`;
export const isAddonPanel = (id: string): id is AddonPanelId => /^addon:[^:]+:[^:]+$/.test(id);

const natives = nativeAddons.map(
  (native) => [native, reviewedAddon(native.manifest, native.files)] as const,
);
export const nativeOf = (item: Artifact): NativeAddon | null =>
  natives.find(([, matches]) => matches(item))?.[0] ?? null;

export type AddonTab = {
  id: AddonPanelId;
  title: string;
  addon: Artifact;
  panel: { id: string; title: string; entry: string };
  native: NativeAddon | null;
};
export type AddonHeader = {
  key: string;
  title: string;
  placement: "button" | "menu";
  target: AddonPanelId;
  native: NativeAddon | null;
};

type Installed = { items: Artifact[]; ready: boolean; error: string };
const useInstalled = create<Installed>(() => ({ items: [], ready: false, error: "" }));
let loading: Promise<void> | null = null;
let stale = false;
export function refreshAddons() {
  if (loading) {
    stale = true;
    return loading;
  }
  loading = library
    .list(null)
    .then(
      (rows) =>
        useInstalled.setState({
          items: rows.filter((row) => row.origin && row.bundle.manifest.kind === "addon"),
          ready: true,
          error: "",
        }),
      (e) => useInstalled.setState({ ready: true, error: String(e) }),
    )
    .finally(() => {
      loading = null;
      if (stale) {
        stale = false;
        void refreshAddons();
      }
    });
  return loading;
}
let watching = false;
function watch() {
  if (watching) return;
  watching = true;
  signals.addonsChange.on(() => void refreshAddons());
  void refreshAddons();
}
export function useInstalledAddons() {
  watch();
  return useInstalled();
}
export function useBuiltinInstalled(panel: BuiltinPanel) {
  watch();
  return useInstalled((state) => state.items.some((item) => builtinOf(item) === panel));
}

export function addonTabs(items: Artifact[]): AddonTab[] {
  return items
    .filter((item) => !builtinOf(item))
    .flatMap((addon) =>
      (addon.bundle.manifest.panels ?? []).map((panel) => {
        const native = nativeOf(addon);
        return {
          id: addonPanelId(addon.id, panel.id),
          title: panel.title,
          addon,
          panel,
          native: native?.panel === panel.id ? native : null,
        };
      }),
    );
}
export function addonHeaders(items: Artifact[]): AddonHeader[] {
  return items
    .filter((item) => !builtinOf(item))
    .flatMap((addon) =>
      (addon.bundle.manifest.headers ?? []).map((header) => {
        const native = nativeOf(addon);
        return {
          key: `${addon.id}:${header.id}`,
          title: header.title,
          placement: header.placement ?? "button",
          target: addonPanelId(addon.id, header.panel),
          native: native?.header === header.id ? native : null,
        };
      }),
    );
}
export function findAddonTab(items: Artifact[], id: string) {
  return addonTabs(items).find((tab) => tab.id === id) ?? null;
}
export function claimAddonText(items: Artifact[], text: string, org: string) {
  for (const tab of addonTabs(items)) if (tab.native?.claim?.(text, org)) return tab.id;
  return null;
}
export const readInstalledAddons = () => useInstalled.getState().items;
export type AddonSlash = { name: string; label: string; description: string; panel: AddonPanelId };
export function addonSlashCommands(items: Artifact[]): AddonSlash[] {
  return addonTabs(items).flatMap((tab) =>
    tab.native?.slash ? [{ ...tab.native.slash, panel: tab.id }] : [],
  );
}
