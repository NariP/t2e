import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import type { listRoutines } from "@/lib/host-routines";
import { afterText, routineRun, scheduleText, whenBusyOf, whenBusyText } from "@/lib/routine-text";
import { call } from "@/lib/workspace";
import { Clock3, Pause, Play, RefreshCw } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "../ui/button";
import { StatusBadge } from "../ui/status-badge";

type RoutineCard = Awaited<ReturnType<typeof listRoutines>>[number] & {
  schedule?: string;
  lastSuccess?: string;
  pendingBatches?: number;
};
const date = (value: string) =>
  formatDateTime(value, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
function schedule(item: RoutineCard, t: Text) {
  if (item.schedule) return item.schedule;
  if (item.afterRoutine) return afterText(undefined, item.afterStatus, t);
  return scheduleText(item, date, t);
}

function RoutineResult({ status }: { status?: string | null }) {
  const t = useText();
  if (!status) return t("Not run yet", "아직 실행하지 않았어요");
  const run = routineRun(status, t);
  return <StatusBadge tone={run.tone}>{run.label}</StatusBadge>;
}

function ConfirmText({ name, enabled }: { name: string; enabled: boolean }) {
  const t = useText();
  return enabled
    ? t(
        "Turn off “{name}”? Work that is already running keeps going.",
        "‘{name}’ 예약을 끌까요? 실행 중인 작업은 중단되지 않아요.",
        { name },
      )
    : t(
        "Turn on “{name}”? It runs from the next scheduled time.",
        "‘{name}’ 예약을 켤까요? 다음 예약부터 실행돼요.",
        { name },
      );
}

export function ChatRoutine({
  id,
  projectId,
  canExecute,
}: { id: string; projectId: string; canExecute: boolean }) {
  const t = useText();
  const [item, setItem] = useState<RoutineCard>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const request = useRef(0);
  const lock = useRef(false);
  const load = async (target: { id: string; spaceId: string }) => {
    if (lock.current) return;
    const version = ++request.current;
    lock.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const data = await call("chat_routine", target);
        if (version === request.current) setItem(data);
      },
      (e) => {
        if (version === request.current)
          setError(
            errorMessage(e, t("Could not load this routine.", "루틴 카드를 불러오지 못했어요.")),
          );
      },
      () => {
        if (version === request.current) {
          lock.current = false;
          setBusy(false);
        }
      },
    );
  };
  const loadShown = useEffectEvent(load);
  const [shown, setShown] = useState({ id, projectId });
  if (shown.id !== id || shown.projectId !== projectId) {
    setShown({ id, projectId });
    setItem(undefined);
    setConfirm(false);
  }
  useEffect(() => {
    const counter = request;
    const gate = lock;
    void loadShown({ id, spaceId: projectId });
    return () => {
      counter.current++;
      gate.current = false;
    };
  }, [id, projectId]);
  async function toggle() {
    if (!item || !canExecute || lock.current) return;
    const version = ++request.current;
    lock.current = true;
    setBusy(true);
    setConfirm(false);
    setError("");
    await attempt(
      async () => {
        const data = await call("chat_routine_toggle", {
          id,
          spaceId: projectId,
          enabled: !item.enabled,
          expected: item.enabled,
        });
        if (version === request.current) setItem(data);
      },
      (e) => {
        if (version === request.current) {
          setError(
            errorMessage(
              e,
              t(
                "Could not change this routine. Refresh before trying again.",
                "루틴을 바꾸지 못했어요. 변경을 다시 누르기 전에 새로고침해 주세요.",
              ),
            ),
          );
          setItem(undefined);
        }
      },
      () => {
        if (version === request.current) {
          lock.current = false;
          setBusy(false);
        }
      },
    );
  }
  const flip = item?.enabled
    ? t("Turn schedule off", "예약 끄기")
    : t("Turn schedule on", "예약 켜기");
  return (
    <section className="chat-block chat-routine" aria-label={t("Routine", "루틴")} aria-busy={busy}>
      <header>
        <div>
          <Clock3 size={18} />
          <strong>{item?.name || t("Routine", "루틴")}</strong>
        </div>
        {item && (
          <div>
            <StatusBadge>{whenBusyText(whenBusyOf(item), "badge", t)}</StatusBadge>
            <StatusBadge tone={item.enabled ? "success" : "neutral"}>
              {item.enabled ? t("Schedule on", "예약 켜짐") : t("Schedule off", "예약 꺼짐")}
            </StatusBadge>
          </div>
        )}
      </header>
      {item && (
        <>
          <dl>
            <div>
              <dt>{t("Chat", "실행할 대화")}</dt>
              <dd>
                {item.sessionId
                  ? `${t("Existing chat", "기존 대화")} · ${item.sessionId}`
                  : t("New chat", "새 대화")}
              </dd>
            </div>
            <div>
              <dt>{t("Schedule", "예약")}</dt>
              <dd>{schedule(item, t)}</dd>
            </div>
            <div>
              <dt>{t("Last result", "최근 결과")}</dt>
              <dd>
                <RoutineResult status={item.lastStatus} />
                {item.lastSuccess && (
                  <small>
                    {t("Last success", "최근 성공")} {date(item.lastSuccess)}
                  </small>
                )}
              </dd>
            </div>
          </dl>
          {!!item.pendingBatches && (
            <p>
              {t("{count} results waiting for the inbox", "알림함으로 가져올 결과 {count}개", {
                count: item.pendingBatches,
              })}
            </p>
          )}
        </>
      )}
      {!item && !error && <output>{t("Checking the schedule…", "예약 확인 중…")}</output>}
      <ErrorLine>{error}</ErrorLine>
      <footer>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            setConfirm(false);
            void load({ id, spaceId: projectId });
          }}
        >
          <RefreshCw size={16} />
          {t("Refresh", "새로고침")}
        </Button>
        {canExecute && item && (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirm(true)}>
            {item.enabled ? <Pause size={16} /> : <Play size={16} />}
            {flip}
          </Button>
        )}
        {!canExecute && (
          <small>{t("This device can only view", "이 기기에서는 조회만 가능해요")}</small>
        )}
      </footer>
      {confirm && item && (
        <div className="chat-routine-confirm">
          <p>
            <ConfirmText name={item.name} enabled={item.enabled} />
          </p>
          <div>
            <Button variant="outline" size="sm" onClick={() => setConfirm(false)}>
              {t("Cancel", "취소")}
            </Button>
            <Button size="sm" onClick={() => void toggle()} disabled={busy}>
              {flip}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
