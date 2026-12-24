import { CommandBarDecision } from "@/components/command-bar-decision";
import { CommandBarOffer } from "@/components/command-bar-offer";
import { Button } from "@/components/ui/button";
import type { BarStatus, Beside } from "@/lib/ipc.generated";
import { progressLine } from "@/lib/task-now";
import {
  Check,
  CircleAlert,
  Clock,
  History,
  LoaderCircle,
  MessageCircleQuestion,
  Square,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

const DONE = "작업 완료";
const FAILED = "작업을 완료하지 못했어요";

const OFFLINE = {
  en: "Offline. Waiting for the internet",
  ko: "인터넷 연결을 기다리는 중",
};
const OFFLINE_STOPPED = {
  en: "Stopped: no internet for 30 seconds. Send it again when you are back online",
  ko: "30초 동안 인터넷에 연결되지 않아 멈췄어요. 연결되면 다시 보내 주세요",
};

const inLanguage = (state: BarStatus, text: { en: string; ko: string }) =>
  state.language === "ko" ? text.ko : text.en;

function workingLine(state: BarStatus, label: string) {
  const detail = state.progress?.detail;
  if (detail === "t2e:network:offline") return inLanguage(state, OFFLINE);
  if (detail === "t2e:network:online") return state.progress?.said || label;
  return progressLine(state.progress ?? undefined) || label;
}

const failedLine = (state: BarStatus) =>
  state.detail?.startsWith("offline: ")
    ? inLanguage(state, OFFLINE_STOPPED)
    : state.detail || FAILED;

type Tone = "queued" | "running" | "waiting" | "done" | "error" | "idle";
type Activity = { tone: Tone; label: string; text: string };

const RUNNING = { tone: "running", label: "작업 중" } as const;
const live: Record<string, { tone: Tone; label: string }> = {
  queued: { tone: "queued", label: "실행 대기 중" },
  running: RUNNING,
  waiting: { tone: "waiting", label: "응답 대기 중" },
};

export function overlayActivity(
  state: BarStatus,
  sending: boolean,
  error: string,
): Activity | null {
  if (error) return { tone: "error", label: FAILED, text: error };
  const status = state.status ?? (state.mode === "error" ? "error" : null);
  if (state.decision && !state.answering)
    return { tone: "waiting", label: "응답 대기 중", text: "확인을 기다리고 있어요" };
  if (status === "done") return { tone: "done", label: DONE, text: state.detail || DONE };
  if (status === "error") return { tone: "error", label: FAILED, text: failedLine(state) };
  if (status || sending || state.work) {
    const { tone, label } = live[status ?? "queued"] ?? RUNNING;
    return { tone, label, text: workingLine(state, label) };
  }
  if (state.lastReply) return { tone: "idle", label: "이전 답변", text: state.lastReply };
  return null;
}

const ICON = "size-4 shrink-0";

function StatusIcon({ tone, run }: { tone: Tone; run: string }) {
  switch (tone) {
    case "done":
      return <Check key={run} className={`overlay-check ${ICON} text-status-success`} />;
    case "error":
      return <CircleAlert className={`${ICON} text-destructive`} />;
    case "idle":
      return <History className={`${ICON} text-muted-foreground`} />;
    case "queued":
      return <Clock className={`${ICON} text-muted-foreground`} />;
    case "waiting":
      return <MessageCircleQuestion className={`${ICON} text-primary`} />;
    default:
      return (
        <LoaderCircle className={`${ICON} animate-spin text-primary motion-reduce:animate-none`} />
      );
  }
}

function Indicator({ activity, run }: { activity: Activity; run: string }) {
  return (
    <span role="img" aria-label={activity.label} title={activity.label} className="flex h-4">
      <StatusIcon tone={activity.tone} run={run} />
    </span>
  );
}

const OPENED_MS = 3400;
const FOLDED = {
  height: "0px",
  marginBottom: "-6px",
  opacity: 0,
  transform: "translateY(-6px)",
  easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
};
const SHOWN = { height: "28px", marginBottom: "0px", opacity: 1, transform: "none" };

function openedFrames() {
  const isStill = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  if (isStill) return [SHOWN, SHOWN];
  return [FOLDED, { ...SHOWN, offset: 0.076 }, { ...SHOWN, offset: 0.94 }, FOLDED];
}

function OpenedLine({ opened }: { opened: Beside }) {
  const [gone, setGone] = useState(false);
  const line = useRef<HTMLOutputElement>(null);
  useEffect(() => {
    const showing = line.current?.animate(openedFrames(), { duration: OPENED_MS });
    if (!showing) return;
    showing.onfinish = () => setGone(true);
    return () => showing.cancel();
  }, []);
  if (gone) return null;
  return (
    <output
      ref={line}
      aria-label="바로 연 결과"
      className="flex h-7 items-center gap-1 overflow-hidden px-1"
    >
      <span role="img" aria-label="바로 열었어요" title="바로 열었어요" className="flex h-4">
        <StatusIcon tone="done" run={opened.id} />
      </span>
      <span className="min-w-0 flex-1 truncate text-xs leading-4 font-medium" title={opened.name}>
        {opened.name} 열었어요
      </span>
    </output>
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
  onOffer,
}: {
  state: BarStatus;
  activity: Activity;
  busy: boolean;
  canDecide: boolean;
  onStop: () => void;
  onClear: () => void;
  onAnswerInput: () => void;
  onAnswer: (answer: string) => void;
  onOffer: (id: string, run: boolean) => void;
}) {
  const isSettled = ["done", "error", "idle"].includes(activity.tone);
  const isRunning = !isSettled && Boolean(state.work);
  const canClear = isSettled;
  const showsDecision = !state.answering;
  const { offer } = state;
  const offerStandsAlone = Boolean(offer) && isSettled && activity.tone !== "error";
  return (
    <div className="overlay-row flex flex-col gap-1.5 border-t pt-1.5">
      {state.beside && <OpenedLine key={state.beside.id} opened={state.beside} />}
      {offer && (
        <CommandBarOffer
          key={offer.id}
          offer={offer}
          settled={offerStandsAlone}
          busy={busy}
          onAnswer={(run) => onOffer(offer.id, run)}
          onClear={onClear}
        />
      )}
      {!offerStandsAlone && (
        <div className="flex min-h-7 items-start gap-1 px-1">
          <div className="flex h-7 items-center">
            <Indicator activity={activity} run={state.work?.request ?? ""} />
          </div>
          <p
            data-activity-text
            className={`max-h-46 min-w-0 flex-1 overflow-y-auto py-1.5 text-xs leading-4 whitespace-pre-line break-keep wrap-anywhere ${
              activity.tone === "idle" ? "text-muted-foreground" : "font-medium"
            }`}
          >
            {activity.text}
          </p>
          <div className="flex h-7 items-center">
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
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={state.remembered ? "기록과 기억 지우기" : "기록 지우기"}
                title={state.remembered ? "잘못 열렸다면: 이 요청의 기억도 지워요" : "기록 지우기"}
                onClick={onClear}
              >
                <span className="flex size-4.5 items-center justify-center rounded-full bg-muted [--icon-art-size:10px] [--icon-stroke:2.5]">
                  <X />
                </span>
              </Button>
            )}
          </div>
        </div>
      )}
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
