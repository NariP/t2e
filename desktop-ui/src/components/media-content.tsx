import type { MediaItem } from "@/lib/creative-media";
import type { Ref, RefCallback } from "react";
import { ErrorLine } from "./ui/error-line";
import { type ZoomHandle, ZoomableImage } from "./zoomable-image";

export const kindName = { image: "그림", video: "영상", audio: "음악" } as const;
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
  if (error)
    return (
      <ErrorLine>
        <strong>{kindName[item.kind]}을 불러오지 못했어요</strong>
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
        onError={() => setError("파일 또는 주소를 확인해 주세요.")}
      />
    );
  const Player = item.kind;
  const failure =
    item.kind === "video" && !autoPlay
      ? "재생할 수 없는 파일이에요. 파일 또는 주소를 확인해 주세요."
      : "재생할 수 없는 파일이에요.";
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
