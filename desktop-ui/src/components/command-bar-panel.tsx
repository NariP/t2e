import "@/components/command-bar.css";
import { CommandBarActivity, overlayActivity } from "@/components/command-bar-activity";
import { CommandBarMenu } from "@/components/command-bar-menu";
import { overlaySurface } from "@/components/command-bar-parts";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { VoiceInput } from "@/components/voice-input";
import { type Text, useText } from "@/features/organizations/language";
import { startOverlayDrag, useOverlayFit } from "@/lib/command-bar-frame";
import type { BarStatus, Settings } from "@/lib/ipc.generated";
import { ArrowUp, Crosshair } from "lucide-react";
import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";

const MAX_FIELD_HEIGHT = 72;

function targetHint(state: BarStatus, text: Text) {
  if (!state.settings.attachFrontmostWindow)
    return text(
      "No window info attached · Click to pick windows",
      "창 정보를 붙이지 않아요 · 눌러서 창 고르기",
    );
  const names = (state.context?.windows ?? []).map((w) =>
    w.windowTitle ? `${w.appName} · ${w.windowTitle}` : w.appName,
  );
  const scope = state.settings.windows.length
    ? text("Picked windows", "고른 창")
    : text("All visible windows", "보이는 창 전체");
  return names.length
    ? `${scope}: ${names.join(", ")}`
    : `${scope} · ${text("Click to pick windows", "눌러서 창 고르기")}`;
}

function TargetButton({
  state,
  hidden,
  disabled,
  onPick,
}: {
  state: BarStatus;
  hidden: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const text = useText();
  const count = state.settings.windows.length;
  const isOff = !state.settings.attachFrontmostWindow;
  const tone = count ? "text-brand" : "";
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      hidden={hidden}
      disabled={disabled}
      aria-label={text("Pick windows", "창 고르기")}
      title={targetHint(state, text)}
      className="relative -mx-1"
      onClick={onPick}
    >
      <span className={`flex ${tone} ${isOff ? "opacity-40" : ""}`}>
        <Crosshair />
      </span>
      {count > 0 && (
        <span className="absolute -top-0.5 -right-0.5 min-w-3.5 rounded-full bg-brand px-0.5 text-center text-[10px] leading-[14px] font-semibold text-brand-foreground">
          {count}
        </span>
      )}
    </Button>
  );
}

export function CommandBarPanel({
  state,
  field: fieldRef,
  text,
  onText,
  more,
  onMore,
  busy,
  sending,
  recording,
  onRecording,
  canAnswer,
  error,
  onSubmit,
  onKey,
  composition,
  onReset,
  onDismiss,
  onClear,
  onPick,
  onSettings,
  onFrameError,
  canDecide,
  onOpenInput,
  onStop,
  onAnswer,
  onOffer,
  onAccessibility,
}: {
  state: BarStatus;
  field: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onText: (text: string) => void;
  more: boolean;
  onMore: (open: boolean) => void;
  busy: boolean;
  sending: boolean;
  recording: boolean;
  onRecording: (active: boolean) => void;
  canAnswer: boolean;
  error: string;
  onSubmit: () => void;
  onKey: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  composition: { onCompositionStart: () => void; onCompositionEnd: () => void };
  onReset: () => void;
  onDismiss: () => void;
  onClear: () => void;
  onPick: () => void;
  onSettings: (enabled: boolean, shortcut: Settings["shortcut"], attach: boolean) => void;
  onFrameError: (reason: unknown) => void;
  canDecide: boolean;
  onOpenInput: (answer?: boolean) => void;
  onStop: () => void;
  onAnswer: (answer: string) => void;
  onOffer: (id: string, run: boolean) => void;
  onAccessibility: () => void;
}) {
  const say = useText();
  const frame = useRef<HTMLFormElement>(null);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  useOverlayFit(frame, onFrameError, menu);
  const answering = state.answering === true;
  const isTyping = state.mode === "input";
  const prompt = answering ? state.decision?.prompt : null;
  const activity = prompt ? null : overlayActivity(state, sending, error, say);
  const isDisabled = !text.trim() || busy || recording || sending || state.queued;
  const placeholder = answering
    ? say("Type your answer", "답변을 입력하세요")
    : say("What should I do?", "무엇을 할까요?");
  useEffect(() => {
    if (!isTyping) fieldRef.current?.blur();
  }, [fieldRef, isTyping]);
  useEffect(() => {
    const element = fieldRef.current;
    if (!element) return;
    element.style.height = "auto";
    if (!text) return;
    element.style.height = `${Math.min(element.scrollHeight, MAX_FIELD_HEIGHT)}px`;
  }, [fieldRef, text]);
  return (
    <form
      ref={frame}
      className={`overlay-form absolute inset-x-6 top-2 flex cursor-grab flex-col gap-1 rounded-3xl border px-2 py-1.5 text-card-foreground active:cursor-grabbing ${overlaySurface(state.glass, "card")}`}
      onPointerDown={(event) => startOverlayDrag(event, onFrameError)}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="flex items-center gap-1.5">
        <CommandBarMenu
          state={state}
          open={more}
          onOpenChange={onMore}
          onPlaced={setMenu}
          canReset={Boolean(state.sessionId) && !busy && !sending}
          onReset={onReset}
          onDismiss={onDismiss}
          onSettings={onSettings}
          onFrameError={onFrameError}
        />
        <TargetButton state={state} hidden={recording} disabled={busy} onPick={onPick} />
        <Textarea
          bare
          ref={fieldRef}
          rows={1}
          aria-label={answering ? say("Answer", "답변") : say("Request", "보낼 요청")}
          placeholder={placeholder}
          hidden={recording}
          className="min-h-8 flex-1 resize-none bg-transparent py-1.5 text-sm leading-5 outline-none"
          value={text}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={onKey}
          {...composition}
          onFocus={() => {
            if (!isTyping) onOpenInput();
          }}
        />
        <div
          className={recording ? "flex min-w-0 flex-1 items-center" : "flex items-center gap-0.5"}
        >
          <VoiceInput
            scope="command-bar"
            value={text}
            onChange={onText}
            onActiveChange={onRecording}
            disabled={busy || sending}
          />
          <Button
            type="submit"
            size="icon"
            hidden={recording}
            className="rounded-full"
            aria-label={
              answering ? say("Send answer", "답변 보내기") : say("Send request", "요청 보내기")
            }
            disabled={isDisabled || (answering && !canAnswer)}
          >
            <ArrowUp />
          </Button>
        </div>
      </div>
      {prompt && (
        <p className="line-clamp-2 px-1 text-xs text-muted-foreground" title={prompt}>
          {prompt}
        </p>
      )}
      {activity && (
        <CommandBarActivity
          state={state}
          activity={activity}
          busy={busy}
          canDecide={canDecide}
          onStop={onStop}
          onClear={onClear}
          onAnswerInput={() => onOpenInput(true)}
          onAnswer={onAnswer}
          onOffer={onOffer}
          onAccessibility={onAccessibility}
        />
      )}
      {state.shortcutError && (
        <output className="truncate px-1 text-xs text-destructive">{state.shortcutError}</output>
      )}
    </form>
  );
}
