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
export function dataBlob(data: string) {
  const [head = "", body = ""] = data.split(",", 2);
  const type = head.slice("data:".length).split(";")[0] ?? "";
  return new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))], { type });
}
export function sharePayload(name: string, src: string, held?: Blob): ShareData {
  const body = held ?? (src.startsWith("data:") ? dataBlob(src) : null);
  return body ? { files: [new File([body], name, { type: body.type })] } : { url: src };
}
