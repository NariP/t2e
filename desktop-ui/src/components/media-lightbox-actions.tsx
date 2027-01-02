import { type Text, useText } from "@/features/organizations/language";
import { codeView } from "@/lib/code-view";
import type { MediaItem } from "@/lib/creative-media";
import { errorMessage } from "@/lib/error-text.ts";
import { canShareFiles, mediaActions, sharePayload } from "@/lib/media-actions";
import { call, remoteWorkspace } from "@/lib/workspace";
import { Download, FolderOpen, Share } from "lucide-react";
import { Button } from "./ui/button";
const shareable = canShareFiles();
function browserDownload(src: string, name: string) {
  const link = document.createElement("a");
  link.href = src;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}
async function macDownload(item: MediaItem, t: Text) {
  await call("media_download", {
    projectId: item.projectId,
    sessionId: item.sessionId ?? null,
    path: item.path ?? null,
    attachmentId: item.attachmentId ?? null,
    name: item.name,
  });
  return t("Saved to the Downloads folder.", "다운로드 폴더에 저장했어요.");
}
async function share(item: MediaItem, src: string, blob?: Blob) {
  await navigator.share(sharePayload(item.name, src, blob));
  return "";
}
export function MediaLightboxActions({
  item,
  src,
  blob,
  onNote,
}: {
  item: MediaItem;
  src: string | undefined;
  blob?: Blob | undefined;
  onNote: (note: string) => void;
}) {
  const t = useText();
  const actions = mediaActions(item, { remote: remoteWorkspace, canShare: shareable });
  const run = (work: () => Promise<string>, failed: string) => {
    onNote("");
    void work()
      .then(onNote)
      .catch((e) => {
        if ((e as Error)?.name !== "AbortError") onNote(errorMessage(e, failed));
      });
  };
  const where = {
    ...(item.sessionId ? { sessionId: item.sessionId } : {}),
    ...(item.projectId ? { projectId: item.projectId } : {}),
  };
  return (
    <>
      {actions.download === "mac" && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("Download", "다운로드")}
          title={t("Download", "다운로드")}
          onClick={() =>
            run(() => macDownload(item, t), t("Could not save.", "저장하지 못했어요."))
          }
        >
          <Download />
        </Button>
      )}
      {actions.download === "browser" && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("Download", "다운로드")}
          title={t("Download", "다운로드")}
          disabled={!src}
          onClick={() => src && browserDownload(src, item.name)}
        >
          <Download />
        </Button>
      )}
      {actions.share && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("Share", "공유")}
          title={t("Share", "공유")}
          disabled={!src}
          onClick={() =>
            src && run(() => share(item, src, blob), t("Could not share.", "공유하지 못했어요."))
          }
        >
          <Share />
        </Button>
      )}
      {actions.reveal && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("Show in Finder", "Finder에서 보기")}
          title={t("Show in Finder", "Finder에서 보기")}
          onClick={() =>
            run(
              () => codeView(where, "reveal", { path: item.path }).then(() => ""),
              t("Could not open in Finder.", "Finder에서 열지 못했어요."),
            )
          }
        >
          <FolderOpen />
        </Button>
      )}
    </>
  );
}
