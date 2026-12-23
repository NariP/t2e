import "@/components/command-bar.css";
import { CommandBarActivity, overlayActivity } from "@/components/command-bar-activity";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { VoiceInput } from "@/components/voice-input";
import { startOverlayDrag, useOverlayFit } from "@/lib/command-bar-frame";
import type { BarStatus, Settings } from "@/lib/ipc.generated";
import { ArrowUp, Crosshair, Ellipsis, RotateCcw, X } from "lucide-react";
import { type KeyboardEvent, type RefObject, useEffect, useRef } from "react";

const MAX_FIELD_HEIGHT = 72;

function CommandSettings({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (enabled: boolean, shortcut: Settings["shortcut"], attach: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-1 text-xs">
      <Checkbox
        checked={settings.enabled}
        onChange={(enabled) => onChange(enabled, settings.shortcut, settings.attachFrontmostWindow)}
      >
        전역 단축키
      </Checkbox>
      <Select
        compact
        label="티이 오버레이 단축키"
        value={settings.shortcut}
        options={[
          { value: "Alt+Space", label: "Option + Space" },
          { value: "Alt+Shift+Space", label: "Option + Shift + Space" },
        ]}
        onValueChange={(shortcut) => {
          if (shortcut === "Alt+Space" || shortcut === "Alt+Shift+Space")
            onChange(settings.enabled, shortcut, settings.attachFrontmostWindow);
        }}
      />
      <Checkbox
        checked={settings.attachFrontmostWindow}
        onChange={(attach) => onChange(settings.enabled, settings.shortcut, attach)}
      >
        현재 창 정보 첨부
      </Checkbox>
    </div>
  );
}

export function CommandBarPanel({
  state,
  field,
  text,
  onText,
  attach,
  onDetach,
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
  attach: boolean;
  onDetach: () => void;
  more: boolean;
  onMore: () => void;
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
  onSettings: (enabled: boolean, shortcut: Settings["shortcut"], attach: boolean) => void;
  onFrameError: (reason: unknown) => void;
  canDecide: boolean;
  onOpenInput: (answer?: boolean) => void;
  onStop: () => void;
  onAnswer: (answer: string) => void;
}) {
  const frame = useRef<HTMLFormElement>(null);
  useOverlayFit(frame, onFrameError);
  const answering = state.answering === true;
  const isTyping = state.mode === "input";
  const prompt = answering ? state.decision?.prompt : null;
  const activity = prompt ? null : overlayActivity(state, sending, error);
  const isDisabled = !text.trim() || busy || recording || sending || state.queued;
  const placeholder = answering ? "답변을 입력하세요" : "무엇을 할까요?";
  useEffect(() => {
    if (!isTyping) field.current?.blur();
  }, [field, isTyping]);
  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    if (!text) return;
    element.style.height = `${Math.min(element.scrollHeight, MAX_FIELD_HEIGHT)}px`;
  }, [field, text]);
  return (
    <form
      ref={frame}
      className="absolute inset-x-3 top-2 flex flex-col gap-1 rounded-3xl border bg-card px-2 py-1.5 text-card-foreground shadow-lg"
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
          ref={field}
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
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="더 보기"
          aria-expanded={more}
          onClick={onMore}
        >
          <Ellipsis />
        </Button>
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
          onDismiss={onDismiss}
          onAnswerInput={() => onOpenInput(true)}
          onAnswer={onAnswer}
        />
      )}
      {more && (
        <div className="flex flex-col gap-1.5 border-t pt-1.5">
          <div className="flex flex-wrap items-center gap-1">
            {attach && state.context && (
              <Button
                size="xs"
                variant="secondary"
                type="button"
                className="min-w-0 max-w-56 rounded-full"
                onClick={onDetach}
                aria-label="현재 창 정보 제외"
              >
                <Crosshair className="size-3 shrink-0" />
                <span className="truncate">
                  {state.context.appName}
                  {state.context.windowTitle ? ` · ${state.context.windowTitle}` : ""}
                </span>
                <X className="size-3 shrink-0" />
              </Button>
            )}
            <div className="flex-1" />
            {state.sessionId && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy || sending}
                onClick={onReset}
              >
                <RotateCcw /> 새 세션
              </Button>
            )}
            <Button type="button" size="xs" variant="ghost" onClick={onDismiss}>
              <X /> 닫기
            </Button>
          </div>
          <CommandSettings settings={state.settings} onChange={onSettings} />
        </div>
      )}
      {state.shortcutError && (
        <output className="truncate px-1 text-xs text-destructive">{state.shortcutError}</output>
      )}
    </form>
  );
}
