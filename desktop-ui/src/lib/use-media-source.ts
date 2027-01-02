import { useEffect, useState } from "react";
import { type MediaItem, mediaMime } from "./creative-media";
import { errorMessage } from "./error-text.ts";
import { dataBlob } from "./media-actions.ts";
import { textError } from "./translation.ts";
import { call } from "./workspace";

async function read(item: MediaItem): Promise<string | Blob> {
  if (item.url) return item.url;
  const { projectId, sessionId, path, attachmentId } = item;
  if (attachmentId) {
    const data = await call("attachment_media", { projectId, id: attachmentId });
    return item.kind !== "image" && data.startsWith("data:") ? dataBlob(data) : data;
  }
  if (!path || !projectId)
    throw textError((t) =>
      t("The preview address couldn't be found.", "미리보기 주소를 찾지 못했어요."),
    );
  const args = { projectId, path, ...(sessionId ? { sessionId } : {}) };
  const bytes = await call("artifact_preview", args);
  if (typeof bytes === "string") return dataBlob(bytes);
  const ext = path.split(".").pop()?.toLowerCase() || "";
  return new Blob([bytes], { type: mediaMime[ext] || "application/octet-stream" });
}

export function useMediaSource(item: MediaItem | undefined) {
  const [result, setResult] = useState<{
    id: string;
    url?: string;
    blob?: Blob;
    error?: string;
  } | null>(null);
  const wanted = item ? JSON.stringify(item) : "";
  useEffect(() => {
    if (!wanted) return;
    const current = JSON.parse(wanted) as MediaItem;
    let live = true;
    let owned = "";
    void read(current)
      .then((source) => {
        if (!live) return;
        if (typeof source === "string") return setResult({ id: current.id, url: source });
        owned = URL.createObjectURL(source);
        setResult({ id: current.id, url: owned, blob: source });
      })
      .catch((e) => {
        if (live)
          setResult({
            id: current.id,
            error: errorMessage(e, {
              en: "Couldn't load the preview.",
              ko: "미리보기를 불러오지 못했어요.",
            }),
          });
      });
    return () => {
      live = false;
      if (owned) URL.revokeObjectURL(owned);
    };
  }, [wanted]);
  const mine = item && result?.id === item.id ? result : null;
  return {
    src: mine?.url,
    blob: mine?.blob,
    loading: !!item && !mine,
    error: mine?.error || "",
    setError: (error: string) => {
      if (item) setResult({ id: item.id, error });
    },
  };
}
