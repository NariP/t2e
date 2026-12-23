import { displayLanguage, watchDisplayLanguage } from "@/lib/error-text";
import { useSyncExternalStore } from "react";

export type Language = "en" | "ko";
export type Text = (en: string, ko: string) => string;
const english: Text = (en) => en;
const korean: Text = (_en, ko) => ko;

export function useText(): Text {
  const language = useSyncExternalStore(watchDisplayLanguage, displayLanguage, displayLanguage);
  return language === "ko" ? korean : english;
}
