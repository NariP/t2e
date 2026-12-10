import { readProfileSection } from "@/features/bridge/profile";
import { type Language, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { remoteWorkspace } from "@/lib/workspace";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";

export function ReleaseButton() {
  const fallback = useText();
  const [language, setLanguage] = useState<Language | null>(null);
  signals.language.useOn(setLanguage);
  const [version, setVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  useEffect(() => {
    if (!isTauri() || remoteWorkspace) return;
    let live = true;
    ignoreOptional(
      readProfileSection<{ language?: Language | null }>("onboarding").then((state) => {
        if (live && state?.language) setLanguage(state.language);
      }),
    );
    invoke<string | null>("release_status").then(
      (next) => {
        if (live) setVersion(next);
      },
      (cause) => {
        if (live) setError(errorMessage(cause, "업데이트 정보를 불러오지 못했어요."));
      },
    );
    return () => {
      live = false;
    };
  }, []);
  async function start() {
    if (pending.current || !version) return;
    pending.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await invoke("release_install", { version });
        setVersion(null);
      },
      async (cause) => {
        setError(errorMessage(cause, "업데이트를 시작하지 못했어요."));
      },
      async () => {
        pending.current = false;
        setBusy(false);
      },
    );
  }
  return (
    <>
      {version && (
        <Button size="sm" disabled={busy} onClick={() => void start()}>
          {(language ?? fallback("en", "ko")) === "ko"
            ? `v${version}으로 업데이트`
            : `Update to v${version}`}
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
