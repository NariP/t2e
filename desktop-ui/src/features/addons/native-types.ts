import type { ComponentType, ReactNode } from "react";

export type AddonPanelProps = {
  addon: string;
  org: string;
  active: boolean;
  accountTag?: ReactNode;
};
export type AddonHeaderProps = {
  org: string;
  onOpen: () => void;
  onVisibilityChange: (open: boolean) => void;
};
export type NativeAddonUi = {
  Panel: ComponentType<AddonPanelProps>;
  Header?: ComponentType<AddonHeaderProps>;
};
export type NativeAddon = {
  manifest: unknown;
  files: Record<string, unknown>;
  panel: string;
  keepMounted?: boolean;
  header?: string;
  chooseAccount?: boolean;
  slash?: { name: string; label: string; description: string };
  claim?: (text: string, org: string) => boolean;
  load: () => Promise<NativeAddonUi>;
};
