import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { call } from "@/lib/workspace";
import { Clock3, Pause, Play, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { StatusBadge } from "../ui/status-badge";

type RoutineCard = {
  targetSession?: string | null;
  id: string;
  name: string;
  enabled: boolean;
  schedule?: string;
  nextRun?: string;
  repeat?: string;
  afterRoutine?: string;
  lastStatus?: string;
  lastSuccess?: string;
  pendingBatches?: number;
  whenBusy?: "queue" | "skip" | "reject";
  agentSettled?: boolean;
  settledState?: string;
};
const labels: Record<string, string> = {
  success: "완료",
  succeeded: "완료",
  completed: "완료",
  failed: "실패",
  failure: "실패",
  running: "실행 중",
  waiting: "승인 대기",
  queued: "대기 중",
  sleeping: "기다리는 중",
  stopped: "중단",
  cancelled: "취소",
  uncertain: "확인 필요",
  ready: "대기 중",
};
const date = (value: string) =>
  new Date(value).toLocaleString("ko-KR", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
export function ChatRoutine({
  id,
  projectId,
  canExecute,
}: { id: string; projectId: string; canExecute: boolean }) {
  const [item, setItem] = useState<RoutineCard>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const request = useRef(0);
  const lock = useRef(false);
  const load = useCallback(async () => {
    if (lock.current) return;
    const version = ++request.current;
    lock.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const data = await call<RoutineCard>("chat_routine", { id, projectId });
        if (version === request.current) setItem(data);
      },
      (e) => {
        if (version === request.current)
          setError(errorMessage(e, "루틴 카드를 불러오지 못했어요."));
      },
      () => {
        if (version === request.current) {
          lock.current = false;
          setBusy(false);
        }
      },
    );
  }, [id, projectId]);
  const [shown, setShown] = useState({ id, projectId });
  if (shown.id !== id || shown.projectId !== projectId) {
    setShown({ id, projectId });
    setItem(undefined);
    setConfirm(false);
  }
  useEffect(() => {
    const counter = request;
    const gate = lock;
    void load();
    return () => {
      counter.current++;
      gate.current = false;
    };
  }, [load]);
  async function toggle() {
    if (!item || !canExecute || lock.current) return;
    const version = ++request.current;
    lock.current = true;
    setBusy(true);
    setConfirm(false);
    setError("");
    await attempt(
      async () => {
        const data = await call<RoutineCard>("chat_routine_toggle", {
          id,
          projectId,
          enabled: !item.enabled,
          expected: item.enabled,
        });
        if (version === request.current) setItem(data);
      },
      (e) => {
        if (version === request.current) {
          setError(
            errorMessage(e, "루틴을 바꾸지 못했어요. 변경을 다시 누르기 전에 새로고침해 주세요."),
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
  const repeat: Record<string, string> = {
    once: "한 번",
    daily: "매일",
    weekdays: "평일",
    weekly: "매주",
  };
  const status = item?.lastStatus;
  const whenBusyLabel =
    item?.whenBusy === "skip"
      ? "바쁘면 건너뛰기"
      : item?.whenBusy === "reject"
        ? "바쁘면 거절"
        : "바쁘면 대기열";
  return (
    <section className="chat-block chat-routine" aria-label="루틴" aria-busy={busy}>
      <header>
        <div>
          <Clock3 size={18} />
          <strong>{item?.name || "루틴"}</strong>
        </div>
        {item && (
          <div>
            {item.whenBusy && <StatusBadge tone="neutral">{whenBusyLabel}</StatusBadge>}
            {(item.agentSettled || item.settledState === "settled") && (
              <StatusBadge tone="success">agent_settled</StatusBadge>
            )}
            <StatusBadge tone={item.enabled ? "success" : "neutral"}>
              {item.enabled ? "예약 켜짐" : "예약 꺼짐"}
            </StatusBadge>
          </div>
        )}
      </header>
      {item && (
        <>
          <dl>
            <div>
              <dt>실행할 대화</dt>
              <dd>{item.targetSession ? `기존 대화 · ${item.targetSession}` : "새 대화"}</dd>
            </div>
            <div>
              <dt>예약</dt>
              <dd>
                {item.schedule ||
                  (item.afterRoutine
                    ? "선행 루틴 완료 후"
                    : `${repeat[item.repeat || ""] || ""} · ${item.nextRun ? date(item.nextRun) : "—"}`)}
              </dd>
            </div>
            <div>
              <dt>최근 결과</dt>
              <dd>
                {status ? (
                  <StatusBadge
                    tone={
                      ["success", "succeeded", "completed"].includes(status)
                        ? "success"
                        : ["failed", "failure"].includes(status)
                          ? "error"
                          : "neutral"
                    }
                  >
                    {labels[status] || status}
                  </StatusBadge>
                ) : (
                  "아직 실행하지 않았어요"
                )}
                {item.lastSuccess && <small>최근 성공 {date(item.lastSuccess)}</small>}
              </dd>
            </div>
          </dl>
          {!!item.pendingBatches && <p>알림함으로 가져올 결과 {item.pendingBatches}개</p>}
        </>
      )}
      {!item && !error && <output>예약 확인 중…</output>}
      {error && (
        <p className="chat-block-error" role="alert">
          {error}
        </p>
      )}
      <footer>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setConfirm(false);
            void load();
          }}
        >
          <RefreshCw size={16} />
          새로고침
        </Button>
        {canExecute && item && (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirm(true)}>
            {item.enabled ? <Pause size={16} /> : <Play size={16} />}예약{" "}
            {item.enabled ? "끄기" : "켜기"}
          </Button>
        )}
        {!canExecute && <small>이 기기에서는 조회만 가능해요</small>}
      </footer>
      {confirm && item && (
        <div className="chat-routine-confirm">
          <p>
            ‘{item.name}’ 예약을{" "}
            {item.enabled
              ? "끌까요? 실행 중인 작업은 중단되지 않아요."
              : "켤까요? 다음 예약부터 실행돼요."}
          </p>
          <div>
            <Button variant="ghost" size="sm" onClick={() => setConfirm(false)}>
              취소
            </Button>
            <Button size="sm" onClick={() => void toggle()} disabled={busy}>
              예약 {item.enabled ? "끄기" : "켜기"}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
