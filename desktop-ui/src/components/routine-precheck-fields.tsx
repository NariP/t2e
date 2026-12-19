import { Input, Textarea } from "./ui/input";
import { Select } from "./ui/select";

export type RoutineScheduleDraft = {
  nextRun: string;
  repeat: string;
  scheduleKind?: "clock" | "interval" | "cron";
  intervalMinutes?: number;
  cron?: string;
  precheckCommand?: string;
  precheckTimeoutSecs?: number;
};

const REPEAT_LABEL: Record<string, string> = {
  daily: "매일",
  once: "한 번",
  weekly: "매주",
  weekdays: "평일",
};

export function describeRoutineTrigger(
  r: RoutineScheduleDraft,
  formatDateTime: (iso: string) => string,
): string {
  const precheckTag = r.precheckCommand ? " · 0토큰 precheck" : "";
  if (r.scheduleKind === "interval") {
    return `${formatDateTime(r.nextRun)} · ${r.intervalMinutes || 5}분마다${precheckTag}`;
  }
  if (r.scheduleKind === "cron") {
    return `${formatDateTime(r.nextRun)} · cron(${r.cron || "* * * * *"})${precheckTag}`;
  }
  return `${formatDateTime(r.nextRun)} · ${REPEAT_LABEL[r.repeat] || r.repeat}${precheckTag}`;
}

export function RoutinePrecheckFields<T extends RoutineScheduleDraft>({
  draft,
  setDraft,
  localTime,
}: {
  draft: T;
  setDraft: (next: T) => void;
  localTime: (iso: string) => string;
}) {
  const kind = draft.scheduleKind || "clock";
  return (
    <>
      <Select
        label="예약 방식"
        value={kind}
        onValueChange={(value) =>
          setDraft({
            ...draft,
            scheduleKind: value as "clock" | "interval" | "cron",
            intervalMinutes:
              value === "interval" ? draft.intervalMinutes || 15 : draft.intervalMinutes,
          })
        }
        options={[
          { value: "clock", label: "지정 시각 (한 번·매일·평일·매주)" },
          { value: "interval", label: "N분 간격 (최소 5분)" },
          { value: "cron", label: "Cron 표현식 (5필드)" },
        ]}
      />
      {kind === "clock" && (
        <>
          <label>
            첫 실행
            <Input
              type="datetime-local"
              required
              value={localTime(draft.nextRun)}
              onChange={(e) => {
                if (e.target.value)
                  setDraft({ ...draft, nextRun: new Date(e.target.value).toISOString() });
              }}
            />
          </label>
          <Select
            label="반복 주기"
            value={draft.repeat}
            onValueChange={(repeat) => setDraft({ ...draft, repeat })}
            options={[
              { value: "once", label: "한 번" },
              { value: "daily", label: "매일" },
              { value: "weekdays", label: "평일" },
              { value: "weekly", label: "매주" },
            ]}
          />
        </>
      )}
      {kind === "interval" && (
        <label>
          실행 간격 (분, 최소 5분)
          <Input
            type="number"
            min={5}
            max={10080}
            required
            value={String(draft.intervalMinutes || 15)}
            onChange={(e) =>
              setDraft({ ...draft, intervalMinutes: Math.max(5, Number(e.target.value || 5)) })
            }
          />
        </label>
      )}
      {kind === "cron" && (
        <label>
          Cron (분 시 일 월 요일)
          <Input
            required
            placeholder="예: */15 9-18 * * 1-5"
            value={draft.cron || ""}
            onChange={(e) => setDraft({ ...draft, cron: e.target.value })}
          />
        </label>
      )}
      <label>
        0토큰 사전 점검 명령 (선택, exit 0일 때만 AI 실행)
        <Textarea
          rows={2}
          placeholder="예: git status --short | grep -q ."
          value={draft.precheckCommand || ""}
          onChange={(e) => setDraft({ ...draft, precheckCommand: e.target.value })}
        />
      </label>
      {!!draft.precheckCommand?.trim() && (
        <label>
          사전 점검 제한 시간 (초, 1~30)
          <Input
            type="number"
            min={1}
            max={30}
            value={String(draft.precheckTimeoutSecs || 15)}
            onChange={(e) =>
              setDraft({
                ...draft,
                precheckTimeoutSecs: Math.min(30, Math.max(1, Number(e.target.value || 15))),
              })
            }
          />
        </label>
      )}
    </>
  );
}
