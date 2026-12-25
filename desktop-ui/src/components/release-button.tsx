import { ErrorLine } from "@/components/ui/error-line";
import { readProfileSection } from "@/features/bridge/profile";
import { type Language, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional, optionalRead } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { remoteWorkspace } from "@/lib/workspace";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { type UpdateProgress, releaseButtonLabel } from "./release-button-policy";
import { Button } from "./ui/button";

export function ReleaseButton() {
  const fallback = useText();
  const [language, setLanguage] = useState<Language | null>(null);
  signals.language.useOn(setLanguage);
  const [version, setVersion] = useState<string | null>(null);
  const [progress, setProgress] = useState<UpdateProgress>({});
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
      () => {
        if (live) setVersion(null);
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
    let unlisten: UnlistenFn | undefined;
    await attempt(
      async () => {
        unlisten = await optionalRead(() =>
          listen<UpdateProgress>("t2e:update-progress", ({ payload }) => setProgress(payload)),
        );
        await invoke("release_install", { version });
        setVersion(null);
      },
      async (cause) => {
        setError(
          errorMessage(cause, {
            en: "Could not start the update.",
            ko: "업데이트를 시작하지 못했어요.",
          }),
        );
      },
      async () => {
        if (unlisten) ignoreOptional(Promise.resolve().then(unlisten));
        setProgress({});
        pending.current = false;
        setBusy(false);
      },
    );
  }
  return (
    <>
      {version && (
        <Button size="sm" disabled={busy} onClick={() => void start()}>
          {releaseButtonLabel({
            ...progress,
            version,
            busy,
            language: language ?? (fallback("en", "ko") === "ko" ? "ko" : "en"),
          })}
        </Button>
      )}
      <ErrorLine>{error}</ErrorLine>
    </>
  );
}
