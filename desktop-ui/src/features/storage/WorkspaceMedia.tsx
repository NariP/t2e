import { Button } from "@/components/ui/button";
import { FileButton } from "@/components/ui/file-button";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { attempt } from "../attempt";
import { formatBytes } from "./chat";
import "./media.css";

import { type MessageFile, chunkSize, transfer } from "./transfer";
export type { MessageFile } from "./transfer";
export type ProjectOutput = { name: string; kind: string; version: string; bytes: number };
export type Asset = {
  digest: string;
  thread?: string;
  name: string;
  bytes: number;
  source?: { project: string; item: ProjectOutput };
};
type Language = "en" | "ko";

const formats: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  flac: "audio/flac",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
};
function contentType(name: string) {
  return formats[name.toLowerCase().split(".").pop() ?? ""] ?? "application/octet-stream";
}
export function Preview({
  asset,
  thread,
  zoom,
  language,
}: { asset: Asset; thread: string; zoom: number; language: Language }) {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const type = contentType(asset.name);
  useEffect(() => {
    let cancelled = false;
    let url = "";
    setSrc("");
    setError("");
    (async () => {
      const parts: ArrayBuffer[] = [];
      for (let index = 0; index * chunkSize < asset.bytes; index++) {
        const result = asset.source
          ? await invoke<ArrayBuffer | number[]>("output_chunk", { ...asset.source, index })
          : await invoke<ArrayBuffer | number[]>("media_chunk", {
              thread: asset.thread ?? thread,
              digest: asset.digest,
              index,
            });
        if (cancelled) return;
        parts.push(Array.isArray(result) ? Uint8Array.from(result).buffer : result);
      }
      if (cancelled) return;
      url = URL.createObjectURL(new Blob(parts, { type }));
      setSrc(url);
    })().catch((e) => {
      if (!cancelled) setError(String(e));
    });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [asset.bytes, asset.digest, asset.source, asset.thread, thread, type]);
  if (error)
    return (
      <p role="alert" className="text-[13px] text-destructive">
        {error}
      </p>
    );
  if (!src)
    return (
      <output className="text-[13px] text-muted-foreground">
        {language === "ko" ? "여는 중…" : "Opening…"}
      </output>
    );
  if (type.startsWith("image/"))
    return (
      <img
        src={src}
        alt={asset.name}
        style={{ width: `${zoom}%`, height: `${zoom}%`, objectFit: "contain" }}
      />
    );
  if (type.startsWith("video/"))
    return (
      <video
        src={src}
        aria-label={asset.name}
        controls
        style={{ width: `${zoom}%`, height: `${zoom}%`, objectFit: "contain" }}
      >
        <track kind="captions" />
      </video>
    );
  if (type.startsWith("audio/"))
    return (
      <audio src={src} aria-label={asset.name} controls>
        <track kind="captions" />
      </audio>
    );
  return (
    <a href={src} download={asset.name}>
      {language === "ko" ? "파일 저장" : "Save file"} · {asset.name}
    </a>
  );
}
export function Gallery({
  items,
  thread,
  asset,
  onSelect,
  onClose,
  onPin,
  language,
}: {
  items: Asset[];
  thread: string;
  asset: Asset;
  onSelect: (a: Asset) => void;
  onClose: () => void;
  onPin: (a: Asset) => void;
  language: Language;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(100);
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  useEffect(() => {
    modal.current?.showModal();
  }, []);
  const index = items.findIndex(
    (a) =>
      a.digest === asset.digest &&
      a.name === asset.name &&
      a.thread === asset.thread &&
      a.source?.project === asset.source?.project,
  );
  function select(i: number) {
    if (items[i]) {
      setZoom(100);
      onSelect(items[i]);
    }
  }
  return (
    <dialog ref={modal} className="asset-gallery" aria-label={asset.name} onCancel={onClose}>
      <header>
        <strong>{asset.name}</strong>
        <span>
          {index + 1} / {items.length}
        </span>
        <Button variant="ghost" onClick={onClose}>
          {t("Close", "닫기")}
        </Button>
      </header>
      <div className="asset-stage">
        <Preview thread={thread} asset={asset} zoom={zoom} language={language} />
      </div>
      <footer>
        <Button variant="outline" disabled={index === 0} onClick={() => select(index - 1)}>
          {t("Previous", "이전")}
        </Button>
        <Button
          variant="outline"
          disabled={index === items.length - 1}
          onClick={() => select(index + 1)}
        >
          {t("Next", "다음")}
        </Button>
        <Button variant="outline" disabled={zoom <= 100} onClick={() => setZoom((v) => v - 25)}>
          {t("Zoom out", "축소")}
        </Button>
        <Button variant="outline" disabled={zoom >= 800} onClick={() => setZoom((v) => v + 25)}>
          {t("Zoom in", "확대")}
        </Button>
        <span>{zoom}%</span>
        <Button variant="outline" disabled={zoom === 100} onClick={() => setZoom(100)}>
          {t("Fit to window", "화면에 맞춤")}
        </Button>
        <Button onClick={() => onPin(asset)}>{t("Keep in panel", "패널에 두기")}</Button>
      </footer>
    </dialog>
  );
}
export function WorkspaceMedia({
  threadId,
  language = "en",
  onSelection,
  onSaving,
  disabled = false,
}: {
  threadId: string;
  language?: Language;
  onSelection?: (files: MessageFile[]) => void;
  onSaving?: (saving: boolean) => void;
  disabled?: boolean;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const current = useRef(threadId);
  const [items, setItems] = useState<Asset[]>([]);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [pinned, setPinned] = useState<Asset | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(false);
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  useEffect(() => {
    current.current = threadId;
    let live = true;
    setItems([]);
    setAsset(null);
    setPinned(null);
    setBusy(false);
    setError("");
    active.current = false;
    invoke<Asset[]>("media_list", { thread: threadId })
      .then((v) => {
        if (live) setItems(v);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
      current.current = "";
    };
  }, [threadId]);
  const [drafts, setDrafts] = useState<MessageFile[]>([]);
  const publish = useCallback(
    (files: MessageFile[]) => {
      setDrafts(files);
      onSelection?.(files);
    },
    [onSelection],
  );
  useEffect(() => {
    let live = true;
    void invoke<MessageFile[]>("media_selection", { thread: threadId })
      .then((files) => {
        if (live) publish(files ?? []);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [threadId, publish]);
  async function selectFile(item: MessageFile, include: boolean) {
    try {
      const remaining = await invoke<MessageFile[]>("media_selection", {
        thread: threadId,
        item: { name: item.name, digest: item.digest },
        include,
      });
      if (current.current === threadId) publish(remaining);
    } catch (e) {
      setError(String(e));
    }
  }
  const save = useCallback(
    async (files: File[]) => {
      if (!files.length || active.current || disabled) return;
      active.current = true;
      setBusy(true);
      onSaving?.(true);
      setError("");
      await attempt(
        async () => {
          for (const f of files) {
            const selected = await transfer(threadId, f);
            if (current.current === threadId && selected) publish(selected);
          }
          const result = await invoke<Asset[]>("media_list", { thread: threadId });
          if (current.current === threadId) setItems(result);
        },
        async (e) => {
          if (current.current === threadId) setError(String(e));
        },
        async () => {
          if (current.current === threadId) {
            active.current = false;
            setBusy(false);
            onSaving?.(false);
          }
        },
      );
    },
    [threadId, disabled, publish, onSaving],
  );
  useEffect(() => {
    const container = anchor.current?.closest("form") ?? anchor.current?.parentElement;
    if (!container) return;
    function paste(event: Event) {
      const files = Array.from((event as ClipboardEvent).clipboardData?.files ?? []);
      if (files.length) {
        event.preventDefault();
        void save(files);
      }
    }
    function drop(event: Event) {
      const files = Array.from((event as DragEvent).dataTransfer?.files ?? []);
      if (files.length) {
        event.preventDefault();
        void save(files);
      }
    }
    function drag(event: Event) {
      if ((event as DragEvent).dataTransfer?.types.includes("Files")) event.preventDefault();
    }
    container.addEventListener("paste", paste);
    container.addEventListener("drop", drop);
    container.addEventListener("dragover", drag);
    return () => {
      container.removeEventListener("paste", paste);
      container.removeEventListener("drop", drop);
      container.removeEventListener("dragover", drag);
    };
  }, [save]);
  return (
    <div ref={anchor} className="workspace-media">
      <FileButton
        multiple
        disabled={busy || disabled}
        label={t("Attach files", "파일 첨부")}
        onFiles={(files) => void save(files)}
      />
      {busy && (
        <output className="text-[13px] text-muted-foreground">
          {t("Saving attachments…", "첨부 저장 중…")}
        </output>
      )}
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
      {drafts.length > 0 && (
        <section aria-label={t("Files for next message", "다음 메시지의 첨부")}>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t("Files for next message", "다음 메시지의 첨부")}
          </p>
          {drafts.map((item) => (
            <Button
              key={JSON.stringify([item.digest, item.name])}
              disabled={busy || disabled}
              variant="ghost"
              onClick={() => void selectFile(item, false)}
            >
              {t("Remove from next message", "다음 메시지에서 제외")} · {item.name}
            </Button>
          ))}
        </section>
      )}
      {items.length > 0 && (
        <ul aria-label={t("Attachments", "첨부 목록")} className="flex flex-wrap gap-2">
          {items.map((a) => (
            <li key={JSON.stringify([a.digest, a.name])}>
              <Button variant="ghost" onClick={() => setAsset(a)}>
                {a.name} · {formatBytes(a.bytes)}
              </Button>
              {!drafts.some((f) => f.name === a.name && f.digest === a.digest) && (
                <Button
                  variant="ghost"
                  disabled={busy || disabled}
                  onClick={() => void selectFile(a, true)}
                >
                  {t("Attach to next message", "다음 메시지에 첨부")} · {a.name}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {asset && (
        <Gallery
          items={items}
          thread={threadId}
          asset={asset}
          onSelect={setAsset}
          onClose={() => setAsset(null)}
          onPin={(v) => {
            setPinned(v);
            setAsset(null);
          }}
          language={language}
        />
      )}
      {pinned && (
        <aside aria-label={t("Pinned material", "패널에 둔 소재")}>
          <header>
            <strong>{pinned.name}</strong>
            <Button variant="ghost" onClick={() => setPinned(null)}>
              {t("Unpin", "패널에서 닫기")}
            </Button>
          </header>
          <Preview thread={threadId} asset={pinned} zoom={100} language={language} />
        </aside>
      )}
    </div>
  );
}
