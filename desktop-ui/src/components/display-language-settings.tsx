import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { guide } from "@/features/onboarding/bridge";
import type { Language } from "@/features/onboarding/model";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import {
  displayLanguage,
  errorMessage,
  ignoreOptional,
  setDisplayLanguage,
} from "@/lib/error-text";
import { usePacks } from "@/lib/language-packs";
import { signals } from "@/lib/signals";
import { useEffect, useState } from "react";
import { PackRow } from "./language-pack-controls";

const LANGUAGE_NAMES: Record<Language, string> = { ko: "한국어", en: "English" };
const options = (Object.keys(LANGUAGE_NAMES) as Language[]).map((value) => ({
  value,
  label: LANGUAGE_NAMES[value],
}));

export function DisplayLanguageSettings() {
  const t = useText();
  const packs = usePacks();
  const choices = [
    ...options,
    ...(packs.status?.packs ?? []).map((pack) => ({ value: pack.code, label: pack.name })),
  ];
  const [language, setLanguage] = useState<Language>(displayLanguage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    ignoreOptional(
      guide.load().then((state) => {
        if (live && state.language) setLanguage(state.language);
      }),
    );
    return () => {
      live = false;
    };
  }, []);
  signals.language.useOn(setLanguage);
  const change = (next: string) => {
    if (packs.status) {
      if (next !== packs.active || packs.status.job?.running)
        void packs.act(() => packs.choose(next));
      return;
    }
    if (next !== "en" && next !== "ko") return;
    if (next === language || busy) return;
    setBusy(true);
    setError("");
    void attempt(
      async () => {
        await guide.language(next);
        setDisplayLanguage(next);
        setLanguage(next);
        signals.language.send(next);
      },
      (cause) => {
        setError(
          errorMessage(
            cause,
            t("Could not change the display language.", "표시 언어를 바꾸지 못했어요."),
          ),
        );
      },
      () => setBusy(false),
    );
  };
  return (
    <>
      <div className="settings-row">
        <span className="settings-label">
          {t("Display language", "표시 언어")}
          <small>
            {t(
              "Choose the language used in menus, guides, and notices.",
              "안내 화면과 알림에서 사용할 기본 언어를 정합니다.",
            )}
          </small>
          <ErrorLine>{error}</ErrorLine>
        </span>
        <fieldset
          data-block="div"
          className="m-0 inline-flex max-w-full flex-wrap gap-0.5 rounded-[10px] border border-border bg-secondary p-[3px]"
          aria-label={t("Display language", "표시 언어")}
        >
          {choices.map((option) => {
            const active = (packs.status?.active ?? language) === option.value;
            return (
              <Button
                key={option.value}
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy || packs.busy}
                aria-pressed={active}
                className={
                  active
                    ? "h-auto rounded-[7px] bg-card px-3 py-1.5 text-[12.5px] font-semibold text-foreground shadow-[0_1px_2px_var(--shadow-row)] hover:bg-card"
                    : "h-auto rounded-[7px] px-3 py-1.5 text-[12.5px] font-medium text-muted-foreground hover:text-foreground"
                }
                onClick={() => change(option.value)}
              >
                {option.label}
              </Button>
            );
          })}
        </fieldset>
      </div>
      <PackRow controls={packs} />
    </>
  );
}
