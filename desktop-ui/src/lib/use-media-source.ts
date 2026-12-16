import { useEffect, useState } from "react";
import { type MediaItem, mediaMime } from "./creative-media";
import { errorMessage } from "./error-text.ts";
import { call, remoteWorkspace } from "./workspace";

function blobOf(data: string) {
  const [head = "", body = ""] = data.split(",", 2);
  const type = head.slice("data:".length).split(";")[0] ?? "";
  return new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))], { type });
}

async function read(item: MediaItem): Promise<string | Blob> {
  if (item.url) return item.url;
  const { projectId, sessionId, path, attachmentId } = item;
  if (attachmentId) {
    const data = await call<string>("attachment_media", { projectId, id: attachmentId });
    return item.kind !== "image" && data.startsWith("data:") ? blobOf(data) : data;
  }
  if (!path || !projectId) throw Error("미리보기 주소를 찾지 못했어요.");
  const args = { projectId, path, ...(sessionId ? { sessionId } : {}) };
  if (remoteWorkspace) return blobOf(await call<string>("artifact_preview", args));
  const bytes = await call<ArrayBuffer>("artifact_preview", args);
  const ext = path.split(".").pop()?.toLowerCase() || "";
  return new Blob([bytes], { type: mediaMime[ext] || "application/octet-stream" });
}

export function useMediaSource(item: MediaItem | undefined) {
  const [result, setResult] = useState<{ id: string; url?: string; error?: string } | null>(null);
  const wanted = item ? JSON.stringify(item) : "";
  useEffect(() => {
    if (!wanted) return;
    const current = JSON.parse(wanted) as MediaItem;
    let live = true;
    let owned = "";
    void read(current)
      .then((source) => {
        if (!live) return;
        if (typeof source !== "string") owned = URL.createObjectURL(source);
        setResult({ id: current.id, url: typeof source === "string" ? source : owned });
      })
      .catch((e) => {
        if (live)
          setResult({ id: current.id, error: errorMessage(e, "미리보기를 불러오지 못했어요.") });
      });
    return () => {
      live = false;
      if (owned) URL.revokeObjectURL(owned);
    };
  }, [wanted]);
  const mine = item && result?.id === item.id ? result : null;
  return {
    src: mine?.url,
    loading: !!item && !mine,
    error: mine?.error || "",
    setError: (error: string) => {
      if (item) setResult({ id: item.id, error });
    },
  };
}
