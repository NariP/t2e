import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { call } from "@/lib/workspace";
import { File, Paperclip, X } from "lucide-react";
import { type ClipboardEvent, type DragEvent, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { MediaPreviewButton } from "./media-preview";
import { Button } from "./ui/button";
import { FileInput } from "./ui/file-button";

export type DraftAttachment = { id: string; name: string; size: number; dataUrl: string };
export type SavedAttachment = { id: string; name: string; size: number; mime: string };
const useDrafts = create<Record<string, DraftAttachment[]>>(() => ({}));
const empty: DraftAttachment[] = [];
const draftOf = (key: string) => useDrafts.getState()[key];
let draftDb: Promise<IDBDatabase> | undefined;
function database() {
  draftDb ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("t2e-attachment-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drafts");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      draftDb = undefined;
      reject(request.error);
    };
  });
  return draftDb;
}
export function setAttachmentDraft(key: string, files: DraftAttachment[]) {
  useDrafts.setState({ [key]: files });
  ignoreOptional(
    database().then((db) => {
      const store = db.transaction("drafts", "readwrite").objectStore("drafts");
      if (files.length) store.put(files, key);
      else store.delete(key);
    }),
  );
}

export function moveAttachmentDraft(from: string, to: string) {
  if (from === to) return;
  const files = draftOf(from) || empty;
  if (files.length) {
    setAttachmentDraft(to, files);
    setAttachmentDraft(from, []);
  }
}
export function useComposerAttachments(key: string) {
  const files = useDrafts((drafts) => drafts[key]) || empty;
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const reading = useRef(false);
  const [shownKey, setShownKey] = useState(key);
  if (shownKey !== key) {
    setShownKey(key);
    setError("");
    setDragging(false);
  }
  useEffect(() => {
    if (draftOf(key) !== undefined) return;
    ignoreOptional(
      database().then((db) => {
        const request = db.transaction("drafts").objectStore("drafts").get(key);
        request.onsuccess = () => {
          if (draftOf(key) === undefined && Array.isArray(request.result))
            useDrafts.setState({ [key]: request.result });
        };
      }),
    );
  }, [key]);
  async function add(incoming: File[]) {
    if (!incoming.length || reading.current) return;
    reading.current = true;
    setLoading(true);
    setError("");
    await attempt(
      async () => {
        const current = draftOf(key) || empty;
        if (current.length + incoming.length > 10)
          throw Error("한 번에 파일 10개까지 첨부할 수 있어요.");
        if ([...current, ...incoming].reduce((sum, f) => sum + f.size, 0) > 30 * 1024 * 1024)
          throw Error("첨부 전체 크기는 30MB 이하여야 해요.");
        const added = await Promise.all(
          incoming.map(async (file) => {
            const image = file.type.startsWith("image/");
            if (
              image &&
              !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type)
            )
              throw Error("이미지는 PNG, JPG, GIF, WebP로 첨부해 주세요.");
            if (!file.size || file.size > (image ? 5 : 20) * 1024 * 1024)
              throw Error(
                `${file.name}: ${image ? "이미지는 5" : "파일은 20"}MB 이하로 첨부해 주세요.`,
              );
            const dataUrl = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(Error("파일을 읽지 못했어요. 다시 첨부해 주세요."));
              reader.readAsDataURL(file);
            });
            return {
              id: crypto.randomUUID(),
              name: file.name || "clipboard.png",
              size: file.size,
              dataUrl,
            };
          }),
        );
        setAttachmentDraft(key, [...(draftOf(key) || empty), ...added]);
      },
      (e) => {
        setError(errorMessage(e, "첨부 파일을 추가하지 못했어요."));
      },
      () => {
        reading.current = false;
        setLoading(false);
      },
    );
  }
  const onPaste = (e: ClipboardEvent) => {
    const list = Array.from(e.clipboardData.files);
    if (list.length) {
      e.preventDefault();
      void add(list);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void add(Array.from(e.dataTransfer.files));
  };
  const events = {
    onPaste,
    onDrop,
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
    },
  };
  return {
    files,
    error,
    loading,
    dragging,
    events,
    clear: () => setAttachmentDraft(key, []),
    pick: () => input.current?.click(),
    picker: (
      <FileInput ref={input} multiple label="첨부 파일 선택" onFiles={(files) => void add(files)} />
    ),
    preview: (
      <>
        {files.length > 0 && (
          <div className="composer-attachments" aria-label="첨부 파일">
            {files.map((f) => (
              <AttachmentChip
                key={f.id}
                name={f.name}
                image={f.dataUrl.startsWith("data:image/") ? f.dataUrl : undefined}
                remove={() =>
                  setAttachmentDraft(
                    key,
                    (draftOf(key) || empty).filter((item) => item.id !== f.id),
                  )
                }
              />
            ))}
          </div>
        )}
        {loading && <output data-inline="small">첨부 파일 읽는 중…</output>}
        {error && (
          <span className="attachment-error" role="alert" data-inline="small">
            {error}
          </span>
        )}
      </>
    ),
  };
}
export function AttachmentChip({
  name,
  image,
  remove,
}: { name: string; image?: string; remove?: () => void }) {
  return (
    <div className={`attachment-chip ${image ? "image-attachment" : ""}`}>
      {image ? (
        <MediaPreviewButton item={{ id: image, name, url: image, kind: "image" }}>
          <img src={image} alt={name} />
        </MediaPreviewButton>
      ) : (
        <File size={22} />
      )}
      <span>{name}</span>
      {remove && (
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          className="attachment-remove"
          aria-label={`${name} 첨부 제거`}
          onClick={remove}
        >
          <X size={12} />
        </Button>
      )}
    </div>
  );
}
export function MessageAttachments({
  files,
  projectId,
}: { files?: SavedAttachment[]; projectId: string }) {
  return files?.length ? (
    <div className="composer-attachments sent-attachments">
      {files.map((f) => (
        <SavedFile key={f.id} file={f} projectId={projectId} />
      ))}
    </div>
  ) : null;
}
function SavedFile({ file, projectId }: { file: SavedAttachment; projectId: string }) {
  const [image, setImage] = useState<string>();
  useEffect(() => {
    let live = true;
    if (file.mime.startsWith("image/"))
      ignoreOptional(
        call<string>("attachment_image", { projectId, id: file.id }).then((data) => {
          if (live) setImage(data);
        }),
      );
    return () => {
      live = false;
    };
  }, [file.id, file.mime, projectId]);
  if (file.mime.startsWith("video/") || file.mime.startsWith("audio/"))
    return (
      <MediaPreviewButton
        item={{
          id: file.id,
          projectId,
          attachmentId: file.id,
          name: file.name,
          kind: file.mime.startsWith("video/") ? "video" : "audio",
        }}
      >
        {file.name}
      </MediaPreviewButton>
    );
  return <AttachmentChip name={file.name} image={image} />;
}
export { Paperclip };
