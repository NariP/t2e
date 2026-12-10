import { useEffect, useState } from "react";
import { type MediaItem, mediaMime } from "./creative-media";
import { errorMessage } from "./error-text.ts";
import { call, remoteWorkspace } from "./workspace";
export function useMediaSource(item: MediaItem | undefined) {
  const [result, setResult] = useState<{ id: string; url?: string; error?: string } | null>(null);
  useEffect(() => {
    if (!item) return;
    let live = true;
    let owned = "";
    async function resolve(current: MediaItem) {
      if (current.url) return current.url;
      if (current.attachmentId)
        return call<string>("attachment_media", {
          projectId: current.projectId,
          id: current.attachmentId,
        });
      if (current.path && current.projectId) {
        if (remoteWorkspace) {
          const preview = await call<{ id: string }>("preview_create", {
            projectId: current.projectId,
            path: current.path,
          });
          return (
            await call<{ url: string }>("preview_open", {
              id: preview.id,
              projectId: current.projectId,
            })
          ).url;
        }
        const bytes = await call<ArrayBuffer>("artifact_preview", {
          projectId: current.projectId,
          path: current.path,
        });
        const ext = current.path.split(".").pop()?.toLowerCase() || "";
        owned = URL.createObjectURL(
          new Blob([bytes], { type: mediaMime[ext] || "application/octet-stream" }),
        );
        return owned;
      }
      throw Error("미리보기 주소를 찾지 못했어요.");
    }
    void resolve(item)
      .then((url) => {
        if (live) setResult({ id: item.id, url });
        else if (owned) URL.revokeObjectURL(owned);
      })
      .catch((e) => {
        if (live)
          setResult({ id: item.id, error: errorMessage(e, "미리보기를 불러오지 못했어요.") });
      });
    return () => {
      live = false;
      if (owned) URL.revokeObjectURL(owned);
    };
  }, [item]);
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
