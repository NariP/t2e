import type { Text } from "@/features/organizations/language";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  displayEntries,
  displayLanguage,
  ignoreOptional,
  optionalRead,
  optionalSync,
} from "./error-text.ts";
import { currentText, textError } from "./translation.ts";

export type SpeechEvent = {
  id: string;
  state: "starting" | "listening" | "stopping" | "done" | "cancelled" | "error";
  text: string;
  message?: string;
};
export type SpeechSession = { stop: () => void; cancel: () => void };
export type SpeechDriver = {
  available: () => boolean;
  start: (
    id: string,
    emit: (event: SpeechEvent) => void,
    signal?: AbortSignal,
  ) => Promise<SpeechSession>;
};
const listeningLimit = 5 * 60_000;
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((event: {
        results: ArrayLike<{ isFinal: boolean; [index: number]: { transcript: string } }>;
      }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
const browserRecognizer = () => {
  const w = window as SpeechWindow;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
const SPEECH_LOCALE = { en: "en-US", ko: "ko-KR" } as const;
export const speechFallback = (t: Text) =>
  t(
    "You can also type with the microphone on your phone's keyboard. On iPhone, open this in Safari and check the Siri or Dictation settings.",
    "휴대폰 키보드의 마이크로도 입력할 수 있어요. iPhone에서는 Safari로 열고 Siri 또는 받아쓰기 설정을 확인해 주세요.",
  );

async function nativeStartFailure(stage: "listener" | "start", error: unknown): Promise<never> {
  const detail = (error instanceof Error ? `${error.name}: ${error.message}` : String(error))
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "[request]")
    .slice(0, 1000);
  await optionalRead(
    invoke("save_app_data", {
      key: "speech-start-diagnostic",
      value: { at: new Date().toISOString(), stage, detail },
    }),
  );
  throw textError((t) =>
    stage === "listener"
      ? t(
          "T2E couldn't prepare the voice input connection. Try again.",
          "티투이의 음성 입력 연결을 준비하지 못했어요. 다시 시도해 주세요.",
        )
      : t(
          "T2E couldn't ask the Mac to start voice input. Try again.",
          "티투이가 Mac에 음성 입력 시작을 요청하지 못했어요. 다시 시도해 주세요.",
        ),
  );
}

function recognitionError(code: string) {
  const t = currentText();
  if (code === "not-allowed")
    return t(
      "Allow microphone and speech recognition for this site.",
      "이 사이트의 마이크·음성 인식 권한을 허용해 주세요.",
    );
  if (code === "service-not-allowed" || code === "language-not-supported")
    return t(
      "The device's speech recognition service isn't available. {fallback}",
      "기기의 음성 인식 서비스를 사용할 수 없어요. {fallback}",
      { fallback: speechFallback(t) },
    );
  if (code === "no-speech")
    return t(
      "No voice was heard. Press the microphone and speak again.",
      "음성이 들리지 않았어요. 마이크를 누르고 다시 말해 주세요.",
    );
  if (code === "audio-capture")
    return t(
      "The phone's microphone isn't available. Try again after recording or calls in other apps end.",
      "휴대폰의 마이크를 사용할 수 없어요. 다른 앱의 녹음·통화가 끝난 뒤 다시 시도해 주세요.",
    );
  return t(
    "Speech recognition didn't finish. Check the network connection or use the keyboard's dictation.",
    "음성 인식을 완료하지 못했어요. 네트워크 연결을 확인하거나 키보드의 받아쓰기를 사용해 주세요.",
  );
}

function stopError() {
  const t = currentText();
  return t(
    "Voice input didn't finish. Try again.",
    "음성 입력을 마치지 못했어요. 다시 시도해 주세요.",
  );
}

function silentServiceError() {
  const t = currentText();
  return t(
    "The speech recognition service isn't responding. {fallback}",
    "음성 인식 서비스가 응답하지 않아요. {fallback}",
    { fallback: speechFallback(t) },
  );
}

function micStartError() {
  const t = currentText();
  return t("The microphone couldn't start. {fallback}", "마이크를 시작하지 못했어요. {fallback}", {
    fallback: speechFallback(t),
  });
}

export function nativeSpeechEvent(payload: SpeechEvent): SpeechEvent {
  if (payload.state !== "error" || !payload.message) return payload;
  return { ...payload, message: displayEntries()?.get(payload.message) ?? payload.message };
}

export const speechDriver: SpeechDriver = {
  available: () => isTauri() || (window.isSecureContext && !!browserRecognizer()),
  async start(id, emit, signal) {
    const noop = { stop: () => {}, cancel: () => {} };
    if (signal?.aborted) return noop;
    if (isTauri()) {
      const unlisten = await listen<SpeechEvent>("t2e:speech", ({ payload }) => {
        if (payload.id !== id) return;
        emit(nativeSpeechEvent(payload));
        if (["done", "cancelled", "error"].includes(payload.state)) unlisten();
      }).catch((error) => nativeStartFailure("listener", error));
      if (signal?.aborted) {
        unlisten();
        return noop;
      }
      try {
        await invoke("speech_input_start", {
          id,
          language: displayLanguage(),
        });
      } catch (e) {
        unlisten();
        return nativeStartFailure("start", e);
      }
      return {
        stop: () => {
          void invoke("speech_input_stop", { id, cancel: false }).catch(() => {
            unlisten();
            emit({
              id,
              state: "error",
              text: "",
              message: stopError(),
            });
          });
        },
        cancel: () => {
          unlisten();
          ignoreOptional(invoke("speech_input_stop", { id, cancel: true }));
        },
      };
    }
    if (!window.isSecureContext)
      throw textError((t) =>
        t(
          "Microphone input works on an HTTPS remote address. Open this again from the remote access address in T2E settings.",
          "마이크 입력은 HTTPS 원격 주소에서 사용할 수 있어요. 티투이 설정의 원격 연결 주소로 다시 열어 주세요.",
        ),
      );
    const Constructor = browserRecognizer();
    if (!Constructor)
      throw textError((t) =>
        t(
          "This browser doesn't support voice input. Use the Mac app or the keyboard's dictation.",
          "이 브라우저는 음성 입력을 지원하지 않아요. Mac 앱이나 키보드의 받아쓰기를 사용해 주세요.",
        ),
      );
    const recognition = new Constructor();
    let text = "";
    let ended = false;
    let stopping = false;
    let finishTimer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      if (ended) return;
      ended = true;
      clear();
      optionalSync(() => recognition.abort());
    };
    const clear = () => {
      clearTimeout(timer);
      clearTimeout(finishTimer);
      clearTimeout(startTimer);
      signal?.removeEventListener("abort", cancel);
    };
    const finish = (state: SpeechEvent["state"], message?: string) => {
      if (ended) return;
      ended = true;
      clear();
      emit({ id, state, text, message });
      if (state === "error")
        optionalSync(() => {
          recognition.abort();
        });
    };
    recognition.lang = SPEECH_LOCALE[displayLanguage()];
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onstart = () => {
      if (!ended) {
        clearTimeout(startTimer);
        emit({ id, state: stopping ? "stopping" : "listening", text });
      }
    };
    recognition.onresult = (event) => {
      if (ended) return;
      clearTimeout(startTimer);
      text = Array.from(event.results)
        .map((result) => result[0]?.transcript ?? "")
        .join(" ")
        .trim();
      emit({ id, state: stopping ? "stopping" : "listening", text });
    };
    recognition.onerror = (event) => finish("error", recognitionError(event.error));
    recognition.onend = () => finish("done");
    const stop = () => {
      if (ended || stopping) return;
      stopping = true;
      clearTimeout(startTimer);
      emit({ id, state: "stopping", text });
      finishTimer = setTimeout(() => {
        finish("done");
        optionalSync(() => {
          recognition.abort();
        });
      }, 3000);
      try {
        recognition.stop();
      } catch {
        finish("error", recognitionError("audio-capture"));
      }
    };
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(stop, listeningLimit);
    const startTimer = setTimeout(() => finish("error", silentServiceError()), 15000);
    try {
      recognition.start();
    } catch {
      finish("error", micStartError());
    }
    return { stop, cancel };
  },
};

export function appendDictation(draft: string, transcript: string) {
  const text = transcript.trim();
  if (!text) return draft;
  if (!draft) return text;
  const separator = /\s$/.test(draft) ? "" : " ";
  return draft + separator + text;
}
