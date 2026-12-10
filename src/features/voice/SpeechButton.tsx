import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { type SpeechEvent, transcription } from "./transcription";
interface Props {
  language: "en" | "ko";
  value: string;
  change: (text: string) => void;
  onActive: (active: boolean) => void;
  disabled: boolean;
}
export function SpeechButton({ language, value, change, onActive, disabled }: Props) {
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const latest = useRef({ change, onActive });
  useLayoutEffect(() => {
    latest.current = { change, onActive };
  }, [change, onActive]);
  const recording = useRef<ReturnType<typeof transcription> | null>(null);
  const stopListening = useRef<(() => void) | null>(null);
  const alive = useRef(true);
  function ended() {
    stopListening.current?.();
    stopListening.current = null;
    if (alive.current) {
      setActive(false);
      latest.current.onActive(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const id = recording.current?.active();
      stopListening.current?.();
      stopListening.current = null;
      if (id) void invoke("speech_input_stop", { id, cancel: true }).catch(() => {});
    };
  }, []);
  async function press() {
    const pending = recording.current?.active();
    if (pending) {
      await invoke("speech_input_stop", { id: pending, cancel: false });
      return;
    }
    const id = crypto.randomUUID();
    const session = transcription((text) => latest.current.change(text));
    recording.current = session;
    session.start(id, value);
    setError("");
    setActive(true);
    onActive(true);
    try {
      const off = await listen<SpeechEvent>("t2e:speech", ({ payload }) => {
        if (!alive.current || payload.id !== session.active()) return;
        session.receive(payload);
        if (payload.state === "error") setError(payload.message || "Speech recognition failed.");
        if (!session.active()) ended();
      });
      if (!alive.current) {
        off();
        return;
      }
      stopListening.current = off;
      await invoke("speech_input_start", { id, language });
    } catch (e) {
      session.receive({ id, state: "error", text: "" });
      ended();
      if (alive.current) setError(String(e));
    }
  }
  return (
    <>
      <Button
        variant="outline"
        aria-pressed={active}
        disabled={!active && disabled}
        onClick={() => {
          void press().catch((e) => setError(String(e)));
        }}
      >
        {active
          ? language === "ko"
            ? "받아쓰기 끝내기"
            : "Finish dictation"
          : language === "ko"
            ? "음성 입력"
            : "Dictate message"}
      </Button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
