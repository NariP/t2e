import { useText } from "@/features/organizations/language";
import type { MediaItem } from "@/lib/creative-media";
import { type ReactNode, useEffect, useState } from "react";
import { MediaLightbox } from "./media-lightbox";
import { Pressable } from "./ui/rows";
import { useWorkbench } from "./workbench";
const mounted = new Map<string, MediaItem>();
function onScreen() {
  const seen = new Set<string>();
  const rows: MediaItem[] = [];
  for (const el of document.querySelectorAll<HTMLElement>("[data-media-id]")) {
    const item = mounted.get(el.dataset.mediaId || "");
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      rows.push(item);
    }
  }
  return rows;
}
export function MediaPreviewButton({
  item,
  children,
  className,
}: { item: MediaItem; children?: ReactNode; className?: string }) {
  const t = useText();
  const { openMedia } = useWorkbench();
  const [shown, setShown] = useState<MediaItem[] | null>(null);
  useEffect(() => {
    mounted.set(item.id, item);
    return () => {
      if (mounted.get(item.id) === item) mounted.delete(item.id);
    };
  }, [item]);
  return (
    <>
      <Pressable
        type="button"
        data-media-id={item.id}
        className={className || "media-preview-button"}
        aria-label={t("View {name} larger", "{name} 크게 보기", { name: item.name })}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const siblings = onScreen();
          if (openMedia) openMedia(item, siblings);
          else setShown(siblings.some((i) => i.id === item.id) ? siblings : [item]);
        }}
      >
        {children || t("Preview", "미리보기")}
      </Pressable>
      {shown && <MediaLightbox items={shown} start={item.id} onClose={() => setShown(null)} />}
    </>
  );
}
