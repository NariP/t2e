import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import {
  type RoutineWhenBusy,
  whenBusyOf,
  whenBusyOptions,
  whenBusyText,
} from "@/lib/routine-text";
import { savedModelSelection } from "./model-settings";
import type { Routine } from "./routine-item";
import { RoutinePrecheckFields } from "./routine-precheck-fields";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input, Textarea } from "./ui/input";
import { Select } from "./ui/select";

const localTime = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

export function RoutineEditor({
  draft,
  setDraft,
  items,
  projects,
  sessions,
  busy,
  error,
  onSave,
  onClose,
}: {
  draft: Routine;
  setDraft: (next: Routine) => void;
  items: Routine[];
  projects: { id: string; name: string; org: string }[];
  sessions: { id: string; projectId: string; title: string; status: string; archived?: boolean }[];
  busy: boolean;
  error: string;
  onSave: () => void;
  onClose: () => void;
}) {
  const t = useText();
  const orgOf = (routine: Routine & { owner?: string }) => {
    if (routine.spaceId === "today" && routine.owner) return routine.owner;
    return projects.find((p) => p.id === routine.spaceId)?.org;
  };
  const earlier = items.filter((r) => r.id !== draft.id && orgOf(r) === orgOf(draft));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="routine-dialog">
        <DialogHeader>
          <DialogTitle>
            {draft.id ? t("Edit routine", "루틴 수정") : t("Add routine", "루틴 추가")}
          </DialogTitle>
          <DialogDescription>
            {t("Choose the project and when it runs.", "프로젝트와 실행 일정을 설정하세요.")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="routine-editor"
          onSubmit={(e) => {
            e.preventDefault();
            onSave();
          }}
        >
          <label>
            {t("Name", "이름")}
            <Input
              required
              aria-label={t("Routine name", "루틴 이름")}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <Select
            label={t("Routine project", "루틴 프로젝트")}
            value={draft.spaceId}
            onValueChange={(projectId) =>
              setDraft({ ...draft, spaceId: projectId, sessionId: null })
            }
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
          />
          <Select
            label={t("Chat to run in", "실행할 대화")}
            value={draft.sessionId || "new"}
            onValueChange={(value) =>
              setDraft({ ...draft, sessionId: value === "new" ? null : value })
            }
            options={[
              { value: "new", label: t("Start a new chat", "새 대화 만들기") },
              ...sessions
                .filter((s) => s.projectId === draft.spaceId && !s.archived)
                .map((s) => ({
                  value: s.id,
                  label: `${s.title}${["running", "waiting", "queued"].includes(s.status) ? ` · ${t("runs after the current work", "작업 후 실행")}` : ""}`,
                })),
              ...(draft.sessionId && !sessions.some((s) => s.id === draft.sessionId && !s.archived)
                ? [
                    {
                      value: draft.sessionId,
                      label: t("Choose the chat again", "대상을 다시 선택하세요"),
                    },
                  ]
                : []),
            ]}
          />
          {draft.sessionId && (
            <p>
              {t(
                "Keeps the chat's history, AI, model and permissions. While it is working, the run waits as a queued message.",
                "기존 대화의 기록·실행기·모델·권한을 그대로 이어받아요. 작업 중에는 대기 메시지로 표시됩니다.",
              )}
            </p>
          )}
          {!draft.sessionId && (
            <Select
              label={t("Routine AI", "루틴 실행기")}
              value={draft.provider}
              onValueChange={(p) => {
                const provider = p as Routine["provider"];
                setDraft({ ...draft, provider, ...savedModelSelection(provider) });
              }}
              options={[
                { value: "claude", label: "Claude Code" },
                { value: "codex", label: "Codex" },
                { value: "gemini", label: "Gemini" },
              ]}
            />
          )}
          <Textarea
            required
            aria-label={t("Routine instructions", "루틴 지침")}
            placeholder={t("What to do each time", "반복해서 맡길 일")}
            value={draft.prompt}
            onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
          />
          <Select
            label={t("When the chat is busy", "대화 중일 때")}
            value={whenBusyOf(draft)}
            onValueChange={(value) => setDraft({ ...draft, whenBusy: value as RoutineWhenBusy })}
            options={whenBusyOptions(t)}
          />
          <small>{whenBusyText(whenBusyOf(draft), "description", t)}</small>
          <Select
            label={t("Start condition", "루틴 시작 조건")}
            value={draft.afterRoutine ? "dependency" : "schedule"}
            onValueChange={(value) =>
              setDraft({
                ...draft,
                afterRoutine: value === "dependency" ? earlier[0]?.id : null,
                afterStatus: draft.afterStatus || "success",
              })
            }
            options={[
              { value: "schedule", label: t("At a set time", "예약 시간") },
              ...(earlier.length
                ? [
                    {
                      value: "dependency",
                      label: t("When another routine ends", "다른 루틴이 끝나면"),
                    },
                  ]
                : []),
            ]}
          />
          {draft.afterRoutine ? (
            <>
              <Select
                label={t("Earlier routine", "선행 루틴")}
                value={draft.afterRoutine}
                onValueChange={(afterRoutine) => setDraft({ ...draft, afterRoutine })}
                options={earlier.map((r) => ({ value: r.id, label: r.name }))}
              />
              <Select
                label={t("Earlier result", "선행 결과")}
                value={draft.afterStatus || "success"}
                onValueChange={(afterStatus) => setDraft({ ...draft, afterStatus })}
                options={[
                  { value: "success", label: t("If it succeeds", "성공하면 실행") },
                  { value: "failure", label: t("If it fails or stops", "실패·중단하면 실행") },
                  { value: "always", label: t("Whenever it ends", "종료되면 항상 실행") },
                ]}
              />
              <p>
                {t(
                  "Counts only runs that end from now on. Earlier results are not used again.",
                  "등록 이후 끝나는 작업부터 실행합니다. 이전 결과는 다시 실행하지 않아요.",
                )}
              </p>
            </>
          ) : (
            <RoutinePrecheckFields draft={draft} setDraft={setDraft} localTime={localTime} />
          )}
          <Checkbox checked={draft.enabled} onChange={(on) => setDraft({ ...draft, enabled: on })}>
            {t("Turn the schedule on", "예약 실행 켜기")}
          </Checkbox>
          <p>
            {t(
              "Each run uses your subscription. Permission requests appear in the project.",
              "실행 시 구독 사용량이 소비됩니다. 권한 요청은 프로젝트에서 확인할 수 있어요.",
            )}
          </p>
          <ErrorLine>{error}</ErrorLine>
          <Button type="submit" disabled={busy}>
            {t("Save", "저장")}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("Cancel", "취소")}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
