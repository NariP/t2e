import { type Text, useText } from "@/features/organizations/language";
import type { MediaItem } from "@/lib/creative-media";
import type { Ref, RefCallback } from "react";
import { ErrorLine } from "./ui/error-line";
import { type ZoomHandle, ZoomableImage } from "./zoomable-image";

export const mediaLoadFailed = (t: Text): Record<MediaItem["kind"], string> => ({
  image: t("Could not load the image", "그림을 불러오지 못했어요"),
  video: t("Could not load the video", "영상을 불러오지 못했어요"),
  audio: t("Could not load the music", "음악을 불러오지 못했어요"),
});
export const mediaViewLarger = (t: Text): Record<MediaItem["kind"], string> => ({
  image: t("View image larger", "그림 크게 보기"),
  video: t("View video larger", "영상 크게 보기"),
  audio: t("View music larger", "음악 크게 보기"),
});
type MediaProps = {
  item: MediaItem;
  src?: string;
  error: string;
  setError: (message: string) => void;
  zoom: number;
  zoomer: Ref<ZoomHandle>;
  setZoom: (value: number) => void;
  player?: RefCallback<HTMLMediaElement>;
  autoPlay?: boolean;
};
export function MediaContent({
  item,
  src,
  error,
  setError,
  zoom,
  zoomer,
  setZoom,
  player,
  autoPlay,
}: MediaProps) {
  const t = useText();
  if (error)
    return (
      <ErrorLine>
        <strong>{mediaLoadFailed(t)[item.kind]}</strong>
        {error}
        {item.path && <small>{item.path}</small>}
      </ErrorLine>
    );
  if (!src) return null;
  if (item.kind === "image")
    return (
      <ZoomableImage
        ref={zoomer}
        key={item.id}
        src={src}
        alt={item.name}
        zoom={zoom}
        onZoom={setZoom}
        onError={() => setError(t("Check the file or address.", "파일 또는 주소를 확인해 주세요."))}
      />
    );
  const Player = item.kind;
  const failure =
    item.kind === "video" && !autoPlay
      ? t(
          "This file can't be played. Check the file or address.",
          "재생할 수 없는 파일이에요. 파일 또는 주소를 확인해 주세요.",
        )
      : t("This file can't be played.", "재생할 수 없는 파일이에요.");
  return (
    <Player
      key={item.id}
      ref={player}
      src={src}
      autoPlay={autoPlay}
      controls
      playsInline={item.kind === "video"}
      preload="metadata"
      onError={() => setError(failure)}
    />
  );
}
