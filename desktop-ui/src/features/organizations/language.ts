import { displayLanguage, watchDisplayLanguage } from "@/lib/error-text";
import { type Text, textFor } from "@/lib/translation";
import { useSyncExternalStore } from "react";

export type Language = "en" | "ko";
export type { Text, Values } from "@/lib/translation";
const english = textFor("en");
const korean = textFor("ko");

export function useText(): Text {
  const language = useSyncExternalStore(watchDisplayLanguage, displayLanguage, displayLanguage);
  return language === "ko" ? korean : english;
}
