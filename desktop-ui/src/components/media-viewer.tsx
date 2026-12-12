import { type MediaItem, mediaMime } from "@/lib/creative-media";
import { useMediaSource } from "@/lib/use-media-source";
import { ChevronLeft, ChevronRight, ImagePlus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { FileInput } from "./ui/file-button";
import { Pressable } from "./ui/rows";
import { Slider } from "./ui/slider";
import { type ZoomHandle, ZoomableImage } from "./zoomable-image";

export function MediaViewer({ request, active = true }: { request?: MediaItem; active?: boolean }) {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const [zoom, setZoom] = useState(1);
  const urls = useRef(new Set<string>());
  const player = useRef<HTMLMediaElement | null>(null);
  const zoomer = useRef<ZoomHandle>(null);
  const [opened, setOpened] = useState<MediaItem>();
  if (opened !== request) {
    setOpened(request);
    if (request) {
      setItems((old) => [...old.filter((i) => i.id !== request.id), request]);
      setSelected(request.id);
    }
  }
  const index = Math.max(
    0,
    items.findIndex((i) => i.id === selected),
  );
  const current = items[index];
  useEffect(
    () => () => {
      urls.current.forEach(URL.revokeObjectURL);
    },
    [],
  );
  useEffect(() => {
    if (!active) player.current?.pause();
  }, [active]);
  const source = useMediaSource(current);
  const src = source.src;
  const loading = source.loading;
  const error = source.error || notice;
  const setError = source.setError;
  const [shown, setShown] = useState(current);
  if (shown !== current) {
    setShown(current);
    setZoom(1);
    setNotice("");
  }
  const currentId = current?.id;
  useEffect(() => {
    if (!currentId) return;
    return () => {
      player.current?.pause();
    };
  }, [currentId]);
  function add(files: File[]) {
    setNotice("");
    const next: MediaItem[] = [];
    for (const file of files) {
      const mime = mediaMime[file.name.split(".").pop()?.toLowerCase() || ""];
      if (!mime) {
        setNotice("지원하는 이미지·영상·음악 파일을 선택해 주세요.");
        continue;
      }
      if (file.size > 300 * 1024 * 1024) {
        setNotice("파일당 최대 300MB입니다.");
        continue;
      }
      const url = URL.createObjectURL(file);
      urls.current.add(url);
      next.push({
        id: crypto.randomUUID(),
        name: file.name,
        url,
        kind: mime.split("/")[0] as MediaItem["kind"],
      });
    }
    setItems((old) => [...old, ...next]);
    if (next[0]) setSelected(next[0].id);
  }
  function pick(i: number) {
    const item = items[i];
    if (item) setSelected(item.id);
  }
  function remove(i: number) {
    const item = items[i];
    if (!item) return;
    if (item.url && urls.current.has(item.url)) {
      URL.revokeObjectURL(item.url);
      urls.current.delete(item.url);
    }
    setItems((old) => old.filter((v) => v.id !== item.id));
    if (selected === item.id) setSelected(items[i + 1]?.id || items[i - 1]?.id || "");
  }
  function move(i: number, delta: number) {
    const target = i + delta;
    if (target < 0 || target >= items.length) return;
    setItems((old) => {
      const next = [...old];
      const a = next[i];
      const b = next[target];
      if (!a || !b) return old;
      next[i] = b;
      next[target] = a;
      return next;
    });
  }
  const picker = (
    <FileInput
      label="소재 파일 추가"
      multiple
      accept={Object.keys(mediaMime)
        .map((ext) => `.${ext}`)
        .join(",")}
      onFiles={add}
    />
  );
  const isImage = current?.kind === "image" && !!src && !error;
  const renderMedia = () => {
    if (!current || !src || error) return null;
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
            ref={(el) => {
              player.current = el;
            }}
            src={src}
            controls
            preload="metadata"
            onError={() => setError("재생할 수 없는 파일이에요.")}
          />
        );
      default:
        return (
          // biome-ignore lint/a11y/useMediaCaption: 생성하거나 첨부한 미디어라 자막 파일이 없다
          <video
            key={current.id}
            ref={(el) => {
              player.current = el;
            }}
            src={src}
            controls
            playsInline
            preload="metadata"
            onError={() => setError("재생할 수 없는 파일이에요. 파일 또는 주소를 확인해 주세요.")}
          />
        );
    }
  };

  return (
    <div
      className="tool-pane media-viewer"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        add(Array.from(e.dataTransfer.files));
      }}
    >
      <header className="media-head">
        <div>
          <h2>{current?.name || "소재 뷰어"}</h2>
          {current?.source && (
            <small>
              {current.source}
              {current.sessionTitle ? ` · ${current.sessionTitle}` : ""}
            </small>
          )}
        </div>
        {current && (
          <Button asChild variant="outline" size="sm">
            {/* biome-ignore lint/a11y/noLabelWithoutControl: picker 변수에 파일 입력이 있다 */}
            <label>
              <ImagePlus size={16} />
              파일 추가{picker}
            </label>
          </Button>
        )}
      </header>
      <div
        className="media-stage"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 좌우 화살표로 소재를 넘기려면 포커스를 받아야 한다
        tabIndex={0}
        aria-label="소재 미리보기"
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || !current) return;
          if (e.key === "ArrowRight") pick(Math.min(items.length - 1, index + 1));
          if (e.key === "ArrowLeft") pick(Math.max(0, index - 1));
        }}
      >
        {!current && (
          <div className="media-drop">
            {error && (
              <p className="media-stage-note" role="alert">
                {error}
              </p>
            )}
            <span>대화나 생성 결과에서 미리보기를 누르거나</span>
            <Button asChild variant="outline" size="sm">
              {/* biome-ignore lint/a11y/noLabelWithoutControl: picker 변수에 파일 입력이 있다 */}
              <label>
                <ImagePlus size={16} />
                파일 추가{picker}
              </label>
            </Button>
            <span>파일을 여기에 놓으세요</span>
          </div>
        )}
        {current && loading && <output className="media-stage-note">미리보기 준비 중…</output>}
        {current && error && (
          <p className="media-stage-note" role="alert">
            <strong>
              {{ image: "그림", video: "영상", audio: "음악" }[current.kind]}을 불러오지 못했어요
            </strong>
            {error}
            {current.path && <small>{current.path}</small>}
          </p>
        )}
        {renderMedia()}
      </div>
      {current && (
        <div className="media-bar">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="이전 소재"
            disabled={index === 0}
            onClick={() => pick(index - 1)}
          >
            <ChevronLeft size={18} />
          </Button>
          <span>
            {index + 1} / {items.length}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="다음 소재"
            disabled={index === items.length - 1}
            onClick={() => pick(index + 1)}
          >
            <ChevronRight size={18} />
          </Button>
          <span className="media-bar-grow" />
          {isImage && (
            <>
              <span>확대</span>
              <Slider
                className="media-zoom"
                label="이미지 확대"
                min={1}
                max={8}
                step={0.1}
                value={zoom}
                onChange={(value) => zoomer.current?.zoomAt(value)}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={zoom === 1}
                onClick={() => zoomer.current?.zoomAt(1)}
              >
                화면에 맞춤
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`${current.name} 제거`}
            onClick={() => remove(index)}
          >
            <X size={16} />
          </Button>
        </div>
      )}
      {items.length > 1 && (
        <div className="media-strip">
          {items.map((item, i) => (
            <div className={i === index ? "selected" : ""} key={item.id}>
              <Pressable
                onClick={() => setSelected(item.id)}
                aria-label={`${i + 1}번째 ${item.name}`}
              >
                {item.kind === "image" && item.url ? (
                  <img src={item.url} alt="" loading="lazy" />
                ) : (
                  <span>{{ image: "이미지", video: "영상", audio: "음악" }[item.kind]}</span>
                )}
                <small>
                  {i + 1}. {item.name}
                </small>
              </Pressable>
              <div>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="앞으로 이동"
                  disabled={!i}
                  onClick={() => move(i, -1)}
                >
                  <ChevronLeft size={13} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="뒤로 이동"
                  disabled={i === items.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ChevronRight size={13} />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
