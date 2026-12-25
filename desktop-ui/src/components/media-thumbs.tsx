import { useText } from "@/features/organizations/language";
import { type MediaItem, linkedMedia } from "@/lib/creative-media";
import { useMediaSource } from "@/lib/use-media-source";
import { remoteWorkspace } from "@/lib/workspace";
import { ImageOff, Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { MediaPreviewButton } from "./media-preview";
import "./media-thumbs.css";

function useNear() {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "200px" },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near]);
  return { ref, near };
}

function Picture({
  item,
  src,
  onError,
}: { item: MediaItem; src: string | undefined; onError: () => void }) {
  if (item.kind === "image")
    return src ? <img src={src} alt={item.name} decoding="async" onError={onError} /> : null;
  return (
    <>
      {src && <video src={`${src}#t=0.1`} muted playsInline preload="metadata" onError={onError} />}
      <span className="media-thumb-play" aria-hidden="true">
        <Play size={16} fill="currentColor" />
      </span>
    </>
  );
}

export function MediaThumb({ item }: { item: MediaItem }) {
  const t = useText();
  const { ref, near } = useNear();
  const waitsForTap = remoteWorkspace && item.kind === "video";
  const { src, error, setError } = useMediaSource(near && !waitsForTap ? item : undefined);
  if (error && item.mentioned) return null;
  if (error)
    return (
      <span className="media-thumb media-thumb-missing">
        <ImageOff size={16} aria-hidden="true" />
        <span>{item.name}</span>
        <small>{error}</small>
      </span>
    );
  return (
    <MediaPreviewButton item={item} className="media-thumb">
      <span ref={ref} className="media-thumb-frame">
        <Picture
          item={item}
          src={src}
          onError={() => setError(t("Could not load the file.", "파일을 불러오지 못했어요."))}
        />
      </span>
    </MediaPreviewButton>
  );
}

export function MediaGallery({
  text,
  projectId,
  sessionId,
}: { text: string; projectId: string; sessionId: string }) {
  const t = useText();
  const items = useMemo(
    () => linkedMedia(text, projectId, sessionId),
    [text, projectId, sessionId],
  );
  if (!items.length) return null;
  return (
    <ul className="media-gallery" aria-label={t("Preview", "미리보기")}>
      {items.map((item) => (
        <li key={item.id}>
          <MediaThumb item={item} />
          <span title={item.name}>{item.name}</span>
        </li>
      ))}
    </ul>
  );
}
