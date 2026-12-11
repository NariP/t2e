import { deferred } from "@/components/deferred";
import { type ComponentType, Suspense, lazy } from "react";
import type { AddonHeaderProps, AddonPanelProps, NativeAddon } from "./native-types";

const panels = new Map<NativeAddon, ComponentType<AddonPanelProps>>();
const headers = new Map<NativeAddon, ComponentType<AddonHeaderProps>>();
function panelOf(native: NativeAddon) {
  let Panel = panels.get(native);
  if (!Panel) {
    Panel = deferred<AddonPanelProps>(() => native.load().then((ui) => ({ default: ui.Panel })));
    panels.set(native, Panel);
  }
  return Panel;
}
const NoHeader = () => null;
function headerOf(native: NativeAddon) {
  let Header = headers.get(native);
  if (!Header) {
    Header = lazy(() => native.load().then((ui) => ({ default: ui.Header ?? NoHeader })));
    headers.set(native, Header);
  }
  return Header;
}
export function NativeAddonPanel({ native, ...props }: AddonPanelProps & { native: NativeAddon }) {
  const Panel = panelOf(native);
  return <Panel {...props} />;
}
export function NativeAddonHeader({
  native,
  ...props
}: AddonHeaderProps & { native: NativeAddon }) {
  const Header = headerOf(native);
  return (
    <Suspense fallback={null}>
      <Header {...props} />
    </Suspense>
  );
}
