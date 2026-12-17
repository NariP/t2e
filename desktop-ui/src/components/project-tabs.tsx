import { ErrorLine } from "@/components/ui/error-line";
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
  return (
    <div className="work-diff">
      <div>
        <p>현재 폴더의 변경 사항 · 작업 전 변경도 포함됩니다.</p>
        <Button variant="outline" size="sm" onClick={onRefresh}>
          <RefreshCw size={14} />
          새로고침
        </Button>
      </div>
      {diff ? (
        <>
          <pre>{diff.status || "변경 파일 없음"}</pre>
          <pre>
            {diff.diff || (diff.git ? "새 파일의 내용은 아직 Git diff에 포함되지 않습니다." : "")}
          </pre>
        </>
      ) : (
        <p>변경 내용을 불러오는 중…</p>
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
  return (
    <div className="work-memory">
      <div className="memory-heading">
        <p>고정 메모리와 최근 작업 4건을 다음 실행에 전달합니다. 최대 16,000자.</p>
        <Button onClick={() => onEdit({ title: "", content: "" })}>
          <Plus size={14} />
          메모리 추가
        </Button>
      </div>
      {memories.length === 0 && (
        <p>저장된 메모리가 없습니다. 작업이 완료되면 결과가 자동 기록됩니다.</p>
      )}
      {memories.map((m) => (
        <article key={m.id}>
          <div>
            <span className="memory-kind">{m.kind === "note" ? "고정 메모리" : "작업 기록"}</span>
            <time>{formatDate(m.updatedAt)}</time>
          </div>
          <h3>{m.title}</h3>
          <pre>{m.content}</pre>
          <div>
            <Button variant="ghost" size="sm" onClick={() => onEdit(m)}>
              <Pencil size={13} />
              {m.kind === "run" ? "수정 후 고정" : "수정"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onDelete(m)}>
              <Trash2 size={13} />
              삭제
            </Button>
            {m.sourceSession && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (m.sourceSession) onSource(m.sourceSession);
                }}
              >
                원본 대화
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
  return (
    <Dialog
      open={!!memory}
      onOpenChange={(v) => {
        if (!v) onChange(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>프로젝트 메모리</DialogTitle>
          <DialogDescription>
            다음 Claude·Codex 작업에 전달할 규칙이나 결정사항을 적으세요.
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
            제목
            <Input
              size="sm"
              value={memory?.title || ""}
              onChange={(e) => onChange({ ...memory, title: e.target.value })}
            />
          </label>
          <label>
            내용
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
            저장
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
