import type { NativeAddonUi } from "@/features/addons/native-types";
import { YoutubePopover } from "./header.tsx";
import { YoutubePanel } from "./panel.tsx";

const ui: NativeAddonUi = { Panel: YoutubePanel, Header: YoutubePopover };
export default ui;
