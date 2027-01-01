import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { displayLanguage, errorMessage } from "@/lib/error-text";
import {
  type SpeechDriver,
  type SpeechEvent,
  type SpeechSession,
  appendDictation,
  speechDriver,
} from "@/lib/speech-input";
import { isTauri } from "@tauri-apps/api/core";
import { Mic, Square, X } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import "./voice-input.css";
import { slotKeys } from "@/lib/keys";
import { useDocumentEvent, useWindowEvent } from "@/lib/use-event";

type Props = {
  scope: string;
  value: string | (() => string);
  onChange: (text: string) => void;
  onActiveChange: (active: boolean) => void;
  disabled?: boolean;
  driver?: SpeechDriver;
};
const latest = (value: Props["value"]) => (typeof value === "string" ? value : value());
const recordingLabels = (text: Text): Partial<Record<SpeechEvent["state"], string>> => ({
  starting: text("Getting the microphone ready", "마이크 준비 중"),
  stopping: text("Finishing the sentence", "문장 마무리 중"),
  listening: text("Listening", "듣고 있어요"),
});
const FAILED = {
  start: {
    en: "Could not start dictation. Try again.",
    ko: "음성 입력을 시작하지 못했어요. 다시 시도해 주세요.",
  },
  finish: {
    en: "Could not finish dictation. Try again.",
    ko: "음성 입력을 완료하지 못했어요. 다시 시도해 주세요.",
  },
};

const finishFailure = (message: string | undefined) =>
  displayLanguage() === "en" ? errorMessage(message, FAILED.finish) : message || FAILED.finish.ko;

