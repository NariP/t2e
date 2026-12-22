import type { MediaItem } from "@/lib/creative-media";
import { useMediaSource } from "@/lib/use-media-source";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useRef, useState } from "react";
import { MediaContent, kindName } from "./media-content";
import { MediaLightboxActions } from "./media-lightbox-actions";
import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogDescription, DialogDrawer, DialogTitle } from "./ui/dialog";
import { Slider } from "./ui/slider";
import type { ZoomHandle } from "./zoomable-image";
import "./media-lightbox.css";
export function MediaLightbox({
  items,
  start,
  onClose,
}: { items: MediaItem[]; start: string; onClose: () => void }) {
  const [selected, setSelected] = useState(start);
  const [zoom, setZoom] = useState(1);
  const [note, setNote] = useState("");
  const index = Math.max(
    0,
    items.findIndex((i) => i.id === selected),
  );
  const current = items[index];
  const { src, blob, loading, error, setError } = useMediaSource(current);
  const zoomer = useRef<ZoomHandle>(null);
  const go = (delta: number) => {
    const next = items[index + delta];
    if (next) {
      setSelected(next.id);
      setZoom(1);
      setNote("");
    }
  };
  if (!current) return null;
  const canZoom = current.kind === "image" && src && !error;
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
          <MediaLightboxActions
            item={current}
            src={error ? undefined : src}
            blob={blob}
            onNote={setNote}
          />
          <DialogClose asChild>
            <Button variant="ghost" size="icon-sm" aria-label="닫기">
              <X />
            </Button>
          </DialogClose>
        </header>
        <div className="media-lightbox-stage">
          {loading && <output>미리보기 준비 중…</output>}
          <MediaContent
            item={current}
            src={src}
            error={error}
            setError={setError}
            zoom={zoom}
            zoomer={zoomer}
            setZoom={setZoom}
            autoPlay
          />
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
          {note && <output>{note}</output>}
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
