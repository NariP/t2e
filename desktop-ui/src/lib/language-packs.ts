import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { guide } from "../features/onboarding/bridge";
import { attempt } from "./attempt";
import { displayLanguage, displayPackCode, errorMessage, ignoreOptional } from "./error-text";
import { useHostEvent } from "./host-events";
import type { PackJob, PackStatus } from "./ipc.generated";
import { applyProfileLanguage } from "./profile-language";
import { signals } from "./signals";
import { currentText } from "./translation";

export type Target = { code: string; name: string };
export type PackChange = { kind: string; code?: string; job?: PackJob };
export type Controls = ReturnType<typeof usePacks>;

export function usePackSwitch(auxiliary = false) {
  useHostEvent("t2e:language-packs", (change) => {
    if (change?.kind !== "ready" && change?.kind !== "choice") return;
    if (auxiliary) {
      if (displayPackCode())
        ignoreOptional(applyProfileLanguage({ languagePack: displayPackCode() }, true));
      return;
    }
    ignoreOptional(
      guide.load().then(async (state) => {
        await applyProfileLanguage(state, true);
        if (!state.languagePack && state.language) signals.language.send(state.language);
        signals.guideChange.send();
      }),
    );
  });
}

export function usePacks() {
  const [status, setStatus] = useState<PackStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState("");
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const ticket = ++revision.current;
    await attempt(
      async () => {
        const next = await invoke<PackStatus>("language_pack_status");
        if (ticket === revision.current) setStatus(next);
      },
      (cause) => {
        const t = currentText();
        if (ticket === revision.current)
          setError(
            errorMessage(cause, t("Could not load language packs.", "언어팩을 불러오지 못했어요.")),
          );
      },
      () => {
        if (ticket === revision.current) setLoading(false);
      },
    );
  }, []);
  useEffect(() => {
    void refresh();
    return () => {
      revision.current++;
    };
  }, [refresh]);
  useHostEvent("t2e:language-packs", (change) => {
    if (change?.kind === "progress" && change.job) {
      const job = change.job;
      setStatus((old) => (old ? { ...old, job } : old));
      return;
    }
    if (change?.kind === "ready") setReady(change.code ?? "");
    setError("");
    void refresh();
  });
  signals.guideChange.useOn(() => void refresh());
  useHostEvent("t2e:runner-profiles-changed", () => void refresh());
  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setReady("");
    await attempt(
      async () => {
        await work();
        await refresh();
      },
      (cause) => {
        const t = currentText();
        setError(
          errorMessage(
            cause,
            t("Could not change the language pack.", "언어팩을 변경하지 못했어요."),
          ),
        );
      },
      () => setBusy(false),
    );
  };
  const start = (mode: string, target: Target) =>
    void act(() =>
      invoke<void>("start_language_pack", {
        request: { mode, code: target.code, name: target.name },
      }),
    );
  const remove = (code: string) => void act(() => invoke<void>("delete_language_pack", { code }));
  const cancel = () => void act(() => invoke<void>("cancel_language_pack"));
  const choose = async (code: string) => {
    await invoke<void>("choose_language", { code });
    await applyProfileLanguage(
      code === "ko" || code === "en" ? { language: code } : { language: "en", languagePack: code },
    );
    if (code === "ko" || code === "en") signals.language.send(code);
    signals.guideChange.send();
    await refresh();
  };
  return {
    status,
    loading,
    busy,
    error,
    ready,
    act,
    start,
    remove,
    cancel,
    choose,
    active: status?.active ?? displayPackCode() ?? displayLanguage(),
  };
}
