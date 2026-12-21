import type { MediaItem } from "./creative-media";
export type MediaActions = {
  download: "mac" | "browser" | null;
  reveal: boolean;
  share: boolean;
};
function downloadWay(item: MediaItem, remote: boolean): MediaActions["download"] {
  if (remote) return "browser";
  const onDisk = !!item.projectId && (!!item.path || !!item.attachmentId);
  return onDisk ? "mac" : null;
}
export function mediaActions(
  item: MediaItem,
  host: { remote: boolean; canShare: boolean },
): MediaActions {
  return {
    download: downloadWay(item, host.remote),
    reveal: !host.remote && !!item.path && !!item.projectId && !item.attachmentId,
    share: host.canShare,
  };
}
export function canShareFiles() {
  if (typeof navigator === "undefined" || typeof navigator.canShare !== "function") return false;
  try {
    return navigator.canShare({ files: [new File([], "a.png", { type: "image/png" })] });
  } catch {
    return false;
  }
}
