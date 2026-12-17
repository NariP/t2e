import { ErrorLine } from "@/components/ui/error-line";
import type { MediaItem } from "@/lib/creative-media";
import { useMediaSource } from "@/lib/use-media-source";
import { ChevronLeft, ChevronRight, PanelRight, X } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogDescription, DialogDrawer, DialogTitle } from "./ui/dialog";
import { Slider } from "./ui/slider";
import { type ZoomHandle, ZoomableImage } from "./zoomable-image";
import "./media-lightbox.css";
const kindName = { image: "그림", video: "영상", audio: "음악" } as const;
export function MediaLightbox({
  items,
  start,
  onClose,
  onPin,
}: { items: MediaItem[]; start: string; onClose: () => void; onPin: (item: MediaItem) => void }) {
  const [selected, setSelected] = useState(start);
  const [zoom, setZoom] = useState(1);
  const index = Math.max(
    0,
    items.findIndex((i) => i.id === selected),
  );
  const current = items[index];
  const { src, loading, error, setError } = useMediaSource(current);
  const zoomer = useRef<ZoomHandle>(null);
  const go = (delta: number) => {
    const next = items[index + delta];
    if (next) {
      setSelected(next.id);
      setZoom(1);
    }
  };
  if (!current) return null;
  const canZoom = current.kind === "image" && src && !error;
  const renderMedia = () => {
    if (!src || error) return null;
    switch (current.kind) {
      case "image":
        return (
          <ZoomableImage
            ref={zoomer}
            key={current.id}
            src={src}
            alt={current.name}
            zoom={zoom}
            onZoom={setZoom}
            onError={() => setError("파일 또는 주소를 확인해 주세요.")}
          />
        );
      case "audio":
        return (
          // biome-ignore lint/a11y/useMediaCaption: 생성하거나 첨부한 미디어라 자막 파일이 없다
          <audio
            key={current.id}
            src={src}
            controls
            autoPlay
            preload="metadata"
            onError={() => setError("재생할 수 없는 파일이에요.")}
          />
        );
      default:
        return (
          // biome-ignore lint/a11y/useMediaCaption: 생성하거나 첨부한 미디어라 자막 파일이 없다
          <video
            key={current.id}
            src={src}
            controls
            autoPlay
            playsInline
            preload="metadata"
            onError={() => setError("재생할 수 없는 파일이에요.")}
          />
        );
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogDrawer
        className="media-lightbox"
        onKeyDown={(e) => {
          if ((e.target as HTMLElement).closest("[role=slider],video,audio")) return;
          if (e.key === "ArrowRight") go(1);
          if (e.key === "ArrowLeft") go(-1);
        }}
      >
        <header>
          <div>
            <DialogTitle>{current.name}</DialogTitle>
            <DialogDescription>
              {[current.source, current.sessionTitle].filter(Boolean).join(" · ") ||
                `${kindName[current.kind]} 크게 보기`}
            </DialogDescription>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onPin(current);
              onClose();
            }}
          >
            <PanelRight size={16} />
            패널에 두기
          </Button>
          <DialogClose asChild>
            <Button variant="ghost" size="icon-sm" aria-label="닫기">
              <X />
            </Button>
          </DialogClose>
        </header>
        <div className="media-lightbox-stage">
          {loading && <output>미리보기 준비 중…</output>}
          {error && (
            <ErrorLine>
              <strong>{kindName[current.kind]}을 불러오지 못했어요</strong>
              {error}
              {current.path && <small>{current.path}</small>}
            </ErrorLine>
          )}
          {renderMedia()}
          {items.length > 1 && (
            <>
              <Button
                className="media-lightbox-nav"
                data-side="left"
                variant="ghost"
                size="icon-lg"
                aria-label="이전 소재"
                disabled={index === 0}
                onClick={() => go(-1)}
              >
                <ChevronLeft />
              </Button>
              <Button
                className="media-lightbox-nav"
                data-side="right"
                variant="ghost"
                size="icon-lg"
                aria-label="다음 소재"
                disabled={index === items.length - 1}
                onClick={() => go(1)}
              >
                <ChevronRight />
              </Button>
            </>
          )}
        </div>
        <footer>
          {items.length > 1 && (
            <span>
              {index + 1} / {items.length}
            </span>
          )}
          {canZoom && (
            <>
              <span>확대</span>
              <Slider
                className="media-lightbox-zoom"
                label="이미지 확대"
                min={1}
                max={8}
                step={0.1}
                value={zoom}
                onChange={(value) => zoomer.current?.zoomAt(value)}
              />
              <Button
                variant="ghost"
                size="sm"
                disabled={zoom === 1}
                onClick={() => zoomer.current?.zoomAt(1)}
              >
                화면에 맞춤
              </Button>
            </>
          )}
        </footer>
      </DialogDrawer>
    </Dialog>
  );
}
