import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { call } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { deleteQuestion } from "./project-navigator-text";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";

type Review = { ticket: string; warnings: string[] };

export function ArchiveDeletion({
  open,
  setOpen,
  rows,
  deleting,
  onDelete,
  error,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  rows: { id: string; title: string }[];
  deleting: boolean;
  onDelete: (ticket: string) => Promise<void>;
  error: string;
}) {
  const t = useText();
  const [preview, setPreview] = useState<{ selection: string; data: Review }>();
  const [failure, setFailure] = useState("");
  const selection = open ? rows.map((s) => s.id).join(",") : "";
  const review = preview?.selection === selection ? preview?.data : undefined;
  const fallback = t("Couldn't check the work folders.", "작업 폴더를 확인하지 못했어요.");
  useEffect(() => {
    setPreview(undefined);
    setFailure("");
    if (!selection) return;
    let active = true;
    void call("preview_archived_sessions", { sessionIds: selection.split(",") }).then(
      (data) => {
        if (active) setPreview({ selection, data: data as Review });
      },
      (reason) => {
        if (active) setFailure(errorMessage(reason, fallback));
      },
    );
    return () => {
      active = false;
    };
  }, [selection, fallback]);
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!deleting) setOpen(v);
      }}
    >
      <DialogContent>
        <DialogTitle>{t("Delete archived chats", "보관한 대화 삭제")}</DialogTitle>
        <DialogDescription>{deleteQuestion(t, rows.length)}</DialogDescription>
        <ul className="archive-delete-list">
          {rows.map((s) => (
            <li key={s.id}>{s.title}</li>
          ))}
        </ul>
        {review && review.warnings.length > 0 && (
          <div className="max-h-48 overflow-y-auto break-words text-sm text-destructive">
            {review.warnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        )}
        <ErrorLine>{failure || error}</ErrorLine>
        <div className="project-remove-actions">
          <Button variant="outline" disabled={deleting} onClick={() => setOpen(false)}>
            {t("Cancel", "취소")}
          </Button>
          <Button
            disabled={deleting || !review || !rows.length}
            onClick={() => {
              if (review) void onDelete(review.ticket);
            }}
          >
            {deleting
              ? t("Deleting…", "삭제 중…")
              : t("Delete {count}", "{count}개 삭제", { count: rows.length })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
