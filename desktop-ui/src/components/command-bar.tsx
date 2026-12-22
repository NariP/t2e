import { CommandBarDecision } from "@/components/command-bar-decision";
import { CommandBarInput } from "@/components/command-bar-input";
import { Button } from "@/components/ui/button";
import { attempt } from "@/lib/attempt";
import { startOverlayDrag, useOverlayFit } from "@/lib/command-bar-frame";
import { errorMessage } from "@/lib/error-text";
import { onChangeEventsReady, useHostEvent } from "@/lib/host-events";
import type { BarStatus } from "@/lib/ipc.generated";
import { invoke } from "@tauri-apps/api/core";
import { Check, MessageSquarePlus, Square, X } from "lucide-react";
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

const statusText: Record<string, string> = {
  queued: "실행 대기 중",
  running: "작업 중",
  waiting: "응답 대기 중",
  done: "작업 완료",
  error: "작업을 완료하지 못했어요",
};

export default function CommandBar() {
  const [state, setState] = useState<BarStatus | null>(null);
  const [text, setText] = useState("");
  const [attach, setAttach] = useState(true);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [readyDecision, setReadyDecision] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const frameError = useCallback(
    (reason: unknown) => setError(errorMessage(reason, "티이 오버레이 창을 조정하지 못했어요.")),
    [],
  );
  const refreshing = useRef(false);
  const refreshAgain = useRef(false);
  const mode = state?.mode;
  const decisionId = state?.decision?.id;
  const answering = state?.answering === true;
  const hasWork = Boolean(state?.work);
  const decisionReady = state?.canDecide && readyDecision === decisionId;

  const refresh = useCallback(async () => {
    if (refreshing.current) {
      refreshAgain.current = true;
      return;
    }
    refreshing.current = true;
    await attempt(
      async () => {
        do {
          refreshAgain.current = false;
          setState(await invoke<BarStatus>("command_bar_state"));
        } while (refreshAgain.current);
      },
      (reason) => setError(errorMessage(reason, "티이 오버레이 상태를 읽지 못했어요.")),
      () => {
        refreshing.current = false;
      },
    );
  }, []);

  useHostEvent(["t2e:jobs", "t2e:workspace-changed", "t2e:command-bar"], () => void refresh());
  useEffect(() => {
    void refresh();
    return onChangeEventsReady(() => void refresh());
  }, [refresh]);
  useEffect(() => {
    if (!mode || mode === "hidden" || (mode === "input" && !sending && !hasWork)) return;
    const interval = window.setInterval(() => void refresh(), 400);
    return () => window.clearInterval(interval);
  }, [mode, refresh, sending, hasWork]);
  useEffect(() => {
    if (mode === "hidden") {
      setAttach(true);
      setShowSettings(false);
      setError("");
    }
    if (mode === "input" && !showSettings) field.current?.focus();
  }, [mode, showSettings]);
  useEffect(() => {
    setReadyDecision("");
    if (!decisionId) return;
    const timeout = window.setTimeout(() => setReadyDecision(decisionId), 500);
    return () => window.clearTimeout(timeout);
  }, [decisionId]);

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await action();
        await refresh();
      },
      (reason) => setError(errorMessage(reason, "티이 오버레이 요청을 처리하지 못했어요.")),
      () => setBusy(false),
    );
  };
  const submit = async () => {
    if (!text.trim() || recording || busy || sending || state?.queued) return;
    if (answering && (!decisionId || !decisionReady)) return;
    setSending(true);
    setError("");
    await attempt(
      async () => {
        if (answering) {
          await invoke("command_bar_decide", { id: decisionId, answer: text.trim() });
        } else {
          await invoke("command_bar_submit", { text, attachContext: attach });
        }
        setText("");
      },
      (reason) => setError(errorMessage(reason, "티이 오버레이 요청을 처리하지 못했어요.")),
      async () => {
        setSending(false);
        await refresh();
      },
    );
  };
  const dismiss = () => void run(() => invoke("command_bar_dismiss"));
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
    }
  };

  if (!state) {
    return error ? (
      <p role="alert" className="rounded-xl bg-card p-4 text-sm">
        {error}
      </p>
    ) : null;
  }
  if (state.mode === "hidden") return null;

  const input = (answer = false) =>
    void run(async () => {
      await invoke("command_bar_input", { answer });
      if (answer) setText("");
    });
  const reset = () =>
    void run(async () => {
      await invoke("command_bar_reset");
      setText("");
      setAttach(true);
    });
  if (state.mode === "input") {
    return (
      <CommandBarInput
        state={state}
        field={field}
        text={text}
        onText={setText}
        attach={attach}
        onDetach={() => setAttach(false)}
        more={showSettings}
        onMore={() => setShowSettings(!showSettings)}
        busy={busy}
        sending={sending}
        recording={recording}
        onRecording={setRecording}
        canAnswer={Boolean(decisionReady)}
        error={error}
        onSubmit={() => void submit()}
        onKey={onKey}
        onReset={reset}
        onDismiss={dismiss}
        onSettings={(enabled, shortcut, attachFrontmostWindow) =>
          void run(() => invoke("command_bar_set", { enabled, shortcut, attachFrontmostWindow }))
        }
        onFrameError={frameError}
      />
    );
  }
  return (
    <CommandBarStatus
      state={state}
      frameRef={frame}
      busy={busy}
      error={error}
      canDecide={Boolean(decisionReady)}
      onStop={() => void run(() => invoke("command_bar_stop"))}
      onInput={input}
      onDismiss={dismiss}
      onAnswer={(answer) => {
        if (decisionId) void run(() => invoke("command_bar_decide", { id: decisionId, answer }));
      }}
      onFrameError={frameError}
    />
  );
}

