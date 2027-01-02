import { CommandBarPanel } from "@/components/command-bar-panel";
import { attempt } from "@/lib/attempt";
import { usePrefetch } from "@/lib/command-bar-prefetch";
import { errorMessage } from "@/lib/error-text";
import { onChangeEventsReady, useHostEvent } from "@/lib/host-events";
import type { BarStatus } from "@/lib/ipc.generated";
import { usePackSwitch } from "@/lib/language-packs";
import { applyProfileLanguage } from "@/lib/profile-language";
import { invoke } from "@tauri-apps/api/core";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";

const FAILED = {
  frame: { en: "Could not adjust the overlay.", ko: "티이 오버레이 창을 조정하지 못했어요." },
  prefetch: { en: "Could not look ahead for files.", ko: "미리 찾기를 하지 못했어요." },
  read: {
    en: "Could not read the overlay's state.",
    ko: "티이 오버레이 상태를 읽지 못했어요.",
  },
  request: {
    en: "Could not handle the request.",
    ko: "티이 오버레이 요청을 처리하지 못했어요.",
  },
};

export default function CommandBar() {
  usePackSwitch(true);
  const [state, setState] = useState<BarStatus | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [readyDecision, setReadyDecision] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const frameError = useCallback(
    (reason: unknown) => setError(errorMessage(reason, FAILED.frame)),
    [],
  );
  const refreshing = useRef(false);
  const refreshAgain = useRef(false);
  const mode = state?.mode;
  const decisionId = state?.decision?.id;
  const answering = state?.answering === true;
  const hasWork = Boolean(state?.work);
  const isSettled = state?.status === "done" || state?.status === "error";
  const isWatching = sending || (hasWork && !isSettled);
  const decisionReady = state?.canDecide && readyDecision === decisionId;
  const prefetchError = useCallback(
    (reason: unknown) => setError(errorMessage(reason, FAILED.prefetch)),
    [],
  );
  const drafting = Boolean(text) || recording;
  const composition = usePrefetch(text, mode === "input" && !answering && !sending, prefetchError);

  const language = state?.language;
  const languagePack = state?.languagePack;
  useEffect(() => {
    if (language) void applyProfileLanguage({ language, languagePack });
  }, [language, languagePack]);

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
      (reason) => setError(errorMessage(reason, FAILED.read)),
      () => {
        refreshing.current = false;
      },
    );
  }, []);

  useHostEvent("t2e:language-packs", (change) => {
    if (change?.kind === "choice" || change?.kind === "ready") void refresh();
  });
  useHostEvent(["t2e:jobs", "t2e:workspace-changed", "t2e:command-bar"], () => void refresh());
  useEffect(() => {
    void refresh();
    return onChangeEventsReady(() => void refresh());
  }, [refresh]);
  useEffect(() => {
    if (!mode || mode === "hidden" || !isWatching) return;
    const interval = window.setInterval(() => void refresh(), 400);
    return () => window.clearInterval(interval);
  }, [mode, refresh, isWatching]);
  useEffect(() => {
    if (mode === "hidden") {
      setShowSettings(false);
      setError("");
    }
    if (mode === "input" && !showSettings) field.current?.focus();
  }, [mode, showSettings]);
  useEffect(() => {
    void attempt(() => invoke("command_bar_draft", { active: drafting }), frameError);
  }, [drafting, frameError]);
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
      (reason) => setError(errorMessage(reason, FAILED.request)),
      () => setBusy(false),
    );
  };
  const submit = async () => {
    if (!text.trim() || recording || busy || sending || state?.queued) return;
    if (answering && (!decisionId || !decisionReady)) return;
    const sent = text;
    setSending(true);
    setError("");
    setText("");
    await attempt(
      async () => {
        if (answering) {
          await invoke("command_bar_decide", { id: decisionId, answer: sent.trim() });
        } else {
          const attachContext = state?.settings.attachFrontmostWindow === true;
          await invoke("command_bar_submit", { text: sent, attachContext });
        }
      },
      (reason) => {
        setText((typed) => typed || sent);
        setError(errorMessage(reason, FAILED.request));
      },
      async () => {
        setSending(false);
        await refresh();
      },
    );
  };
  const dismiss = () => void run(() => invoke("command_bar_dismiss"));
  const clear = () => void run(() => invoke("command_bar_clear"));
  const pick = () => void run(() => invoke("command_bar_pick"));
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
      setShowSettings(false);
    });
  return (
    <CommandBarPanel
      state={state}
      field={field}
      text={text}
      onText={setText}
      more={showSettings}
      onMore={setShowSettings}
      busy={busy}
      sending={sending}
      recording={recording}
      onRecording={setRecording}
      canAnswer={Boolean(decisionReady)}
      canDecide={Boolean(decisionReady)}
      error={error}
      onSubmit={() => void submit()}
      onKey={onKey}
      composition={composition}
      onReset={reset}
      onDismiss={dismiss}
      onClear={clear}
      onPick={pick}
      onOpenInput={input}
      onStop={() => void run(() => invoke("command_bar_stop"))}
      onAnswer={(answer) => {
        if (decisionId) void run(() => invoke("command_bar_decide", { id: decisionId, answer }));
      }}
      onOffer={(id, isRun) => void run(() => invoke("command_bar_offer", { id, run: isRun }))}
      onAccessibility={() => void run(() => invoke("open_accessibility_settings"))}
      onSettings={(enabled, shortcut, attachFrontmostWindow) =>
        void run(() => invoke("command_bar_set", { enabled, shortcut, attachFrontmostWindow }))
      }
      onFrameError={frameError}
    />
  );
}
