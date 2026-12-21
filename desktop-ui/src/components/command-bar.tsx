import { CommandBarDecision } from "@/components/command-bar-decision";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { VoiceInput } from "@/components/voice-input";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { onChangeEventsReady, useHostEvent } from "@/lib/host-events";
import type { BarStatus, Settings, Target } from "@/lib/ipc.generated";
import { invoke } from "@tauri-apps/api/core";
import { ArrowUp, ArrowUpRight, Check, Crosshair, Settings2, Square, X } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";

const statusText: Record<string, string> = {
  queued: "실행 대기 중",
  running: "작업 중",
  waiting: "응답 대기 중",
  done: "작업 완료",
  error: "작업을 완료하지 못했어요",
};

function selectedTarget(targets: Target[], id: string) {
  return targets.some((target) => target.id === id) ? id : "today";
}

function CommandSettings({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (enabled: boolean, shortcut: Settings["shortcut"], attach: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-4 rounded-md bg-muted px-3 py-2 text-xs">
      <Checkbox
        checked={settings.enabled}
        onChange={(enabled) => onChange(enabled, settings.shortcut, settings.attachFrontmostWindow)}
      >
        전역 단축키
      </Checkbox>
      <Select
        compact
        label="커맨드 바 단축키"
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

export default function CommandBar() {
  const [state, setState] = useState<BarStatus | null>(null);
  const [text, setText] = useState("");
  const [target, setTarget] = useState("today");
  const [attach, setAttach] = useState(true);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [readyDecision, setReadyDecision] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const refreshing = useRef(false);
  const refreshAgain = useRef(false);
  const [targetsOpen, setTargetsOpen] = useState(false);
  const mode = state?.mode;
  const decisionId = state?.decision?.id;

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
      (reason) => setError(errorMessage(reason, "커맨드 바 상태를 읽지 못했어요.")),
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
    if (!mode || mode === "hidden" || (mode === "input" && !sending)) return;
    const interval = window.setInterval(() => void refresh(), 400);
    return () => window.clearInterval(interval);
  }, [mode, refresh, sending]);
  useEffect(() => {
    if (mode === "hidden") {
      setAttach(true);
      setShowSettings(false);
      setTargetsOpen(false);
      setTarget("today");
      setError("");
    }
    if (mode === "input") field.current?.focus();
  }, [mode]);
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
      (reason) => setError(errorMessage(reason, "커맨드 바 요청을 처리하지 못했어요.")),
      () => setBusy(false),
    );
  };
  const submit = async () => {
    if (!text.trim() || recording || busy || sending) return;
    setSending(true);
    setError("");
    await attempt(
      async () => {
        await invoke("command_bar_submit", {
          target: selectedTarget(state?.targets ?? [], target),
          text,
          attachContext: attach,
        });
        setText("");
      },
      (reason) => setError(errorMessage(reason, "커맨드 바 요청을 처리하지 못했어요.")),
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
    if (event.key === "@" && !text.trim()) {
      event.preventDefault();
      setTargetsOpen(true);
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

  if (state.mode === "input") {
    return (
      <form
        className="absolute inset-1 flex flex-col gap-2 rounded-2xl border bg-card px-4 py-3 text-card-foreground shadow-lg"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex items-center gap-2">
          <Select
            compact
            label="대화 대상"
            value={selectedTarget(state.targets, target)}
            options={state.targets.map((item) => ({
              value: item.id,
              label: item.org ? `${item.name} · ${item.org}` : item.name,
            }))}
            open={targetsOpen}
            onOpenChange={setTargetsOpen}
            onValueChange={setTarget}
          />
          <div className="flex-1" />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="단축키 설정"
            onClick={() => setShowSettings(!showSettings)}
          >
            <Settings2 />
          </Button>
          <Button type="button" variant="ghost" size="icon" aria-label="닫기" onClick={dismiss}>
            <X />
          </Button>
        </div>
        {showSettings ? (
          <CommandSettings
            settings={state.settings}
            onChange={(enabled, shortcut, attachFrontmostWindow) =>
              void run(() =>
                invoke("command_bar_set", { enabled, shortcut, attachFrontmostWindow }),
              )
            }
          />
        ) : (
          <div className="flex min-h-0 flex-1 items-start gap-2">
            <Textarea
              bare
              ref={field}
              rows={2}
              aria-label="보낼 요청"
              placeholder="무엇을 할까요?"
              className="min-h-14 flex-1 resize-none bg-transparent text-base outline-none"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={onKey}
            />
            <VoiceInput
              scope="command-bar"
              value={text}
              onChange={setText}
              onActiveChange={setRecording}
              disabled={busy || sending}
            />
            <Button
              type="submit"
              size="icon"
              aria-label="요청 보내기"
              disabled={!text.trim() || busy || recording || sending}
            >
              <ArrowUp />
            </Button>
          </div>
        )}
        {attach && state.context && (
          <Button
            size="xs"
            variant="secondary"
            type="button"
            className="flex max-w-full items-center gap-2 self-start rounded-full bg-muted px-2.5 py-1 text-xs"
            onClick={() => setAttach(false)}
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
        {(error || state.shortcutError) && (
          <output className="truncate text-xs text-destructive">
            {error || state.shortcutError}
          </output>
        )}
      </form>
    );
  }

  const running = state.mode === "hud" || state.mode === "approval";
  const openMain = () => void run(() => invoke("command_bar_open_main"));
  const stop = () => void run(() => invoke("command_bar_stop"));
  const title =
    state.mode === "approval"
      ? "확인을 기다리고 있어요"
      : (statusText[state.status ?? state.mode] ?? statusText.running);
  const progress = state.mode === "hud" && state.detail ? `${title} · ${state.detail}` : title;
  return (
    <div
      className={
        state.mode === "hud"
          ? "absolute inset-0.5 flex items-center rounded-full border bg-card px-3 text-card-foreground shadow-lg"
          : "absolute inset-1 flex flex-col gap-2 rounded-2xl border bg-card px-3 py-2 text-card-foreground shadow-lg"
      }
    >
      <div className="flex w-full items-center gap-2">
        {state.mode === "done" ? (
          <Check className="size-4 text-status-success" />
        ) : (
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
        )}
        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={error || progress}>
          {error || progress}
        </span>
        {running && (
          <Button
            size="icon"
            variant="ghost"
            aria-label="작업 중단"
            disabled={busy || !state.work}
            onClick={stop}
          >
            <Square />
          </Button>
        )}
        <Button size="icon" variant="ghost" aria-label="대화 열기" onClick={openMain}>
          <ArrowUpRight />
        </Button>
        <Button size="icon" variant="ghost" aria-label="닫기" onClick={dismiss}>
          <X />
        </Button>
      </div>
      {state.decision && state.mode === "approval" && (
        <CommandBarDecision
          key={state.decision.id}
          decision={state.decision}
          enabled={state.canDecide && readyDecision === decisionId}
          busy={busy}
          onOpen={openMain}
          onAnswer={(answer) => {
            if (decisionId)
              void run(() => invoke("command_bar_decide", { id: decisionId, answer }));
          }}
        />
      )}
      {(state.mode === "done" || state.mode === "error") && state.detail && (
        <p className="line-clamp-2 text-xs text-muted-foreground">{state.detail}</p>
      )}
    </div>
  );
}
