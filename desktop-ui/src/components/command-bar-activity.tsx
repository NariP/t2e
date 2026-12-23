import { CommandBarDecision } from "@/components/command-bar-decision";
import { Button } from "@/components/ui/button";
import type { BarStatus } from "@/lib/ipc.generated";
import { progressLine } from "@/lib/task-now";
import { Check, Square, X } from "lucide-react";

const DONE = "작업 완료";
const FAILED = "작업을 완료하지 못했어요";
const RUNNING = "작업 중";

const statusText: Record<string, string> = {
  queued: "실행 대기 중",
  running: "작업 중",
  waiting: "응답 대기 중",
  done: "작업 완료",
  error: "작업을 완료하지 못했어요",
};

type Activity = { tone: "running" | "done" | "error" | "idle"; text: string };

export function overlayActivity(
  state: BarStatus,
  sending: boolean,
  error: string,
): Activity | null {
  if (error) return { tone: "error", text: error };
  const status = state.status ?? (state.mode === "error" ? "error" : null);
  if (state.decision && state.mode === "approval")
    return { tone: "running", text: "확인을 기다리고 있어요" };
  if (status === "done") return { tone: "done", text: state.detail || DONE };
  if (status === "error") {
    const detail = state.detail ? ` · ${state.detail}` : "";
    return { tone: "error", text: `${FAILED}${detail}` };
  }
  if (status || sending || state.work) {
    const title = statusText[status ?? "queued"] ?? RUNNING;
    const doing = progressLine(state.progress ?? undefined);
    return { tone: "running", text: doing ? `${title} · ${doing}` : title };
  }
  if (state.lastReply) return { tone: "idle", text: state.lastReply };
  return null;
}

function Indicator({ tone, run }: { tone: Activity["tone"]; run: string }) {
  if (tone === "done")
    return <Check key={run} className="overlay-check size-4 shrink-0 text-status-success" />;
  if (tone === "error") return <span className="size-2 shrink-0 rounded-full bg-destructive" />;
  if (tone === "idle") return <span className="size-2 shrink-0 rounded-full bg-muted-foreground" />;
  return (
    <span className="size-2 shrink-0 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
  );
}

export function CommandBarActivity({
  state,
  activity,
  busy,
  canDecide,
  onStop,
  onClear,
  onAnswerInput,
  onAnswer,
}: {
  state: BarStatus;
  activity: Activity;
  busy: boolean;
  canDecide: boolean;
  onStop: () => void;
  onClear: () => void;
  onAnswerInput: () => void;
  onAnswer: (answer: string) => void;
}) {
  const isRunning = activity.tone === "running" && Boolean(state.work);
  const canClear = activity.tone !== "running";
  const showsDecision = state.mode === "approval" && state.decision;
  return (
    <div className="overlay-row flex flex-col gap-1.5 border-t pt-1.5">
      <div className="flex min-h-7 items-center gap-2 px-1">
        <Indicator tone={activity.tone} run={state.work?.request ?? ""} />
        <span
          className={
            activity.tone === "idle"
              ? "min-w-0 flex-1 truncate text-xs text-muted-foreground"
              : "min-w-0 flex-1 truncate text-xs font-medium"
          }
          title={activity.text}
        >
          {activity.text}
        </span>
        {isRunning && (
          <Button
            size="icon"
            variant="ghost"
            aria-label="작업 중단"
            disabled={busy}
            onClick={onStop}
          >
            <Square />
          </Button>
        )}
        {canClear && (
          <Button size="icon-xs" variant="ghost" aria-label="기록 지우기" onClick={onClear}>
            <span className="flex size-4.5 items-center justify-center rounded-full bg-muted [--icon-art-size:10px] [--icon-stroke:2.5]">
              <X />
            </span>
          </Button>
        )}
      </div>
      {showsDecision && state.decision && (
        <CommandBarDecision
          key={state.decision.id}
          decision={state.decision}
          enabled={canDecide}
          busy={busy}
          onInput={onAnswerInput}
          onAnswer={onAnswer}
        />
      )}
    </div>
  );
}
