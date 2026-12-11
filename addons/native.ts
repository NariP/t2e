import type { NativeAddon } from "../desktop-ui/src/features/addons/native-types.ts";
import youtubeManifest from "./youtube-player/artifact.json";
import youtubePanel from "./youtube-player/panels/player.json";
import { claim as youtubeClaim } from "./youtube-player/ui/request.ts";

export const nativeAddons: NativeAddon[] = [
  {
    manifest: youtubeManifest,
    files: { "panels/player.json": youtubePanel },
    panel: "player",
    keepMounted: true,
    header: "music",
    chooseAccount: true,
    slash: { name: "youtube", label: "유튜브", description: "검색·재생목록·재생 제어" },
    claim: youtubeClaim,
    load: () => import("./youtube-player/ui/index.ts").then((m) => m.default),
  },
];
