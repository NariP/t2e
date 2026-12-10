import { ignoreOptional } from "@/lib/error-text";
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
import { readProfileSection } from "../features/bridge/profile";
import { signals } from "../lib/signals";
import { useWindowEvent } from "../lib/use-event";
import { AgentMark } from "./agent-mark";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import "./connection-guide.css";

const Guide = lazy(() => import("../../onboarding.mjs"));
type Language = "en" | "ko";
const Title = createContext("T2E connection guide");
export function ConnectionGuideLabel() {
  return useContext(Title);
}
export function ConnectionGuide({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [language, setLanguage] = useState<Language>("en");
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
      const state = await readProfileSection<{ language?: Language; guideFinished: boolean }>(
        "onboarding",
      );
      if (current !== revision) return;
      setLanguage(state?.language === "ko" ? "ko" : "en");
      const finished = state?.guideFinished === true;
      if (reason === "manual") setOpen(true);
      else if (reason === "startup")
        setOpen(isTauri() && (!location.hash || location.hash === "#today") && !finished);
      else if (finished && previousFinished === false) setOpen(false);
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
  const ko = language === "ko";
  const title = ko ? "티투이 연결 가이드" : "T2E connection guide";
  return (
    <Title.Provider value={title}>
      {children}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="connection-guide"
          lang={language}
          closeLabel={ko ? "닫기" : "Close"}
          aria-describedby={undefined}
        >
          <DialogTitle>{title}</DialogTitle>
          <Suspense fallback={<output>{ko ? "불러오는 중…" : "Loading…"}</output>}>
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
    </Title.Provider>
  );
}
