import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { formatDate } from "@/lib/format";
import type { Memory } from "@/lib/workspace";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input, Textarea } from "./ui/input";

export type ProjectDiff = { status: string; diff: string; git: boolean };

export function ProjectDiffTab({
  diff,
  onRefresh,
}: { diff: ProjectDiff | null; onRefresh: () => void }) {
  const t = useText();
  return (
    <div className="work-diff">
      <div>
        <p>
          {t(
            "Changes in the current folder · Includes changes made before the task.",
            "현재 폴더의 변경 사항 · 작업 전 변경도 포함됩니다.",
          )}
        </p>
        <Button variant="outline" size="sm" onClick={onRefresh}>
          <RefreshCw size={14} />
          {t("Refresh", "새로고침")}
        </Button>
      </div>
      {diff ? (
        <>
          <pre>{diff.status || t("No changed files", "변경 파일 없음")}</pre>
          <pre>
            {diff.diff ||
              (diff.git
                ? t(
                    "New file contents aren't in the Git diff yet.",
                    "새 파일의 내용은 아직 Git diff에 포함되지 않습니다.",
                  )
                : "")}
          </pre>
        </>
      ) : (
        <p>{t("Loading changes…", "변경 내용을 불러오는 중…")}</p>
      )}
    </div>
  );
}

export function ProjectMemoryTab({
  memories,
  onEdit,
  onDelete,
  onSource,
}: {
  memories: Memory[];
  onEdit: (memory: Partial<Memory>) => void;
  onDelete: (memory: Memory) => void;
  onSource: (sessionId: string) => void;
}) {
  const t = useText();
  return (
    <div className="work-memory">
      <div className="memory-heading">
        <p>
          {t(
            "The pinned memory and the 4 most recent tasks go to the next run. Up to 16,000 characters.",
            "고정 메모리와 최근 작업 4건을 다음 실행에 전달합니다. 최대 16,000자.",
          )}
        </p>
        <Button onClick={() => onEdit({ title: "", content: "" })}>
          <Plus size={14} />
          {t("Add memory", "메모리 추가")}
        </Button>
      </div>
      {memories.length === 0 && (
        <p>
          {t(
            "No saved memory. Results are recorded automatically when a task finishes.",
            "저장된 메모리가 없습니다. 작업이 완료되면 결과가 자동 기록됩니다.",
          )}
        </p>
      )}
      {memories.map((m) => (
        <article key={m.id}>
          <div>
            <span className="memory-kind">
              {m.kind === "note"
                ? t("Pinned memory", "고정 메모리")
                : t("Task record", "작업 기록")}
            </span>
            <time>{formatDate(m.updatedAt)}</time>
          </div>
          <h3>{m.title}</h3>
          <pre>{m.content}</pre>
          <div>
            <Button variant="ghost" size="sm" onClick={() => onEdit(m)}>
              <Pencil size={13} />
              {m.kind === "run" ? t("Edit and pin", "수정 후 고정") : t("Edit", "수정")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onDelete(m)}>
              <Trash2 size={13} />
              {t("Delete", "삭제")}
            </Button>
            {m.sourceSession && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (m.sourceSession) onSource(m.sourceSession);
                }}
              >
                {t("Original chat", "원본 대화")}
              </Button>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}

export function ProjectMemoryDialog({
  memory,
  busy,
  error,
  onChange,
  onSave,
}: {
  memory: Partial<Memory> | null;
  busy: boolean;
  error: string;
  onChange: (memory: Partial<Memory> | null) => void;
  onSave: () => void;
}) {
  const t = useText();
  return (
    <Dialog
      open={!!memory}
      onOpenChange={(v) => {
        if (!v) onChange(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Project memory", "프로젝트 메모리")}</DialogTitle>
          <DialogDescription>
            {t(
              "Write the rules or decisions to pass to the next Claude or Codex task.",
              "다음 Claude·Codex 작업에 전달할 규칙이나 결정사항을 적으세요.",
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="workspace-form"
          onSubmit={(e) => {
            e.preventDefault();
            onSave();
          }}
        >
          <label>
            {t("Title", "제목")}
            <Input
              size="sm"
              value={memory?.title || ""}
              onChange={(e) => onChange({ ...memory, title: e.target.value })}
            />
          </label>
          <label>
            {t("Contents", "내용")}
            <Textarea
              size="sm"
              rows={9}
              maxLength={12000}
              value={memory?.content || ""}
              onChange={(e) => onChange({ ...memory, content: e.target.value })}
            />
          </label>
          <ErrorLine>{error}</ErrorLine>
          <Button
            disabled={busy || !memory?.title?.trim() || !memory?.content?.trim()}
            type="submit"
          >
            {t("Save", "저장")}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
