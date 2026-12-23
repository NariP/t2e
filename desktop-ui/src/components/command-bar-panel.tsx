import "@/components/command-bar.css";
import { CommandBarActivity, overlayActivity } from "@/components/command-bar-activity";
import { CommandBarMenu } from "@/components/command-bar-menu";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { VoiceInput } from "@/components/voice-input";
import { startOverlayDrag, useOverlayFit } from "@/lib/command-bar-frame";
import type { BarStatus, Settings } from "@/lib/ipc.generated";
import { ArrowUp } from "lucide-react";
import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";

const MAX_FIELD_HEIGHT = 72;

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
  onReset,
  onDismiss,
  onClear,
  onSettings,
  onFrameError,
  canDecide,
  onOpenInput,
  onStop,
  onAnswer,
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
  onReset: () => void;
  onDismiss: () => void;
  onClear: () => void;
  onSettings: (enabled: boolean, shortcut: Settings["shortcut"], attach: boolean) => void;
  onFrameError: (reason: unknown) => void;
  canDecide: boolean;
  onOpenInput: (answer?: boolean) => void;
  onStop: () => void;
  onAnswer: (answer: string) => void;
}) {
  const frame = useRef<HTMLFormElement>(null);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  useOverlayFit(frame, onFrameError, menu);
  const answering = state.answering === true;
  const isTyping = state.mode === "input";
  const prompt = answering ? state.decision?.prompt : null;
  const activity = prompt ? null : overlayActivity(state, sending, error);
  const isDisabled = !text.trim() || busy || recording || sending || state.queued;
  const placeholder = answering ? "답변을 입력하세요" : "무엇을 할까요?";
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
      className="absolute inset-x-3 top-2 flex flex-col gap-1 rounded-3xl border bg-card px-2 py-1.5 text-card-foreground shadow-lg cursor-grab active:cursor-grabbing"
      onPointerDown={(event) => startOverlayDrag(event, onFrameError)}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="flex items-end gap-1.5">
        <img
          src="/brand/t2e-face-64.webp"
          alt="티이 오버레이"
          title="끌어서 옮기기"
          width={28}
          height={28}
          draggable={false}
          className="mb-0.5 size-7 shrink-0 cursor-grab rounded-full"
        />
        <Textarea
          bare
          ref={fieldRef}
          rows={1}
          aria-label={answering ? "답변" : "보낼 요청"}
          placeholder={placeholder}
          className="min-h-8 flex-1 resize-none bg-transparent py-1.5 text-sm leading-5 outline-none"
          value={text}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={onKey}
          onFocus={() => {
            if (!isTyping) onOpenInput();
          }}
        />
        <div className="flex items-end gap-0.5">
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
            className="rounded-full"
            aria-label={answering ? "답변 보내기" : "요청 보내기"}
            disabled={isDisabled || (answering && !canAnswer)}
          >
            <ArrowUp />
          </Button>
          <CommandBarMenu
            state={state}
            open={more}
            onOpenChange={onMore}
            onPlaced={setMenu}
            canReset={Boolean(state.sessionId) && !busy && !sending}
            onReset={onReset}
            onDismiss={onDismiss}
            onSettings={onSettings}
          />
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
        />
      )}
      {state.shortcutError && (
        <output className="truncate px-1 text-xs text-destructive">{state.shortcutError}</output>
      )}
    </form>
  );
}