function microphoneHint(available: boolean, text: Text) {
  if (!available) return text("How to use dictation", "음성 입력 방법 보기");
  return isTauri()
    ? text("Dictation · Converted on this Mac", "한국어 음성 입력 · Mac에서 변환")
    : text(
        "Dictation · Uses the browser's speech service",
        "한국어 음성 입력 · 브라우저의 음성 인식 서비스 사용",
      );
}
export function VoiceInput({
  scope,
  value,
  onChange,
  onActiveChange,
  disabled = false,
  driver = speechDriver,
}: Props) {
  const text = useText();
  const [state, setState] = useState<SpeechEvent["state"]>("done");
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const current = useRef({ scope, value, onChange, onActiveChange });
  useLayoutEffect(() => {
    current.current = { scope, value, onChange, onActiveChange };
  });
  const run = useRef<{
    id: string;
    scope: string;
    abort: AbortController;
    session?: SpeechSession;
  } | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const label = recordingLabels(text)[state];
  const active = label !== undefined;
  const cancel = () => {
    const previous = run.current;
    run.current = null;
    previous?.abort.abort();
    previous?.session?.cancel();
    setState("cancelled");
    setPreview("");
    current.current.onActiveChange(false);
  };
  const cancelNow = useEffectEvent(cancel);
  const stopAndKeepWords = () => {
    if (!run.current) return;
    cancel();
    if (preview.trim()) onChange(appendDictation(latest(value), preview));
  };
  useDocumentEvent("visibilitychange", () => {
    if (document.hidden && !isTauri()) stopAndKeepWords();
  });
  useWindowEvent("pagehide", stopAndKeepWords);
  const prevScope = useRef(scope);
  useEffect(() => {
    if (prevScope.current === scope) return;
    prevScope.current = scope;
    cancelNow();
    setError("");
  }, [scope]);
  useEffect(() => () => cancelNow(), []);
  useEffect(() => {
    if (disabled && run.current) cancelNow();
  }, [disabled]);
  const start = async () => {
    if (disabled || run.current) return;
    if (!driver.available()) {
      setState("error");
      setPreview("");
      setError(
        !isTauri() && !window.isSecureContext
          ? text(
              "Open the HTTPS remote address shown in T2E settings.",
              "티투이 설정에 표시된 HTTPS 원격 주소로 열어 주세요.",
            )
          : text(
              "You can also use the microphone on your phone's keyboard. On an iPhone, open this in Safari and check the Siri or Dictation settings.",
              "휴대폰 키보드의 마이크로도 입력할 수 있어요. iPhone에서는 Safari로 열고 Siri 또는 받아쓰기 설정을 확인해 주세요.",
            ),
      );
      return;
    }
    const pending = {
      id: crypto.randomUUID(),
      scope,
      abort: new AbortController(),
      session: undefined as SpeechSession | undefined,
    };
    run.current = pending;
    setState("starting");
    setPreview("");
    setError("");
    onActiveChange(true);
    await attempt(
      async () => {
        const session = await driver.start(
          pending.id,
          (event) => {
            if (run.current !== pending || current.current.scope !== pending.scope) return;
            setState(event.state);
            setPreview(event.text);
            if (["done", "cancelled", "error"].includes(event.state)) {
              run.current = null;
              current.current.onActiveChange(false);
              if (event.state === "done") {
                if (event.text.trim())
                  current.current.onChange(
                    appendDictation(latest(current.current.value), event.text),
                  );
                else
                  setError(
                    text(
                      "Nothing was heard. Press the microphone and speak again.",
                      "음성이 들리지 않았어요. 마이크를 누르고 다시 말해 주세요.",
                    ),
                  );
                root.current?.closest("form")?.querySelector("textarea")?.focus();
              } else if (event.state === "error") setError(finishFailure(event.message));
            }
          },
          pending.abort.signal,
        );
        pending.session = session;
        if (run.current !== pending) session.cancel();
      },
      (error) => {
        if (run.current === pending) {
          run.current = null;
          setState("error");
          setError(errorMessage(error, FAILED.start));
          current.current.onActiveChange(false);
        }
      },
    );
  };
  const available = driver.available();
  const dismiss = () => {
    cancel();
    setError("");
  };
  return (
    <span
      ref={root}
      className="voice-input"
      data-active={active || undefined}
      data-feedback={!!error || undefined}
    >
      {active ? (
        <fieldset
          data-inline="span"
          className="voice-input-recording"
          aria-label={text("Dictation", "음성 입력")}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              dismiss();
            }
          }}
        >
          <Button
            type="button"
            variant="secondary"
            size="icon"
            className="voice-input-round"
            aria-label={text("Cancel dictation", "음성 입력 취소")}
            title={text("Cancel", "취소")}
            onClick={dismiss}
          >
            <X />
          </Button>
          <span className="voice-input-wave-area">
            <span
              className="voice-input-wave"
              data-listening={state === "listening"}
              aria-hidden="true"
            >
              {slotKeys("bar", 36).map((key, i) => (
                <i
                  key={key}
                  style={{
                    animationDelay: `${-(i % 9) * 0.12}s`,
                    animationDuration: `${0.65 + (i % 5) * 0.13}s`,
                  }}
                />
              ))}
            </span>
            <span className="voice-input-caption">{label}</span>
            <output className="voice-input-preview voice-input-sr" data-inline="span">
              {preview || label}
            </output>
          </span>
          <Button
            type="button"
            variant="secondary"
            size="icon"
            className="voice-input-round voice-input-finish"
            aria-label={text("Finish dictation", "음성 입력 완료")}
            title={text("Stop and check the words in the field", "녹음을 마치고 입력창에서 확인")}
            disabled={state === "starting" || state === "stopping"}
            onClick={() => run.current?.session?.stop()}
          >
            <Square fill="currentColor" />
          </Button>
        </fieldset>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="voice-input-trigger"
          disabled={disabled}
          aria-label={text("Dictate", "마이크로 입력")}
          title={microphoneHint(available, text)}
          onClick={() => void start()}
        >
          <Mic />
        </Button>
      )}
      {error && (
        <fieldset
          data-inline="span"
          className="voice-input-feedback"
          aria-label={text("Dictation help", "음성 입력 안내")}
        >
          <ErrorLine>{error}</ErrorLine>
          {preview && (
            <>
              <span className="voice-input-preview">{preview}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  current.current.onChange(appendDictation(latest(current.current.value), preview));
                  setPreview("");
                  setError("");
                }}
              >
                {text("Use these words", "인식한 내용 사용")}
              </Button>
            </>
          )}
          <span className="voice-input-feedback-actions">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                dismiss();
                root.current?.closest("form")?.querySelector("textarea")?.focus();
              }}
            >
              {text("Type instead", "키보드로 입력")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={text("Close dictation help", "음성 입력 안내 닫기")}
              onClick={dismiss}
            >
              <X />
            </Button>
          </span>
        </fieldset>
      )}
    </span>
  );
}
