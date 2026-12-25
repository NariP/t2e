import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import type { Provider } from "@/lib/providers";
import {
  type RoutineSchedule,
  type RoutineWhenBusy,
  afterText,
  routineRun,
  scheduleText,
  whenBusyOf,
  whenBusyText,
} from "@/lib/routine-text";
import { useAction } from "@/lib/use-action";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { Button } from "./ui/button";
import { StatusBadge } from "./ui/status-badge";
import { Switch } from "./ui/switch";

export type Routine = RoutineSchedule & {
  sessionId?: string | null;
  lastMessageId?: string | null;
  id: string;
  spaceId: string;
  name: string;
  provider: Provider;
  prompt: string;
  model: string | null;
  effort: string | null;
  enabled: boolean;
  lastStatus: string | null;
  lastSession: string | null;
  afterRoutine?: string | null;
  afterStatus?: string | null;
  whenBusy?: RoutineWhenBusy;
};
type RoutineSession = { id: string; title: string; status: string };

const nextRunText = (iso: string) =>
  formatDateTime(iso, {
    month: "short",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

function RoutineSwitch({
  routine,
  disabled,
  onChanged,
  onFailed,
}: {
  routine: Routine;
  disabled: boolean;
  onChanged: (next: Pick<Routine, "enabled" | "nextRun">) => void;
  onFailed: (reason: string) => void;
}) {
  const t = useText();
  const [wanted, setWanted] = useState<boolean | null>(null);
  const { busy, run } = useAction("");
  async function toggle(enabled: boolean) {
    setWanted(enabled);
    onFailed("");
    await run(
      async () => {
        const { id, spaceId, enabled: expected } = routine;
        onChanged(await call("chat_routine_toggle", { id, spaceId, enabled, expected }));
      },
      (e) => {
        onFailed(errorMessage(e, t("Could not change this routine.", "루틴을 바꾸지 못했어요.")));
        return "";
      },
    );
    setWanted(null);
  }
  return (
    <Switch
      checked={wanted ?? routine.enabled}
      disabled={disabled || busy}
      label={t("Schedule for {name}", "{name} 예약", { name: routine.name })}
      onChange={(next) => void toggle(next)}
    />
  );
}

function LastRun({ state }: { state?: string | null }) {
  const t = useText();
  if (!state) return <p className="text-muted-foreground">{t("No runs yet", "실행 기록 없음")}</p>;
  const run = routineRun(state, t);
  return (
    <p>
      <span className="mr-2 text-muted-foreground">{t("Last run", "최근 실행")}</span>
      <StatusBadge tone={run.tone}>{run.label}</StatusBadge>
    </p>
  );
}

export function RoutineItem({
  routine,
  projectName,
  parentName,
  sessions,
  canEdit,
  confirmRemoval,
  onChanged,
  onStale,
  onEdit,
  onOpen,
  onRemove,
}: {
  routine: Routine;
  projectName?: string;
  parentName?: string;
  sessions: RoutineSession[];
  canEdit: boolean;
  confirmRemoval: boolean;
  onChanged: (next: Pick<Routine, "enabled" | "nextRun">) => void;
  onStale: () => void;
  onEdit: () => void;
  onOpen: (sessionId: string) => void;
  onRemove: () => void;
}) {
  const t = useText();
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState(false);
  const { lastSession } = routine;
  const target = sessions.find((s) => s.id === routine.sessionId);
  const ran = sessions.find((s) => s.id === lastSession);
  const lastRun = routine.lastMessageId ? routine.lastStatus : ran?.status || routine.lastStatus;
  function remove() {
    if (confirmRemoval && !removing) return setRemoving(true);
    setRemoving(false);
    onRemove();
  }
  return (
    <article>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="[overflow-wrap:anywhere]">{routine.name}</h3>
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
            <span>{projectName}</span>
            <StatusBadge>{whenBusyText(whenBusyOf(routine), "badge", t)}</StatusBadge>
          </div>
        </div>
        <RoutineSwitch
          routine={routine}
          disabled={!canEdit}
          onChanged={onChanged}
          onFailed={(reason) => {
            setError(reason);
            if (reason) onStale();
          }}
        />
      </div>
      <ErrorLine>{error}</ErrorLine>
      <p>{routine.prompt}</p>
      <p>
        {routine.afterRoutine
          ? afterText(parentName, routine.afterStatus, t)
          : scheduleText(routine, nextRunText, t)}
      </p>
      <p>
        {routine.sessionId
          ? `${t("Continues", "기존 대화")} · ${target?.title || t("check the target chat", "대상 대화 확인 필요")}`
          : t("Runs in a new chat", "새 대화에서 실행")}
      </p>
      <LastRun state={lastRun} />
      {canEdit && (
        <Button variant="outline" onClick={onEdit}>
          {t("Edit", "수정")}
        </Button>
      )}
      {lastSession && (
        <Button variant="ghost" onClick={() => onOpen(lastSession)}>
          {t("Result", "결과")}
        </Button>
      )}
      {canEdit && (
        <Button variant="ghost" onClick={remove}>
          {removing ? t("Tap again to delete", "한 번 더 눌러 삭제") : t("Delete", "삭제")}
        </Button>
      )}
    </article>
  );
}