function CommandBarStatus({
  state,
  frameRef,
  busy,
  error,
  canDecide,
  onStop,
  onInput,
  onDismiss,
  onAnswer,
  onFrameError,
}: {
  state: BarStatus;
  frameRef: RefObject<HTMLDivElement | null>;
  busy: boolean;
  error: string;
  canDecide: boolean;
  onStop: () => void;
  onInput: (answer?: boolean) => void;
  onDismiss: () => void;
  onAnswer: (answer: string) => void;
  onFrameError: (reason: unknown) => void;
}) {
  useOverlayFit(frameRef, onFrameError);
  const isApproval = state.mode === "approval" && Boolean(state.decision);
  const isRunning = state.mode === "hud" || state.mode === "approval";
  const isFinished = state.mode === "done" || state.mode === "error";
  const title = isApproval
    ? "확인을 기다리고 있어요"
    : (statusText[state.status ?? state.mode] ?? statusText.running);
  const line = error || (state.detail ? `${title} · ${state.detail}` : title);
  return (
    <div
      ref={frameRef}
      onPointerDown={(event) => startOverlayDrag(event, onFrameError)}
      className={
        isApproval
          ? "absolute inset-x-1 top-1 flex flex-col gap-2 rounded-2xl border bg-card px-3 py-2 text-card-foreground shadow-lg"
          : "absolute inset-x-1 top-1 flex h-9 items-center gap-1.5 rounded-full border bg-card pr-1 pl-3 text-card-foreground shadow-lg"
      }
    >
      <div className="flex w-full min-w-0 items-center gap-1.5">
        {state.mode === "done" ? (
          <Check className="size-4 shrink-0 text-status-success" />
        ) : (
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
        )}
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={line}>
          {line}
        </span>
        {isRunning && (
          <Button
            size="icon"
            variant="ghost"
            aria-label="작업 중단"
            disabled={busy || !state.work}
            onClick={onStop}
          >
            <Square />
          </Button>
        )}
        {!isApproval && (
          <Button
            size="icon"
            variant="ghost"
            aria-label={
              isFinished && state.mode === "error" ? "다시 시도 / 입력 열기" : "입력창 열기"
            }
            onClick={() => onInput()}
          >
            <MessageSquarePlus />
          </Button>
        )}
        <Button size="icon" variant="ghost" aria-label="닫기" onClick={onDismiss}>
          <X />
        </Button>
      </div>
      {isApproval && state.decision && (
        <CommandBarDecision
          key={state.decision.id}
          decision={state.decision}
          enabled={canDecide}
          busy={busy}
          onInput={() => onInput(true)}
          onAnswer={onAnswer}
        />
      )}
    </div>
  );
}
