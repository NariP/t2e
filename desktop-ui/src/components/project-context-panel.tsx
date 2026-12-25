import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { useWorkspacePart } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { useProjectMemories } from "@/lib/project-memories";
import { useAction } from "@/lib/use-action";
import { useWorkspaceProjects } from "@/lib/use-workspace";
import { type Memory, call, remoteWorkspace } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { ProjectArtifacts } from "./project-artifacts";
import { Button } from "./ui/button";
import { Input, Textarea } from "./ui/input";
type Diff = { git: boolean; status: string; diff: string };
export function ProjectContextPanel({
  scope,
  kind,
  canEdit = true,
}: { scope: string; canEdit?: boolean; kind: "changes" | "memory" | "artifacts" }) {
  const t = useText();
  const [org = "", , projectId] = scope.split(":");
  const { allProjects: projects } = useWorkspaceProjects(org);
  const memoryRevision = useWorkspacePart((data) => data.memoryRevision);
  const project = projects.find((p) => p.id === projectId);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [memoryVersion, setMemoryVersion] = useState(0);
  const memories = useProjectMemories(
    projectId,
    (memoryRevision ?? 0) + memoryVersion,
    kind === "memory",
  );
  const [draft, setDraft] = useState<Partial<Memory> | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const { busy, error, run: execute, setError } = useAction("");
  const seqRef = useRef(0);
  const loadKey = `${kind}\n${projectId}`;
  const [shownKey, setShownKey] = useState(loadKey);
  if (shownKey !== loadKey) {
    setShownKey(loadKey);
    if (kind === "changes" && projectId) setDiff(null);
  }
  const loadDiff = useCallback(
    async (reset = false) => {
      if (kind !== "changes" || !projectId) return;
      const seq = ++seqRef.current;
      if (reset) setDiff(null);
      await call("project_diff", { projectId })
        .then((v) => {
          if (seq === seqRef.current) setDiff(v);
        })
        .catch((e) => {
          if (seq === seqRef.current)
            setError(
              errorMessage(
                e,
                t("Couldn't load the project memory.", "프로젝트 기억을 불러오지 못했어요."),
              ),
            );
        });
    },
    [setError, kind, projectId, t],
  );
  useEffect(() => {
    void loadDiff();
    return () => {
      seqRef.current++;
    };
  }, [loadDiff]);
  async function edit(remove = false) {
    if (!canEdit) return;
    await execute(
      async () => {
        if (remove) await call("delete_project_memory", { projectId, memoryId: deleting });
        else
          await call("save_project_memory", {
            projectId,
            memoryId: draft?.id || null,
            kind: draft?.kind,
            title: draft?.title,
            content: draft?.content,
          });
        setDraft(null);
        setDeleting(null);
        setMemoryVersion((v) => v + 1);
      },
      (e) =>
        errorMessage(
          e,
          t("Couldn't save the project memory.", "프로젝트 기억을 저장하지 못했어요."),
        ),
    );
  }
  if (!project)
    return (
      <div className="tool-pane">
        <p>{t("Choose a project first.", "프로젝트를 먼저 선택해 주세요.")}</p>
      </div>
    );
  if (kind === "artifacts") return <ProjectArtifacts projectId={project.id} />;
  return (
    <div className="tool-pane">
      <h2>
        {kind === "changes"
          ? t("Changed files", "변경 파일")
          : t("Project memory", "프로젝트 메모리")}
      </h2>
      <p>{project.name}</p>
      <ErrorLine>{error}</ErrorLine>
      {kind === "changes" ? (
        <>
          <p>
            {t(
              "Changes in the current folder, including changes made before the task.",
              "현재 폴더의 변경 사항입니다. 작업 전 변경도 포함돼요.",
            )}
          </p>
          <Button variant="outline" onClick={() => void loadDiff(true)}>
            {t("Refresh", "새로고침")}
          </Button>
          {diff ? (
            <>
              <pre className="context-code">
                {diff.status || t("No changed files", "변경 파일 없음")}
              </pre>
              <pre className="context-code">
                {diff.diff ||
                  (diff.git
                    ? t(
                        "New file contents aren't included in the Git diff.",
                        "새 파일 내용은 Git diff에 포함되지 않습니다.",
                      )
                    : t("Not a Git repository.", "Git 저장소가 아닙니다."))}
              </pre>
            </>
          ) : (
            <p>{t("Loading…", "불러오는 중…")}</p>
          )}
        </>
      ) : (
        <>
          {!remoteWorkspace && (
            <p>
              {t(
                "Claude and Codex get the same pinned memory and the 4 most recent tasks. Up to 16,000 characters.",
                "Claude와 Codex에 같은 고정 메모리와 최근 작업 4건을 전달해요. 최대 16,000자.",
              )}
            </p>
          )}
          {remoteWorkspace && memories.length === 0 && (
            <p>{t("No saved project memory.", "저장된 프로젝트 메모리가 없어요.")}</p>
          )}
          {canEdit && (
            <Button variant="outline" onClick={() => setDraft({ title: "", content: "" })}>
              {t("Add memory", "메모리 추가")}
            </Button>
          )}
          {canEdit && draft && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void edit();
              }}
            >
              <Input
                aria-label={t("Memory title", "메모리 제목")}
                required
                value={draft.title || ""}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
              <Textarea
                aria-label={t("Memory content", "메모리 내용")}
                required
                value={draft.content || ""}
                onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              />
              <Button disabled={busy}>{t("Save", "저장")}</Button>
              <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
                {t("Cancel", "취소")}
              </Button>
            </form>
          )}
          {memories.map((m) => (
            <article className="tool-card" key={m.id}>
              <small>
                {m.kind === "note"
                  ? t("Pinned memory", "고정 메모리")
                  : t("Task record", "작업 기록")}
              </small>
              <h3>{m.title}</h3>
              {remoteWorkspace ? (
                <ReactMarkdown>{m.content}</ReactMarkdown>
              ) : (
                <pre>{m.content}</pre>
              )}
              {canEdit && (
                <>
                  <Button variant="ghost" onClick={() => setDraft(m)}>
                    {m.kind === "run" ? t("Edit and pin", "수정 후 고정") : t("Edit", "수정")}
                  </Button>
                  <Button variant="ghost" onClick={() => setDeleting(m.id)}>
                    {t("Delete", "삭제")}
                  </Button>
                </>
              )}
              {canEdit && deleting === m.id && (
                <div role="alert">
                  {t("Delete this memory?", "이 메모리를 삭제할까요?")}
                  <Button disabled={busy} onClick={() => void edit(true)}>
                    {t("Confirm delete", "삭제 확인")}
                  </Button>
                  <Button variant="ghost" onClick={() => setDeleting(null)}>
                    {t("Cancel", "취소")}
                  </Button>
                </div>
              )}
            </article>
          ))}
        </>
      )}
    </div>
  );
}
