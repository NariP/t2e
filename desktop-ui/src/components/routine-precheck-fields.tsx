import { useText } from "@/features/organizations/language";
import { type RoutineSchedule, repeatOptions } from "@/lib/routine-text";
import { Input, Textarea } from "./ui/input";
import { Select } from "./ui/select";

export function RoutinePrecheckFields<T extends RoutineSchedule>({
  draft,
  setDraft,
  localTime,
}: {
  draft: T;
  setDraft: (next: T) => void;
  localTime: (iso: string) => string;
}) {
  const t = useText();
  const kind = draft.scheduleKind || "clock";
  return (
    <>
      <Select
        label={t("Schedule type", "예약 방식")}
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
          {
            value: "clock",
            label: t(
              "Set time (once, daily, weekdays, weekly)",
              "지정 시각 (한 번·매일·평일·매주)",
            ),
          },
          { value: "interval", label: t("Every few minutes (5 or more)", "몇 분마다 (최소 5분)") },
          { value: "cron", label: t("Cron expression (5 fields)", "Cron 표현식 (5칸)") },
        ]}
      />
      {kind === "clock" && (
        <>
          <label>
            {t("First run", "첫 실행")}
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
            label={t("Repeat", "반복 주기")}
            value={draft.repeat}
            onValueChange={(repeat) => setDraft({ ...draft, repeat })}
            options={repeatOptions(t)}
          />
        </>
      )}
      {kind === "interval" && (
        <label>
          {t("Minutes between runs (5 or more)", "실행 간격 (분, 최소 5분)")}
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
          {t("Cron (minute hour day month weekday)", "Cron (분 시 일 월 요일)")}
          <Input
            required
            placeholder="*/15 9-18 * * 1-5"
            value={draft.cron || ""}
            onChange={(e) => setDraft({ ...draft, cron: e.target.value })}
          />
        </label>
      )}
      <label>
        {t(
          "Pre-check command (optional, the AI runs only if it succeeds)",
          "사전 점검 명령 (선택, 명령이 성공할 때만 AI를 실행해요)",
        )}
        <Textarea
          rows={2}
          placeholder={"git status --short | grep -q ." as const}
          value={draft.precheckCommand || ""}
          onChange={(e) => setDraft({ ...draft, precheckCommand: e.target.value })}
        />
      </label>
      {!!draft.precheckCommand?.trim() && (
        <label>
          {t("Pre-check time limit (seconds, 1-30)", "사전 점검 제한 시간 (초, 1~30)")}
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
