import { CommandBarDecision } from "@/components/command-bar-decision";
import { CommandBarOffer } from "@/components/command-bar-offer";
import { RoundButton } from "@/components/command-bar-parts";
import { CommandBarPermission } from "@/components/command-bar-permission";
import { Button } from "@/components/ui/button";
import { type Text, useText } from "@/features/organizations/language";
import { displayLanguage } from "@/lib/error-text";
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

const isOffline = (state: BarStatus) => state.detail?.startsWith("offline: ");

function workingLine(state: BarStatus, label: string, text: Text) {
  const progress = state.progress ?? undefined;
  if (progress?.detail === "t2e:network:offline")
    return text("Offline. Waiting for the internet", "인터넷 연결을 기다리는 중");
  if (progress?.detail === "t2e:network:online") return progress.said || label;
  const isEnglishWithoutWords = !progress?.said && displayLanguage() === "en";
  if (isEnglishWithoutWords && label) return label;
  return progressLine(text, progress) || label;
}

function failedLine(state: BarStatus, failed: string, text: Text) {
  if (!isOffline(state)) return state.detail || failed;
  return text(
    "Stopped: no internet for 30 seconds. Send it again when you are back online",
    "30초 동안 인터넷에 연결되지 않아 멈췄어요. 연결되면 다시 보내 주세요",
  );
}

type Tone = "queued" | "running" | "waiting" | "done" | "error" | "idle";
type Activity = { tone: Tone; label: string; text: string };

const labels = (text: Text): Record<Tone, string> => ({
  queued: text("Waiting to start", "실행 대기 중"),
  running: text("Working", "작업 중"),
  waiting: text("Waiting for your answer", "응답 대기 중"),
  done: text("Done", "작업 완료"),
  error: text("Could not finish", "작업을 완료하지 못했어요"),
  idle: text("Last answer", "이전 답변"),
});
const live: Record<string, Tone> = { queued: "queued", running: "running", waiting: "waiting" };

export function overlayActivity(
  state: BarStatus,
  sending: boolean,
  error: string,
  text: Text,
): Activity | null {
  const names = labels(text);
  const shown = (tone: Tone, line: string) => ({ tone, label: names[tone], text: line });
  if (error) return shown("error", error);
  const status = state.status ?? (state.mode === "error" ? "error" : null);
  if (state.decision && !state.answering)
    return shown("waiting", text("Waiting for your approval", "확인을 기다리고 있어요"));
  if (status === "done") return shown("done", state.detail || names.done);
  if (status === "error") return shown("error", failedLine(state, names.error, text));
  if (status || sending || state.work) {
    const tone = live[status ?? "queued"] ?? "running";
    return shown(tone, workingLine(state, names[tone], text));
  }
  return state.lastReply ? shown("idle", state.lastReply) : null;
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
  const text = useText();
  const [gone, setGone] = useState(false);
  const line = useRef<HTMLOutputElement>(null);
  useEffect(() => {
    const showing = line.current?.animate(openedFrames(), { duration: OPENED_MS });
    if (!showing) return;
    showing.onfinish = () => setGone(true);
    return () => showing.cancel();
  }, []);
  if (gone) return null;
  const name = text("Opened", "바로 열었어요");
  return (
    <output
      ref={line}
      aria-label={text("Opened right away", "바로 연 결과")}
      className="flex h-7 items-center gap-1 overflow-hidden px-1"
    >
      <span role="img" aria-label={name} title={name} className="flex h-4">
        <StatusIcon tone="done" run={opened.id} />
      </span>
      <span className="min-w-0 flex-1 truncate text-xs leading-4 font-medium" title={opened.name}>
        {text("Opened {name}", "{name} 열었어요", { name: opened.name })}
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
  onAccessibility,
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
  onAccessibility: () => void;
}) {
  const text = useText();
  const clearName = state.remembered
    ? text("Clear and forget this request", "기록과 기억 지우기")
    : text("Clear", "기록 지우기");
  const clearHint = state.remembered
    ? text("Wrong one? This also forgets the request", "잘못 열렸다면: 이 요청의 기억도 지워요")
    : clearName;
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
      {state.needsAccessibility && <CommandBarPermission busy={busy} onOpen={onAccessibility} />}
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
                aria-label={text("Stop", "작업 중단")}
                disabled={busy}
                onClick={onStop}
              >
                <Square />
              </Button>
            )}
            {canClear && (
              <RoundButton label={clearName} hint={clearHint} onClick={onClear}>
                <X />
              </RoundButton>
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
