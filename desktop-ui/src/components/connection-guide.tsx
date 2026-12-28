import { appToast, notifyFailure } from "@/components/ui/toast";
import { guide } from "@/features/onboarding/bridge";
import { type Language, runnerChoices } from "@/features/onboarding/model";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { ignoreOptional } from "@/lib/error-text";
import { applyProfileLanguage } from "@/lib/profile-language";
import { systemLanguage } from "@/lib/system-language";
import { isTauri } from "@tauri-apps/api/core";
import {
  type ReactNode,
  Suspense,
  createContext,
  lazy,
  useContext,
  useEffect,
  useState,
} from "react";
import { signals } from "../lib/signals";
import { useWindowEvent } from "../lib/use-event";
import { AgentMark } from "./agent-mark";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import "./connection-guide.css";

const Guide = lazy(() => import("../../onboarding.mjs"));
function defaultLanguage(): Language {
  return systemLanguage(navigator.language);
}

async function finishIfConnected(language: Language) {
  const state = await guide.load();
  if (state.guideFinished) return;
  if (!state.runner) {
    const engines = await guide.engines();
    const connected = runnerChoices.find(({ id }) => engines?.[id]?.subscription === true);
    if (!connected) return;
    await guide.recordRunner(connected.id);
  }
  if (!state.language) await guide.language(language);
  await guide.finish();
}

const Title = createContext("T2E connection guide");
const Finished = createContext(false);
export function ConnectionGuideLabel() {
  return useContext(Title);
}
export function useGuideFinished() {
  return useContext(Finished);
}
export function ConnectionGuide({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [guideFinished, setGuideFinished] = useState(false);
  const [language, setLanguage] = useState<Language>(defaultLanguage);
  const sync = () => signals.guideChange.send();
  useWindowEvent("storage", (event) => {
    if (event.key === null || event.key === "t2e.profile.onboarding") sync();
  });
  useWindowEvent("focus", sync);
  signals.language.useOn(setLanguage);
  useEffect(() => {
    let revision = 0;
    let previousFinished: boolean | undefined;
    async function read(reason: "startup" | "manual" | "change") {
      revision += 1;
      const current = revision;
      const state = await guide.load();
      if (current !== revision) return;
      await applyProfileLanguage(state);
      if (current !== revision) return;
      setLanguage(state.language ?? defaultLanguage());
      const finished = state?.guideFinished === true;
      setGuideFinished(finished);
      if (reason === "manual") setOpen(true);
      else if (reason === "startup")
        setOpen(isTauri() && (!location.hash || location.hash === "#today") && !finished);
      else if (finished && previousFinished === false) {
        setOpen(false);
        appToast.success(
          (state.language ?? defaultLanguage()) === "ko"
            ? "연결 가이드를 마쳤어요."
            : "Setup complete.",
          { id: "onboarding-complete" },
        );
      }
      previousFinished = finished;
    }
    const show = () => {
      void read("manual").catch(() => setOpen(true));
    };
    const changed = () => {
      ignoreOptional(read("change"));
    };
    ignoreOptional(read("startup"));
    const offShow = signals.openGuide.on(show);
    const offChange = signals.guideChange.on(changed);
    return () => {
      revision += 1;
      offShow();
      offChange();
    };
  }, []);
  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) return;
    void attempt(
      () => finishIfConnected(language),
      (cause) => {
        notifyFailure("guide-close", cause, {
          ko: "연결 가이드 완료 상태를 저장하지 못했어요.",
          en: "Could not save setup progress.",
        });
      },
    );
  }
  const t = useText();
  const title = t("T2E connection guide", "티투이 연결 가이드");
  return (
    <Title.Provider value={title}>
      <Finished.Provider value={guideFinished}>
        {children}
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogContent
            className="connection-guide"
            lang={language}
            closeLabel={t("Close", "닫기")}
            aria-describedby={undefined}
          >
            <DialogTitle>{title}</DialogTitle>
            <Suspense fallback={<output>{t("Loading…", "불러오는 중…")}</output>}>
              <Guide
                embedded
                language={language}
                button={Button}
                input={Input}
                providerIcon={AgentMark}
              />
            </Suspense>
          </DialogContent>
        </Dialog>
      </Finished.Provider>
    </Title.Provider>
  );
}
